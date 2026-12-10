// @ts-nocheck -- run with `bun test`
import { describe, expect, it } from "bun:test";
import { emptyData } from "./data";
import { checkLocal } from "./time";
import { suggestForSubtask } from "./suggestions";
import { proposalFrom } from "./acceptance";
import { ACCEPT_TEXT, createAcceptor, withAcceptedStart } from "./accept";

const TZ = "Asia/Jerusalem";
const at = (date, time) => checkLocal(date, time, TZ).utc;
const NOW = at("2026-11-15", "07:00"); // a Sunday
const sub = (o = {}) => ({ id: "s1", title: "לכתוב סיכום", done: false, startAt: null, durationMin: 60, dueDate: "2026-11-20", ...o });
const list = (subs, o = {}) => ({ id: "t1", title: "לימודים", groupId: "g1", subtasks: subs, ...o });
const other = () => list([sub({ id: "s9", title: "אחר", startAt: "2026-11-16T10:00", durationMin: 30 })], { id: "t2", title: "בית" });
const rule = (weekday, startMin, endMin) => ({ id: `a${weekday}`, weekday, startMin, endMin, endsNextDay: false });
const data = (o = {}) => ({ ...emptyData(), availability: [rule(0, 480, 720)], ...o });
const ev = (o = {}) => ({ id: "e1", title: "פגישה", date: "2026-11-15", startMin: 480, durationMin: 60, weekdays: null, until: null, travelBeforeMin: 0, travelAfterMin: 0, notes: null, splitFromEventId: null, ...o });
const zones = (o = {}) => ({ planner: TZ, device: TZ, reminder: "none", ...o });
const propose = (tasks, d = data()) => { const r = suggestForSubtask(d, tasks, "t1", "s1", { now: NOW, tz: TZ, days: 1 }); return proposalFrom(r, r.suggestions[0]); };

/** A fake app: holds the task list like the page does and counts every read and save. */
function app(tasks, o = {}) {
  const a = { tasks, saves: 0, reads: { planner: 0, zones: 0, remote: 0 } };
  a.deps = {
    now: () => NOW,
    currentTasks: () => a.tasks,
    remoteTasks: null,
    plannerData: async () => { a.reads.planner++; return data(); },
    zones: async () => { a.reads.zones++; return zones(); },
    update: (fn) => { const next = fn(a.tasks); if (next !== a.tasks) a.saves++; a.tasks = next; return next; },
    timeoutMs: 50,
    ...o,
  };
  return a;
}
const blocked = (r, reason) => { expect(r).toEqual({ ok: false, reason, message: ACCEPT_TEXT[reason] }); expect(r.message).toMatch(/[א-ת]/); };
const cloud = (remote) => ({ remoteTasks: async () => remote });

describe("accepting a slot", () => {
  it("sets only the chosen subtask's startAt and keeps every other field and record", async () => {
    const start = [list([sub({ note: "x" }), sub({ id: "s2", title: "שני" })]), other()];
    const a = app(start), p = propose(start);
    const r = await createAcceptor()(p, a.deps);
    expect(r).toEqual({ ok: true, taskId: "t1", subtaskId: "s1", startAt: "2026-11-15T08:00", endDate: "2026-11-15", endTime: "09:00", crossesMidnight: false });
    expect(a.tasks[0].subtasks[0]).toEqual({ ...start[0].subtasks[0], startAt: "2026-11-15T08:00" });
    expect({ ...a.tasks[0], subtasks: null }).toEqual({ ...start[0], subtasks: null });
    expect(a.tasks[0].subtasks[1]).toBe(start[0].subtasks[1]);
    expect(a.tasks[1]).toBe(start[1]);
    expect(start[0].subtasks[0].startAt).toBe(null); // the earlier list was not mutated
    expect(a.saves).toBe(1);
    expect(a.reads).toEqual({ planner: 1, zones: 1, remote: 0 });
  });

  it("replaces a saved date-only value only with the confirmed slot", async () => {
    const start = [list([sub({ startAt: "2026-11-22" })])];
    const a = app(start);
    expect(await createAcceptor()(propose(start), a.deps)).toMatchObject({ ok: true, startAt: "2026-11-15T08:00" });
    expect(a.tasks[0].subtasks[0].startAt).toBe("2026-11-15T08:00");
  });

  it("works the same for a synced account when the server copy agrees", async () => {
    const start = [list([sub()])];
    const a = app(start, cloud([list([sub()])]));
    expect(await createAcceptor()(propose(start), a.deps)).toMatchObject({ ok: true });
    expect(a.saves).toBe(1);
  });
});

