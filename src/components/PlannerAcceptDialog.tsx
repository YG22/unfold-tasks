// Confirmation before a suggested slot is saved to a subtask. Saving happens only through `onConfirm`, once per press.
import { AlertTriangle, Info } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { durationLabel, longDate } from "@/lib/planner/view";

export type AcceptTarget = {
  title: string; listTitle: string; date: string; time: string; endTime: string; crossesMidnight: boolean;
  durationMin: number; storedDate: string | null;
};

const Row = ({ k, children }: { k: string; children: React.ReactNode }) => (
  <div className="flex gap-2"><dt className="w-20 shrink-0 text-muted-foreground">{k}</dt><dd className="min-w-0 break-words text-foreground">{children}</dd></div>
);

export function AcceptDialog({ target, saving, error, onConfirm, onClose }: { target: AcceptTarget; saving: boolean; error: string | null; onConfirm: () => void; onClose: () => void }) {
  const replaces = target.storedDate && target.storedDate !== target.date;
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent dir="rtl" className="max-h-[90vh] overflow-y-auto text-start sm:max-w-lg">
        <DialogHeader className="text-start sm:text-start">
          <DialogTitle className="ps-8 break-words">לשבץ את המשימה?</DialogTitle>
          <DialogDescription>המועד יישמר במשימה רק לאחר האישור. שאר פרטי המשימה לא משתנים.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <dl className="space-y-1.5 text-sm">
            <Row k="משימה">{target.title}</Row>
            <Row k="רשימה">{target.listTitle}</Row>
            <Row k="תאריך">{longDate(target.date)}</Row>
            <Row k="שעה"><span dir="ltr" className="tabular-nums">{target.time}–{target.endTime}</span>{target.crossesMidnight ? " (מסתיים למחרת)" : ""}</Row>
            <Row k="משך">{durationLabel(target.durationMin)}</Row>
          </dl>
          {target.storedDate && (
            <p role="note" className="flex gap-2 rounded-lg bg-secondary px-3 py-2 text-sm text-foreground">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>{replaces ? `למשימה שמור תאריך בלי שעה: ${longDate(target.storedDate)}. האישור יחליף אותו במועד שלמעלה.` : "למשימה שמור התאריך הזה בלי שעה. האישור יוסיף לו את השעה."}</span>
            </p>
          )}
          {error && (
            <p role="alert" className="flex gap-2 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-foreground">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" /><span>{error} המשימה לא שובצה.</span>
            </p>
          )}
        </div>
        <DialogFooter className="gap-2 sm:justify-start">
          {!error && <Button type="button" onClick={onConfirm} disabled={saving} aria-busy={saving}>{saving ? "בודק ושומר…" : "אישור שיבוץ"}</Button>}
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>{error ? "סגירה" : "ביטול"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
