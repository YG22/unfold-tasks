// @ts-expect-error -- Bun's built-in test runner has no declarations in this app's TypeScript configuration.
import { describe, expect, it } from "bun:test";
import { groupAvailability } from "./availability-display";
import { fromMinutes } from "./time";
import type { PlannerAvailability } from "./data";

const rule = (id: string, weekday: number, startMin = 540, endMin = 1020, endsNextDay = false): PlannerAvailability =>
  ({ id, weekday, startMin, endMin, endsNextDay });

describe("read-only availability display", () => {
  it("groups configured days Sunday first, through Saturday", () => {
    const groups = groupAvailability([rule("sat", 6), rule("tue", 2), rule("sun", 0), rule("mon", 1)]);
    expect(groups.map((group) => group.weekday)).toEqual([0, 1, 2, 6]);
    expect(groups[0]?.windows.map((window) => window.id)).toEqual(["sun"]);
  });
  it("keeps multiple and overlapping windows, sorted by start time, without changing input", () => {
    const rules = [rule("late", 0, 600, 900), rule("early", 0, 540, 660)];
    const before = JSON.stringify(rules);
    expect(groupAvailability(rules)[0]?.windows.map((window) => window.id)).toEqual(["early", "late"]);
    expect(JSON.stringify(rules)).toBe(before);
  });
  it("preserves overnight windows on their starting day, including Saturday to Sunday", () => {
    const overnight = rule("night", 6, 1320, 120, true);
    const groups = groupAvailability([overnight]);
    expect(groups).toEqual([{ weekday: 6, windows: [overnight] }]);
    expect(fromMinutes(overnight.startMin)).toBe("22:00");
    expect(fromMinutes(overnight.endMin)).toBe("02:00");
    expect((overnight.weekday + 1) % 7).toBe(0);
  });
  it("preserves the same-day midnight boundary and exact minutes", () => {
    const window = groupAvailability([rule("midnight", 1, 547, 1440)])[0]?.windows[0];
    expect(window?.endsNextDay).toBe(false);
    expect(fromMinutes(window?.startMin ?? 0)).toBe("09:07");
    expect(fromMinutes(window?.endMin ?? 0)).toBe("24:00");
  });
  it("returns no groups when no availability is configured", () => {
    expect(groupAvailability([])).toEqual([]);
  });
});