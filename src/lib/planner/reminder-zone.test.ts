// @ts-nocheck -- run with `bun test`
import { describe, expect, it } from "bun:test";
import { emptyData } from "./data";
import { checkLocal } from "./time";
import { suggestForSubtask } from "./suggestions";
import { ACCEPTANCE_TEXT, checkAcceptance, proposalFrom } from "./acceptance";
import { acceptanceZones, effectiveReminderZone, isZoneBlock, readReminderSettings } from "./reminder-zone";

const TZ = "Asia/Jerusalem";
const NOW = checkLocal("2026-11-15", "07:00", TZ).utc; // a Sunday
const tasks = [{ id: "t1", title: "לימודים", subtasks: [{ id: "s1", title: "לכתוב סיכום", done: false, startAt: null, durationMin: 60 }] }];
const data = { ...emptyData(), availability: [{ id: "a0", weekday: 0, startMin: 480, endMin: 720, endsNextDay: false }] };
const sug = suggestForSubtask(data, tasks, "t1", "s1", { now: NOW, tz: TZ, days: 1 });
const proposal = proposalFrom(sug, sug.suggestions[0]);
const loaded = (row) => ({ status: "loaded", row });
/** The whole path: settings as read -> zones -> acceptance check. */
const accept = (read, device = TZ, planner = TZ) => checkAcceptance(data, tasks, proposal, { now: NOW, zones: acceptanceZones(planner, device, read) });
const blocked = (r, reason) => { expect(r).toEqual({ ok: false, reason, message: ACCEPTANCE_TEXT[reason] }); expect(r.message).toMatch(/[א-ת]/); expect(isZoneBlock(reason)).toBe(true); };

describe("guest", () => {
  it("has no reminder zone and passes on the device zone alone", () => {
    expect(effectiveReminderZone({ status: "guest" })).toBe("none");
    expect(accept({ status: "guest" })).toMatchObject({ ok: true, startAt: "2026-11-15T08:00" });
  });
  it("is still blocked when the device zone differs from the planner zone", () => {
    blocked(accept({ status: "guest" }, "America/New_York"), "device-zone-mismatch");
  });
});

describe("signed in", () => {
  it("uses the saved zone when reminders are on", () => {
    expect(effectiveReminderZone(loaded({ enabled: true, timezone: TZ }))).toEqual({ tz: TZ });
    expect(accept(loaded({ enabled: true, timezone: TZ })).ok).toBe(true);
    expect(accept(loaded({ enabled: true, timezone: "Asia/Tel_Aviv" })).ok).toBe(true); // another name for the same clock
  });
  it("passes when reminders were never set up or are off without a zone, since none can be sent", () => {
    expect(effectiveReminderZone(loaded(null))).toBe("none");
    expect(effectiveReminderZone(loaded({ enabled: false, timezone: null }))).toBe("none");
    expect(accept(loaded(null)).ok).toBe(true);
    expect(accept(loaded({ enabled: false, timezone: null })).ok).toBe(true);
  });
  it("blocks a mismatched zone, also while reminders are off", () => {
    blocked(accept(loaded({ enabled: true, timezone: "Europe/London" })), "reminder-zone-mismatch");
    blocked(accept(loaded({ enabled: true, timezone: "America/New_York" })), "reminder-zone-mismatch");
    blocked(accept(loaded({ enabled: false, timezone: "Europe/London" })), "reminder-zone-mismatch");
  });
  it("blocks when reminders are on but no zone is saved", () => {
    for (const timezone of [null, ""]) {
      expect(effectiveReminderZone(loaded({ enabled: true, timezone }))).toBe("missing");
      blocked(accept(loaded({ enabled: true, timezone })), "reminder-zone-missing");
    }
  });
  it("blocks a saved zone that is not a real zone", () => {
    blocked(accept(loaded({ enabled: true, timezone: "Not/AZone" })), "reminder-zone-invalid");
    blocked(accept(loaded({ enabled: false, timezone: "Mars/Olympus" })), "reminder-zone-invalid");
  });
  it("blocks while the settings are loading, failed to load or are unreadable", () => {
    for (const read of [{ status: "loading" }, { status: "error" }, loaded({ timezone: TZ }), loaded({ enabled: "yes", timezone: TZ }), loaded({ enabled: true, timezone: 3 }), loaded("x"), loaded(undefined)]) {
      expect(effectiveReminderZone(read)).toBe("unknown");
      blocked(accept(read), "reminder-zone-unknown");
    }
  });
  it("leaves the planner and device zones exactly as given", () => {
    expect(acceptanceZones("America/New_York", "Europe/Paris", loaded({ enabled: true, timezone: TZ }))).toEqual({ planner: "America/New_York", device: "Europe/Paris", reminder: { tz: TZ } });
  });
});

describe("reading the settings", () => {
  it("returns the row, or null when the account has none", async () => {
    expect(await readReminderSettings(async () => ({ data: { enabled: true, timezone: TZ }, error: null }))).toEqual(loaded({ enabled: true, timezone: TZ }));
    expect(await readReminderSettings(async () => ({ data: null, error: null }))).toEqual(loaded(null));
  });
  it("reports a failed or refused read as an error, never as 'no settings'", async () => {
    expect(await readReminderSettings(async () => ({ data: null, error: { message: "permission denied" } }))).toEqual({ status: "error" });
    expect(await readReminderSettings(async () => { throw new Error("offline"); })).toEqual({ status: "error" });
    expect(await readReminderSettings(async () => ({ error: null }))).toEqual({ status: "error" });
    blocked(accept(await readReminderSettings(async () => { throw new Error("offline"); })), "reminder-zone-unknown");
  });
  it("only calls the read it was given, once", async () => {
    let calls = 0;
    await readReminderSettings(async () => { calls++; return { data: null, error: null }; });
    expect(calls).toBe(1);
  });
});
