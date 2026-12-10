// Read-only safety check for accepting a suggested slot later. Pure: reads tasks and planner data, never writes or mutates.
import type { Task } from "../tasks";
import type { PlannerData } from "./data";
import { availabilityWindows, SUGGESTION_STEP_MIN, validateAvailability } from "./model";
import { addDays, checkLocal, dueBoundaryUtc, merge, MIN, overlaps, toLocal, toMinutes, weekday } from "./time";
import { busyForRange, isRealDate, startState, subtaskProblem, SUGGESTION_REASON_TEXT, type SlotSuggestion, type SuggestionReason, type SuggestionResult } from "./suggestions";

/** What the user saw when the suggestion was generated: the subtask values it was based on and the chosen slot. */
export type SlotProposal = {
  taskId: string; subtaskId: string;
  durationMin: number; dueDate: string | null; storedDate: string | null;
  start: number; end: number; date: string; time: string;
};

export const proposalFrom = (r: Extract<SuggestionResult, { ok: true }>, s: SlotSuggestion): SlotProposal =>
  ({ taskId: r.taskId, subtaskId: r.subtaskId, durationMin: r.durationMin, dueDate: r.dueDate, storedDate: r.storedDate, start: s.start, end: s.end, date: s.date, time: s.time });

/**
 * The zones that will read the saved wall-clock start. `device` is how the task list shows it; `reminder` is the zone the
 * reminder job converts it with: "none" when no reminders can fire for this user, "unknown" when it could not be read,
 * "missing" when reminders are on without a saved zone. Build it with acceptanceZones() in reminder-zone.ts.
 */
export type AcceptanceZones = { planner: string; device: string; reminder: "none" | "unknown" | "missing" | { tz: string } };

export type AcceptanceBlock =
  | Extract<SuggestionReason, "not-found" | "completed" | "already-scheduled" | "malformed-start" | "missing-duration" | "invalid-duration" | "invalid-due-date" | "due-passed" | "invalid-time-zone" | "no-availability">
  | "invalid-proposal" | "duration-changed" | "due-date-changed" | "stored-date-changed"
  | "slot-passed" | "slot-after-due" | "slot-day-off" | "slot-outside-availability" | "slot-taken"
  | "unsafe-clock-change" | "device-zone-mismatch" | "reminder-zone-mismatch" | "reminder-zone-unknown" | "reminder-zone-missing" | "reminder-zone-invalid";

const OWN_TEXT = {
  "invalid-proposal": "ההצעה אינה תקינה. יש לבקש הצעות חדשות.",
  "duration-changed": "משך המשימה השתנה מאז שההצעה הוצגה. יש לבקש הצעות חדשות.",
  "due-date-changed": "תאריך היעד של המשימה השתנה מאז שההצעה הוצגה. יש לבקש הצעות חדשות.",
  "stored-date-changed": "התאריך השמור במשימה השתנה מאז שההצעה הוצגה. יש לבקש הצעות חדשות.",
  "slot-passed": "מועד ההצעה כבר עבר. יש לבקש הצעות חדשות.",
  "slot-after-due": "ההצעה מסתיימת אחרי תאריך היעד של המשימה.",
  "slot-day-off": "היום של ההצעה הוגדר כיום ללא הצעות.",
  "slot-outside-availability": "ההצעה כבר אינה בתוך שעות הזמינות.",
  "slot-taken": "הזמן שהוצע כבר תפוס. יש לבקש הצעות חדשות.",
  "unsafe-clock-change": "השעה שהוצעה נופלת על החלפת שעון ואינה חד־משמעית, ולכן לא ניתן לקבוע אותה.",
  "device-zone-mismatch": "אזור הזמן של המכשיר שונה מאזור הזמן של התכנון, ולכן השעה תוצג במשימה בזמן אחר. לא ניתן לקבוע את ההצעה.",
  "reminder-zone-mismatch": "אזור הזמן של התזכורות שונה מאזור הזמן של התכנון, ולכן התזכורת הייתה נשלחת בזמן אחר. לא ניתן לקבוע את ההצעה.",
  "reminder-zone-unknown": "לא ניתן לבדוק את אזור הזמן של התזכורות כרגע. יש לנסות שוב מאוחר יותר.",
  "reminder-zone-missing": "התזכורות פעילות אך לא נשמר להן אזור זמן, ולכן לא ניתן לדעת מתי תישלח התזכורת. יש לפתוח את הגדרות ההתראות ולנסות שוב.",
  "reminder-zone-invalid": "אזור הזמן השמור של התזכורות אינו תקין. יש לפתוח את הגדרות ההתראות ולנסות שוב.",
} as const;
export const ACCEPTANCE_TEXT: Record<AcceptanceBlock, string> = { ...SUGGESTION_REASON_TEXT, ...OWN_TEXT };

