// @ts-nocheck -- run with `bun test`
import { describe, expect, it } from "bun:test";
import { DEFAULT_OPTIONS, canEditSettings, loadSettings, readSettings, saveOptions, saveSwitch, shownOptions, switchZone, zoneNotice, type NotificationSettings, type SettingsDb } from "./notification-zone";

const IL = "Asia/Jerusalem";
const NY = "America/New_York";
const row = (timezone: string | null, over: Partial<NotificationSettings> = {}): NotificationSettings => ({ enabled: true, remind_before: true, remind_at_start: false, timezone, ...over });

function fakeDb(initial: NotificationSettings | null, opts: { failRead?: boolean; failWrite?: boolean } = {}) {
  const state = { row: initial ? { ...initial } : null as NotificationSettings | null, writes: [] as string[] };
  const db: SettingsDb = {
    read: async () => (opts.failRead ? { ok: false } : { ok: true, row: state.row ? { ...state.row } : null }),
    insert: async (r) => {
      state.writes.push("insert");
      if (opts.failWrite || state.row) return false;
      state.row = { ...r };
      return true;
    },
    update: async (patch, where) => {
      state.writes.push("update:" + Object.keys(patch).sort().join(","));
      if (opts.failWrite) return null;
      if (!state.row || (where && state.row.timezone !== where.timezone)) return 0;
      state.row = { ...state.row, ...patch };
      return 1;
    },
  };
  return { db, state };
}

describe("app load and sign-in", () => {
  it("never writes, even when the device zone differs from the saved one", async () => {
    const { db, state } = fakeDb(row(IL));
    expect(await loadSettings(db)).toEqual(row(IL));
    expect(zoneNotice(state.row, NY)).toBe("mismatch");
    expect(state.writes).toEqual([]);
    expect(state.row).toEqual(row(IL));
  });
  it("does not create or fill settings on load", async () => {
    const none = fakeDb(null);
    expect(await loadSettings(none.db)).toBeNull();
    const empty = fakeDb(row(null));
    await loadSettings(empty.db);
    expect(none.state.writes).toEqual([]);
    expect(empty.state.writes).toEqual([]);
    expect(empty.state.row?.timezone).toBeNull();
  });
  it("signing in as another account reads that account only and writes nothing", async () => {
    const a = fakeDb(row(IL));
    const b = fakeDb(row(NY, { enabled: false }));
    await loadSettings(a.db);
    expect(await loadSettings(b.db)).toEqual(row(NY, { enabled: false }));
    expect([...a.state.writes, ...b.state.writes]).toEqual([]);
  });
});

describe("zone notice", () => {
  it("is shown only for a real difference or a missing zone", () => {
    expect(zoneNotice(row(IL), IL)).toBe("none");
    expect(zoneNotice(row(IL), NY)).toBe("mismatch");
    expect(zoneNotice(row(null), IL)).toBe("unset");
    expect(zoneNotice(null, IL)).toBe("none");
    expect(zoneNotice(row(IL), null)).toBe("none");
  });
});

