import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import CourseProfilePage, { generateMetadata } from "./[slug]/page";
import CourseDirectory from "./page";

vi.mock("@/lib/prisma", () => ({ prisma: { course: { count: vi.fn().mockResolvedValue(5) } } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/course-profiles/history", () => ({
  getCourseHistory: async () => ({ status: "insufficient" })
}));
vi.mock("@/lib/course-profiles/service", () => ({
  getPublishedCourseProfile: async (slug: string) => ({ profile: profile(slug) }),
  getRelatedSupportedCourses: async () => [],
  listPublishedCourseAlertProfiles: async () => [profile("allowed")],
  listPublishedDirectCourseProfiles: async () => [profile("walk-in")]
}));

function profile(slug: string) {
  const supported = slug === "allowed";
  const online = supported || slug === "online";
  return {
    canonicalSlug: slug, sources: [], notableFacts: [], courseType: "OTHER_PUBLIC",
    updatedAt: new Date("2026-11-01"), accessSummary: "Open to the public.",
    course: {
      name: supported ? "Lake Golf Course" : "Park Golf Course", city: "Somers", stateCode: "CT",
      website: "https://example.org", isPublic: true, layoutHoleCounts: [], bookingFacts: [],
      automationEligibility: supported ? "ALLOWED" : "BLOCKED",
      automationReason: online ? "NONE" : "NO_ONLINE_BOOKING",
      bookingAccessMode: online ? "PUBLIC_SIGNED_OUT" : "WALK_IN",
      bookingWindowDaysAhead: online ? 7 : null,
      detectedBookingUrl: online ? "https://example.org/times" : null
    }
  };
}

const props = (slug: string) => ({ params: Promise.resolve({ slug }) });

describe("public course directory and guides", () => {
  it("matches the directory, search preview, heading and structured data", async () => {
    const directory = renderToStaticMarkup(await CourseDirectory());
    expect(directory).toContain("Park Golf Course Guide");
    expect(directory).toContain("Lake Golf Course tee time alerts");
    expect(directory).not.toContain("Course Course Guide");
    const metadata = await generateMetadata(props("walk-in"));
    expect(metadata.title).toBe("Park Golf Course Guide in Somers, CT");
    const html = renderToStaticMarkup(await CourseProfilePage(props("walk-in")));
    expect(html).toContain("<h1>Park Golf Course Guide</h1>");
    expect(html).toContain('"name":"Park Golf Course Guide"');
    expect(html).toContain("Check in at the course in person");
    expect(html).not.toMatch(/official booking page|sends an alert|releases public tee times|Openings may still be available/i);
  });

  it("keeps the booking link and release window for direct online play without promising alerts", async () => {
    const html = renderToStaticMarkup(await CourseProfilePage(props("online")));
    expect(html).toContain("Alerts unavailable");
    expect(html).toContain('href="https://example.org/times"');
    expect(html).toContain("7-day booking window");
    expect(html).not.toMatch(/Create an alert here|sends an alert/);
  });

  it("keeps the sign-up action and the booking link on monitored courses", async () => {
    const html = renderToStaticMarkup(await CourseProfilePage(props("allowed")));
    expect(html).toContain("Create an alert here");
    expect(html).toContain("Tee Time Spot sends an alert");
    expect(html).toContain('href="https://example.org/times"');
    expect(html).not.toContain("Alerts unavailable");
  });
});
