import { auth, currentUser } from "@clerk/nextjs/server";

import { upsertClerkUser } from "@/lib/users/service";
import { recordReferralConversion } from "@/lib/engagement/referral-events";

export async function getRequiredAppUser(request?: Request) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error("Unauthorized");
  }

  const clerkUser = await currentUser();
  const email = clerkUser?.primaryEmailAddress?.emailAddress;
  if (!email) {
    throw new Error("Current Clerk user does not have a primary email");
  }

  return upsertClerkUser({
    clerkUserId: userId,
    email,
    clerkUpdatedAt: new Date(clerkUser.updatedAt)
  }, request ? () => recordReferralConversion(request, "referral_account_created") : undefined);
}
