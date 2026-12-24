import { parseExpressionAt } from "acorn";
import { createHash } from "node:crypto";
import { parse, type DefaultTreeAdapterMap } from "parse5";

import { fetchWithProviderTimeout } from "@/lib/adapters/fetch-with-timeout";

import { parseProviderComputedSlots } from "./computed-slots";
import { knownSimulatorPublicConfigurationFamily, simulatorPublicConfigurationSchema, type AcuityPublicConfiguration } from "./public-configuration";
import { SimulatorAvailabilityError, type SimulatorAvailabilityInput, type SimulatorAvailabilityResult } from "./types";

const ORIGIN = "https://app.acuityscheduling.com";
const PUBLIC_ID = /^[1-9]\d{0,9}$/u;
const OWNER_KEY = /^[a-zA-Z0-9]{4,40}$/u;
const MAX_RESPONSE_BYTES = 600_000;
export const ACUITY_ONE_HOUR_VARIANTS = "PUBLIC_ONE_HOUR_POOLED_VARIANTS_V1" as const;
type Node = DefaultTreeAdapterMap["node"];
type PublicProduct = { id: string; calendarIds: string[]; calendarKind: "NAMED_BAY" | "OPAQUE_AGGREGATE" | "OPAQUE_POOLED";
  aggregateRentalIdentity?: "DURATION_LABELLED_SIM_RENTAL"; specificCalendars?: true; publicHours?: { start: number; end: number } };
export type AcuityResourceIdentityDiagnostic = {
  reason: "RENTAL_CALENDARS_INVALID" | "CALENDAR_CATALOG_INVALID" | "CALENDAR_MATCH_AMBIGUOUS" |
    "CALENDAR_NAME_UNVERIFIED" | "CALENDAR_TIMEZONE_MISMATCH" |
    "AGGREGATE_CORROBORATION_MISSING" | "AGGREGATE_CALENDAR_MISMATCH";
  calendarNameKind?: "MISSING_OR_INVALID" | "VENUE_NAME" | "OTHER";
};
const resourceIdentityFailures = new WeakMap<SimulatorAvailabilityError, AcuityResourceIdentityDiagnostic>();
function resourceIdentityError(error: SimulatorAvailabilityError, diagnostic: AcuityResourceIdentityDiagnostic) {
  resourceIdentityFailures.set(error, diagnostic);
  return error;
}

export function isAcuityPublicBookingUrl(value: string) {
  return knownSimulatorPublicConfigurationFamily(value) === "ACUITY";
}

/** Reads only the published signed-out scheduler and its provider-computed
 * full-duration availability. No appointment/check-times/checkout call exists. */
export async function fetchAcuitySimulatorAvailability(input: SimulatorAvailabilityInput, fetchImpl: typeof fetch = fetch): Promise<SimulatorAvailabilityResult> {
  validateInput(input);
  const url = new URL(input.offering.bookingUrl);
  const ownerKey = url.pathname.split("/").at(-1)!;
  const metadata = record(input.offering.providerMetadata);
  const rentalIds = metadata?.rentalProductIds;
  if (metadata?.ownerKey !== ownerKey || !OWNER_KEY.test(ownerKey) || !Array.isArray(rentalIds) || !rentalIds.length || rentalIds.length > 20 || rentalIds.some((id) => !PUBLIC_ID.test(String(id))) || new Set(rentalIds.map(String)).size !== rentalIds.length) throw sourceError("The public simulator owner and rental products are not verified");
  const html = await publicRead(url, "text/html", fetchImpl);
  const business = parsePublicBusiness(html);
  if (business.ownerKey !== ownerKey || !PUBLIC_ID.test(String(business.id)) || business.timezone !== input.timeZone || business.includesAdminOnly !== false || business.isExpired !== false) throw sourceError("The public simulator scheduler did not confirm the expected tenant and timezone");
  const description = typeof business.description === "string" ? textContent(parse(business.description)) : "";
  const capacity = description.match(/up\s+to\s+(\d{1,2})\s+(?:people|players|guests)\s+per\s+bay/iu);
  const liveCapacity = Number(capacity?.[1]);
  if (capacity && (!Number.isInteger(liveCapacity) || liveCapacity < 1 || liveCapacity > 20)) throw sourceError("The official simulator bay capacity is invalid");
  const maxPartySize = capacity
    ? Math.min(liveCapacity, input.offering.maxPartySize ?? liveCapacity)
    : input.offering.maxPartySize;
  const halfHourPool = publicHalfHourSimPool(business);
  if (halfHourPool && (input.durationMinutes !== 60 || rentalIds.length !== 1 || String(rentalIds[0]) !== halfHourPool.id || metadata?.rentalScope !== undefined))
    throw sourceError("The public half-hour catalog requires its single one-hour rental");
  const scoped = oneHourVariants(business);
  if (metadata?.rentalScope !== undefined && (metadata.rentalScope !== ACUITY_ONE_HOUR_VARIANTS || !scoped ||
      metadata.publicCatalogSha256 !== scoped.publicCatalogSha256 || input.durationMinutes !== 60 ||
      JSON.stringify([...rentalIds].map(String).sort()) !== JSON.stringify(scoped.ids))) throw sourceError("The scoped public rental catalog changed");
  if (scoped && metadata?.rentalScope !== ACUITY_ONE_HOUR_VARIANTS) throw sourceError("The public rental variants require their complete scoped catalog");
  const numbered = metadata?.rentalScope === undefined && metadata?.numberedBays !== undefined
    ? selectNumberedBays(business, metadata, rentalIds.map(String), input.durationMinutes) : null;
  const products: PublicProduct[] = halfHourPool ? [halfHourPool] : numbered ?? (scoped ? scoped.ids.map(id => ({ id, calendarIds: ["any"], calendarKind: "OPAQUE_POOLED" as const })) :
    [selectPublicRentalProduct(business, rentalIds.map(String), input.durationMinutes)]);
  const collected: SimulatorAvailabilityResult["slots"] = [];
  let evidenceUrl = url.href;
  for (const product of products) {
  for (const specificCalendar of product.specificCalendars ? product.calendarIds : [null]) {
  const aggregate = product.calendarKind === "OPAQUE_AGGREGATE" || product.calendarKind === "OPAQUE_POOLED";
  const readUrl = new URL("/api/scheduling/v1/availability/times", aggregate ? url.origin : ORIGIN);
  readUrl.search = new URLSearchParams(aggregate
    ? { owner: ownerKey, appointmentTypeId: product.id, calendarId: product.calendarIds[0], startDate: input.date,
        maxDays: "1", timezone: input.timeZone }
    : { owner: ownerKey, calendarId: specificCalendar ?? "any", appointmentTypeId: product.id, startDate: input.date, timezone: input.timeZone }).toString();
  let payload: unknown;
  try { payload = JSON.parse(await publicRead(readUrl, "application/json", fetchImpl)); }
  catch (error) { if (error instanceof SimulatorAvailabilityError) throw error; throw schemaError("The public simulator calendar returned an invalid availability response"); }
  const envelope = record(payload);
  if (!envelope) throw schemaError("The public simulator calendar did not return a date-keyed response");
  const slots = aggregate || product.specificCalendars ? parseAggregateDates(input, envelope, product.id, maxPartySize) : parseLegacyDate(input, envelope, product.id, maxPartySize);
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: input.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  collected.push(...slots.filter(slot => {
    if (!product.publicHours) return true;
    const minutes = (date: Date) => { const [hour, minute] = clock.format(date).split(":").map(Number); return hour * 60 + minute; };
    return minutes(slot.startsAt) >= product.publicHours.start && minutes(slot.endsAt) <= product.publicHours.end &&
      slot.endsAt.getTime() - slot.startsAt.getTime() === input.durationMinutes * 60_000 && minutes(slot.endsAt) > minutes(slot.startsAt);
  }).map(slot => specificCalendar ? { ...slot, resourceId: specificCalendar,
    sourceId: `${slot.sourceId}:calendar:${specificCalendar}` } : slot)); evidenceUrl = readUrl.href;
  }
  }
  // These are alternatives in one opaque pool. Identical whole intervals are
  // one opening, never extra bays; adjacent/partial intervals are not joined.
  const slots = scoped ? [...new Map(collected.map(slot => {
    const productId = "one-hour-public-pool";
    return [`${slot.startsAt.toISOString()}|${slot.endsAt.toISOString()}`, { ...slot, productId,
      sourceId: `acuity:${input.offering.id}:${productId}:${slot.startsAt.toISOString()}` }];
  })).values()].sort((a,b) => a.startsAt.getTime()-b.startsAt.getTime()) : collected;
  return { slots, complete: true, observedAt: new Date(), evidenceUrl };
}

