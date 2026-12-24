import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import CourseProfilePage, { generateMetadata } from "./[slug]/page";
import { getPublishedCourseProfile } from "@/lib/course-profiles/service";
import { prisma } from "@/lib/prisma";

vi.mock("@/lib/prisma", () => ({ prisma: { course: { count: vi.fn().mockResolvedValue(5) } } }));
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

it.each([
  ["quaboag-valley-golf-course-monson-ma", "clubhouse serves lunch", true],
  ["waverly-oaks-golf-club-plymouth-ma", "eight or more", true],
  ["carl-dickman-par-3-golf-course-fairfield-ct", "nonplayers", true],
  ["pomperaug-golf-course-southbury-ct", "red, yellow", true],
  ["timberlin-golf-course-berlin-ct", "nonresident", true],
  ["copper-hill-golf-club-east-granby-ct", "1 p.m.", true],
  ["shennecossett-golf-course-groton-ct", "Thames River", false],
  ["lyman-orchards-golf-club-middlefield-ct", "Apple Nine", true],
  ["kings-way-golf-course-yarmouth-port-ma", "prepaid", true],
  ["pequabuck-golf-club-terryville-ct", "all-visitor", false],
  ["the-bay-pointe-club-buzzards-bay-ma", "481 yards", true],
  ["agawam-municipal-golf-course-feeding-hills-ma", "four sets", true],
  ["wintonbury-hills-golf-course-bloomfield-ct", "left- and right-handed", true],
  ["tates-creek-golf-course-lexington-ky", "another pair", true],
  ["ridder-farm-golf-course-east-bridgewater-ma", "15 minutes", true],
  ["widow-s-walk-golf-course-scituate-ma", "golfing adult", true],
] as const)("publishes a sourced planning answer with the right coverage for %s", async (slug, detail, supported) => {
  const date = new Date("2026-12-10T12:00:00Z");
  const course = {
    id: slug, name: "Sample Golf", city: "Town", stateCode: slug.slice(-2).toUpperCase(), isPublic: true,
    automationEligibility: supported ? "ALLOWED" : "BLOCKED", bookingFacts: [], layoutHoleCounts: [],
    bookingWindowDaysAhead: 14, bookingReleaseTimeLocal: "00:00", bookingWindowCheckedAt: date
  };
  const profile = { canonicalSlug: slug, course, sources: [], notableFacts: [], updatedAt: date, profileVerifiedAt: date };
  vi.mocked(getPublishedCourseProfile).mockResolvedValue({ profile } as never);
  const props = { params: Promise.resolve({ slug }) };
  const meta = await generateMetadata(props);
  const html = renderToStaticMarkup(await CourseProfilePage(props));
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(meta.description?.length).toBeLessThanOrEqual(160);
  expect(doc.querySelector(".knowledge-lede")?.textContent).toBe(meta.description);
  const answer = Array.from(doc.querySelectorAll(".knowledge-faq-list p")).find(p => p.textContent.includes(detail));
  expect(answer?.nextElementSibling?.getAttribute("href")).toMatch(/^https:\/\//);
  const graph = JSON.parse(doc.querySelector('script[type="application/ld+json"]')!.textContent!)["@graph"];
  expect(graph).toContainEqual(expect.objectContaining({ "@type": "WebPage", dateModified: "2026-12-23T00:00:00.000Z" }));
  expect(JSON.stringify(graph.find((x: { "@type": string }) => x["@type"] === "FAQPage"))).toContain(detail);
  if (!supported) {
    expect(doc.querySelector(".eyebrow")?.textContent).toContain("Alerts unavailable");
    expect(meta.description).not.toMatch(/alert/i);
  }
  if (slug.startsWith("kings-way-") || slug.startsWith("wintonbury-")) {
    const days = slug.startsWith("kings-way-") ? 8 : 7;
    expect(html).toContain(`${days}-day booking window`);
    expect(html).not.toMatch(/14-day booking window|2 weeks earlier|12:00 a.m./);
    course.bookingWindowCheckedAt = new Date("2027-01-09");
    expect(renderToStaticMarkup(await CourseProfilePage(props))).toContain("14-day booking window");
  }
});

it.each([true, false])("matches course answers and structured data when evidence is available: %s", async known => {
  vi.mocked(prisma.course.count).mockResolvedValueOnce(known ? 5 : 4);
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
  const crumbs = Array.from(doc.querySelectorAll('nav[aria-label="Breadcrumb"] a'), a => a.getAttribute("href"));
  expect(crumbs).toEqual(["/", "/courses", "/locations/massachusetts", ...(known ? ["/locations/massachusetts/hampden-county"] : [])]);
  const breadcrumb = JSON.parse(doc.querySelector('script[type="application/ld+json"]')!.textContent!)["@graph"]
    .find((x: { "@type": string }) => x["@type"] === "BreadcrumbList");
  expect(breadcrumb.itemListElement).toEqual([...crumbs, "/courses/sample-ma"].map((url, index) =>
    expect.objectContaining({ position: index + 1, item: "https://teetimespot.com" + url })));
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
