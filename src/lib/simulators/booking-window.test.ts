import { describe, expect, it } from "vitest";
import { calculateNextSimulatorCheckAt } from "@/lib/automation/search-schedule-execution";
import { getSimulatorBookingOpening } from "./booking-window";

const offering = { bookingWindowDaysAhead: 7, bookingReleaseTimeLocal: "09:00", verifiedAt: new Date("2026-10-01T12:00:00Z"), evidenceUrl: "https://official.example/sim" };
describe("simulator booking-window scheduling", () => {
  it.each([[23, 1], [25, 2], [73, 5]])("includes runtime in the check target %i hours before play", (hours, minutes) => {
    const date = new Date("2026-10-10T00:00:00Z");
    const started = new Date(Date.parse("2026-10-10T15:00:00Z") - hours * 3_600_000);
    const input = { date, now: new Date(started.getTime() + 10_000), checkStartedAt: started, cadenceMinutes: 5,
      priorityStartTime: "11:00", searchExpiresAt: new Date("2026-10-10T17:00:00Z"),
      preferences: [{ course: { timeZone: "America/New_York" }, offering }] };
    expect(calculateNextSimulatorCheckAt(input)?.getTime()).toBe(started.getTime() + minutes * 60_000 - 10_000);
    const group = { ...input, preferences: Array(5).fill(input.preferences[0]) };
    expect(calculateNextSimulatorCheckAt(group)?.getTime()).toBe(started.getTime() + minutes * 60_000 -
      (minutes === 2 ? 20_000 : 10_000));
    if (minutes === 2) {
      expect(calculateNextSimulatorCheckAt({ ...group, now: new Date(+started + 90_000) })?.getTime())
        .toBe(+started + 120_000);
    }
    if (minutes === 1) {
      const finished = new Date(started.getTime() + 40_000);
      expect(calculateNextSimulatorCheckAt({ ...input, now: finished })?.getTime()).toBe(finished.getTime() + 30_000);
    }
    expect(calculateNextSimulatorCheckAt({ ...input, cadenceMinutes: 15 })?.getTime()).toBe(input.now.getTime() + 900_000);
    expect(calculateNextSimulatorCheckAt({ ...input, priorityStartTime: undefined })?.getTime()).toBe(input.now.getTime() + 300_000);
    const browser = { ...input, priorityStartTime: undefined, oldestReaderObservation: started };
    expect(calculateNextSimulatorCheckAt(browser)?.getTime()).toBe(started.getTime() + 195_000);
    const multi = { ...browser, preferences: [...browser.preferences, ...browser.preferences] };
    expect(calculateNextSimulatorCheckAt(multi)?.getTime()).toBe(started.getTime() + 160_000);
    expect(calculateNextSimulatorCheckAt({ ...multi, cadenceMinutes: 15 })?.getTime()).toBe(input.now.getTime() + 900_000);
    expect(calculateNextSimulatorCheckAt({ ...browser, cadenceMinutes: 15 })?.getTime()).toBe(input.now.getTime() + 900_000);
    expect(calculateNextSimulatorCheckAt({ ...browser, oldestReaderObservation: new Date(started.getTime() - 250_000) })?.getTime())
      .toBe(input.now.getTime() + 30_000);
    expect(calculateNextSimulatorCheckAt({ ...browser, oldestReaderObservation: new Date(input.now.getTime() + 1) })?.getTime())
      .toBe(input.now.getTime() + 300_000);
  });
  it("uses verified offering-local release time, including winter offset", () => {
    expect(getSimulatorBookingOpening("2026-11-15", offering, "America/New_York")?.toISOString()).toBe("2026-11-08T14:00:00.000Z");
    expect(getSimulatorBookingOpening("2026-11-15", { ...offering, evidenceUrl: null }, "America/New_York")).toBeNull();
  });
  it.each([{ bookingReleaseTimeLocal: "27:10" }, { bookingWindowDaysAhead: 2_147_483_647 }])(
    "leaves a malformed saved opening unverified: %j", (changes) => {
      expect(getSimulatorBookingOpening("2026-11-15", { ...offering, ...changes }, "America/New_York")).toBeNull();
    },
  );
  it("sleeps to release when all simulator calendars are closed", () => {
    const now = new Date("2026-10-05T12:00:00Z");
    expect(calculateNextSimulatorCheckAt({ date: new Date("2026-10-15T00:00:00Z"), now, checkStartedAt: now, cadenceMinutes: 5,
      searchExpiresAt: new Date("2026-10-16T00:00:00Z"), preferences: [{ course: { timeZone: "America/New_York" }, offering }] })?.toISOString()).toBe("2026-10-08T13:00:00.000Z");
  });
  it("keeps other venues checking and catches a release crossed during a check", () => {
    const input = { date: new Date("2026-10-15T00:00:00Z"), now: new Date("2026-10-05T12:00:00Z"), checkStartedAt: new Date("2026-10-05T12:00:00Z"), cadenceMinutes: 5,
      searchExpiresAt: new Date("2026-10-16T00:00:00Z"), preferences: [{ course: { timeZone: "America/New_York" }, offering }, { course: { timeZone: "America/Los_Angeles" }, offering: null }] };
    expect(calculateNextSimulatorCheckAt(input)?.toISOString()).toBe("2026-10-05T12:05:00.000Z");
    expect(calculateNextSimulatorCheckAt({ ...input, checkStartedAt: new Date("2026-10-08T12:59:00Z"), now: new Date("2026-10-08T13:01:00Z") })?.toISOString()).toBe("2026-10-08T13:01:00.000Z");
  });
});
