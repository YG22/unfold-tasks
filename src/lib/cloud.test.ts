// @ts-nocheck -- fixture indexing in tests
import { describe, expect, it } from "bun:test";
import { conflictText, diff, expectFor, fromRows, isEmpty, isVersionConflict, merge3, normalizeIds, rebase, retryAfter, takeVersions, toRows, verifyContains } from "./cloud";

const st = {
  groups: [{ id: "g1", title: "לימודים" }],
  tasks: [
    { id: "a", title: "מתמטיקה", groupId: "g1", subtasks: [
      { id: "s1", title: "תרגיל", done: true, dueDate: "2026-11-20", startAt: "2026-11-18T09:30", durationMin: 45 },
      { id: "s2", title: "קריאה", done: false, dueDate: null, startAt: "2026-11-19", durationMin: null },
    ] },
    { id: "b", title: "כללי", groupId: null, subtasks: [] },
  ],
};

describe("cloud mapping", () => {
  it("round-trips order, status and scheduling", () => {
    expect(fromRows(toRows(st))).toEqual(st);
  });
  it("maps db time HH:mm:ss back to HH:mm", () => {
    const r = toRows(st);
    r.subtasks[0].start_time = "09:30:00";
    expect(fromRows(r).tasks[0].subtasks[0].startAt).toBe("2026-11-18T09:30");
  });
  it("diff detects delete and reorder only", () => {
    const next = { ...st, tasks: [st.tasks[1], { ...st.tasks[0], subtasks: [st.tasks[0].subtasks[0]] }] };
    const c = diff(st, next);
    expect(c.delete_subtasks).toEqual(["s2"]);
    expect(c.lists.map((l) => l.id).sort()).toEqual(["a", "b"]);
    expect(isEmpty(diff(st, st))).toBe(true);
  });
  it("rebase keeps remote additions and local pending edits", () => {
    const remote = { ...st, tasks: [...st.tasks, { id: "c", title: "חדש", groupId: null, subtasks: [] }] };
    const local = { ...st, tasks: st.tasks.map((t) => (t.id === "b" ? { ...t, title: "שונה" } : t)) };
    const out = rebase(remote, diff(st, local));
    expect(out.tasks.map((t) => t.title)).toEqual(["מתמטיקה", "שונה", "חדש"]);
  });
  it("legacy ids map to the same uuid every time", async () => {
    const a = await normalizeIds(st), b = await normalizeIds(st);
    expect(a).toEqual(b);
    expect(a.tasks[0].groupId).toBe(a.groups[0].id);
    expect(verifyContains(toRows(a), a)).toBeNull();
  });
});

// ---- Three-way merge: base = last synced copy, local = this device, remote = fresh account data ----
const sub = (id, title, extra = {}) => ({ id, title, done: false, dueDate: null, startAt: null, durationMin: null, ...extra });
const B = {
  groups: [{ id: "g1", title: "לימודים" }],
  tasks: [
    { id: "a", title: "מתמטיקה", groupId: "g1", subtasks: [sub("s1", "תרגיל"), sub("s2", "קריאה"), sub("s3", "סיכום")] },
    { id: "b", title: "כללי", groupId: null, subtasks: [] },
  ],
};
// Returns a changed deep copy of a state.
const edit = (s, f) => { const c = JSON.parse(JSON.stringify(s)); f(c); return c; };
const S = (s, id) => s.tasks.flatMap((t) => t.subtasks).find((x) => x.id === id);
const kinds = (m) => m.conflicts.map((c) => `${c.table}:${c.kind}`);
// What a sync would do: merge, send only what differs from the account, and return the account afterwards.
const syncOnce = (base, local, remote) => { const m = merge3(base, local, remote); return { ...m, sent: diff(remote, m.state) }; };

