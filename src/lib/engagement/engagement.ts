import { createHash } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@prisma/client";

import { sanitizePagePath } from "@/lib/engagement/page-path";
import { discoverySources, isFacebookGroup } from "@/lib/engagement/discovery-source";
import { websiteTrafficClasses } from "@/lib/engagement/traffic-class";
import {
  MAX_COURSE_SEARCH_RADIUS_MILES,
  MAX_SIMULATOR_SEARCH_RADIUS_MILES,
  MIN_COURSE_SEARCH_RADIUS_MILES
} from "@/lib/places/radius";
import { prisma } from "@/lib/prisma";
import { SEARCH_MODES } from "@/lib/searches/search-mode";

export const websiteEventNames = [
  "page_viewed",
  "referral_opened",
  "referral_shared",
  "referral_link_copied",
  "start_search_clicked",
  "dashboard_opened",
  "email_preview_opened",
  "course_discovery_completed",
  "course_discovery_failed",
  "course_selection_started",
  "alert_sign_in_clicked",
  "alert_sign_in_completed",
  "search_step",
  "search_submitted",
  "search_submission_failed",
  "feedback_opened",
  "feedback_submitted",
  "course_profile_viewed",
  "course_profile_alert_clicked",
  "course_profile_official_link_clicked",
  "location_page_viewed"
] as const;

const trafficClassSchema = z.enum(websiteTrafficClasses).optional().default("UNCLASSIFIED");
const discoverySourceSchema = z.enum(discoverySources).optional();
const modeSchema = z.enum(SEARCH_MODES).optional();
const pageSchema = z
  .string()
  .trim()
  .max(2000)
  .transform((value) => sanitizePagePath(value))
  .optional();
const clickMetadataSchema = z
  .object({
    label: z.string().trim().min(1).max(120)
  })
  .strict();
const startSearchClickMetadataSchema = clickMetadataSchema.extend({ mode: modeSchema });
const searchMetadataSchema = z
  .object({
    selectedCourseCount: z.number().int().min(0).max(5),
    players: z.number().int().min(1).max(4),
    requestedLayoutHoles: z.union([z.literal(9), z.literal(18), z.null()]).optional(),
    mode: modeSchema
  })
  .strict();
const courseDiscoveryMetadataSchema = z
  .object({
    radiusMiles: z.number().int().min(MIN_COURSE_SEARCH_RADIUS_MILES),
    mode: modeSchema
  })
  .strict()
  .refine(
    ({ mode, radiusMiles }) => radiusMiles <= (
      mode === "SIMULATOR" ? MAX_SIMULATOR_SEARCH_RADIUS_MILES : MAX_COURSE_SEARCH_RADIUS_MILES
    ),
    { path: ["radiusMiles"], message: "Radius exceeds the limit for this search mode." }
  );

const eventBase = {
  visit: z.object({ id: z.uuidv4(), seq: z.number().int().min(1).max(100000) }).strict().optional(),
  page: pageSchema,
  discoverySource: discoverySourceSchema,
  facebookGroup: z.string().refine(isFacebookGroup).optional(),
  trafficClass: trafficClassSchema
};
const knowledgeMetadataSchema = z
  .object({
    slug: z.string().trim().min(1).max(180)
  })
  .strict();

