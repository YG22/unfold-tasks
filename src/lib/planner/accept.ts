// Explicit acceptance of one suggested slot. Re-reads everything, runs checkAcceptance on the fresh data and, only when it
// passes, sets that one subtask's startAt through the task-update function it is given. No storage, sync or reminder code here.
import type { Task } from "../tasks";
import type { PlannerData } from "./data";
import { ACCEPTANCE_TEXT, checkAcceptance, type AcceptanceBlock, type AcceptanceZones, type SlotProposal } from "./acceptance";
import { startState } from "./suggestions";

export type AcceptDeps = {
  now(): number;
  /** The task list the app holds right now (the list the update applies to). Read last, right before saving. */
  currentTasks(): readonly Task[];
  /** A fresh server copy of the tasks for an account that syncs them; null when tasks live only on this device. */
  remoteTasks: null | (() => Promise<readonly Task[]>);
  /** A fresh read of the planner data; null when it cannot be read reliably right now. */
  plannerData(): Promise<PlannerData | null>;
  /** Zones for the fresh planner data, with the notification settings read again. */
  zones(data: PlannerData): Promise<AcceptanceZones>;
  /** The app's existing task-update path: applies `fn` to the newest list and returns the list that results. */
  update(fn: (prev: Task[]) => Task[]): readonly Task[];
  timeoutMs?: number;
};

export type AcceptFailure = AcceptanceBlock | "in-progress" | "planner-unavailable" | "tasks-unavailable" | "not-synced" | "not-saved";
const OWN_TEXT = {
  "in-progress": "השיבוץ כבר מתבצע. יש להמתין לסיומו.",
  "planner-unavailable": "לא ניתן לקרוא כרגע את נתוני התכנון העדכניים, ולכן המשימה לא שובצה. יש לנסות שוב מאוחר יותר.",
  "tasks-unavailable": "לא ניתן לקרוא כרגע את המשימות העדכניות מהחשבון, ולכן המשימה לא שובצה. יש לבדוק את החיבור ולנסות שוב.",
  "not-synced": "המשימה עדיין לא נשמרה בחשבון או שנמחקה במכשיר אחר, ולכן לא שובצה. יש לנסות שוב בעוד רגע.",
  "not-saved": "המשימה השתנתה ברגע השמירה ולכן לא שובצה. דבר לא נדרס. יש לבקש הצעות חדשות.",
} as const;
export const ACCEPT_TEXT: Record<AcceptFailure, string> = { ...ACCEPTANCE_TEXT, ...OWN_TEXT };

export type AcceptOutcome =
  | { ok: true; taskId: string; subtaskId: string; startAt: string; endDate: string; endTime: string; crossesMidnight: boolean }
  | { ok: false; reason: AcceptFailure; message: string };

const unscheduled = (startAt: unknown) => { const st = startState(startAt); return st === "none" || st === "date-only"; };

/**
 * Sets `startAt` on the one subtask the proposal names, and only while it is still the incomplete, unscheduled subtask the
 * proposal was made for. Otherwise the very same array is returned, so a scheduled subtask is never overwritten.
 * Every other task, subtask and field keeps its identity and value.
 */
export function withAcceptedStart(tasks: Task[], p: SlotProposal, startAt: string): Task[] {
  const task = tasks.find((t) => t.id === p.taskId);
  const sub = task?.subtasks?.find((s) => s.id === p.subtaskId);
  if (!task || !sub || sub.done || !unscheduled(sub.startAt) || startState(startAt) !== "scheduled") return tasks;
  if ((sub.durationMin ?? null) !== p.durationMin || (sub.dueDate || null) !== p.dueDate) return tasks;
  if ((startState(sub.startAt) === "date-only" ? (sub.startAt as string) : null) !== p.storedDate) return tasks;
  return tasks.map((t) => (t !== task ? t : { ...t, subtasks: t.subtasks.map((s) => (s !== sub ? s : { ...s, startAt })) }));
}

const DEFAULT_TIMEOUT_MS = 15_000;
function limited<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    work.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
const rest = (s: object) => JSON.stringify({ ...s, startAt: null });

/**
 * One acceptor per screen. A second call while one is running is refused, so a double tap cannot save twice; a later call
 * for a subtask that was already scheduled is refused by the check itself.
 */
export function createAcceptor() {
  let running = false;
  const fail = (reason: AcceptFailure): AcceptOutcome => ({ ok: false, reason, message: ACCEPT_TEXT[reason] });

  async function run(p: SlotProposal, deps: AcceptDeps): Promise<AcceptOutcome> {
    const ms = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    // 1. Fresh planner data, then (together) fresh notification settings and the server copy of the tasks.
    let data: PlannerData | null;
    try { data = await limited(deps.plannerData(), ms); } catch { return fail("planner-unavailable"); }
    if (!data) return fail("planner-unavailable");
    const zonesRead = limited(deps.zones(data), ms).catch(() => null);
    const remoteRead = deps.remoteTasks ? limited(deps.remoteTasks(), ms).catch(() => null) : Promise.resolve(undefined);
    const [zones, remote] = await Promise.all([zonesRead, remoteRead]);
    if (!zones) return fail("reminder-zone-unknown");
    if (remote === null) return fail("tasks-unavailable");

    // 2. The same validator on both copies. Nothing is awaited from here to the save.
    const now = deps.now();
    if (remote) {
      const there = checkAcceptance(data, remote, p, { now, zones });
      if (!there.ok) return there.reason === "not-found" ? fail("not-synced") : there;
    }
    const tasks = deps.currentTasks();
    const here = checkAcceptance(data, tasks, p, { now, zones });
    if (!here.ok) return here;
    const before = tasks.find((t) => t.id === p.taskId)?.subtasks.find((s) => s.id === p.subtaskId);
    if (!before) return fail("not-found");

    // 3. Save through the given update path; the updater re-checks the newest list and changes nothing when it differs.
    let after: readonly Task[];
    try { after = deps.update((prev) => withAcceptedStart(prev, p, here.startAt)); } catch { return fail("not-saved"); }
    const saved = after.find((t) => t.id === p.taskId)?.subtasks?.find((s) => s.id === p.subtaskId);
    if (!saved || saved.startAt !== here.startAt || rest(saved) !== rest(before)) return fail("not-saved");
    return { ok: true, taskId: p.taskId, subtaskId: p.subtaskId, startAt: here.startAt, endDate: here.endDate, endTime: here.endTime, crossesMidnight: here.crossesMidnight };
  }

  return async function accept(p: SlotProposal, deps: AcceptDeps): Promise<AcceptOutcome> {
    if (running) return fail("in-progress");
    running = true;
    try { return await run(p, deps); } catch { return fail("not-saved"); } finally { running = false; }
  };
}
