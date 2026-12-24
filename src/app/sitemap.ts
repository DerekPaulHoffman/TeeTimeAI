import type { MetadataRoute } from "next";

import { absoluteUrl } from "@/lib/seo";
import { LOCATION_HUBS, LOCATION_HUB_MINIMUM_COURSES, matchesLocation } from "@/lib/course-profiles/locations";
import { PUBLIC_COURSE_PROFILE_STATUSES } from "@/lib/course-profiles/service";
import { coursePageModifiedAt } from "@/lib/course-profiles/round-tips";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const STATIC_ROUTES = [
  "/",
  "/search",
  "/golf-simulators",
  "/how-it-works",
  "/about",
  "/methodology",
  "/stats",
  "/courses",
  "/guides",
  "/guides/last-minute-tee-times",
  "/guides/tee-time-cancellation-alerts",
  "/guides/public-golf-booking-windows",
  "/guides/booking-indoor-golf",
  "/guides/tee-time-alerts-vs-auto-booking",
  "/contact",
  "/privacy",
  "/terms"
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const profiles = await prisma.courseProfile.findMany({
    where: {
      status: { in: [...PUBLIC_COURSE_PROFILE_STATUSES] },
      course: { isPublic: true }
    },
    orderBy: { canonicalSlug: "asc" },
    select: {
      canonicalSlug: true, updatedAt: true,
      course: { select: { stateCode: true, county: true, city: true, automationEligibility: true } }
    }
  });
  // Use one snapshot for the directory and all regions, regardless of the number of hubs.
  const locations = Object.values(LOCATION_HUBS).flatMap(hub => {
    const members = profiles.filter(({ course }) => matchesLocation(hub, course)
      && (!hub.municipalities || course.automationEligibility === "ALLOWED"));
    if (members.filter(({ course }) => course.automationEligibility === "ALLOWED").length < LOCATION_HUB_MINIMUM_COURSES) return [];
    const newest = members.reduce((a, b) => a.updatedAt > b.updatedAt ? a : b);
    return [{ url: absoluteUrl(hub.path), lastModified: newest.updatedAt }];
  });

  return [
    ...STATIC_ROUTES.map((path) => ({ url: absoluteUrl(path) })),
    ...profiles.map((profile) => ({
      url: absoluteUrl(`/courses/${profile.canonicalSlug}`),
      lastModified: coursePageModifiedAt(profile.canonicalSlug, profile.updatedAt)
    })),
    ...locations
  ];
}

export { STATIC_ROUTES };
