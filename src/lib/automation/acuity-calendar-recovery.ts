import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { hashAccessRecipe, parseAccessRecipe } from "@/lib/course-discovery/recipe";
import { acuityOfficialContactProofSchema } from "@/lib/course-discovery/acuity-official-contact";
import { normalizePublicCoursePhone } from "@/lib/course-discovery/teeitup-postal-conflict-proof";
import { readAcuityPublicConfiguration, fetchAcuitySimulatorAvailability } from "@/lib/simulators/providers/acuity";
import { getSimulatorOfferingSourceFingerprint } from "@/lib/simulators/source-fingerprint";
import { addIsoDateDays, getCourseLocalDate } from "@/lib/courses/inventory-horizon";

const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const digest = z.string().regex(/^[a-f0-9]{64}$/u), id = z.string().min(1).max(128);
const publicId = z.string().regex(/^[1-9]\d{0,9}$/u);
export type AcuityRecoveryOffering = Parameters<typeof getSimulatorOfferingSourceFingerprint>[0] & {
  id: string; courseId: string; monitoringRevision: number; activeAccessRecipeId: string | null;
  monitoringState: string; automationEligibility: string; observationToken: string | null;
  course: { name: string; address: string | null; website: string | null; phone: string | null; timeZone: string };
};
export type AcuityRecoveryStoredRecipe = { id: string; courseId: string; offeringId: string | null; hash: string; sourceFingerprint: string; payload: unknown };
export type AcuityRecoveryInput = { offering: AcuityRecoveryOffering; storedRecipe: AcuityRecoveryStoredRecipe };

const bindingSchema = z.object({ offeringId: id, revision: z.number().int().nonnegative(), oldMethodId: id,
  recipeHash: digest, oldSourceFingerprint: digest, sourceFingerprint: digest }).strict();
export const acuityCalendarRecoveryContactSchema = bindingSchema.extend({ observedAt: z.iso.datetime(), contactWitnessSha256: digest }).strict();
export type AcuityCalendarRecoveryContact = z.infer<typeof acuityCalendarRecoveryContactSchema>;
const metadataSchema = z.object({ ownerKey: z.string().regex(/^[a-zA-Z0-9]{4,40}$/u), rentalProductIds: z.array(publicId).length(1) }).strict();
export const acuityCalendarRecoveryObservationSchema = z.object({ metadata: metadataSchema,
  proof: bindingSchema.extend({ kind: z.literal("ACUITY_NAMED_CALENDAR_RECOVERY_V1"), observationId: z.uuid(),
    observedAt: z.iso.datetime(), date: z.iso.date(), runtime: z.string().regex(/^[a-f0-9]{40}$/u),
    starts: z.number().int().min(1).max(500), calendarIds: z.array(publicId).length(6).refine(ids => new Set(ids).size === ids.length),
    source: digest, contactWitnessSha256: digest }).strict(),
}).strict();
export type AcuityCalendarRecoveryObservation = z.infer<typeof acuityCalendarRecoveryObservationSchema>;

