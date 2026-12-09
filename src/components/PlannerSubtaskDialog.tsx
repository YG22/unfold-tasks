// Read-only details of one scheduled subtask shown on the planner calendar. Never writes tasks.
import { Info, Square, SquareCheck } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { Task } from "@/lib/tasks";
import { durationLabel, longDate, subtaskDetails } from "@/lib/planner/view";

const Row = ({ k, children }: { k: string; children: React.ReactNode }) => (
  <div className="flex gap-2"><dt className="w-20 shrink-0 text-muted-foreground">{k}</dt><dd className="min-w-0 break-words text-foreground">{children}</dd></div>
);
const Note = ({ children }: { children: React.ReactNode }) => (
  <p role="note" className="flex gap-2 rounded-lg bg-secondary px-3 py-2 text-sm text-foreground"><Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" /><span>{children}</span></p>
);

export function SubtaskDialog({ tasks, taskId, subtaskId, tz, onClose }: { tasks: readonly Task[]; taskId: string; subtaskId: string; tz: string; onClose: () => void }) {
  const d = subtaskDetails(tasks, taskId, subtaskId, tz);
  const Mark = d?.done ? SquareCheck : Square;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent dir="rtl" className="max-h-[90vh] overflow-y-auto text-start sm:max-w-lg">
        <DialogHeader className="text-start sm:text-start">
          <DialogTitle className="ps-8 break-words">{d ? d.title : "המשימה אינה זמינה"}</DialogTitle>
          <DialogDescription>{d ? "משימה מתוזמנת – לצפייה בלבד. עריכה נעשית במסך הרשימות." : "המשימה נמחקה או שאין לה עוד מועד תקין."}</DialogDescription>
        </DialogHeader>
        {d && (
          <div className="space-y-3">
            <dl className="space-y-1.5 text-sm">
              <Row k="רשימה">{d.listTitle}</Row>
              <Row k="תאריך">{longDate(d.date)}</Row>
              <Row k="שעת התחלה"><span dir="ltr" className="tabular-nums">{d.startTime}</span></Row>
              <Row k="משך">{d.durationIsFallback ? "לא הוגדר" : <>{durationLabel(d.durationMin)} <span className="text-muted-foreground">(עד <span dir="ltr" className="tabular-nums">{d.endTime}</span>{d.endDate !== d.date ? " למחרת" : ""})</span></>}</Row>
              <Row k="מצב"><span className="inline-flex items-center gap-1"><Mark className="h-4 w-4" aria-hidden="true" />{d.done ? "הושלמה" : "לא הושלמה"}</span></Row>
            </dl>
            {d.durationIsFallback && <Note>למשימה לא הוגדר משך. בלוח היא מוצגת כ־30 דקות לצורך תצוגה בלבד; הערך הזה אינו נשמר במשימה.</Note>}
            {d.invalidTime && <Note>השעה שנקבעה, <span dir="ltr" className="tabular-nums">{d.storedTime}</span>, אינה קיימת ביום הזה בגלל המעבר לשעון קיץ. המשימה מוצגת ב־<span dir="ltr" className="tabular-nums">{d.startTime}</span>; השעה שנשמרה במשימה לא שונתה.</Note>}
          </div>
        )}
        <DialogFooter className="gap-2 sm:justify-start">
          <Button type="button" variant="outline" onClick={onClose}>סגירה</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
