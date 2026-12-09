// @ts-nocheck -- run with `bun test`
import { describe, expect, it } from "bun:test";
import { emptyData } from "./data";
import { durationLabel, hasValidStart, layoutDays, longDate, subtaskDetails } from "./view";

const TZ = "Asia/Jerusalem";
const sub = (o) => ({ id: "s1", title: "לכתוב סיכום", done: false, startAt: "2026-11-15T09:00", durationMin: 45, ...o });
const list = (subs, o = {}) => ({ id: "t1", title: "לימודים", subtasks: subs, ...o });
const ev = { id: "e1", title: "פגישה", categoryBuiltin: "builtin:work", date: "2026-11-15", startMin: 540, durationMin: 60, weekdays: null, until: null, travelBeforeMin: 0, travelAfterMin: 0, notes: null, splitFromEventId: null };
const day = (tasks, date = "2026-11-15", data = emptyData()) => layoutDays(data, [date], TZ, tasks)[date];

describe("scheduled subtasks on the calendar (read-only)", () => {
  it("draws a subtask with its own duration, marked as a task and separate from events", () => {
    const blocks = day([list([sub({})])], "2026-11-15", { ...emptyData(), events: [ev] });
    const task = blocks.find((b) => b.kind === "task"), event = blocks.find((b) => b.kind === "event");
    expect(task).toMatchObject({ title: "לכתוב סיכום", categoryName: "לימודים", top: 540, bottom: 585, startLabel: "09:00", endLabel: "09:45", durationIsFallback: false, done: false, eventId: "" });
    expect(event).toMatchObject({ eventId: "e1", kind: "event" });
    expect(task.lanes).toBe(2); expect(task.lane).not.toBe(event.lane); // overlap shown side by side, nothing moved
  });

  it("shows 30 minutes when the duration is missing, zero or negative, without changing the subtask", () => {
    const subs = [sub({ durationMin: null }), sub({ id: "s2", durationMin: undefined, startAt: "2026-11-15T11:00" }), sub({ id: "s3", durationMin: 0, startAt: "2026-11-15T13:00" })];
    const tasks = [list(subs)]; const before = JSON.stringify(tasks);
    const blocks = day(tasks);
    expect(blocks.map((b) => [b.top, b.bottom, b.durationIsFallback])).toEqual([[540, 570, true], [660, 690, true], [780, 810, true]]);
    expect(JSON.stringify(tasks)).toBe(before);
  });

  it("keeps completed subtasks at their scheduled time", () => {
    expect(day([list([sub({ done: true })])])[0]).toMatchObject({ kind: "task", done: true, top: 540, bottom: 585 });
  });

  it("skips subtasks without a valid date and start time", () => {
    const bad = [null, undefined, "", "2026-11-15", "2026-11-15T", "2026-11-15T25:00", "2026-11-15T09:60", "2026-02-30T09:00", "2026-13-01T09:00", "15/11/2026 09:00", "T09:00"];
    for (const b of bad) expect(hasValidStart(b)).toBe(false);
    expect(hasValidStart("2026-11-15T09:00")).toBe(true);
    const subs = bad.map((startAt, i) => sub({ id: "b" + i, startAt, dueDate: "2026-11-15" }));
    expect(day([list(subs)])).toEqual([]);
    expect(day([{ id: "t", title: "x" }])).toEqual([]); // a list without subtasks is tolerated
  });

  it("splits a subtask that crosses midnight across both days", () => {
    const tasks = [list([sub({ startAt: "2026-11-15T23:30", durationMin: 60 })])];
    const w = layoutDays(emptyData(), ["2026-11-15", "2026-11-16"], TZ, tasks);
    expect(w["2026-11-15"][0]).toMatchObject({ top: 1410, bottom: 1440, continuesToNext: true, startLabel: "23:30", endLabel: "00:30" });
    expect(w["2026-11-16"][0]).toMatchObject({ top: 0, bottom: 30, continuesFromPrev: true });
  });

  it("shows only subtasks of the requested days", () => {
    expect(day([list([sub({ startAt: "2026-11-17T09:00" })])])).toEqual([]);
  });

  it("places a nonexistent spring time where its reminder fires and flags it", () => {
    const b = day([list([sub({ startAt: "2026-03-27T02:30", durationMin: 30 })])], "2026-03-27")[0];
    expect(b).toMatchObject({ startLabel: "03:30", endLabel: "04:00", invalidTime: true });
  });

  it("without tasks the layout is unchanged", () => {
    const data = { ...emptyData(), events: [ev] };
    expect(layoutDays(data, ["2026-11-15"], TZ)).toEqual(layoutDays(data, ["2026-11-15"], TZ, []));
  });
});

