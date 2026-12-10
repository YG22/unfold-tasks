// @ts-nocheck -- run with `bun test`
import { describe, expect, it } from "bun:test";
import { loadSettings, saveOptions, switchZone, zoneNotice, type NotificationSettings, type SettingsDb } from "./notification-zone";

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
