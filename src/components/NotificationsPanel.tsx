import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, BellOff, Send, SendHorizontal } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { getVapidPublicKey, removeSubscription, saveSubscription, sendTestPush, sendTestPushAll, simulateReminder } from "@/lib/push.functions";
import { unb64u } from "@/lib/webpush";
import { canEditSettings, readSettings, saveSwitch, shownOptions, switchZone, zoneNotice, type ReminderOptions, type SettingsDb, type SettingsLoad } from "@/lib/notification-zone";

const btn =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-50";
const btn2 =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-secondary px-4 py-2 text-sm font-medium text-foreground transition hover:bg-accent disabled:opacity-50";

type Env = "ok" | "unsupported" | "iframe";
const SW = "/push-sw.js";
const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || null;
const COLS = "enabled,remind_before,remind_at_start,timezone";

/** The only reads and writes of notification settings on this screen. */
function settingsDb(userId: string): SettingsDb {
  const stamp = () => new Date().toISOString();
  return {
    read: async () => {
      const { data, error } = await supabase.from("notification_settings").select(COLS).eq("user_id", userId).maybeSingle();
      return error ? { ok: false } : { ok: true, row: data };
    },
    insert: async (row) => !(await supabase.from("notification_settings").insert({ user_id: userId, ...row, updated_at: stamp() })).error,
    update: async (patch, where) => {
      let q = supabase.from("notification_settings").update({ ...patch, updated_at: stamp() }).eq("user_id", userId);
      if (where) q = where.timezone === null ? q.is("timezone", null) : q.eq("timezone", where.timezone);
      const { data, error } = await q.select("user_id");
      return error ? null : data.length;
    },
  };
}

const PERM: Record<string, string> = {
  granted: "ניתנה הרשאה",
  denied: "ההרשאה נחסמה. אפשר לאשר אותה בהגדרות האתר בדפדפן (סמל המנעול ליד הכתובת ← הרשאות ← התראות).",
  default: "עדיין לא התבקשה הרשאה",
};

async function currentSub() {
  if (!(await navigator.serviceWorker.getRegistration("/"))) return null;
  const reg = await navigator.serviceWorker.ready;
  if (!reg.active?.scriptURL.endsWith(SW)) return null;
  return reg.pushManager.getSubscription();
}

