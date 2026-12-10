// @ts-nocheck -- run with `bun test`
import { describe, expect, it } from "bun:test";
import { emptyData } from "./data";
import { checkLocal, MIN } from "./time";
import { busyForRange, startState, suggestForSubtask, unscheduledSubtasks, SUGGESTION_MAX_COUNT } from "./suggestions";

const TZ = "Asia/Jerusalem";
// 2026-11-15 is a Sunday (weekday 0).
const at = (date, time, tz = TZ) => { const c = checkLocal(date, time, tz); return c.utc; };
const sub = (o = {}) => ({ id: "s1", title: "לכתוב סיכום", done: false, startAt: null, durationMin: 60, ...o });
const list = (subs, o = {}) => ({ id: "t1", title: "לימודים", subtasks: subs, ...o });
const rule = (weekday, startMin, endMin, endsNextDay = false) => ({ id: `a${weekday}-${startMin}`, weekday, startMin, endMin, endsNextDay });
const ev = (o = {}) => ({ id: "e1", title: "פגישה", date: "2026-11-15", startMin: 540, durationMin: 60, weekdays: null, until: null, travelBeforeMin: 0, travelAfterMin: 0, notes: null, splitFromEventId: null, ...o });
const data = (o = {}) => ({ ...emptyData(), availability: [rule(0, 480, 720)], ...o });
const run = (d, tasks, o = {}) => suggestForSubtask(d, tasks, "t1", "s1", { now: at("2026-11-15", "07:00"), tz: TZ, days: 1, ...o });
const times = (r) => r.suggestions.map((s) => s.time);

describe("which subtasks are unscheduled", () => {
  it("classifies stored starts without correcting them", () => {
    expect([null, undefined, ""].map(startState)).toEqual(["none", "none", "none"]);
    expect(startState("2026-11-15")).toBe("date-only");
    expect(startState("2026-11-15T09:00")).toBe("scheduled");
    for (const bad of ["2026-11-15T", "2026-11-15T25:00", "2026-02-30", "2026-02-30T09:00", "15/11/2026", "T09:00", 5, {}]) expect(startState(bad)).toBe("malformed");
  });

  it("lists incomplete subtasks with no valid start, flags problems and changes nothing", () => {
    const tasks = [list([
      sub({ id: "ok" }), sub({ id: "dateonly", startAt: "2026-11-20" }), sub({ id: "bad", startAt: "2026-11-15T25:00" }),
      sub({ id: "nodur", durationMin: null }), sub({ id: "done", done: true }), sub({ id: "sched", startAt: "2026-11-15T09:00" }),
    ]), { id: "t2", title: "ריק" }];
    const before = JSON.stringify(tasks);
    expect(unscheduledSubtasks(tasks).map((u) => [u.subtaskId, u.start, u.storedDate, u.problem])).toEqual([
      ["ok", "none", null, null], ["dateonly", "date-only", "2026-11-20", null], ["bad", "malformed", null, "malformed-start"], ["nodur", "none", null, "missing-duration"],
    ]);
    expect(JSON.stringify(tasks)).toBe(before);
  });
});

