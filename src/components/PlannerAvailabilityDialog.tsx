import { useRef, useState } from "react";
import { Check, Moon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { availabilityFormFor, buildAvailability, buildAvailabilityEdit, saveAvailability, updateAvailability, type AvailabilityErrors, type AvailabilityForm } from "@/lib/planner/availability-editor";
import type { PlannerAvailability } from "@/lib/planner/data";
import type { PlannerWriter } from "@/lib/planner/editor";

const days = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
const field = "w-full min-w-0 rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring dark:[color-scheme:dark]";

export function PlannerAvailabilityDialog({ writer, original, onClose }: { writer: PlannerWriter | null; original?: PlannerAvailability; onClose(): void }) {
  const [form, setForm] = useState<AvailabilityForm>(() => original ? availabilityFormFor(original) : { weekdays: [], startTime: "09:00", endTime: "17:00" });
  const [errors, setErrors] = useState<AvailabilityErrors>({});
  const [message, setMessage] = useState("");
  const [locked, setLocked] = useState(false);
  const records = useRef<PlannerAvailability[] | null>(null);
  const submitting = useRef(false);
  const overnight = form.endTime !== "00:00" && form.endTime < form.startTime;
  const clearError = (key: keyof AvailabilityForm) => setErrors((current) => {
    const next = { ...current }; delete next[key]; return next;
  });
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!writer || submitting.current) return;
    submitting.current = true;
    try {
      if (!records.current) {
        const result = original ? buildAvailabilityEdit(form, original) : buildAvailability(form, () => crypto.randomUUID());
        if (!result.ok) { setErrors(result.errors); return; }
        records.current = result.records;
      }
      setErrors({}); setLocked(true);
      const edited = records.current[0];
      if (original && !edited) return;
      const result = original && edited ? updateAvailability(writer, original, edited) : saveAvailability(writer, records.current);
      if (result.ok) onClose(); else setMessage(result.message);
    } finally { submitting.current = false; }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent dir="rtl" className="max-h-[90vh] overflow-y-auto text-start sm:max-w-md">
        <DialogHeader className="text-start sm:text-start">
          <DialogTitle className="ps-8">{original ? "עריכת זמינות" : "הוסף זמינות"}</DialogTitle>
          <DialogDescription className="sr-only">ימי השבוע ושעות הזמינות</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} className="space-y-4">
          <fieldset disabled={locked || !writer} aria-describedby={errors.weekdays ? "availability-days-error" : undefined}>
            <legend className="mb-2 text-sm font-medium text-foreground">{original ? "יום" : "ימים"}</legend>
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
              {days.map((day, weekday) => (
                <label key={day} className="flex items-center gap-2 text-sm text-foreground">
                  <Checkbox checked={form.weekdays.includes(weekday)} aria-invalid={!!errors.weekdays}
                    onCheckedChange={(checked) => { clearError("weekdays"); setForm((current) => ({ ...current, weekdays: checked === true ? (original ? [weekday] : [...current.weekdays, weekday]) : current.weekdays.filter((d) => d !== weekday) })); }} />{day}
                </label>
              ))}
            </div>
            {errors.weekdays && <p id="availability-days-error" role="alert" className="mt-2 text-xs text-destructive">{errors.weekdays}</p>}
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            {(["startTime", "endTime"] as const).map((key) => (
              <div key={key} className="min-w-0">
                <label htmlFor={`availability-${key}`} className="mb-1 block text-sm font-medium text-foreground">{key === "startTime" ? "שעת התחלה" : "שעת סיום"}</label>
                <input id={`availability-${key}`} type="time" step={60} dir="ltr" className={field} disabled={locked || !writer}
                  value={form[key]} aria-invalid={!!errors[key]} aria-describedby={errors[key] ? `availability-${key}-error` : undefined}
                  onChange={(event) => { clearError(key); clearError("endTime"); setForm((current) => ({ ...current, [key]: event.target.value })); }} />
                {errors[key] && <p id={`availability-${key}-error`} role="alert" className="mt-1 text-xs text-destructive">{errors[key]}</p>}
              </div>
            ))}
          </div>
          {overnight && <p className="flex items-center gap-1 text-sm text-muted-foreground"><Moon className="h-4 w-4" aria-hidden="true" />הסיום ביום הבא</p>}
          {!writer && <p role="alert" className="text-sm text-destructive">לא ניתן לשמור זמינות כרגע.</p>}
          {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
          <DialogFooter className="gap-2 sm:justify-start">
            <Button type="submit" disabled={!writer}><Check />{locked ? "נסה שוב" : original ? "שמור שינויים" : "הוסף זמינות"}</Button>
            <Button type="button" variant="outline" onClick={onClose}>ביטול</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}