/** Current database objects only. The caller retains demand/ownership/incident locks. */
export function assertAcuityCalendarRecoverySource({ offering: o, storedRecipe: stored }: AcuityRecoveryInput) {
  const recipe = parseAccessRecipe(stored.payload);
  if (!o.active || o.kind !== "SIMULATOR" || o.publicAccessStatus !== "PUBLIC" || o.automationEligibility !== "UNKNOWN" ||
      o.monitoringMode !== "AUTOMATIC" || o.monitoringState !== "DEGRADED_RETRYING" || o.observationToken !== null ||
      !o.verifiedAt || o.verifiedAt > new Date() || !o.supportedDurationsMinutes.includes(60) ||
      o.activeAccessRecipeId !== stored.id || stored.offeringId !== o.id || stored.courseId !== o.courseId ||
      !digest.safeParse(stored.sourceFingerprint).success || hashAccessRecipe(recipe) !== stored.hash ||
      recipe.engine !== "EXISTING_ADAPTER" || recipe.adapter.family !== "ACUITY" ||
      recipe.adapter.rentalScope !== "PUBLIC_ONE_HOUR_POOLED_VARIANTS_V1" || !recipe.adapter.officialContactProof ||
      recipe.target.kind !== "SIMULATOR" || recipe.target.offeringId !== o.id || recipe.target.courseId !== o.courseId ||
      recipe.source.bookingUrl !== o.bookingUrl || recipe.source.officialUrl !== o.course.website || o.evidenceUrl !== o.bookingUrl ||
      recipe.source.venueName !== o.course.name || recipe.source.venueAddress !== o.course.address || recipe.source.timeZone !== o.course.timeZone ||
      !/^https:\/\/[a-z0-9-]+\.as\.me\/schedule\/[a-zA-Z0-9]{4,40}$/u.test(recipe.source.bookingUrl) ||
      !recipe.source.bookingUrl.endsWith("/" + recipe.adapter.ownerKey)) throw Error("ACUITY_CALENDAR_RECOVERY_SOURCE_UNVERIFIED");
  const contact = acuityOfficialContactProofSchema.parse(recipe.adapter.officialContactProof);
  const oldMetadata = z.object({ ownerKey: z.string(), rentalProductIds: z.array(publicId).min(1).max(20) }).strict().parse(o.providerMetadata);
  if (o.providerFamilyKey !== "ACUITY" || oldMetadata.ownerKey !== recipe.adapter.ownerKey ||
      JSON.stringify([...oldMetadata.rentalProductIds].sort()) !== JSON.stringify([...recipe.adapter.rentalProductIds].sort()))
    throw Error("ACUITY_CALENDAR_RECOVERY_SOURCE_UNVERIFIED");
  const phone = normalizePublicCoursePhone(o.course.phone);
  if (!phone || contact.canonicalPhoneSha256 !== sha(phone)) throw Error("ACUITY_CALENDAR_RECOVERY_CONTACT_CHANGED");
  const binding = bindingSchema.parse({ offeringId: o.id, revision: o.monitoringRevision, oldMethodId: stored.id,
    recipeHash: stored.hash, oldSourceFingerprint: stored.sourceFingerprint, sourceFingerprint: getSimulatorOfferingSourceFingerprint(o) });
  return { recipe, adapter: recipe.adapter, contact, binding };
}

/** Invoke under the existing deployed route's exact runtime and provider lease.
 * No caller URL, identity, phone or proposed metadata is accepted or returned. */
