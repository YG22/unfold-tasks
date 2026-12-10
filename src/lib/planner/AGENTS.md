# Planner library rules

- Scheduling suggestions come only from the pure, read-only src/lib/planner/suggestions.ts (real saved durations only); any accept step must first pass checkAcceptance in acceptance.ts (unchanged subtask, slot still free, planner/device/reminder zones read the same moment) — why: accepting stays a separate, re-validated step.
