// "התכנון שלי": weekly and daily calendar with event management (create, edit, cancel one occurrence, delete).
// Scheduled subtasks are drawn read-only from the task data the page already holds. The only task write is an explicitly
// confirmed "שבץ משימה", which sets one subtask's start through the page's own task-update function (taskActions).
// Writes go only through the existing planner stores (guest storage or signed-in sync) via src/lib/planner/editor.ts.
import { acceptanceZones } from "@/lib/planner/reminder-zone";
import { fetchReminderSettings, useReminderSettings } from "./useReminderZone";
import { createAcceptor, type AcceptOutcome } from "@/lib/planner/accept";
import type { SlotProposal } from "@/lib/planner/acceptance";
import type { TaskSyncStatus } from "@/lib/planner/accept-safety";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarDays, Check, ChevronLeft, ChevronRight, CloudOff, Loader2, Moon, Plus, Square, SquareCheck } from "lucide-react";
import { calendarWeek, hebrewWeekday, layoutDays, shortDate, type CalendarBlock } from "@/lib/planner/view";
import { addDays } from "@/lib/planner/time";
import type { Task } from "@/lib/tasks";
import { usePlanner } from "./usePlanner";
import { EventDialog, type DialogTarget } from "./PlannerEventDialog";
import { PlannerAvailability } from "./PlannerAvailability";
import { SubtaskDialog } from "./PlannerSubtaskDialog";
import { PlannerSuggestions } from "./PlannerSuggestions";

const HOUR_PX = 44;
const hours = Array.from({ length: 24 }, (_, h) => h);
/** The device zone exactly as the browser reports it; empty when unknown, which blocks acceptance instead of guessing. */
const deviceTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "";
const browserTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Jerusalem";

const SAVE_LABEL: Record<string, string> = { saved: "נשמר", pending: "ממתין לשמירה…", syncing: "שומר…", offline: "אין חיבור – השינויים יישמרו כשיחזור", conflict: "יש שינוי שלא נשמר", error: "שגיאה בשמירה", local: "נשמר במכשיר" };

/** The page's own task list access: the current list, a fresh server copy when tasks sync to the account, and its existing update function. */
export type TaskActions = { current(): readonly Task[]; remote: null | (() => Promise<readonly Task[]>); update(fn: (prev: Task[]) => Task[]): readonly Task[] };

