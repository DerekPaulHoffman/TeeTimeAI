import { describe, expect, it } from "vitest";
import { GROUP_SIZE_UNAVAILABLE, ONLINE_BOOKING_PAUSED } from "@/lib/customer-monitoring-status";

import {
  buildSearchStatusSnapshot,
  getChangedCourseNames,
  getSearchStatusEmailKind,
  isInitialSearchStatusReportReady,
  renderSearchStatusHtml,
  summarizeSearchStatusAvailability,
  type SearchStatusCourseReport
} from "./search-status";

const courses: SearchStatusCourseReport[] = [
  {
    courseId: "course-1",
    courseName: "Richter Park Golf Course",
    outcome: "NO_MATCH",
    availableMatches: 0,
    bookingUrl: "https://example.com/richter?x=<unsafe>",
    availability: {
      visibleSlotCount: 12,
      playerEligibleSlotCount: 12,
      closestBefore: "2026-07-11T07:10",
      closestAfter: "2026-07-11T15:00"
    }
  },
  {
    courseId: "course-2",
    courseName: "Course <Needs Adapter>",
    outcome: "NEEDS_ADAPTER",
    availableMatches: 0
  },
  {
    courseId: "course-3",
    courseName: "Future Course",
    outcome: "NO_MATCH",
    availableMatches: 0,
    availability: { visibleSlotCount: 0, playerEligibleSlotCount: 0 }
  }
];

describe("search status email cadence", () => {
  it("reports CHECKING once every selected course has a current result", () => {
    const currentResults = [
      ...courses,
      {
        courseId: "course-pending",
        courseName: "Pending Course",
        outcome: "CHECK_PENDING" as const,
        availableMatches: 0
      }
    ];
    expect(
      isInitialSearchStatusReportReady(currentResults, currentResults.length)
    ).toBe(true);
    expect(
      isInitialSearchStatusReportReady(currentResults, currentResults.length + 1)
    ).toBe(false);
    expect(isInitialSearchStatusReportReady(courses)).toBe(true);
  });

  it("reports every canonical current state, including unresolved review states", () => {
    const course = {
      courseId: "course-status",
      courseName: "Status Course",
      availableMatches: 0
    };

    expect(
      isInitialSearchStatusReportReady([
        { ...course, outcome: "IDENTITY_RECHECK" }
      ])
    ).toBe(true);
    expect(
      isInitialSearchStatusReportReady([
        { ...course, outcome: "BLOCKED_POLICY" }
      ])
    ).toBe(true);
    expect(
      isInitialSearchStatusReportReady([
        { ...course, outcome: "FETCH_FAILED" }
      ])
    ).toBe(true);
    expect(
      isInitialSearchStatusReportReady([
        {
          ...course,
          outcome: "NEEDS_ADAPTER",
          supportStatus: "NEEDS_HUMAN_REVIEW"
        }
      ])
    ).toBe(true);
  });

  it("sends setup once and waits until 8 AM on a new local day for the morning report", () => {
    const lastSentAt = new Date("2026-07-10T03:00:00.000Z"); // Jul 9, 11 PM EDT

    expect(getSearchStatusEmailKind(null, new Date("2026-07-10T12:00:00.000Z"))).toBe(
      "setup"
    );
    expect(
      getSearchStatusEmailKind(
        lastSentAt,
        new Date("2026-07-10T11:59:00.000Z"),
        "America/New_York"
      )
    ).toBeNull();
    expect(
      getSearchStatusEmailKind(
        lastSentAt,
        new Date("2026-07-10T12:00:00.000Z"),
        "America/New_York"
      )
    ).toBe("daily");
  });

  it("does not send a second morning report on the same local day", () => {
    expect(
      getSearchStatusEmailKind(
        new Date("2026-07-10T12:05:00.000Z"),
        new Date("2026-07-10T20:00:00.000Z"),
        "America/New_York"
      )
    ).toBeNull();
  });

  it("uses the golfer timezone when deciding whether morning has started", () => {
    const lastSentAt = new Date("2026-07-10T05:00:00.000Z"); // Jul 9, 10 PM PDT

    expect(
      getSearchStatusEmailKind(
        lastSentAt,
        new Date("2026-07-10T14:59:00.000Z"),
        "America/Los_Angeles"
      )
    ).toBeNull();
    expect(
      getSearchStatusEmailKind(
        lastSentAt,
        new Date("2026-07-10T15:00:00.000Z"),
        "America/Los_Angeles"
      )
    ).toBe("daily");
  });
});

