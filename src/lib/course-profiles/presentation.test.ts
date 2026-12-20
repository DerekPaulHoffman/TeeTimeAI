import { describe, expect, it } from "vitest";

import {
  getBookingWindowPresentation,
  getCourseGuideTitle,
  getInPersonOrContactGuidance,
  getPublicFacilityFacts,
  getUnsupportedAlertCopy,
  saturdayBookingExample
} from "@/lib/course-profiles/presentation";

describe("course profile presentation", () => {
  it.each([
    ["Cedar Knob Golf Course", "Cedar Knob Golf Course Guide"],
    ["North Course", "North Course Guide"],
    ["Mohegan Sun Golf Club", "Mohegan Sun Golf Club Course Guide"],
    ["The Course at Oak Hill", "The Course at Oak Hill Course Guide"]
  ])("keeps the full name in the guide title for %s", (name, title) => {
    expect(getCourseGuideTitle(name)).toBe(title);
  });

  it.each([
    ["WALK_IN", "in person"],
    ["PHONE_ONLY", "Call the course"],
    ["CONTACT_COURSE", "Contact the course"]
  ] as const)("gives %s instructions without suggesting online booking", (method, instruction) => {
    const course = {
      automationEligibility: "BLOCKED", bookingMethod: method, bookingAccessMode: "UNKNOWN",
      website: "https://example.org", detectedBookingUrl: null
    };
    const guidance = getInPersonOrContactGuidance(course);
    expect(guidance?.copy).toContain(instruction);
    expect(guidance?.sourceUrl).toBe(course.website);
    expect(guidance?.sourceLabel).not.toMatch(/booking page/i);
    expect(getInPersonOrContactGuidance({ ...course, automationEligibility: "ALLOWED" })).toBeNull();
    expect(getInPersonOrContactGuidance({ ...course, bookingAccessMode: "ACCOUNT_REQUIRED" })).toBeNull();
  });

  it("keeps official details for a phone-only course and prioritizes the verified access mode", () => {
    const course = {
      automationEligibility: "BLOCKED", bookingMethod: "PUBLIC_ONLINE", bookingAccessMode: "PHONE_ONLY",
      website: "https://example.org", detectedBookingUrl: "https://example.org/rates"
    } as const;
    expect(getInPersonOrContactGuidance(course)).toMatchObject({
      title: "Call the course", sourceUrl: course.detectedBookingUrl, sourceLabel: "View official course details"
    });
    expect(getInPersonOrContactGuidance({ ...course, website: null, detectedBookingUrl: null })?.sourceLabel).toBeNull();
  });

  it("does not promise guide visitors an active alert or a recovery email", () => {
    expect(getUnsupportedAlertCopy("TEMPORARILY_UNAVAILABLE")).not.toMatch(/your alert|we'll email/i);
  });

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
