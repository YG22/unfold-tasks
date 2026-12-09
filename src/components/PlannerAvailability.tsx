import { useRef, useState } from "react";
import { Clock, Moon, Pencil, Plus, Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { PlannerAvailabilityDialog } from "./PlannerAvailabilityDialog";
import { deleteAvailability } from "@/lib/planner/availability-editor";
import type { PlannerWriter } from "@/lib/planner/editor";
import type { PlannerAvailability as Availability } from "@/lib/planner/data";
import { groupAvailability } from "@/lib/planner/availability-display";
import { fromMinutes } from "@/lib/planner/time";

const weekdays = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];

export function PlannerAvailability({ rules, writer }: { rules: readonly Availability[]; writer: PlannerWriter | null }) {
  const groups = groupAvailability(rules);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Availability | null>(null);
  const [deleting, setDeleting] = useState<Availability | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [deletingBusy, setDeletingBusy] = useState(false);
  const submittingDelete = useRef(false);
  const closeDelete = () => { setDeleting(null); setDeleteError(""); };
  const confirmDelete = () => {
    if (!writer || !deleting || submittingDelete.current) return;
    submittingDelete.current = true; setDeletingBusy(true);
    try {
      const result = deleteAvailability(writer, deleting);
      if (result.ok) closeDelete(); else setDeleteError(result.message);
    } finally {
      submittingDelete.current = false; setDeletingBusy(false);
    }
  };
  return (
    <section aria-labelledby="planner-availability-title" dir="rtl" className="mt-5 border-t border-border pt-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 id="planner-availability-title" className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Clock aria-hidden="true" className="h-4 w-4 text-primary" />הזמינות שלי
      </h2>
      <Button type="button" size="sm" disabled={!writer} onClick={() => setAdding(true)}><Plus />הוסף זמינות</Button>
      </div>
      {groups.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">לא הוגדרו שעות זמינות.</p>
      ) : (
        <dl className="grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {groups.map(({ weekday, windows }) => (
            <div key={weekday} className="min-w-0 border-b border-border py-3">
              <dt className="mb-2 text-sm font-medium text-foreground">יום {weekdays[weekday]}</dt>
              <dd>
                <ul className="space-y-2">
                  {windows.map((window) => (
                    <li key={window.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                      <span dir="ltr" className="shrink-0 tabular-nums text-foreground">{fromMinutes(window.startMin)}–{fromMinutes(window.endMin)}</span>
                      {window.endsNextDay && (
                        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                          <Moon aria-hidden="true" className="h-3 w-3 shrink-0" />למחרת, יום {weekdays[(weekday + 1) % 7]}
                        </span>
                      )}
                      <span className="flex shrink-0 items-center gap-1">
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" disabled={!writer}
                          title="עריכת זמינות" aria-label={`עריכת זמינות ביום ${weekdays[weekday]} ${fromMinutes(window.startMin)}–${fromMinutes(window.endMin)}`}
                          onClick={() => setEditing({ ...window })}><Pencil className="h-4 w-4" /></Button>
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0 text-destructive" disabled={!writer}
                          title="מחיקת זמינות" aria-label={`מחיקת זמינות ביום ${weekdays[weekday]} ${fromMinutes(window.startMin)}–${fromMinutes(window.endMin)}`}
                          onClick={() => { setDeleteError(""); setDeleting({ ...window }); }}><Trash2 aria-hidden="true" className="h-4 w-4" /></Button>
                      </span>
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {adding && <PlannerAvailabilityDialog writer={writer} onClose={() => setAdding(false)} />}
      {editing && <PlannerAvailabilityDialog key={editing.id} writer={writer} original={editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <AlertDialog open onOpenChange={(open) => { if (!open && !deletingBusy) closeDelete(); }}>
          <AlertDialogContent dir="rtl" className="text-start sm:max-w-md">
            <AlertDialogHeader className="text-start sm:text-start">
              <AlertDialogTitle>למחוק את חלון הזמינות?</AlertDialogTitle>
              <AlertDialogDescription>
                הזמינות ביום {weekdays[deleting.weekday]} <span dir="ltr" className="tabular-nums">{fromMinutes(deleting.startMin)}–{fromMinutes(deleting.endMin)}</span>{deleting.endsNextDay ? " (עד למחרת)" : ""} תימחק מהרשימה. שאר חלונות הזמינות לא ישתנו.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {deleteError && <p role="alert" className="text-sm text-destructive">{deleteError}</p>}
            <AlertDialogFooter className="gap-2 sm:justify-start sm:space-x-0">
              <Button type="button" variant="destructive" disabled={!writer || deletingBusy} onClick={confirmDelete}>{deletingBusy ? "מוחק…" : "מחיקה"}</Button>
              <AlertDialogCancel disabled={deletingBusy}>ביטול</AlertDialogCancel>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  );
}