export async function verifyAcuityCalendarRecoveryProvider(input: AcuityRecoveryInput & { date: string; runtime: string }, deps: {
  fetchImpl?: typeof fetch; now?: () => Date; observationId?: () => string;
  readConfiguration?: typeof readAcuityPublicConfiguration; readAvailability?: typeof fetchAcuitySimulatorAvailability;
} = {}): Promise<AcuityCalendarRecoveryObservation> {
  const before = assertAcuityCalendarRecoverySource(input), now = deps.now ?? (() => new Date()), started = now();
  if (!/^[a-f0-9]{40}$/u.test(input.runtime) || input.date !== addIsoDateDays(getCourseLocalDate(started, input.offering.course.timeZone), 3))
    throw Error("ACUITY_CALENDAR_RECOVERY_RUNTIME_OR_DATE_UNVERIFIED");
  let requests = 0;
  const deadline = AbortSignal.timeout(90_000);
  const read: typeof fetch = async (url, init) => {
    if (++requests > 8 || deadline.aborted || +now() - +started >= 90_000) throw Error("ACUITY_CALENDAR_RECOVERY_READ_BUDGET");
    return (deps.fetchImpl ?? fetch)(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
  };
  const info = await (deps.readConfiguration ?? readAcuityPublicConfiguration)({ bookingUrl: before.recipe.source.bookingUrl, fetchImpl: read });
  const cfg = info?.configuration, rental = cfg?.rentals[0];
  if (!cfg || info?.venueName !== before.contact.providerName || cfg.ownerKey !== before.adapter.ownerKey ||
      cfg.businessId !== before.adapter.businessId || cfg.timeZone !== input.offering.course.timeZone || cfg.rentalScope ||
      cfg.maxPartySize !== null || cfg.rentals.length !== 1 || cfg.resources.length !== 6 || !rental || rental.calendarKind ||
      rental.durationMinutes !== 60 || !before.adapter.rentalProductIds.includes(rental.id) || rental.calendarIds.length !== 6 ||
      new Set(rental.calendarIds).size !== 6 || new Set(cfg.resources.map(row => row.id)).size !== 6 || cfg.resources.some(row => row.timeZone !== cfg.timeZone || !rental.calendarIds.includes(row.id)))
    throw Error("ACUITY_CALENDAR_RECOVERY_CATALOG_UNVERIFIED");
  const metadata = metadataSchema.parse({ ownerKey: cfg.ownerKey, rentalProductIds: [rental.id] });
  const result = await (deps.readAvailability ?? fetchAcuitySimulatorAvailability)({ offering: { ...input.offering,
    bookingUrl: before.recipe.source.bookingUrl, providerFamilyKey: "ACUITY", providerMetadata: metadata,
    maxPartySize: null, supportedDurationsMinutes: [60] }, date: input.date, durationMinutes: 60, partySize: 1, timeZone: cfg.timeZone }, read);
  const completed = now(), observed = result.observedAt;
  if (!result.complete || !result.slots.length || result.slots.length > 500 || observed < started || observed > completed ||
      completed.getTime() - started.getTime() > 90_000 || result.slots.some(slot => slot.offeringId !== input.offering.id ||
        slot.productId !== rental.id || !rental.calendarIds.includes(slot.resourceId) || slot.bookingUrl !== before.recipe.source.bookingUrl ||
        +slot.endsAt - +slot.startsAt !== 3_600_000 || slot.startsAt <= completed || getCourseLocalDate(slot.startsAt, cfg.timeZone) !== input.date) ||
      new Set(result.slots.map(slot => slot.sourceId)).size !== result.slots.length)
    throw Error("ACUITY_CALENDAR_RECOVERY_PROVIDER_READ_UNVERIFIED");
  const after = assertAcuityCalendarRecoverySource(input);
  if (JSON.stringify(after.binding) !== JSON.stringify(before.binding)) throw Error("ACUITY_CALENDAR_RECOVERY_SOURCE_CHANGED");
  return acuityCalendarRecoveryObservationSchema.parse({ metadata, proof: { ...before.binding, kind: "ACUITY_NAMED_CALENDAR_RECOVERY_V1",
    observationId: (deps.observationId ?? randomUUID)(), observedAt: observed.toISOString(), date: input.date, runtime: input.runtime,
    starts: result.slots.length, calendarIds: rental.calendarIds, contactWitnessSha256: before.contact.witnessSha256,
    source: sha({ metadata, calendarIds: rental.calendarIds, businessId: cfg.businessId }) } });
}

/** Local decision helper only: the caller must CAS the same live rows and
 * retain the old immutable method. This function performs no pointer write. */
export function assertAcuityCalendarRecoveryPair(input: AcuityRecoveryInput & { contact: AcuityCalendarRecoveryContact;
  first: unknown; second: unknown; runtime: string; now?: Date }) {
  const current = assertAcuityCalendarRecoverySource(input), contact = acuityCalendarRecoveryContactSchema.parse(input.contact);
  const a = acuityCalendarRecoveryObservationSchema.parse(input.first), b = acuityCalendarRecoveryObservationSchema.parse(input.second);
  const now = input.now ?? new Date(), sameBinding = (value: unknown) => JSON.stringify(bindingSchema.parse(value)) === JSON.stringify(current.binding);
  // Pick binding keys explicitly: strict schemas must not silently strip extra data.
  const bindingOf = (value: z.infer<typeof bindingSchema>) => Object.fromEntries(Object.keys(current.binding).map(key => [key, value[key as keyof typeof value]]));
  if (!sameBinding(bindingOf(contact)) || ![a, b].every(row => sameBinding(bindingOf(row.proof))) ||
      contact.contactWitnessSha256 !== current.contact.witnessSha256 || a.proof.contactWitnessSha256 !== contact.contactWitnessSha256 ||
      b.proof.contactWitnessSha256 !== contact.contactWitnessSha256 || a.proof.runtime !== input.runtime || b.proof.runtime !== input.runtime ||
      a.proof.observationId === b.proof.observationId || Date.parse(a.proof.observedAt) >= Date.parse(b.proof.observedAt) ||
      [contact.observedAt, a.proof.observedAt, b.proof.observedAt].some(value => Date.parse(value) > +now || Date.parse(value) < +now - 300_000) ||
      Date.parse(contact.observedAt) > Date.parse(a.proof.observedAt) || a.proof.date !== b.proof.date || a.proof.source !== b.proof.source ||
      b.proof.date !== addIsoDateDays(getCourseLocalDate(now, current.recipe.source.timeZone), 3) ||
      [a, b].some(row => row.metadata.ownerKey !== current.adapter.ownerKey || !current.adapter.rentalProductIds.includes(row.metadata.rentalProductIds[0]) ||
        row.proof.source !== sha({ metadata: row.metadata, calendarIds: row.proof.calendarIds, businessId: current.adapter.businessId })) ||
      JSON.stringify(a.metadata) !== JSON.stringify(b.metadata) || JSON.stringify(a.proof.calendarIds) !== JSON.stringify(b.proof.calendarIds))
    throw Error("ACUITY_CALENDAR_RECOVERY_PAIR_UNVERIFIED");
  return { metadata: b.metadata, audit: { ...current.binding, contactObservedAt: contact.observedAt,
    contactWitnessSha256: contact.contactWitnessSha256, observations: [a.proof, b.proof] } };
}
