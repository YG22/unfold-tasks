// @ts-nocheck -- run with `bun test`
import { describe, expect, test } from "bun:test";
import { buildBackup, parseBackup } from "./backup";

const tasks = [
  { id: "t1", title: "לימודים", groupId: "g1", subtasks: [
    { id: "s1", title: "לקרוא פרק 3", done: true, dueDate: "2026-12-05", startAt: "2026-12-01T18:45", durationMin: 120 },
    { id: "s2", title: "תרגיל", done: false, dueDate: null, startAt: "2026-12-02", durationMin: null },
  ] },
  { id: "t2", title: "כללי", groupId: null, subtasks: [] },
];
const groups = [{ id: "g1", title: "סמסטר א׳" }];

describe("backup", () => {
  test("round-trip keeps everything, incl. Hebrew and scheduling", () => {
    const r = parseBackup(JSON.stringify(buildBackup(tasks, groups)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.tasks).toEqual(tasks);
    expect(r.groups).toEqual(groups);
    expect(r.subtaskCount).toBe(2);
  });
  test("rejects non-JSON", () => expect(parseBackup("abc").ok).toBe(false));
  test("rejects file from another app", () => expect(parseBackup('{"tasks":[],"groups":[]}').ok).toBe(false));
  test("rejects bad start time", () => {
    const b = buildBackup([{ ...tasks[1], subtasks: [{ id: "x", title: "a", done: false, startAt: "2026-12-01T25:00" }] }], []);
    expect(parseBackup(JSON.stringify(b)).ok).toBe(false);
  });
  test("rejects unknown group", () => {
    expect(parseBackup(JSON.stringify(buildBackup([{ ...tasks[1], groupId: "nope" }], []))).ok).toBe(false);
  });

  const subtask = (fields = {}) => ({ id: "s1", title: "תת־משימה", done: false, dueDate: null, startAt: null, durationMin: null, ...fields });
  const withSubtasks = (subtasks: unknown[]) => JSON.stringify(buildBackup([{ id: "t1", title: "משימה", groupId: null, subtasks }], []));
  const expectError = (text: string, error: string) => {
    const result = parseBackup(text);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe(error);
  };

  test("rejects invalid due-date month and day boundaries", () => {
    for (const dueDate of ["2026-00-01", "2026-13-01", "2026-01-00", "2026-01-32"])
      expectError(withSubtasks([subtask({ dueDate })]), "תאריך יעד לא תקין בגיבוי");
  });

  test("rejects invalid start-date month and day boundaries, with or without time", () => {
    for (const startAt of ["2026-00-01", "2026-13-01T10:00", "2026-01-00T00:00", "2026-04-31T23:59"])
      expectError(withSubtasks([subtask({ startAt })]), "מועד התחלה לא תקין בגיבוי");
  });

  test("rejects February 31 and February 29 in a non-leap year", () => {
    expectError(withSubtasks([subtask({ dueDate: "2026-02-31" })]), "תאריך יעד לא תקין בגיבוי");
    expectError(withSubtasks([subtask({ startAt: "2026-02-31T10:00" })]), "מועד התחלה לא תקין בגיבוי");
    expectError(withSubtasks([subtask({ dueDate: "2025-02-29" })]), "תאריך יעד לא תקין בגיבוי");
    expectError(withSubtasks([subtask({ startAt: "2025-02-29" })]), "מועד התחלה לא תקין בגיבוי");
  });

  test("accepts leap day and every supported date and date-time format", () => {
    const validTasks = [
      { id: "t1", title: "מועד מדויק", groupId: null, subtasks: [subtask({ dueDate: "2028-02-29", startAt: "2028-02-29T23:59" })] },
      { id: "t2", title: "תאריך בלבד", groupId: null, subtasks: [subtask({ id: "s2", dueDate: "2026-12-31", startAt: "2028-02-29" })] },
    ];
    const result = parseBackup(JSON.stringify(buildBackup(validTasks, [])));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.tasks).toEqual(validTasks);
  });

  test("rejects duplicate subtask IDs within one task", () => {
    expectError(withSubtasks([subtask(), subtask({ title: "אחרת" })]), "אחת מתתי־המשימות בגיבוי פגומה");
  });

  test("rejects duplicate subtask IDs across different tasks", () => {
    const duplicateTasks = [
      { id: "t1", title: "ראשונה", groupId: null, subtasks: [subtask()] },
      { id: "t2", title: "שנייה", groupId: null, subtasks: [subtask({ title: "אחרת" })] },
    ];
    expectError(JSON.stringify(buildBackup(duplicateTasks, [])), "אחת מתתי־המשימות בגיבוי פגומה");
  });

  test("accepts distinct subtask IDs across tasks and preserves relationships", () => {
    const distinctTasks = [
      { id: "t1", title: "ראשונה", groupId: "g1", subtasks: [subtask()] },
      { id: "t2", title: "שנייה", groupId: null, subtasks: [subtask({ id: "s2" })] },
    ];
    const result = parseBackup(JSON.stringify(buildBackup(distinctTasks, groups)));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.tasks).toEqual(distinctTasks);
      expect(result.groups).toEqual(groups);
    }
  });

  test("rejects empty and whitespace-only task titles", () => {
    for (const title of ["", " ", "\t\n"])
      expectError(JSON.stringify(buildBackup([{ id: "t1", title, groupId: null, subtasks: [] }], [])), "אחת הרשימות בגיבוי פגומה");
  });

  test("accepts a valid non-empty title without changing its content", () => {
    const title = "  משימה תקינה  ";
    const result = parseBackup(JSON.stringify(buildBackup([{ id: "t1", title, groupId: null, subtasks: [] }], [])));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.tasks[0]?.title).toBe(title);
  });

  test("accepts a valid version 1 backup without planner sections", () => {
    const backup = { ...buildBackup(tasks, groups), version: 1 };
    const result = parseBackup(JSON.stringify(backup));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.version).toBe(1);
      expect(result.tasks).toEqual(tasks);
      expect(result.groups).toEqual(groups);
      expect(result.planner).toBeNull();
    }
  });
});
