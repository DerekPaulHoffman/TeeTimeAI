import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { readSearchPrefillFromUrl } from "@/lib/searches/search-prefill";
import LocationHubPage, { generateMetadata } from "./[...slug]/page";

vi.mock("@/lib/prisma", () => ({ prisma: { course: { findMany: vi.fn() } } }));

it("keeps New England course counts local and only links published state guides", async () => {
  const profiles = (state: string, count: number) => Array.from({ length: count }, (_, id) => ({
    id, name: "Course " + id, stateCode: state, bookingWindowDaysAhead: null,
    automationEligibility: "ALLOWED",
    profile: { canonicalSlug: `course-${id}-${state}`, profileVerifiedAt: null, updatedAt: new Date() }
  }));
  vi.mocked(prisma.course.findMany)
    .mockResolvedValueOnce([...profiles("ME", 4), ...profiles("NH", 2).map(c => ({ ...c, id: c.id + 4 }))] as never)
    .mockResolvedValueOnce(profiles("CT", 5) as never)
    .mockResolvedValueOnce(profiles("MA", 4) as never);
  const html = renderToStaticMarkup(await LocationHubPage({
    params: Promise.resolve({ slug: ["new-england"] })
  }));
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector('a[href="/locations/connecticut"]')).not.toBeNull();
  expect(doc.querySelector('a[href="/locations/massachusetts"]')).toBeNull();
  expect(doc.querySelectorAll(".location-course-list a")).toHaveLength(6);
  expect(doc.querySelector(".knowledge-pills")?.textContent).toContain("6 public courses covered");
});

it("links guide-only courses separately without advertising alerts or increasing coverage", async () => {
  const profiles = Array.from({ length: 6 }, (_, id) => ({
    id, name: "Course " + id, city: "Charleston", stateCode: "SC", bookingWindowDaysAhead: null,
    automationEligibility: id === 5 ? "UNSUPPORTED" : "ALLOWED",
    profile: { canonicalSlug: "course-" + id, profileVerifiedAt: null, updatedAt: new Date() }
  }));
  vi.mocked(prisma.course.findMany).mockResolvedValue(profiles as never);
  const props = { params: Promise.resolve({ slug: ["virginia-and-the-carolinas"] }) };
  const html = renderToStaticMarkup(await LocationHubPage(props));
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector('a[href="/courses/course-5"]')?.textContent).toContain("Guide only");
  expect(doc.querySelector('a[href="/courses/course-4"]')?.textContent).toContain("Alerts available");
  expect(doc.querySelectorAll(".location-course-list a")).toHaveLength(6);
  expect(doc.querySelector(".knowledge-pills")?.textContent).toContain("5 public courses covered");
  expect((await generateMetadata(props)).title).toContain("Free Alerts at 5 Courses");
});

it.each([["Phoenix", "arizona", "AZ"], ["Scottsdale", "arizona", "AZ"], ["Cincinnati", "ohio", "OH"]])(
  "links %s to its state and prefills both alert forms", async (city, state, stateCode) => {
    vi.mocked(prisma.course.findMany).mockResolvedValueOnce(Array.from({ length: 5 }, (_, id) => ({
      id, name: "Course " + id, city, stateCode, bookingWindowDaysAhead: null,
      profile: { canonicalSlug: "course-" + id, profileVerifiedAt: null, updatedAt: new Date() }
    })) as never);
    const html = renderToStaticMarkup(await LocationHubPage({
      params: Promise.resolve({ slug: [state, city.toLowerCase()] })
    }));
    expect(html).toContain(`href="/locations/${state}"`);
    expect(html).not.toContain("Connecticut");
    const links = [...html.matchAll(/href="\/search(.*?)"/g)];
    expect(links).toHaveLength(2);
    for (const link of links) expect(readSearchPrefillFromUrl(link[1])?.location).toBe(city + ", " + stateCode);
  }
);

it.each(["Hampden", "Plymouth", "Worcester"])("shows %s County under Massachusetts", async county => {
  vi.mocked(prisma.course.findMany).mockResolvedValueOnce(Array.from({ length: 5 }, (_, id) => ({
    id, name: "Course " + id, stateCode: "MA", bookingWindowDaysAhead: null,
    profile: { canonicalSlug: "course-" + id, profileVerifiedAt: null, updatedAt: new Date() }
  })) as never);
  const html = renderToStaticMarkup(await LocationHubPage({
    params: Promise.resolve({ slug: ["massachusetts", county.toLowerCase() + "-county"] })
  }));
  expect(vi.mocked(prisma.course.findMany)).toHaveBeenLastCalledWith(expect.objectContaining({
    where: expect.objectContaining({ stateCode: "MA", isPublic: true, automationEligibility: "ALLOWED",
      OR: expect.arrayContaining([{ county }]) })
  }));
  expect(html).toContain('href="/locations/massachusetts">Massachusetts');
  expect(html).toContain(county + " County, Massachusetts");
  expect(html).not.toContain("/locations/connecticut");
});
