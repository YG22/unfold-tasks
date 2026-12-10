// @ts-nocheck -- run with `bun test`
import { describe, expect, it } from "bun:test";
import { emptyData } from "./data";
import { checkLocal, MIN } from "./time";
import { suggestForSubtask } from "./suggestions";
import { ACCEPTANCE_TEXT, checkAcceptance, proposalFrom } from "./acceptance";

const TZ = "Asia/Jerusalem";
// 2026-11-15 is a Sunday (weekday 0).
const at = (date, time, tz = TZ) => checkLocal(date, time, tz).utc;
const sub = (o = {}) => ({ id: "s1", title: "לכתוב סיכום", done: false, startAt: null, durationMin: 60, ...o });
const list = (subs, o = {}) => ({ id: "t1", title: "לימודים", subtasks: subs, ...o });
const rule = (weekday, startMin, endMin, endsNextDay = false) => ({ id: `a${weekday}-${startMin}`, weekday, startMin, endMin, endsNextDay });
const ev = (o = {}) => ({ id: "e1", title: "פגישה", date: "2026-11-15", startMin: 540, durationMin: 60, weekdays: null, until: null, travelBeforeMin: 0, travelAfterMin: 0, notes: null, splitFromEventId: null, ...o });
const data = (o = {}) => ({ ...emptyData(), availability: [rule(0, 480, 720)], ...o });
const NOW = at("2026-11-15", "07:00");
const zones = (o = {}) => ({ planner: TZ, device: TZ, reminder: { tz: TZ }, ...o });
/** The first slot the calculator offers, as the proposal a screen would keep. */
const propose = (d, tasks, o = {}) => { const r = suggestForSubtask(d, tasks, "t1", "s1", { now: NOW, tz: TZ, days: 1, ...o }); return proposalFrom(r, r.suggestions[0]); };
const check = (d, tasks, p, o = {}) => checkAcceptance(d, tasks, p, { now: NOW, zones: zones(), ...o });
const blocked = (r, reason) => { expect(r).toEqual({ ok: false, reason, message: ACCEPTANCE_TEXT[reason] }); expect(r.message).toMatch(/[א-ת]/); };

describe("accepting an unchanged suggestion", () => {
  it("passes and reports the value that would be saved, without changing anything", () => {
    const d = data(), tasks = [list([sub({ dueDate: "2026-11-20" })])];
    const before = JSON.stringify([d, tasks]);
    const p = propose(d, tasks);
    expect(check(d, tasks, p)).toEqual({ ok: true, taskId: "t1", subtaskId: "s1", startAt: "2026-11-15T08:00", start: at("2026-11-15", "08:00"), end: at("2026-11-15", "09:00"), endDate: "2026-11-15", endTime: "09:00", crossesMidnight: false });
    expect(JSON.stringify([d, tasks])).toBe(before);
  });

  it("keeps a date-only subtask's saved date as the basis and still passes on another day", () => {
    const tasks = [list([sub({ startAt: "2026-11-22" })])];
    const p = propose(data(), tasks);
    expect(p.storedDate).toBe("2026-11-22");
    expect(check(data(), tasks, p)).toMatchObject({ ok: true, startAt: "2026-11-15T08:00" });
  });
});

describe("stale suggestions", () => {
  const p = propose(data(), [list([sub({ dueDate: "2026-11-20" })])]);
  const now = (o) => [list([sub({ dueDate: "2026-11-20", ...o })])];
  it("blocks when the subtask is gone, completed or already scheduled", () => {
    blocked(check(data(), [], p), "not-found");
    blocked(check(data(), [list([sub({ id: "other" })])], p), "not-found");
    blocked(check(data(), now({ done: true }), p), "completed");
    blocked(check(data(), now({ startAt: "2026-11-16T10:00" }), p), "already-scheduled");
    blocked(check(data(), now({ startAt: "2026-11-15T25:00" }), p), "malformed-start");
  });
  it("blocks when duration, due date or the saved date changed since the suggestion", () => {
    blocked(check(data(), now({ durationMin: 45 }), p), "duration-changed");
    blocked(check(data(), now({ durationMin: null }), p), "missing-duration");
    blocked(check(data(), now({ dueDate: "2026-11-21" }), p), "due-date-changed");
    blocked(check(data(), now({ dueDate: null }), p), "due-date-changed");
    blocked(check(data(), now({ startAt: "2026-11-18" }), p), "stored-date-changed");
    const dated = [list([sub({ startAt: "2026-11-22" })])], pd = propose(data(), dated);
    blocked(check(data(), [list([sub({ startAt: "2026-11-23" })])], pd), "stored-date-changed");
    blocked(check(data(), [list([sub()])], pd), "stored-date-changed");
  });
  it("blocks a slot that has passed or whose due date has passed", () => {
    blocked(check(data(), now(), p, { now: at("2026-11-15", "08:01") }), "slot-passed");
    expect(check(data(), now(), p, { now: at("2026-11-15", "08:00") }).ok).toBe(true);
    const far = { ...p, date: "2026-11-22", start: at("2026-11-22", "08:00"), end: at("2026-11-22", "09:00") };
    blocked(check(data(), now(), far), "slot-after-due");
    blocked(check(data(), now(), far, { now: at("2026-11-21", "00:00") }), "due-passed");
  });
  it("blocks a proposal that was altered or is not a real grid slot", () => {
    for (const bad of [{ ...p, time: "08:07" }, { ...p, end: p.end + MIN }, { ...p, start: p.start + 15 * MIN }, { ...p, date: "2026-02-30" }, { ...p, time: "24:00" }, { ...p, durationMin: 0 }, null])
      blocked(check(data(), now(), bad), "invalid-proposal");
    blocked(checkAcceptance(data(), now(), p, { now: NaN, zones: zones() }), "invalid-proposal");
  });
});

