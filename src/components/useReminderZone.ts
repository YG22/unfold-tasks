// Reads the signed-in user's existing notification settings (SELECT only) for the scheduling acceptance check.
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { readReminderSettings, type ReminderSettingsRead } from "@/lib/planner/reminder-zone";

/** One fresh read of the user's notification settings (SELECT only); signed out there are none. */
export const fetchReminderSettings = (userId: string | null): Promise<ReminderSettingsRead> =>
  userId
    ? readReminderSettings(() => supabase.from("notification_settings").select("enabled,timezone").eq("user_id", userId).maybeSingle())
    : Promise.resolve({ status: "guest" });

export function useReminderSettings(userId: string | null): ReminderSettingsRead {
  const [read, setRead] = useState<ReminderSettingsRead>(userId ? { status: "loading" } : { status: "guest" });
  useEffect(() => {
    if (!userId) { setRead({ status: "guest" }); return; }
    let live = true;
    setRead({ status: "loading" });
    const load = () => {
      void readReminderSettings(() => supabase.from("notification_settings").select("enabled,timezone").eq("user_id", userId).maybeSingle())
        .then((r) => { if (live) setRead(r); });
    };
    load();
    // The settings can change in the notifications panel or on another device; read them again when the tab is shown.
    const again = () => { if (document.visibilityState === "visible") load(); };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => { live = false; window.removeEventListener("focus", again); document.removeEventListener("visibilitychange", again); };
  }, [userId]);
  return read;
}
