import { describe, expect, it } from "vitest";
import { teeSearchDetailsSchema } from "@/lib/validation/search";
import { alertDates, MAX_ALERT_DATES } from "./alert-dates";

const base = { date: "2080-06-01", startTime: "09:00", endTime: "13:00", players: 2 };
describe("explicit alert dates", () => {
  it("keeps legacy inputs and accepts a bounded weekly list in calendar order", () => {
    expect(alertDates(teeSearchDetailsSchema.parse(base))).toEqual([base.date]);
    const dates = Array.from({ length: MAX_ALERT_DATES }, (_, i) =>
      new Date(Date.UTC(2080, 5, 1 + 7 * i)).toISOString().slice(0, 10));
    expect(teeSearchDetailsSchema.parse({ ...base, dates: [...dates].reverse() }).dates).toEqual(dates);
  });

  it.each([
    { dates: [] }, { dates: ["2080-06-02"] }, { dates: [base.date, "2080-06-31"] },
    { dates: [base.date, "2080-05-31"] }, { dates: [base.date, "2080-06-02T00:00:00Z"] },
    { dates: Array(MAX_ALERT_DATES + 1).fill(base.date) },
  ])("rejects empty, mismatched, impossible and oversized lists %#", input => {
    expect(teeSearchDetailsSchema.safeParse({ ...base, ...input }).success).toBe(false);
    expect(() => alertDates({ ...base, ...input })).toThrow();
  });
});
