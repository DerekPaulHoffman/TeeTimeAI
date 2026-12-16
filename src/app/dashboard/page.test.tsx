import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FeedbackWidget } from "@/components/feedback-widget";
import { listTeeSearchesForUser } from "@/lib/searches/service";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";
import DashboardPage from "./page";

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "fixture-owner" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/auth/current-user", () => ({ getRequiredAppUser: async () => ({ id: "fixture-owner" }) }));
vi.mock("@/lib/env", () => ({ hasClerkConfig: () => true, hasDatabaseConfig: () => true }));
vi.mock("@/lib/searches/service", () => ({ listTeeSearchesForUser: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  course: { findMany: vi.fn() },
  searchEmailDelivery: { groupBy: async () => [] },
  teeSearch: { findMany: async () => [] }
} }));
vi.mock("@/lib/places/google", () => ({ getGooglePlacePhoto: async () => ({
  photoReference: "fixture-photo",
  authorAttributions: [{ displayName: "Venue photography" }]
}) }));

const now = new Date("2026-10-09T18:56:00Z");
const observedAt = new Date("2026-10-09T18:55:00Z");

function fixture(mode: "SIMULATOR" | "GOLF", name: string) {
  const course = {
    id: name, name, address: "100 Fairway Drive, Trumbull, CT, USA",
    timeZone: "America/New_York", googlePlaceId: name, isManual: false,
    isPublic: true, createdAt: observedAt, website: "https://official.example/",
    detectedBookingUrl: "https://official.example/booking", detectedPlatform: "UNKNOWN",
    automationEligibility: "ALLOWED", automationReason: "NONE", bookingMethod: "ONLINE",
    bookingFacts: null, providerMetadata: null, layoutHoleCounts: [18],
    rating: 4.5, monitoringStatus: null, supportIncident: null, profile: null
  };
  const offering = {
    id: `${name}-simulator`, kind: "SIMULATOR", active: true, publicAccessStatus: "PUBLIC",
    bookingUrl: "https://official.example/booking", evidenceUrl: "https://official.example/rentals",
    verifiedAt: observedAt, providerFamilyKey: "TEST", providerMetadata: {}, maxPartySize: 4,
    supportedDurationsMinutes: [60], bookingWindowDaysAhead: null, bookingReleaseTimeLocal: null,
    monitoringMode: "AUTOMATIC", automationEligibility: "ALLOWED", monitoringState: "HEALTHY",
    monitoringVerifiedAt: observedAt, lastFailureAt: null, observationToken: null
  };
  const fingerprint = getSimulatorOfferingSourceFingerprint(offering);
  const matches = Array.from({ length: 7 }, (_, index) => ({
    id: `${name}-match-${index}`, courseId: name, course, offering, offeringId: offering.id,
    offeringSourceFingerprint: fingerprint, startsAt: new Date(`2026-10-10T${15 + index}:00:00Z`),
    endsAt: new Date(`2026-10-10T${16 + index}:00:00Z`), lastConfirmedAt: observedAt,
    availabilityStatus: "AVAILABLE", alertStatus: "SENT", availableSpots: 4, holes: 18,
    bookingUrl: offering.bookingUrl
  }));
  return {
    id: name, mode, status: "ACTIVE", date: new Date("2026-10-10T12:00:00Z"),
    startTime: "09:00", endTime: "18:00", userTimeZone: "America/New_York", players: 4,
    user: { email: "golfer@example.com" }, additionalEmails: ["friend@example.com"],
    alertEmail: null, alertGeneration: 1, requestedLayoutHoles: null, cadenceMinutes: 5,
    checkStatus: "WAITING", scheduleVersion: 1, lastCheckedAt: observedAt,
    nextCheckAt: new Date("2026-10-09T19:00:00Z"), createdAt: observedAt,
    preferences: [{ id: `${name}-preference`, courseId: name, rank: 1, course, offering: mode === "SIMULATOR" ? offering : null }],
    probes: [{ courseId: name, offeringId: offering.id, outcome: mode === "SIMULATOR" ? "MATCH_FOUND" : "NO_MATCH",
      observedAt, rawSummary: { mode, sourceFingerprint: fingerprint, providerObservedAt: observedAt.toISOString() } }],
    matches: mode === "SIMULATOR" ? matches : []
  };
}

