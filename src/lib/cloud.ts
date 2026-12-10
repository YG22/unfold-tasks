import type { Group, SubTask, Task } from "./tasks";

// Flat row shapes mirroring the cloud tables (user_id is filled server-side).
export type GRow = { id: string; title: string; position: number };
export type LRow = { id: string; group_id: string | null; title: string; position: number };
export type SRow = {
  id: string; list_id: string; title: string; done: boolean; position: number;
  due_date: string | null; start_date: string | null; start_time: string | null; duration_min: number | null;
};
export type Rows = { groups: GRow[]; lists: LRow[]; subtasks: SRow[] };
export type Changes = Rows & { delete_groups: string[]; delete_lists: string[]; delete_subtasks: string[] };
export type State = { tasks: Task[]; groups: Group[] };

export function toRows({ tasks, groups }: State): Rows {
  const subtasks: SRow[] = [];
  const lists = tasks.map((t, i) => {
    t.subtasks.forEach((s, j) => {
      const [d, tm] = (s.startAt ?? "").split("T");
      subtasks.push({
        id: s.id, list_id: t.id, title: s.title, done: s.done, position: j,
        due_date: s.dueDate || null, start_date: d || null, start_time: tm || null, duration_min: s.durationMin ?? null,
      });
    });
    return { id: t.id, group_id: t.groupId ?? null, title: t.title, position: i };
  });
  return { groups: groups.map((g, i) => ({ id: g.id, title: g.title, position: i })), lists, subtasks };
}

const byPos = <T extends { position: number; id: string }>(a: T, b: T) => a.position - b.position || a.id.localeCompare(b.id);

export function fromRows(r: Rows): State {
  const groups = [...r.groups].sort(byPos).map((g) => ({ id: g.id, title: g.title }));
  const gIds = new Set(groups.map((g) => g.id));
  const subs = new Map<string, SRow[]>();
  for (const s of r.subtasks) subs.set(s.list_id, [...(subs.get(s.list_id) ?? []), s]);
  const tasks: Task[] = [...r.lists].sort(byPos).map((l) => ({
    id: l.id, title: l.title, groupId: l.group_id && gIds.has(l.group_id) ? l.group_id : null,
    subtasks: (subs.get(l.id) ?? []).sort(byPos).map((s): SubTask => ({
      id: s.id, title: s.title, done: s.done, dueDate: s.due_date,
      startAt: s.start_date ? (s.start_time ? `${s.start_date}T${s.start_time.slice(0, 5)}` : s.start_date) : null,
      durationMin: s.duration_min,
    })),
  }));
  return { tasks, groups };
}

export function normalizeRemote(r: Rows): Rows {
  return toRows(fromRows(r));
}

function diffTable<T extends { id: string }>(a: T[], b: T[]) {
  const am = new Map(a.map((x) => [x.id, JSON.stringify(x)]));
  const bIds = new Set(b.map((x) => x.id));
  return { up: b.filter((x) => am.get(x.id) !== JSON.stringify(x)), del: a.filter((x) => !bIds.has(x.id)).map((x) => x.id) };
}

export function diff(base: State, next: State): Changes {
  const a = toRows(base), b = toRows(next);
  const g = diffTable(a.groups, b.groups), l = diffTable(a.lists, b.lists), s = diffTable(a.subtasks, b.subtasks);
  return { groups: g.up, lists: l.up, subtasks: s.up, delete_groups: g.del, delete_lists: l.del, delete_subtasks: s.del };
}

export const isEmpty = (c: Changes) =>
  !c.groups.length && !c.lists.length && !c.subtasks.length && !c.delete_groups.length && !c.delete_lists.length && !c.delete_subtasks.length;

function applyTable<T extends { id: string }>(rows: T[], up: T[], del: string[]) {
  const m = new Map(rows.map((x) => [x.id, x]));
  for (const x of up) m.set(x.id, x);
  for (const id of del) m.delete(id);
  return [...m.values()];
}

// Re-applies not-yet-synced local edits on top of fresh remote data.
export function rebase(remote: State, pending: Changes): State {
  const r = toRows(remote);
  return fromRows({
    groups: applyTable(r.groups, pending.groups, pending.delete_groups),
    lists: applyTable(r.lists, pending.lists, pending.delete_lists),
    subtasks: applyTable(r.subtasks, pending.subtasks, pending.delete_subtasks),
  });
}

