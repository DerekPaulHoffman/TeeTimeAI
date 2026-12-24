import { z } from "zod";
import { fetchFiveIron } from "@/lib/simulators/providers/venue-calendars";
import { read } from "@/lib/simulators/providers/public-bay-calendars";
import { getCourseLocalDate } from "@/lib/courses/inventory-horizon";
import { checkDay } from "./simulator-background-check";
import type { unverifiedRental } from "./simulator-public-rental";

const bookingUrl = "https://app.5iron.golf/book/simulators";
const locationsUrl = "https://api.5iron.golf/api/v2/location?brandSlug=fiveirongolf";
const utm = new Set(["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id"]);
export const fiveIronEvidence = z.object({ locationId: z.uuid(), name: z.string().trim().min(3).max(150) }).strict();

/** Only a concrete official location page; marketing tags cannot select a route. */
export function isFiveIronSource(value: string) {
  try {
    const url = new URL(value);
    return value === url.href && url.protocol === "https:" && ["fiveirongolf.com", "www.fiveirongolf.com"].includes(url.hostname) &&
      !url.username && !url.password && !url.port && !url.hash && /^\/locations\/[a-z0-9]+(?:-[a-z0-9]+)*\/$/u.test(url.pathname) &&
      [...url.searchParams].every(([key, content]) => utm.has(key) && url.searchParams.getAll(key).length === 1 &&
        content.length > 0 && content.length <= 160 && /^[A-Za-z0-9_. -]+$/u.test(content));
  } catch { return false; }
}

const locationSchema = z.object({ id: z.uuid(), name: z.string().min(3).max(150), urlSlug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
  address: z.string().min(10).max(300), timezone: z.string().min(3).max(80), bookingEnabled: z.boolean(), experiences: z.array(z.string()).max(20) });
const address = (value: string) => value.trim().replace(/, USA$/u, "").replace(/\s+/gu, " ");
const nameSlug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "");

/** Read-only server verification. The caller keeps the existing target and
 * provider lease guards; no URL or provider selection comes from an HTTP body. */
export async function inspectFiveIronRental(o: NonNullable<Awaited<ReturnType<typeof unverifiedRental>>>, runtime: string,
  deps: { fetchImpl?: typeof fetch } = {}) {
  const official = o.course.website;
  if (!/^[a-f0-9]{40}$/u.test(runtime) || !official || !isFiveIronSource(official) || o.bookingUrl !== official ||
      o.course.name !== "Five Iron Golf" || !o.course.address || !o.active || o.kind !== "SIMULATOR" ||
      o.publicAccessStatus !== "UNVERIFIED" || o.monitoringState !== "VERIFYING" || o.automationEligibility !== "UNKNOWN" ||
      o.monitoringMode !== "AUTOMATIC" || o.providerFamilyKey !== null || o.providerMetadata !== null ||
      o.activeAccessRecipeId !== null || o.observationToken !== null || o.verifiedAt !== null || o.monitoringVerifiedAt !== null ||
      o.evidenceUrl !== null || o.supportedDurationsMinutes.length !== 0) return;
  const source = new URL(official), slug = source.pathname.split("/")[2], expectedAddress = address(o.course.address);
  const started = new Date(), deadline = AbortSignal.timeout(90_000);
  let requests = 0;
  const fetchImpl: typeof fetch = async (url, init) => {
    if (++requests > 3 || deadline.aborted) throw Error("FIVE_IRON_RECOVERY_READ_BUDGET");
    return (deps.fetchImpl ?? fetch)(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
  };
  const locations = await read(fetchImpl, locationsUrl, z.array(locationSchema).max(500));
  if (new Set(locations.map(row => row.id)).size !== locations.length) return;
  const candidates = locations.filter(row => row.urlSlug === slug || address(row.address) === expectedAddress);
  if (candidates.length !== 1) return;
  const venue = candidates[0];
  if (venue.urlSlug !== slug || nameSlug(venue.name) !== slug || address(venue.address) !== expectedAddress ||
      venue.timezone !== o.course.timeZone || !venue.bookingEnabled || !venue.experiences.includes("Golf")) return;
  const metadata = fiveIronEvidence.parse({ locationId: venue.id, name: venue.name }), date = checkDay(o.course.timeZone);
  const result = await fetchFiveIron({ offering: { ...o, bookingUrl, providerFamilyKey: "FIVE_IRON", providerMetadata: metadata,
    maxPartySize: 6, supportedDurationsMinutes: [60], publicAccessStatus: "PUBLIC" }, date, timeZone: o.course.timeZone,
    partySize: 1, durationMinutes: 60 }, fetchImpl);
  const now = new Date();
  if (!result.complete || !result.slots.length || result.slots.length > 500 || result.observedAt < started || result.observedAt > now ||
      +now - +started > 90_000 || result.slots.some(slot => slot.offeringId !== o.id || slot.bookingUrl !== bookingUrl ||
        slot.productId !== "60" || slot.resourceId !== "ANY" || slot.maxPartySize !== 6 || +slot.endsAt - +slot.startsAt !== 3_600_000 ||
        slot.startsAt <= now || getCourseLocalDate(slot.startsAt, o.course.timeZone) !== date)) return;
  return { metadata, proof: { observedAt: result.observedAt.toISOString(), date, offeringId: o.id, runtime,
    revision: o.monitoringRevision, source: JSON.stringify(metadata), starts: result.slots.length } };
}
