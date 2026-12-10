# Planner library rules

- Scheduling suggestions come only from the pure, read-only src/lib/planner/suggestions.ts (real saved durations only); any accept step must first pass checkAcceptance in acceptance.ts (unchanged subtask, slot still free, planner/device/reminder zones read the same moment) — why: accepting stays a separate, re-validated step.
- The reminder zone for checkAcceptance comes only from reminder-zone.ts (existing notification_settings read with SELECT via useReminderSettings; guest/no row = none, loading/error = unknown, enabled without zone = missing) — why: no new storage, never a guessed zone, settings and reminders untouched.