// ---- Three-way merge (last synced copy, this device, fresh account data) ----
// Fields merge in groups, never one by one: a group changed only here keeps this device's value, a group
// changed only elsewhere takes the account's value, and a group changed on both sides keeps this device's
// value and is reported. A deletion always stands; an edit it discards is reported, never silently recreated.
export type ConflictKind =
  | "title" | "done" | "schedule" | "place" | "group" | "order"
  | "deleted-remote" | "deleted-local" | "parent-deleted-remote" | "parent-deleted-local";
export type Conflict = { table: "group" | "list" | "subtask"; id: string; title: string; kind: ConflictKind };
export type Merge = { state: State; conflicts: Conflict[] };

type AnyRow = { id: string; title: string; position: number };
const NOUN = { group: "הקבוצה", list: "המשימה", subtask: "תת־המשימה" } as const;
const ORDER = { group: "סדר הקבוצות", list: "סדר המשימות", subtask: "סדר תתי־המשימות במשימה" } as const;

export function conflictText(c: Conflict): string {
  const n = `${NOUN[c.table]} «${c.title}»`;
  switch (c.kind) {
    case "title": return `השם של ${n} שונה גם במכשיר אחר. נשמר השם מהמכשיר הזה.`;
    case "done": return `סימון ההשלמה של ${n} שונה גם במכשיר אחר. נשמר המצב מהמכשיר הזה.`;
    case "schedule": return `התזמון של ${n} (תאריך יעד, התחלה ומשך) שונה גם במכשיר אחר. נשמר התזמון מהמכשיר הזה.`;
    case "place": return `${n} הועברה למשימה אחרת גם במכשיר אחר. נשמר המיקום מהמכשיר הזה.`;
    case "group": return `הקבוצה של ${n} שונתה גם במכשיר אחר. נשמרה הבחירה מהמכשיר הזה.`;
    case "order": return c.table === "subtask"
      ? `${ORDER.subtask} «${c.title}» שונה גם במכשיר אחר. נשמר הסדר מהמכשיר הזה.`
      : `${ORDER[c.table]} שונה גם במכשיר אחר. נשמר הסדר מהמכשיר הזה.`;
    case "deleted-remote": return `${n} נמחקה במכשיר אחר בזמן ששיניתם אותה כאן. היא נשארה מחוקה, והשינוי שלכם לא נשמר.`;
    case "deleted-local": return `${n} שמחקתם כאן שונתה במכשיר אחר. היא נמחקה, והשינוי מהמכשיר האחר לא נשמר.`;
    case "parent-deleted-remote": return `המשימה של ${n} נמחקה במכשיר אחר, ולכן תת־המשימה שהוספתם או שיניתם כאן לא נשמרה.`;
    case "parent-deleted-local": return `מחקתם כאן משימה שקיבלה במכשיר אחר את ${n}. תת־המשימה נמחקה יחד עם המשימה.`;
  }
}

const idMap = <T extends { id: string }>(rows: T[]) => new Map(rows.map((x) => [x.id, x]));

function mergeRows<T extends AnyRow>(
  table: Conflict["table"], b: T[], l: T[], r: T[], fields: Partial<Record<ConflictKind, (keyof T)[]>>, out: Conflict[],
): T[] {
  const B = idMap(b), L = idMap(l), R = idMap(r);
  const groups = Object.entries(fields) as [ConflictKind, (keyof T)[]][];
  const pick = (x: T, ks: (keyof T)[]) => JSON.stringify(ks.map((k) => x[k]));
  const changed = (x: T, y: T) => groups.some(([, ks]) => pick(x, ks) !== pick(y, ks));
  const res: T[] = [];
  for (const id of new Set([...r, ...l].map((x) => x.id))) {
    const lo = L.get(id), ro = R.get(id), bo = B.get(id);
    if (lo && ro) {
      const m = { ...ro };
      for (const [kind, ks] of groups) {
        const here = !bo || pick(lo, ks) !== pick(bo, ks);
        if (!here || pick(lo, ks) === pick(ro, ks)) continue;
        if (bo && pick(ro, ks) !== pick(bo, ks)) out.push({ table, id, title: lo.title, kind });
        for (const k of ks) m[k] = lo[k];
      }
      res.push(m);
    } else if (lo) {
      if (!bo) res.push(lo);
      else if (changed(lo, bo)) out.push({ table, id, title: lo.title, kind: "deleted-remote" });
    } else if (ro) {
      if (!bo) res.push(ro);
      else if (changed(ro, bo)) out.push({ table, id, title: ro.title, kind: "deleted-local" });
    }
  }
  return res;
}

