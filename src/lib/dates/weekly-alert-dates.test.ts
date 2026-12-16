import { describe, expect, it } from "vitest";

import { expandWeeklyAlertDates } from "./weekly-alert-dates";

const limits = { min: "2026-12-17", maxDates: 4 };
const range = { startDate: "2026-12-31", endDate: "2027-01-10", weekdays: [0, 6] };

describe("weekly alert dates", () => {
  it("returns every selected weekday in calendar order and uses the first match as date", () => {
    expect(expandWeeklyAlertDates({ ...range, weekdays: [0, 6, 0] }, limits)).toEqual({
      ok: true,
      selection: {
        date: "2027-01-02",
        dates: ["2027-01-02", "2027-01-03", "2027-01-09", "2027-01-10"]
      }
    });
  });

  it.each([
    ["2028-02-29", "2028-02-29", 2, ["2028-02-29"]],
    ["2027-03-07", "2027-03-21", 0, ["2027-03-07", "2027-03-14", "2027-03-21"]],
    ["2027-10-31", "2027-11-14", 0, ["2027-10-31", "2027-11-07", "2027-11-14"]]
  ] as const)("preserves inclusive boundaries across leap and clock changes starting %s", (startDate, endDate, day, dates) => {
    expect(expandWeeklyAlertDates({ startDate, endDate, weekdays: [day] }, limits))
      .toEqual({ ok: true, selection: { date: startDate, dates } });
  });

  it.each([
    { startDate: "" }, { endDate: "" }, { endDate: "2027-02-29" },
    { startDate: "2026-13-01" }, { startDate: "12/31/2026" },
    { endDate: "2026-12-30" }, { weekdays: [] }, { weekdays: [0, 7] },
    { weekdays: [-1] }, { weekdays: [1.5] }, { endDate: "2027-01-01" }
  ])("rejects invalid or empty selections %j", change => {
    expect(expandWeeklyAlertDates({ ...range, ...change }, limits)).toMatchObject({ ok: false });
  });

  it("rechecks the minimum supplied by the course or simulator without dropping any dates", () => {
    const rule = { ...range, weekdays: [4] };
    expect(expandWeeklyAlertDates(rule, { ...limits, min: range.startDate }).ok).toBe(true);
    expect(expandWeeklyAlertDates(rule, { ...limits, min: "2027-01-01" }))
      .toMatchObject({ ok: false, field: "startDate" });
  });

  it.each(["2027-01-16", "9999-12-31"])("rejects excess dates through %s without truncation", endDate => {
    const result = expandWeeklyAlertDates({ ...range, endDate }, limits);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("4 dates") });
    expect(result).not.toHaveProperty("selection");
  });

  it("rejects missing or unbounded limits before generating dates", () => {
    expect(() => expandWeeklyAlertDates(range, { ...limits, min: "" })).toThrow(RangeError);
    expect(() => expandWeeklyAlertDates(range, { ...limits, maxDates: Infinity })).toThrow(RangeError);
  });
});
