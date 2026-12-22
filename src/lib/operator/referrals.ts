import { facebookGroups, isFacebookGroup, isReferralSource } from "@/lib/engagement/discovery-source";
import { prisma } from "@/lib/prisma";
import type { OperatorDateRange } from "./time";

function counts(label: string) {
  return { label, opens: 0, searches: 0, selections: 0, accounts: 0, saves: 0 };
}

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
          "course_discovery_completed",
          "referral_account_created",
          "course_selection_started",
          "referral_alert_saved"
        ]
      }
    },
    select: { name: true, metadata: true }
  });

  const channels = {
    REFERRAL_FRIEND: counts("Friend links"),
    SOCIAL_FACEBOOK: counts("Facebook")
  };
  const groups = new Map<string, ReturnType<typeof counts>>();
  let shares = 0;
  let copies = 0;
  for (const { name, metadata } of events) {
    if (name === "referral_shared") shares++;
    if (name === "referral_link_copied") copies++;
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) continue;
    const source = metadata.discoverySource;
    if (!isReferralSource(source)) continue;
    const field = name === "referral_opened" ? "opens"
      : name === "course_discovery_completed" ? "searches"
      : name === "course_selection_started" ? "selections"
      : name === "referral_account_created" ? "accounts"
      : name === "referral_alert_saved" ? "saves" : null;
    if (!field) continue;
    channels[source][field]++;
    if (source === "SOCIAL_FACEBOOK") {
      const label = isFacebookGroup(metadata.facebookGroup)
        ? facebookGroups[metadata.facebookGroup] : "No group tag";
      const row = groups.get(label) ?? counts(label);
      row[field]++;
      groups.set(label, row);
    }
  }

  return { channels: Object.values(channels), groups: [...groups.values()].sort((a, b) =>
    b.saves - a.saves || b.opens - a.opens || a.label.localeCompare(b.label)), shares, copies };
}