// Order is merged as a sequence, not as position numbers, so a sibling added or removed elsewhere is not a clash.
function mergeOrder<T extends AnyRow>(
  table: Conflict["table"], b: T[], l: T[], r: T[], merged: T[], parentOf: (x: T) => string,
  titleOf: (parent: string) => string, out: Conflict[],
): T[] {
  const parents = new Map<string, Set<string>>();
  for (const x of merged) parents.set(parentOf(x), (parents.get(parentOf(x)) ?? new Set<string>()).add(x.id));
  const seq = (rows: T[], p: string, keep: Set<string>) =>
    rows.filter((x) => parentOf(x) === p && keep.has(x.id)).sort(byPos).map((x) => x.id);
  const rel = (a: string[], other: string[]) => { const o = new Set(other); return a.filter((id) => o.has(id)).join(); };
  const pos = new Map<string, number>();
  for (const [p, ids] of parents) {
    const bs = seq(b, p, ids), ls = seq(l, p, ids), rs = seq(r, p, ids);
    const here = rel(bs, ls) !== rel(ls, bs), there = rel(bs, rs) !== rel(rs, bs);
    if (here && there && rel(ls, rs) !== rel(rs, ls)) out.push({ table, id: p, title: titleOf(p), kind: "order" });
    const [first, second] = here ? [ls, rs] : [rs, ls];
    const res = [...first], placed = new Set(first);
    let prev = -1;
    for (const id of second) {
      if (placed.has(id)) { prev = res.indexOf(id); continue; }
      res.splice(++prev, 0, id); placed.add(id);
    }
    res.forEach((id, i) => pos.set(id, i));
  }
  return merged.map((x) => ({ ...x, position: pos.get(x.id) ?? 0 }));
}

export function merge3(base: State, local: State, remote: State): Merge {
  const b = toRows(base), l = toRows(local), r = toRows(remote);
  const out: Conflict[] = [];
  const groups = mergeOrder("group", b.groups, l.groups, r.groups,
    mergeRows("group", b.groups, l.groups, r.groups, { title: ["title"] }, out), () => "", () => "", out);
  const lists = mergeOrder("list", b.lists, l.lists, r.lists,
    mergeRows("list", b.lists, l.lists, r.lists, { title: ["title"], group: ["group_id"] }, out), () => "", () => "", out);
  const fields: Partial<Record<ConflictKind, (keyof SRow)[]>> = {
    title: ["title"], done: ["done"], schedule: ["due_date", "start_date", "start_time", "duration_min"], place: ["list_id"],
  };
  const listIds = new Set(lists.map((x) => x.id));
  const B = idMap(b.subtasks), L = idMap(l.subtasks), R = idMap(r.subtasks), LL = idMap(l.lists);
  const content = (x: SRow) => JSON.stringify([x.title, x.done, x.due_date, x.start_date, x.start_time, x.duration_min, x.list_id]);
  const subs: SRow[] = [];
  for (const s of mergeRows("subtask", b.subtasks, l.subtasks, r.subtasks, fields, out)) {
    if (listIds.has(s.list_id)) { subs.push(s); continue; }
    // The task it belongs to was deleted on one side: fall back to the other side's task, else the deletion stands.
    const lo = L.get(s.id), ro = R.get(s.id), bo = B.get(s.id);
    const alt = [ro?.list_id, lo?.list_id].find((p) => p !== undefined && listIds.has(p));
    if (alt !== undefined) { subs.push({ ...s, list_id: alt }); continue; }
    const remoteDeleted = LL.has(s.list_id);
    const mine = remoteDeleted ? lo : ro;
    if (mine && (!bo || content(mine) !== content(bo)))
      out.push({ table: "subtask", id: s.id, title: s.title, kind: remoteDeleted ? "parent-deleted-remote" : "parent-deleted-local" });
  }
  const titles = new Map(lists.map((x) => [x.id, x.title]));
  const subtasks = mergeOrder("subtask", b.subtasks, l.subtasks, r.subtasks, subs, (x) => x.list_id, (p) => titles.get(p) ?? "", out);
  return { state: fromRows({ groups, lists, subtasks }), conflicts: out };
}

