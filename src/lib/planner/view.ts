// Read-only calendar layout for the planner screens: turns planner data into positioned blocks per local day.
// Pure; uses expand() for recurrence/exceptions, placeSubtask() for scheduled subtasks and splitByDay() for overnight items. Never writes anything.
import type { Task } from "../tasks";
import type { PlannerData } from "./data";
import { eventCategory, expand, placeSubtask, type Occurrence } from "./model";
import { addDays, dayStartUtc, MIN, splitByDay, toLocal, weekDates } from "./time";

export type CalendarBlock = {
  /** "task" blocks are read-only scheduled subtasks; eventId is empty and categoryName holds the list title. */
  kind: "event" | "task"; done: boolean; durationIsFallback: boolean; invalidTime: boolean;
  taskId?: string; subtaskId?: string; // task blocks only
  key: string; eventId: string; originalDate: string; recurring: boolean; title: string; color: string; categoryName: string;
  date: string; // local day this piece is drawn on
  top: number; bottom: number; // minutes from that day's local midnight (bottom may be 1440)
  startLabel: string; endLabel: string; // real local wall-clock start/end of the whole occurrence
  continuesFromPrev: boolean; continuesToNext: boolean;
  status: Occurrence["status"] | "reserved"; lane: number; lanes: number;
};

/** Sunday-first dates of the week containing `date`. */
export const calendarWeek = (date: string) => weekDates(date);

/** Minutes since local midnight for an instant on its local day; handles DST days by measuring real elapsed minutes. */
const minutesInto = (t: number, date: string, tz: string) => Math.round((t - dayStartUtc(date, tz)) / MIN);

const START_AT = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d/;
/** A subtask is drawn only when its stored start is a real calendar date with a valid time. */
export const hasValidStart = (startAt: string | null | undefined): startAt is string => {
  const m = startAt ? START_AT.exec(startAt) : null;
  return !!m && addDays(m[1]!, 0) === m[1];
};

export function layoutDays(data: PlannerData, dates: string[], tz: string, tasks: readonly Task[] = []): Record<string, CalendarBlock[]> {
  const out: Record<string, CalendarBlock[]> = Object.fromEntries(dates.map((d) => [d, []]));
  if (!dates.length) return out;
  const sorted = [...dates].sort();
  // One extra day before so occurrences that start the previous evening still show after midnight.
  const occs = expand(data.events, data.exceptions, addDays(sorted[0]!, -1), addDays(sorted[sorted.length - 1]!, 1), tz);
  const byId = new Map(data.events.map((e) => [e.id, e]));
  for (const o of occs) {
    const e = byId.get(o.eventId); if (!e) continue;
    const span = o.interval ?? o.reservation; if (!span || span.end <= span.start) continue;
    const cat = eventCategory(e, data.categories);
    const startLabel = toLocal(span.start, tz).time, endLabel = toLocal(span.end, tz).time;
    for (const piece of splitByDay(span, tz)) {
      const list = out[piece.date]; if (!list) continue;
      const len = Math.round((dayStartUtc(addDays(piece.date, 1), tz) - dayStartUtc(piece.date, tz)) / MIN);
      const top = minutesInto(piece.start, piece.date, tz), rawBottom = minutesInto(piece.end, piece.date, tz);
      // Scale DST days (23h/25h) onto the 24h grid so the bottom of the day stays at midnight.
      const scale = 1440 / len;
      list.push({
        kind: "event", done: false, durationIsFallback: false, invalidTime: false,
        key: `${o.key}@${piece.date}`, eventId: e.id, originalDate: o.originalDate, recurring: !!e.weekdays?.length, title: e.title, color: cat.color, categoryName: cat.name, date: piece.date,
        top: Math.round(top * scale), bottom: Math.round(rawBottom * scale), startLabel, endLabel,
        continuesFromPrev: piece.start > span.start, continuesToNext: piece.end < span.end,
        status: o.interval ? o.status : "reserved", lane: 0, lanes: 1,
      });
    }
  }
  // Scheduled subtasks (completed ones too). The 30-minute fallback is for display only and is never stored.
  for (const task of tasks) for (const sub of task.subtasks ?? []) {
    if (!hasValidStart(sub.startAt)) continue;
    const pl = placeSubtask(sub, tz); const span = pl.interval; if (!span) continue;
    const startLabel = toLocal(span.start, tz).time, endLabel = toLocal(span.end, tz).time;
    for (const piece of splitByDay(span, tz)) {
      const list = out[piece.date]; if (!list) continue;
      const scale = 1440 / Math.round((dayStartUtc(addDays(piece.date, 1), tz) - dayStartUtc(piece.date, tz)) / MIN);
      list.push({
        kind: "task", done: !!sub.done, durationIsFallback: pl.durationIsFallback, invalidTime: pl.invalidTime,
        key: `task:${task.id}:${sub.id}@${piece.date}`, taskId: task.id, subtaskId: sub.id, eventId: "", originalDate: sub.startAt.slice(0, 10), recurring: false, title: sub.title, color: "slate", categoryName: task.title, date: piece.date,
        top: Math.round(minutesInto(piece.start, piece.date, tz) * scale), bottom: Math.round(minutesInto(piece.end, piece.date, tz) * scale), startLabel, endLabel,
        continuesFromPrev: piece.start > span.start, continuesToNext: piece.end < span.end, status: "normal", lane: 0, lanes: 1,
      });
    }
  }
  for (const d of dates) assignLanes(out[d]!);
  return out;
}