/** A closed one-hour union, not normalization of contradictory longer labels.
 * The complete published catalog remains hashed, including quarantined rows. */
function oneHourVariants(business: Record<string, unknown>) {
  const types = flattenPublicGroups(business.appointmentTypes);
  // Preserve the legacy parser's existing typed calendar diagnostic when the
  // catalog is malformed; this optional profile cannot preempt that path.
  let calendars:Record<string,unknown>[];
  try { calendars=flattenPublicGroups(business.calendars); } catch { return; }
  if (calendars.length !== 1 || calendars[0].id !== "any" || calendars[0].name !== "Any available" || calendars[0].timezone !== "") return;
  const description = typeof business.description === "string" && business.description.length <= 8_000 ? textContent(parse(business.description)) : "";
  if (!/\bprivate\s+bay\b/iu.test(description) || /\b(?:members?[-\s]+only|membership required)\b/iu.test(description)) return;
  const rentals = types.filter(row => typeof row.name === "string" && namedBayRental(row.name, Number(row.duration)));
  if (rentals.length < 2 || rentals.length > 20 || rentals.some(row => !PUBLIC_ID.test(String(row.id)) ||
      !/^(?:private )?simulator (?:booking|rental) [1-6] hours?$/u.test(normalizePlainName(row.name, 80) ?? "") ||
      row.active !== true || row.private !== false || row.type !== "service" || row.classSize !== null || row.canChooseQuantity !== false ||
      row.paddingBefore !== 0 || row.paddingAfter !== 0 || !Number.isInteger(row.duration) || Number(row.duration) < 60 || Number(row.duration) > 360 ||
      !Array.isArray(row.calendarIDs) || row.calendarIDs.length !== 1 || row.calendarIDs[0] !== "any") ||
      new Set(rentals.map(row=>String(row.id))).size !== rentals.length || new Set(rentals.map(row=>normalizePlainName(row.name,80))).size !== rentals.length) return;
  const selected = rentals.filter(row => row.duration === 60);
  if (selected.length !== 2 || !selected.some(row => /^simulator (?:booking|rental) 1 hour$/u.test(normalizePlainName(row.name,80)!)) ||
      !selected.some(row => /^private simulator (?:booking|rental) 1 hour$/u.test(normalizePlainName(row.name,80)!))) return;
  return { ids: selected.map(row=>String(row.id)).sort(), publicCatalogSha256: createHash("sha256").update(JSON.stringify({
    appointmentTypes: business.appointmentTypes, calendars: business.calendars, description: business.description,
    timezone: business.timezone, includesAdminOnly: business.includesAdminOnly, isExpired: business.isExpired })).digest("hex") };
}

/** Closed public catalog observed with half-hour intermediate rental products.
 * Validate every published rental; expose only the unambiguous full hour.
 * League fees in their separate category never become rental candidates. */