describe("independent edits", () => {
  const renamed = edit(B, (c) => { S(c, "s1").title = "תרגיל 2"; });
  const completed = edit(B, (c) => { S(c, "s1").done = true; });
  it("rename here and completion elsewhere are both kept, and only the title is sent", () => {
    const m = syncOnce(B, renamed, completed);
    expect(S(m.state, "s1")).toMatchObject({ title: "תרגיל 2", done: true });
    expect(m.conflicts).toEqual([]);
    expect(m.sent.subtasks.map((x) => [x.id, x.title, x.done])).toEqual([["s1", "תרגיל 2", true]]);
  });
  it("the other arrival order gives the same result", () => {
    const m = merge3(B, completed, renamed);
    expect(S(m.state, "s1")).toMatchObject({ title: "תרגיל 2", done: true });
    expect(m.conflicts).toEqual([]);
  });
  it("edits to different subtasks, tasks and groups are all kept", () => {
    const local = edit(B, (c) => { S(c, "s2").done = true; c.tasks[1].title = "שונות"; });
    const remote = edit(B, (c) => { S(c, "s3").title = "סיכום פרק"; c.groups[0].title = "אוניברסיטה"; c.tasks[1].groupId = "g1"; });
    const m = merge3(B, local, remote);
    expect(S(m.state, "s2").done).toBe(true);
    expect(S(m.state, "s3").title).toBe("סיכום פרק");
    expect(m.state.groups[0].title).toBe("אוניברסיטה");
    expect(m.state.tasks[1]).toMatchObject({ title: "שונות", groupId: "g1" });
    expect(m.conflicts).toEqual([]);
  });
  it("nothing changed here: the account's copy is taken as is and nothing is sent", () => {
    const remote = edit(B, (c) => { S(c, "s1").title = "אחר"; c.tasks[0].subtasks.push(sub("s9", "חדש")); });
    const m = syncOnce(B, B, remote);
    expect(m.state).toEqual(remote);
    expect(isEmpty(m.sent)).toBe(true);
  });
});

describe("same group changed on both sides", () => {
  it("title: this device wins and a Hebrew warning names the subtask", () => {
    const m = merge3(B, edit(B, (c) => { S(c, "s1").title = "כאן"; }), edit(B, (c) => { S(c, "s1").title = "שם"; }));
    expect(S(m.state, "s1").title).toBe("כאן");
    expect(kinds(m)).toEqual(["subtask:title"]);
    expect(conflictText(m.conflicts[0])).toBe("השם של תת־המשימה «כאן» שונה גם במכשיר אחר. נשמר השם מהמכשיר הזה.");
  });
  it("the same new value on both sides is not a clash", () => {
    const same = edit(B, (c) => { S(c, "s1").done = true; });
    expect(merge3(B, same, same).conflicts).toEqual([]);
  });
  it("a task title clash is reported, an untouched group choice still follows the account", () => {
    const m = merge3(B, edit(B, (c) => { c.tasks[1].title = "כאן"; }), edit(B, (c) => { c.tasks[1].title = "שם"; c.tasks[1].groupId = "g1"; }));
    expect(m.state.tasks[1]).toMatchObject({ title: "כאן", groupId: "g1" });
    expect(kinds(m)).toEqual(["list:title"]);
  });
});