/** Side-by-side columns for overlapping blocks; each cluster of overlapping blocks shares one lane count. */
export function assignLanes(blocks: CalendarBlock[]) {
  blocks.sort((a, b) => a.top - b.top || b.bottom - a.bottom || a.key.localeCompare(b.key));
  let cluster: CalendarBlock[] = []; let laneEnds: number[] = []; let clusterEnd = -1;
  const close = () => { for (const b of cluster) b.lanes = laneEnds.length; cluster = []; laneEnds = []; };
  for (const b of blocks) {
    if (b.top >= clusterEnd) { close(); clusterEnd = -1; }
    let lane = laneEnds.findIndex((end) => end <= b.top);
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(b.bottom); } else laneEnds[lane] = b.bottom;
    b.lane = lane; cluster.push(b); clusterEnd = Math.max(clusterEnd, b.bottom);
  }
  close();
  return blocks;
}

const HE_DAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
export const hebrewWeekday = (date: string) => HE_DAYS[new Date(date + "T00:00:00Z").getUTCDay()]!;
export const shortDate = (date: string) => { const [, m, d] = date.split("-"); return `${Number(d)}.${Number(m)}`; };

/** Read-only facts about one scheduled subtask for its details dialog. `date`/`startTime` are where it is drawn; `stored*` are what the user saved. */
export type SubtaskDetails = {
  title: string; listTitle: string; done: boolean;
  date: string; startTime: string; endDate: string; endTime: string;
  storedDate: string; storedTime: string;
  durationMin: number; durationIsFallback: boolean; invalidTime: boolean;
};
/** Null when the subtask no longer exists or has no valid start. Never mutates the tasks. */
export function subtaskDetails(tasks: readonly Task[], taskId: string, subtaskId: string, tz: string): SubtaskDetails | null {
  const task = tasks.find((t) => t.id === taskId), sub = task?.subtasks?.find((x) => x.id === subtaskId);
  if (!task || !sub || !hasValidStart(sub.startAt)) return null;
  const pl = placeSubtask(sub, tz); if (!pl.interval) return null;
  const start = toLocal(pl.interval.start, tz), end = toLocal(pl.interval.end, tz);
  return {
    title: sub.title, listTitle: task.title, done: !!sub.done, date: start.date, startTime: start.time, endDate: end.date, endTime: end.time,
    storedDate: sub.startAt.slice(0, 10), storedTime: sub.startAt.slice(11, 16), durationMin: pl.durationMin, durationIsFallback: pl.durationIsFallback, invalidTime: pl.invalidTime,
  };
}

/** Hebrew duration text, e.g. "45 דקות", "שעה ו־30 דקות", "שעתיים". */
export function durationLabel(min: number): string {
  const h = Math.floor(min / 60), m = min % 60;
  const hours = h === 0 ? "" : h === 1 ? "שעה" : h === 2 ? "שעתיים" : `${h} שעות`;
  const mins = m === 0 ? "" : m === 1 ? "דקה" : `${m} דקות`;
  return hours && mins ? `${hours} ו־${mins}` : hours || mins || "0 דקות";
}
export const longDate = (date: string) => { const [y, m, d] = date.split("-"); return `יום ${hebrewWeekday(date)}, ${Number(d)}.${Number(m)}.${y}`; };