describe("renderSearchStatusHtml", () => {
  it("explains a temporary booking outage without suggesting the site has no tee times", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-maintenance", to: "player@example.com", kind: "setup",
      targetDate: "2026-08-12", startTime: "08:00", endTime: "11:00",
      players: 2, checkedAt: new Date("2026-08-10T14:10:00.000Z"),
      courses: [{ courseId: "course-1", courseName: "Harbor Golf", outcome: "FETCH_FAILED",
        availableMatches: 0, message: "The booking site reported scheduled maintenance.",
        bookingUrl: "https://course.example/tee-times", supportStatus: "IN_OPERATOR_QUEUE" }],
    });
    expect(html).toContain("The booking site reported scheduled maintenance.");
    expect(html).toContain("check again automatically");
    expect(html).not.toMatch(/no matching tee times|class could not be verified|course coverage queue/i);
  });

  it("uses customer-safe manual-review copy and the official site", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-human-review",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-08-12",
      startTime: "08:00",
      endTime: "11:00",
      players: 2,
      checkedAt: new Date("2026-08-10T14:10:00.000Z"),
      courses: [
        {
          courseId: "course-human",
          courseName: "Course Needing Review",
          outcome: "NEEDS_ADAPTER",
          availableMatches: 0,
          bookingUrl: "https://course.example/tee-times",
          supportStatus: "NEEDS_HUMAN_REVIEW",
          automationPlaybookExhausted: true
        }
      ]
    });

    expect(html).toContain("CHECK DIRECTLY FOR NOW");
    expect(html).toContain(
      "This venue needs a closer look"
    );
    expect(html).toContain("Check the official site for current openings");
    expect(html).toContain("Open official booking page");
    expect(html).not.toMatch(/engineering|adapter|automation incident/i);
  });

  it("keeps an unproven human marker automatic in customer email", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-automatic-retry",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-08-12",
      startTime: "08:00",
      endTime: "11:00",
      players: 2,
      checkedAt: new Date("2026-08-10T14:10:00.000Z"),
      courses: [
        {
          courseId: "course-retrying",
          courseName: "Course Still Retrying",
          outcome: "NEEDS_ADAPTER",
          availableMatches: 0,
          bookingUrl: "https://course.example/tee-times",
          supportStatus: "NEEDS_HUMAN_REVIEW",
          automationPlaybookExhausted: false
        }
      ]
    });

    expect(html).toContain("WE’RE CHECKING ON IT");
    expect(html).not.toContain("CHECK DIRECTLY FOR NOW");
  });

  it("renders the explicitly proven automation-stalled endpoint as manual review", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-stalled-endpoint",
      to: "player@example.com",
      kind: "status-update",
      targetDate: "2026-08-12",
      startTime: "08:00",
      endTime: "11:00",
      players: 2,
      checkedAt: new Date("2026-08-10T14:30:00.000Z"),
      courses: [
        {
          courseId: "course-stalled",
          courseName: "Course Awaiting Review",
          outcome: "NEEDS_ADAPTER",
          availableMatches: 0,
          bookingUrl: "https://course.example/tee-times",
          supportStatus: "NEEDS_HUMAN_REVIEW",
          automationPlaybookExhausted: false,
          automationStalledAtEndpoint: true
        }
      ]
    });

    expect(html).toContain("CHECK DIRECTLY FOR NOW");
    expect(html).toContain("Check the official site for current openings");
  });

  it("renders one consolidated outage update after the planner releases it", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-outage",
      to: "player@example.com",
      kind: "outage",
      providerLabel: "CPS",
      targetDate: "2026-08-12",
      startTime: "08:00",
      endTime: "11:00",
      players: 2,
      checkedAt: new Date("2026-08-10T14:30:00.000Z"),
      courses: [
        {
          courseId: "course-outage",
          courseName: "Pine Oaks",
          outcome: "FETCH_FAILED",
          availableMatches: 0,
          bookingUrl: "https://pineoaks.cps.golf/onlineresweb/search-teetime"
        }
      ]
    });

    expect(html).toContain("STATUS UPDATE");
    expect(html).toContain("We’re checking on it");
    expect(html).toContain("Your alert is still active");
    expect(html).toContain("Open official booking page");
  });

  it("renders a clear factual-final monitoring status update", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-final-status",
      to: "player@example.com",
      kind: "status-update",
      targetDate: "2026-08-12",
      startTime: "08:00",
      endTime: "11:00",
      players: 2,
      checkedAt: new Date("2026-08-10T14:30:00.000Z"),
      courses: [
        {
          courseId: "course-final",
          courseName: "Pine Oaks",
          outcome: "MANUAL_DIRECT",
          availableMatches: 0,
          bookingUrl: "https://course.example/tee-times",
          bookingMethod: "PHONE_ONLY",
          phone: "555-0100"
        }
      ]
    });

    expect(html).toContain("Your course update");
    expect(html).toContain("Each course below has its own latest update and next step");
    expect(html).toContain("Use the venue’s official contact details");
    expect(html).toContain("Open official site");
    expect(html).toContain("Call 555-0100");
    expect(html).not.toMatch(/adapter|probe|incident|playbook/i);
  });

  it("combines a recovery update with a same-check tee-time match", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-recovery",
      to: "player@example.com",
      kind: "recovery",
      targetDate: "2026-08-12",
      startTime: "08:00",
      endTime: "11:00",
      players: 2,
      checkedAt: new Date("2026-08-10T15:00:00.000Z"),
      courses: [
        {
          courseId: "course-recovery",
          courseName: "Pine Oaks",
          timeZone: "America/New_York",
          outcome: "MATCH_FOUND",
          availableMatches: 1,
          bookingUrl: "https://pineoaks.cps.golf/onlineresweb/search-teetime",
          matchingTimes: [
            {
              startsAt: "2026-08-12T08:10:00-04:00",
              availableSpots: 4,
              isNew: true
            }
          ]
        }
      ]
    });

    expect(html).toContain("BACK ON TRACK");
    expect(html).toContain("matching tee times are available");
    expect(html).toContain("8:10 AM");
  });

  it("combines openings and final current guidance for all five courses", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-five-course-setup",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-08-02",
      startTime: "11:00",
      endTime: "14:00",
      players: 1,
      checkedAt: new Date("2026-07-29T14:19:48.000Z"),
      courses: [
        {
          courseId: "quaboag",
          courseName: "Quaboag Valley Golf Course",
          rank: 1,
          outcome: "NEEDS_ADAPTER",
          availableMatches: 0,
          bookingUrl: "https://quaboag.example/tee-times"
        },
        {
          courseId: "skungamaug",
          courseName: "Skungamaug River Golf Club",
          rank: 2,
          outcome: "MATCH_FOUND",
          availableMatches: 1,
          bookingUrl: "https://skungamaug.example/tee-times",
          matchingTimes: [
            {
              startsAt: "2026-08-02T11:04:00-04:00",
              availableSpots: 4,
              priceCents: 4400,
              holes: 18,
              isNew: true
            }
          ]
        },
        {
          courseId: "cedar-knob",
          courseName: "Cedar Knob Golf Course",
          rank: 3,
          outcome: "NEEDS_ADAPTER",
          availableMatches: 0,
          bookingUrl: "https://cedar-knob.example/"
        },
        {
          courseId: "hemlock-ridge",
          courseName: "Hemlock Ridge Golf Course",
          rank: 4,
          outcome: "NEEDS_ADAPTER",
          availableMatches: 0,
          bookingUrl: "https://hemlock-ridge.example/"
        },
        {
          courseId: "pine-knoll",
          courseName: "Pine Knoll Executive Golf Course",
          rank: 5,
          outcome: "MANUAL_DIRECT",
          availableMatches: 0,
          bookingMethod: "CONTACT_COURSE",
          automationReason: "NO_ONLINE_BOOKING",
          bookingAccessMode: "CONTACT_COURSE",
          monitoringDisposition: "MANUAL_FINAL",
          phone: "(860) 555-0100"
        }
      ]
    });

    for (const courseName of [
      "Quaboag Valley Golf Course",
      "Skungamaug River Golf Club",
      "Cedar Knob Golf Course",
      "Hemlock Ridge Golf Course",
      "Pine Knoll Executive Golf Course"
    ]) {
      expect(html.match(new RegExp(courseName, "g"))).toHaveLength(1);
    }
    expect(html).not.toContain("PRIORITY");
    expect(html).toContain("New since your last email");
    expect(html).toContain("11:04 AM");
    expect(html.match(/data-email-state="retrying"/g)).toHaveLength(3);
    expect(html).not.toContain("SETTING UP MONITORING");
    expect(html).toContain("Contact the course for current openings");
    expect(html).toContain('href="tel:8605550100"');
  });

  it.each(["setup", "daily", "status-update"] as const)("explains the confirmed booking release and notification in a %s email", (kind) => {
    const html = renderSearchStatusHtml({
      searchId: "search-window",
      to: "player@example.com",
      kind,
      targetDate: "2026-07-29",
      startTime: "07:30",
      endTime: "09:00",
      players: 4,
      checkedAt: new Date("2026-07-13T19:00:00.000Z"),
      courses: [
        {
          courseId: "course-window",
          courseName: "Weekend Golf Course",
          timeZone: "America/New_York",
          outcome: "NO_MATCH",
          availableMatches: 0,
          bookingWindow: {
            releaseDate: "2026-07-15",
            releaseTimeLocal: "05:00",
            opensAt: "2026-07-15T09:00:00.000Z",
            timeZone: "America/New_York",
            exactTime: true
          }
        }
      ]
    });

    expect(html).toContain("WAITING FOR BOOKING TO OPEN");
    expect(html).toContain("Booking opens Wednesday, July 15 at 5:00 AM EDT");
    expect(html).toContain("Booking for your date hasn&#39;t opened yet");
    expect(html).toContain("start checking at that time");
    expect(html).toContain("notify you by email when matching tee times are available");
  });

  it("explains a confirmed release date without inventing an opening time", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-date-only-window",
      to: "player@example.com",
      kind: "status-update",
      targetDate: "2026-10-17",
      startTime: "08:00",
      endTime: "11:00",
      players: 2,
      checkedAt: new Date("2026-10-02T16:00:00.000Z"),
      courses: [{
        courseId: "course-date-only-window",
        courseName: "Date Only Release Course",
        outcome: "NO_MATCH",
        availableMatches: 0,
        bookingWindow: {
          releaseDate: "2026-10-07",
          opensAt: "2026-10-07T04:00:00.000Z",
          timeZone: "America/New_York",
          exactTime: false
        }
      }]
    });

    expect(html).toContain("WAITING FOR BOOKING TO OPEN");
    expect(html).toContain("Booking expected to open Wednesday, October 7");
    expect(html).toContain("Booking for your date hasn&#39;t opened yet");
    expect(html).toContain("not published an exact release time");
    expect(html).toContain("begin checking that day");
    expect(html).toContain("notify you by email when matching tee times are available");
    expect(html).not.toContain("12:00 AM");
  });

  it("describes a learned inventory horizon as an observed pattern", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-observed-window",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-10-17",
      startTime: "08:00",
      endTime: "11:00",
      players: 2,
      checkedAt: new Date("2026-10-02T16:00:00.000Z"),
      courses: [{
        courseId: "course-observed-window",
        courseName: "Observed Release Course",
        timeZone: "America/New_York",
        outcome: "NO_MATCH",
        availableMatches: 0,
        bookingWindow: {
          releaseDate: "2026-10-07",
          opensAt: "2026-10-07T04:00:00.000Z",
          timeZone: "America/New_York",
          exactTime: false,
          basis: "OBSERVED_INVENTORY",
        },
      }],
    });

    expect(html).toContain("Online times usually appear around Wednesday, October 7");
    expect(html).toContain("Based on recent releases");
    expect(html).toContain("TIMES EXPECTED LATER");
    expect(html).not.toContain("WAITING FOR BOOKING TO OPEN");
    expect(html).not.toContain("Booking for your date hasn&#39;t opened yet");
  });

  it("explains outside-window, not-visible, and work-in-progress course states", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-1",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-07-11",
      startTime: "07:30",
      endTime: "09:00",
      players: 1,
      requestedLayoutHoles: 18,
      checkedAt: new Date("2026-07-10T12:15:00.000Z"),
      courses
    });

    expect(html).toContain("Your tee-time alert is active");
    expect(html).toContain("7:10 AM EDT before your window");
    expect(html).toContain("booking window may not be open yet");
    expect(html).not.toContain("WAITING FOR BOOKING TO OPEN");
    expect(html).toContain("WE’RE CHECKING ON IT");
    expect(html).toContain("We’ll check again automatically. You don’t need to do anything.");
    expect(html).toContain("Each course below has its own latest update and next step");
    expect(html).not.toContain("keep watching automatically");
    expect(html).toContain("What we're watching for you");
    expect(html).toContain("COURSE LAYOUT");
    expect(html).toContain("18 Holes");
    expect(html).toContain("WE’RE WATCHING");
    expect(html).not.toContain("at most one morning status update per day");
    expect(html).not.toContain("<Needs Adapter>");
    expect(html).toContain("Course &lt;Needs Adapter&gt;");
    expect(html).toContain("x=&lt;unsafe&gt;");
  });

  it("shows every matching time with spots and email stop controls", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-1",
      to: "player@example.com",
      kind: "daily",
      targetDate: "2026-07-11",
      startTime: "07:30",
      endTime: "09:00",
      players: 2,
      checkedAt: new Date("2026-07-10T12:15:00.000Z"),
      courses: [
        {
          courseId: "fairchild",
          courseName: "Fairchild Wheeler Golf Course",
          outcome: "MATCH_FOUND",
          availableMatches: 2,
          bookingUrl: "https://example.com/fairchild",
          matchingTimes: [
            { startsAt: "2026-07-11T07:40:00-04:00", availableSpots: 4 },
            { startsAt: "2026-07-11T08:10:00-04:00", availableSpots: 2 }
          ]
        }
      ],
      stopUrls: {
        booked: "https://teetimespot.com/alerts/stop?token=booked",
        cancelled: "https://teetimespot.com/alerts/stop?token=cancelled"
      }
    });

    expect(html).toContain("7:40 AM");
    expect(html).toContain("8:10 AM");
    expect(html).toContain("I booked &mdash; stop these results");
    expect(html).toContain("Cancel this alert");
    expect(html).toContain('href="https://teetimespot.com/alerts/stop?token=cancelled"');
    expect(html).toContain(">Unsubscribe</a>");
  });

  it("keeps available courses out of the monitoring list and shows every bookable hole count", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-1",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-07-18",
      startTime: "09:00",
      endTime: "18:00",
      players: 4,
      checkedAt: new Date("2026-07-15T17:41:00.000Z"),
      courses: [
        {
          courseId: "tashua",
          courseName: "Tashua Knolls Golf Course",
          rank: 1,
          outcome: "MATCH_FOUND",
          availableMatches: 1,
          bookingUrl: "https://example.com/tashua",
          matchingTimes: [
            {
              startsAt: "2026-07-18T16:20:00-04:00",
              availableSpots: 4,
              priceCents: 6100,
              bookableHoleCounts: [9, 18],
              isNew: true
            }
          ]
        },
        {
          courseId: "gainfield",
          courseName: "Gainfield Farms Golf Course",
          rank: 2,
          outcome: "NEEDS_ADAPTER",
          availableMatches: 0,
          bookingUrl: "https://example.com/gainfield"
        }
      ]
    });

    expect(html).toContain("9/18 holes");
    expect(html.match(/Tashua Knolls Golf Course/g)).toHaveLength(1);
    expect(html).toContain("What we're watching for you");
    expect(html).toContain("WE’RE CHECKING ON IT");
  });

  it("revalidates a generic legacy block instead of treating it as final", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-1",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-07-12",
      startTime: "06:00",
      endTime: "16:00",
      players: 4,
      checkedAt: new Date("2026-07-11T12:15:00.000Z"),
      courses: [
        {
          courseId: "fairview-farm",
          courseName: "Fairview Farm Golf Course",
          outcome: "BLOCKED_POLICY",
          availableMatches: 0,
          bookingUrl: "https://fairviewfarmgc.com/",
          phone: "(860) 555-0102",
          bookingAccess: "OFFICIAL_SITE"
        },
        {
          courseId: "timberlin",
          courseName: "Timberlin Golf Course",
          outcome: "NO_MATCH",
          availableMatches: 0
        }
      ]
    });

    expect(html).toContain("haven’t confirmed that we can check this booking site yet");
    expect(html).toContain("WE’RE CHECKING THE SETUP");
    expect(html).toContain("We’re checking whether we can watch this course");
    expect(html).toContain("Open official site &rarr;");
    expect(html).toContain("Call (860) 555-0102 &rarr;");
    expect(html).not.toContain("keep watching automatically");
  });

  it("reopens a legacy online policy block as monitoring work", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-1",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-07-18",
      startTime: "09:00",
      endTime: "18:00",
      players: 4,
      checkedAt: new Date("2026-07-15T12:15:00.000Z"),
      courses: [
        {
          courseId: "yale-golf",
          courseName: "Yale University Golf Course",
          outcome: "BLOCKED_POLICY",
          availableMatches: 0,
          bookingUrl: "https://app.whoosh.io/patron/club/yale-golf-course",
          bookingMethod: "PUBLIC_ONLINE",
          automationReason: "AUTOMATION_PROHIBITED",
          bookingAccess: "BOOKING_PAGE"
        }
      ]
    });

    expect(html).toContain("WE’RE CHECKING THE SETUP");
    expect(html).toContain("We’re checking whether we can watch this course");
    expect(html).toContain("Open official booking page &rarr;");
    expect(html).toContain("check the official site in the meantime");
  });

  it("gives phone-only courses a clear direct-booking action", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-1",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-07-12",
      startTime: "06:00",
      endTime: "16:00",
      players: 4,
      checkedAt: new Date("2026-07-11T12:15:00.000Z"),
      courses: [
        {
          courseId: "phone-only",
          courseName: "Pinebrook Golf Club",
          outcome: "BLOCKED_POLICY",
          availableMatches: 0,
          bookingUrl: "https://pinebrook.example.com/",
          phone: "+1 (203) 555-0199",
          bookingMethod: "PHONE_ONLY",
          automationReason: "NO_ONLINE_BOOKING",
          bookingAccess: "OFFICIAL_SITE"
        }
      ]
    });

    expect(html).toContain("CALL FOR OPENINGS");
    expect(html).toContain(
      "This course does not show tee-time availability online. Please call the course directly to check availability and book."
    );
    expect(html).toContain('href="tel:+12035550199"');
    expect(html).toContain("Call +1 (203) 555-0199 &rarr;");
    expect(html).toContain("Open official site &rarr;");
    expect(html).not.toContain("Open official booking page");
  });

  it.each([
    ["ACCOUNT_REQUIRED", "SIGN IN TO CHECK", "only visible after you sign in"],
    ["CAPTCHA_OR_QUEUE", "CHECK DIRECTLY", "verification step or waiting room prevents us from checking"]
  ] as const)(
    "renders %s as a technical final even with the same booking page",
    (automationReason, badge, detail) => {
      const html = renderSearchStatusHtml({
        searchId: "search-1",
        to: "player@example.com",
        kind: "setup",
        targetDate: "2026-07-18",
        startTime: "09:00",
        endTime: "18:00",
        players: 4,
        checkedAt: new Date("2026-07-15T12:15:00.000Z"),
        courses: [
          {
            courseId: "technical-course",
            courseName: "Technical Course",
            outcome: "BLOCKED_AUTH",
            availableMatches: 0,
            bookingUrl: "https://booking.example/tee-times",
            bookingMethod: "PUBLIC_ONLINE",
            bookingAccess: "BOOKING_PAGE",
            automationReason
          }
        ]
      });

      expect(html).toContain(badge);
      expect(html).not.toContain("PRIORITY");
      expect(html).toContain(detail);
      expect(html).not.toContain("ADDING MONITORING");
      expect(html).not.toContain("CAPTCHA OR QUEUE");
      expect(html).not.toContain("captcha, queue");
      expect(html).not.toContain("policy-only");
    }
  );

  it("explains staff-provisioned first-time access without calling the course private", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-staff-access",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-07-18",
      startTime: "09:00",
      endTime: "18:00",
      players: 2,
      checkedAt: new Date("2026-07-15T12:15:00.000Z"),
      courses: [
        {
          courseId: "staff-access",
          courseName: "Public Resort Golf Course",
          outcome: "BLOCKED_AUTH",
          availableMatches: 0,
          bookingUrl: "https://course.example/book-a-tee-time",
          phone: "+1 (860) 555-0100",
          bookingMethod: "PUBLIC_ONLINE",
          automationReason: "ACCOUNT_REQUIRED",
          bookingAccessMode: "ACCOUNT_STAFF_PROVISIONED",
          bookingAccess: "BOOKING_PAGE"
        }
      ]
    });

    expect(html).toContain("CALL FOR OPENINGS");
    expect(html).toContain(
      "requires staff to set up your online booking access"
    );
    expect(html).toContain("contact the course directly to get started");
    expect(html).not.toContain("Not a public course");
    expect(html).not.toContain("private course");
  });

  it("renders identity finals without any booking or contact action", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-identity",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-07-18",
      startTime: "09:00",
      endTime: "18:00",
      players: 2,
      checkedAt: new Date("2026-07-16T12:15:00.000Z"),
      courses: [
        {
          courseId: "private-listing",
          courseName: "Private Listing",
          outcome: "BLOCKED_POLICY",
          availableMatches: 1,
          bookingUrl: "https://private.example/book",
          phone: "+1 (203) 555-0100",
          bookingMethod: "CONTACT_COURSE",
          automationReason: "OTHER",
          monitoringDisposition: "IDENTITY_FINAL",
          matchingTimes: [
            {
              startsAt: "2026-07-18T10:00:00-04:00",
              availableSpots: 4,
              isNew: true
            }
          ]
        }
      ]
    });

    expect(html).toContain("CHOOSE ANOTHER VENUE");
    expect(html).toContain("This listing is not a public golf course we can check");
    expect(html).not.toContain("AVAILABLE NOW");
    expect(html).not.toContain("https://private.example/book");
    expect(html).not.toContain("tel:+12035550100");
    expect(html).not.toContain("Open official");
    expect(html).not.toContain("Call +1");
    expect(html).not.toContain("Contact course");
    expect(html).not.toContain("Contact the course");
  });

  it("renders an identity recheck as paused without stale availability or actions", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-identity-recheck",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-07-18",
      startTime: "09:00",
      endTime: "18:00",
      players: 2,
      checkedAt: new Date("2026-07-16T12:15:00.000Z"),
      courses: [
        {
          courseId: "identity-recheck",
          courseName: "Identity Recheck Course",
          outcome: "BLOCKED_POLICY",
          availableMatches: 1,
          bookingUrl: "https://private.example/book",
          phone: "+1 (203) 555-0100",
          bookingMethod: "CONTACT_COURSE",
          automationReason: "OTHER",
          monitoringDisposition: "IDENTITY_RECHECK",
          matchingTimes: [
            {
              startsAt: "2026-07-18T10:00:00-04:00",
              availableSpots: 4,
              isNew: true
            }
          ]
        }
      ]
    });

    expect(html).toContain("CONFIRMING THE DETAILS");
    expect(html).toContain("confirm that this is a public golf course before showing any tee times");
    expect(html).toContain("check the venues that are ready while these details are confirmed");
    expect(html).not.toContain("identity evidence");
    expect(html).not.toContain("AVAILABLE NOW");
    expect(html).not.toContain("https://private.example/book");
    expect(html).not.toContain("tel:+12035550100");
    expect(html).not.toContain("Open official");
    expect(html).not.toContain("Call +1");
    expect(html).not.toContain("Contact course");
  });

  it("does not infer a manual final from automation reason OTHER", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-other",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-07-18",
      startTime: "09:00",
      endTime: "18:00",
      players: 2,
      checkedAt: new Date("2026-07-16T12:15:00.000Z"),
      courses: [
        {
          courseId: "generic-other",
          courseName: "Generic Other Course",
          outcome: "BLOCKED_POLICY",
          availableMatches: 0,
          bookingUrl: "https://course.example/book",
          bookingMethod: "PUBLIC_ONLINE",
          automationReason: "OTHER"
        }
      ]
    });

    expect(html).toContain("WE’RE CHECKING THE SETUP");
    expect(html).toContain("We’re checking whether we can watch this course");
    expect(html).not.toContain("Contact the course for current openings");
  });

  it("does not infer a manual final from no-online metadata with an unknown method", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-unknown-manual",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-07-18",
      startTime: "09:00",
      endTime: "18:00",
      players: 2,
      checkedAt: new Date("2026-07-16T12:15:00.000Z"),
      courses: [
        {
          courseId: "unknown-manual",
          courseName: "Unknown Method Course",
          outcome: "BLOCKED_POLICY",
          availableMatches: 0,
          bookingMethod: "UNKNOWN",
          automationReason: "NO_ONLINE_BOOKING"
        }
      ]
    });

    expect(html).toContain("WE’RE CHECKING THE SETUP");
    expect(html).not.toContain("Contact the course for current openings");
  });

  it("tells a first-time lookup golfer that automatic checks are still retrying", () => {
    const baseInput = {
      searchId: "search-1",
      to: "player@example.com",
      kind: "daily" as const,
      targetDate: "2026-07-12",
      startTime: "13:40",
      endTime: "16:00",
      players: 3,
      checkedAt: new Date("2026-07-12T12:15:00.000Z")
    };
    const html = renderSearchStatusHtml({
      ...baseInput,
      courses: [
        {
          courseId: "pequabuck",
          courseName: "Pequabuck Golf Club",
          outcome: "NEEDS_ADAPTER",
          availableMatches: 0,
          supportStatus: "IN_OPERATOR_QUEUE",
          firstTimeLookup: true
        }
      ]
    });

    expect(html).toContain("WE’RE CHECKING ON IT");
    expect(html).toContain("We’ll check again automatically. You don’t need to do anything.");
    expect(html).toContain("We couldn’t confirm openings on our last check.");
    expect(html).not.toMatch(/operator|engineering|adapter|coverage queue/i);
  });

  it("treats an incomplete provider check as a retrying golfer-facing status", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-fetch-failed",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-07-26",
      startTime: "09:00",
      endTime: "13:00",
      players: 2,
      checkedAt: new Date("2026-07-23T14:15:00.000Z"),
      courses: [
        {
          courseId: "windham",
          courseName: "Windham Golf Course",
          outcome: "FETCH_FAILED",
          availableMatches: 0,
          bookingUrl: "https://course.example/book"
        }
      ]
    });

    expect(html).toContain("WE’RE CHECKING ON IT");
    expect(html).toContain("Your alert is still active");
    expect(html).toContain("Open official booking page");
  });

  it.each([false, true])(
    "presents pending setup without claiming every course was checked (mixed: %s)",
    (includeConfirmedCourse) => {
      const html = renderSearchStatusHtml({
        searchId: "search-reader-pending",
        to: "player@example.com",
        kind: "setup",
        targetDate: "2026-07-26",
        startTime: "09:00",
        endTime: "13:00",
        players: 2,
        checkedAt: new Date("2026-07-23T14:15:00.000Z"),
        courses: [
          {
            courseId: "oxford-greens",
            courseName: "The Golf Club at Oxford Greens",
            outcome: "CHECK_PENDING",
            availableMatches: 0,
            bookingUrl: "https://course.example/book"
          },
          ...(includeConfirmedCourse
            ? [{
                courseId: "confirmed-course",
                courseName: "Confirmed Golf Course",
                outcome: "NO_MATCH" as const,
                availableMatches: 0
              }]
            : [])
        ]
      });

      expect(html).toContain("GETTING STARTED");
      expect(html).toContain("We’re checking this course for you");
      expect(html).toContain("We haven’t confirmed any openings here yet.");
      expect(html).toContain("Each course below has its own latest update and next step");
      expect(html).not.toContain("We checked every selected course");
      expect(html).not.toContain("fresh public-page check is in progress");
      expect(html).not.toContain("WE’RE CHECKING ON IT");
      expect(html).not.toContain("automatic alerts are unavailable");
    }
  );

  it.each([GROUP_SIZE_UNAVAILABLE, ONLINE_BOOKING_PAUSED, "unknown internal provider detail"])(
    "only shows approved booking notices for pending courses with an older review (%s)",
    (message) => {
      const html = renderSearchStatusHtml({
        searchId: "test-booking-notice", to: "player@example.com", kind: "setup",
        targetDate: "2026-07-26", startTime: "09:00", endTime: "13:00", players: 2,
        checkedAt: new Date("2026-07-23T14:15:00.000Z"),
        courses: [{ courseId: "test", courseName: "Public Course", availableMatches: 0,
          outcome: "CHECK_PENDING", message, supportStatus: "NEEDS_HUMAN_REVIEW",
          bookingUrl: "https://course.example/book" }]
      });
      if (message.startsWith("unknown")) expect(html).not.toContain(message);
      else expect(html).toContain(message);
    }
  );

  it("keeps the confirmed setup introduction when no course result is pending", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-confirmed",
      to: "player@example.com",
      kind: "setup",
      targetDate: "2026-07-26",
      startTime: "09:00",
      endTime: "13:00",
      players: 2,
      checkedAt: new Date("2026-07-23T14:15:00.000Z"),
      courses: [{
        courseId: "confirmed-course",
        courseName: "Confirmed Golf Course",
        outcome: "NO_MATCH",
        availableMatches: 0
      }]
    });

    expect(html).toContain("No action needed. We’ll keep looking and email you when we find a match.");
    expect(html).not.toContain("GETTING STARTED");
  });

  it("uses the Figma shell, alternating course imagery, and availability-first order", () => {
    const html = renderSearchStatusHtml({
      searchId: "search-figma",
      to: "player@example.com",
      kind: "daily",
      targetDate: "2026-07-18",
      startTime: "07:30",
      endTime: "09:00",
      players: 2,
      requestedLayoutHoles: 18,
      checkedAt: new Date("2026-07-15T12:15:00.000Z"),
      courses: [
        {
          courseId: "pinebrook",
          courseName: "Pinebrook Golf Club",
          rank: 1,
          courseAddress: "1 Pine Road, Glastonbury, CT 06033, USA",
          timeZone: "America/New_York",
          isPublic: true,
          rating: 4.1,
          ratingObservedAt: "2026-07-20T12:00:00.000Z",
          distanceMeters: 2092,
          layoutHoleCounts: [18],
          priceEstimate: {
            currency: "USD",
            observedAt: "2026-07-22T12:00:00.000Z",
            eighteenHoles: {
              minPriceCents: 5800,
              maxPriceCents: 6200,
              sampleSize: 3,
              observedAt: "2026-07-22T12:00:00.000Z"
            }
          },
          courseGuideUrl: "/courses/pinebrook-golf-club-glastonbury-ct",
          outcome: "MATCH_FOUND",
          availableMatches: 3,
          bookingUrl: "https://example.com/pinebrook",
          matchingTimes: [
            {
              startsAt: "2026-07-18T07:40:00-04:00",
              availableSpots: 4,
              priceCents: 5800,
              holes: 18,
              isNew: true
            },
            {
              startsAt: "2026-07-18T08:10:00-04:00",
              availableSpots: 3,
              priceCents: 6200,
              holes: 18,
              isNew: false
            },
            {
              startsAt: "2026-07-18T08:20:00-04:00",
              availableSpots: 4,
              priceCents: 6200,
              holes: 18,
              isNew: false
            }
          ]
        },
        {
          courseId: "ridgecrest",
          courseName: "Ridgecrest Golf Course",
          rank: 2,
          courseAddress: "2 Ridge Road, Orange, CT 06477",
          timeZone: "America/New_York",
          isPublic: true,
          rating: 4.4,
          ratingObservedAt: "2026-07-20T12:00:00.000Z",
          bookableHoleCounts: [18],
          bookableHoleCountsObservedAt: "2026-07-21T12:00:00.000Z",
          priceEstimate: {
            currency: "USD",
            observedAt: "2026-07-22T12:00:00.000Z",
            eighteenHoles: {
              minPriceCents: 8500,
              maxPriceCents: 9800,
              sampleSize: 3,
              observedAt: "2026-07-22T12:00:00.000Z"
            }
          },
          courseGuideUrl: "/courses/ridgecrest-golf-course-orange-ct",
          outcome: "NO_MATCH",
          availableMatches: 0,
          availability: { visibleSlotCount: 0, playerEligibleSlotCount: 0 }
        }
      ],
      assetBaseUrl: "https://assets.example.com",
      stopUrls: {
        booked: "https://teetimespot.com/alerts/stop?token=booked-signed",
        cancelled: "https://teetimespot.com/alerts/stop?token=cancelled-signed"
      }
    });

    expect(html).toContain('width="680"');
    expect(html).toContain("background:#f4efe5");
    expect(html).toContain("background:#14231d");
    expect(html).toContain("background:#e28a2f");
    expect(html).toContain("MORNING UPDATE");
    expect(html).toContain("https://assets.example.com/email/course-card-1.png");
    expect(html).toContain("https://assets.example.com/email/course-card-2.png");
    expect(html).toContain("Glastonbury, CT");
    expect(html).toContain("Orange, CT");
    expect(html).toContain("Public · 4.1 rating");
    expect(html).toContain("1.3 mi");
    expect(html).toContain(
      'href="https://teetimespot.com/courses/pinebrook-golf-club-glastonbury-ct"'
    );
    expect(html).toContain("Public · 4.4 rating");
    expect(html).toContain("18H booking option");
    expect(html).toContain("$85–$98 last observed Jul 22, 2026");
    expect(html).toContain(
      'href="https://teetimespot.com/courses/ridgecrest-golf-course-orange-ct"'
    );
    expect(html).toContain("Course Guide");
    expect(html).toContain(">NEW</span>");
    expect(html).toContain("7:40 AM");
    expect(html).toContain("8:10 AM");
    expect(html).toContain("8:20 AM");
    expect(html).not.toContain("time slots available");
    expect(html).toContain(
      'bgcolor="#14231d" style="background:#14231d;border:1px solid #1f7a4d'
    );
    expect(html).toContain(
      'bgcolor="#eaf3ee" style="background:#eaf3ee;border:1px solid #c8e6d2'
    );
    expect(html).toContain("$58&ndash;$62");
    expect(html).toContain("18 holes");
    expect(html.indexOf("AVAILABLE NOW")).toBeLessThan(
      html.indexOf("What we're watching for you")
    );
    expect(html).toContain(
      'href="https://teetimespot.com/alerts/stop?token=cancelled-signed"'
    );
  });
});