function publicHalfHourSimPool(business: Record<string, unknown>): PublicProduct | null {
  const types = flattenPublicGroups(business.appointmentTypes);
  const expected = new Map([ ["1-hour sim booking", 60], ["1-hour 30 min sim booking", 90], ["2-hour sim booking", 120],
    ["2-hour 30 min sim booking", 150], ["3-hour sim booking", 180], ["3-hour 30 min sim booking", 210], ["4-hour sim booking", 240] ]);
  if (!types.some(row => expected.has(normalizePlainName(row.name, 80) ?? ""))) return null;
  const fail = (): never => { throw sourceError("The public half-hour simulator rental catalog changed"); };
  const groups = record(business.appointmentTypes)!;
  const rentals = Object.entries(groups).filter(([name]) => normalizePlainName(name, 80) === "simulator bookings");
  if (rentals.length !== 1 || Object.keys(groups).some(name => !["simulator bookings", "winter league fees"].includes(normalizePlainName(name, 80) ?? "")) ||
      Object.keys(groups).filter(name => normalizePlainName(name, 80) === "winter league fees").length > 1) return fail();
  const [category, group] = rentals[0], rows = group as Record<string, unknown>[];
  const calendars = flattenPublicGroups(business.calendars);
  if (calendars.length !== 1 || calendars[0].id !== "any" || calendars[0].name !== "Any available" || calendars[0].timezone !== "" ||
      rows.length !== 7 || new Set(types.map(row => String(row.id))).size !== types.length ||
      rows.some(row => !PUBLIC_ID.test(String(row.id)) || row.category !== category || !expected.has(normalizePlainName(row.name, 80) ?? "") ||
        !Number.isInteger(row.duration) || row.duration !== expected.get(normalizePlainName(row.name, 80) ?? "") ||
        row.active !== true || row.private !== false || row.type !== "service" || row.classSize !== null || row.canChooseQuantity !== false ||
        row.paddingBefore !== 0 || row.paddingAfter !== 0 || !Array.isArray(row.calendarIDs) || row.calendarIDs.length !== 1 || row.calendarIDs[0] !== "any") ||
      new Set(rows.map(row => normalizePlainName(row.name, 80))).size !== 7 ||
      types.some(row => !rows.includes(row) && expected.has(normalizePlainName(row.name, 80) ?? ""))) return fail();
  const hour = rows.filter(row => row.duration === 60);
  if (hour.length !== 1) return fail();
  return { id: String(hour[0].id), calendarIds: ["any"], calendarKind: "OPAQUE_POOLED" };
}

// Some clubs publish one service per numbered bay with no duration in
// the label. Require the reviewed service, calendar and venue to agree.
function selectNumberedBays(business: Record<string, unknown>, meta: Record<string, unknown>, ids: string[], duration: number): PublicProduct[] {
  const bays = meta.numberedBays;
  const types = flattenPublicGroups(business.appointmentTypes);
  const calendars = flattenPublicGroups(business.calendars);
  if (business.id !== meta.businessId || business.name !== meta.businessName || !/\bgolf simulators?\b/iu.test(String(business.name)) ||
      duration !== 60 || !Array.isArray(bays) || bays.length !== ids.length || new Set(bays).size !== bays.length)
    throw sourceError("The reviewed simulator bay catalog changed");
  return ids.map((id, i) => {
    const matches = types.filter(row => String(row.id) === id);
    const service = matches[0];
    const resources = calendars.filter(row => row.id === bays[i]);
    const resource = resources[0];
    if (matches.length !== 1 || resources.length !== 1 || !Number.isSafeInteger(bays[i]) ||
        !service.active || service.private !== false || service.duration !== duration || service.type !== "service" ||
        service.classSize !== null || service.canChooseQuantity !== false || service.name !== "Bay " + (i + 1) ||
        !Array.isArray(service.calendarIDs) || service.calendarIDs.length !== 1 || service.calendarIDs[0] !== resource.id ||
        resource.name !== service.name || resource.timezone !== business.timezone)
      throw sourceError("The reviewed simulator product changed bays");
    return { id, calendarIds: ["any"], calendarKind: "OPAQUE_AGGREGATE" };
  });
}

