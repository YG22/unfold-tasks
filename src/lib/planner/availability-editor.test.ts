// @ts-expect-error -- Bun's test runner is not declared by the app's TypeScript configuration.
import { describe, expect, it } from "bun:test";
import { buildAvailability, saveAvailability } from "./availability-editor";
import { GuestPlannerStore, GUEST_KEY, type KV } from "./guest";
import { PlannerSync, type Env, type PlannerTransport } from "./sync";
import { fakeServer } from "./testkit";
import type { PlannerAvailability } from "./data";

const form = (weekdays = [0, 2], startTime = "09:07", endTime = "17:00") => ({ weekdays, startTime, endTime });
const build = (input: unknown) => buildAvailability(input, () => crypto.randomUUID());
function records(input: unknown = form()): PlannerAvailability[] {
  const result = build(input);
  if (!result.ok) throw new Error("Invalid fixture");
  return result.records;
}
function memory() {
  const map = new Map<string, string>();
  const kv: KV = { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => { map.set(key, value); }, removeItem: (key) => { map.delete(key); } };
  return { kv, map };
}

describe("availability creation validation", () => {
  it("requires at least one weekday, with no writes or ID generation", () => {
    let generated = 0;
    expect(buildAvailability(form([]), () => { generated++; return crypto.randomUUID(); }).ok).toBe(false);
    expect(generated).toBe(0);
  });
  it("rejects invalid, duplicate and non-integer weekdays", () => {
    for (const weekdays of [[7], [-1], [1.5], [0, 0]]) expect(build(form(weekdays)).ok).toBe(false);
  });
  it("rejects missing, malformed or out-of-range times", () => {
    for (const value of ["", "24:00", "09:60", "9:00", "<script>"]) {
      expect(build(form([0], value)).ok).toBe(false);
      expect(build(form([0], "09:00", value)).ok).toBe(false);
    }
  });
  it("rejects equal start and end times, including midnight", () => {
    expect(build(form([0], "09:00", "09:00")).ok).toBe(false);
    expect(build(form([0], "00:00", "00:00")).ok).toBe(false);
  });
  it("creates one distinct rule per selected day, Sunday first, with exact minutes", () => {
    const rules = records(form([6, 0, 2]));
    expect(rules.map((rule) => rule.weekday)).toEqual([0, 2, 6]);
    expect(new Set(rules.map((rule) => rule.id)).size).toBe(3);
    expect(rules[0]).toMatchObject({ startMin: 547, endMin: 1020, endsNextDay: false });
  });
  it("maps an earlier end time to overnight on the selected starting day", () => {
    expect(records(form([6], "22:00", "02:00"))[0]).toMatchObject({ weekday: 6, startMin: 1320, endMin: 120, endsNextDay: true });
  });
  it("maps midnight to the existing exclusive end boundary without invalid endMin zero", () => {
    expect(records(form([0], "22:00", "00:00"))[0]).toMatchObject({ startMin: 1320, endMin: 1440, endsNextDay: false });
  });
});

describe("availability creation through existing stores", () => {
  it("persists guest rules and notifies the display without changing other sections or keys", () => {
    const { kv, map } = memory(); map.set("task-sentinel", "unchanged");
    const guest = new GuestPlannerStore(kv); let notified = 0;
    guest.subscribe(() => { notified++; });
    const before = guest.get(); const rules = records();
    expect(saveAvailability(guest, rules).ok).toBe(true);
    expect(new GuestPlannerStore(kv).get().availability).toEqual(rules);
    expect(notified).toBe(2);
    expect(guest.get().events).toBe(before.events);
    expect(guest.get().exceptions).toBe(before.exceptions);
    expect(guest.get().categories).toBe(before.categories);
    expect(guest.get().settings).toBe(before.settings);
    expect([...map.keys()].sort()).toEqual([GUEST_KEY, "task-sentinel"].sort());
    expect(map.get("task-sentinel")).toBe("unchanged");
  });
  it("validates every record before any write", () => {
    const guest = new GuestPlannerStore(memory().kv);
    const rules = records(); const first = rules[0];
    if (!first) throw new Error("Missing fixture");
    expect(saveAvailability(guest, [first, { ...first, id: crypto.randomUUID(), weekday: 7 }]).ok).toBe(false);
    expect(guest.get().availability).toEqual([]);
  });
  it("retries a partially completed guest save with stable IDs and no duplicates", () => {
    const { kv } = memory(); let writes = 0;
    const guest = new GuestPlannerStore({ ...kv, setItem: (key, value) => { if (++writes === 2) throw new Error("full"); kv.setItem(key, value); } });
    const rules = records();
    expect(saveAvailability(guest, rules).ok).toBe(false);
    expect(guest.get().availability).toHaveLength(1);
    expect(saveAvailability(guest, rules).ok).toBe(true);
    expect(new GuestPlannerStore(kv).get().availability).toEqual(rules);
  });
  it("never edits an existing rule when a submitted ID belongs to different content", () => {
    const guest = new GuestPlannerStore(memory().kv); const rules = records();
    expect(saveAvailability(guest, rules).ok).toBe(true);
    const first = rules[0]; if (!first) throw new Error("Missing fixture");
    expect(saveAvailability(guest, [{ ...first, endMin: 1100 }]).ok).toBe(false);
    expect(guest.get().availability).toEqual(rules);
  });
  it("queues cloud rules offline, retries a lost response, and reloads per account (simulated transport)", async () => {
    let online = true;
    const env: Env = { online: () => online, onOnline: () => () => {}, setTimeout, clearTimeout, now: () => "2026-12-09T16:34:00Z" };
    // The shared legacy fixture attaches these methods after construction, so its inferred type omits them.
    const server = fakeServer() as unknown as {
      loseNextResponse: boolean;
      transport(uid: string): PlannerTransport;
      user(uid: string): { availability: Map<string, unknown>; events: Map<string, unknown>; exceptions: Map<string, unknown> };
    };
    const uid = crypto.randomUUID();
    const sync = new PlannerSync(uid, memory().kv, server.transport(uid), env);
    await sync.refresh(); online = false;
    const rules = records(form([0, 6], "22:00", "02:00"));
    try {
      expect(saveAvailability(sync, rules).ok).toBe(true);
      expect(sync.get().availability).toEqual(rules);
      expect(sync.pendingCount()).toBe(2);
      online = true; server.loseNextResponse = true;
      await sync.flush(); await sync.flush(); await sync.refresh();
      expect(sync.pendingCount()).toBe(0);
      expect(server.user(uid).availability.size).toBe(2);
      const reload = new PlannerSync(uid, memory().kv, server.transport(uid), env);
      const other = new PlannerSync(crypto.randomUUID(), memory().kv, server.transport(crypto.randomUUID()), env);
      try {
        await reload.refresh(); await other.refresh();
        expect(reload.get().availability).toEqual(rules);
        expect(other.get().availability).toEqual([]);
        expect(server.user(uid).events.size).toBe(0);
        expect(server.user(uid).exceptions.size).toBe(0);
      } finally { reload.dispose(); other.dispose(); }
    } finally { sync.dispose(); }
  });
});