// ---- Row versions for checked saves ----
// A version is a row's updated_at exactly as the backend returned it (text, microseconds kept; never a Date).
// Versions live beside the data of one read and are never stored on the device.
export type Versions = { groups: Record<string, string>; lists: Record<string, string>; subtasks: Record<string, string> };
export type Expect = { groups: Record<string, string | null>; lists: Record<string, string | null>; subtasks: Record<string, string | null> };
export type Fetched = Rows & { versions: Versions };

type Stamped<T> = T & { updated_at: string };
export function takeVersions(raw: { groups: Stamped<GRow>[]; lists: Stamped<LRow>[]; subtasks: Stamped<SRow>[] }): Fetched {
  const split = <T extends { id: string }>(rows: Stamped<T>[]) => {
    const v: Record<string, string> = {};
    const data = rows.map(({ updated_at, ...rest }) => { v[rest.id] = updated_at; return rest as unknown as T; });
    return { data, v };
  };
  const g = split<GRow>(raw.groups), l = split<LRow>(raw.lists), s = split<SRow>(raw.subtasks);
  return { groups: g.data, lists: l.data, subtasks: s.data, versions: { groups: g.v, lists: l.v, subtasks: s.v } };
}

/** Expected versions for exactly the rows a save touches; null = "this row was not in the read made just before". */
export function expectFor(c: Changes, v: Versions): Expect {
  const pick = (ids: string[], known: Record<string, string>) =>
    Object.fromEntries(ids.map((id) => [id, Object.hasOwn(known, id) ? known[id]! : null]));
  return {
    groups: pick([...c.groups.map((x) => x.id), ...c.delete_groups], v.groups),
    lists: pick([...c.lists.map((x) => x.id), ...c.delete_lists], v.lists),
    subtasks: pick([...c.subtasks.map((x) => x.id), ...c.delete_subtasks], v.subtasks),
  };
}

export const CONFLICT_CODE = "TC001";
/** True when the backend refused a checked save because a row changed since it was read (nothing was stored). */
export function isVersionConflict(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const { code, message } = e as { code?: unknown; message?: unknown };
  return code === CONFLICT_CODE || (typeof message === "string" && message.startsWith("task_conflict:"));
}

export const MAX_CONFLICTS = 3;
/** After a refused save: read, merge and send again, unless this was the third refusal in one sync. */
export const retryAfter = (e: unknown, refusals: number) => isVersionConflict(e) && refusals < MAX_CONFLICTS;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Deterministic: the same legacy id always maps to the same uuid, so retries never duplicate.
export async function stableUuid(id: string): Promise<string> {
  if (UUID.test(id)) return id.toLowerCase();
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("todo-lists:" + id)));
  h[6] = (h[6]! & 0x0f) | 0x50; h[8] = (h[8]! & 0x3f) | 0x80;
  const x = [...h.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

export async function normalizeIds({ tasks, groups }: State): Promise<State> {
  const g = await Promise.all(groups.map(async (x) => ({ ...x, id: await stableUuid(x.id) })));
  const t = await Promise.all(tasks.map(async (x) => ({
    ...x, id: await stableUuid(x.id), groupId: x.groupId ? await stableUuid(x.groupId) : null,
    subtasks: await Promise.all(x.subtasks.map(async (s) => ({ ...s, id: await stableUuid(s.id) }))),
  })));
  return { tasks: t, groups: g };
}

// Every local row must exist in the cloud with identical fields.
export function verifyContains(remote: Rows, local: State): string | null {
  const l = toRows(local), r = normalizeRemote(remote);
  for (const k of ["groups", "lists", "subtasks"] as const) {
    const m = new Map((r[k] as { id: string }[]).map((x) => [x.id, JSON.stringify(x)]));
    for (const x of l[k] as { id: string }[]) if (m.get(x.id) !== JSON.stringify(x)) return k;
  }
  return null;
}

export const counts = (s: State) => ({
  groups: s.groups.length, lists: s.tasks.length, subtasks: s.tasks.reduce((n, t) => n + t.subtasks.length, 0),
});