function selectPublicRentalProduct(business: Record<string, unknown>, rentalIds: string[], durationMinutes: number): PublicProduct {
  const types = flattenPublicGroups(business.appointmentTypes);
  const products = types.filter((item) => rentalIds.includes(String(item.id)) && item.duration === durationMinutes && item.active === true && item.private === false && item.type === "service" && item.classSize === null && item.canChooseQuantity === false);
  if (products.length !== 1) throw new SimulatorAvailabilityError("UNSUPPORTED_DURATION", "The official simulator scheduler does not offer an unambiguous public rental for the requested session length");
  const product = products[0];
  const publicNamed = publicNamedRentalProfile(business, product, durationMinutes);
  if (publicNamed) return publicNamed;
  const name = typeof product.name === "string" ? product.name : "";
  // An operator-reviewed ID still needs a current rental identity. League,
  // membership, instruction and fitting appointments are never rental stock.
  const namedBay = namedBayRental(name, durationMinutes);
  const describedSingleBay = describedSingleSimulatorRental(product, durationMinutes);
  const sessionRental = durationOnlySimulatorSession(business, product, durationMinutes);
  const aggregateHours = aggregateRentalHours(name);
  const aggregate = aggregateHours > 0 && aggregateHours * 60 === durationMinutes;
  if (!namedBay && !describedSingleBay && !aggregate && !sessionRental) throw sourceError("The reviewed simulator product is not a public rental");
  const calendarIds = Array.isArray(product.calendarIDs) ? product.calendarIDs.map(String) : [];
  if (calendarIds.includes("any")) {
    if (sessionRental) throw resourceIdentityError(sourceError("The public simulator session needs named bay calendars"),
      { reason: "RENTAL_CALENDARS_INVALID" });
    // This synthetic public resource is an opaque pool, never a named bay or
    // a numeric calendar. Its blank synthetic timezone inherits only the
    // independently verified business timezone under this exact contract.
    const calendars = flattenPublicGroups(business.calendars);
    const rentals = types.filter(item => item.active === true && item.private === false && item.type === "service" &&
      item.classSize === null && item.canChooseQuantity === false && typeof item.name === "string" &&
      namedBayRental(item.name, Number(item.duration)));
    if (calendarIds.length !== 1 || !pooledRentalDuration(name, durationMinutes) || product.paddingBefore !== 0 || product.paddingAfter !== 0 ||
        calendars.length !== 1 || calendars[0].id !== "any" || calendars[0].name !== "Any available" || calendars[0].timezone !== "" ||
        !rentals.length || rentals.some(item => !PUBLIC_ID.test(String(item.id)) || !pooledRentalDuration(String(item.name), Number(item.duration)) ||
          item.paddingBefore !== 0 || item.paddingAfter !== 0 || !Array.isArray(item.calendarIDs) ||
          item.calendarIDs.length !== 1 || item.calendarIDs[0] !== "any") ||
        new Set(rentals.map(item => String(item.id))).size !== rentals.length || new Set(rentals.map(item => item.duration)).size !== rentals.length) {
      throw resourceIdentityError(sourceError("The public simulator pooled calendar contract is not corroborated"),
        { reason: "RENTAL_CALENDARS_INVALID" });
    }
    return { id: String(product.id), calendarIds, calendarKind: "OPAQUE_POOLED" };
  }
  if (!calendarIds.length || calendarIds.length > 40 || calendarIds.some((id) => !PUBLIC_ID.test(id)) || new Set(calendarIds).size !== calendarIds.length) throw resourceIdentityError(
    schemaError("The public simulator rental calendars are missing or ambiguous"), { reason: "RENTAL_CALENDARS_INVALID" });
  let calendars: Record<string, unknown>[];
  try { calendars = flattenPublicGroups(business.calendars).filter((item) => String(item.id) !== "any"); }
  catch (error) {
    if (error instanceof SimulatorAvailabilityError) resourceIdentityFailures.set(error, { reason: "CALENDAR_CATALOG_INVALID" });
    throw error;
  }
  // A duration-only session label earns no opaque pool. Every current real
  // calendar must be explicitly attached and pass the named-bay checks below.
  if (sessionRental && (calendars.length !== calendarIds.length ||
      calendars.some(item => !PUBLIC_ID.test(String(item.id)) || !calendarIds.includes(String(item.id))))) {
    throw resourceIdentityError(sourceError("The public simulator session bay catalog is incomplete"),
      { reason: "RENTAL_CALENDARS_INVALID" });
  }
  const businessName = normalizePlainName(business.name, 120);
  const venueRental = durationMinutes >= 60 && durationLabelledSimRental(name, durationMinutes) &&
    calendarIds.length === 1 && businessName !== undefined && calendars.filter(item => String(item.id) === calendarIds[0]).length === 1 &&
    calendars.some(item => String(item.id) === calendarIds[0] && !numberedBayName(item.name) && normalizePlainName(item.name, 120) === businessName);
  if (aggregate && !namedBay || venueRental) {
    if (!businessName || !venueRental && !hasExplicitHourlyPerBayPricing(business.description) || calendarIds.length !== 1 ||
        types.filter(item => normalizePlainName(item.name, 80) === normalizePlainName(name, 80) && item.duration === durationMinutes).length !== 1) {
      throw resourceIdentityError(sourceError("The public aggregate rental identity is not corroborated"),
        { reason: "AGGREGATE_CORROBORATION_MISSING" });
    }
    const matching = calendars.filter(item => String(item.id) === calendarIds[0]);
    if (matching.length !== 1 || normalizePlainName(matching[0].name, 120) !== businessName ||
        matching[0].timezone !== business.timezone) throw resourceIdentityError(
          sourceError("The public aggregate rental calendar is not the venue calendar"), { reason: "AGGREGATE_CALENDAR_MISMATCH" });
    return { id: String(product.id), calendarIds, calendarKind: "OPAQUE_AGGREGATE",
      ...(venueRental ? { aggregateRentalIdentity: "DURATION_LABELLED_SIM_RENTAL" as const } : {}) };
  }
  for (const id of calendarIds) {
    const matches = calendars.filter((item) => String(item.id) === id);
    if (matches.length !== 1) throw resourceIdentityError(sourceError("The public simulator product belongs to an unverified resource calendar"),
      { reason: "CALENDAR_MATCH_AMBIGUOUS" });
    if (!numberedBayName(matches[0].name) && !(describedSingleBay && calendarIds.length === 1 &&
        normalizePlainName(matches[0].name, 120) === "golf simulator")) {
      const name = normalizePlainName(matches[0].name, 120), venueName = normalizePlainName(business.name, 120);
      throw resourceIdentityError(sourceError("The public simulator product belongs to an unverified resource calendar"),
        { reason: "CALENDAR_NAME_UNVERIFIED", calendarNameKind: !name ? "MISSING_OR_INVALID" : venueName && name === venueName ? "VENUE_NAME" : "OTHER" });
    }
    if (matches[0].timezone !== business.timezone) throw resourceIdentityError(
      sourceError("The public simulator product belongs to an unverified resource calendar"), { reason: "CALENDAR_TIMEZONE_MISMATCH" });
  }
  return { id: String(product.id), calendarIds, calendarKind: "NAMED_BAY" };
}

function normalizePlainName(value: unknown, maxLength: number) {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength || /[<>\u0000-\u001f\u007f]/u.test(value)) return;
  return value.replace(/\s+/gu, " ").trim().toLocaleLowerCase("en-US");
}

