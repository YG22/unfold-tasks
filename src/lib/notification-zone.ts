// Notification time-zone rules for the settings screen. A saved zone is never replaced without an explicit, confirmed request.
export type ReminderOptions = { enabled: boolean; remind_before: boolean; remind_at_start: boolean };
export type NotificationSettings = ReminderOptions & { timezone: string | null };

export interface SettingsDb {
  read(): Promise<{ ok: true; row: NotificationSettings | null } | { ok: false }>;
  insert(row: NotificationSettings): Promise<boolean>;
  /** Returns the number of rows changed, or null when the request failed. `where` limits the change to a row that still has that zone. */
  update(patch: Partial<NotificationSettings>, where?: { timezone: string | null }): Promise<number | null>;
}

export type ZoneNotice = "none" | "mismatch" | "unset";

/** What the screen should say about the saved zone. Never a reason to write by itself. */
export function zoneNotice(row: NotificationSettings | null, device: string | null): ZoneNotice {
  if (!row || !device) return "none";
  if (!row.timezone) return "unset";
  return row.timezone === device ? "none" : "mismatch";
}

/** App load and sign-in: read only. */
export async function loadSettings(db: SettingsDb): Promise<NotificationSettings | null> {
  const r = await db.read();
  return r.ok ? r.row : null;
}

/** Saves the reminder switches. An existing zone is left untouched; the device zone is used only when none is saved yet. */
export async function saveOptions(db: SettingsDb, next: ReminderOptions, device: string | null): Promise<{ ok: true; settings: NotificationSettings } | { ok: false }> {
  const r = await db.read();
  if (!r.ok) return { ok: false };
  const options = { enabled: next.enabled, remind_before: next.remind_before, remind_at_start: next.remind_at_start };
  if (!r.row) {
    const row = { ...options, timezone: device };
    return (await db.insert(row)) ? { ok: true, settings: row } : { ok: false };
  }
  const saved = r.row.timezone;
  if (saved) return (await db.update(options)) ? { ok: true, settings: { ...options, timezone: saved } } : { ok: false };
  if (!device) return (await db.update(options)) ? { ok: true, settings: { ...options, timezone: null } } : { ok: false };
  // First-time setup: fill the zone only if it is still empty.
  const n = await db.update({ ...options, timezone: device }, { timezone: null });
  if (n) return { ok: true, settings: { ...options, timezone: device } };
  if (n === null) return { ok: false };
  const again = await db.read();
  if (!again.ok || !again.row?.timezone) return { ok: false };
  return (await db.update(options)) ? { ok: true, settings: { ...options, timezone: again.row.timezone } } : { ok: false };
}

export type SwitchResult = { ok: true; timezone: string } | { ok: false; reason: "not-confirmed" | "changed-elsewhere" | "failed" };

/** Changes the saved zone. Only after the user confirmed, and only if the saved zone is still the one they were shown. */
export async function switchZone(db: SettingsDb, req: { from: string | null; to: string | null; confirmed: boolean }): Promise<SwitchResult> {
  if (!req.confirmed || !req.to) return { ok: false, reason: "not-confirmed" };
  const n = await db.update({ timezone: req.to }, { timezone: req.from || null });
  if (n === null) return { ok: false, reason: "failed" };
  return n > 0 ? { ok: true, timezone: req.to } : { ok: false, reason: "changed-elsewhere" };
}

export const DEFAULT_OPTIONS: ReminderOptions = { enabled: false, remind_before: true, remind_at_start: true };

/** What the screen knows about the saved settings. Only "ready" was confirmed by a successful read; `row: null` means the account has none yet. */
export type SettingsLoad = { status: "loading" } | { status: "failed" } | { status: "ready"; row: NotificationSettings | null };

/** Read only. A failed read is "failed", never "no settings". */
export async function readSettings(db: SettingsDb): Promise<SettingsLoad> {
  try {
    const r = await db.read();
    return r.ok ? { status: "ready", row: r.row } : { status: "failed" };
  } catch {
    return { status: "failed" };
  }
}

export const canEditSettings = (load: SettingsLoad): boolean => load.status === "ready";

/** The switch values to show: the confirmed ones, plus a change that is being saved right now. Defaults are display-only. */
export function shownOptions(load: SettingsLoad, pending: Partial<ReminderOptions> | null = null): ReminderOptions {
  const base = load.status === "ready" && load.row ? load.row : DEFAULT_OPTIONS;
  return { enabled: base.enabled, remind_before: base.remind_before, remind_at_start: base.remind_at_start, ...(canEditSettings(load) ? pending : null) };
}

export type SwitchSave = { ok: true; load: SettingsLoad } | { ok: false; reason: "not-loaded" | "failed"; load: SettingsLoad };

/**
 * Saves one changed switch on top of the confirmed settings. Refuses, without any request, unless the settings were loaded.
 * After a failed save the returned state is the saved one: re-read when possible, otherwise the last confirmed.
 */
export async function saveSwitch(db: SettingsDb, load: SettingsLoad, patch: Partial<ReminderOptions>, device: string | null): Promise<SwitchSave> {
  if (load.status !== "ready") return { ok: false, reason: "not-loaded", load };
  let r: Awaited<ReturnType<typeof saveOptions>>;
  try {
    r = await saveOptions(db, { ...shownOptions(load), ...patch }, device);
  } catch {
    r = { ok: false };
  }
  if (r.ok) return { ok: true, load: { status: "ready", row: r.settings } };
  const fresh = await readSettings(db);
  return { ok: false, reason: "failed", load: fresh.status === "ready" ? fresh : load };
}