describe("subtask details (read-only)", () => {
  it("reports title, list, date, start, end, duration and completion", () => {
    const tasks = [list([sub({ done: true })])]; const before = JSON.stringify(tasks);
    expect(subtaskDetails(tasks, "t1", "s1", TZ)).toEqual({ title: "לכתוב סיכום", listTitle: "לימודים", done: true, date: "2026-11-15", startTime: "09:00", endDate: "2026-11-15", endTime: "09:45", storedDate: "2026-11-15", storedTime: "09:00", durationMin: 45, durationIsFallback: false, invalidTime: false });
    expect(JSON.stringify(tasks)).toBe(before);
  });
  it("marks the 30 minutes as a display fallback when no duration is set", () => {
    const tasks = [list([sub({ durationMin: null })])];
    expect(subtaskDetails(tasks, "t1", "s1", TZ)).toMatchObject({ durationMin: 30, durationIsFallback: true, endTime: "09:30" });
    expect(tasks[0].subtasks[0].durationMin).toBeNull();
  });
  it("keeps the stored time and reports the shown time for a nonexistent spring time", () => {
    expect(subtaskDetails([list([sub({ startAt: "2026-03-27T02:30", durationMin: 30 })])], "t1", "s1", TZ))
      .toMatchObject({ storedDate: "2026-03-27", storedTime: "02:30", date: "2026-03-27", startTime: "03:30", endTime: "04:00", invalidTime: true });
  });
  it("reports the next day for a subtask ending after midnight", () => {
    expect(subtaskDetails([list([sub({ startAt: "2026-11-15T23:30", durationMin: 60 })])], "t1", "s1", TZ)).toMatchObject({ date: "2026-11-15", endDate: "2026-11-16", endTime: "00:30" });
  });
  it("returns nothing for a missing subtask, missing list or invalid start", () => {
    const tasks = [list([sub({}), sub({ id: "bad", startAt: "2026-02-30T09:00" })])];
    expect(subtaskDetails(tasks, "t1", "nope", TZ)).toBeNull();
    expect(subtaskDetails(tasks, "nope", "s1", TZ)).toBeNull();
    expect(subtaskDetails(tasks, "t1", "bad", TZ)).toBeNull();
  });
  it("calendar blocks carry the ids the dialog needs; event blocks do not", () => {
    const blocks = day([list([sub({})])], "2026-11-15", { ...emptyData(), events: [ev] });
    expect(blocks.find((b) => b.kind === "task")).toMatchObject({ taskId: "t1", subtaskId: "s1" });
    expect(blocks.find((b) => b.kind === "event").taskId).toBeUndefined();
  });
  it("formats durations and dates in Hebrew", () => {
    expect([1, 30, 60, 61, 90, 120, 150, 180, 1440].map(durationLabel)).toEqual(["דקה", "30 דקות", "שעה", "שעה ו־דקה", "שעה ו־30 דקות", "שעתיים", "שעתיים ו־30 דקות", "3 שעות", "24 שעות"]);
    expect(longDate("2026-11-15")).toBe("יום ראשון, 15.11.2026");
  });
});