describe("toggles", () => {
  it("keep the saved zone when the device is in another zone", async () => {
    const { db, state } = fakeDb(row(IL));
    const r = await saveOptions(db, { enabled: false, remind_before: false, remind_at_start: true }, NY);
    expect(r).toEqual({ ok: true, settings: { enabled: false, remind_before: false, remind_at_start: true, timezone: IL } });
    expect(state.row).toEqual({ enabled: false, remind_before: false, remind_at_start: true, timezone: IL });
    expect(state.writes).toEqual(["update:enabled,remind_at_start,remind_before"]);
  });
  it("keep a zone that another device saved after this screen loaded", async () => {
    const { db, state } = fakeDb(row(IL));
    await loadSettings(db);
    state.row = row(NY);
    await saveOptions(db, { enabled: true, remind_before: true, remind_at_start: true }, IL);
    expect(state.row?.timezone).toBe(NY);
  });
  it("set the device zone for an account with no settings yet", async () => {
    const { db, state } = fakeDb(null);
    const r = await saveOptions(db, { enabled: true, remind_before: true, remind_at_start: true }, IL);
    expect(r.ok).toBe(true);
    expect(state.row).toEqual({ enabled: true, remind_before: true, remind_at_start: true, timezone: IL });
  });
  it("set the device zone when the saved one is empty", async () => {
    const { db, state } = fakeDb(row(null));
    await saveOptions(db, { enabled: true, remind_before: true, remind_at_start: false }, NY);
    expect(state.row?.timezone).toBe(NY);
  });
  it("save nothing when the current settings cannot be read or the save fails", async () => {
    const unread = fakeDb(row(IL), { failRead: true });
    expect(await saveOptions(unread.db, { enabled: false, remind_before: true, remind_at_start: true }, NY)).toEqual({ ok: false });
    expect(unread.state.writes).toEqual([]);
    const failing = fakeDb(row(IL), { failWrite: true });
    expect(await saveOptions(failing.db, { enabled: false, remind_before: true, remind_at_start: true }, NY)).toEqual({ ok: false });
    expect(failing.state.row).toEqual(row(IL));
  });
});

describe("explicit zone switch", () => {
  it("does nothing without confirmation", async () => {
    const { db, state } = fakeDb(row(IL));
    expect(await switchZone(db, { from: IL, to: NY, confirmed: false })).toEqual({ ok: false, reason: "not-confirmed" });
    expect(state.writes).toEqual([]);
    expect(state.row).toEqual(row(IL));
  });
  it("changes only the zone after confirmation", async () => {
    const { db, state } = fakeDb(row(IL));
    expect(await switchZone(db, { from: IL, to: NY, confirmed: true })).toEqual({ ok: true, timezone: NY });
    expect(state.row).toEqual(row(NY));
    expect(state.writes).toEqual(["update:timezone"]);
  });
  it("refuses when the saved zone is no longer the one shown", async () => {
    const { db, state } = fakeDb(row("Europe/Athens"));
    expect(await switchZone(db, { from: IL, to: NY, confirmed: true })).toEqual({ ok: false, reason: "changed-elsewhere" });
    expect(state.row?.timezone).toBe("Europe/Athens");
  });
  it("reports a failed save and an unknown device zone", async () => {
    const failing = fakeDb(row(IL), { failWrite: true });
    expect(await switchZone(failing.db, { from: IL, to: NY, confirmed: true })).toEqual({ ok: false, reason: "failed" });
    const { db, state } = fakeDb(row(IL));
    expect(await switchZone(db, { from: IL, to: null, confirmed: true })).toEqual({ ok: false, reason: "not-confirmed" });
    expect(state.writes).toEqual([]);
  });
});

describe("failed settings load", () => {
  it("is reported as failed, never as an account without settings", async () => {
    const { db, state } = fakeDb(row(IL), { failRead: true });
    const load = await readSettings(db);
    expect(load).toEqual({ status: "failed" });
    expect(canEditSettings(load)).toBe(false);
    expect(canEditSettings({ status: "loading" })).toBe(false);
    expect(state.writes).toEqual([]);
  });
  it("a read that throws is also a failed load", async () => {
    const db: SettingsDb = { read: async () => { throw new Error("offline"); }, insert: async () => true, update: async () => 1 };
    expect(await readSettings(db)).toEqual({ status: "failed" });
  });
  it("a switch saves nothing, and sends no request, until the settings were loaded", async () => {
    for (const load of [{ status: "loading" }, { status: "failed" }] as const) {
      const { db, state } = fakeDb(row(IL, { enabled: true, remind_before: false, remind_at_start: false }));
      let reads = 0;
      const counted = { ...db, read: async () => { reads++; return db.read(); } };
      const r = await saveSwitch(counted, load, { remind_before: true }, NY);
      expect(r).toEqual({ ok: false, reason: "not-loaded", load });
      expect(reads).toBe(0);
      expect(state.writes).toEqual([]);
      expect(state.row).toEqual(row(IL, { enabled: true, remind_before: false, remind_at_start: false }));
    }
  });
  it("default values are shown only as a display and a pending change is ignored while not loaded", () => {
    expect(shownOptions({ status: "failed" }, { enabled: true })).toEqual(DEFAULT_OPTIONS);
    expect(shownOptions({ status: "loading" })).toEqual(DEFAULT_OPTIONS);
  });
  it("a retry that succeeds shows the real values and allows saving only the changed switch", async () => {
    const saved = row(IL, { enabled: true, remind_before: false, remind_at_start: false });
    const { db, state } = fakeDb(saved);
    const load = await readSettings(db);
    expect(load).toEqual({ status: "ready", row: saved });
    expect(shownOptions(load)).toEqual({ enabled: true, remind_before: false, remind_at_start: false });
    const r = await saveSwitch(db, load, { remind_at_start: true }, NY);
    expect(r.ok).toBe(true);
    expect(state.row).toEqual({ ...saved, remind_at_start: true });
  });
  it("an account confirmed to have no settings can still be set up", async () => {
    const { db, state } = fakeDb(null);
    const load = await readSettings(db);
    expect(canEditSettings(load)).toBe(true);
    const r = await saveSwitch(db, load, { remind_before: false }, IL);
    expect(r.ok).toBe(true);
    expect(state.row).toEqual({ ...DEFAULT_OPTIONS, remind_before: false, timezone: IL });
  });
});