describe("scheduling fields move together", () => {
  it("a start chosen here and a due date changed elsewhere are never mixed", () => {
    const local = edit(B, (c) => { Object.assign(S(c, "s1"), { startAt: "2027-01-13T09:00", durationMin: 60 }); });
    const remote = edit(B, (c) => { S(c, "s1").dueDate = "2027-01-12"; });
    const m = merge3(B, local, remote);
    expect(S(m.state, "s1")).toMatchObject({ startAt: "2027-01-13T09:00", durationMin: 60, dueDate: null });
    expect(kinds(m)).toEqual(["subtask:schedule"]);
    expect(conflictText(m.conflicts[0])).toContain("התזמון של תת־המשימה «תרגיל»");
  });
  it("scheduling changed only elsewhere is taken whole, with this device's title", () => {
    const local = edit(B, (c) => { S(c, "s1").title = "תרגיל 2"; });
    const remote = edit(B, (c) => { Object.assign(S(c, "s1"), { startAt: "2027-01-13T09:00", durationMin: 30, dueDate: "2027-01-14" }); });
    const m = merge3(B, local, remote);
    expect(S(m.state, "s1")).toEqual(sub("s1", "תרגיל 2", { startAt: "2027-01-13T09:00", durationMin: 30, dueDate: "2027-01-14" }));
    expect(m.conflicts).toEqual([]);
  });
  it("scheduling changed only here is sent whole and keeps a completion made elsewhere", () => {
    const local = edit(B, (c) => { S(c, "s2").startAt = "2027-01-13T10:00"; });
    const remote = edit(B, (c) => { S(c, "s2").done = true; });
    const m = syncOnce(B, local, remote);
    expect(S(m.state, "s2")).toMatchObject({ startAt: "2027-01-13T10:00", done: true });
    expect(m.sent.subtasks.map((x) => [x.id, x.start_date, x.start_time, x.done])).toEqual([["s2", "2027-01-13", "10:00", true]]);
  });
});

describe("position and parent task", () => {
  const ids = (s, t) => s.tasks.find((x) => x.id === t).subtasks.map((x) => x.id);
  it("deleting a sibling here does not overwrite a rename or completion made elsewhere", () => {
    const local = edit(B, (c) => { c.tasks[0].subtasks.shift(); });
    const remote = edit(B, (c) => { S(c, "s2").title = "קריאה 2"; S(c, "s3").done = true; });
    const m = syncOnce(B, local, remote);
    expect(m.state.tasks[0].subtasks.map((x) => [x.id, x.title, x.done])).toEqual([["s2", "קריאה 2", false], ["s3", "סיכום", true]]);
    expect(m.conflicts).toEqual([]);
    expect(m.sent.delete_subtasks).toEqual(["s1"]);
    expect(m.sent.subtasks.every((x) => x.title !== "קריאה" && (x.id !== "s3" || x.done))).toBe(true);
  });
  it("a subtask added here and one added elsewhere both stay, without a clash", () => {
    const local = edit(B, (c) => { c.tasks[0].subtasks.push(sub("n1", "חדש כאן")); });
    const remote = edit(B, (c) => { c.tasks[0].subtasks.unshift(sub("n2", "חדש שם")); });
    const m = merge3(B, local, remote);
    expect(ids(m.state, "a")).toEqual(["n2", "s1", "s2", "s3", "n1"]);
    expect(m.conflicts).toEqual([]);
  });
  it("a move to another task here keeps a rename made elsewhere", () => {
    const local = edit(B, (c) => { c.tasks[1].subtasks.push(c.tasks[0].subtasks.pop()); });
    const remote = edit(B, (c) => { S(c, "s3").title = "סיכום פרק"; });
    const m = merge3(B, local, remote);
    expect(ids(m.state, "a")).toEqual(["s1", "s2"]);
    expect(m.state.tasks[1].subtasks).toEqual([sub("s3", "סיכום פרק")]);
    expect(m.conflicts).toEqual([]);
  });
  it("moves to two different tasks: this device wins and it is reported", () => {
    const withC = edit(B, (c) => { c.tasks.push({ id: "c", title: "בית", groupId: null, subtasks: [] }); });
    const local = edit(withC, (c) => { c.tasks[1].subtasks.push(c.tasks[0].subtasks.pop()); });
    const remote = edit(withC, (c) => { c.tasks[2].subtasks.push(c.tasks[0].subtasks.pop()); });
    const m = merge3(withC, local, remote);
    expect(ids(m.state, "b")).toEqual(["s3"]);
    expect(ids(m.state, "c")).toEqual([]);
    expect(kinds(m)).toEqual(["subtask:place"]);
  });
  it("two different reorders of the same task: this device wins and it is reported once", () => {
    const local = edit(B, (c) => { c.tasks[0].subtasks.reverse(); });
    const remote = edit(B, (c) => { const x = c.tasks[0].subtasks; x.push(x.shift()); });
    const m = merge3(B, local, remote);
    expect(ids(m.state, "a")).toEqual(["s3", "s2", "s1"]);
    expect(kinds(m)).toEqual(["subtask:order"]);
    expect(conflictText(m.conflicts[0])).toContain("סדר תתי־המשימות במשימה «מתמטיקה»");
  });
  it("a reorder elsewhere is followed when this device did not reorder", () => {
    const local = edit(B, (c) => { S(c, "s1").done = true; });
    const remote = edit(B, (c) => { c.tasks[0].subtasks.reverse(); c.tasks.reverse(); });
    const m = merge3(B, local, remote);
    expect(m.state.tasks.map((t) => t.id)).toEqual(["b", "a"]);
    expect(ids(m.state, "a")).toEqual(["s3", "s2", "s1"]);
    expect(S(m.state, "s1").done).toBe(true);
    expect(m.conflicts).toEqual([]);
  });
});