function namedBayRental(name: string, durationMinutes: number) {
  if (/\b(?:simulator|bay)\b/iu.test(name) && /\b(?:booking|rental|reservation|time)\b/iu.test(name) &&
      !/\b(?:league|member|lesson|fitting|handicap)\b/iu.test(name)) return true;
  return durationLabelledSimRental(name, durationMinutes);
}

/** A published single bay is a real resource even when it has no bay number.
 * The exact service label, plain public rental description, attached calendar
 * and timezone are rechecked on every read; unrelated/prepaid products stay out. */
function describedSingleSimulatorRental(product: Record<string, unknown>, durationMinutes: number) {
  const hours = normalizePlainName(product.name, 80)?.match(/^golf simulator - (0\.5|[1-4](?:\.5)?) hours?$/u)?.[1];
  const description = product.description;
  return hours !== undefined && Number(hours) * 60 === durationMinutes && typeof description === "string" &&
    description.length <= 4000 && !/[<>]/u.test(description) &&
    /\bsingle bay golf simulator\b/iu.test(description) && /\bavailable for hourly reservation\b/iu.test(description) &&
    !/\b(?:pre[- ]?paid|members?|membership|leagues?|lessons?|fittings?|classes?|not available)\b/iu.test(description);
}

function durationOnlySimulatorSession(business: Record<string, unknown>, product: Record<string, unknown>, durationMinutes: number) {
  // This is a named-bay catalog profile, not a duration-label or synthetic
  // Any Available resource shortcut. Configuration and warm reads rederive it.
  const hours = normalizePlainName(product.name, 80)?.match(/^([1-4](?:\.5)?) hours?$/u)?.[1];
  if (hours === undefined || Number(hours) * 60 !== durationMinutes || durationMinutes % 30 !== 0 ||
      product.category !== "Length of Simulator Session") return false;
  const groups = record(business.appointmentTypes);
  const group = groups?.["Length of Simulator Session"];
  if (!Array.isArray(group) || group.filter(row => row === product).length !== 1 ||
      Object.entries(groups!).some(([key, rows]) => key !== "Length of Simulator Session" && Array.isArray(rows) && rows.includes(product))) return false;
  if (typeof business.description !== "string" || business.description.length > 4_000) return false;
  const visibleText = (node: Node): string => {
    if ("tagName" in node && (["script", "style", "noscript", "template", "form", "input", "textarea", "select"].includes(node.tagName) ||
        node.attrs.some(attr => attr.name === "hidden" || attr.name === "inert" || attr.name === "class" || attr.name === "aria-hidden" && attr.value === "true" ||
          attr.name === "style" && /(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|(?:^|;)\s*opacity\s*:\s*(?:0(?:\.0+)?|\.0+)%?\s*(?:!important\s*)?(?:;|$))/iu.test(attr.value)))) return "";
    if ("value" in node) return node.nodeName === "#text" ? node.value : "";
    return "childNodes" in node ? node.childNodes.map(visibleText).join(" ") : "";
  };
  const description = visibleText(parse(business.description)).replace(/\s+/gu, " ").trim();
  return /^please select your desired length of time, your simulator bay \(or "any available"\), and the desired date\/time\.$/iu.test(description);
}

function numberedBayName(value: unknown) {
  return /^bay [1-9]\d*(?: \(private\))?$/u.test(normalizePlainName(value, 120) ?? "");
}

/** These public profiles bind each returned opening to an identified calendar.
 * A restricted bay never becomes an opaque Any Available result. */
function publicNamedRentalProfile(business: Record<string, unknown>, product: Record<string, unknown>, duration: number): PublicProduct | null {
  const name = normalizePlainName(product.name, 80), venue = normalizePlainName(business.name, 120);
  if (duration !== 60 || product.duration !== 60 || product.active !== true || product.private !== false || product.type !== "service" ||
      product.classSize !== null || product.canChooseQuantity !== false || product.paddingBefore !== 0 || product.paddingAfter !== 0 ||
      !PUBLIC_ID.test(String(product.id)) || typeof product.price !== "string" || !/^\d{1,4}\.\d{2}$/u.test(product.price) || Number(product.price) <= 0 ||
      !venue || !Array.isArray(product.calendarIDs) || !product.calendarIDs.length || product.calendarIDs.length > 8) return null;
  const ids = product.calendarIDs.map(String), calendars = flattenPublicGroups(business.calendars), types = flattenPublicGroups(business.appointmentTypes);
  if (ids.some(id => !PUBLIC_ID.test(id)) || new Set(ids).size !== ids.length ||
      types.filter(row => String(row.id) === String(product.id)).length !== 1 ||
      types.filter(row => normalizePlainName(row.name, 80) === name && row.duration === 60).length !== 1) return null;
  const selected = ids.map(id => calendars.filter(row => String(row.id) === id));
  if (selected.some(rows => rows.length !== 1 || rows[0].timezone !== business.timezone)) return null;
  if (name === "simulator booking 1 hour" && /\bgolf\b/u.test(venue)) {
    const allowed = selected.filter(rows => /^bay [1-9]\d*$/u.test(normalizePlainName(rows[0].name, 80) ?? ""));
    const restricted = selected.filter(rows => /^bay [1-9]\d* - right handed only$/u.test(normalizePlainName(rows[0].name, 80) ?? ""));
    if (!restricted.length || !allowed.length || allowed.length + restricted.length !== ids.length) return null;
    const other = calendars.filter(row => !ids.includes(String(row.id)) && row.id !== "any");
    if (other.some(row => normalizePlainName(row.name, 80) !== "private bay" || row.timezone !== business.timezone) ||
        calendars.filter(row => row.id === "any").some(row => row.name !== "Any available" || row.timezone !== "")) return null;
    return { id: String(product.id), calendarIds: allowed.map(rows => String(rows[0].id)), calendarKind: "NAMED_BAY", specificCalendars: true };
  }
  if (name !== "1 hour" || ids.length !== 1 || calendars.length !== 1) return null;
  const brand = venue.replace(/ golf club$/u, "");
  if (brand === venue || brand.length < 2 || normalizePlainName(selected[0][0].name, 120) !== `${brand} bay`) return null;
  const description = publicDescription(product.description), venueDescription = publicDescription(business.description);
  if (description !== "Golf + multi-sport. Bring your own clubs or use ours." || !venueDescription ||
      /\b(?:membership required|members? only|private inventory)\b/iu.test(venueDescription)) return null;
  const windows = [...venueDescription.matchAll(/\bHourly tee times available ([1-9]|1[0-2])(am|pm)[–-]([1-9]|1[0-2])(am|pm)\./gu)];
  if (windows.length !== 1 || !/\bMembers enjoy 24\/7 access\.$/u.test(venueDescription)) return null;
  const window = windows[0], start = (Number(window[1]) % 12 + (window[2] === "pm" ? 12 : 0)) * 60,
    end = (Number(window[3]) % 12 + (window[4] === "pm" ? 12 : 0)) * 60;
  if (start >= end || end - start < 60) return null;
  return { id: String(product.id), calendarIds: ids, calendarKind: "NAMED_BAY", specificCalendars: true, publicHours: { start, end } };
}

