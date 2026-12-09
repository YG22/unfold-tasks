// @ts-expect-error -- Bun's test runner is not declared by the app's TypeScript configuration.
import { describe, expect, it } from "bun:test";
import { deleteAvailability } from "./availability-editor";
import { GUEST_KEY, GuestPlannerStore, type KV } from "./guest";
import { PlannerSync, type Env, type PlannerTransport } from "./sync";
import { fakeServer } from "./testkit";
import type { PlannerAvailability, Row } from "./data";

const original = (): PlannerAvailability => ({ id: crypto.randomUUID(), weekday: 6, startMin: 1327, endMin: 120, endsNextDay: true });
function memory(): KV {
  const map = new Map<string, string>();
  return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => { map.set(key, value); }, removeItem: (key) => { map.delete(key); } };
}

describe("availability deletion preserves soft-delete history", () => {
  it("deletes only the confirmed guest window, retains its ID and contents, and survives reload", () => {
    const kv = memory(); const guest = new GuestPlannerStore(kv);
    const window = original(); const other = { ...original(), id: crypto.randomUUID(), weekday: 0, startMin: 540, endMin: 1020, endsNextDay: false };
    guest.upsert("availability", window); guest.upsert("availability", other);
    let notified = 0; guest.subscribe(() => { notified++; });
    expect(deleteAvailability(guest, window)).toEqual({ ok: true });
    expect(guest.get().availability).toEqual([other]);
    expect(guest.getDeleted().availability).toHaveLength(1);
    const deleted = guest.getDeleted().availability[0];
    expect(deleted).toMatchObject(window);
    expect(typeof deleted?.deletedAt).toBe("string");
    expect(JSON.parse(kv.getItem(GUEST_KEY)!).deleted.availability[0].id).toBe(window.id);
    expect(notified).toBe(1);
    const reload = new GuestPlannerStore(kv);
    expect(reload.get().availability).toEqual([other]);
    expect(reload.getDeleted().availability[0]).toMatchObject(window);
  });

  it("prevents duplicate, stale, missing and invalid deletions without changing another window", () => {
    const kv = memory(); const guest = new GuestPlannerStore(kv);
    const window = original(); const other = { ...original(), id: crypto.randomUUID(), weekday: 1 };
    guest.upsert("availability", window); guest.upsert("availability", other);
    expect(deleteAvailability(guest, { ...window, endMin: 121 }).ok).toBe(false);
    expect(deleteAvailability(guest, { ...window, startMin: -1 }).ok).toBe(false);
    expect(deleteAvailability(guest, { ...window, id: crypto.randomUUID() }).ok).toBe(false);
    expect(guest.get().availability).toEqual([window, other]);
    expect(deleteAvailability(guest, window).ok).toBe(true);
    const saved = kv.getItem(GUEST_KEY);
    expect(deleteAvailability(guest, window).ok).toBe(false);
    expect(kv.getItem(GUEST_KEY)).toBe(saved);
    expect(guest.getDeleted().availability).toHaveLength(1);
    expect(guest.get().availability).toEqual([other]);
  });

  it("shows a failure without writes and retries the same deletion after device storage recovers", () => {
    const kv = memory(); let fail = false;
    const guest = new GuestPlannerStore({ ...kv, setItem: (key, value) => { if (fail) throw new Error("full"); kv.setItem(key, value); } });
    const window = original(); const other = { ...original(), id: crypto.randomUUID(), weekday: 2 };
    guest.upsert("availability", window); guest.upsert("availability", other);
    fail = true;
    const failed = deleteAvailability(guest, window);
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.message).toContain("לא ניתן");
    expect(guest.get().availability).toEqual([window, other]);
    expect(guest.getDeleted().availability).toEqual([]);
    fail = false;
    expect(deleteAvailability(guest, window).ok).toBe(true);
    expect(guest.get().availability).toEqual([other]);
    expect(guest.getDeleted().availability.map((record) => record.id)).toEqual([window.id]);
  });
});

describe("cloud availability deletion uses existing versions and retries (simulated transport)", () => {
  const setup = async () => {
    let online = true;
    const env: Env = { online: () => online, onOnline: () => () => {}, setTimeout, clearTimeout, now: () => "2026-12-09T17:40:00Z" };
    const server = fakeServer() as unknown as { loseNextResponse: boolean; transport(uid: string): PlannerTransport; user(uid: string): { availability: Map<string, Row> } };
    const uid = crypto.randomUUID(); const window = original(); const other = { ...original(), id: crypto.randomUUID(), weekday: 0 };
    const a = new PlannerSync(uid, memory(), server.transport(uid), env);
    const b = new PlannerSync(uid, memory(), server.transport(uid), env);
    await a.refresh(); a.upsert("availability", window); a.upsert("availability", other); await a.flush(); await b.refresh();
    return { server, uid, window, other, a, b, setOnline(value: boolean) { online = value; } };
  };

  it("hides an offline deletion immediately, prevents duplicates, and retries a lost response exactly once", async () => {
    const { server, uid, window, other, a, b, setOnline } = await setup();
    try {
      setOnline(false);
      expect(deleteAvailability(a, window).ok).toBe(true);
      expect(a.get().availability).toEqual([other]);
      expect(a.pendingCount()).toBe(1);
      expect(deleteAvailability(a, window).ok).toBe(false);
      expect(a.pendingCount()).toBe(1);
      setOnline(true); server.loseNextResponse = true;
      await a.flush(); await a.flush();
      expect(a.pendingCount()).toBe(0);
      expect(server.user(uid).availability.get(window.id)).toMatchObject({ id: window.id, version: 2, deleted_at: "2026-11-18T00:00:00Z" });
      expect(server.user(uid).availability.get(other.id)).toMatchObject({ id: other.id, version: 1, deleted_at: null });
      const reload = new PlannerSync(uid, memory(), server.transport(uid), { online: () => true, onOnline: () => () => {}, setTimeout, clearTimeout, now: () => "2026-12-09T17:41:00Z" });
      try { await reload.refresh(); expect(reload.get().availability).toEqual([other]); } finally { reload.dispose(); }
    } finally { a.dispose(); b.dispose(); }
  });

  it("keeps a stale deletion as a conflict and applies it only through the existing resolution", async () => {
    const { server, uid, window, other, a, b } = await setup();
    try {
      a.upsert("availability", { ...window, startMin: 1320 }); await a.flush();
      expect(server.user(uid).availability.get(window.id)?.version).toBe(2);
      expect(deleteAvailability(b, window).ok).toBe(true);
      await b.flush();
      expect(b.getConflicts()).toHaveLength(1);
      expect(b.get().availability).toEqual([other]);
      expect(deleteAvailability(b, window).ok).toBe(false);
      expect(b.getConflicts()).toHaveLength(1);
      expect(server.user(uid).availability.get(window.id)?.deleted_at).toBeNull();
      b.resolveConflict(`availability:${window.id}`, "mine"); await b.flush();
      expect(server.user(uid).availability.get(window.id)).toMatchObject({ version: 3, deleted_at: "2026-11-18T00:00:00Z" });
      expect(server.user(uid).availability.get(other.id)).toMatchObject({ version: 1, deleted_at: null });
      expect(b.getConflicts()).toHaveLength(0);
    } finally { a.dispose(); b.dispose(); }
  });
});
