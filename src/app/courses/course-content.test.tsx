import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import CourseProfilePage, { generateMetadata } from "./[slug]/page";
import { getPublishedCourseProfile } from "@/lib/course-profiles/service";

vi.mock("@/components/course-profile-actions", () => ({ CourseProfileActions: () => null }));
vi.mock("@/lib/course-profiles/history", () => ({ getCourseHistory: async () => ({ status: "sparse" }) }));
vi.mock("@/lib/course-profiles/service", () => ({
  getPublishedCourseProfile: vi.fn(),
  getRelatedSupportedCourses: async () => [],
  PUBLIC_COURSE_PROFILE_STATUSES: ["PUBLISHED", "STALE"]
}));

it.each([
  ["widow-s-walk-golf-course-scituate-ma", "cart fees"],
  ["the-bay-pointe-club-buzzards-bay-ma", "hilliest"],
  ["kings-way-golf-course-yarmouth-port-ma", "rental sets"],
  ["quaboag-valley-golf-course-monson-ma", "Route 32"],
  ["chicopee-country-club-chicopee-ma", "par-71"],
  ["waubeeka-williamstown-ma", "holidays"],
  ["the-snake-golf-course-scottsdale-az", "40-yard putting hole"]
])("shows the sourced answer and matching search preview for %s", async (slug, detail) => {
  const date = new Date("2026-12-16");
  const profile = {
    canonicalSlug: slug, sources: [], notableFacts: [], updatedAt: date, profileVerifiedAt: date,
    course: {
      id: slug, name: "Test Club", city: "Town", stateCode: slug.endsWith("-ma") ? "MA" : "AZ",
      isPublic: true, automationEligibility: "ALLOWED", layoutHoleCounts: [], bookingWindowDaysAhead: null, bookingFacts: []
    }
  };
  vi.mocked(getPublishedCourseProfile).mockResolvedValue({ profile } as never);
  const props = { params: Promise.resolve({ slug }) };
  const metadata = await generateMetadata(props);
  const html = renderToStaticMarkup(await CourseProfilePage(props));
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector(".knowledge-lede")?.textContent).toEqual(metadata.description);
  expect(metadata.description?.length).toBeLessThanOrEqual(160);
  expect(doc.querySelector(".knowledge-faq-list p")?.textContent).toContain(detail);
  expect(doc.querySelector(".knowledge-faq-list a")?.getAttribute("href")).toMatch(/^https:\/\//);
  expect(doc.querySelector('script[type="application/ld+json"]')?.textContent).toContain(detail);
  profile.course.automationEligibility = "UNSUPPORTED";
  expect((await generateMetadata(props)).description).not.toMatch(/alert/i);
});

it.each([true, false])("matches course answers and structured data when evidence is available: %s", async known => {
  const date = new Date("2026-12-10T12:00:00Z");
  vi.mocked(getPublishedCourseProfile).mockResolvedValueOnce({
    profile: {
      canonicalSlug: "sample-ma", accessSummary: known ? "Open to visitors." : null,
      updatedAt: date, profileVerifiedAt: date, sources: [], notableFacts: [],
      course: {
        id: "sample", name: "Sample Golf", stateCode: "MA", city: "Springfield", isPublic: true,
        automationEligibility: "ALLOWED", layoutHoleCounts: [18], bookingWindowCheckedAt: known ? date : null,
        bookingWindowDaysAhead: known ? 8 : null, bookingReleaseTimeLocal: known ? "06:00" : null,
        bookingFacts: known ? [{ holes: 18, minPriceCents: 4000, maxPriceCents: 6500,
          priceObservedAt: date, priceSampleSize: 8, bookableObservedAt: date }] : []
      }
    }
  } as never);
  const html = renderToStaticMarkup(await CourseProfilePage({ params: Promise.resolve({ slug: "sample-ma" }) }));
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector(".course-history")?.textContent).toContain("Too few recent observations");
  expect(doc.querySelector('a[href="/locations/massachusetts"]')?.textContent).toBe("Massachusetts");
  const questions = JSON.parse(doc.querySelector('script[type="application/ld+json"]')!.textContent!)["@graph"]
    .find((entry: { "@type": string }) => entry["@type"] === "FAQPage").mainEntity;
  const answers = Array.from(doc.querySelectorAll(".knowledge-faq-list p"), p => p.textContent);
  expect(questions.map((q: { acceptedAnswer: { text: string } }) => q.acceptedAnswer.text)).toEqual(answers);
  if (known) {
    expect(answers).toContain("Open to visitors.");
    expect(answers.join(" ")).toContain("Friday, 8 days before your round at 6:00 a.m.");
    expect(answers.join(" ")).toContain("$40–$65 on Dec 10, 2026");
  } else {
    expect(answers.join(" ")).toContain("haven’t confirmed");
    expect(answers.join(" ")).not.toMatch(/Saturday|\$/);
    expect(html).not.toContain("Booking details reviewed");
  }
});