function publicDescription(value: unknown) {
  if (typeof value !== "string" || value.length > 8_000) return;
  let unsafe = false;
  const read = (node: Node): string => {
    if ("tagName" in node && (["script", "style", "template", "noscript", "form", "input", "select", "textarea", "button"].includes(node.tagName) ||
        node.attrs.some(attr => ["hidden", "inert"].includes(attr.name) || attr.name === "aria-hidden" && attr.value === "true" ||
          attr.name === "style" && /display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:\D|$)/iu.test(attr.value)))) unsafe = true;
    return "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(read).join(" ") : "";
  };
  const description = read(parse(value)).replace(/\s+/gu, " ").trim();
  return unsafe ? undefined : description;
}

function pooledRentalDuration(name: string, durationMinutes: number) {
  // Longer published products are validated with the whole pool catalog, but
  // the independent request/configuration duration ceiling remains240minutes.
  const normalized = normalizePlainName(name, 80);
  const hours = normalized?.match(/^simulator (?:booking|rental) ([1-6]) hours?$/u)?.[1];
  const minutes = normalized?.match(/^(30|60|90|120|150|180|210|240) minute simulator reservation$/u)?.[1];
  return hours !== undefined && Number(hours) * 60 === durationMinutes || minutes !== undefined && Number(minutes) === durationMinutes;
}

function durationLabelledSimRental(name: string, durationMinutes: number) {
  // An abbreviated label is corroborated by its exact published duration;
  // other uses of "sim", extra product terms and mismatched hours stay unknown.
  const hours = normalizePlainName(name, 80)?.match(/^(0\.5|[1-4](?:\.5)?) hours? sim rental$/u)?.[1];
  return hours !== undefined && Number(hours) * 60 === durationMinutes;
}

function aggregateRentalHours(value: unknown) {
  const match = normalizePlainName(value, 80)?.match(/^golf time ([1-4]) hours?$/u);
  return match ? Number(match[1]) : 0;
}

function hasExplicitHourlyPerBayPricing(value: unknown) {
  if (typeof value !== "string" || value.length > 4_000) return false;
  const visibleText = (node: Node): string => {
    if ("tagName" in node && ["script", "style", "noscript", "form", "input", "textarea", "select"].includes(node.tagName)) return "";
    if ("value" in node) return node.nodeName === "#text" ? node.value : "";
    return "childNodes" in node ? node.childNodes.map(visibleText).join(" ") : "";
  };
  const description = visibleText(parse(value)).replace(/\s+/gu, " ").trim();
  return description.length <= 2_000 && /\bplaying\s+costs?\s+are\s+per\s+bay\b/iu.test(description) &&
    /\bper\s+hour\s*,?\s*per\s+bay\b/iu.test(description) &&
    !/\b(?:members?[-\s]+only|lessons?|fittings?|leagues?|classes?)\b/iu.test(description);
}

function parseLegacyDate(input: SimulatorAvailabilityInput, envelope: Record<string, unknown>, productId: string, maxPartySize: number | null) {
  if (Object.keys(envelope).length > 1 || (Object.keys(envelope).length === 1 && !Object.hasOwn(envelope, input.date))) throw schemaError("The public simulator calendar did not return the requested date");
  return parseProviderComputedSlots({ input, payload: Object.hasOwn(envelope, input.date) ? envelope[input.date] : [], productId, maxPartySize, sourcePrefix: "acuity" });
}

function parseAggregateDates(input: SimulatorAvailabilityInput, envelope: Record<string, unknown>, productId: string, maxPartySize: number | null) {
  // The public client's selected-day mode returns one explicit date. Its
  // multi-day mode may skip unavailable days, so it is not a calendar span.
  if (!Object.hasOwn(envelope, input.date) || Object.keys(envelope).length !== 1) {
    throw schemaError("The public simulator calendar did not return exactly the requested date");
  }
  const rows = envelope[input.date];
  if (!Array.isArray(rows) || rows.length > 300 || rows.some(row => !record(row) ||
      Object.keys(row).length !== 2 || !Object.hasOwn(row, "time") || !Object.hasOwn(row, "slotsAvailable"))) {
    throw schemaError("The public simulator calendar returned an unrecognized date row");
  }
  return parseProviderComputedSlots({ input, payload: rows, productId, maxPartySize, sourcePrefix: "acuity" });
}

/** Read the existing inert BUSINESS object without evaluating its script.
 * Projection shares the runtime's public rental and resource identity checks. */
