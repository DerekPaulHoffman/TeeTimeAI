import { after } from "next/server";
import { prisma } from "@/lib/prisma";
import { FACEBOOK_GROUP_HEADER, REFERRAL_HEADER, referralMetadata } from "./discovery-source";
import { WEBSITE_TRAFFIC_CLASS_HEADER } from "./traffic-class";

// Only called after an authenticated write. Neither event is accepted by the public event API.
export function recordReferralConversion(request: Request, name: "referral_account_created" | "referral_alert_saved") {
  const headers = request.headers;
  if (headers.get(WEBSITE_TRAFFIC_CLASS_HEADER) !== "PUBLIC") return;
  const metadata = referralMetadata(headers.get(REFERRAL_HEADER), headers.get(FACEBOOK_GROUP_HEADER));
  if (!metadata) return;

  after(async () => {
    try {
      await prisma.websiteEvent.create({ data: { name, trafficClass: "PUBLIC", metadata } });
    } catch {
      console.warn("Could not count a referral conversion");
    }
  });
}
