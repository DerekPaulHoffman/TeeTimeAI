import { isReferralSource } from "@/lib/engagement/discovery-source";
import { prisma } from "@/lib/prisma";
import type { OperatorDateRange } from "./time";

export async function loadReferralReport(range: OperatorDateRange) {
  const events = await prisma.websiteEvent.findMany({
    where: {
      trafficClass: "PUBLIC",
      createdAt: { gte: range.start, lt: range.end },
      name: {
        in: [
          "referral_opened",
          "referral_shared",
          "referral_link_copied",
          "course_selection_started",
          "referral_alert_saved"
        ]
      }
    },
    select: { name: true, metadata: true }
  });

  const channels = {
    REFERRAL_FRIEND: { label: "Friend links", opens: 0, selections: 0, saves: 0 },
    SOCIAL_FACEBOOK: { label: "Facebook", opens: 0, selections: 0, saves: 0 }
  };
  let shares = 0;
  let copies = 0;
  for (const { name, metadata } of events) {
    if (name === "referral_shared") shares++;
    if (name === "referral_link_copied") copies++;
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) continue;
    const source = metadata.discoverySource;
    if (!isReferralSource(source)) continue;
    const row = channels[source];
    if (name === "referral_opened") row.opens++;
    if (name === "course_selection_started") row.selections++;
    if (name === "referral_alert_saved") row.saves++;
  }

  return { channels: Object.values(channels), shares, copies };
}
