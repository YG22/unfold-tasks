import { z } from "zod";
import { validRecord, type PlannerAvailability } from "./data";
import type { PlannerWriter } from "./editor";
import { toMinutes } from "./time";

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