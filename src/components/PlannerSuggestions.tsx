// Read-only scheduling suggestions for one unscheduled subtask. Shows what src/lib/planner/suggestions.ts calculates; never writes tasks or planner data.
import { useMemo, useState } from "react";
import { AlertTriangle, Info, Lightbulb, Moon } from "lucide-react";
import type { PlannerData } from "@/lib/planner/data";
import { checkAcceptance, proposalFrom, type AcceptanceZones } from "@/lib/planner/acceptance";
import { isZoneBlock } from "@/lib/planner/reminder-zone";
import { suggestForSubtask, unscheduledSubtasks, SUGGESTION_DEFAULT_COUNT } from "@/lib/planner/suggestions";
import { longDate } from "@/lib/planner/view";
import type { Task } from "@/lib/tasks";

/** `zones` come from acceptanceZones(); `zonesPending` hides the time-zone note while the reminder settings are still loading. */
export function PlannerSuggestions({ data, tasks, tz, zones, zonesPending }: { data: PlannerData; tasks: readonly Task[]; tz: string; zones: AcceptanceZones; zonesPending: boolean }) {
  const choices = useMemo(() => unscheduledSubtasks(tasks), [tasks]);
  const [picked, setPicked] = useState("");
  const choice = choices.find((c) => `${c.taskId}|${c.subtaskId}` === picked) ?? null;
  // Recalculated from the current data whenever the choice, tasks or planner data change; "now" is read at that moment.
  const result = useMemo(
    () => (choice ? suggestForSubtask(data, tasks, choice.taskId, choice.subtaskId, { now: Date.now(), tz, max: SUGGESTION_DEFAULT_COUNT }) : null),
    [choice?.taskId, choice?.subtaskId, data, tasks, tz],
  );
  const stored = result?.storedDate ?? null;
  // Read-only: runs the acceptance check on the shown slots only to explain a time-zone problem early. Nothing is accepted or saved.
  const zoneNote = useMemo(() => {
    if (!result?.ok || zonesPending) return null;
    const now = Date.now();
    const hits = result.suggestions.map((s) => checkAcceptance(data, tasks, proposalFrom(result, s), { now, zones })).filter((c) => !c.ok && isZoneBlock(c.reason));
    const first = hits[0];
    return first && !first.ok ? { reason: first.reason, message: first.message, all: hits.length === result.suggestions.length } : null;
  }, [result, data, tasks, zones.planner, zones.device, JSON.stringify(zones.reminder), zonesPending]);
  return (
    <section aria-labelledby="planner-suggestions-title" dir="rtl" className="mt-5 border-t border-border pt-4">
      <h2 id="planner-suggestions-title" className="mb-1 flex items-center gap-2 text-sm font-semibold text-foreground">
        <Lightbulb aria-hidden="true" className="h-4 w-4 text-primary" />הצעות לתזמון
      </h2>
      <p className="mb-3 flex items-start gap-1.5 text-xs text-muted-foreground">
        <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />ההצעות הן להמחשה בלבד: הזמן אינו נשמר ואינו שמור עבור המשימה, והמשימה לא משתנה.
      </p>
      {choices.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">אין משימות פתוחות שעדיין לא תוזמנו.</p>
      ) : (
        <div className="grid gap-3 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:items-start">
          <div className="min-w-0">
            <label htmlFor="planner-suggestions-task" className="mb-1 block text-xs font-medium text-foreground">משימה לא מתוזמנת</label>
            <select id="planner-suggestions-task" value={choice ? picked : ""} onChange={(e) => setPicked(e.target.value)}
              className="h-10 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <option value="">בחרו משימה…</option>
              {choices.map((c) => <option key={`${c.taskId}|${c.subtaskId}`} value={`${c.taskId}|${c.subtaskId}`}>{c.title} · {c.listTitle}</option>)}
            </select>
            {stored && <p className="mt-2 text-xs text-muted-foreground">למשימה שמור תאריך בלי שעה: {longDate(stored)}. התאריך השמור לא משתנה.</p>}
          </div>
          <div className="min-w-0" aria-live="polite">
            {!result && <p className="py-2 text-sm text-muted-foreground">בחרו משימה כדי לראות עד {SUGGESTION_DEFAULT_COUNT} זמנים פנויים.</p>}
            {result && !result.ok && (
              <p role="status" data-reason={result.reason} className="flex items-start gap-2 rounded-lg bg-secondary px-3 py-2 text-sm text-foreground">
                <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />{result.message}
              </p>
            )}
            {zoneNote && (
              <p role="status" data-zone-block={zoneNote.reason} className="mb-2 flex items-start gap-2 rounded-lg bg-secondary px-3 py-2 text-sm text-foreground">
                <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <span>{zoneNote.all ? "" : "בחלק מההצעות: "}{zoneNote.message}</span>
              </p>
            )}
            {result?.ok && (
              <ul aria-label="זמנים מוצעים" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {result.suggestions.map((s) => {
                  const differs = !!stored && !s.onStoredDate;
                  return (
                    <li key={s.start} data-differs={differs ? "true" : "false"}
                      className={`min-w-0 rounded-lg border px-3 py-2 text-sm ${differs ? "border-amber-500/70 bg-amber-500/10" : "border-border bg-background"}`}>
                      <div className="font-medium text-foreground">{longDate(s.date)}</div>
                      <div className="flex flex-wrap items-center gap-x-2 text-foreground">
                        <span dir="ltr" className="tabular-nums">{s.time}–{s.endTime}</span>
                        {s.crossesMidnight && <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Moon aria-hidden="true" className="h-3 w-3" />מסתיים למחרת</span>}
                      </div>
                      {differs && (
                        <div className="mt-1 flex items-start gap-1 text-xs font-medium text-foreground">
                          <AlertTriangle aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />שונה מהתאריך השמור במשימה
                        </div>
                      )}
                      {stored && s.onStoredDate && <div className="mt-1 text-xs text-muted-foreground">בתאריך השמור במשימה</div>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