export function projectAcuityPublicConfiguration(html: string, sourceUrl: string): AcuityPublicConfiguration | undefined {
  return inspectAcuityPublicConfiguration(html, sourceUrl)?.publicConfiguration;
}

/** The observed public business name binds a newly learned recipe to a venue.
 * Existing configuration projection deliberately retains its original shape. */
export function parseAcuityPublicConfigurationIdentity(html: string, sourceUrl: string) {
  const configuration = projectAcuityPublicConfiguration(html, sourceUrl);
  if (!configuration) return;
  const business = parsePublicBusiness(html);
  if (typeof business.name !== "string" || business.name.trim().length < 2 || business.name.length > 200 ||
      /[<>\u0000-\u001f\u007f]/u.test(business.name)) return;
  return { configuration, venueName: business.name.replace(/\s+/gu, " ").trim() };
}

export async function readAcuityPublicConfiguration(input: { bookingUrl: string; fetchImpl?: typeof fetch }) {
  if (!isAcuityPublicBookingUrl(input.bookingUrl)) throw sourceError("The simulator source is not a public calendar");
  return parseAcuityPublicConfigurationIdentity(await publicRead(new URL(input.bookingUrl), "text/html", input.fetchImpl ?? fetch), input.bookingUrl);
}

type AcuityConfigurationInspection = {
  publicConfiguration?: AcuityPublicConfiguration;
  configurationDiagnostic?: { phase: "CONFIG"; reason: "PUBLIC_PROVIDER_CONFIG_REJECTED"; publicProviderFamily: "ACUITY";
    contractField: "SETTINGS" | "CATALOG" | "RENTAL_IDENTITY" | "PUBLIC_ACCESS" | "RESOURCE_IDENTITY";
    resourceIdentity?: AcuityResourceIdentityDiagnostic };
};

/** Closed rejection reasons expose no raw configuration, identifiers or customer data. */
export function inspectAcuityPublicConfiguration(html: string, sourceUrl: string): AcuityConfigurationInspection | undefined {
  if (!isAcuityPublicBookingUrl(sourceUrl)) return;
  let contractField: NonNullable<AcuityConfigurationInspection["configurationDiagnostic"]>["contractField"] = "SETTINGS";
  const rejected = (): AcuityConfigurationInspection => ({ configurationDiagnostic: {
    phase: "CONFIG", reason: "PUBLIC_PROVIDER_CONFIG_REJECTED", publicProviderFamily: "ACUITY", contractField,
  } });
  if (Buffer.byteLength(html, "utf8") > MAX_RESPONSE_BYTES) return rejected();
  try {
    const ownerKey = new URL(sourceUrl).pathname.split("/").at(-1)!;
    const business = parsePublicBusiness(html);
    if (business.ownerKey !== ownerKey || !PUBLIC_ID.test(String(business.id))) return rejected();
    contractField = "PUBLIC_ACCESS";
    if (business.includesAdminOnly !== false || business.isExpired !== false) return rejected();
    contractField = "CATALOG";
    const types = flattenPublicGroups(business.appointmentTypes);
    contractField = "RENTAL_IDENTITY";
    const halfHourPool = publicHalfHourSimPool(business);
    const publicNamed = types.filter(row => publicNamedRentalProfile(business, row, Number(row.duration)) !== null);
    const candidates = halfHourPool ? types.filter(row => String(row.id) === halfHourPool.id) : publicNamed.length ? publicNamed : types.filter(row =>
      PUBLIC_ID.test(String(row.id)) && Number.isInteger(row.duration) && Number(row.duration) >= 30 && Number(row.duration) <= 240 && Number(row.duration) % 30 === 0 &&
      row.active === true && row.private === false && row.type === "service" && row.classSize === null && row.canChooseQuantity === false &&
      typeof row.name === "string" && (namedBayRental(row.name, Number(row.duration)) ||
        describedSingleSimulatorRental(row, Number(row.duration)) ||
        durationOnlySimulatorSession(business, row, Number(row.duration)) ||
        aggregateRentalHours(row.name) > 0 && aggregateRentalHours(row.name) * 60 === Number(row.duration)));
    contractField = "RENTAL_IDENTITY";
    if (!candidates.length || candidates.length > 20) return rejected();
    contractField = "RESOURCE_IDENTITY";
    const scope = oneHourVariants(business);
    const rentals = halfHourPool ? [{ id: halfHourPool.id, durationMinutes: 60, calendarIds: ["any"], calendarKind: "OPAQUE_POOLED" as const }] : scope ? scope.ids.map(id => ({ id, durationMinutes: 60, calendarIds: ["any"], calendarKind: "OPAQUE_POOLED" as const })) : candidates.map(row => {
      const product = selectPublicRentalProduct(business, [String(row.id)], Number(row.duration));
      return { id: product.id, durationMinutes: Number(row.duration), calendarIds: product.calendarIds,
        ...(product.calendarKind !== "NAMED_BAY" ? { calendarKind: product.calendarKind } : {}),
        ...(product.aggregateRentalIdentity ? { aggregateRentalIdentity: product.aggregateRentalIdentity } : {}) };
    });
    const resourceIds = [...new Set(rentals.flatMap(row => row.calendarIds))];
    const description = typeof business.description === "string" ? textContent(parse(business.description)) : "";
    const capacity = description.match(/up\s+to\s+(\d{1,2})\s+(?:people|players|guests)\s+per\s+bay/iu);
    contractField = "SETTINGS";
    const result = simulatorPublicConfigurationSchema.safeParse({ family: "ACUITY", ownerKey, businessId: String(business.id),
      timeZone: business.timezone, maxPartySize: capacity ? Number(capacity[1]) : null, rentals,
      ...(scope ? { rentalScope: ACUITY_ONE_HOUR_VARIANTS, publicCatalogSha256: scope.publicCatalogSha256 } : {}),
      resources: resourceIds.map(id => ({ id, timeZone: business.timezone })) });
    return result.success && result.data.family === "ACUITY" ? { publicConfiguration: result.data } : rejected();
  } catch (error) {
    if (contractField === "RESOURCE_IDENTITY" && error instanceof SimulatorAvailabilityError && error.code === "UNSUPPORTED_DURATION") {
      contractField = "RENTAL_IDENTITY";
    }
    const result = rejected();
    const resourceIdentity = error instanceof SimulatorAvailabilityError ? resourceIdentityFailures.get(error) : undefined;
    if (contractField === "RESOURCE_IDENTITY" && resourceIdentity) result.configurationDiagnostic!.resourceIdentity = resourceIdentity;
    return result;
  }
}

