// Read-only scheduling suggestions for unscheduled subtasks.
// Pure adapter over the existing calculations (expand, placeSubtask, busyItems, suggest). Never writes or mutates anything.
import type { SubTask, Task } from "../tasks";
import type { PlannerData } from "./data";
import { busyItems, expand, placeSubtask, suggest, validateAvailability, type BusyItem, type TaskPlacement } from "./model";
import { addDays, dueBoundaryUtc, merge, toLocal } from "./time";
import { hasValidStart } from "./view";

export const SUGGESTION_DEFAULT_DAYS = 14;
export const SUGGESTION_MAX_DAYS = 60;
export const SUGGESTION_DEFAULT_COUNT = 5;
export const SUGGESTION_MAX_COUNT = 20;

export type SuggestionReason =
  | "not-found" | "completed" | "already-scheduled" | "malformed-start"
  | "missing-duration" | "invalid-duration" | "invalid-due-date" | "due-passed"
  | "invalid-time-zone" | "invalid-input" | "no-availability" | "no-slot-before-due" | "no-free-slot";

export const SUGGESTION_REASON_TEXT: Record<SuggestionReason, string> = {
  "not-found": "המשימה אינה קיימת עוד.",
  completed: "המשימה כבר הושלמה.",
  "already-scheduled": "למשימה כבר נקבעו תאריך ושעת התחלה.",
  "malformed-start": "זמן ההתחלה השמור של המשימה אינו תקין. יש לתקן אותו לפני קבלת הצעות.",
  "missing-duration": "יש להגדיר משך למשימה כדי לקבל הצעות.",
  "invalid-duration": "משך המשימה אינו תקין.",
  "invalid-due-date": "תאריך היעד של המשימה אינו תקין.",
  "due-passed": "תאריך היעד של המשימה כבר עבר.",
  "invalid-time-zone": "אזור הזמן אינו תקין.",
  "invalid-input": "לא ניתן לחשב הצעות.",
  "no-availability": "לא הוגדרו שעות זמינות בימים המותרים להצעות.",
  "no-slot-before-due": "אין זמן פנוי מתאים לפני תאריך היעד.",
  "no-free-slot": "לא נמצא זמן פנוי מתאים בימים הקרובים.",
};

export const isRealDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s;

export type StartState = "none" | "date-only" | "scheduled" | "malformed";
/** Classifies a stored start without correcting it. Date-only starts count as unscheduled. */
export function startState(startAt: unknown): StartState {
  if (startAt == null || startAt === "") return "none";
  if (typeof startAt !== "string") return "malformed";
  if (hasValidStart(startAt)) return "scheduled";
  return isRealDate(startAt) ? "date-only" : "malformed";
}

/** Problems that can be told from the subtask alone, in the order they are reported. */
export function subtaskProblem(sub: SubTask): SuggestionReason | null {
  if (sub.done) return "completed";
  const st = startState(sub.startAt);
  if (st === "scheduled") return "already-scheduled";
  if (st === "malformed") return "malformed-start";
  const d: unknown = sub.durationMin;
  if (d == null || d === 0) return "missing-duration";
  if (typeof d !== "number" || !Number.isInteger(d) || d < 0) return "invalid-duration";
  if (sub.dueDate != null && sub.dueDate !== "" && !isRealDate(sub.dueDate)) return "invalid-due-date";
  return null;
}

export type UnscheduledSubtask = {
  taskId: string; subtaskId: string; title: string; listTitle: string;
  start: "none" | "date-only" | "malformed";
  /** The date saved on a date-only start; reported as is and never replaced. */
  storedDate: string | null;
  /** Why suggestions cannot be offered for this subtask as saved; null when they can be calculated. */
  problem: SuggestionReason | null;
};

/** Incomplete subtasks without a valid date-and-time start, in list order. */
export function unscheduledSubtasks(tasks: readonly Task[]): UnscheduledSubtask[] {
  const out: UnscheduledSubtask[] = [];
  for (const task of tasks) for (const sub of task.subtasks ?? []) {
    if (sub.done) continue;
    const start = startState(sub.startAt);
    if (start === "scheduled") continue;
    out.push({ taskId: task.id, subtaskId: sub.id, title: sub.title, listTitle: task.title, start, storedDate: start === "date-only" ? (sub.startAt as string) : null, problem: subtaskProblem(sub) });
  }
  return out;
}

