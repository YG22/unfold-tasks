// @ts-expect-error -- Bun's test runner is not declared by the app's TypeScript configuration.
import { describe, expect, it } from "bun:test";
import { availabilityFormFor, buildAvailabilityEdit, updateAvailability } from "./availability-editor";
import { GuestPlannerStore, type KV } from "./guest";
import { PlannerSync, type Env, type PlannerTransport } from "./sync";
import { fakeServer } from "./testkit";
import type { PlannerAvailability, Row } from "./data";

const original = (): PlannerAvailability => ({ id: crypto.randomUUID(), weekday: 0, startMin: 540, endMin: 1020, endsNextDay: false });
function memory(): KV {
  const map = new Map<string, string>();
  return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => { map.set(key, value); }, removeItem: (key) => { map.delete(key); } };
}

describe("availability edits preserve one record's identity", () => {
  it("pre-fills exact minutes, overnight weekdays and the midnight boundary", () => {
    expect(availabilityFormFor({ ...original(), weekday: 6, startMin: 1327, endMin: 120, endsNextDay: true }))
      .toEqual({ weekdays: [6], startTime: "22:07", endTime: "02:00" });
    expect(availabilityFormFor({ ...original(), endMin: 1440 }).endTime).toBe("00:00");
  });
  it("moves to a single selected weekday, preserves ID and maps overnight/midnight", () => {
    const window = original();
    expect(buildAvailabilityEdit({ weekdays: [6], startTime: "22:00", endTime: "02:00" }, window))
      .toEqual({ ok: true, records: [{ ...window, weekday: 6, startMin: 1320, endMin: 120, endsNextDay: true }] });
    expect(buildAvailabilityEdit({ weekdays: [1], startTime: "22:00", endTime: "00:00" }, window))
      .toEqual({ ok: true, records: [{ ...window, weekday: 1, startMin: 1320, endMin: 1440, endsNextDay: false }] });
  });
  it("refuses multi-weekday edits, missing weekdays, invalid times and equal times", () => {
    for (const input of [
      { weekdays: [0, 1], startTime: "09:00", endTime: "17:00" },
      { weekdays: [], startTime: "09:00", endTime: "17:00" },
      { weekdays: [0], startTime: "24:00", endTime: "17:00" },
      { weekdays: [0], startTime: "09:00", endTime: "09:00" },
    ]) expect(buildAvailabilityEdit(input, original()).ok).toBe(false);
  });
  it("updates only the selected guest window and reads it back after reload", () => {
    const kv = memory(); const guest = new GuestPlannerStore(kv);
    const window = original(); const other = { ...original(), weekday: 0 };
    guest.upsert("availability", window); guest.upsert("availability", other);
    const before = guest.get(); let notified = 0; guest.subscribe(() => { notified++; });
    const changed = { ...window, weekday: 6, startMin: 1320, endMin: 120, endsNextDay: true };
    expect(updateAvailability(guest, window, changed).ok).toBe(true);
    expect(new GuestPlannerStore(kv).get().availability).toEqual([changed, other]);
    expect(notified).toBe(1);
    expect(guest.get().events).toBe(before.events);
    expect(guest.get().exceptions).toBe(before.exceptions);
    expect(guest.get().settings).toBe(before.settings);
  });
  it("refuses stale, missing, invalid or replacement-ID edits without changing any window", () => {
    const guest = new GuestPlannerStore(memory()); const window = original();
    const current = { ...window, endMin: 1100 }; guest.upsert("availability", current);
    for (const changed of [{ ...window, endMin: 1200 }, { ...window, id: crypto.randomUUID() }, { ...window, weekday: 7 }]) {
      expect(updateAvailability(guest, window, changed).ok).toBe(false);
      expect(guest.get().availability).toEqual([current]);
    }
    expect(updateAvailability(guest, original(), window).ok).toBe(false);
    expect(guest.get().availability).toEqual([current]);
  });
  it("retries a failed guest write with the same ID, without duplicating or touching another window", () => {
    const kv = memory(); let fail = false;
    const guest = new GuestPlannerStore({ ...kv, setItem: (key, value) => { if (fail) throw new Error("full"); kv.setItem(key, value); } });
    const window = original(); const other = original();
    guest.upsert("availability", window); guest.upsert("availability", other);
    const changed = { ...window, endMin: 1080 }; fail = true;
    expect(updateAvailability(guest, window, changed).ok).toBe(false);
    expect(guest.get().availability).toEqual([window, other]); fail = false;
    expect(updateAvailability(guest, window, changed).ok).toBe(true);
    expect(updateAvailability(guest, window, changed).ok).toBe(true);
    expect(new GuestPlannerStore(kv).get().availability).toEqual([changed, other]);
  });
});

it("cloud edits preserve versions, offline retries and conflicts (simulated transport)", async () => {
  let online = true;
  const env: Env = { online: () => online, onOnline: () => () => {}, setTimeout, clearTimeout, now: () => "2026-12-09T16:45:00Z" };
  const server = fakeServer() as unknown as { loseNextResponse: boolean; transport(uid: string): PlannerTransport; user(uid: string): { availability: Map<string, Row> } };
  const uid = crypto.randomUUID(); const window = original(); const other = original();
  const a = new PlannerSync(uid, memory(), server.transport(uid), env);
  const b = new PlannerSync(uid, memory(), server.transport(uid), env);
  try {
    await a.refresh(); a.upsert("availability", window); a.upsert("availability", other); await a.flush(); await b.refresh();
    online = false; const changed = { ...window, weekday: 6, startMin: 1320, endMin: 120, endsNextDay: true };
    expect(updateAvailability(a, window, changed).ok).toBe(true);
    expect(updateAvailability(a, window, changed).ok).toBe(true);
    expect(a.pendingCount()).toBe(1);
    online = true; server.loseNextResponse = true; await a.flush(); await a.flush();
    expect(a.pendingCount()).toBe(0);
    expect(server.user(uid).availability.get(window.id)?.version).toBe(2);
    expect(server.user(uid).availability.size).toBe(2);
    expect(server.user(uid).availability.get(other.id)?.version).toBe(1);
    // The second device still holds version 1. A different edit must remain a conflict, not overwrite version 2.
    const staleEdit = { ...window, endMin: 1140 };
    expect(updateAvailability(b, window, staleEdit).ok).toBe(true); await b.flush();
    expect(b.getConflicts()).toHaveLength(1);
    expect(updateAvailability(b, staleEdit, staleEdit).ok).toBe(false);
    expect(server.user(uid).availability.get(window.id)?.version).toBe(2);
    const reload = new PlannerSync(uid, memory(), server.transport(uid), env);
    try { await reload.refresh(); expect(reload.get().availability).toEqual([changed, other]); } finally { reload.dispose(); }
  } finally { a.dispose(); b.dispose(); }
});