describe("suggestions", () => {
  it("returns a bounded list of earliest starts on the 15-minute grid inside availability", () => {
    const r = run(data(), [list([sub()])]);
    expect(r.ok).toBe(true);
    expect(times(r)).toEqual(["08:00", "08:15", "08:30", "08:45", "09:00"]);
    expect(r.suggestions[0]).toMatchObject({ date: "2026-11-15", endDate: "2026-11-15", endTime: "09:00", crossesMidnight: false, onStoredDate: false });
    expect(r.suggestions.every((s) => s.end - s.start === 60 * MIN)).toBe(true);
    expect(times(run(data(), [list([sub()])], { max: 2 }))).toEqual(["08:00", "08:15"]);
    expect(run(data({ availability: [rule(0, 0, 1440)] }), [list([sub({ durationMin: 15 })])], { max: 999 }).suggestions.length).toBe(SUGGESTION_MAX_COUNT);
    // The last start must end by the end of the window.
    expect(times(run(data(), [list([sub({ durationMin: 240 })])]))).toEqual(["08:00"]);
  });

  it("starts no earlier than now and only on quarter hours", () => {
    expect(times(run(data(), [list([sub()])], { now: at("2026-11-15", "09:07"), max: 2 }))).toEqual(["09:15", "09:30"]);
    expect(times(run(data({ availability: [rule(0, 550, 720)] }), [list([sub()])], { max: 1 }))).toEqual(["09:15"]); // window opens 09:10
  });

  it("avoids events, their travel buffers and overlapping events", () => {
    const events = [ev({ travelBeforeMin: 15, travelAfterMin: 30 }), ev({ id: "e2", startMin: 570, durationMin: 45 })]; // 09:00-10:00 (+travel), 09:30-10:15
    const r = run(data({ events }), [list([sub({ durationMin: 45 })])]);
    expect(times(r)).toEqual(["08:00", "10:30", "10:45", "11:00", "11:15"]); // 08:45-09:00 is travel-before; busy until 10:30
    const before = JSON.stringify(events);
    expect(times(run(data({ events }), [list([sub()])]))).toEqual(["10:30", "10:45", "11:00"]);
    expect(JSON.stringify(events)).toBe(before);
  });

  it("applies exceptions: a skipped occurrence frees its time, a changed one blocks its new time", () => {
    const events = [ev({ weekdays: [0], startMin: 480, durationMin: 240 })]; // every Sunday 08:00-12:00
    expect(run(data({ events }), [list([sub()])])).toMatchObject({ ok: false, reason: "no-free-slot" });
    const skip = [{ id: "x1", eventId: "e1", originalDate: "2026-11-15", type: "skip" }];
    expect(times(run(data({ events, exceptions: skip }), [list([sub()])], { max: 1 }))).toEqual(["08:00"]);
    const change = [{ id: "x2", eventId: "e1", originalDate: "2026-11-15", type: "change", newStartMin: 600, newDurationMin: 60 }]; // 10:00-11:00
    expect(times(run(data({ events, exceptions: change }), [list([sub({ durationMin: 120 })])]))).toEqual(["08:00"]);
    const inactive = [{ ...skip[0], deletedAt: "2026-11-01T00:00:00Z" }];
    expect(run(data({ events, exceptions: inactive }), [list([sub()])])).toMatchObject({ ok: false, reason: "no-free-slot" });
  });

  it("counts scheduled subtasks as busy, including completed ones", () => {
    const tasks = [list([sub(), sub({ id: "s2", startAt: "2026-11-15T08:00", durationMin: 90, done: true }), sub({ id: "s3", startAt: "2026-11-15T10:30", durationMin: 60 })])];
    const before = JSON.stringify(tasks);
    expect(times(run(data(), tasks))).toEqual(["09:30"]); // 08:00-09:30 done, 10:30-11:30 scheduled, window ends 12:00
    expect(JSON.stringify(tasks)).toBe(before);
    expect(busyForRange(data(), tasks, "2026-11-15", "2026-11-16", TZ).map((b) => b.source).sort()).toEqual(["task:s2", "task:s3"]);
  });

  it("supports overnight availability and checks the real end against the due date", () => {
    const d = data({ availability: [rule(6, 1320, 120, true)] }); // Saturday 22:00 to 02:00 next day
    const now = at("2026-11-14", "12:00");
    const r = run(d, [list([sub({ durationMin: 180 })])], { now });
    expect(times(r)).toEqual(["22:00", "22:15", "22:30", "22:45", "23:00"]);
    expect(r.suggestions[0]).toMatchObject({ date: "2026-11-14", endDate: "2026-11-15", endTime: "01:00", crossesMidnight: true });
    // Due Saturday: the end may touch midnight but not pass it.
    expect(times(run(d, [list([sub({ durationMin: 120, dueDate: "2026-11-14" })])], { now }))).toEqual(["22:00"]);
    expect(run(d, [list([sub({ durationMin: 180, dueDate: "2026-11-14" })])], { now })).toMatchObject({ ok: false, reason: "no-slot-before-due" });
    // The part after midnight of the previous day's window is usable today.
    expect(times(run(d, [list([sub({ durationMin: 60 })])], { now: at("2026-11-15", "00:10") }))).toEqual(["00:15", "00:30", "00:45", "01:00"]);
  });

  it("counts busy time from neighbouring dates", () => {
    const whole = data({ availability: [rule(0, 0, 1440)] });
    const now = at("2026-11-15", "00:00");
    // Friday 23:30 for 24h with 10h travel after: busy until Sunday 09:30.
    const long = [ev({ date: "2026-11-13", startMin: 1410, durationMin: 1440, travelAfterMin: 600 })];
    expect(times(run(whole, [list([sub()])], { now, max: 1 }))).toEqual(["00:00"]);
    expect(times(run(data({ ...whole, events: long }), [list([sub()])], { now, max: 1 }))).toEqual(["09:30"]);
    // Saturday 23:00-02:00 overnight blocks Sunday's first two hours.
    const overnight = [ev({ date: "2026-11-14", startMin: 1380, durationMin: 180 })];
    expect(times(run(data({ ...whole, events: overnight }), [list([sub()])], { now, max: 1 }))).toEqual(["02:00"]);
    // Monday 00:30 with an hour of travel before blocks Sunday from 23:30; a subtask scheduled Monday 00:00 does too.
    const next = [ev({ date: "2026-11-16", startMin: 30, travelBeforeMin: 60 }), ev({ id: "e3", startMin: 0, durationMin: 1320 })]; // Sunday busy 00:00-22:00
    expect(times(run(data({ ...whole, events: next }), [list([sub()])], { now }))).toEqual(["22:00", "22:15", "22:30"]);
    const tasks = [list([sub(), sub({ id: "s2", startAt: "2026-11-16T00:00", durationMin: 30 })])];
    expect(times(run(data({ ...whole, events: [next[1]] }), tasks, { now }))).toEqual(["22:00", "22:15", "22:30", "22:45", "23:00"]);
  });

  it("skips days off and looks ahead over several days", () => {
    const d = data({ availability: [rule(0, 480, 540), rule(1, 480, 540)], settings: { ...emptyData().settings, suggestionDaysOff: [0] } });
    const r = run(d, [list([sub()])], { days: 14 });
    expect(r.suggestions.map((s) => `${s.date} ${s.time}`)).toEqual(["2026-11-16 08:00", "2026-11-23 08:00"]);
    expect(run(data({ settings: { ...emptyData().settings, suggestionDaysOff: [0] } }), [list([sub()])])).toMatchObject({ ok: false, reason: "no-availability" });
  });

  it("is safe across clock changes", () => {
    // Spring: Friday 2026-03-27, 02:00-03:00 does not exist in Israel.
    const spring = run(data({ availability: [rule(5, 0, 300)] }), [list([sub()])], { now: at("2026-03-27", "00:00"), max: 20 });
    expect(times(spring).some((t) => t.startsWith("02:"))).toBe(false);
    expect(times(spring)).toContain("01:00"); expect(times(spring)).toContain("03:00");
    expect(spring.suggestions.find((s) => s.time === "01:00")).toMatchObject({ endTime: "03:00" }); // one real hour
    expect(spring.suggestions.every((s) => s.end - s.start === 60 * MIN)).toBe(true);
    // Autumn: Sunday 2026-10-25, 01:00-02:00 happens twice; no start is offered inside it.
    const autumn = run(data({ availability: [rule(0, 0, 300)] }), [list([sub({ durationMin: 30 })])], { now: at("2026-10-25", "00:00"), max: 20 });
    expect(times(autumn).some((t) => t.startsWith("01:"))).toBe(false);
    expect(times(autumn)).toContain("00:30"); expect(times(autumn)).toContain("02:00");
    expect(autumn.suggestions.every((s) => s.end - s.start === 30 * MIN)).toBe(true);
    // Another zone: New York spring change, Sunday 2026-03-08.
    const ny = suggestForSubtask(data({ availability: [rule(0, 60, 240)] }), [list([sub()])], "t1", "s1", { now: at("2026-03-08", "00:00", "America/New_York"), tz: "America/New_York", days: 1, max: 20 });
    expect(times(ny)).toEqual(["01:00", "01:15", "01:30", "01:45", "03:00"]); // 02:00-03:00 does not exist; the window ends 04:00
  });

  it("keeps a date-only start as it is and still suggests", () => {
    const tasks = [list([sub({ startAt: "2026-11-22", durationMin: 240 })])]; // fits once per Sunday
    const before = JSON.stringify(tasks);
    const r = run(data(), tasks, { days: 14, max: 6 });
    expect(r).toMatchObject({ ok: true, storedDate: "2026-11-22" });
    expect(r.suggestions.map((s) => [s.date, s.time, s.onStoredDate])).toEqual([["2026-11-15", "08:00", false], ["2026-11-22", "08:00", true]]);
    expect(JSON.stringify(tasks)).toBe(before);
  });

  it("explains why nothing can be suggested", () => {
    const reason = (s, d = data(), o = {}) => { const r = run(d, [list([sub(s)])], o); expect(r.ok).toBe(false); expect(r.message.length).toBeGreaterThan(0); return r.reason; };
    expect(suggestForSubtask(data(), [list([sub()])], "t1", "nope", { now: 0, tz: TZ }).reason).toBe("not-found");
    expect(suggestForSubtask(data(), [{ id: "t1", title: "x" }], "t1", "s1", { now: 0, tz: TZ }).reason).toBe("not-found");
    expect(reason({ done: true })).toBe("completed");
    expect(reason({ startAt: "2026-11-15T09:00" })).toBe("already-scheduled");
    for (const startAt of ["2026-11-15T25:00", "2026-02-30", "15/11/2026 09:00", "2026-11-15T"]) expect(reason({ startAt })).toBe("malformed-start");
    for (const durationMin of [null, undefined, 0]) expect(reason({ durationMin })).toBe("missing-duration"); // never the 30-minute fallback
    for (const durationMin of [-5, 1.5, NaN, Infinity, "60"]) expect(reason({ durationMin })).toBe("invalid-duration");
    expect(reason({ dueDate: "2026-02-30" })).toBe("invalid-due-date");
    expect(reason({ dueDate: "2026-11-14" })).toBe("due-passed");
    expect(reason({}, data({ availability: [] }))).toBe("no-availability");
    expect(reason({}, data({ availability: [{ id: "bad", weekday: 0, startMin: 600, endMin: 500, endsNextDay: false }] }))).toBe("no-availability");
    expect(reason({}, data(), { tz: "Not/AZone" })).toBe("invalid-time-zone");
    expect(reason({}, data(), { now: NaN })).toBe("invalid-input");
    expect(reason({ durationMin: 300 })).toBe("no-free-slot"); // longer than the window
    expect(reason({}, data(), { now: at("2026-11-15", "11:30") })).toBe("no-free-slot");
    expect(reason({ dueDate: "2026-11-15" }, data({ availability: [rule(1, 480, 720)] }), { days: 3 })).toBe("no-slot-before-due");
    // A due date today still works when the slot ends in time.
    expect(times(run(data(), [list([sub({ dueDate: "2026-11-15" })])], { max: 1 }))).toEqual(["08:00"]);
  });

  it("does not change planner data or tasks", () => {
    const d = data({ events: [ev({ weekdays: [0, 1] })], exceptions: [{ id: "x1", eventId: "e1", originalDate: "2026-11-16", type: "skip" }] });
    const tasks = [list([sub(), sub({ id: "s2", startAt: "2026-11-15T10:00", durationMin: null })])];
    const before = JSON.stringify([d, tasks]);
    const r = run(d, tasks, { days: 14 });
    expect(times(r)[0]).toBe("08:00");
    expect(JSON.stringify([d, tasks])).toBe(before);
  });
});