describe("dashboard course and simulator presentation", () => {
  it.each(["GOLF", "SIMULATOR"] as const)("switches results without splitting the %s alert or editing just one day", async mode => {
    const first = { ...fixture(mode, "Fairway"), alertGroupId: "one-group" };
    const second = { ...first, id: "next", date: new Date("2026-10-17T00:00:00Z"), matches: [] };
    vi.mocked(listTeeSearchesForUser).mockResolvedValue([second, first] as never);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { container } = render(await DashboardPage());
      const screen = within(container);
      expect(container.querySelectorAll(".dashboard-row")).toHaveLength(1);
      expect(container.textContent).toContain("1/5");
      expect(container.querySelector(".dashboard-settings")?.textContent).toContain("Sat, Oct 10");
      fireEvent.click(screen.getByRole("button", { name: "Sat, Oct 17" }));
      expect(container.querySelector(".dashboard-settings")?.textContent).toContain("Sat, Oct 17");
      expect(container.querySelectorAll(".known-tee-time")).toHaveLength(0);
      fireEvent.click(container.querySelector("summary")!);
      fireEvent.click(screen.getByText("Edit"));
      expect(screen.getByRole("button", { name: "2 dates" })).toBeTruthy();
      fireEvent.click(screen.getByText("Save"));
      expect(fetchMock.mock.calls[0][0]).toBe("/api/searches/next");
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
        date: "2026-10-10", dates: ["2026-10-10", "2026-10-17"],
      });
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });
  it("shows both courses in a saved Knolls card without silently adding Glen to the alert", async () => {
    const { prisma } = await import("@/lib/prisma");
    const search = fixture("GOLF", "knolls");
    const scope = { rootCourseId: "knolls", courseIds: ["knolls", "glen"] };
    const primary = { ...search.preferences[0].course, bookingMetadata: { sharedFacility: scope }, layoutHolesVerifiedAt: observedAt };
    search.preferences[0].course = primary;
    const child = { ...primary, id: "glen", name: "Tashua Glen", googlePlaceId: null, layoutHoleCounts: [9] };
    vi.mocked(prisma.course.findMany).mockResolvedValue([primary, child] as never);
    vi.mocked(listTeeSearchesForUser).mockResolvedValue([search] as unknown as Awaited<ReturnType<typeof listTeeSearchesForUser>>);
    const dom = document.createElement("div");
    dom.innerHTML = renderToStaticMarkup(await DashboardPage());
    expect(dom.querySelectorAll(".facility-course-row")).toHaveLength(2);
    expect(dom.querySelector('[aria-label="Tashua Glen"]')?.textContent).toContain("Not included in this alert");
    expect(dom.querySelectorAll(".facility-course-action button")).toHaveLength(2);
    expect(search.preferences).toHaveLength(1);
  });
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it.each(["GOLF", "SIMULATOR"] as const)("preserves the saved calendar day at UTC midnight for %s", async (mode) => {
    const search = fixture(mode, "Calendar Test");
    search.date = new Date("2026-10-10T00:00:00.000Z");
    search.userTimeZone = "America/Phoenix";
    vi.mocked(listTeeSearchesForUser).mockResolvedValue([search] as unknown as Awaited<ReturnType<typeof listTeeSearchesForUser>>);
    const dom = document.createElement("div");
    dom.innerHTML = renderToStaticMarkup(await DashboardPage());
    expect(dom.querySelector(".dashboard-settings")?.textContent).toContain("Sat, Oct 10");
  });

  it("labels a simulator's end-of-date midnight as 12:00 AM", async () => {
    const search = fixture("SIMULATOR", "Midnight Simulator");
    search.endTime = "24:00";
    vi.mocked(listTeeSearchesForUser).mockResolvedValue([search] as unknown as Awaited<ReturnType<typeof listTeeSearchesForUser>>);
    expect(renderToStaticMarkup(await DashboardPage())).toContain("9:00 AM–12:00 AM");
  });

  it("renders real session links in a spaced list, with shared settings and venue actions", async () => {
    const pending = fixture("SIMULATOR", "Two Roads Golf Club");
    pending.matches = [];
    pending.probes[0].outcome = "NEEDS_ADAPTER";
    pending.preferences[0].offering!.monitoringState = "VERIFYING";
    const searches = [fixture("SIMULATOR", "One Golf Haven"), pending, fixture("GOLF", "Fairway Golf Club")];
    vi.mocked(listTeeSearchesForUser).mockResolvedValue(searches as unknown as Awaited<ReturnType<typeof listTeeSearchesForUser>>);
    const html = renderToStaticMarkup(await DashboardPage());
    const dom = document.createElement("div");
    dom.innerHTML = html;
    expect(dom.querySelectorAll(".dashboard-settings")).toHaveLength(3);
    expect(dom.querySelectorAll(".dashboard-settings span")).toHaveLength(9);
    expect(dom.querySelectorAll(".dashboard-alert-accordion[open]")).toHaveLength(0);
    expect(dom.querySelectorAll(".known-tee-time-list .known-tee-time")).toHaveLength(7);
    expect(dom.querySelector(".known-tee-time")?.textContent).toBe("11:00 AM");
    expect(dom.querySelectorAll(".dashboard-row > .dashboard-matching-times .known-tee-time")).toHaveLength(7);
    expect(dom.querySelectorAll(".dashboard-alert-body .known-tee-time")).toHaveLength(0);
    expect(dom.querySelector(".known-tee-time")?.getAttribute("aria-label")).toContain("official booking page");
    expect(dom.querySelector(".known-tee-time")?.getAttribute("href")).toBe("https://official.example/booking");
    expect(dom.querySelectorAll(".watch-course-row .watch-course-links")).toHaveLength(3);
    expect(html).toContain("Adding alert support");
    expect(dom.querySelector(".dashboard-booking-note")?.textContent).toBe("Availability can change. You book direct.");
    expect(html).toContain("+1 more");

    if (process.env.DASHBOARD_VISUAL_FIXTURE) {
      const output = path.resolve(process.env.DASHBOARD_VISUAL_FIXTURE);
      mkdirSync(path.dirname(output), { recursive: true });
      writeFileSync(output, html + renderToStaticMarkup(<FeedbackWidget />));
    }
  });

  it("keeps an empty simulator check honest and uses the photo fallback", async () => {
    const search = fixture("SIMULATOR", "Pending Venue");
    search.matches = [];
    search.probes = [];
    search.preferences[0].course.isManual = true;
    vi.mocked(listTeeSearchesForUser).mockResolvedValue([search] as unknown as Awaited<ReturnType<typeof listTeeSearchesForUser>>);
    const html = renderToStaticMarkup(await DashboardPage());
    expect(html).toContain("Simulator check pending");
    expect(html).toContain("dashboard-course-image-empty");
    expect(html).not.toContain('aria-label="Matching simulator sessions"');
  });

  it("shows a saved verified simulator opening without an availability check", async () => {
    const search = fixture("SIMULATOR", "Verified Booking Window");
    const opensAt = new Date("2026-10-10T11:00:00Z");
    const projected = { ...search, probes: [], matches: [], lastCheckedAt: null,
      preferences: search.preferences.map(preference => ({ ...preference, setupDeadlineAt: now, setupBookingOpensAt: opensAt })) };
    vi.mocked(listTeeSearchesForUser).mockResolvedValue([projected] as unknown as Awaited<ReturnType<typeof listTeeSearchesForUser>>);
    const dom = document.createElement("div");
    dom.innerHTML = renderToStaticMarkup(await DashboardPage());
    expect(dom.querySelector(".dashboard-alert-summary-copy")?.textContent).toContain("The public booking window has not opened yet.");
    expect(dom.querySelector(".watch-course-availability")?.textContent).toContain("The public booking window has not opened yet.");
    expect(dom.querySelector('a[href="https://official.example/booking"]')).not.toBeNull();

    vi.setSystemTime(opensAt);
    dom.innerHTML = renderToStaticMarkup(await DashboardPage());
    expect(dom.querySelector(".dashboard-alert-summary-copy")?.textContent).toContain("Automatic availability not confirmed");
  });

  it("shows golf matches outside the management accordion with search-style labels", async () => {
    const search = { ...fixture("GOLF", "Golf Matches"), matches: fixture("SIMULATOR", "Golf Matches").matches.map(match => ({ ...match, offeringId: null, offering: null })) };
    vi.mocked(listTeeSearchesForUser).mockResolvedValue([search] as unknown as Awaited<ReturnType<typeof listTeeSearchesForUser>>);
    const dom = document.createElement("div");
    dom.innerHTML = renderToStaticMarkup(await DashboardPage());
    expect(dom.querySelectorAll('.dashboard-row > [aria-label="Matching tee times"] .known-tee-time')).toHaveLength(7);
    expect(dom.querySelector(".known-tee-time")?.textContent).toBe("11:00 AM");
    expect(dom.querySelector(".known-tee-time")?.getAttribute("aria-label")).toContain("4 spots, 18 holes");
    expect(dom.querySelector(".dashboard-alert-accordion")?.hasAttribute("open")).toBe(false);
  });

  it("shows a terminal course investigation without promising retries or ending the saved alert", async () => {
    const search = fixture("GOLF", "Unconfirmed Public Course");
    search.probes = [];
    const projected = { ...search, preferences: search.preferences.map(preference => ({ ...preference,
      discoveryStatus: { state: "TERMINAL_FAILURE", completedAt: observedAt } })) };
    vi.mocked(listTeeSearchesForUser).mockResolvedValue([projected] as unknown as Awaited<ReturnType<typeof listTeeSearchesForUser>>);
    const dom = document.createElement("div");
    dom.innerHTML = renderToStaticMarkup(await DashboardPage());
    expect(dom.querySelector(".dashboard-alert-summary-copy")?.textContent).toContain("Automatic availability not confirmed");
    expect(dom.querySelector(".watch-course-availability")?.textContent).toContain("We couldn't confirm automatic checks");
    expect(dom.querySelector(".watch-course-availability")?.textContent).toContain("Your alert remains active");
    expect(dom.querySelector(".status-pill.active")?.textContent).toBe("Active");
    expect(dom.querySelector('a[href="https://official.example/booking"]')).not.toBeNull();
    expect(dom.textContent).not.toMatch(/still retrying|keeps trying|No public times listed|No matching times for your request/);
    expect(dom.querySelector('.dashboard-alert-accordion button')).not.toBeNull();
  });

  it("shows the same honest terminal state on the current simulator offering without claiming no sessions", async () => {
    const search = fixture("SIMULATOR", "Unconfirmed Simulator");
    search.matches = [];
    search.probes = [];
    const projected = { ...search, preferences: search.preferences.map(preference => ({ ...preference,
      discoveryStatus: { state: "TERMINAL_FAILURE", completedAt: observedAt } })) };
    vi.mocked(listTeeSearchesForUser).mockResolvedValue([projected] as unknown as Awaited<ReturnType<typeof listTeeSearchesForUser>>);
    const dom = document.createElement("div");
    dom.innerHTML = renderToStaticMarkup(await DashboardPage());
    expect(dom.querySelector(".dashboard-alert-summary-copy")?.textContent).toContain("Automatic availability not confirmed");
    expect(dom.querySelector(".watch-course-availability")?.textContent).toContain("Your alert remains active");
    expect(dom.querySelector(".watch-course-availability")?.textContent).toContain("official site");
    expect(dom.textContent).not.toMatch(/Simulator check pending|will retry|No matching sessions/);
    expect(dom.querySelector('a[href="https://official.example/booking"]')).not.toBeNull();
  });

  it("renders a clear deadline result in outdoor and simulator alerts even if no worker started", async () => {
    vi.setSystemTime(new Date(now.getTime() - 20 * 60_000));
    const searches = [fixture("GOLF", "Unverified Course"), fixture("SIMULATOR", "Unverified Venue")].map(search => ({
      ...search, availabilityObservedAt: now, lastCheckedAt: null, matches: [], probes: [], preferences: search.preferences.map(preference => ({
        ...preference, setupDeadlineAt: now,
      })),
    }));
    vi.mocked(listTeeSearchesForUser).mockResolvedValue(searches as unknown as Awaited<ReturnType<typeof listTeeSearchesForUser>>);
    const html = renderToStaticMarkup(await DashboardPage());
    const dom = document.createElement("div");
    dom.innerHTML = html;
    for (const row of dom.querySelectorAll(".dashboard-row")) {
      expect(row.querySelector(".dashboard-alert-summary-copy")?.textContent).toContain("Automatic availability not confirmed");
      expect(row.querySelector(".dashboard-alert-summary-checked")?.textContent).toBe("No completed check");
      expect(row.querySelector('a[href="https://official.example/booking"]')).not.toBeNull();
    }
    expect(dom.querySelectorAll(".dashboard-row")).toHaveLength(2);
    expect(dom.textContent).not.toMatch(/check pending|pending initial check|will retry/i);
    if (process.env.DASHBOARD_FINALITY_FIXTURE) {
      writeFileSync(path.resolve(process.env.DASHBOARD_FINALITY_FIXTURE), html);
    }
  });
});