export const websiteEventInputSchema = z.discriminatedUnion("name", [
  z.object({ name: z.literal("alert_sign_in_completed"), ...eventBase }).strict(),
  z.object({
    name: z.literal("search_step"),
    ...eventBase,
    metadata: z.object({
      mode: z.enum(SEARCH_MODES),
      step: z.enum(["mode_changed", "location_entered", "location_requested", "dates_changed",
        "time_changed", "search_started", "invalid_search", "save_started", "save_failed"])
    }).strict()
  }).strict(),
  z.object({ name: z.literal("page_viewed"), ...eventBase }).strict(),
  z.object({ name: z.literal("referral_opened"), ...eventBase }).strict(),
  z.object({ name: z.literal("referral_shared"), ...eventBase }).strict(),
  z.object({ name: z.literal("referral_link_copied"), ...eventBase }).strict(),
  z.object({ name: z.literal("feedback_opened"), ...eventBase }).strict(),
  z.object({ name: z.literal("course_profile_viewed"), ...eventBase, metadata: knowledgeMetadataSchema }).strict(),
  z.object({ name: z.literal("course_profile_alert_clicked"), ...eventBase, metadata: knowledgeMetadataSchema }).strict(),
  z.object({ name: z.literal("course_profile_official_link_clicked"), ...eventBase, metadata: knowledgeMetadataSchema }).strict(),
  z.object({ name: z.literal("location_page_viewed"), ...eventBase, metadata: knowledgeMetadataSchema }).strict(),
  z.object({ name: z.literal("start_search_clicked"), ...eventBase, metadata: startSearchClickMetadataSchema }).strict(),
  z.object({ name: z.literal("dashboard_opened"), ...eventBase, metadata: clickMetadataSchema }).strict(),
  z.object({ name: z.literal("email_preview_opened"), ...eventBase, metadata: clickMetadataSchema }).strict(),
  z
    .object({
      name: z.literal("course_discovery_completed"),
      ...eventBase,
      metadata: courseDiscoveryMetadataSchema.safeExtend({
        // Saved courses and venues can extend the result set beyond the provider page limits.
        resultCount: z.number().int().nonnegative(),
        demo: z.boolean()
      })
    })
    .strict(),
  z
    .object({
      name: z.literal("course_discovery_failed"),
      ...eventBase,
      metadata: courseDiscoveryMetadataSchema.safeExtend({
        stage: z.enum(["GEOCODE", "DISCOVERY"]),
        responseStatus: z.number().int().min(100).max(599).optional()
      })
    })
    .strict(),
  z.object({ name: z.literal("course_selection_started"), ...eventBase, metadata: searchMetadataSchema }).strict(),
  z.object({ name: z.literal("alert_sign_in_clicked"), ...eventBase, metadata: searchMetadataSchema }).strict(),
  z.object({ name: z.literal("search_submitted"), ...eventBase, metadata: searchMetadataSchema }).strict(),
  z
    .object({
      name: z.literal("search_submission_failed"),
      ...eventBase,
      metadata: searchMetadataSchema.extend({
        responseStatus: z.number().int().min(100).max(599)
      })
    })
    .strict(),
  z
    .object({
      name: z.literal("feedback_submitted"),
      ...eventBase,
      metadata: z
        .object({ sentiment: z.enum(["like", "dislike", "broken"]) })
        .strict()
    })
    .strict()
]);

export const websiteFeedbackInputSchema = z
  .object({
    sentiment: z.enum(["like", "dislike", "broken"]),
    message: z.string().trim().max(2000).optional().default(""),
    page: pageSchema,
    trafficClass: trafficClassSchema,
    contactEmail: z
      .string()
      .trim()
      .toLowerCase()
      .email("Use a valid email")
      .optional()
      .or(z.literal("").transform(() => undefined))
  })
  .strict()
  .superRefine((value, context) => {
    if (value.sentiment === "broken" && !value.message) {
      context.addIssue({
        code: "custom",
        path: ["message"],
        message: "Tell us what broke so we can fix it."
      });
    }
  })
  .transform((value) => ({
    ...value,
    message: value.message || undefined
  }));

export type WebsiteEventInput = z.input<typeof websiteEventInputSchema>;
export type WebsiteFeedbackInput = z.input<typeof websiteFeedbackInputSchema>;

export async function createWebsiteEvent(input: unknown) {
  const event = websiteEventInputSchema.parse(input);
  const eventMetadata = getEventMetadata(event);

  return prisma.websiteEvent.create({
    data: {
      name: event.name,
      page: event.page,
      metadata: eventMetadata as Prisma.InputJsonObject | undefined,
      trafficClass: event.trafficClass
    }
  });
}

function getEventMetadata(event: z.output<typeof websiteEventInputSchema>) {
  const metadata = "metadata" in event ? event.metadata : undefined;

  const visit = event.trafficClass === "PUBLIC" && event.visit;
  if (!event.discoverySource && !visit) {
    return metadata;
  }

  return {
    ...metadata,
    ...(event.discoverySource && { discoverySource: event.discoverySource }),
    ...(event.discoverySource === "SOCIAL_FACEBOOK" && event.facebookGroup && { facebookGroup: event.facebookGroup }),
    ...(visit && {
      visitKey: createHash("sha256").update(visit.id).digest("hex"),
      visitOrder: visit.seq
    })
  };
}

export async function submitWebsiteFeedback(input: unknown) {
  const feedback = websiteFeedbackInputSchema.parse(input);

  return prisma.websiteFeedback.create({
    data: {
      sentiment: feedback.sentiment.toUpperCase() as "LIKE" | "DISLIKE" | "BROKEN",
      message: feedback.message,
      page: feedback.page,
      contactEmail: feedback.contactEmail,
      trafficClass: feedback.trafficClass
    }
  });
}
