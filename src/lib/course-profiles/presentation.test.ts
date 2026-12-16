import { describe, expect, it } from "vitest";

import { saturdayBookingExample, getBookingWindowPresentation, getPublicFacilityFacts, getUnsupportedAlertCopy } from "@/lib/course-profiles/presentation";

describe("course profile presentation", () => {
  it.each([
    [0, "on the day of play"], [1, "Friday, 1 day"], [6, "Sunday, 6 days"],
    [7, "Saturday, 1 week earlier"], [8, "Friday, 8 days"], [14, "Saturday, 2 weeks earlier"]
  ] as const)("explains a Saturday release %i days ahead", (days, expected) => {
    const course = { bookingWindowDaysAhead: days, bookingReleaseTimeLocal: "05:30",
      bookingWindowEvidenceUrl: null, detectedBookingUrl: null, website: null };
    expect(saturdayBookingExample(course)).toContain(expected);
    expect(saturdayBookingExample(course)).toContain("5:30 a.m. local time");
    expect(saturdayBookingExample({ ...course, bookingReleaseTimeLocal: null })).not.toContain("local time");
    expect(saturdayBookingExample({ ...course, bookingWindowDaysAhead: null })).toBeNull();
  });

  it("states an unknown booking schedule without describing the research process", () => {
    expect(getBookingWindowPresentation({
      bookingWindowDaysAhead: null,
      bookingReleaseTimeLocal: null,
      bookingWindowEvidenceUrl: null,
      detectedBookingUrl: "https://example.com/book",
      website: "https://example.com"
    })).toEqual({
      title: "Advance booking schedule",
      copy: "Confirm on the official booking page.",
      sourceUrl: "https://example.com/book",
      sourceLabel: "Open the official booking page"
    });
  });

  it("states a verified booking window directly", () => {
    expect(getBookingWindowPresentation({
      bookingWindowDaysAhead: 7,
      bookingReleaseTimeLocal: "07:00",
      bookingWindowEvidenceUrl: "https://example.com/policy",
      detectedBookingUrl: "https://example.com/book",
      website: "https://example.com"
    })).toEqual({
      title: "7-day booking window",
      copy: "Public tee times open up to 7 days ahead at 7:00 a.m. course-local time. Check the official booking page for current availability and any player-specific rules.",
      sourceUrl: "https://example.com/policy",
      sourceLabel: "View official booking details"
    });
  });

  it("presents stored highlights as direct facility facts and leaves booking rules to the booking section", () => {
    expect(getPublicFacilityFacts([
      "The official site describes the course as an eighteen-hole par-three facility.",
      "Fenwick identifies itself as Connecticut's oldest public golf course.",
      "The official course policy describes in-season play as riding only.",
      "The official page says tee times may generally be reserved six days ahead."
    ])).toEqual([
      "The course is an eighteen-hole par-three facility.",
      "Fenwick is Connecticut's oldest public golf course.",
      "In-season play is riding only."
    ]);
  });

  it("describes unavailable alert coverage as a customer-facing fact", () => {
    expect(
      getUnsupportedAlertCopy(
        "ACCOUNT_REQUIRED",
        "ACCOUNT_STAFF_PROVISIONED",
        "PUBLIC_ONLINE"
      )
    ).toContain(
      "requires staff to set up your online booking access"
    );
    expect(getUnsupportedAlertCopy("UNKNOWN")).toContain(
      "Please use the official website for current booking information"
    );
  });
});
