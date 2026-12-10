// Safety helpers around accepting a slot. Read-only: they observe the existing planner refresh and the existing task
// sync status; they never write, retry or change how either one works.
import type { PlannerData } from "./data";
import type { PlannerTransport } from "./sync";

/** Counts the planner reads the existing sync makes, so a caller can tell whether its own refresh really reached the server. */
export type ReadTracker = { started: number; lastOk: number; failed: number };

export function trackReads<T extends PlannerTransport>(t: T): { transport: T; reads: ReadTracker } {
  const reads: ReadTracker = { started: 0, lastOk: 0, failed: 0 };
  const transport: T = {
    ...t,
    async fetchAll() {
      const id = ++reads.started;
      try { const snap = await t.fetchAll(); reads.lastOk = Math.max(reads.lastOk, id); return snap; }
      catch (e) { reads.failed++; throw e; }
    },
  };
  return { transport, reads };
}

type Refreshable = { refresh(): Promise<void>; get(): PlannerData; recoveryRequired(): boolean };

/**
 * The signed-in planner data after one refresh through the existing sync, or null when that refresh did not bring a
 * new server read: offline, unreadable cache, failed or refused read, or a read that timed out. Never the cached copy.
 */
export async function freshCloudData(sync: Refreshable, reads: ReadTracker, online: boolean): Promise<PlannerData | null> {
  if (!online || sync.recoveryRequired()) return null;
  const started = reads.started, failed = reads.failed;
  try { await sync.refresh(); } catch { return null; }
  if (sync.recoveryRequired()) return null;
  // Only a read that began after this call and succeeded counts; any failure in between means the copy may be old.
  if (reads.lastOk <= started || reads.failed !== failed) return null;
  return sync.get();
}

/**
 * Where an accepted start stands. "device": tasks live only on this device (final). For tasks that sync to the account:
 * "waiting" until the existing sync has been seen working on the change, then "pending", "offline" or "error", and
 * "synced" only once the sync reports it after that. "changed": the subtask no longer holds the accepted start.
 */
export type AcceptedStage = "device" | "waiting" | "pending" | "offline" | "error" | "synced" | "changed";
/** The existing task sync status (useTaskStore), or null when tasks do not sync to an account. */
export type TaskSyncStatus = "local" | "loading" | "synced" | "pending" | "syncing" | "offline" | "error" | null;

export const initialStage = (sync: TaskSyncStatus): AcceptedStage => (sync === null || sync === "local" ? "device" : "waiting");

/** `startAt` is what the subtask holds now (undefined when it no longer exists); `expected` is the accepted value. */
export function nextStage(prev: AcceptedStage, sync: TaskSyncStatus, startAt: string | null | undefined, expected: string): AcceptedStage {
  if (prev === "device" || prev === "synced" || prev === "changed") return prev;
  if (startAt !== expected) return "changed";
  if (sync === "pending" || sync === "syncing") return "pending";
  if (sync === "offline" || sync === "error") return sync;
  // A "synced" seen before the sync was ever seen holding this change may predate it, so it does not count.
  if (sync === "synced") return prev === "waiting" ? "waiting" : "synced";
  return prev;
}

export const STAGE_TEXT: Record<AcceptedStage, string> = {
  device: "",
  waiting: "השיבוץ נשמר במכשיר הזה וממתין לסנכרון עם החשבון.",
  pending: "השיבוץ נשמר במכשיר הזה וממתין לסנכרון עם החשבון.",
  offline: "השיבוץ נשמר במכשיר הזה בלבד. אין חיבור – הוא יסונכרן עם החשבון כשהחיבור יחזור.",
  error: "השיבוץ נשמר במכשיר הזה בלבד. הסנכרון עם החשבון נכשל ועדיין לא אושר.",
  synced: "השיבוץ סונכרן עם החשבון.",
  changed: "המועד של המשימה השתנה מאז השיבוץ, ולכן לא ניתן לאשר שהוא סונכרן.",
};