describe("failed settings save", () => {
  const saved = row(IL, { enabled: true, remind_before: true, remind_at_start: false });
  it("returns the last confirmed state and leaves the saved settings unchanged", async () => {
    const { db, state } = fakeDb(saved, { failWrite: true });
    const load = await readSettings(db);
    expect(shownOptions(load, { remind_before: false }).remind_before).toBe(false); // while saving
    const r = await saveSwitch(db, load, { remind_before: false }, NY);
    expect(r.ok).toBe(false);
    expect(r).toMatchObject({ reason: "failed", load: { status: "ready", row: saved } });
    expect(shownOptions(r.load).remind_before).toBe(true); // restored
    expect(state.row).toEqual(saved);
  });
  it("keeps the last confirmed state when nothing can be read either", async () => {
    const { db, state } = fakeDb(saved, { failRead: true });
    const load = { status: "ready", row: saved } as const;
    const r = await saveSwitch(db, load, { enabled: false }, NY);
    expect(r).toEqual({ ok: false, reason: "failed", load });
    expect(state.writes).toEqual([]);
  });
  it("shows what is really saved when the save failed here but the settings changed elsewhere", async () => {
    const { db, state } = fakeDb(saved, { failWrite: true });
    const load = await readSettings(db);
    state.row = { ...saved, remind_at_start: true };
    const r = await saveSwitch(db, load, { remind_before: false }, NY);
    expect(r.ok).toBe(false);
    expect(shownOptions(r.load)).toEqual({ enabled: true, remind_before: true, remind_at_start: true });
  });
  it("a save that throws is a failed save", async () => {
    const { db, state } = fakeDb(saved);
    const load = await readSettings(db);
    const r = await saveSwitch({ ...db, update: async () => { throw new Error("offline"); } }, load, { remind_before: false }, NY);
    expect(r).toMatchObject({ ok: false, reason: "failed", load: { status: "ready", row: saved } });
    expect(state.row).toEqual(saved);
  });
  it("retrying after the failure saves once, changes only that switch and keeps the zone", async () => {
    const opts = { failWrite: true };
    const { db, state } = fakeDb(saved, opts);
    const first = await saveSwitch(db, await readSettings(db), { remind_before: false }, NY);
    expect(first.ok).toBe(false);
    opts.failWrite = false;
    const again = await saveSwitch(db, first.load, { remind_before: false }, NY);
    expect(again).toEqual({ ok: true, load: { status: "ready", row: { ...saved, remind_before: false } } });
    expect(state.row).toEqual({ ...saved, remind_before: false });
    const twice = await saveSwitch(db, again.load, { remind_before: false }, NY);
    expect(twice.ok).toBe(true);
    expect(state.row).toEqual({ ...saved, remind_before: false });
  });
});
