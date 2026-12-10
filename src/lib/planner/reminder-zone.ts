// Read-only: turns the existing notification settings (notification_settings.enabled/timezone) into the reminder zone
// the acceptance check needs. Mirrors the reminder job: it only fires for a signed-in user whose settings row is enabled
// and holds a time zone. Never writes settings and never guesses a zone.
import type { AcceptanceBlock, AcceptanceZones } from "./acceptance";

export type ReminderSettingsRow = { enabled: boolean; timezone: string | null };
/** What is known about the reminder settings right now. Guests have none; `row: null` means the account never saved any. */
export type ReminderSettingsRead =
  | { status: "guest" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "loaded"; row: ReminderSettingsRow | null };

export function effectiveReminderZone(read: ReminderSettingsRead): AcceptanceZones["reminder"] {
  if (read.status === "guest") return "none"; // signed out: no reminder job exists for this data
  if (read.status !== "loaded") return "unknown";
  const row: unknown = read.row;
  if (row === null) return "none"; // never set up: the job has nothing to send
  if (typeof row !== "object" || row === undefined) return "unknown";
  const { enabled, timezone } = row as Record<string, unknown>;
  if (typeof enabled !== "boolean" || (timezone !== null && typeof timezone !== "string")) return "unknown";
  // A saved zone is always checked, even while reminders are off, so turning them on later cannot shift the time.
  if (timezone) return { tz: timezone };
  return enabled ? "missing" : "none";
}

/** The planner and device zones are passed through unchanged; only the reminder zone is derived here. */
export const acceptanceZones = (planner: string, device: string, read: ReminderSettingsRead): AcceptanceZones =>
  ({ planner, device, reminder: effectiveReminderZone(read) });

/** One read through the given read-only query; any failure or refusal is reported as "error", never as "no settings". */
export async function readReminderSettings(query: () => PromiseLike<{ data: unknown; error: unknown }>): Promise<ReminderSettingsRead> {
  try {
    const { data, error } = await query();
    if (error || data === undefined) return { status: "error" };
    return { status: "loaded", row: data as ReminderSettingsRow | null };
  } catch { return { status: "error" }; }
}

const ZONE_BLOCKS: readonly AcceptanceBlock[] = ["invalid-time-zone", "device-zone-mismatch", "reminder-zone-mismatch", "reminder-zone-unknown", "reminder-zone-missing", "reminder-zone-invalid"];
export const isZoneBlock = (reason: AcceptanceBlock) => ZONE_BLOCKS.includes(reason);
