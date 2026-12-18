import { browserFamily, calendarMaxAge } from "./browser-calendar";
import { createHash } from "node:crypto";
import { isYouCanBookRecipeSlotLink } from "@/lib/course-discovery/youcanbook-public";
import { getSimulatorOfferingSourceFingerprint } from "./source-fingerprint";

export type SimulatorMatchProof = {
  offeringId: string | null;
  offeringSourceFingerprint?: string | null;
  availabilityStatus: string;
  startsAt: Date;
  endsAt: Date | null;
  lastConfirmedAt: Date;
  bookingUrl: string;
  resourceId?: string | null;
  productId?: string | null;
  capacity: number | null;
  offering?: Parameters<typeof getSimulatorOfferingSourceFingerprint>[0] & {
    id: string; kind: string; active: boolean; publicAccessStatus: string;
    automationEligibility: string; monitoringState: string;
    monitoringVerifiedAt: Date | null; lastFailureAt: Date | null;
    observationToken: string | null; bookingUrl: string | null;
    verifiedAt: Date | null; evidenceUrl: string | null;
    maxPartySize: number | null; supportedDurationsMinutes: number[];
    activeAccessRecipeId?: string | null;
  } | null;
};

type Offering = NonNullable<SimulatorMatchProof["offering"]>;
type Session = Pick<SimulatorMatchProof, "startsAt" | "endsAt" | "bookingUrl" | "resourceId" | "productId">;

// A second room may use a different booking origin. Bind its proof to the
// immutable recipe and exact rental so a venue-level hash cannot authorize it.
function roomFingerprint(offering: Offering, slot: Session) {
  if (!offering.activeAccessRecipeId || !slot.resourceId || !slot.productId || !slot.endsAt) return null;
  return createHash("sha256").update(JSON.stringify([
    "room-v1", getSimulatorOfferingSourceFingerprint(offering), offering.id, offering.activeAccessRecipeId,
    slot.bookingUrl, slot.resourceId, slot.productId, slot.startsAt, slot.endsAt,
  ])).digest("hex");
}

/** Only called in the locked observation transaction after checking the recipe. */
export function simulatorMatchFingerprint(offering: Offering, slot: Session & { sourceId: string },
  record?: { id: string; payload: unknown }) {
  const recipe = record?.payload as { engine?: string; adapter?: { family?: string }; source?: { bookingUrl?: string } } | undefined;
  if (recipe?.engine !== "EXISTING_ADAPTER" || recipe.adapter?.family !== "YOUCANBOOKME") {
    return getSimulatorOfferingSourceFingerprint(offering);
  }
  if (!record || record.id !== offering.activeAccessRecipeId || !offering.bookingUrl ||
      recipe.source?.bookingUrl !== offering.bookingUrl ||
      !isYouCanBookRecipeSlotLink(offering.bookingUrl, recipe.adapter, {
        sourceId: slot.sourceId, startsAt: slot.startsAt.toISOString(), endsAt: slot.endsAt?.toISOString(),
        resourceId: slot.resourceId ?? undefined, productId: slot.productId ?? undefined, bookingUrl: slot.bookingUrl,
      })) throw new Error("Unverified simulator room destination");
  return roomFingerprint(offering, slot);
}

export function hasCurrentSimulatorSource(offering: Offering, match: Session & { offeringSourceFingerprint?: string | null }) {
  if (!match.offeringSourceFingerprint) return false;
  if (match.bookingUrl === offering.bookingUrl &&
      match.offeringSourceFingerprint === getSimulatorOfferingSourceFingerprint(offering)) return true;
  return match.offeringSourceFingerprint === roomFingerprint(offering, match);
}

/** Simulator proof never consults the venue's outdoor monitoring state. */
export function isCurrentSimulatorMatch(match: SimulatorMatchProof, now = new Date()) {
  const offering = match.offering;
  if (!offering || offering.id !== match.offeringId || offering.kind !== "SIMULATOR" ||
    !offering.active || offering.publicAccessStatus !== "PUBLIC" || offering.automationEligibility !== "ALLOWED" ||
    offering.monitoringState !== "HEALTHY" || offering.observationToken ||
    !offering.verifiedAt || offering.verifiedAt > now || !offering.evidenceUrl ||
    !hasCurrentSimulatorSource(offering, match) ||
    !offering.monitoringVerifiedAt || !match.endsAt ||
    match.availabilityStatus !== "AVAILABLE" || match.startsAt <= now ||
    offering.monitoringVerifiedAt < match.lastConfirmedAt || offering.monitoringVerifiedAt > now ||
    match.lastConfirmedAt > now || now.getTime() - match.lastConfirmedAt.getTime() > 30 * 60_000 ||
    (offering.lastFailureAt && offering.lastFailureAt >= match.lastConfirmedAt)) return false;
  if (offering.providerFamilyKey === browserFamily &&
    (+now - +match.lastConfirmedAt > calendarMaxAge || +offering.monitoringVerifiedAt !== +match.lastConfirmedAt)) return false;
  const duration = (match.endsAt.getTime() - match.startsAt.getTime()) / 60_000;
  return duration > 0 && offering.supportedDurationsMinutes.includes(duration);
}