describe("blocked without saving", () => {
  const start = () => [list([sub()]), other()];
  const never = async (o, tasksNow) => { const a = app(tasksNow ?? start(), o); const r = await createAcceptor()(propose(start()), a.deps); expect(a.saves).toBe(0); return r; };

  it("never overwrites a subtask that was scheduled, completed or changed after the suggestion was shown", async () => {
    const kept = [list([sub({ startAt: "2026-11-18T10:00" })])];
    const a = app(kept);
    blocked(await createAcceptor()(propose(start()), a.deps), "already-scheduled");
    expect(a.tasks).toBe(kept); expect(a.saves).toBe(0);
    blocked(await never({}, [list([sub({ done: true })])]), "completed");
    blocked(await never({}, [list([sub({ durationMin: 90 })])]), "duration-changed");
    blocked(await never({}, [list([sub({ dueDate: "2026-11-25" })])]), "due-date-changed");
    blocked(await never({}, []), "not-found");
  });

  it("blocks when fresh planner data or the fresh task list shows the slot is taken", async () => {
    blocked(await never({ plannerData: async () => data({ events: [ev()] }) }), "slot-taken");
    blocked(await never({ plannerData: async () => data({ availability: [rule(0, 600, 720)] }) }), "slot-outside-availability");
    blocked(await never({}, [list([sub()]), list([sub({ id: "s9", startAt: "2026-11-15T08:30", durationMin: 30 })], { id: "t2" })]), "slot-taken");
    blocked(await never({ now: () => at("2026-11-15", "08:01") }), "slot-passed");
  });

  it("blocks on what the server copy shows for a synced account", async () => {
    blocked(await never(cloud([list([sub({ startAt: "2026-11-17T09:00" })])])), "already-scheduled");
    blocked(await never(cloud([list([sub()]), list([sub({ id: "s9", startAt: "2026-11-15T08:00", durationMin: 30, done: true })], { id: "t2" })])), "slot-taken");
    blocked(await never(cloud([list([sub({ durationMin: 45 })])])), "duration-changed");
    blocked(await never(cloud([])), "not-synced");
    blocked(await never({ remoteTasks: async () => { throw new Error("offline"); } }), "tasks-unavailable");
    blocked(await never({ remoteTasks: () => new Promise(() => {}) }), "tasks-unavailable");
  });

  it("blocks when the planner data cannot be read", async () => {
    blocked(await never({ plannerData: async () => null }), "planner-unavailable");
    blocked(await never({ plannerData: async () => { throw new Error("x"); } }), "planner-unavailable");
    blocked(await never({ plannerData: () => new Promise(() => {}) }), "planner-unavailable");
  });

  it("uses the notification settings read at that moment", async () => {
    blocked(await never({ zones: async () => zones({ reminder: { tz: "America/New_York" } }) }), "reminder-zone-mismatch");
    blocked(await never({ zones: async () => zones({ reminder: "unknown" }) }), "reminder-zone-unknown");
    blocked(await never({ zones: async () => zones({ reminder: "missing" }) }), "reminder-zone-missing");
    blocked(await never({ zones: async () => { throw new Error("x"); } }), "reminder-zone-unknown");
    blocked(await never({ zones: async () => zones({ device: "Europe/London" }) }), "device-zone-mismatch");
  });

  it("reports a save that did not land instead of claiming success", async () => {
    const a = app(start());
    a.deps.update = () => a.tasks; // the list changed under the save, so the updater left it alone
    blocked(await createAcceptor()(propose(start()), a.deps), "not-saved");
    const b = app(start());
    b.deps.update = () => { throw new Error("boom"); };
    blocked(await createAcceptor()(propose(start()), b.deps), "not-saved");
  });
});

describe("duplicate submissions", () => {
  it("refuses a second call while the first is running and saves once", async () => {
    const start = [list([sub()])];
    let release;
    const a = app(start, { plannerData: () => new Promise((res) => { release = () => res(data()); }) });
    const accept = createAcceptor(), p = propose(start);
    const first = accept(p, a.deps), second = accept(p, a.deps);
    blocked(await second, "in-progress");
    release();
    expect(await first).toMatchObject({ ok: true });
    expect(a.saves).toBe(1);
  });

  it("refuses the same slot again once the subtask is scheduled, leaving the saved time", async () => {
    const start = [list([sub()])];
    const a = app(start), accept = createAcceptor(), p = propose(start);
    expect(await accept(p, a.deps)).toMatchObject({ ok: true });
    const saved = a.tasks;
    blocked(await accept({ ...p, time: "09:00", start: at("2026-11-15", "09:00"), end: at("2026-11-15", "10:00") }, a.deps), "already-scheduled");
    expect(a.tasks).toBe(saved); expect(a.saves).toBe(1);
  });
});

describe("withAcceptedStart", () => {
  const p = propose([list([sub()])]);
  const same = (tasks, startAt = "2026-11-15T08:00") => expect(withAcceptedStart(tasks, p, startAt)).toBe(tasks);
  it("returns the very same list unless the subtask is still the unscheduled one the proposal was made for", () => {
    same([list([sub({ startAt: "2026-11-18T10:00" })])]);
    same([list([sub({ done: true })])]);
    same([list([sub({ durationMin: 30 })])]);
    same([list([sub({ dueDate: null })])]);
    same([list([sub({ startAt: "2026-11-22" })])]); // a date was saved after the suggestion
    same([list([sub({ startAt: "tomorrow" })])]);
    same([list([sub({ id: "zz" })])]);
    same([list([sub()])], "2026-11-15"); // never writes anything but a full date and time
    same([list([sub()])], "2026-02-30T08:00");
  });
});