describe("conflicts after recalculating", () => {
  const tasks = [list([sub()])], p = propose(data(), tasks); // Sunday 08:00-09:00
  it("blocks when a new event, its travel time or a changed occurrence now overlaps", () => {
    blocked(check(data({ events: [ev({ startMin: 510 })] }), tasks, p), "slot-taken");
    blocked(check(data({ events: [ev({ startMin: 540, travelBeforeMin: 15 })] }), tasks, p), "slot-taken");
    expect(check(data({ events: [ev({ startMin: 540 })] }), tasks, p).ok).toBe(true); // touching is not overlapping
    const weekly = [ev({ weekdays: [0], startMin: 600 })];
    const moved = [{ id: "x1", eventId: "e1", originalDate: "2026-11-15", type: "change", newStartMin: 480, newDurationMin: 30 }];
    expect(check(data({ events: weekly }), tasks, p).ok).toBe(true);
    blocked(check(data({ events: weekly, exceptions: moved }), tasks, p), "slot-taken");
    // An overnight event from the day before that runs into the slot.
    blocked(check(data({ events: [ev({ date: "2026-11-14", startMin: 1380, durationMin: 600 })] }), tasks, p), "slot-taken");
  });
  it("blocks when another subtask was scheduled there, completed ones included", () => {
    blocked(check(data(), [list([sub(), sub({ id: "s2", startAt: "2026-11-15T08:30", durationMin: 30 })])], p), "slot-taken");
    blocked(check(data(), [list([sub(), sub({ id: "s2", startAt: "2026-11-15T07:30", durationMin: 60, done: true })])], p), "slot-taken");
    blocked(check(data(), [list([sub(), sub({ id: "s2", startAt: "2026-11-15T08:45", durationMin: null })])], p), "slot-taken"); // drawn 30 minutes
    expect(check(data(), [list([sub(), sub({ id: "s2", startAt: "2026-11-15T09:00", durationMin: 30 })])], p).ok).toBe(true);
  });
  it("blocks when availability changed", () => {
    blocked(check(data({ availability: [rule(0, 510, 720)] }), tasks, p), "slot-outside-availability");
    blocked(check(data({ availability: [rule(1, 480, 720)] }), tasks, p), "slot-outside-availability");
    blocked(check(data({ availability: [] }), tasks, p), "no-availability");
    blocked(check(data({ availability: [rule(0, 480, 720), rule(1, 480, 720)], settings: { ...emptyData().settings, suggestionDaysOff: [0] } }), tasks, p), "slot-day-off");
  });
});

