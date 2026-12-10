import { useCallback, useEffect, useRef, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { loadGroups, loadTasks, saveGroups, saveTasks, type Group, type Task } from "@/lib/tasks";
import { conflictText, diff, expectFor, fromRows, isEmpty, merge3, retryAfter, takeVersions, type Changes, type Expect, type Fetched, type State } from "@/lib/cloud";
import { applyCheck, applyEvent, storageFor, type Auth, type CheckResult } from "@/lib/auth-state";

export type SyncStatus = "local" | "loading" | "synced" | "pending" | "syncing" | "offline" | "error";

const modeKey = (uid: string) => `cloud-mode-${uid}`;
const cacheKey = (uid: string) => `cloud-cache-${uid}`;
const EMPTY: State = { tasks: [], groups: [] };

export const isCloudMode = (uid: string) => localStorage.getItem(modeKey(uid)) === "cloud";
export const setCloudMode = (uid: string) => localStorage.setItem(modeKey(uid), "cloud");

type Cache = { base: State; working: State };
function readCache(uid: string): Cache | null {
  try { return JSON.parse(localStorage.getItem(cacheKey(uid)) ?? "null"); } catch { return null; }
}
function writeCache(uid: string, c: Cache) {
  localStorage.setItem(cacheKey(uid), JSON.stringify(c));
}
export const hasPendingFor = (uid: string) => {
  const c = readCache(uid);
  return !!c && !isEmpty(diff(c.base, c.working));
};

/** The account's rows plus, beside them, each row's version (updated_at as the exact text received). */
export async function fetchCloud(): Promise<Fetched> {
  const [g, l, s] = await Promise.all([
    supabase.from("task_groups").select("id,title,position,updated_at"),
    supabase.from("task_lists").select("id,group_id,title,position,updated_at"),
    supabase.from("subtasks").select("id,list_id,title,done,position,due_date,start_date,start_time,duration_min,updated_at"),
  ]);
  const err = g.error || l.error || s.error;
  if (err) throw err;
  return takeVersions({ groups: g.data!, lists: l.data!, subtasks: s.data! });
}

/** With `expect` the backend refuses the whole save if any row changed since the read; without it the save is unchecked. */
export async function pushChanges(c: Changes, expect?: Expect) {
  const { error } = await supabase.rpc("apply_task_changes", { p: (expect ? { ...c, expect } : c) as never });
  if (error) throw error;
}

export function useTaskStore() {
  // Three outcomes: confirmed account, confirmed guest, or "unverified" (the backend could not be asked).
  const [auth, setAuth] = useState<Auth<User>>({ kind: "checking" });
  const [verifying, setVerifying] = useState(true);
  const authRef = useRef(auth);
  const checkId = useRef(0);
  const put = useCallback((a: Auth<User>) => { authRef.current = a; setAuth(a); }, []);
  const user = auth.kind === "in" ? auth.user : null;
  const [modeTick, setModeTick] = useState(0);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<SyncStatus>("loading");
  const [error, setError] = useState("");
  // Hebrew warnings about edits that clashed with another device; shown until dismissed, not kept after a reload.
  const [conflicts, setConflicts] = useState<string[]>([]);

  // "none" while checking or unverified: neither guest storage nor an account copy is opened.
  const storage = storageFor(auth, isCloudMode);
  const authReady = storage.kind !== "none";
  const cloudUid = storage.kind === "cloud" ? storage.uid : null;
  const cur = useRef<State>(EMPTY);
  cur.current = { tasks, groups };
  const base = useRef<State>(EMPTY);
  const busy = useRef(false);
  const again = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const verify = useCallback(async () => {
    const id = ++checkId.current;
    setVerifying(true);
    let r: CheckResult<User>;
    try {
      const { data, error } = await supabase.auth.getUser();
      r = { user: data.user ?? null, error };
    } catch { r = { user: null, error: {} }; }
    if (id !== checkId.current) return;
    setVerifying(false);
    put(applyCheck(authRef.current, r));
  }, [put]);

  useEffect(() => {
    verify();
    let t: ReturnType<typeof setTimeout> | undefined;
    const { data } = supabase.auth.onAuthStateChange((e, s) => {
      const o = applyEvent(authRef.current, e, s?.user ?? null);
      if (o.state !== authRef.current) put(o.state);
      // Never call the auth client from inside its own callback.
      if (o.recheck) { clearTimeout(t); t = setTimeout(verify, 0); }
    });
    return () => { clearTimeout(t); data.subscription.unsubscribe(); };
  }, [verify, put]);

  // While unverified: check again when the connection returns, the tab becomes visible, and every 10 seconds.
  const unverified = auth.kind === "unverified";
  useEffect(() => {
    if (!unverified) return;
    const onVis = () => { if (document.visibilityState === "visible") verify(); };
    window.addEventListener("online", verify);
    document.addEventListener("visibilitychange", onVis);
    const iv = setInterval(() => { if (document.visibilityState === "visible") verify(); }, 10000);
    return () => {
      window.removeEventListener("online", verify);
      document.removeEventListener("visibilitychange", onVis);
      clearInterval(iv);
    };
  }, [unverified, verify]);

  const sync = useCallback(async (uid: string) => {
    if (busy.current) { again.current = true; return; }
    if (!navigator.onLine) { setStatus(isEmpty(diff(base.current, cur.current)) ? "offline" : "offline"); return; }
    busy.current = true;
    setStatus("syncing");
    try {
      // Read first, then merge the last synced copy, this device and the account; nothing is sent if the read fails.
      // A save the backend refuses as stale (another device saved after this read) stores nothing: read, merge and
      // send again, at most three times in one sync.
      for (let refusals = 0; ;) {
        const snap = cur.current;
        const got = await fetchCloud();
        const remote = fromRows(got);
        const first = merge3(base.current, snap, remote);
        // Edits made on this device while the read was running are merged the same way.
        const second = merge3(snap, cur.current, first.state);
        const working = second.state;
        const found = [...first.conflicts, ...second.conflicts].map(conflictText);
        if (found.length) setConflicts((c) => [...c, ...found.filter((t) => !c.includes(t))].slice(-8));
        base.current = remote;
        if (!isEmpty(diff(cur.current, working))) { cur.current = working; setTasks(working.tasks); setGroups(working.groups); }
        writeCache(uid, { base: remote, working });
        const changes = diff(remote, working);
        if (isEmpty(changes)) break;
        try {
          await pushChanges(changes, expectFor(changes, got.versions));
        } catch (e) {
          if (retryAfter(e, ++refusals)) continue;
          throw e;
        }
        base.current = working;
        writeCache(uid, { base: working, working: cur.current });
        break;
      }
      const left = !isEmpty(diff(base.current, cur.current));
      setError("");
      setStatus(left ? "pending" : "synced");
      if (left) again.current = true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus(navigator.onLine ? "error" : "offline");
    } finally {
      busy.current = false;
      if (again.current) { again.current = false; setTimeout(() => sync(uid), 300); }
    }
  }, []);

  // Choose data source.
  useEffect(() => {
    setConflicts([]);
    if (!authReady) return;
    setReady(false);
    if (!cloudUid) {
      setTasks(loadTasks()); setGroups(loadGroups()); setStatus("local"); setReady(true);
      return;
    }
    const c = readCache(cloudUid);
    base.current = c?.base ?? EMPTY;
    const w = c?.working ?? EMPTY;
    cur.current = w;
    setTasks(w.tasks); setGroups(w.groups); setReady(true);
    sync(cloudUid);
    const onOnline = () => sync(cloudUid);
    const onOffline = () => setStatus("offline");
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    let rt: ReturnType<typeof setTimeout>;
    const ping = () => { clearTimeout(rt); rt = setTimeout(() => sync(cloudUid), 400); };
    const ch = supabase.channel(`tasks-${Math.random().toString(36).slice(2)}`);
    for (const table of ["task_groups", "task_lists", "subtasks"])
      ch.on("postgres_changes", { event: "*", schema: "public", table }, ping);
    ch.subscribe();
    const onVis = () => document.visibilityState === "visible" && sync(cloudUid);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVis);
      supabase.removeChannel(ch);
      clearTimeout(rt);
    };
  }, [authReady, cloudUid, modeTick, sync]);

  // Persist every change durably before any network work.
  useEffect(() => {
    if (!ready) return;
    if (!cloudUid) { saveTasks(tasks); saveGroups(groups); return; }
    writeCache(cloudUid, { base: base.current, working: { tasks, groups } });
    if (isEmpty(diff(base.current, { tasks, groups }))) return;
    setStatus(navigator.onLine ? "pending" : "offline");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => sync(cloudUid), 600);
  }, [tasks, groups, ready, cloudUid, sync]);

  return {
    user, tasks, setTasks, groups, setGroups, ready, status, error,
    conflicts: cloudUid ? conflicts : [], dismissConflicts: () => setConflicts([]),
    authState: auth.kind, verifying, retryAuth: verify,
    cloud: !!cloudUid,
    retry: () => cloudUid && sync(cloudUid),
    refreshMode: () => setModeTick((n) => n + 1),
  };
}