export function NotificationsPanel({ userId }: { userId: string }) {
  const [env, setEnv] = useState<Env>("ok");
  const [perm, setPerm] = useState<NotificationPermission>("default");
  const [sub, setSub] = useState<PushSubscription | null>(null);
  const [checked, setChecked] = useState(false);
  // Settings confirmed by a successful read or save. Nothing can be saved until they are "ready".
  const [load, setLoad] = useState<SettingsLoad>({ status: "loading" });
  const [pending, setPending] = useState<Partial<ReminderOptions> | null>(null);
  const saving = useRef(false);
  const gen = useRef(0);
  const [askZone, setAskZone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const getKey = useServerFn(getVapidPublicKey);
  const save = useServerFn(saveSubscription);
  const remove = useServerFn(removeSubscription);
  const test = useServerFn(sendTestPush);
  const testAll = useServerFn(sendTestPushAll);
  const sim = useServerFn(simulateReminder);

  // Read only. A failed read leaves the controls disabled and offers a retry.
  const reload = useCallback(async () => {
    const g = ++gen.current;
    setLoad({ status: "loading" });
    const next = await readSettings(settingsDb(userId));
    if (g === gen.current) setLoad(next);
  }, [userId]);

  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) { setEnv("unsupported"); }
    else if (window.top !== window.self) setEnv("iframe");
    if ("Notification" in window) setPerm(Notification.permission);
    if ("serviceWorker" in navigator) currentSub().then(setSub).catch(() => {}).finally(() => setChecked(true));
    // Read only: opening the app or signing in never changes the saved time zone.
    setAskZone(false); setPending(null); saving.current = false;
    void reload();
    return () => { gen.current++; };
  }, [userId, reload]);

  const ready = canEditSettings(load);
  const row = load.status === "ready" ? load.row : null;
  const s = shownOptions(load, pending);

  /** Saves one switch. On failure the switch goes back to the saved state and the error is shown; pressing again retries. */
  const persist = async (patch: Partial<ReminderOptions>): Promise<boolean> => {
    if (saving.current || !ready) return false;
    saving.current = true;
    const g = gen.current;
    setPending(patch); setMsg(null);
    try {
      const r = await saveSwitch(settingsDb(userId), load, patch, tz());
      if (g !== gen.current) return false;
      setLoad(r.load);
      if (!r.ok) setMsg({ ok: false, text: "שמירת ההגדרה נכשלה, והיא הוחזרה למצב השמור. בדקו את החיבור ונסו שוב." });
      return r.ok;
    } finally {
      if (g === gen.current) { saving.current = false; setPending(null); }
    }
  };

  const device = tz();
  const notice = zoneNotice(row, device);
  const changeZone = async () => {
    if (busy || !row || !device) return;
    setBusy(true); setMsg(null);
    try {
      const r = await switchZone(settingsDb(userId), { from: row.timezone, to: device, confirmed: true });
      if (r.ok) {
        setLoad({ status: "ready", row: { ...row, timezone: r.timezone } });
        setMsg({ ok: true, text: "אזור הזמן של התזכורות עודכן." });
      } else if (r.reason === "changed-elsewhere") {
        const fresh = await readSettings(settingsDb(userId));
        if (fresh.status === "ready") setLoad(fresh);
        setMsg({ ok: false, text: "אזור הזמן השמור השתנה בינתיים במכשיר אחר. בדקו אותו ונסו שוב." });
      } else setMsg({ ok: false, text: "עדכון אזור הזמן נכשל. בדקו את החיבור ונסו שוב." });
    } finally { setBusy(false); setAskZone(false); }
  };

  const register = async () => {
    const reg = await navigator.serviceWorker.register(SW, { scope: "/" });
    await navigator.serviceWorker.ready;
    const { key } = await getKey();
    let p = await reg.pushManager.getSubscription();
    if (p && p.options.applicationServerKey) {
      const cur = new Uint8Array(p.options.applicationServerKey);
      const want = unb64u(key);
      if (cur.length !== want.length || cur.some((b, i) => b !== want[i])) { await p.unsubscribe(); p = null; }
    }
    p ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(key) as BufferSource });
    const j = p.toJSON();
    await save({ data: { endpoint: p.endpoint, p256dh: j.keys!['p256dh']!, auth: j.keys!['auth']!, userAgent: navigator.userAgent.slice(0, 300) } });
    setSub(p);
    return p;
  };

  const enable = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
      setPerm(r);
      if (r !== "granted") { setMsg({ ok: false, text: r === "denied" ? (PERM['denied'] ?? '') : "לא ניתנה הרשאה. אפשר לנסות שוב." }); return; }
      await register();
      if (await persist({ enabled: true })) setMsg({ ok: true, text: "ההתראות הופעלו במכשיר הזה." });
    } catch (e) {
      console.error(e);
      setMsg({ ok: false, text: "לא ניתן היה להפעיל התראות במכשיר הזה. נסו שוב, או בדקו שהדפדפן מעודכן." });
    } finally { setBusy(false); }
  };

  const disable = async () => {
    setBusy(true); setMsg(null);
    try {
      const p = await currentSub();
      if (p) { await remove({ data: { endpoint: p.endpoint } }); await p.unsubscribe(); }
      setSub(null);
      if (await persist({ enabled: false })) setMsg({ ok: true, text: "ההתראות כובו במכשיר הזה." });
    } catch { setMsg({ ok: false, text: "הכיבוי נכשל. נסו שוב." }); }
    finally { setBusy(false); }
  };

  const sendTest = async () => {
    setBusy(true); setMsg(null);
    try {
      let p = sub ?? (await currentSub());
      if (!p) { setMsg({ ok: false, text: "המכשיר לא רשום להתראות. הפעילו התראות קודם." }); return; }
      let r = await test({ data: { endpoint: p.endpoint } });
      if (r.result === "not_found" || r.result === "expired") { p = await register(); r = await test({ data: { endpoint: p.endpoint } }); }
      setMsg(
        r.result === "sent" ? { ok: true, text: "התראת הבדיקה נשלחה. היא אמורה להופיע בתוך כמה שניות." }
        : r.result === "expired" || r.result === "not_found" ? { ok: false, text: "הרישום של המכשיר פג. הפעילו את ההתראות מחדש." }
        : { ok: false, text: `השליחה נכשלה (קוד ${r.status}). נסו שוב בעוד רגע.` },
      );
    } catch (e) {
      console.error(e);
      setMsg({ ok: false, text: "השליחה נכשלה. בדקו את החיבור לאינטרנט ונסו שוב." });
    } finally { setBusy(false); }
  };

  const sendAll = async () => {
    if (busy) return;
    setBusy(true); setMsg(null);
    try {
      const r = await testAll();
      if (r.total === 0) { setMsg({ ok: false, text: "אין מכשירים רשומים להתראות בחשבון הזה." }); return; }
      const parts = [`שירות ההתראות קיבל את ההתראה ל-${r.accepted} מתוך ${r.total} מכשירים.`];
      if (r.failed) parts.push(`${r.failed} נכשלו.`);
      if (r.expired) parts.push(`${r.expired} רישומים פגי תוקף הוסרו.`);
      parts.push("זה לא מאשר שההתראה הוצגה — בדקו במכשיר עצמו.");
      setMsg({ ok: r.accepted > 0, text: parts.join(" ") });
    } catch (e) {
      console.error(e);
      setMsg({ ok: false, text: "השליחה נכשלה. בדקו את החיבור לאינטרנט ונסו שוב." });
    } finally { setBusy(false); }
  };

  const simulate = async () => {
    if (busy) return;
    setBusy(true); setMsg(null);
    try {
      const r = await sim();
      setMsg(r.total === 0 ? { ok: false, text: "אין מכשירים רשומים להתראות בחשבון הזה." }
        : { ok: r.accepted > 0, text: `תזכורת בדיקה (ללא שינוי במשימות): התקבלה בשירות ההתראות ל-${r.accepted} מתוך ${r.total} מכשירים. זה לא מאשר שהיא הוצגה — בדקו במכשיר.` });
    } catch (e) { console.error(e); setMsg({ ok: false, text: "בדיקת התזכורת נכשלה. נסו שוב." }); }
    finally { setBusy(false); }
  };

  const on = s.enabled && !!sub && perm === "granted";

  return (
    <div className="mt-3 space-y-2 rounded-xl border border-border p-3 text-sm">
      <p className="font-medium text-foreground">התראות</p>
      {load.status === "loading" && <p role="status" data-settings-load="loading" className="text-xs text-muted-foreground">טוען את הגדרות ההתראות…</p>}
      {load.status === "failed" && (
        <div role="alert" data-settings-load="failed" className="space-y-2 rounded-lg bg-secondary p-2 text-xs text-destructive">
          <p>טעינת הגדרות ההתראות נכשלה, ולכן אי אפשר לשנות אותן כרגע. בדקו את החיבור ונסו שוב.</p>
          <button type="button" className={btn2} onClick={() => void reload()}>ניסיון חוזר</button>
        </div>
      )}
      {notice !== "none" && row && device && (
        <div role="status" data-zone-notice={notice} className="space-y-2 rounded-lg bg-secondary p-2 text-xs text-foreground">
          {notice === "unset" ? (
            <>
              <p>עדיין לא נשמר אזור זמן לתזכורות, ולכן הן לא יישלחו.</p>
              <button type="button" className={btn2} disabled={busy} onClick={changeZone}>שמירת אזור הזמן של המכשיר (<span dir="ltr">{device}</span>)</button>
            </>
          ) : !askZone ? (
            <>
              <p>התזכורות מחושבות לפי אזור הזמן <span dir="ltr" className="font-medium">{row.timezone}</span>, אבל המכשיר הזה מוגדר ל־<span dir="ltr" className="font-medium">{device}</span>. אזור הזמן השמור לא משתנה מעצמו.</p>
              <button type="button" className={btn2} disabled={busy} onClick={() => setAskZone(true)}>מעבר לאזור הזמן של המכשיר</button>
            </>
          ) : (
            <>
              <p>לשנות את אזור הזמן של התזכורות מ־<span dir="ltr" className="font-medium">{row.timezone}</span> ל־<span dir="ltr" className="font-medium">{device}</span>? כל התזכורות העתידיות בחשבון יישלחו לפי האזור החדש.</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <button type="button" className={btn} disabled={busy} onClick={changeZone}>אישור שינוי</button>
                <button type="button" className={btn2} disabled={busy} onClick={() => setAskZone(false)}>ביטול</button>
              </div>
            </>
          )}
        </div>
      )}
      {env === "unsupported" ? (
        <p className="text-xs text-destructive">הדפדפן הזה לא תומך בהתראות. באנדרואיד השתמשו ב-Chrome מעודכן; באייפון יש להתקין את האפליקציה למסך הבית (iOS 16.4 ומעלה).</p>
      ) : env === "iframe" ? (
        <p className="text-xs text-muted-foreground">כדי להפעיל התראות, פתחו את האפליקציה בלשונית נפרדת או באפליקציה שפורסמה.</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            הרשאה: {PERM[perm]}
            <br />
            מכשיר זה: {!checked || !ready ? "בודק…" : on ? "רשום לקבלת התראות" : sub ? "רשום, אבל ההתראות כבויות" : "לא רשום"}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            {on ? (
              <button className={btn2} disabled={busy || !ready || !!pending} onClick={disable}><BellOff className="h-4 w-4" /> כיבוי התראות</button>
            ) : (
              <button className={btn} disabled={busy || !ready || !!pending} onClick={enable}><Bell className="h-4 w-4" /> הפעלת התראות</button>
            )}
            <button className={btn2} disabled={busy || !on} onClick={sendTest}><Send className="h-4 w-4" /> שליחת התראת בדיקה</button>
          </div>
          <label className="flex items-center gap-2 text-xs text-foreground">
            <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={s.remind_before} disabled={!ready || busy || !!pending} onChange={(e) => void persist({ remind_before: e.target.checked })} />
            תזכורת 10 דקות לפני ההתחלה
          </label>
          <label className="flex items-center gap-2 text-xs text-foreground">
            <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={s.remind_at_start} disabled={!ready || busy || !!pending} onChange={(e) => void persist({ remind_at_start: e.target.checked })} />
            תזכורת בזמן ההתחלה
          </label>
          <p className="text-xs text-muted-foreground">התזכורות האוטומטיות יופעלו בשלב הבא. כרגע אפשר לשלוח התראת בדיקה בלבד.</p>
        </>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
      <button className={`${btn2} w-full sm:w-auto`} disabled={busy} onClick={sendAll} aria-busy={busy}>
        <SendHorizontal className="h-4 w-4" /> {busy ? "שולח…" : "שליחת התראה לכל המכשירים הרשומים"}
      </button>
      <button className={`${btn2} w-full sm:w-auto`} disabled={busy} onClick={simulate}>
        <Bell className="h-4 w-4" /> בדיקת תזכורת אוטומטית
      </button>
      </div>
      {msg && <p role={msg.ok ? undefined : "alert"} className={`text-xs ${msg.ok ? "text-primary" : "text-destructive"}`}>{msg.text}</p>}
    </div>
  );
}
