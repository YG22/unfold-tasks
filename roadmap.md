# Stage 9C.2 planner event management

- [x] Create one-time, recurring and overnight events with validation
- [x] Edit one-time events; edit one occurrence (date/time/duration) or the whole series
- [x] Delete one-time events, cancel one occurrence, delete whole (split) series with confirmation
- [x] Guest and signed-in persistence through existing stores; tests; UI check in both themes
- [x] Weekly repeat day preselection follows the current start date (manual choices kept); regression tests

# Stage 9C.3 — Task 1: Availability display

- [x] Read-only configured availability grouped Sunday first, including overnight windows and empty state
- [x] Focused tests (23 passed), type check and mobile/desktop light/dark verification

# Stage 9C.3 — Task 2: Add availability window

- [x] Add form, weekday/time validation, overnight and midnight mapping, existing guest/cloud operations
- [x] Focused tests (17 passed), type check and guest saving/display verification on mobile/desktop in both themes
- [x] Existing cloud operations checked with simulated transport (offline, lost response, reload and isolation); no live-account write test

# Stage 9C.3 — Task 3: Edit availability window

- [x] Edit one existing window with pre-filled weekday/times, stable ID, validation and existing save operations
- [x] 24 focused tests pass; type check succeeds; guest editing/reload/cancel verified on mobile/desktop in both themes
- [x] Cloud versions, conflicts and offline/lost-response retries verified with simulated transport only; no live-account write test

# Stage 9C.3 — Task 4: Delete availability window

- [x] Delete one window after Hebrew confirmation; existing guest/cloud soft-delete preserves its ID and history
- [x] 29 focused tests pass; type check succeeds; guest cancel/error/retry/delete/reload verified on mobile/desktop in both themes
- [x] Duplicate/stale deletion prevention and cloud versions/conflicts/offline retries tested with simulated transport only; no live-account write test

# Stage 9C.4 — Task 1: Read-only scheduled subtasks

- [x] Scheduled subtasks (valid date and start time, completed included) drawn read-only in day/week calendars, distinct from events; 30-minute display fallback never saved

# Stage 9C.4 — Task 2: Subtask display details

- [x] Tapping a scheduled subtask opens read-only details (title, list, date, start, duration, status) with visible 30-minute-fallback and clock-change explanations

# Stage 9C.5 — Task 2: Scheduling calculation adapter

- [x] Read-only suggestions for unscheduled subtasks (availability, events, exceptions, travel, scheduled subtasks, neighbouring dates, due dates, DST) with reasons when none; focused tests; no UI or writes

# Stage 9C.5 — Task 3: Read-only suggestions UI

- [x] "הצעות לתזמון" section: pick an unscheduled subtask, up to 5 slots, saved-date differences highlighted, calculator explanations, no accept/save action

# Stage 9C.5 — Task 4: Acceptance safety checks

- [x] Read-only check before accepting a slot (stale subtask values, slot still future/available/free, planner/device/reminder time zones, clock changes, overnight) with Hebrew reasons; focused tests; no accept action or writes

# Stage 9C.5 — Task 5: Reminder time zone for the acceptance check

- [x] Acceptance check receives the effective reminder zone from the existing notification settings (read-only); missing, invalid or unavailable zones block with Hebrew reasons; focused tests; no accept action, no settings or reminder changes

# Stage 9C.5 — Task 6: Explicit scheduling acceptance

- [x] "שבץ משימה" on each suggested slot with a confirmation dialog; fresh re-read and re-check before one save of that subtask's startAt through the existing task update; Hebrew block reasons, duplicate-submission guard, success/failure feedback; focused tests

# Stage 9C.5 — Task 7: Acceptance safety hardening

- [x] A failed planner refresh blocks acceptance (cached data is never used as fresh); signed-in feedback separates "saved on this device, awaiting sync" from "synced", confirmed only by the existing task sync; focused tests