describe("deletion conflicts", () => {
  it("edited here, deleted elsewhere: not recreated, and reported", () => {
    const m = syncOnce(B, edit(B, (c) => { S(c, "s2").title = "קריאה 2"; }), edit(B, (c) => { c.tasks[0].subtasks.splice(1, 1); }));
    expect(S(m.state, "s2")).toBeUndefined();
    expect(m.sent.subtasks.some((x) => x.id === "s2")).toBe(false);
    expect(kinds(m)).toEqual(["subtask:deleted-remote"]);
    expect(conflictText(m.conflicts[0])).toContain("נמחקה במכשיר אחר");
  });
  it("deleted here, edited elsewhere: deleted, and reported", () => {
    const m = syncOnce(B, edit(B, (c) => { c.tasks[0].subtasks.splice(1, 1); }), edit(B, (c) => { S(c, "s2").done = true; }));
    expect(S(m.state, "s2")).toBeUndefined();
    expect(m.sent.delete_subtasks).toEqual(["s2"]);
    expect(kinds(m)).toEqual(["subtask:deleted-local"]);
  });
  it("deleted elsewhere and untouched here, or only shifted by a sibling: removed without a warning", () => {
    const local = edit(B, (c) => { c.tasks[0].subtasks.shift(); });
    const remote = edit(B, (c) => { c.tasks[0].subtasks.splice(1, 1); });
    const m = syncOnce(B, local, remote);
    expect(m.state.tasks[0].subtasks.map((x) => x.id)).toEqual(["s3"]);
    expect(m.conflicts).toEqual([]);
    expect(m.sent.delete_subtasks).toEqual(["s1"]);
  });
  it("deleted on both sides is not a clash", () => {
    const gone = edit(B, (c) => { c.tasks[0].subtasks.splice(1, 1); });
    const m = syncOnce(B, gone, gone);
    expect(m.conflicts).toEqual([]);
    expect(isEmpty(m.sent)).toBe(true);
  });
  it("a subtask added here to a task deleted elsewhere is not sent, and reported", () => {
    const local = edit(B, (c) => { c.tasks[1].subtasks.push(sub("n1", "חדש")); });
    const remote = edit(B, (c) => { c.tasks.pop(); });
    const m = syncOnce(B, local, remote);
    expect(m.state.tasks.map((t) => t.id)).toEqual(["a"]);
    expect(isEmpty(m.sent)).toBe(true);
    expect(kinds(m)).toEqual(["subtask:parent-deleted-remote"]);
  });
  it("a task deleted here that gained a subtask elsewhere is reported", () => {
    const local = edit(B, (c) => { c.tasks.pop(); });
    const remote = edit(B, (c) => { c.tasks[1].subtasks.push(sub("n2", "חדש שם")); });
    const m = syncOnce(B, local, remote);
    expect(m.sent.delete_lists).toEqual(["b"]);
    expect(kinds(m)).toEqual(["subtask:parent-deleted-local"]);
  });
});