/** `taskSync` is the page's existing task sync status, or null when tasks are kept only on this device. */
export function PlannerView({ userId, today, tasks, taskActions, taskSync = null }: { userId: string | null; today: string; tasks: readonly Task[]; taskActions?: TaskActions; taskSync?: TaskSyncStatus }) {
  const p = usePlanner(userId);
  const state = p.status === "ready" && p.data ? { status: "ready" as const, data: p.data } : p.status === "error" ? { status: "error" as const, message: p.errorMessage } : { status: "loading" as const };
  const retry = p.retry;
  const [target, setTarget] = useState<DialogTarget | null>(null);
  const [subtask, setSubtask] = useState<{ taskId: string; subtaskId: string } | null>(null);
  const [mode, setMode] = useState<"week" | "day">("week");
  const [anchor, setAnchor] = useState(today);
  const tz = (state.status === "ready" && state.data.settings.timezone) || browserTz();
  const reminderSettings = useReminderSettings(userId);
  const zones = acceptanceZones(tz, deviceTz(), reminderSettings);
  const acceptor = useMemo(() => createAcceptor(), []);
  // Runs only after the user confirms one slot: everything is read again and re-checked before the single save.
  const accept = taskActions ? (proposal: SlotProposal): Promise<AcceptOutcome> => acceptor(proposal, {
    now: () => Date.now(), currentTasks: taskActions.current, remoteTasks: taskActions.remote, update: taskActions.update,
    plannerData: p.refresh,
    zones: async (d) => acceptanceZones(d.settings.timezone || browserTz(), deviceTz(), await fetchReminderSettings(userId)),
  }) : null;
  const dates = mode === "week" ? calendarWeek(anchor) : [anchor];
  const layout = useMemo(() => (state.status === "ready" ? layoutDays(state.data, dates, tz, tasks) : {}), [state, dates.join(), tz, tasks]);
  const empty = state.status === "ready" && Object.values(layout).every((l) => !l.length);
  const hasTasks = Object.values(layout).some((l) => l.some((b) => b.kind === "task"));
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = 7 * HOUR_PX; }, [mode, state.status]);

  const step = mode === "week" ? 7 : 1;
  const title = mode === "week" ? `${shortDate(dates[0] ?? anchor)} – ${shortDate(dates[6] ?? anchor)}` : `יום ${hebrewWeekday(anchor)}, ${shortDate(anchor)}`;

  return (
    <section aria-label="התכנון שלי" className="mb-6 rounded-2xl bg-card p-3 shadow-[var(--shadow-soft)] sm:p-4 lg:mx-[calc((100%-100vw+2rem)/2)] lg:w-[calc(100vw-2rem)]">
      <div className="mb-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:flex sm:justify-between">
        <div role="group" aria-label="תצוגה" className="flex rounded-xl bg-secondary p-1">
          {(["week", "day"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
              {m === "week" ? "שבוע" : "יום"}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          {p.writer && (
            <button type="button" onClick={() => setTarget({ kind: "new", date: anchor })}
              className="me-1 inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90">
              <Plus className="h-4 w-4" />אירוע חדש
            </button>
          )}
          <button type="button" aria-label={mode === "week" ? "השבוע הקודם" : "היום הקודם"} onClick={() => setAnchor(addDays(anchor, -step))}
            className="rounded-lg p-2 text-muted-foreground hover:bg-secondary hover:text-foreground"><ChevronRight className="h-4 w-4" /></button>
          <button type="button" onClick={() => setAnchor(today)} className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-secondary">היום</button>
          <button type="button" aria-label={mode === "week" ? "השבוע הבא" : "היום הבא"} onClick={() => setAnchor(addDays(anchor, step))}
            className="rounded-lg p-2 text-muted-foreground hover:bg-secondary hover:text-foreground"><ChevronLeft className="h-4 w-4" /></button>
        </div>
      </div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground" aria-live="polite">{title}</h2>
        {state.status === "ready" && (
          <span role="status" className={`inline-flex items-center gap-1 text-xs ${p.save === "conflict" || p.save === "error" ? "text-destructive" : "text-muted-foreground"}`}>
            {p.save === "syncing" || p.save === "pending" ? <Loader2 className="h-3 w-3 animate-spin" /> : p.save === "offline" ? <CloudOff className="h-3 w-3" /> : p.save === "conflict" || p.save === "error" ? <AlertTriangle className="h-3 w-3" /> : <Check className="h-3 w-3" />}
            {SAVE_LABEL[p.save]}
          </span>
        )}
      </div>
      {p.conflicts.map((c) => (
        <div key={c.key} role="alert" className="mb-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-foreground">
          <p>שינוי שעשית לא נשמר, כי אותו פריט השתנה במכשיר אחר{c.reason === "deleted" ? " ונמחק שם" : ""}. מה לשמור?</p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => p.resolve(c.key, "mine")} className="rounded-lg bg-primary px-3 py-1 text-xs font-medium text-primary-foreground">את השינוי שלי</button>
            <button type="button" onClick={() => p.resolve(c.key, "server")} className="rounded-lg border border-border px-3 py-1 text-xs font-medium">את הגרסה מהמכשיר האחר</button>
          </div>
        </div>
      ))}
      {p.rejected > 0 && <p role="alert" className="mb-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{p.rejected === 1 ? "שינוי אחד נדחה ולא נשמר." : `${p.rejected} שינויים נדחו ולא נשמרו.`}</p>}

      {state.status === "loading" && (
        <p className="flex items-center gap-2 py-10 justify-center text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />טוען את התכנון…</p>
      )}
      {state.status === "error" && (
        <div role="alert" className="py-8 text-center text-sm">
          <p className="text-destructive">{state.message}</p>
          <button type="button" onClick={retry} className="mt-3 rounded-lg border border-border px-3 py-1.5 font-medium text-foreground hover:bg-secondary">נסו שוב</button>
        </div>
      )}
      {state.status === "ready" && (
        <>
          {p.readOnlyReason && <p role="alert" className="mb-2 rounded-lg bg-secondary px-3 py-2 text-xs text-muted-foreground">{p.readOnlyReason}</p>}
          {empty && (
            <p className="mb-2 flex items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-sm text-muted-foreground">
              <CalendarDays className="h-4 w-4 shrink-0" />{mode === "week" ? "אין אירועים בשבוע הזה." : "אין אירועים ביום הזה."}
            </p>
          )}
          {hasTasks && (
            <p className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
              <Square className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />משימות מתוזמנות מוצגות עם תיבת סימון, לקריאה בלבד. לחיצה פותחת פרטים.
            </p>
          )}
          <div className="overflow-x-auto">
            <div className={mode === "week" ? "min-w-[640px]" : ""}>
              <div className="flex border-b border-border" style={{ paddingInlineStart: 40 }}>
                {dates.map((d) => (
                  <div key={d} data-date={d} className={`flex-1 border-s border-border px-1 py-1.5 text-center text-xs ${d === today ? "font-bold text-primary" : "text-muted-foreground"}`}>
                    <div>{hebrewWeekday(d)}</div>
                    <div className={`mx-auto mt-0.5 inline-block rounded-full px-1.5 ${d === today ? "bg-primary text-primary-foreground" : "text-foreground"}`} aria-current={d === today ? "date" : undefined}>{shortDate(d)}</div>
                  </div>
                ))}
              </div>
              <div ref={scroller} className="relative max-h-[60vh] overflow-y-auto">
                <div className="relative flex" style={{ height: 24 * HOUR_PX }}>
                  <div className="w-10 shrink-0">
                    {hours.map((h) => (
                      <div key={h} className="relative text-[10px] tabular-nums text-muted-foreground" style={{ height: HOUR_PX }}>
                        <span className="absolute -top-1.5 start-1">{h ? `${String(h).padStart(2, "0")}:00` : ""}</span>
                      </div>
                    ))}
                  </div>
                  {dates.map((d) => (
                    <div key={d} className={`relative flex-1 border-s border-border ${d === today ? "bg-primary/5" : ""}`}>
                      {hours.map((h) => <div key={h} className="border-t border-border/60" style={{ height: HOUR_PX }} />)}
                      {(layout[d] ?? []).map((b) => b.kind === "task" ? <TaskBlock key={b.key} b={b} compact={mode === "week"} onOpen={() => { if (b.taskId && b.subtaskId) setSubtask({ taskId: b.taskId, subtaskId: b.subtaskId }); }} /> : <Block key={b.key} b={b} compact={mode === "week"} onOpen={() => setTarget({ kind: "occurrence", eventId: b.eventId, originalDate: b.originalDate })} />)}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
          <PlannerSuggestions key={`s-${userId ?? "guest"}`} data={state.data} tasks={tasks} tz={tz} zones={zones} zonesPending={reminderSettings.status === "loading"} onAccept={accept} taskSync={taskSync} />
          <PlannerAvailability key={userId ?? "guest"} rules={state.data.availability} writer={p.writer} />
        </>
      )}
      {subtask && <SubtaskDialog tasks={tasks} taskId={subtask.taskId} subtaskId={subtask.subtaskId} tz={tz} onClose={() => setSubtask(null)} />}
      {target && state.status === "ready" && (
        <EventDialog target={target} data={state.data} writer={p.writer} tz={tz} onClose={() => setTarget(null)} />
      )}
    </section>
  );
}

function Block({ b, compact, onOpen }: { b: CalendarBlock; compact: boolean; onOpen: () => void }) {
  const h = Math.max(((b.bottom - b.top) / 60) * HOUR_PX, 14);
  const w = 100 / b.lanes;
  const reserved = b.status === "reserved";
  return (
    <button type="button" onClick={onOpen} aria-label={`${b.title}, ${b.startLabel}–${b.endLabel}, ${b.categoryName}. פתיחת פרטים`}
      title={`${b.title} · ${b.startLabel}–${b.endLabel} · ${b.categoryName}${reserved ? " · זמן שמור בגלל מעבר לשעון קיץ" : ""}`}
      className={`absolute overflow-hidden rounded-md text-start hover:ring-2 hover:ring-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring border-s-4 px-1 py-0.5 text-foreground ${reserved ? "border-dashed opacity-70" : ""} ${compact ? "text-[10px] lg:text-xs" : "text-xs"}`}
      style={{
        top: (b.top / 60) * HOUR_PX, height: h, insetInlineStart: `calc(${b.lane * w}% + 1px)`, width: `calc(${w}% - 2px)`,
        background: `color-mix(in srgb, var(--cat-${b.color}) 22%, var(--card))`, borderInlineStartColor: `var(--cat-${b.color})`,
      }}
    >
      <span className="block truncate font-semibold">{b.continuesFromPrev && <Moon aria-label="ממשיך מהיום הקודם" className="me-0.5 inline h-3 w-3" />}{b.title}</span>
      {h > 26 && <span className="block truncate tabular-nums" dir="ltr">{b.startLabel}–{b.endLabel}</span>}
      {reserved && h > 38 && <span className="block truncate">זמן שמור – שעה לא קיימת</span>}
    </button>
  );
}

/** A scheduled subtask: opens read-only details, outlined instead of filled, with a checkbox mark so it never looks like an event. */
function TaskBlock({ b, compact, onOpen }: { b: CalendarBlock; compact: boolean; onOpen: () => void }) {
  const h = Math.max(((b.bottom - b.top) / 60) * HOUR_PX, 14);
  const w = 100 / b.lanes;
  const time = b.durationIsFallback ? b.startLabel : `${b.startLabel}–${b.endLabel}`;
  const notes = `${b.done ? " · הושלמה" : ""}${b.durationIsFallback ? " · ללא משך מוגדר, מוצגת כ־30 דקות" : ""}${b.invalidTime ? " · השעה שנקבעה לא קיימת ביום הזה (מעבר לשעון קיץ)" : ""}`;
  const Mark = b.done ? SquareCheck : Square;
  return (
    <button type="button" onClick={onOpen} data-kind="task" aria-label={`משימה: ${b.title}, ${time}, מתוך ${b.categoryName}${notes.replaceAll(" · ", ". ")}. פתיחת פרטים`}
      title={`משימה: ${b.title} · ${time} · ${b.categoryName}${notes}`}
      className={`absolute overflow-hidden rounded-md border border-foreground/50 bg-card hover:ring-2 hover:ring-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring px-1 py-0.5 text-start text-foreground ${b.durationIsFallback ? "border-dashed" : ""} ${b.done ? "opacity-60" : ""} ${compact ? "text-[10px] lg:text-xs" : "text-xs"}`}
      style={{ top: (b.top / 60) * HOUR_PX, height: h, insetInlineStart: `calc(${b.lane * w}% + 1px)`, width: `calc(${w}% - 2px)` }}
    >
      <span className={`block truncate font-semibold ${b.done ? "line-through" : ""}`}>
        {b.continuesFromPrev && <Moon aria-hidden="true" className="me-0.5 inline h-3 w-3" />}<Mark aria-hidden="true" className="me-0.5 inline h-3 w-3" />{b.title}
      </span>
      {h > 26 && <span className="block truncate tabular-nums" dir="ltr">{time}</span>}
    </button>
  );
}
