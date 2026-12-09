// Read-only grouping of configured windows; never expands, merges or changes stored rules.
import type { PlannerAvailability } from "./data";

export function groupAvailability(rules: readonly PlannerAvailability[]) {
  return Array.from({ length: 7 }, (_, weekday) => ({
    weekday,
    windows: rules.filter((rule) => rule.weekday === weekday)
      .sort((a, b) => a.startMin - b.startMin || Number(a.endsNextDay) - Number(b.endsNextDay) || a.endMin - b.endMin || a.id.localeCompare(b.id)),
  })).filter((group) => group.windows.length > 0);
}