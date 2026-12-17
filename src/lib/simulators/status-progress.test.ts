import { describe, expect, it } from "vitest";
import { preserveSimulatorStatusDuringProgress, simulatorSummaryDeadline } from "./status-progress";

const venue = { courseId: "course", offeringId: "bay", sourceFingerprint: "a".repeat(64), courseName: "Fixture Simulator",
  bookingUrl: "https://venue.example/public", courseRank: 1, availability: "MATCH_FOUND" };
const pending = { ...venue, availability: "CHECK_PENDING" };

describe("multi-venue simulator setup", () => {
  const setup = new Date("2026-12-17T15:00:00Z");
  const at = (seconds: number) => new Date(+setup + seconds * 1000);
  const next = { ...pending, courseRank: 2 };
  const last = { ...pending, courseRank: 3 };
  it("groups partial recovery updates even when the setup summary has already gone out", () => {
    const waiting = new Set([2, 3]);
    const recovered = [venue, next, last];
    const other = [venue, { ...next, availability: "NO_MATCH" }, last];
    expect(simulatorSummaryDeadline(recovered, waiting, setup, at(180), [+at(176)])).toEqual(at(236));
    expect(simulatorSummaryDeadline(other, waiting, setup, at(184), [+at(182), +at(176)])).toEqual(at(236));
    expect(simulatorSummaryDeadline(other, waiting, setup, at(236), [+at(182), +at(176)])).toBeNull();
    expect(simulatorSummaryDeadline([venue, next, { ...last, availability: "UNAVAILABLE" }],
      waiting, setup, at(184), [+at(176)])).toBeNull();
    for (const clocks of [[], [NaN], [+at(187)]]) {
      expect(simulatorSummaryDeadline(recovered, waiting, setup, at(184), clocks)).toBeNull();
    }
  });
  it("keeps a fixed deadline as each calendar completes, then reports the whole search", () => {
    expect(simulatorSummaryDeadline([pending, next, last], new Set([1, 2, 3]), setup, at(1))).toEqual(at(60));
    expect(simulatorSummaryDeadline([venue, next, last], new Set([2, 3]), setup, at(20))).toEqual(at(60));
    const empty = { ...next, availability: "NO_MATCH" };
    expect(simulatorSummaryDeadline([venue, empty, last], new Set([3]), setup, at(59))).toEqual(at(60));
    expect(simulatorSummaryDeadline([venue, empty, last], new Set([3]), setup, at(60))).toBeNull();
    expect(simulatorSummaryDeadline([venue, empty, { ...last, availability: "MATCH_FOUND" }], new Set(), setup, at(48))).toBeNull();
  });
  it.each(["BOOKING_NOT_OPEN", "UNAVAILABLE", "SUPPORT_PENDING", "OFFICIAL_SITE_ONLY", "CHECK_PENDING"])(
    "does not delay a separate %s result", availability => {
      expect(simulatorSummaryDeadline([{ ...venue, availability }, next], new Set([2]), setup, at(1))).toBeNull();
    });
  it("keeps single venue and missing clock behavior immediate", () => {
    expect(simulatorSummaryDeadline([pending], new Set([1]), setup, at(1))).toBeNull();
    expect(simulatorSummaryDeadline([venue, next], new Set([2]), new Date(NaN), at(1))).toBeNull();
  });
});

describe("simulator recurring-check notification progress", () => {
  it("keeps one known source stable across ready-pending-ready cycles without changing real evidence", () => {
    const before = JSON.stringify(pending);
    const current = preserveSimulatorStatusDuringProgress([pending], [venue]);
    expect(current).toEqual([venue]);
    expect(preserveSimulatorStatusDuringProgress([venue], current)).toEqual([venue]);
    expect(JSON.stringify(pending)).toBe(before);
  });
  it("leaves the first lookup and unknown legacy snapshots honest", () => {
    for (const previous of [null, {}, [], [{ ...venue, sourceFingerprint: undefined }]]) {
      expect(preserveSimulatorStatusDuringProgress([pending], previous)).toEqual([pending]);
    }
  });
  it("does not carry monitoring status across changed source, identity or booking evidence", () => {
    for (const change of [{ sourceFingerprint: "b".repeat(64) }, { offeringId: "other" }, { courseId: "other" },
      { bookingUrl: "https://other.example/public" }, { courseName: "Renamed Simulator" }, { courseRank: 2 }]) {
      expect(preserveSimulatorStatusDuringProgress([{ ...pending, ...change }], [venue])).toEqual([{ ...pending, ...change }]);
    }
  });
  it("continues reporting actual failures, empty inventory and booking-window changes", () => {
    for (const availability of ["UNAVAILABLE", "NO_MATCH", "SUPPORT_PENDING", "BOOKING_NOT_OPEN"]) {
      const next = { ...venue, availability };
      expect(preserveSimulatorStatusDuringProgress([next], [venue])).toEqual([next]);
    }
  });
  it("handles JSONB ordering and omitted optional fields without suppressing another venue's change", () => {
    const reordered = { availability: "MATCH_FOUND", courseRank: 1, bookingUrl: venue.bookingUrl, courseName: venue.courseName,
      sourceFingerprint: venue.sourceFingerprint, offeringId: venue.offeringId, courseId: venue.courseId };
    const second = { ...venue, courseId: "second", availability: "NO_MATCH" };
    expect(preserveSimulatorStatusDuringProgress([{ ...pending, optional: undefined }, second], [reordered, { ...second, availability: "MATCH_FOUND" }]))
      .toEqual([{ ...venue, optional: undefined }, second]);
  });
  it("does not trust ambiguous, malformed or unknown status snapshots", () => {
    for (const previous of [[venue, venue], [{ ...venue, availability: "UNREVIEWED" }], [false, null], [{ ...venue, availability: null }]]) {
      expect(preserveSimulatorStatusDuringProgress([pending], previous)).toEqual([pending]);
    }
  });
});
