import { z } from "zod";
import { validRecord, type PlannerAvailability } from "./data";
import type { PlannerWriter } from "./editor";
import { fromMinutes, toMinutes } from "./time";

export type AvailabilityForm = { weekdays: number[]; startTime: string; endTime: string };
export type AvailabilityErrors = Partial<Record<keyof AvailabilityForm, string>>;
const time = /^([01]\d|2[0-3]):[0-5]\d$/;
const schema = z.object({
  weekdays: z.array(z.number().int().min(0).max(6)).min(1, "בחרו לפחות יום אחד.").max(7)
    .refine((days) => new Set(days).size === days.length, "כל יום ניתן לבחור פעם אחת בלבד."),
  startTime: z.string().regex(time, "בחרו שעת התחלה תקינה."),
  endTime: z.string().regex(time, "בחרו שעת סיום תקינה."),
}).refine((form) => form.startTime !== form.endTime, { path: ["endTime"], message: "שעת הסיום חייבת להיות שונה משעת ההתחלה." });

export function buildAvailability(input: unknown, newId: () => string):
  | { ok: true; records: PlannerAvailability[] }
  | { ok: false; errors: AvailabilityErrors } {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const errors: AvailabilityErrors = {};
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (field === "weekdays" || field === "startTime" || field === "endTime") errors[field] ??= issue.message;
    }
    return { ok: false, errors };
  }
  const startMin = toMinutes(parsed.data.startTime);
  // Midnight is the existing model's same-day exclusive boundary (1440), not an overnight end at zero.
  const endMin = parsed.data.endTime === "00:00" ? 1440 : toMinutes(parsed.data.endTime);
  const records = [...parsed.data.weekdays].sort((a, b) => a - b).map((weekday) => ({
    id: newId(), weekday, startMin, endMin, endsNextDay: endMin < startMin,
  }));
  return { ok: true, records };
}

export function saveAvailability(writer: Pick<PlannerWriter, "get" | "upsert">, records: readonly PlannerAvailability[]):
  { ok: true } | { ok: false; message: string } {
  if (!records.length || records.length > 7 || records.some((record) => !validRecord("availability", record))
    || new Set(records.map((record) => record.id)).size !== records.length
    || new Set(records.map((record) => record.weekday)).size !== records.length) {
    return { ok: false, message: "נתוני הזמינות אינם תקינים. לא נשמרו שינויים." };
  }
  try {
    for (const record of records) {
      const existing = writer.get().availability.find((window) => window.id === record.id);
      if (existing) {
        if (existing.weekday === record.weekday && existing.startMin === record.startMin && existing.endMin === record.endMin && existing.endsNextDay === record.endsNextDay) continue;
        return { ok: false, message: "לא ניתן להשלים את ההוספה: אחד הפריטים השתנה. הזמינות שכבר נוספה נשארה ללא שינוי." };
      }
      if (!writer.upsert("availability", record).ok) return { ok: false, message: "לא ניתן להשלים את ההוספה. חלק מהימים עשויים כבר להופיע; נסו שוב להשלמת הימים שנותרו." };
    }
    return { ok: true };
  } catch {
    return { ok: false, message: "לא ניתן להשלים את השמירה במכשיר. חלק מהימים עשויים כבר להופיע; נסו שוב עם אותם פרטים." };
  }
}

/** Each weekday is an independent stored window: edits never expand it into multiple records. */
export function availabilityFormFor(record: PlannerAvailability): AvailabilityForm {
  return { weekdays: [record.weekday], startTime: fromMinutes(record.startMin), endTime: record.endMin === 1440 ? "00:00" : fromMinutes(record.endMin) };
}

export function buildAvailabilityEdit(input: AvailabilityForm, original: PlannerAvailability) {
  if (input.weekdays.length > 1) return { ok: false as const, errors: { weekdays: "בעריכת חלון זמינות יש לבחור יום אחד בלבד." } };
  return buildAvailability(input, () => original.id);
}

const sameWindow = (a: PlannerAvailability, b: PlannerAvailability) =>
  a.id === b.id && a.weekday === b.weekday && a.startMin === b.startMin && a.endMin === b.endMin && a.endsNextDay === b.endsNextDay;

export function updateAvailability(writer: Pick<PlannerWriter, "get" | "upsert">, original: PlannerAvailability, record: PlannerAvailability):
  { ok: true } | { ok: false; message: string } {
  if (original.id !== record.id || !validRecord("availability", record)) return { ok: false, message: "נתוני הזמינות אינם תקינים. לא נשמרו שינויים." };
  try {
    const current = writer.get().availability.find((window) => window.id === original.id);
    if (!current || (!sameWindow(current, original) && !sameWindow(current, record))) {
      return { ok: false, message: "חלון הזמינות השתנה או אינו קיים עוד. סגרו ופתחו מחדש את העריכה לפני השמירה." };
    }
    // Delegate even identical retries so the store's unresolved-conflict guard is preserved.
    const result = writer.upsert("availability", record);
    if (!result.ok) return { ok: false, message: result.reason === "conflict"
      ? "הזמינות לא נשמרה: קיימת התנגשות גרסאות. יש לבחור איזו גרסה לשמור."
      : "לא ניתן לשמור את הזמינות כרגע. נסו שוב." };
    return { ok: true };
  } catch {
    return { ok: false, message: "לא ניתן להשלים את השמירה במכשיר. נסו שוב עם אותם פרטים." };
  }
}

/** Soft-delete exactly the confirmed record. A missing, changed or already hidden record is never deleted again. */
export function deleteAvailability(writer: Pick<PlannerWriter, "get" | "remove">, original: PlannerAvailability):
  { ok: true } | { ok: false; message: string } {
  if (!validRecord("availability", original)) return { ok: false, message: "נתוני הזמינות אינם תקינים. לא בוצעה מחיקה." };
  try {
    const current = writer.get().availability.find((window) => window.id === original.id);
    if (!current) return { ok: false, message: "חלון הזמינות כבר נמחק או אינו קיים. רעננו ונסו שוב." };
    if (!sameWindow(current, original)) return { ok: false, message: "חלון הזמינות השתנה. סגרו את האישור ופתחו אותו מחדש לפני המחיקה." };
    const result = writer.remove("availability", original.id);
    if (result.ok) return { ok: true };
    if (result.reason === "conflict") return { ok: false, message: "הזמינות לא נמחקה: קיימת התנגשות גרסאות. יש לבחור איזו גרסה לשמור." };
    if (result.reason === "missing") return { ok: false, message: "חלון הזמינות כבר נמחק או אינו קיים. רעננו ונסו שוב." };
    return { ok: false, message: "הזמינות לא נמחקה. ייתכן שהיא השתנתה במכשיר אחר או שקיימת התנגשות גרסאות. רעננו ונסו שוב." };
  } catch {
    return { ok: false, message: "לא ניתן להשלים את המחיקה במכשיר. נסו שוב; שאר חלונות הזמינות לא השתנו." };
  }
}