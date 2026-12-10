// @ts-nocheck -- run with `bun test`
import { describe, expect, it } from "bun:test";
import { emptyData } from "./data";
import { PlannerNetworkError, PlannerSync } from "./sync";
import { freshCloudData, initialStage, nextStage, STAGE_TEXT, trackReads } from "./accept-safety";

const memKV = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }; };
const env = () => ({ online: () => true, onOnline: () => () => {}, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms ?? 0, 20)), clearTimeout: (t) => clearTimeout(t), now: () => "2026-11-18T00:00:00Z" });
const snap = (o = {}) => ({ planner_categories: [], planner_events: [], planner_event_exceptions: [], planner_availability: [], settings: null, ...o });
/** A fake server whose next reads can be made to fail, hang or change. */
function server() {
  const s = { mode: "ok", calls: 0, data: snap() };
  s.transport = { subscribe: () => () => {}, apply: async () => [], fetchAll: async () => {
    s.calls++;
    if (s.mode === "network") throw new PlannerNetworkError("down");
    if (s.mode === "refused") throw new Error("permission denied");
    if (s.mode === "hang") return new Promise(() => {});
    return s.data;
  } };
  return s;
}
async function setup(o = {}) {
  const srv = server(), { transport, reads } = trackReads(srv.transport);
  const sync = new PlannerSync("u1", o.kv ?? memKV(), transport, env(), { timeoutMs: 10 });
  if (o.load !== false) await sync.refresh();
  return { srv, reads, sync };
}

describe("refreshing planner data before acceptance", () => {
  it("returns the data only after a new successful server read", async () => {
    const { srv, reads, sync } = await setup();
    const before = srv.calls;
    const d = await freshCloudData(sync, reads, true);
    expect(d).toEqual(sync.get()); expect(d.events).toEqual(emptyData().events);
    expect(srv.calls).toBe(before + 1);
  });

  it("returns null, never the cached copy, when the read fails, is refused or times out", async () => {
    for (const mode of ["network", "refused", "hang"]) {
      const { srv, reads, sync } = await setup();
      expect(sync.get()).toBeTruthy(); // a cached copy exists and would have been usable
      srv.mode = mode;
      expect(await freshCloudData(sync, reads, true)).toBe(null);
    }
  });

  it("returns null when offline or when the device cache is unreadable, without reading", async () => {
    const a = await setup();
    const calls = a.srv.calls;
    expect(await freshCloudData(a.sync, a.reads, false)).toBe(null);
    expect(a.srv.calls).toBe(calls);
    const kv = memKV(); kv.setItem("planner-cloud-v1-u1", "{broken");
    const b = await setup({ kv, load: false });
    expect(b.sync.recoveryRequired()).toBe(true);
    expect(await freshCloudData(b.sync, b.reads, true)).toBe(null);
    expect(b.srv.calls).toBe(0);
  });

  it("does not count an older read that finishes late as this refresh", async () => {
    const { srv, reads, sync } = await setup();
    let release; const real = srv.transport.fetchAll;
    srv.transport.fetchAll = () => new Promise((res) => { release = () => res(snap()); });
    expect(await freshCloudData(sync, reads, true)).toBe(null); // timed out, still running
    srv.transport.fetchAll = () => { release(); return new Promise(() => {}); }; // the old read lands while the new one hangs
    expect(await freshCloudData(sync, reads, true)).toBe(null);
    srv.transport.fetchAll = real;
    expect(await freshCloudData(sync, reads, true)).toBeTruthy();
  });

  it("recovers on the next attempt once the server answers again", async () => {
    const { srv, reads, sync } = await setup();
    srv.mode = "network";
    expect(await freshCloudData(sync, reads, true)).toBe(null);
    srv.mode = "ok";
    expect(await freshCloudData(sync, reads, true)).toBeTruthy();
  });
});

describe("saved on this device versus synced", () => {
  const AT = "2026-11-15T08:00";
  const run = (start, steps) => steps.reduce((st, [sync, startAt = AT]) => nextStage(st, sync, startAt, AT), start);

  it("guest and device-only tasks stay 'device' and never claim a sync", () => {
    expect(initialStage(null)).toBe("device"); expect(initialStage("local")).toBe("device");
    expect(run("device", [["synced"], ["pending"], ["error"]])).toBe("device");
    expect(STAGE_TEXT.device).toBe("");
  });

  it("a synced account starts as waiting, whatever the status was at that moment", () => {
    for (const s of ["synced", "pending", "syncing", "offline", "error", "loading"]) expect(initialStage(s)).toBe("waiting");
  });

  it("does not claim success from a 'synced' that may predate the save", () => {
    expect(run("waiting", [["synced"], ["synced"]])).toBe("waiting");
  });

  it("claims success only after the sync was seen holding the change and then reports synced", () => {
    expect(run("waiting", [["pending"]])).toBe("pending");
    expect(run("waiting", [["synced"], ["pending"], ["syncing"]])).toBe("pending");
    expect(run("waiting", [["pending"], ["syncing"], ["synced"]])).toBe("synced");
    expect(run("waiting", [["pending"], ["syncing"], ["pending"], ["syncing"], ["synced"]])).toBe("synced");
  });

  it("reports offline and failed sync as saved on this device only, and success after a later retry", () => {
    expect(run("waiting", [["offline"]])).toBe("offline");
    expect(run("waiting", [["pending"], ["syncing"], ["error"]])).toBe("error");
    expect(run("waiting", [["pending"], ["error"], ["syncing"], ["synced"]])).toBe("synced");
    expect(run("waiting", [["offline"], ["syncing"], ["synced"]])).toBe("synced");
  });

  it("never reports synced when the subtask no longer holds the accepted start", () => {
    expect(run("waiting", [["pending"], ["synced", "2026-11-16T09:00"]])).toBe("changed");
    expect(run("waiting", [["pending"], ["synced", null]])).toBe("changed");
    expect(run("waiting", [["pending"], ["syncing", "2026-11-16T09:00"], ["synced"]])).toBe("changed");
  });

  it("only the synced text says it reached the account; every text is Hebrew", () => {
    for (const k of ["waiting", "pending", "offline", "error", "changed"]) { expect(STAGE_TEXT[k]).toMatch(/[א-ת]/); expect(STAGE_TEXT[k]).not.toContain("סונכרן עם החשבון."); }
    expect(STAGE_TEXT.synced).toBe("השיבוץ סונכרן עם החשבון.");
  });
});