describe("time zones", () => {
  const tasks = [list([sub()])], p = propose(data(), tasks);
  it("passes when every zone reads the saved time as the same moment", () => {
    expect(check(data(), tasks, p, { zones: zones({ device: "Asia/Tel_Aviv", reminder: { tz: "Asia/Tel_Aviv" } }) }).ok).toBe(true);
    expect(check(data(), tasks, p, { zones: zones({ reminder: "none" }) }).ok).toBe(true);
    expect(check(data(), tasks, p, { zones: zones({ device: "Europe/Athens" }) }).ok).toBe(true); // same clock on this date
  });
  it("blocks when the device or the reminders would read the time differently", () => {
    blocked(check(data(), tasks, p, { zones: zones({ device: "America/New_York" }) }), "device-zone-mismatch");
    blocked(check(data(), tasks, p, { zones: zones({ reminder: { tz: "Europe/London" } }) }), "reminder-zone-mismatch");
    blocked(check(data(), tasks, p, { zones: zones({ reminder: "unknown" }) }), "reminder-zone-unknown");
    blocked(check(data(), tasks, p, { zones: zones({ planner: "Not/AZone" }) }), "invalid-time-zone");
    blocked(check(data(), tasks, p, { zones: zones({ reminder: { tz: "Not/AZone" } }) }), "reminder-zone-invalid");
    blocked(check(data(), tasks, p, { zones: zones({ reminder: "missing" }) }), "reminder-zone-missing");
    blocked(check(data(), tasks, p, { zones: zones({ device: "" }) }), "invalid-time-zone");
    // A planner zone that differs from the device blocks even when the slot itself is free.
    const ny = suggestForSubtask(data(), tasks, "t1", "s1", { now: NOW, tz: "America/New_York", days: 8 });
    blocked(check(data(), tasks, proposalFrom(ny, ny.suggestions[0]), { zones: zones({ planner: "America/New_York" }) }), "device-zone-mismatch");
  });
  it("blocks zones that agree most of the year but not on this date", () => {
    // Israel moves its clock on Friday 2027-03-26, Greece on Sunday 2027-03-28.
    const d = data({ availability: [rule(6, 480, 720)] }), now = at("2027-03-26", "12:00");
    const r = suggestForSubtask(d, tasks, "t1", "s1", { now, tz: TZ, days: 2 }), sat = proposalFrom(r, r.suggestions[0]);
    expect(sat).toMatchObject({ date: "2027-03-27", time: "08:00" });
    expect(check(d, tasks, sat, { now }).ok).toBe(true);
    blocked(check(d, tasks, sat, { now, zones: zones({ device: "Europe/Athens" }) }), "device-zone-mismatch");
    blocked(check(d, tasks, sat, { now, zones: zones({ reminder: { tz: "Europe/Athens" } }) }), "reminder-zone-mismatch");
  });
});

describe("clock changes and overnight slots", () => {
  it("accepts an overnight slot and checks its real end against the due date", () => {
    const d = data({ availability: [rule(6, 1320, 120, true)] }), now = at("2026-11-14", "12:00"); // Saturday 22:00 to 02:00
    const tasks = [list([sub({ durationMin: 180 })])];
    const p = propose(d, tasks, { now });
    expect(check(d, tasks, p, { now })).toMatchObject({ ok: true, startAt: "2026-11-14T22:00", endDate: "2026-11-15", endTime: "01:00", crossesMidnight: true });
    // The same slot is blocked once the due date is the start day, or the window ends earlier.
    const due = [list([sub({ durationMin: 180, dueDate: "2026-11-14" })])];
    blocked(check(d, due, { ...p, dueDate: "2026-11-14" }, { now }), "slot-after-due");
    blocked(check(data({ availability: [rule(6, 1320, 30, true)] }), tasks, p, { now }), "slot-outside-availability");
    // A subtask scheduled after midnight on the next date conflicts with the tail of the slot.
    blocked(check(d, [list([sub({ durationMin: 180 }), sub({ id: "s2", startAt: "2026-11-15T00:30", durationMin: 15 })])], p, { now }), "slot-taken");
  });
  it("never accepts a skipped or repeated local hour", () => {
    const tasks = [list([sub()])], whole = data({ availability: [0, 1, 2, 3, 4, 5, 6].map((w) => rule(w, 0, 1440)) });
    const base = { taskId: "t1", subtaskId: "s1", durationMin: 60, dueDate: null, storedDate: null };
    const gap = { ...base, date: "2027-03-26", time: "02:30", start: at("2027-03-26", "01:45") + 45 * MIN, end: at("2027-03-26", "01:45") + 105 * MIN };
    blocked(check(whole, tasks, gap, { now: at("2027-03-25", "12:00") }), "unsafe-clock-change");
    const c = checkLocal("2027-10-31", "01:30", TZ);
    expect(c.status).toBe("ambiguous");
    for (const start of [c.first, c.second])
      blocked(check(whole, tasks, { ...base, date: "2027-10-31", time: "01:30", start, end: start + 60 * MIN }, { now: at("2027-10-30", "12:00") }), "unsafe-clock-change");
  });
  it("uses real elapsed time across a clock change and blocks zones that see a different end", () => {
    // Thursday 22:00 for 6 hours ends at 05:00 because 02:00-03:00 is skipped in Israel.
    const d = data({ availability: [rule(4, 1320, 360, true)] }), now = at("2027-03-25", "12:00");
    const tasks = [list([sub({ durationMin: 360 })])];
    const p = propose(d, tasks, { now });
    expect(check(d, tasks, p, { now })).toMatchObject({ ok: true, startAt: "2027-03-25T22:00", endDate: "2027-03-26", endTime: "05:00" });
    blocked(check(d, tasks, p, { now, zones: zones({ device: "Europe/Athens" }) }), "device-zone-mismatch"); // same start, end reads 04:00
  });
});
