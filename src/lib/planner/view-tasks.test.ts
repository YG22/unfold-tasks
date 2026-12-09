// @ts-nocheck -- run with `bun test`
import { describe, expect, it } from "bun:test";
import { emptyData } from "./data";
import { hasValidStart, layoutDays } from "./view";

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