/**
 * Everything occupying time around local dates [from, to): event occurrences with exceptions applied, protective
 * reservations, travel buffers and scheduled subtasks (completed ones too). Events are expanded two days before and
 * `after` days past the range so long or overnight items and their travel on neighbouring dates are counted.
 */
export function busyForRange(data: PlannerData, tasks: readonly Task[], from: string, to: string, tz: string, after = 2): BusyItem[] {
  const occs = expand(data.events, data.exceptions, addDays(from, -2), addDays(to, after), tz);
  const placed: TaskPlacement[] = [];
  for (const task of tasks) for (const sub of task.subtasks ?? []) if (hasValidStart(sub.startAt)) placed.push(placeSubtask(sub, tz));
  return busyItems(occs, data.events, placed);
}

export type SlotSuggestion = {
  start: number; end: number; // UTC instants, half-open
  date: string; time: string; endDate: string; endTime: string; // local wall clock in the planner zone
  crossesMidnight: boolean;
  /** True when the slot starts on the date saved in a date-only start. */
  onStoredDate: boolean;
};

export type SuggestionResult =
  | { ok: true; taskId: string; subtaskId: string; durationMin: number; dueDate: string | null; storedDate: string | null; suggestions: SlotSuggestion[] }
  | { ok: false; taskId: string; subtaskId: string; reason: SuggestionReason; message: string; storedDate: string | null };

export type SuggestionOptions = { now: number; tz: string; days?: number; max?: number };

const clamp = (n: number | undefined, def: number, hi: number) => (Number.isFinite(n) ? Math.min(hi, Math.max(1, Math.floor(n as number))) : def);

/** Up to `max` earliest free starts on the 15-minute grid for one unscheduled subtask, or the reason there are none. */
export function suggestForSubtask(data: PlannerData, tasks: readonly Task[], taskId: string, subtaskId: string, opts: SuggestionOptions): SuggestionResult {
  const task = tasks.find((t) => t.id === taskId), sub = task?.subtasks?.find((s) => s.id === subtaskId);
  const storedDate = sub && startState(sub.startAt) === "date-only" ? (sub.startAt as string) : null;
  const fail = (reason: SuggestionReason): SuggestionResult => ({ ok: false, taskId, subtaskId, reason, message: SUGGESTION_REASON_TEXT[reason], storedDate });
  if (!task || !sub) return fail("not-found");
  const problem = subtaskProblem(sub);
  if (problem) return fail(problem);
  if (!Number.isFinite(opts.now)) return fail("invalid-input");
  const tz = opts.tz;
  let from: string;
  try { from = toLocal(opts.now, tz).date; } catch { return fail("invalid-time-zone"); }

  const durationMin = sub.durationMin as number; // a real saved duration; the display fallback is never used here
  const dueDate = sub.dueDate || null;
  if (dueDate && dueBoundaryUtc(dueDate, tz) <= opts.now) return fail("due-passed");

  const daysOff = data.settings.suggestionDaysOff ?? [];
  const rules = data.availability.filter((r) => validateAvailability(r));
  if (!rules.some((r) => !daysOff.includes(r.weekday))) return fail("no-availability");

  const days = clamp(opts.days, SUGGESTION_DEFAULT_DAYS, SUGGESTION_MAX_DAYS), max = clamp(opts.max, SUGGESTION_DEFAULT_COUNT, SUGGESTION_MAX_COUNT);
  const to = addDays(from, days);
  const busy = merge(busyForRange(data, tasks, from, to, tz, 2 + Math.ceil(durationMin / 1440)));
  const base = { durationMin, now: opts.now, from, days, tz, availability: rules, busy, daysOff };
  const found = suggest({ ...base, dueDate, max });
  if (!found.length) return fail(dueDate && suggest({ ...base, dueDate: null, max: 1 }).length ? "no-slot-before-due" : "no-free-slot");

  const suggestions = found.map((s): SlotSuggestion => {
    const end = toLocal(s.end, tz);
    return { start: s.start, end: s.end, date: s.date, time: s.time, endDate: end.date, endTime: end.time, crossesMidnight: s.end > dueBoundaryUtc(s.date, tz), onStoredDate: storedDate === s.date };
  });
  return { ok: true, taskId, subtaskId, durationMin, dueDate, storedDate, suggestions };
}
