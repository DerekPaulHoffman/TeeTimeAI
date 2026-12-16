import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { readSearchPrefillFromUrl } from "@/lib/searches/search-prefill";
import LocationHubPage from "./[...slug]/page";

vi.mock("@/lib/prisma", () => ({ prisma: { course: { findMany: vi.fn() } } }));

it.each(["Phoenix", "Scottsdale"])("links %s to Arizona and prefills both alert forms", async city => {
  vi.mocked(prisma.course.findMany).mockResolvedValueOnce(Array.from({ length: 5 }, (_, id) => ({
    id, name: "Course " + id, city, stateCode: "AZ", bookingWindowDaysAhead: null,
    profile: { canonicalSlug: "course-" + id, profileVerifiedAt: null, updatedAt: new Date() }
  })) as never);
  const html = renderToStaticMarkup(await LocationHubPage({
    params: Promise.resolve({ slug: ["arizona", city.toLowerCase()] })
  }));
  expect(html).toContain('href="/locations/arizona">Arizona');
  expect(html).not.toContain("Connecticut");
  const links = [...html.matchAll(/href="\/search(.*?)"/g)];
  expect(links).toHaveLength(2);
  for (const link of links) expect(readSearchPrefillFromUrl(link[1])?.location).toBe(city + ", AZ");
});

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
