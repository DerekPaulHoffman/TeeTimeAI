import type { Prisma } from "@prisma/client";

export const outdoorVerificationOwner = "synthetic-outdoor-verification-v1";
export const outdoorVerificationEmail = "outdoor-verification@example.org";

// Only the dedicated responder rotation runs without an email outbox.
// Leave other synthetic searches available for delivery-path testing.
export const outdoorVerificationWhere = {
  mode: "OUTDOOR",
  trafficClass: "TEST",
  syntheticMultiCycle: true,
  user: { clerkUserId: outdoorVerificationOwner, email: outdoorVerificationEmail },
  // Recovery negates this filter. Explicitly guard NULL so SQL's three-valued
  // logic cannot hide an otherwise eligible search with no alert address.
  alertEmail: { equals: outdoorVerificationEmail, not: null },
  additionalEmails: { isEmpty: true },
} as const satisfies Prisma.TeeSearchWhereInput;

export function isOutdoorVerification(search: {
  mode: string;
  trafficClass: string;
  syntheticMultiCycle: boolean;
  user: { clerkUserId: string | null; email: string | null };
  alertEmail: string | null;
  additionalEmails: string[];
}) {
  const rule = outdoorVerificationWhere;
  return search.mode === rule.mode &&
    search.trafficClass === rule.trafficClass &&
    search.syntheticMultiCycle === rule.syntheticMultiCycle &&
    search.user.clerkUserId === rule.user.clerkUserId &&
    search.user.email === rule.user.email &&
    search.alertEmail === rule.alertEmail.equals &&
    search.additionalEmails.length === 0;
}