export type AcceptanceCheck =
  /** `startAt` is the exact value an accept step would save; this function saves nothing. */
  | { ok: true; taskId: string; subtaskId: string; startAt: string; start: number; end: number; endDate: string; endTime: string; crossesMidnight: boolean }
  | { ok: false; reason: AcceptanceBlock; message: string };

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const validShape = (p: SlotProposal) =>
  !!p && typeof p.taskId === "string" && typeof p.subtaskId === "string"
  && Number.isInteger(p.durationMin) && p.durationMin > 0
  && (p.dueDate === null || isRealDate(p.dueDate)) && (p.storedDate === null || isRealDate(p.storedDate))
  && Number.isFinite(p.start) && Number.isFinite(p.end) && isRealDate(p.date)
  && typeof p.time === "string" && TIME.test(p.time) && toMinutes(p.time) % SUGGESTION_STEP_MIN === 0;

/** True when `zone` reads the wall clock `date time` as exactly the instant `start` (no gap, no repeated hour) and sees the same end. */
function sameReading(p: SlotProposal, planner: string, zone: string): boolean {
  const c = checkLocal(p.date, p.time, zone);
  if (c.status !== "normal" || c.utc !== p.start) return false;
  const a = toLocal(p.end, planner), b = toLocal(p.end, zone);
  return a.date === b.date && a.time === b.time;
}

/**
 * Re-checks one previously shown slot against the current tasks and planner data. Order: the subtask itself, values the
 * suggestion was based on, clock safety, zones, then that the slot is still future, allowed and free.
 */
export function checkAcceptance(data: PlannerData, tasks: readonly Task[], p: SlotProposal, opts: { now: number; zones: AcceptanceZones }): AcceptanceCheck {
  const fail = (reason: AcceptanceBlock): AcceptanceCheck => ({ ok: false, reason, message: ACCEPTANCE_TEXT[reason] });
  if (!validShape(p) || !Number.isFinite(opts?.now)) return fail("invalid-proposal");

  const sub = tasks.find((t) => t.id === p.taskId)?.subtasks?.find((s) => s.id === p.subtaskId);
  if (!sub) return fail("not-found");
  if (sub.done) return fail("completed");
  const st = startState(sub.startAt);
  if (st === "scheduled") return fail("already-scheduled");
  if (st === "malformed") return fail("malformed-start");
  if ((sub.durationMin ?? null) !== p.durationMin) return fail(sub.durationMin ? "duration-changed" : "missing-duration");
  if ((sub.dueDate || null) !== p.dueDate) return fail("due-date-changed");
  if ((st === "date-only" ? (sub.startAt as string) : null) !== p.storedDate) return fail("stored-date-changed");
  const problem = subtaskProblem(sub);
  if (problem) return fail(problem as AcceptanceBlock);

  // Clock safety in the planner zone: the wall clock must name exactly one instant, and the end is real elapsed time.
  const { planner, device, reminder } = opts.zones;
  let local;
  try { local = checkLocal(p.date, p.time, planner); toLocal(p.start, device); }
  catch { return fail("invalid-time-zone"); }
  if (reminder === "unknown") return fail("reminder-zone-unknown");
  if (reminder === "missing") return fail("reminder-zone-missing");
  if (typeof reminder === "object") try { toLocal(p.start, reminder.tz); } catch { return fail("reminder-zone-invalid"); }
  if (local.status !== "normal") return fail("unsafe-clock-change");
  if (local.utc !== p.start || p.end !== p.start + p.durationMin * MIN) return fail("invalid-proposal");

  if (!sameReading(p, planner, device)) return fail("device-zone-mismatch");
  if (typeof reminder === "object" && !sameReading(p, planner, reminder.tz)) return fail("reminder-zone-mismatch");

  if (p.start < opts.now) return fail("slot-passed");
  if (p.dueDate && dueBoundaryUtc(p.dueDate, planner) <= opts.now) return fail("due-passed");
  if (p.dueDate && p.end > dueBoundaryUtc(p.dueDate, planner)) return fail("slot-after-due");

  const daysOff = data.settings.suggestionDaysOff ?? [];
  const rules = data.availability.filter((r) => validateAvailability(r));
  if (!rules.some((r) => !daysOff.includes(r.weekday))) return fail("no-availability");
  if (daysOff.includes(weekday(p.date))) return fail("slot-day-off");
  const end = toLocal(p.end, planner);
  // One day early so an overnight window from the previous day counts; past the end date so a midnight crossing is covered.
  const windows = availabilityWindows(rules, addDays(p.date, -1), addDays(end.date, 1), planner, daysOff);
  if (!windows.some((w) => w.start <= p.start && p.end <= w.end)) return fail("slot-outside-availability");
  const busy = merge(busyForRange(data, tasks, p.date, addDays(end.date, 1), planner, 2 + Math.ceil(p.durationMin / 1440)));
  if (busy.some((b) => overlaps(p, b))) return fail("slot-taken");

  return { ok: true, taskId: p.taskId, subtaskId: p.subtaskId, startAt: `${p.date}T${p.time}`, start: p.start, end: p.end, endDate: end.date, endTime: end.time, crossesMidnight: p.end > dueBoundaryUtc(p.date, planner) };
}