function parsePublicBusiness(html: string): Record<string, unknown> {
  const scripts: string[] = [];
  const visit = (node: Node) => {
    if ("tagName" in node && node.tagName === "script") scripts.push(textContent(node));
    else if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parse(html));
  const configs: Record<string, unknown>[] = [];
  for (const script of scripts) {
    const assignment = script.match(/\bvar\s+BUSINESS\s*=\s*/u);
    if (!assignment) continue;
    try {
      const expression = parseExpressionAt(script, assignment.index! + assignment[0].length, { ecmaVersion: "latest" });
      if (expression.type !== "ObjectExpression") throw new Error("Expected public JSON");
      const value = record(JSON.parse(script.slice(expression.start, expression.end)));
      if (!value) throw new Error("Expected public JSON");
      configs.push(value);
    } catch { throw schemaError("The public simulator configuration is not a readable JSON object"); }
  }
  if (configs.length !== 1) throw schemaError("The public simulator configuration is missing or ambiguous");
  return configs[0];
}
function flattenPublicGroups(value: unknown) {
  const groups = record(value);
  if (!groups || Object.values(groups).some((group) => !Array.isArray(group))) throw schemaError("The public simulator products or calendars changed");
  const items: unknown[] = Object.values(groups).flatMap((group) => group as unknown[]);
  if (items.length > 100 || items.some((item) => !record(item))) throw schemaError("The public simulator products or calendars are invalid");
  return items as Record<string, unknown>[];
}
function validateInput(input: SimulatorAvailabilityInput) {
  if (!isAcuityPublicBookingUrl(input.offering.bookingUrl)) throw sourceError("The simulator booking source is not an official public calendar");
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(input.date) || !Number.isFinite(Date.parse(`${input.date}T12:00:00Z`)) || new Date(`${input.date}T12:00:00Z`).toISOString().slice(0, 10) !== input.date ||
    !Number.isInteger(input.durationMinutes) || input.durationMinutes < 30 || input.durationMinutes > 240 || input.durationMinutes % 30 !== 0 || !Number.isInteger(input.partySize) || input.partySize < 1 || input.partySize > 8 ||
    !input.offering.id || input.offering.id.length > 200 || (input.offering.maxPartySize !== null && (!Number.isInteger(input.offering.maxPartySize) || input.offering.maxPartySize < 1))) throw new SimulatorAvailabilityError("INVALID_REQUEST", "The simulator availability request is invalid");
  try { new Intl.DateTimeFormat("en-US", { timeZone: input.timeZone }).format(); } catch { throw new SimulatorAvailabilityError("INVALID_REQUEST", "The simulator venue timezone is invalid"); }
  if (input.offering.supportedDurationsMinutes.length && !input.offering.supportedDurationsMinutes.includes(input.durationMinutes)) throw new SimulatorAvailabilityError("UNSUPPORTED_DURATION", "This simulator offering does not support the requested session length");
}
async function publicRead(url: URL, contentType: string, fetchImpl: typeof fetch) {
  let response: Response;
  try { response = await fetchWithProviderTimeout(url, { method: "GET", redirect: "manual", credentials: "omit", cache: "no-store", headers: { Accept: contentType } }, fetchImpl); }
  catch (error) {
    if (error instanceof SimulatorAvailabilityError && ["INVALID_SOURCE", "INVALID_REQUEST", "UNSUPPORTED_PROVIDER", "UNSUPPORTED_DURATION", "PARTY_TOO_LARGE", "PUBLIC_SESSION_REQUIRED", "HTTP_ERROR", "SCHEMA_CHANGED"].includes(error.code)) throw error;
    throw new SimulatorAvailabilityError("HTTP_ERROR", "The public simulator calendar could not be reached", true);
  }
  if (!response.ok) throw new SimulatorAvailabilityError("HTTP_ERROR", "The public simulator calendar could not be read", response.status === 429 || response.status >= 500, response.status, response.headers.get("retry-after"));
  if (response.url && response.url !== url.toString()) throw sourceError("The simulator calendar changed its requested destination");
  if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== contentType) throw schemaError("The public simulator calendar returned an unexpected response type");
  if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES || !response.body) throw schemaError("The simulator calendar response exceeds its supported size or is empty");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let result = "";
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) { await reader.cancel(); throw schemaError("The simulator calendar response exceeds its supported size"); }
      result += decoder.decode(value, { stream: true });
    }
    return result + decoder.decode();
  } catch (error) { if (error instanceof SimulatorAvailabilityError) throw error; throw new SimulatorAvailabilityError("HTTP_ERROR", "The public simulator calendar response could not be read", true); }
  finally { reader.releaseLock(); }
}
function record(value: unknown): Record<string, unknown> | null { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null; }
function textContent(node: Node): string { return "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(textContent).join(" ") : ""; }
function schemaError(message: string) { return new SimulatorAvailabilityError("SCHEMA_CHANGED", message); }
function sourceError(message: string) { return new SimulatorAvailabilityError("INVALID_SOURCE", message); }
