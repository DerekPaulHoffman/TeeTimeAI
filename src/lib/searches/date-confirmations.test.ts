import { describe, expect, it } from "vitest";
import { hasCurrentConfirmation, recordDateConfirmation } from "./date-confirmations";

const now = new Date("2080-05-29T14:00:00Z");
const first = new Date(now.getTime() - 10_000);
const search = { date: new Date("2080-06-01"), alertGroupId: "group" };
const status = {
  state: "HEALTHY", lastSuccessfulAt: now, lastFailureAt: null,
  successfulAlertDates: { "2080-06-01": first.getTime(), "2080-06-08": now.getTime() },
};

describe("outdoor confirmations by date", () => {
  it("requires the exact saved date and a continuous, current series of successes", () => {
    expect(hasCurrentConfirmation(status, first, search, now)).toBe(true);
    expect(hasCurrentConfirmation(status, first, { ...search, date: new Date("2080-06-08") }, now)).toBe(false);
    expect(hasCurrentConfirmation(status, first, { ...search, alertGroupId: null }, now)).toBe(false);
    expect(hasCurrentConfirmation(status, first, search, new Date(now.getTime() + 30 * 60_000))).toBe(false);
    for (const changed of [
      { state: "FINAL_MANUAL" }, { lastFailureAt: first }, { successfulAlertDates: null },
      { successfulAlertDates: { "2080-06-01": first.getTime() } },
      { successfulAlertDates: { ...status.successfulAlertDates, invalid: now.getTime() } },
    ]) expect(hasCurrentConfirmation({ ...status, ...changed }, first, search, now)).toBe(false);
  });

  it("does not revive stale evidence when a new dated observation follows an unscoped success", () => {
    const later = new Date(now.getTime() + 10_000);
    const gap = { ...status, lastSuccessfulAt: new Date(now.getTime() + 1000) };
    expect(recordDateConfirmation(gap, "2080-06-15", later)).toEqual({ "2080-06-15": later.getTime() });
    expect(recordDateConfirmation(status, "2080-06-01", later)).toEqual({
      ...status.successfulAlertDates, "2080-06-01": later.getTime(),
    });
  });
});