describe("search status snapshots", () => {
  it("reports only courses whose meaningful state changed", () => {
    const current = buildSearchStatusSnapshot(courses);
    const previous = current.map((course) =>
      course.courseId === "course-1" ? { ...course, state: "MATCH_FOUND" } : course
    );

    expect(getChangedCourseNames(current, previous)).toEqual(["Richter Park Golf Course"]);
    expect(getChangedCourseNames(current, current)).toEqual([]);
  });

  it("treats a newly clarified account-access mode as a meaningful change", () => {
    const generic = buildSearchStatusSnapshot([
      {
        courseId: "course-access",
        courseName: "Public Resort Golf Course",
        outcome: "BLOCKED_AUTH",
        availableMatches: 0,
        automationReason: "ACCOUNT_REQUIRED",
        bookingMethod: "PUBLIC_ONLINE",
        bookingAccessMode: "ACCOUNT_REQUIRED"
      }
    ]);
    const staffProvisioned = buildSearchStatusSnapshot([
      {
        courseId: "course-access",
        courseName: "Public Resort Golf Course",
        outcome: "BLOCKED_AUTH",
        availableMatches: 0,
        automationReason: "ACCOUNT_REQUIRED",
        bookingMethod: "PUBLIC_ONLINE",
        bookingAccessMode: "ACCOUNT_STAFF_PROVISIONED"
      }
    ]);

    expect(getChangedCourseNames(staffProvisioned, generic)).toEqual([
      "Public Resort Golf Course"
    ]);
  });
});

describe("summarizeSearchStatusAvailability", () => {
  it("distinguishes outside-window times from dates or player counts we cannot use", () => {
    expect(
      summarizeSearchStatusAvailability(
        {
          date: "2026-07-11",
          startTime: "07:30",
          endTime: "09:00",
          players: 2
        },
        [
          { startsAt: "2026-07-10T08:00", availableSpots: 4 },
          { startsAt: "2026-07-11T07:10", availableSpots: 2 },
          { startsAt: "2026-07-11T08:20", availableSpots: 1 },
          { startsAt: "2026-07-11T10:40", availableSpots: 4 }
        ]
      )
    ).toEqual({
      visibleSlotCount: 3,
      playerEligibleSlotCount: 2,
      closestBefore: "2026-07-11T07:10",
      closestAfter: "2026-07-11T10:40"
    });
  });
});