describe("offline edits and repeated sync", () => {
  it("several offline edits meet several account changes without loss", () => {
    const local = edit(B, (c) => { S(c, "s1").done = true; S(c, "s2").title = "קריאה 2"; c.tasks[0].subtasks.push(sub("n1", "חדש")); });
    const remote = edit(B, (c) => { S(c, "s1").title = "תרגיל 2"; S(c, "s2").dueDate = "2027-02-01"; c.tasks.push({ id: "c", title: "בית", groupId: null, subtasks: [] }); });
    const m = merge3(B, local, remote);
    expect(S(m.state, "s1")).toMatchObject({ title: "תרגיל 2", done: true });
    expect(S(m.state, "s2")).toMatchObject({ title: "קריאה 2", dueDate: "2027-02-01" });
    expect(S(m.state, "n1")).toBeDefined();
    expect(m.state.tasks.map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(m.conflicts).toEqual([]);
  });
  it("after a successful send, the next sync sends nothing and repeats no warning", () => {
    const local = edit(B, (c) => { S(c, "s1").title = "כאן"; });
    const remote = edit(B, (c) => { S(c, "s1").title = "שם"; });
    const one = syncOnce(B, local, remote);
    expect(one.conflicts.length).toBe(1);
    const two = syncOnce(one.state, one.state, one.state);
    expect(isEmpty(two.sent)).toBe(true);
    expect(two.conflicts).toEqual([]);
  });
  it("a send whose reply was lost is not sent again and creates no warning", () => {
    const local = edit(B, (c) => { S(c, "s1").title = "כאן"; c.tasks[0].subtasks.push(sub("n1", "חדש")); });
    const m = syncOnce(B, local, local);
    expect(isEmpty(m.sent)).toBe(true);
    expect(m.conflicts).toEqual([]);
  });
  it("a failed send is retried from the merged copy without a second warning", () => {
    const local = edit(B, (c) => { S(c, "s1").title = "כאן"; });
    const remote = edit(B, (c) => { S(c, "s1").title = "שם"; S(c, "s2").done = true; });
    const one = merge3(B, local, remote);
    // The device now holds the merged copy with the account's copy as its base; the send failed.
    const two = syncOnce(remote, one.state, remote);
    expect(two.conflicts).toEqual([]);
    expect(two.sent.subtasks.map((x) => [x.id, x.title])).toEqual([["s1", "כאן"]]);
  });
  it("an edit made while a sync was running keeps what that sync merged in", () => {
    const remote = edit(B, (c) => { S(c, "s1").title = "שם"; });
    const mergedDuringSync = merge3(B, B, remote).state;
    const editedMeanwhile = edit(B, (c) => { S(c, "s1").done = true; });
    const m = merge3(B, editedMeanwhile, mergedDuringSync);
    expect(S(m.state, "s1")).toMatchObject({ title: "שם", done: true });
    expect(m.conflicts).toEqual([]);
  });
});

describe("row versions for checked saves", () => {
  const V1 = "2026-12-10T18:55:02.616672+00:00", V2 = "2026-12-10T18:55:02.616673+00:00";
  const raw = {
    groups: [{ id: "g1", title: "לימודים", position: 0, updated_at: V1 }],
    lists: [
      { id: "a", group_id: "g1", title: "מתמטיקה", position: 0, updated_at: V1 },
      { id: "b", group_id: null, title: "כללי", position: 1, updated_at: V2 },
    ],
    subtasks: [
      { id: "s1", list_id: "a", title: "תרגיל", done: false, position: 0, due_date: null, start_date: null, start_time: null, duration_min: null, updated_at: V2 },
      { id: "s2", list_id: "a", title: "קריאה", done: false, position: 1, due_date: null, start_date: null, start_time: null, duration_min: null, updated_at: V1 },
    ],
  };
  const got = takeVersions(raw);

  it("keeps versions beside the data as the exact text received, microseconds included", () => {
    expect(got.versions).toEqual({ groups: { g1: V1 }, lists: { a: V1, b: V2 }, subtasks: { s1: V2, s2: V1 } });
    expect(got.versions.subtasks.s1).not.toBe(new Date(V2).toISOString());
    expect(JSON.stringify([got.groups, got.lists, got.subtasks])).not.toContain("updated_at");
    expect(JSON.stringify(fromRows(got))).not.toContain(V1);
  });

  it("expects versions only for the rows a save touches; new rows get null; deletes are included", () => {
    const remote = fromRows(got);
    const local = structuredClone(remote);
    local.tasks[0].subtasks[0].done = true;                       // update s1
    local.tasks[0].subtasks.splice(1, 1);                         // delete s2
    local.tasks[0].subtasks.push({ id: "s3", title: "חדש", done: false, dueDate: null, startAt: null, durationMin: null }); // create s3
    local.tasks.splice(1, 1);                                     // delete b
    const c = diff(remote, local);
    expect(expectFor(c, got.versions)).toEqual({ groups: {}, lists: { b: V2 }, subtasks: { s1: V2, s3: null, s2: V1 } });
  });

  it("covers every upserted and deleted id, and nothing for an empty save", () => {
    const c = { groups: [{ id: "g1" }, { id: "g9" }], lists: [], subtasks: [], delete_groups: [], delete_lists: ["a"], delete_subtasks: ["zz"] };
    expect(expectFor(c, got.versions)).toEqual({ groups: { g1: V1, g9: null }, lists: { a: V1 }, subtasks: { zz: null } });
    expect(expectFor(diff(fromRows(got), fromRows(got)), got.versions)).toEqual({ groups: {}, lists: {}, subtasks: {} });
  });

  it("does not take a version from an inherited property name", () => {
    const c = { groups: [], lists: [], subtasks: [{ id: "constructor" }], delete_groups: [], delete_lists: [], delete_subtasks: [] };
    expect(expectFor(c, got.versions).subtasks).toEqual({ constructor: null });
  });

  it("recognises a refused checked save by code, or by message prefix as fallback", () => {
    expect(isVersionConflict({ code: "TC001", message: "task_conflict: subtasks x (changed or deleted)" })).toBe(true);
    expect(isVersionConflict({ code: "TC001" })).toBe(true);
    expect(isVersionConflict({ code: "P0001", message: "task_conflict: lists x" })).toBe(true);
    expect(isVersionConflict(new Error("task_conflict: groups x"))).toBe(true);
    expect(isVersionConflict({ code: "23505", message: "duplicate key" })).toBe(false);
    expect(isVersionConflict({ code: "P0001", message: "not authenticated" })).toBe(false);
    expect(isVersionConflict(new TypeError("Failed to fetch"))).toBe(false);
    expect(isVersionConflict(null)).toBe(false);
    expect(isVersionConflict("TC001")).toBe(false);
  });

  it("retries after the first and second refusal, stops at the third, never retries other errors", () => {
    const conflict = { code: "TC001", message: "task_conflict: subtasks x" };
    expect(retryAfter(conflict, 1)).toBe(true);
    expect(retryAfter(conflict, 2)).toBe(true);
    expect(retryAfter(conflict, 3)).toBe(false);
    expect(retryAfter(new TypeError("Failed to fetch"), 1)).toBe(false);
  });

  it("a lost save reply resolves on the next read without a new save or a warning", () => {
    const base = fromRows(got);
    const local = structuredClone(base);
    local.tasks[0].subtasks[0].title = "תרגיל 2";
    const m = merge3(base, local, structuredClone(local)); // the account already holds the save
    expect(m.conflicts).toEqual([]);
    expect(isEmpty(diff(local, m.state))).toBe(true);
  });
});
