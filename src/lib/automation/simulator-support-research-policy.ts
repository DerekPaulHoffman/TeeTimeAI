import { z } from "zod";
import { getSafeCustomerBookingUrl } from "@/lib/email/customer-booking-url";
import { classifySimulatorSupportFailure, readSafeSimulatorSupportFailure, type SimulatorSupportFailure } from "./simulator-support-failure";
import { isAcuityPublicResearchRoot, isSimulatorPublicConfigurationSource, knownSimulatorPublicConfigurationFamily, simulatorPublicConfigurationSchema } from "@/lib/simulators/providers/public-configuration";
import { blockedResourceDiagnosticsSchema } from "./simulator-blocked-resources";
import { simulatorPageSurfacesSchema } from "./simulator-page-surfaces";
import { isSquarePublicServiceCatalogUrl } from "./square-public-read-policy";

export const SIMULATOR_RESEARCH_MAX_READS = 6;
export const SIMULATOR_RESEARCH_IMPLEMENTATION_VERSION = "public-calendar-document-scoped-evidence-v42";
export function getSimulatorResearchImplementationVersion(url: string) {
  const family = knownSimulatorPublicConfigurationFamily(url);
  if (family === "TEESHEET" || family === "UPPER_HAND" || family === "YOUR_GOLF_BOOKING") return "public-calendar-provider-api-configuration-v1";
  return knownSimulatorPublicConfigurationFamily(url) ? "public-calendar-known-readers-official-venue-links-v4" : SIMULATOR_RESEARCH_IMPLEMENTATION_VERSION;
}
export const SIMULATOR_RESEARCH_SOURCE_NAMES = ["official", "booking", "booking-root", "evidence"] as const;
export type SimulatorResearchSource = (typeof SIMULATOR_RESEARCH_SOURCE_NAMES)[number];
const researchSource = z.enum([...SIMULATOR_RESEARCH_SOURCE_NAMES, "link"]);
const safeUrl = z.string().refine(value => Boolean(getSafeCustomerBookingUrl(value))).transform(value => {
  const url = new URL(value);
  // A challenge redirect is evidence of denial, never a reusable credential.
  let changed = false;
  for (const key of [...url.searchParams.keys()]) if (/^(?:__cf_chl_|cf_chl_)/iu.test(key)) {
    url.searchParams.delete(key); changed = true;
  }
  return changed ? url.href : value;
});
function routeIdentity(value: string) { const url = new URL(value); url.hash = ""; return url.href; }
const safeFailure = z.custom<SimulatorSupportFailure>(value => readSafeSimulatorSupportFailure(value) !== null)
  .transform(value => readSafeSimulatorSupportFailure(value)!);
const publicNumericId = z.string().regex(/^[1-9][0-9]{0,9}$/u).refine(value => Number(value) <= 1_000_000_000);
const candidateMetadata = z.object({
  venueId: publicNumericId.optional(),
  venueStatusState: z.enum(["LIVE", "OTHER"]).optional(),
  candidateCount: z.number().int().min(1).max(100),
  candidatesTruncated: z.boolean(),
  candidates: z.array(z.object({
    publicOptionId: publicNumericId, nameMatchesPublicRate: z.boolean(), disabled: z.boolean(), waitlisted: z.boolean(),
    duration: z.number().int().min(1).max(48), durationTypeToken: z.string().regex(/^[a-z0-9_-]{1,32}$/u),
    minDurationSlots: z.number().int().min(1).max(48), maxDurationSlots: z.number().int().min(1).max(48),
    minPlayers: z.number().int().min(1).max(20).nullable().optional(),
    maxPlayers: z.number().int().min(1).max(20).nullable().optional(),
    bufferMinutes: z.number().int().min(0).max(1440), hasRestrictions: z.boolean(), requiresPerks: z.boolean(),
  }).strict().refine(row => row.minDurationSlots <= row.maxDurationSlots &&
    (typeof row.minPlayers !== "number" || typeof row.maxPlayers !== "number" || row.minPlayers <= row.maxPlayers))).min(1).max(8),
  resourceCount: z.number().int().min(0).max(40), resourcesTruncated: z.boolean(),
  resources: z.array(z.object({ id: publicNumericId, rangeId: publicNumericId,
    optionIds: z.array(publicNumericId).max(8), appliedOptionIds: z.array(publicNumericId).max(8),
    hasRestrictedTimes: z.boolean(),
  }).strict().refine(row => row.optionIds.length + row.appliedOptionIds.length > 0)).max(8),
  rangeCount: z.number().int().min(0).max(20), rangesTruncated: z.boolean(),
  ranges: z.array(z.object({
    id: publicNumericId, slugIsBays: z.boolean(), bookable: z.boolean(),
    slotDurationMinutes: z.number().int().min(1).max(240), slotIntervalMinutes: z.number().int().min(1).max(240),
    slotIntervalStart: z.number().int().min(0).max(1440), assumeOpen: z.boolean(),
    bookingUiIsStandard: z.boolean(), customerBookingUiIsSlots: z.boolean(),
    maxBookAheadValue: z.number().int().min(1).max(365), maxBookAheadUnitToken: z.string().regex(/^[a-z0-9_-]{1,32}$/u),
    hasOpeningTimeRestrictions: z.boolean(),
    openingHoursFormat: z.enum(["EMPTY", "WEEKLY_OR_DATED", "OTHER"]).optional(),
  }).strict()).max(8),
}).strict().refine(entry => {
  const candidateIds = entry.candidates.map(row => row.publicOptionId);
  const resourceIds = entry.resources.map(row => row.id);
  const rangeIds = entry.ranges.map(row => row.id);
  const referencedRangeIds = new Set(entry.resources.map(row => row.rangeId));
  return entry.candidateCount >= entry.candidates.length && entry.candidatesTruncated === (entry.candidateCount > entry.candidates.length) &&
    entry.resourceCount >= entry.resources.length && entry.resources.length === Math.min(entry.resourceCount, 8) &&
    entry.resourcesTruncated === (entry.resourceCount > entry.resources.length) &&
    entry.rangeCount >= entry.ranges.length && entry.rangesTruncated === (entry.rangeCount > entry.ranges.length) &&
    (entry.resourceCount > 0) === (entry.rangeCount > 0) &&
    (entry.rangeCount > entry.ranges.length ? entry.resourcesTruncated : true) &&
    new Set(candidateIds).size === candidateIds.length && new Set(resourceIds).size === resourceIds.length &&
    new Set(rangeIds).size === rangeIds.length && referencedRangeIds.size === rangeIds.length &&
    rangeIds.every(id => referencedRangeIds.has(id)) &&
    entry.resources.every(row => rangeIds.includes(row.rangeId) &&
      new Set(row.optionIds).size === row.optionIds.length && new Set(row.appliedOptionIds).size === row.appliedOptionIds.length &&
      [...row.optionIds, ...row.appliedOptionIds].every(id => candidateIds.includes(id)));
});
const configurationDiagnostic = z.object({
  phase: z.enum(["CONFIG", "VENUE", "RANGES", "RENTALS", "RESOURCES"]),
  reason: z.enum(["CONFIG_SHAPE", "CONFIG_NUMBER", "CONFIG_STRING", "CONFIG_BOOLEAN", "CONFIG_ARRAY", "CONFIG_IDENTITY", "CONFIG_NO_ELIGIBLE_RENTALS",
    "PUBLIC_PROVIDER_HTTP_ERROR", "PUBLIC_PROVIDER_CONFIG_REJECTED", "PUBLIC_PROVIDER_CATALOG_AMBIGUOUS", "PUBLIC_PROVIDER_NO_ONE_HOUR_RENTAL"]),
  publicProviderFamily: z.enum(["TEESHEET", "UPPER_HAND", "ACUITY", "USCHEDULE"]).optional(),
  uscheduleRental: z.object({
    serviceCount: z.number().int().min(0).max(100), selectedServiceCount: z.number().int().min(0).max(100),
    selectedServiceId: z.string().regex(/^[1-9]\d{0,9}$/u).optional(),
    selectedServiceLabelKind: z.enum(["DEFAULT", "HOURLY", "ONE_HOUR", "OTHER"]).optional(),
    selectedServiceLabelShape: z.enum(["SIMULATOR_RENTAL_WITH_SUFFIX", "PUBLIC_TEE_TIMES", "OTHER"]).optional(),
    durationSelectorState: z.enum(["MISSING", "PRESENT"]),
    durationCount: z.number().int().min(0).max(20), selectedDurationCount: z.number().int().min(0).max(20),
    selectedDurationMinutes: z.number().int().min(1).max(1440).optional(),
    durationOptionsMinutes: z.array(z.number().int().min(1).max(1440)).min(1).max(20).optional(),
    resourceSelectorCount: z.number().int().min(0).max(100), locationSelectorCount: z.number().int().min(0).max(100),
    locationControl: z.object({
      optionCount: z.number().int().min(0).max(100), selectedCount: z.number().int().min(0).max(100),
      selectedValueKind: z.enum(["NONE", "MULTIPLE", "EMPTY", "PUBLIC_ID", "OTHER"]),
      catalogState: z.enum(["STATIC_UNIQUE_OPTIONS", "UNSAFE_NODE", "INVALID_STRUCTURE", "INVALID_VALUES"]),
    }).strict().refine(v => v.selectedCount <= v.optionCount &&
      (v.selectedValueKind === "NONE") === (v.selectedCount === 0) &&
      (v.selectedValueKind === "MULTIPLE") === (v.selectedCount > 1)).optional(),
    resourceControl: z.object({
      optionCount: z.number().int().min(0).max(100), selectedCount: z.number().int().min(0).max(100),
      resourceValueCount: z.number().int().min(0).max(100), anyValueCount: z.number().int().min(0).max(100),
      selectedState: z.enum(["NONE", "MULTIPLE", "ANY", "RESOURCE", "INVALID"]),
      catalogState: z.enum(["STATIC_UNIQUE_OPTIONS", "UNSAFE_NODE", "INVALID_STRUCTURE", "INVALID_VALUES"]).optional(),
      linkage: z.object({
        groupIdState: z.enum(["VALID", "INVALID"]),
        sectionState: z.enum(["LINKED", "UNLINKED", "MISSING_OR_AMBIGUOUS"]),
        labelState: z.enum(["SIMULATORS", "MISSPELLED_SIMULATORS", "OTHER", "MISSING_OR_AMBIGUOUS", "UNSAFE"]),
      }).strict().refine(v => v.groupIdState !== "INVALID" || v.labelState === "OTHER").optional(),
    }).strict().refine(v => v.selectedCount <= v.optionCount && v.resourceValueCount + v.anyValueCount <= v.optionCount &&
      (v.selectedState === "NONE") === (v.selectedCount === 0) &&
      (v.selectedState === "MULTIPLE") === (v.selectedCount > 1) &&
      (v.selectedState !== "ANY" || v.anyValueCount > 0) &&
      (v.selectedState !== "RESOURCE" || v.resourceValueCount > 0)).optional(),
    groupSelectorCount: z.number().int().min(0).max(100), pooledRowCount: z.number().int().min(0).max(25),
    pooledResourceState: z.enum(["NO_ROWS", "ZERO", "OTHER_OR_MISSING"]),
  }).strict().refine(v => v.selectedServiceCount <= v.serviceCount && v.selectedDurationCount <= v.durationCount &&
    (v.selectedServiceId === undefined || v.selectedServiceCount === 1) &&
    (v.selectedServiceLabelKind !== undefined) === (v.selectedServiceCount === 1) &&
    (v.selectedServiceLabelShape === undefined || v.selectedServiceLabelKind === "OTHER") &&
    (v.selectedDurationMinutes === undefined || v.selectedDurationCount === 1) &&
    (v.durationSelectorState !== "MISSING" || v.durationCount === 0) &&
    (!v.durationOptionsMinutes || v.durationOptionsMinutes.length === v.durationCount) &&
    (!v.resourceControl || v.resourceSelectorCount === 1) &&
    (!v.locationControl || v.locationSelectorCount === 1) &&
    (v.pooledResourceState === "NO_ROWS") === (v.pooledRowCount === 0)).optional(),
  httpStatus: z.number().int().min(100).max(599).optional(),
  contractField: z.enum(["SETTINGS", "CATALOG", "RENTAL_IDENTITY", "PUBLIC_ACCESS", "DURATION", "RESOURCE_IDENTITY"]).optional(),
  resourceIdentity: z.object({
    reason: z.enum(["RENTAL_CALENDARS_INVALID", "CALENDAR_CATALOG_INVALID", "CALENDAR_MATCH_AMBIGUOUS", "CALENDAR_NAME_UNVERIFIED",
      "CALENDAR_TIMEZONE_MISMATCH", "AGGREGATE_CORROBORATION_MISSING", "AGGREGATE_CALENDAR_MISMATCH"]),
    calendarNameKind: z.enum(["MISSING_OR_INVALID", "VENUE_NAME", "OTHER"]).optional(),
  }).strict().refine(entry => (entry.reason === "CALENDAR_NAME_UNVERIFIED") === (entry.calendarNameKind !== undefined)).optional(),
  maintenanceModeState: z.enum(["FALSE", "TRUE", "NULL", "MISSING", "INVALID"]).optional(),
  field: z.object({
    path: z.enum(["props", "props.pageProps", "initialReduxState", "venue", "ranges", "ranges.items", "ranges.items[]", "bays", "bays.bayOptions", "bays.bayOptions[]", "bays.bayOptions[].restrictions", "bays.bayOptions[].appliedRequiredPerks", "bays.items", "bays.items[]"]),
    expectedType: z.enum(["OBJECT", "ARRAY"]),
    actualType: z.enum(["MISSING", "NULL", "OBJECT", "ARRAY", "STRING", "NUMBER", "BOOLEAN", "OTHER"]),
  }).strict().optional(),
  rejectedRentalOptions: z.array(z.object({
    publicOptionId: publicNumericId.optional(),
    adminOnlyState: z.enum(["FALSE", "TRUE", "NULL", "MISSING", "INVALID"]),
    typeToken: z.string().regex(/^[a-z0-9_-]{1,32}$/u).optional(),
    categoryToken: z.string().regex(/^[a-z0-9_-]{1,32}$/u).optional(),
    categoryState: z.enum(["MISSING", "NULL", "NON_STRING", "FILTERED_STRING", "TOKEN"]).optional(),
    reason: z.enum(["ADMIN_ONLY_NOT_FALSE", "TYPE_NOT_SIMULATOR", "CATEGORY_NOT_BAYTIME", "VENUE_MISMATCH"]),
  }).strict().refine(row => {
    // Legacy omissions stay unknown. New closed states apply only to the
    // category predicate and must agree with the existing token projection.
    if (row.categoryState !== undefined && (row.reason !== "CATEGORY_NOT_BAYTIME" ||
      row.adminOnlyState !== "FALSE" || (row.categoryState === "TOKEN") !== (row.categoryToken !== undefined))) return false;
    if (row.adminOnlyState !== "FALSE") return row.reason === "ADMIN_ONLY_NOT_FALSE" &&
      !row.publicOptionId && !row.typeToken && !row.categoryToken;
    if (row.reason === "TYPE_NOT_SIMULATOR") return row.typeToken !== "simulator";
    if (row.reason === "CATEGORY_NOT_BAYTIME") return row.typeToken === "simulator" && row.categoryToken !== "baytime";
    return row.reason === "VENUE_MISMATCH" && row.typeToken === "simulator" && row.categoryToken === "baytime";
  })).max(8).optional(),
  optionCount: z.number().int().min(0).max(100).optional(),
  rejectedRentalOptionsTruncated: z.boolean().optional(),
  candidateMetadata: candidateMetadata.optional(),
}).strict().refine(entry => entry.reason === "CONFIG_NO_ELIGIBLE_RENTALS" ?
  entry.phase === "RENTALS" && entry.optionCount !== undefined && entry.rejectedRentalOptions !== undefined &&
  entry.rejectedRentalOptions.length === Math.min(entry.optionCount, 8) &&
  entry.rejectedRentalOptionsTruncated === (entry.optionCount > 8) && entry.field === undefined &&
  (!entry.candidateMetadata || (entry.candidateMetadata.candidateCount <= entry.optionCount &&
    (!entry.candidateMetadata.candidatesTruncated || entry.rejectedRentalOptionsTruncated === true) &&
    (() => {
      const retainedIds = entry.rejectedRentalOptions!.filter(row => row.adminOnlyState === "FALSE" &&
        row.typeToken === "simulator" && row.reason === "CATEGORY_NOT_BAYTIME" &&
        row.categoryState === "NULL").map(row => row.publicOptionId);
      const projectedIds = entry.candidateMetadata!.candidates.map(row => row.publicOptionId);
      return retainedIds.length === projectedIds.length &&
        retainedIds.every((id, index) => id !== undefined && id === projectedIds[index]);
    })())) :
  entry.rejectedRentalOptions === undefined && entry.optionCount === undefined &&
    entry.rejectedRentalOptionsTruncated === undefined && entry.candidateMetadata === undefined)
  .refine(entry => entry.reason.startsWith("PUBLIC_PROVIDER_") ? entry.phase === "CONFIG" && entry.publicProviderFamily !== undefined &&
    entry.field === undefined && entry.maintenanceModeState === undefined && (entry.reason === "PUBLIC_PROVIDER_HTTP_ERROR"
      ? entry.httpStatus !== undefined && entry.contractField === undefined
      : entry.httpStatus === undefined && entry.contractField !== undefined)
    : entry.publicProviderFamily === undefined && entry.httpStatus === undefined && entry.contractField === undefined)
  .refine(entry => entry.resourceIdentity === undefined || entry.reason === "PUBLIC_PROVIDER_CONFIG_REJECTED" &&
    entry.publicProviderFamily === "ACUITY" && entry.contractField === "RESOURCE_IDENTITY")
  .refine(entry => entry.uscheduleRental === undefined || entry.reason === "PUBLIC_PROVIDER_CONFIG_REJECTED" &&
    entry.publicProviderFamily === "USCHEDULE" && entry.contractField === "RENTAL_IDENTITY");
const renderWarning = z.enum(["SECONDARY_REQUEST_BUDGET_EXHAUSTED", "SECONDARY_ASSET_BODY_LIMIT_EXCEEDED", "SECONDARY_STYLESHEET_URL_REJECTED", "SECONDARY_REQUESTS_BLOCKED", "MAIN_DOCUMENT_HTTP_ERROR"]);
const bodyLimitDiagnostic = z.object({
  resourceKind: z.enum(["SECONDARY_SCRIPT", "SECONDARY_STYLESHEET"]),
  phase: z.enum(["TRANSPORT_HEADERS", "TRANSPORT_BODY", "COLLECTOR_HEADERS", "COLLECTOR_BODY"]),
  observedSizeBand: z.enum(["OVER_LIMIT_UP_TO_2X", "OVER_2X_UP_TO_4X", "OVER_4X", "UNKNOWN"]),
  count: z.number().int().min(1).max(32),
}).strict();
const bodyLimitDiagnostics = z.array(bodyLimitDiagnostic).min(1).max(8).refine(entries =>
  entries.reduce((sum, entry) => sum + entry.count, 0) <= 32 &&
  new Set(entries.map(entry => `${entry.resourceKind}:${entry.phase}:${entry.observedSizeBand}`)).size === entries.length);
const blockedRequestPathWords = new Set(["api", "booking", "changefield", "availability", "calendar", "times", "public", "schedule", "slots", ":value"]);
const blockedRequestDiagnostic = z.object({
  state: z.literal("NOT_EXECUTED"), resourceKind: z.enum(["XHR", "FETCH"]),
  method: z.enum(["POST", "PUT", "PATCH", "DELETE", "OTHER"]), reason: z.literal("METHOD_NOT_ALLOWED"),
  pathShape: z.string().max(120).refine(path => path === "/" || path.startsWith("/") && (() => {
    const parts = path.slice(1).split("/");
    return parts.length <= 9 && parts.every((part, index) => blockedRequestPathWords.has(part) ||
      part === ":more" && index === parts.length - 1 && parts.length === 9);
  })()),
  count: z.number().int().min(1).max(32),
}).strict();
const blockedRequestDiagnostics = z.array(blockedRequestDiagnostic).min(1).max(8).refine(entries =>
  entries.reduce((sum, entry) => sum + entry.count, 0) <= 32 &&
  new Set(entries.map(entry => `${entry.resourceKind}:${entry.method}:${entry.reason}:${entry.pathShape}`)).size === entries.length);
const failedReadDiagnostics = z.object({
  bodyLimitDiagnostics: bodyLimitDiagnostics.optional(), bodyLimitDiagnosticsTruncated: z.literal(true).optional(),
  blockedRequestDiagnostics: blockedRequestDiagnostics.optional(), blockedRequestDiagnosticsTruncated: z.literal(true).optional(),
  blockedResourceDiagnostics: blockedResourceDiagnosticsSchema.optional(), blockedResourceDiagnosticsTruncated: z.literal(true).optional(),
}).strict().refine(value => Boolean(value.bodyLimitDiagnostics || value.blockedRequestDiagnostics || value.blockedResourceDiagnostics) &&
  (!value.bodyLimitDiagnosticsTruncated || Boolean(value.bodyLimitDiagnostics)) &&
  (!value.blockedRequestDiagnosticsTruncated || Boolean(value.blockedRequestDiagnostics)) &&
  (!value.blockedResourceDiagnosticsTruncated || Boolean(value.blockedResourceDiagnostics)));

/** Older writers attached successful-page diagnostics to rendered redirects or
 * denials. Preserve those bounded facts separately, without changing the read
 * outcome, HTTP status, source, counters, clocks, or admission predicates. */
function separateFailedReadDiagnostics(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const entry = value as Record<string, unknown>;
  if (entry.rendered !== true || entry.outcome !== "READ" || typeof entry.httpStatus !== "number" ||
      entry.httpStatus < 300 || entry.httpStatus > 599 || entry.failedReadDiagnostics !== undefined) return value;
  const keys = ["bodyLimitDiagnostics", "bodyLimitDiagnosticsTruncated", "blockedRequestDiagnostics",
    "blockedRequestDiagnosticsTruncated", "blockedResourceDiagnostics", "blockedResourceDiagnosticsTruncated"];
  if (!keys.some(key => Object.hasOwn(entry, key))) return value;
  const normalized = { ...entry }, diagnostics: Record<string, unknown> = {};
  for (const key of keys) if (Object.hasOwn(entry, key)) { diagnostics[key] = entry[key]; delete normalized[key]; }
  return { ...normalized, failedReadDiagnostics: diagnostics };
}
const publicReadEvidence = z.object({
  sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/i),
  accessControlsObserved: z.literal(true),
  accessControls: z.array(z.enum(["CAPTCHA_OR_CHALLENGE", "ACCOUNT_REQUIRED", "QUEUE"])).max(3),
  method: z.enum(["HTTP", "BROWSER"]), renderComplete: z.boolean().optional(),
}).strict();
const observation = z.object({
  source: researchSource, requestedUrl: safeUrl, sourceUrl: safeUrl,
  sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/iu).optional(),
  observedAt: z.string().datetime(), httpStatus: z.number().int().min(0).max(599), rendered: z.boolean(),
  collectorObservedAt: z.string().datetime().optional(),
  outcome: z.enum(["READ", "NETWORK_FAILED", "CAPACITY_BUSY", "HARD_FAILED"]),
  requestId: z.string().uuid().optional(), failure: safeFailure.optional(),
  publicReadEvidence: publicReadEvidence.optional(),
  researchImplementationVersion: z.string().regex(/^[a-z0-9-]{1,80}$/u).optional(),
  renderWarning: renderWarning.optional(), configurationDiagnostic: configurationDiagnostic.optional(),
  bodyLimitDiagnostics: bodyLimitDiagnostics.optional(), bodyLimitDiagnosticsTruncated: z.literal(true).optional(),
  blockedRequestDiagnostics: blockedRequestDiagnostics.optional(), blockedRequestDiagnosticsTruncated: z.literal(true).optional(),
  blockedResourceDiagnostics: blockedResourceDiagnosticsSchema.optional(), blockedResourceDiagnosticsTruncated: z.literal(true).optional(),
  failedReadDiagnostics: failedReadDiagnostics.optional(),
  publicConfiguration: simulatorPublicConfigurationSchema.optional(),
  pageSurfaces: simulatorPageSurfacesSchema.optional(),
  renderActivation: z.literal("PASSIVE_POINTER_AND_SCROLL").optional(),
}).strict().refine(entry => entry.outcome === "HARD_FAILED" ? Boolean(entry.requestId && entry.failure && entry.httpStatus === 0) :
  !entry.failure || Boolean(entry.requestId && entry.httpStatus === 0 && ["NETWORK_FAILED", "CAPACITY_BUSY"].includes(entry.outcome)))
  .refine(entry => !entry.sourceFingerprint || !entry.publicReadEvidence || entry.sourceFingerprint === entry.publicReadEvidence.sourceFingerprint)
  .refine(entry => !entry.publicReadEvidence || Boolean(entry.requestId && entry.outcome === "READ" &&
    entry.publicReadEvidence.method === (entry.rendered ? "BROWSER" : "HTTP")))
  .refine(entry => !entry.failedReadDiagnostics || Boolean(entry.rendered && entry.outcome === "READ" &&
    entry.httpStatus >= 300 && entry.httpStatus <= 599 && entry.publicReadEvidence?.accessControlsObserved === true &&
    !entry.publicReadEvidence.accessControls.length &&
    (!entry.failedReadDiagnostics.bodyLimitDiagnostics || entry.renderWarning?.startsWith("SECONDARY_") &&
      entry.publicReadEvidence.renderComplete === false)))
  .refine(entry => !entry.renderActivation || entry.rendered && entry.outcome === "READ")
  .refine(entry => !entry.pageSurfaces || Boolean(entry.outcome === "READ" && entry.httpStatus >= 200 && entry.httpStatus < 300 &&
    entry.publicReadEvidence?.accessControlsObserved === true && entry.publicReadEvidence.accessControls.length === 0))
  .refine(entry => !entry.publicConfiguration || Boolean(entry.sourceFingerprint && entry.outcome === "READ" &&
    entry.httpStatus >= 200 && entry.httpStatus < 300 && entry.publicReadEvidence?.accessControlsObserved === true &&
    !entry.publicReadEvidence.accessControls.length && isSimulatorPublicConfigurationSource(entry.publicConfiguration, entry.sourceUrl)))
  .refine(entry => !entry.bodyLimitDiagnosticsTruncated || Boolean(entry.bodyLimitDiagnostics))
  .refine(entry => !entry.blockedRequestDiagnosticsTruncated || Boolean(entry.blockedRequestDiagnostics))
  .refine(entry => !entry.blockedResourceDiagnosticsTruncated || Boolean(entry.blockedResourceDiagnostics))
  .refine(entry => !entry.blockedResourceDiagnostics || Boolean(entry.rendered && entry.outcome === "READ" &&
    entry.httpStatus >= 200 && entry.httpStatus < 300 && entry.publicReadEvidence?.accessControlsObserved === true &&
    !entry.publicReadEvidence.accessControls.length))
  .refine(entry => !entry.blockedRequestDiagnostics || Boolean(entry.rendered && entry.outcome === "READ" &&
    entry.httpStatus >= 200 && entry.httpStatus < 300 && entry.publicReadEvidence?.accessControlsObserved === true &&
    !entry.publicReadEvidence.accessControls.length))
  .refine(entry => !entry.bodyLimitDiagnostics || Boolean(entry.rendered && entry.outcome === "READ" &&
    entry.httpStatus >= 200 && entry.httpStatus < 300 && entry.renderWarning?.startsWith("SECONDARY_") &&
    entry.publicReadEvidence?.renderComplete === false));
const stateSchema = z.object({
  version: z.literal(1), sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/i),
  readCount: z.number().int().min(0).max(SIMULATOR_RESEARCH_MAX_READS),
  history: z.array(observation).max(SIMULATOR_RESEARCH_MAX_READS),
  links: z.array(safeUrl).max(30), bookingLinks: z.array(safeUrl).max(30).default([]), linkBaseUrl: safeUrl.nullable(),
  bookingLinkRoles: z.array(z.object({ url: safeUrl, observedAt: z.string().datetime() }).strict()).max(30).optional(),
  venueLinkRoles: z.array(z.object({ url: safeUrl, observedAt: z.string().datetime() }).strict()).max(30).optional(),
  lastRecoveredFailureRequestId: z.string().uuid().optional(),
  inFlight: z.object({ requestId: z.string().uuid(), startedAt: z.string().datetime(), expiresAt: z.string().datetime(),
    source: researchSource, url: safeUrl, rendered: z.boolean() }).strict().nullable(),
}).strict().refine(state => state.history.length + (state.inFlight ? 1 : 0) === state.readCount && state.bookingLinks.every(url => state.links.includes(url)) &&
  (!state.bookingLinkRoles || new Set(state.bookingLinkRoles.map(role => role.url)).size === state.bookingLinkRoles.length &&
    state.bookingLinkRoles.every(role => state.bookingLinks.includes(role.url))) &&
  (!state.venueLinkRoles || new Set(state.venueLinkRoles.map(role => role.url)).size === state.venueLinkRoles.length &&
    state.venueLinkRoles.every(role => state.links.includes(role.url) && !state.bookingLinks.includes(role.url))));
export type SimulatorResearchState = z.infer<typeof stateSchema>;
/** A mutable state fingerprint cannot relabel observations from an adopted legacy source. */
export function getSimulatorResearchObservationFingerprint(entry: SimulatorResearchState["history"][number], state: SimulatorResearchState, originalFingerprint: string | undefined) {
  return entry.sourceFingerprint ?? entry.publicReadEvidence?.sourceFingerprint ??
    (originalFingerprint === state.sourceFingerprint ? state.sourceFingerprint : null);
}
const blockedResearchRoute = z.object({ url: safeUrl, rendered: z.boolean(), httpStatus: z.number().int().min(0).max(599),
  failure: safeFailure.optional(),
  researchImplementationVersion: z.string().regex(/^[a-z0-9-]{1,80}$/u).optional(),
  renderWarning: renderWarning.optional(), configurationDiagnostic: configurationDiagnostic.optional(),
  bodyLimitDiagnostics: bodyLimitDiagnostics.optional(), bodyLimitDiagnosticsTruncated: z.literal(true).optional(),
  blockedResourceDiagnostics: blockedResourceDiagnosticsSchema.optional(), blockedResourceDiagnosticsTruncated: z.literal(true).optional(),
  failedReadDiagnostics: failedReadDiagnostics.optional(),
  observedAt: z.string().datetime().optional(), requestId: z.string().uuid().optional(), outcome: z.literal("READ").optional(),
  accessControlsObserved: z.literal(true).optional(),
  accessControls: z.array(z.enum(["CAPTCHA_OR_CHALLENGE", "ACCOUNT_REQUIRED", "QUEUE"])).max(3).optional(),
  renderComplete: z.boolean().optional(),
}).strict().refine(route => !route.blockedResourceDiagnosticsTruncated || Boolean(route.blockedResourceDiagnostics))
  .refine(route => !route.failedReadDiagnostics || Boolean(route.rendered && route.outcome === "READ" &&
    route.httpStatus >= 300 && route.httpStatus <= 599 && route.accessControlsObserved === true && route.accessControls?.length === 0 &&
    (!route.failedReadDiagnostics.bodyLimitDiagnostics || route.renderWarning?.startsWith("SECONDARY_") && route.renderComplete === false)))
  .refine(route => !route.blockedResourceDiagnostics || Boolean(route.rendered && route.outcome === "READ" &&
    route.httpStatus >= 200 && route.httpStatus < 300 && route.accessControlsObserved === true && route.accessControls?.length === 0))
  .refine(route => !route.bodyLimitDiagnosticsTruncated || Boolean(route.bodyLimitDiagnostics))
  .refine(route => !route.bodyLimitDiagnostics || Boolean(route.rendered && route.outcome === "READ" &&
    route.httpStatus >= 200 && route.httpStatus < 300 && route.renderWarning?.startsWith("SECONDARY_") &&
    route.renderComplete === false));
const researchFailureMemory = z.object({ version: z.literal(1), sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/iu),
  routes: z.array(blockedResearchRoute).max(64),
}).strict();
export type SimulatorResearchBlockedRoute = z.infer<typeof blockedResearchRoute>;
export type SimulatorResearchFailureMemory = z.infer<typeof researchFailureMemory>;
export const isSimulatorResearchToolingFailure = (route: SimulatorResearchBlockedRoute) => route.httpStatus === 0 &&
  route.failure?.stage === "PUBLIC_READ" && ["BUDGET", "BROWSER", "TOOLING", "UNKNOWN"].includes(route.failure.category);
export const isProtectedSimulatorResearchDenial = (route: SimulatorResearchBlockedRoute) => [401, 403, 404].includes(route.httpStatus) ||
  (route.accessControls?.length ?? 0) > 0 || Boolean(route.failure && !isSimulatorResearchToolingFailure(route)) ||
  route.httpStatus === 0 && !isSimulatorResearchToolingFailure(route);
export function readSimulatorResearchFailureMemory(value: unknown) {
  if (value === undefined) return undefined;
  if (value && typeof value === "object" && !Array.isArray(value) && "routes" in value && Array.isArray(value.routes)) {
    return researchFailureMemory.parse({ ...value, routes: value.routes.map(separateFailedReadDiagnostics) });
  }
  return researchFailureMemory.parse(value);
}
export function mergeSimulatorResearchBlockedRoutes(routes: readonly SimulatorResearchBlockedRoute[]) {
  // Callers put newer observations first. Never silently forget a denied route.
  const unique = new Map<string, SimulatorResearchBlockedRoute>();
  for (const route of routes) {
    const parsed = blockedResearchRoute.parse(route);
    const key = `${routeIdentity(parsed.url)}:${parsed.rendered}`;
    const current = unique.get(key);
    if (!current || current.url !== parsed.url && !isProtectedSimulatorResearchDenial(current) &&
        isProtectedSimulatorResearchDenial(parsed)) unique.set(key, parsed);
  }
  if (unique.size > 64) throw new Error("Simulator research failure memory reached its bounded route limit.");
  return [...unique.values()];
}
const SECONDARY_REVALIDATION_BACKOFF_MS = 60 * 60_000;
function isSecondaryRevalidationDue(route: SimulatorResearchBlockedRoute, now: Date) {
  const observed = route.observedAt ? Date.parse(route.observedAt) : NaN;
  return route.rendered && !route.failure && route.outcome === "READ" && route.httpStatus >= 200 && route.httpStatus < 300 &&
    route.renderWarning?.startsWith("SECONDARY_") === true &&
    route.researchImplementationVersion === getSimulatorResearchImplementationVersion(route.url) &&
    route.accessControlsObserved === true && route.accessControls?.length === 0 && route.renderComplete === false &&
    Boolean(route.requestId) && Number.isFinite(observed) && observed <= now.getTime() - SECONDARY_REVALIDATION_BACKOFF_MS;
}

/** An independently fresh, plain public read can precede one repaired static
 * budget probe. It never recovers an access denial or reopens the failed owner. */
function isRepairedStaticBudgetReadDue(route: Partial<SimulatorResearchBlockedRoute>, state: SimulatorResearchState, now: Date) {
  if (!route.url || route.rendered !== true || route.httpStatus !== 0 || !route.requestId || !route.observedAt ||
      route.accessControls?.length || route.failure?.stage !== "PUBLIC_READ" || route.failure.category !== "BUDGET" ||
      route.failure.code !== "PUBLIC_BODY_LIMIT" || route.failure.researchPhase !== "BROWSER_REQUEST" ||
      !["SECONDARY_SCRIPT", "SECONDARY_STYLESHEET"].includes(route.failure.researchResourceKind ?? "") ||
      route.researchImplementationVersion === getSimulatorResearchImplementationVersion(route.url)) return false;
  const failedAt = Date.parse(route.observedAt);
  if (!Number.isFinite(failedAt) || failedAt > now.getTime() - 15 * 60_000) return false;
  return state.history.some(entry => entry.rendered === false && entry.outcome === "READ" &&
    entry.httpStatus >= 200 && entry.httpStatus < 300 && routeIdentity(entry.requestedUrl) === routeIdentity(route.url!) &&
    entry.sourceFingerprint === state.sourceFingerprint && entry.publicReadEvidence?.sourceFingerprint === state.sourceFingerprint &&
    entry.publicReadEvidence.accessControlsObserved === true && entry.publicReadEvidence.accessControls.length === 0 &&
    entry.researchImplementationVersion === getSimulatorResearchImplementationVersion(route.url!) && Boolean(entry.requestId) &&
    Date.parse(entry.observedAt) > failedAt && Date.parse(entry.observedAt) <= now.getTime() &&
    Date.parse(entry.observedAt) >= now.getTime() - 30 * 60_000);
}
function isHistoricalCatalogControllerFailure(route: Partial<SimulatorResearchBlockedRoute>, now: Date) {
  return Boolean(route.url && route.rendered && route.httpStatus === 0 && route.requestId && route.observedAt &&
    Number.isFinite(now.getTime()) && Number.isFinite(Date.parse(route.observedAt)) && Date.parse(route.observedAt) <= now.getTime() &&
    !route.accessControls?.length && route.researchImplementationVersion === "public-calendar-document-scoped-evidence-v37" &&
    getSimulatorResearchImplementationVersion(route.url) === SIMULATOR_RESEARCH_IMPLEMENTATION_VERSION &&
    route.failure?.stage === "PUBLIC_READ" && route.failure.category === "UNKNOWN" && route.failure.code === "UNCLASSIFIED_FAILURE" &&
    route.failure.researchPhase === "BROWSER_REQUEST" && route.failure.sourceLocation === "src/lib/automation/simulator-interactive-browser.ts:263");
}

/** The v39 collector saw Square's public catalog but dropped slotted labels.
 * A changed collector may investigate it again; this is not rental or calendar
 * proof. A current-version result cannot use this one-time capability wakeup. */
export function repairedSlottedCatalogReceipt(input: { state: SimulatorResearchState;
  priorFailedRoutes: readonly SimulatorResearchBlockedRoute[]; now: Date }) {
  const { state, now } = input, latest = state.history.at(-1);
  if (!latest || state.inFlight || state.readCount < 1 || state.readCount >= SIMULATOR_RESEARCH_MAX_READS ||
      state.history.length !== state.readCount || !latest.rendered || latest.outcome !== "READ" || latest.failure ||
      latest.researchImplementationVersion !== "public-calendar-document-scoped-evidence-v39" ||
      getSimulatorResearchImplementationVersion(latest.sourceUrl) !== SIMULATOR_RESEARCH_IMPLEMENTATION_VERSION ||
      !isSquarePublicServiceCatalogUrl(latest.sourceUrl) || latest.sourceUrl !== latest.requestedUrl ||
      latest.publicReadEvidence?.method !== "BROWSER" || latest.publicReadEvidence.renderComplete !== false ||
      !latest.renderWarning?.startsWith("SECONDARY_") || !latest.requestId ||
      latest.configurationDiagnostic?.reason === "PUBLIC_PROVIDER_CONFIG_REJECTED" ||
      !Number.isFinite(now.getTime()) || state.history.some(entry => entry.outcome !== "READ" || entry.failure ||
        entry.httpStatus < 200 || entry.httpStatus >= 300 || entry.sourceFingerprint !== state.sourceFingerprint ||
        entry.researchImplementationVersion !== "public-calendar-document-scoped-evidence-v39" || !entry.requestId ||
        entry.publicReadEvidence?.sourceFingerprint !== state.sourceFingerprint || !entry.publicReadEvidence.accessControlsObserved ||
        entry.publicReadEvidence.accessControls.length || !Number.isFinite(Date.parse(entry.observedAt)) || Date.parse(entry.observedAt) > now.getTime())) return null;
  if (!state.history.some(entry => !entry.rendered && entry.publicReadEvidence?.method === "HTTP" &&
      entry.requestedUrl === latest.requestedUrl && Date.parse(entry.observedAt) < Date.parse(latest.observedAt))) return null;
  if (input.priorFailedRoutes.some(route => isProtectedSimulatorResearchDenial(route) || route.failure &&
      !(isHistoricalCatalogControllerFailure(route, now) && state.history.some(entry => !entry.rendered &&
        (entry.source === "official" || entry.source === "booking") && entry.publicReadEvidence?.method === "HTTP" &&
        routeIdentity(entry.requestedUrl) === routeIdentity(route.url) && Date.parse(entry.observedAt) > Date.parse(route.observedAt!))))) return null;
  return { sourceUrl: latest.sourceUrl, requestId: latest.requestId };
}

function isHistoricalBrowserCallbackFailure(route: Partial<SimulatorResearchBlockedRoute>, now: Date) {
  return Boolean(route.url && isSquarePublicServiceCatalogUrl(route.url) && route.rendered && route.httpStatus === 0 &&
    route.requestId && route.observedAt && Number.isFinite(Date.parse(route.observedAt)) &&
    Date.parse(route.observedAt) <= now.getTime() && !route.accessControls?.length &&
    route.researchImplementationVersion === "public-calendar-document-scoped-evidence-v40" &&
    getSimulatorResearchImplementationVersion(route.url) === SIMULATOR_RESEARCH_IMPLEMENTATION_VERSION &&
    route.failure?.stage === "PUBLIC_READ" && route.failure.category === "UNKNOWN" &&
    route.failure.code === "UNCLASSIFIED_FAILURE" && route.failure.researchPhase === "BROWSER_DOCUMENT" &&
    route.failure.sourceLocation === "src/lib/automation/simulator-interactive-browser.ts:318");
}

/** The production-loader regression proves the v40 callback cannot serialize.
 * Retain that failed read; only this changed implementation may investigate it. */
export function repairedBrowserCallbackReceipt(input: { state: SimulatorResearchState;
  priorFailedRoutes: readonly SimulatorResearchBlockedRoute[]; now: Date }) {
  const { state, now } = input, latest = state.history.at(-1);
  if (!latest || state.inFlight || state.readCount < 2 || state.readCount >= SIMULATOR_RESEARCH_MAX_READS ||
      state.readCount !== state.history.length || latest.outcome !== "HARD_FAILED" ||
      latest.sourceFingerprint !== state.sourceFingerprint || latest.sourceUrl !== latest.requestedUrl ||
      !isHistoricalBrowserCallbackFailure({ url: latest.requestedUrl, rendered: latest.rendered, httpStatus: latest.httpStatus,
        observedAt: latest.observedAt, requestId: latest.requestId, failure: latest.failure,
        researchImplementationVersion: latest.researchImplementationVersion, accessControls: latest.publicReadEvidence?.accessControls }, now)) return null;
  const previous = state.history.slice(0, -1);
  if (previous.some(entry => entry.outcome !== "READ" || entry.failure || entry.rendered ||
      entry.httpStatus < 200 || entry.httpStatus >= 300 || !entry.requestId ||
      entry.researchImplementationVersion !== "public-calendar-document-scoped-evidence-v40" ||
      entry.sourceFingerprint !== state.sourceFingerprint || entry.publicReadEvidence?.sourceFingerprint !== state.sourceFingerprint ||
      entry.publicReadEvidence.method !== "HTTP" || !entry.publicReadEvidence.accessControlsObserved || entry.publicReadEvidence.accessControls.length ||
      !Number.isFinite(Date.parse(entry.observedAt)) || Date.parse(entry.observedAt) >= Date.parse(latest.observedAt)) ||
      !previous.some(entry => entry.requestedUrl === latest.requestedUrl)) return null;
  if (input.priorFailedRoutes.some(route => isProtectedSimulatorResearchDenial(route) || route.failure &&
      !(isHistoricalCatalogControllerFailure(route, now) && previous.some(entry =>
        (entry.source === "official" || entry.source === "booking") && routeIdentity(entry.requestedUrl) === routeIdentity(route.url) &&
        Date.parse(entry.observedAt) > Date.parse(route.observedAt!))))) return null;
  return { sourceUrl: latest.sourceUrl, requestId: latest.requestId! };
}

/** v41 reached Square's public week strip but did not expose its date buttons.
 * The shared strict inspector is now wired into this bridge; this permits only
 * a new investigation, never rental/configuration/availability activation. */
export function repairedSquareDateReceipt(input: { state: SimulatorResearchState;
  priorFailedRoutes: readonly SimulatorResearchBlockedRoute[]; now: Date }) {
  const { state, now } = input, latest = state.history.at(-1);
  const catalog = /^https:\/\/book\.squareup\.com\/appointments\/[a-z0-9]{1,64}\/location\/[A-Z0-9]{13}\/services$/u;
  const availability = /^https:\/\/book\.squareup\.com\/appointments\/[a-z0-9]{1,64}\/location\/[A-Z0-9]{13}\/availability$/u;
  if (!latest || state.inFlight || state.readCount < 2 || state.readCount >= SIMULATOR_RESEARCH_MAX_READS ||
      state.history.length !== state.readCount || !latest.rendered || latest.failure || latest.outcome !== "READ" ||
      !catalog.test(latest.requestedUrl) || !availability.test(latest.sourceUrl) ||
      latest.requestedUrl.replace(/\/services$/u, "") !== latest.sourceUrl.replace(/\/availability$/u, "") ||
      getSimulatorResearchImplementationVersion(latest.sourceUrl) !== SIMULATOR_RESEARCH_IMPLEMENTATION_VERSION ||
      latest.publicReadEvidence?.method !== "BROWSER" || latest.publicReadEvidence.renderComplete !== false ||
      !latest.renderWarning?.startsWith("SECONDARY_") || latest.configurationDiagnostic?.reason === "PUBLIC_PROVIDER_CONFIG_REJECTED" ||
      !Number.isFinite(now.getTime()) || state.history.some(entry => entry.outcome !== "READ" || entry.failure || !entry.requestId ||
        entry.httpStatus < 200 || entry.httpStatus >= 300 || entry.sourceFingerprint !== state.sourceFingerprint ||
        entry.researchImplementationVersion !== "public-calendar-document-scoped-evidence-v41" ||
        entry.publicReadEvidence?.sourceFingerprint !== state.sourceFingerprint || !entry.publicReadEvidence.accessControlsObserved ||
        entry.publicReadEvidence.accessControls.length || !Number.isFinite(Date.parse(entry.observedAt)) || Date.parse(entry.observedAt) > now.getTime())) return null;
  if (!state.history.some(entry => !entry.rendered && entry.publicReadEvidence?.method === "HTTP" &&
      entry.requestedUrl === latest.requestedUrl && Date.parse(entry.observedAt) < Date.parse(latest.observedAt))) return null;
  if (input.priorFailedRoutes.some(route => isProtectedSimulatorResearchDenial(route) || route.failure &&
      !((isHistoricalCatalogControllerFailure(route, now) || isHistoricalBrowserCallbackFailure(route, now)) &&
        state.history.some(entry => !entry.rendered && entry.publicReadEvidence?.method === "HTTP" &&
          routeIdentity(entry.requestedUrl) === routeIdentity(route.url) && Date.parse(entry.observedAt) > Date.parse(route.observedAt!))))) return null;
  return { sourceUrl: latest.sourceUrl, requestId: latest.requestId! };
}

function isRepairedBrowserCallbackReadDue(route: Partial<SimulatorResearchBlockedRoute>, state: SimulatorResearchState, now: Date) {
  const fresh = state.history.at(-1);
  return isHistoricalBrowserCallbackFailure(route, now) && !state.inFlight &&
    state.readCount < SIMULATOR_RESEARCH_MAX_READS && Boolean(fresh && !fresh.rendered && fresh.outcome === "READ" && !fresh.failure &&
      fresh.httpStatus >= 200 && fresh.httpStatus < 300 && fresh.requestId &&
      fresh.sourceFingerprint === state.sourceFingerprint && routeIdentity(fresh.requestedUrl) === routeIdentity(route.url!) &&
      fresh.researchImplementationVersion === SIMULATOR_RESEARCH_IMPLEMENTATION_VERSION &&
      fresh.publicReadEvidence?.sourceFingerprint === state.sourceFingerprint && fresh.publicReadEvidence.method === "HTTP" &&
      fresh.publicReadEvidence.accessControlsObserved && !fresh.publicReadEvidence.accessControls.length &&
      Date.parse(fresh.observedAt) > Date.parse(route.observedAt!) && Date.parse(fresh.observedAt) <= now.getTime() &&
      Date.parse(fresh.observedAt) >= now.getTime() - 30 * 60_000);
}

/** Retry the specifically corrected controller only after a new owned public
 * HTTP observation. The old receipt stays in memory; the current controller
 * still enforces every request boundary and a current-version failure stops. */
function isRepairedCatalogControllerReadDue(route: Partial<SimulatorResearchBlockedRoute>, state: SimulatorResearchState, now: Date) {
  if (!isHistoricalCatalogControllerFailure(route, now) || state.inFlight || state.readCount !== 1 || state.history.length !== 1) return false;
  const latest = state.history[0];
  return !latest.rendered && latest.outcome === "READ" && !latest.failure && latest.httpStatus >= 200 && latest.httpStatus < 300 &&
    routeIdentity(latest.requestedUrl) === routeIdentity(route.url!) && latest.sourceFingerprint === state.sourceFingerprint &&
    latest.researchImplementationVersion === getSimulatorResearchImplementationVersion(route.url!) && Boolean(latest.requestId) &&
    latest.publicReadEvidence?.sourceFingerprint === state.sourceFingerprint && latest.publicReadEvidence.method === "HTTP" &&
    latest.publicReadEvidence.accessControlsObserved && latest.publicReadEvidence.accessControls.length === 0 &&
    Date.parse(latest.observedAt) > Date.parse(route.observedAt!) && Date.parse(latest.observedAt) <= now.getTime() &&
    Date.parse(latest.observedAt) >= now.getTime() - 30 * 60_000;
}
/** A trusted owned parser deployment permits one re-read of its earlier complete public receipt.
 * This authorizes investigation only; fresh configuration/checkpoint rules remain unchanged.
 */
export function isSimulatorPostRepairResearchReadDue(route: SimulatorResearchBlockedRoute, now: Date,
  postRepairResearchBoundary: Date | null | undefined,
  observations: readonly Pick<SimulatorResearchBlockedRoute, "observedAt" | "requestId">[] = [route]) {
  const observed = route.observedAt ? Date.parse(route.observedAt) : NaN;
  const boundary = postRepairResearchBoundary?.getTime() ?? NaN;
  return Number.isFinite(now.getTime()) && Number.isFinite(boundary) && boundary <= now.getTime() &&
    Number.isFinite(observed) && observed < boundary && route.rendered && !route.failure &&
    route.outcome === "READ" && route.httpStatus >= 200 && route.httpStatus < 300 &&
    route.renderWarning === undefined && route.renderComplete === true &&
    route.researchImplementationVersion === getSimulatorResearchImplementationVersion(route.url) &&
    route.accessControlsObserved === true && route.accessControls?.length === 0 &&
    Boolean(route.requestId && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(route.requestId)) &&
    observations.every(entry => {
      const time = entry.observedAt ? Date.parse(entry.observedAt) : NaN;
      return Number.isFinite(time) && time <= observed && (time !== observed || entry.requestId === route.requestId);
    });
}
export function currentSimulatorResearchBlockedRoutes(routes: readonly SimulatorResearchBlockedRoute[], now?: Date,
  postRepairResearchBoundary?: Date | null) {
  return routes.filter(route => {
    const sameRoute = routes.filter(entry => routeIdentity(entry.url) === routeIdentity(route.url) && entry.rendered === route.rendered);
    if (now && isSimulatorPostRepairResearchReadDue(route, now, postRepairResearchBoundary, sameRoute)) return false;
    const incompleteSecondary = route.rendered && !route.failure && route.httpStatus >= 200 && route.httpStatus < 300 &&
      route.renderWarning?.startsWith("SECONDARY_") === true &&
      !(route.accessControls?.length) &&
      route.renderComplete !== true;
    return !incompleteSecondary || route.researchImplementationVersion === getSimulatorResearchImplementationVersion(route.url) &&
      !(now && isSecondaryRevalidationDue(route, now));
  });
}

/** A shipped controller correction can make a different source-read approach
 * useful. Ordinary admission first requires a plain saved-root read; the
 * repaired browser remains fenced until that new owner observes it publicly.
 * The historical line/version identifies the old redirect rejection, rather
 * than making every unknown failure retryable after an unrelated deployment. */
export function hasDifferentPublicReadAfterCatalogRepair(input: {
  state: SimulatorResearchState; priorFailedRoutes: readonly SimulatorResearchBlockedRoute[];
  officialUrl: string | null; bookingUrl: string | null; evidenceUrl?: string | null; now: Date;
}) {
  if (repairedBrowserCallbackReceipt(input) || repairedSquareDateReceipt(input)) {
    const prospective = getSimulatorResearchGuide({ ...input, state: readSimulatorResearchState(undefined, input.state.sourceFingerprint),
      priorFailedRoutes: [...input.priorFailedRoutes] });
    return prospective.suggestedReads.some(route => !route.rendered && (route.source === "official" || route.source === "booking"));
  }
  const latest = input.state.history.at(-1), failure = latest?.failure;
  const roots = [input.officialUrl, input.bookingUrl].map(value => getSafeCustomerBookingUrl(value)).filter((value): value is string => Boolean(value));
  // A worker may have completed the required plain observation and then lost
  // execution before using the repaired browser. A coarse repeated closeout
  // must not erase that distinction. New admission refreshes the plain read;
  // only that fresh owned observation permits the browser operation below.
  if (latest && input.state.readCount === 1 && input.state.history.length === 1 && !input.state.inFlight &&
      !latest.rendered && latest.outcome === "READ" && !latest.failure && latest.httpStatus >= 200 && latest.httpStatus < 300 &&
      latest.sourceFingerprint === input.state.sourceFingerprint && latest.publicReadEvidence?.sourceFingerprint === input.state.sourceFingerprint &&
      latest.publicReadEvidence.method === "HTTP" && latest.publicReadEvidence.accessControlsObserved && !latest.publicReadEvidence.accessControls.length &&
      latest.researchImplementationVersion === "public-calendar-document-scoped-evidence-v38" &&
      getSimulatorResearchImplementationVersion(latest.requestedUrl) === SIMULATOR_RESEARCH_IMPLEMENTATION_VERSION &&
      Number.isFinite(Date.parse(latest.observedAt)) && Date.parse(latest.observedAt) <= input.now.getTime() &&
      roots.some(root => routeIdentity(root) === routeIdentity(latest.requestedUrl)) &&
      input.priorFailedRoutes.some(route => isHistoricalCatalogControllerFailure(route, input.now) &&
        routeIdentity(route.url) === routeIdentity(latest.requestedUrl) && Date.parse(route.observedAt!) < Date.parse(latest.observedAt)) &&
      !input.priorFailedRoutes.some(route => isProtectedSimulatorResearchDenial(route) || route.failure && !isHistoricalCatalogControllerFailure(route, input.now))) {
    const prospective = getSimulatorResearchGuide({ ...input, state: readSimulatorResearchState(undefined, input.state.sourceFingerprint),
      priorFailedRoutes: [...input.priorFailedRoutes] });
    return prospective.suggestedReads.some(route => !route.rendered && (route.source === "official" || route.source === "booking"));
  }
  if (!latest || input.state.inFlight || input.state.readCount >= SIMULATOR_RESEARCH_MAX_READS || latest.outcome !== "HARD_FAILED" || !latest.rendered || latest.httpStatus !== 0 ||
      latest.sourceFingerprint !== input.state.sourceFingerprint || !latest.requestId ||
      latest.researchImplementationVersion !== "public-calendar-document-scoped-evidence-v37" ||
      getSimulatorResearchImplementationVersion(latest.requestedUrl) !== SIMULATOR_RESEARCH_IMPLEMENTATION_VERSION ||
      failure?.stage !== "PUBLIC_READ" || failure.category !== "UNKNOWN" || failure.code !== "UNCLASSIFIED_FAILURE" ||
      failure.researchPhase !== "BROWSER_REQUEST" || failure.sourceLocation !== "src/lib/automation/simulator-interactive-browser.ts:263" ||
      !Number.isFinite(input.now.getTime()) || !Number.isFinite(Date.parse(latest.observedAt)) || Date.parse(latest.observedAt) > input.now.getTime()) return false;
  if (!roots.some(root => routeIdentity(root) === routeIdentity(latest.requestedUrl)) ||
      input.state.history.some(entry => [401, 403, 404].includes(entry.httpStatus) || entry.publicReadEvidence?.accessControls.length) ||
      input.priorFailedRoutes.some(route => isProtectedSimulatorResearchDenial(route) || route.failure &&
        !(route.failure.code === failure.code && route.failure.researchPhase === failure.researchPhase &&
          route.failure.sourceLocation === failure.sourceLocation && route.researchImplementationVersion === latest.researchImplementationVersion))) return false;
  const failedRender: SimulatorResearchBlockedRoute = { url: latest.requestedUrl, rendered: true, httpStatus: 0, failure,
    observedAt: latest.observedAt, requestId: latest.requestId, researchImplementationVersion: latest.researchImplementationVersion };
  const prospective = getSimulatorResearchGuide({ ...input, state: readSimulatorResearchState(undefined, input.state.sourceFingerprint),
    priorFailedRoutes: mergeSimulatorResearchBlockedRoutes([failedRender, ...input.priorFailedRoutes]) });
  return prospective.suggestedReads.some(route => !route.rendered && (route.source === "official" || route.source === "booking"));
}

/** Legacy reads retain unknown access evidence; only new owned settlements qualify. */
export function readSettledSimulatorPublicCheckpoint(state: SimulatorResearchState, now: Date) {
  const last = state.history.at(-1);
  if (state.inFlight || state.readCount < 1 || state.readCount >= SIMULATOR_RESEARCH_MAX_READS ||
      state.history.some(entry => entry.outcome === "HARD_FAILED" || (entry.publicReadEvidence?.accessControls.length ?? 0) > 0) || !last || last.outcome !== "READ" ||
      last.httpStatus < 200 || last.httpStatus >= 300 || !last.requestId || !last.publicReadEvidence ||
      last.publicReadEvidence.sourceFingerprint !== state.sourceFingerprint ||
      last.publicReadEvidence.accessControlsObserved !== true || last.publicReadEvidence.accessControls.length ||
      last.rendered && last.publicReadEvidence.renderComplete !== true ||
      Date.parse(last.observedAt) > now.getTime() || Date.parse(last.observedAt) < now.getTime() - 30 * 60_000) return null;
  return { observedAt: last.observedAt, requestId: last.requestId,
    publicReadEvidence: { ...last.publicReadEvidence, httpStatus: last.httpStatus } };
}

function isFreshBookingLink(state: SimulatorResearchState, url: string, now: Date) {
  if (!state.bookingLinks.includes(url)) return false;
  if (state.bookingLinkRoles !== undefined) return state.bookingLinkRoles.some(role => role.url === url &&
    Date.parse(role.observedAt) <= now.getTime() && Date.parse(role.observedAt) >= now.getTime() - 30 * 60_000);
  // Legacy roles are usable only from their current last successful receipt.
  // A subsequent successful read cannot carry them without original provenance.
  const receipt = [...state.history].reverse().find(entry => entry.sourceUrl === state.linkBaseUrl && entry.httpStatus >= 200 && entry.httpStatus < 300);
  return Boolean(receipt && Date.parse(receipt.observedAt) <= now.getTime() && Date.parse(receipt.observedAt) >= now.getTime() - 30 * 60_000);
}

function isFreshVenueLink(state: SimulatorResearchState, url: string, now: Date) {
  return Boolean(state.venueLinkRoles?.some(role => role.url === url &&
    Date.parse(role.observedAt) <= now.getTime() && Date.parse(role.observedAt) >= now.getTime() - 30 * 60_000));
}

export function readSimulatorResearchState(value: unknown, fingerprint: string): SimulatorResearchState {
  if (value === undefined) return { version: 1, sourceFingerprint: fingerprint, readCount: 0, history: [], links: [], bookingLinks: [], linkBaseUrl: null, inFlight: null };
  if (typeof value === "object" && value && !Array.isArray(value) && !("version" in value)) {
    // The previous reader persisted one bounded source observation without navigation.
    const legacy = z.object({ source: z.enum(["official", "booking"]), requestedUrl: safeUrl, sourceUrl: safeUrl,
      observedAt: z.string().datetime(), httpStatus: z.number().int().min(100).max(599), sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/i) }).strict().parse(value);
    return { version: 1, sourceFingerprint: legacy.sourceFingerprint, readCount: 1, history: [{
      source: legacy.source, requestedUrl: legacy.requestedUrl, sourceUrl: legacy.sourceUrl,
      observedAt: legacy.observedAt, httpStatus: legacy.httpStatus, rendered: false, outcome: "READ",
    }], links: [], bookingLinks: [], linkBaseUrl: null, inFlight: null };
  }
  if (value && typeof value === "object" && !Array.isArray(value) && "history" in value && Array.isArray(value.history)) {
    return stateSchema.parse({ ...value, history: value.history.map(separateFailedReadDiagnostics) });
  }
  return stateSchema.parse(value);
}

/** One known public parent route, derived only from the exact current saved bay URL. */
function savedBookingRoot(bookingUrl: string | null) {
  const saved = getSafeCustomerBookingUrl(bookingUrl);
  const match = saved?.match(/^https:\/\/(booking\.trackmangolf\.com|(?:www\.)?yourgolfbooking\.com)\/venues\/([a-z0-9]+(?:-[a-z0-9]+)*)\/booking\/bays\/?$/u);
  if (!match) return undefined;
  return getSafeCustomerBookingUrl(`https://${match[1]}/venues/${match[2]}/booking`);
}

function sameOfficialWebsite(value: string, official: string) {
  const url = new URL(value), root = new URL(official);
  return url.hostname.replace(/^www\./u, "") === root.hostname.replace(/^www\./u, "") &&
    url.port === root.port && (url.protocol === root.protocol || root.protocol === "http:" && url.protocol === "https:");
}

function hasTransactionQuery(value: string) {
  const transaction = /^(?:checkout|payment|pay|cart|purchase|order)$/iu;
  return [...new URL(value).searchParams].some(([key, content]) =>
    transaction.test(key.replace(/[^a-z]/giu, "")) ||
    /^(?:action|page|route|step|view)$/iu.test(key) && transaction.test(content));
}

/** Only actual successful current-source redirects merge destination accounting.
 * Raw request identities still govern retries, denials and the six-read budget. */
function researchDestination(state: SimulatorResearchState, value: string) {
  const entry = [...state.history].reverse().find(row => routeIdentity(row.requestedUrl) === routeIdentity(value));
  return entry?.outcome === "READ" && entry.httpStatus >= 200 && entry.httpStatus < 300 &&
    entry.sourceFingerprint === state.sourceFingerprint &&
    entry.publicReadEvidence?.sourceFingerprint === state.sourceFingerprint &&
    entry.publicReadEvidence.accessControlsObserved && !entry.publicReadEvidence.accessControls.length
    ? routeIdentity(entry.sourceUrl) : routeIdentity(value);
}

export function selectSimulatorResearchTarget(input: {
  state: SimulatorResearchState; officialUrl: string | null; bookingUrl: string | null; evidenceUrl?: string | null;
  source?: SimulatorResearchSource; linkIndex?: number; rendered: boolean; now: Date;
  priorFailedRoutes?: Array<Pick<SimulatorResearchBlockedRoute, "url" | "rendered"> & Partial<SimulatorResearchBlockedRoute>>;
  postRepairResearchBoundary?: Date | null;
}): { source: SimulatorResearchSource | "link"; url: string; rendered: boolean } {
  const { state } = input;
  if (state.inFlight) throw new Error("Simulator source research is already in flight; inspect its original attempt before continuing.");
  if (state.readCount >= SIMULATOR_RESEARCH_MAX_READS) throw new Error("The bounded simulator source research budget is exhausted.");
  const source = input.linkIndex !== undefined ? "link" : input.source;
  const raw = source === "link" ? state.links[input.linkIndex! - 1] : source === "official" ? input.officialUrl : source === "evidence" ? input.evidenceUrl : source === "booking-root" ? savedBookingRoot(input.bookingUrl) : input.bookingUrl;
  const url = getSafeCustomerBookingUrl(raw);
  if (!source || !url || (source === "link" && (!Number.isInteger(input.linkIndex) || input.linkIndex! < 1 || !state.linkBaseUrl))) throw new Error("The selected owned simulator source or link is unavailable.");
  if (source === "evidence") {
    const official = getSafeCustomerBookingUrl(input.officialUrl);
    if (!official || new URL(url).origin !== new URL(official).origin) throw new Error("The saved evidence page must remain on the official website origin.");
    if (routeIdentity(url) === routeIdentity(official)) throw new Error("Use the original official route when the evidence page is the homepage.");
  }
  if (source === "link") {
    if (!input.rendered && state.history.some(entry => entry.rendered && entry.outcome === "READ" &&
        entry.httpStatus >= 200 && entry.httpStatus < 300 &&
        entry.sourceFingerprint === state.sourceFingerprint &&
        entry.researchImplementationVersion === getSimulatorResearchImplementationVersion(entry.requestedUrl) &&
        entry.publicReadEvidence?.sourceFingerprint === state.sourceFingerprint &&
        entry.publicReadEvidence.accessControlsObserved === true && !entry.publicReadEvidence.accessControls.length &&
        entry.publicReadEvidence.renderComplete === true && routeIdentity(entry.requestedUrl) === routeIdentity(url)))
      throw new Error("Use a different simulator source research route; the identical route was already attempted.");
    const parent = [...state.history].reverse().find(entry => routeIdentity(entry.sourceUrl) === routeIdentity(state.linkBaseUrl!) &&
      entry.outcome === "READ" && entry.httpStatus >= 200 && entry.httpStatus < 300);
    const previous = [...state.history].reverse().find(entry => routeIdentity(entry.sourceUrl) === routeIdentity(state.linkBaseUrl!) ||
      parent && routeIdentity(entry.requestedUrl) === routeIdentity(parent.requestedUrl));
    const hostedRootRole = isAcuityPublicResearchRoot(url) && state.bookingLinkRoles?.some(role => role.url === url &&
      Date.parse(role.observedAt) <= input.now.getTime() && Date.parse(role.observedAt) >= input.now.getTime() - 30 * 60_000) &&
      previous?.sourceFingerprint === state.sourceFingerprint && previous.outcome === "READ" &&
      previous.publicReadEvidence?.accessControlsObserved === true && !previous.publicReadEvidence.accessControls.length;
    const official = getSafeCustomerBookingUrl(input.officialUrl);
    const venueRole = Boolean(official && new URL(state.linkBaseUrl!).origin === new URL(official).origin &&
      isFreshVenueLink(state, url, input.now) &&
      state.venueLinkRoles?.some(role => role.url === url && role.observedAt === previous?.observedAt) &&
      previous?.sourceFingerprint === state.sourceFingerprint &&
      previous.outcome === "READ" && previous.publicReadEvidence?.sourceFingerprint === state.sourceFingerprint &&
      previous.publicReadEvidence.accessControlsObserved === true && !previous.publicReadEvidence.accessControls.length);
    // An exact official booking CTA need not have a provider-specific URL shape.
    // Accept only the observed official-site lineage, including www/HTTPS redirects.
    const officialBookingHandoffRole = Boolean(official && previous && !hasTransactionQuery(url) &&
      sameOfficialWebsite(previous.requestedUrl, official) && sameOfficialWebsite(previous.sourceUrl, official) &&
      state.bookingLinkRoles?.some(role => role.url === url && role.observedAt === previous?.observedAt) &&
      previous?.sourceFingerprint === state.sourceFingerprint &&
      previous.publicReadEvidence?.sourceFingerprint === state.sourceFingerprint &&
      previous.publicReadEvidence.accessControlsObserved === true && !previous.publicReadEvidence.accessControls.length);
    if (!previous || previous.outcome !== "READ" || previous.httpStatus < 200 || previous.httpStatus >= 300 ||
        new Date(previous.observedAt).getTime() > input.now.getTime() ||
        new Date(previous.observedAt).getTime() < input.now.getTime() - 30 * 60_000 ||
        new URL(url).origin !== new URL(state.linkBaseUrl!).origin &&
          !(isFreshBookingLink(state, url, input.now) && (/\b(?:book(?:ing)?|reserv(?:e|ation)|appointments?|calendar)\b/i.test(new URL(url).pathname) || hostedRootRole || officialBookingHandoffRole) ||
            input.bookingUrl && new URL(url).hostname === new URL(input.bookingUrl).hostname || venueRole)) {
      throw new Error("The selected link is not a fresh same-site page or official booking handoff.");
    }
    const sameSiteDestinations = new Set(state.history.filter(entry => entry.source === "link" &&
      new URL(entry.requestedUrl).origin === new URL(url).origin).map(entry => researchDestination(state, entry.requestedUrl)));
    if (new URL(url).origin === new URL(state.linkBaseUrl!).origin &&
        !sameSiteDestinations.has(researchDestination(state, url)) && sameSiteDestinations.size >= 2)
      throw new Error("The bounded same-site research depth is exhausted.");
  }
  const destinations = new Set(state.history.filter(entry => entry.source === "booking" || entry.source === "booking-root" || entry.source === "link" && input.officialUrl && !sameOfficialWebsite(entry.requestedUrl, input.officialUrl)).map(entry => researchDestination(state, entry.requestedUrl)));
  if (source !== "official" && source !== "evidence" && !destinations.has(researchDestination(state, url)) && destinations.size >= 3) throw new Error("The bounded simulator booking destination budget is exhausted.");
  const priorOnRoute = state.history.filter(entry => routeIdentity(entry.requestedUrl) === routeIdentity(url) && entry.rendered === input.rendered);
  const matching = priorOnRoute.at(-1);
  const protectedRoute = priorOnRoute.some(entry => entry.outcome === "HARD_FAILED" ||
    [401, 403, 404].includes(entry.httpStatus) || (entry.publicReadEvidence?.accessControls.length ?? 0) > 0);
  const matchingRoute: SimulatorResearchBlockedRoute | undefined = matching ? {
    url, rendered: matching.rendered, httpStatus: matching.httpStatus,
    observedAt: matching.observedAt, requestId: matching.requestId, outcome: matching.outcome === "READ" ? "READ" : undefined,
    renderWarning: matching.renderWarning, researchImplementationVersion: matching.researchImplementationVersion,
    accessControlsObserved: matching.publicReadEvidence?.accessControlsObserved,
    accessControls: matching.publicReadEvidence?.accessControls, renderComplete: matching.publicReadEvidence?.renderComplete,
    ...(matching.failure ? { failure: matching.failure } : {}),
  } : undefined;
  if (protectedRoute || matching && !(matching.sourceFingerprint === state.sourceFingerprint &&
      matching.publicReadEvidence?.sourceFingerprint === state.sourceFingerprint &&
      (isSecondaryRevalidationDue(matchingRoute!, input.now) ||
        isSimulatorPostRepairResearchReadDue(matchingRoute!, input.now, input.postRepairResearchBoundary, priorOnRoute))))
    throw new Error("Use a different simulator source research route; the identical route was already attempted.");
  if (input.priorFailedRoutes?.some(entry => routeIdentity(entry.url) === routeIdentity(url) && entry.rendered === input.rendered &&
      !isRepairedStaticBudgetReadDue(entry, state, input.now) &&
      !([input.officialUrl, input.bookingUrl].some(root => getSafeCustomerBookingUrl(root) && routeIdentity(root!) === routeIdentity(url)) &&
        isRepairedCatalogControllerReadDue(entry, state, input.now) ||
        isRepairedBrowserCallbackReadDue(entry, state, input.now)))) throw new Error("An unchanged structural source failure needs a different research route or materially changed source.");
  return { source, url, rendered: input.rendered };
}

/** One incomplete fast calendar read is enough to require actual interaction.
 * Finding a fresh booking link on a marketing page is successful discovery, so
 * that link still gets its cheap first read. A usable public configuration also
 * stays on the fast path; an empty availability result is not a read failure.
 * This changes transport selection, never source/access/ownership authority.
 */
export function needsSimulatorInteractiveFallback(input: {
  state: SimulatorResearchState; bookingUrl: string | null; now: Date;
}) {
  const { state, now } = input;
  const latest = state.history.at(-1);
  if (!latest || latest.rendered || state.inFlight || state.readCount >= SIMULATOR_RESEARCH_MAX_READS || !latest.requestId ||
      latest.sourceFingerprint !== state.sourceFingerprint ||
      !Number.isFinite(now.getTime()) || Date.parse(latest.observedAt) > now.getTime() ||
      Date.parse(latest.observedAt) < now.getTime() - 30 * 60_000) return false;
  // A failed HTTP transport gets one independent browser attempt. If that
  // browser also fails, its rendered failure keeps the existing backoff.
  if (latest.outcome === "NETWORK_FAILED" && latest.httpStatus === 0 && latest.failure?.stage === "PUBLIC_READ" &&
      latest.failure.category === "NETWORK" && readSafeSimulatorSupportFailure(latest.failure)) return true;
  if (latest.configurationDiagnostic?.reason === "PUBLIC_PROVIDER_HTTP_ERROR" &&
      (latest.configurationDiagnostic.httpStatus === 429 || (latest.configurationDiagnostic.httpStatus ?? 0) >= 500)) return false;
  if (latest.outcome !== "READ" || latest.httpStatus < 200 || latest.httpStatus >= 500 || latest.httpStatus === 429 || latest.publicConfiguration ||
      latest.publicReadEvidence?.sourceFingerprint !== state.sourceFingerprint ||
      latest.publicReadEvidence.accessControlsObserved !== true || latest.publicReadEvidence.accessControls.length) return false;
  const foundBookingHandoff = state.linkBaseUrl !== null && routeIdentity(state.linkBaseUrl) === routeIdentity(latest.sourceUrl) &&
    state.links.some(url => routeIdentity(url) !== routeIdentity(latest.requestedUrl) && (
      state.bookingLinkRoles?.some(role => role.url === url && role.observedAt === latest.observedAt) &&
        isFreshBookingLink(state, url, now) ||
      state.venueLinkRoles?.some(role => role.url === url && role.observedAt === latest.observedAt) &&
        isFreshVenueLink(state, url, now)));
  return !foundBookingHandoff;
}

export function assertSimulatorInteractiveFallback(guide: { browserFallbackRequired: boolean }, interactive: boolean) {
  if (guide.browserFallbackRequired && !interactive)
    throw new Error("An incomplete fast calendar read requires the interactive browser before more source reads.");
}

/** Suggested commands retain the same saved-source, budget and failed-route fences. */
export function getSimulatorResearchGuide(input: {
  state: SimulatorResearchState; officialUrl: string | null; bookingUrl: string | null; evidenceUrl?: string | null;
  now: Date; priorFailedRoutes: SimulatorResearchBlockedRoute[];
  postRepairResearchBoundary?: Date | null;
}) {
  const roleLinks = input.state.links.flatMap((url, index) => isFreshBookingLink(input.state, url, input.now) ||
    isFreshVenueLink(input.state, url, input.now) ? [index] : []);
  const genericLinks = input.state.links.flatMap((_, index) => roleLinks.includes(index) ? [] : [index]);
  const routes: Array<{ source?: SimulatorResearchSource; linkIndex?: number; rendered: boolean }> = [
    { source: "booking" as const, rendered: false }, { source: "booking" as const, rendered: true },
    ...roleLinks.flatMap(index => [{ linkIndex: index + 1, rendered: false }, { linkIndex: index + 1, rendered: true }]),
    { source: "booking-root" as const, rendered: false }, { source: "booking-root" as const, rendered: true },
    ...genericLinks.flatMap(index => [{ linkIndex: index + 1, rendered: false }, { linkIndex: index + 1, rendered: true }]),
    { source: "evidence" as const, rendered: false }, { source: "evidence" as const, rendered: true },
    { source: "official" as const, rendered: false }, { source: "official" as const, rendered: true },
  ];
  const seen = new Set<string>();
  const rejectedReads: Array<(typeof routes)[number] & { failure: SimulatorSupportFailure }> = [];
  const allowedReads = routes.filter(route => {
    try {
      const selected = selectSimulatorResearchTarget({ ...input, ...route });
      const key = `${routeIdentity(selected.url)}:${selected.rendered}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    } catch (error) {
      const failure = classifySimulatorSupportFailure(error, "TARGET_SELECTION");
      // A code defect must not masquerade as exhausted public research and close
      // the worker with an unchanged retry. Only known policy rejections qualify.
      if (failure.category === "UNKNOWN" || failure.category === "TOOLING") throw error;
      rejectedReads.push({ ...route, failure });
      return false;
    }
  });
  const browserFallbackRequired = needsSimulatorInteractiveFallback(input) && allowedReads.some(route => route.rendered);
  const suggestedReads = browserFallbackRequired ? allowedReads.filter(route => route.rendered) : allowedReads;
  return { readsRemaining: SIMULATOR_RESEARCH_MAX_READS - input.state.readCount,
    browserFallbackRequired, ...(browserFallbackRequired ? { requiredTool: "course_research_browser" as const,
      interactiveTransports: ["NATIVE_TOOL", "DESKTOP_COMMAND"] as const,
      desktopCommand: "scripts/automation/course-support-browser-desktop.mjs" as const } : {}),
    inFlight: Boolean(input.state.inFlight), suggestedReads, rejectedReads,
    blockedResourceDiagnostics: input.state.history.flatMap(entry => entry.blockedResourceDiagnostics &&
      entry.sourceFingerprint === input.state.sourceFingerprint && entry.rendered && entry.outcome === "READ" &&
      entry.httpStatus >= 200 && entry.httpStatus < 300 && entry.publicReadEvidence?.accessControlsObserved === true &&
      !entry.publicReadEvidence.accessControls.length && Date.parse(entry.observedAt) <= input.now.getTime() &&
      Date.parse(entry.observedAt) >= input.now.getTime() - 30 * 60_000
      ? [{ observedAt: entry.observedAt, source: entry.source, rendered: true as const, state: "NOT_EXECUTED" as const,
        diagnostics: entry.blockedResourceDiagnostics, ...(entry.blockedResourceDiagnosticsTruncated ? { truncated: true as const } : {}) }] : []),
    blockedRequestDiagnostics: input.state.history.flatMap(entry => entry.blockedRequestDiagnostics &&
      entry.sourceFingerprint === input.state.sourceFingerprint && entry.rendered && entry.outcome === "READ" &&
      entry.httpStatus >= 200 && entry.httpStatus < 300 && entry.publicReadEvidence?.accessControlsObserved === true &&
      !entry.publicReadEvidence.accessControls.length && Date.parse(entry.observedAt) <= input.now.getTime() &&
      Date.parse(entry.observedAt) >= input.now.getTime() - 30 * 60_000
      ? [{ observedAt: entry.observedAt, source: entry.source, rendered: true as const,
        state: "NOT_EXECUTED" as const, diagnostics: entry.blockedRequestDiagnostics,
        ...(entry.blockedRequestDiagnosticsTruncated ? { truncated: true as const } : {}) }] : []),
    pageSurfaces: input.state.history.flatMap(entry => entry.pageSurfaces && entry.outcome === "READ" &&
      entry.sourceFingerprint === input.state.sourceFingerprint && entry.publicReadEvidence?.accessControlsObserved === true &&
      entry.publicReadEvidence.accessControls.length === 0 && Date.parse(entry.observedAt) <= input.now.getTime() &&
      Date.parse(entry.observedAt) >= input.now.getTime() - 30 * 60_000
      ? [{ observedAt: entry.observedAt, source: entry.source, rendered: entry.rendered,
        ...(entry.renderActivation ? { renderActivation: entry.renderActivation } : {}), ...entry.pageSurfaces }] : []),
    publicConfigurations: input.state.history.flatMap(entry => entry.publicConfiguration &&
      isSimulatorPublicConfigurationSource(entry.publicConfiguration, entry.sourceUrl) &&
      entry.sourceFingerprint === input.state.sourceFingerprint && entry.httpStatus >= 200 && entry.httpStatus < 300 &&
      entry.outcome === "READ" && entry.publicReadEvidence?.accessControlsObserved === true && !entry.publicReadEvidence.accessControls.length &&
      Date.parse(entry.observedAt) <= input.now.getTime() && Date.parse(entry.observedAt) >= input.now.getTime() - 30 * 60_000
      ? [{ observedAt: entry.observedAt, source: entry.source, rendered: entry.rendered,
        ...(entry.publicReadEvidence.renderComplete !== undefined ? { renderComplete: entry.publicReadEvidence.renderComplete } : {}),
        configuration: entry.publicConfiguration }] : []),
    priorBlockedRoutes: input.priorFailedRoutes.map(route => ({ ...route })) };
}

/** Route identity is the public URL plus rendered/plain mode, not URL alone. */
export function selectDifferentSimulatorResearchSource(input: Parameters<typeof getSimulatorResearchGuide>[0],
  guide: ReturnType<typeof getSimulatorResearchGuide>) {
  const { state, now } = input, latest = state.history.at(-1);
  if (!latest || state.inFlight || state.readCount >= SIMULATOR_RESEARCH_MAX_READS ||
      !latest.requestId || latest.sourceFingerprint !== state.sourceFingerprint ||
      !Number.isFinite(now.getTime()) || !Number.isFinite(Date.parse(latest.observedAt)) ||
      Date.parse(latest.observedAt) > now.getTime() || Date.parse(latest.observedAt) < now.getTime() - 30 * 60_000)
    return null;
  const bodyLimit = latest.outcome === "HARD_FAILED" && latest.httpStatus === 0 &&
    latest.failure?.stage === "PUBLIC_READ" && latest.failure.category === "BUDGET" && latest.failure.code === "PUBLIC_BODY_LIMIT";
  const identity = latest.outcome === "READ" && latest.httpStatus >= 200 && latest.httpStatus < 300 &&
    latest.configurationDiagnostic?.reason === "PUBLIC_PROVIDER_CONFIG_REJECTED" &&
    latest.configurationDiagnostic.publicProviderFamily === "ACUITY" && latest.configurationDiagnostic.contractField === "RESOURCE_IDENTITY" &&
    latest.configurationDiagnostic.resourceIdentity?.reason === "CALENDAR_NAME_UNVERIFIED" &&
    latest.publicReadEvidence?.sourceFingerprint === state.sourceFingerprint &&
    latest.publicReadEvidence.accessControlsObserved === true && latest.publicReadEvidence.accessControls.length === 0;
  if (!bodyLimit && !identity) return null;
  // A body ceiling or unverified calendar is not evidence of denied access.
  // Nevertheless, actual access denials anywhere in this episode stay closed.
  if (state.history.some(entry => [401, 403, 404].includes(entry.httpStatus) ||
      (entry.publicReadEvidence?.accessControls.length ?? 0) > 0 || entry.failure?.category === "ACCESS" ||
      entry.outcome === "HARD_FAILED" && !(entry.failure?.stage === "PUBLIC_READ" &&
        entry.failure.category === "BUDGET" && entry.failure.code === "PUBLIC_BODY_LIMIT")) ||
      input.priorFailedRoutes.some(isProtectedSimulatorResearchDenial)) return null;
  const attempted = new Set(state.history.flatMap(entry => [routeIdentity(entry.requestedUrl), routeIdentity(entry.sourceUrl)]));
  for (const route of input.priorFailedRoutes) attempted.add(routeIdentity(route.url));
  for (const route of guide.suggestedReads) {
    // Re-run the native selector; a guide projection cannot grant a read.
    const selected = selectSimulatorResearchTarget({ ...input, ...route });
    if (attempted.has(routeIdentity(selected.url))) continue;
    return { route, reason: bodyLimit ? "PUBLIC_BODY_LIMIT" as const : "CALENDAR_IDENTITY_UNVERIFIED" as const };
  }
  return null;
}

export function getSimulatorResearchRetryGuide(input: {
  state: SimulatorResearchState; officialUrl: string | null; bookingUrl: string | null; evidenceUrl?: string | null;
  now: Date; priorFailedRoutes: SimulatorResearchBlockedRoute[];
  postRepairResearchBoundary?: Date | null;
}) {
  const { state } = input;
  if (state.inFlight) throw new Error("Finish or reconcile the original source research attempt before retry.");
  const researchGuide = getSimulatorResearchGuide(input);
  type Route = (typeof researchGuide.suggestedReads)[number];
  type CloseoutReason = "HARD_FAILURE" | "READ_BUDGET_EXHAUSTED" | "PROVIDER_BACKOFF" |
    "NO_ALLOWED_RESEARCH_ROUTES" | "NO_ELIGIBLE_BOOKING_ROUTES" | null;
  const result = (nextEligibleBookingRead: Route | null, skipHomepageFallback: boolean, closeoutReason: CloseoutReason,
    researchPurpose?: "PUBLIC_REFERENCE_ROOT" | "REFRESH_OFFICIAL_BOOKING_HANDOFF" | "DIFFERENT_PUBLIC_SOURCE") => ({
    researchGuide, nextEligibleBookingRead, bookingResearchRequired: Boolean(nextEligibleBookingRead), skipHomepageFallback, closeoutReason,
    ...(researchPurpose ? { researchPurpose } : {}),
  });
  const latest = state.history.at(-1);
  const alternative = selectDifferentSimulatorResearchSource(input, researchGuide);
  if (alternative) return { ...result(alternative.route, false, null, "DIFFERENT_PUBLIC_SOURCE"),
    priorSourceFailure: alternative.reason,
    ...(researchGuide.browserFallbackRequired ? { researchMode: "INTERACTIVE_BROWSER" as const } : {}) };
  if (latest?.outcome === "HARD_FAILED" && latest.requestId !== state.lastRecoveredFailureRequestId) return result(null, true, "HARD_FAILURE");
  if (state.readCount >= SIMULATOR_RESEARCH_MAX_READS) return result(null, true, "READ_BUDGET_EXHAUSTED");
  const recognizedNetwork = latest?.outcome === "NETWORK_FAILED" && latest.httpStatus === 0 && latest.requestId &&
    latest.failure?.stage === "PUBLIC_READ" && latest.failure.category === "NETWORK" && readSafeSimulatorSupportFailure(latest.failure);
  const companionBackoff = latest?.configurationDiagnostic?.reason === "PUBLIC_PROVIDER_HTTP_ERROR" &&
    (latest.configurationDiagnostic.httpStatus === 429 || (latest.configurationDiagnostic.httpStatus ?? 0) >= 500);
  if (latest?.outcome === "CAPACITY_BUSY" || latest?.httpStatus === 429 || recognizedNetwork && !researchGuide.browserFallbackRequired || companionBackoff ||
      latest?.outcome === "READ" && latest.httpStatus >= 500 && latest.httpStatus <= 599) return result(null, true, "PROVIDER_BACKOFF");
  if (researchGuide.suggestedReads.length === 0) return result(null, true, "NO_ALLOWED_RESEARCH_ROUTES");
  if (researchGuide.browserFallbackRequired) return {
    ...result(researchGuide.suggestedReads[0], false, null), researchMode: "INTERACTIVE_BROWSER" as const,
  };
  const official = getSafeCustomerBookingUrl(input.officialUrl);
  const booking = getSafeCustomerBookingUrl(input.bookingUrl);
  const distinctSavedBooking = Boolean(booking && (!official || routeIdentity(booking) !== routeIdentity(official)));
  const next = researchGuide.suggestedReads.find(route => {
    const selected = selectSimulatorResearchTarget({ ...input, ...route });
    return selected.source === "booking" && distinctSavedBooking || selected.source === "booking-root" || selected.source === "link" &&
      (isFreshBookingLink(state, selected.url, input.now) || isFreshVenueLink(state, selected.url, input.now)) &&
      (!official || routeIdentity(selected.url) !== routeIdentity(official));
  });
  if (next) return result(next, false, null);
  // A saved booking URL can still be the official homepage. After following
  // its calendar, stale link roles may leave only this untried rendered mode.
  // The source selector already admits it: refresh the handoff instead of
  // silently treating a useful different approach as exhausted research.
  const incompleteLinkedCalendar = latest?.source === "link" && latest.rendered && !latest.failure &&
    latest.outcome === "READ" && latest.publicReadEvidence?.method === "BROWSER" &&
    latest.publicReadEvidence.renderComplete === false && latest.renderWarning?.startsWith("SECONDARY_");
  if (!distinctSavedBooking && official && booking && incompleteLinkedCalendar &&
      state.readCount <= SIMULATOR_RESEARCH_MAX_READS - 2 &&
      state.history.every(entry => entry.outcome === "READ" && !entry.failure && entry.httpStatus >= 200 && entry.httpStatus < 300 &&
        entry.sourceFingerprint === state.sourceFingerprint && entry.publicReadEvidence?.sourceFingerprint === state.sourceFingerprint &&
        entry.publicReadEvidence.accessControlsObserved === true && entry.publicReadEvidence.accessControls.length === 0 &&
        Number.isFinite(Date.parse(entry.observedAt)) && Date.parse(entry.observedAt) <= input.now.getTime()) &&
      !input.priorFailedRoutes.some(isProtectedSimulatorResearchDenial)) {
    const refresh = researchGuide.suggestedReads.find(route => route.source === "booking" && route.rendered);
    if (refresh) return result(refresh, false, null, "REFRESH_OFFICIAL_BOOKING_HANDOFF");
  }
  // A linked public root can supply provider reference/contact evidence when
  // an unknown booking surface is still an incomplete shell. It is never a
  // booking-role or eligibility fact. Choose only an already-admitted route.
  const simpleRoot = (value: string) => {
    const safe = getSafeCustomerBookingUrl(value);
    if (!safe) return false;
    const url = new URL(value);
    return new URL(safe).href === url.href && url.protocol === "https:" && url.pathname === "/" &&
      !url.search && !url.hash && !url.port && !url.username && !url.password;
  };
  const freshIncomplete = latest?.outcome === "READ" && latest.rendered && latest.httpStatus >= 200 && latest.httpStatus < 300 &&
    latest.sourceFingerprint === state.sourceFingerprint && latest.publicReadEvidence?.sourceFingerprint === state.sourceFingerprint &&
    latest.publicReadEvidence.accessControlsObserved && latest.publicReadEvidence.accessControls.length === 0 &&
    latest.publicReadEvidence.renderComplete === false && latest.renderWarning?.startsWith("SECONDARY_") &&
    Date.parse(latest.observedAt) <= input.now.getTime() && Date.parse(latest.observedAt) >= input.now.getTime() - 30 * 60_000 &&
    state.linkBaseUrl !== null && routeIdentity(state.linkBaseUrl) === routeIdentity(latest.sourceUrl);
  if (freshIncomplete && !knownSimulatorPublicConfigurationFamily(input.bookingUrl ?? latest.sourceUrl) &&
      !knownSimulatorPublicConfigurationFamily(latest.sourceUrl) &&
      !state.history.some(entry => entry.publicConfiguration) &&
      !state.history.some(entry => entry.source === "link" && entry.rendered && simpleRoot(entry.requestedUrl))) {
    const reference = researchGuide.suggestedReads.find(route => route.rendered && route.linkIndex !== undefined &&
      simpleRoot(state.links[route.linkIndex - 1]) && sameOfficialWebsite(state.links[route.linkIndex - 1], latest.sourceUrl));
    if (reference) return result(reference, false, null, "PUBLIC_REFERENCE_ROOT");
  }
  // Do not let the older homepage assertion demand a saved booking route whose
  // URL/mode is already consumed or denied by current source/budget guards.
  return result(null, distinctSavedBooking, distinctSavedBooking ? "NO_ELIGIBLE_BOOKING_ROUTES" : null);
}

export function assertSimulatorResearchFallbackBeforeRetry(state: SimulatorResearchState, bookingUrl: string | null, officialUrl?: string | null) {
  if (state.inFlight) throw new Error("Finish or reconcile the original source research attempt before retry.");
  // The original hard-failed operation must exit; a later owned retry may close
  // the incomplete attempt without disguising it as a public observation.
  if (state.history.at(-1)?.outcome === "HARD_FAILED" || state.readCount >= SIMULATOR_RESEARCH_MAX_READS) return;
  if (officialUrl && getSimulatorResearchGuide({ state, officialUrl, bookingUrl, now: new Date(), priorFailedRoutes: [] }).suggestedReads.length === 0) return;
  // Rate limits and shared-provider capacity require backoff rather than more requests.
  if (state.history.at(-1)?.outcome === "CAPACITY_BUSY" || state.history.at(-1)?.httpStatus === 429) return;
  const failedIndex = state.history.map(entry => entry.source === "official" && !entry.rendered && entry.outcome !== "CAPACITY_BUSY" && (entry.httpStatus < 200 || entry.httpStatus >= 300)).lastIndexOf(true);
  const failed = state.history[failedIndex];
  if (!failed || failed.httpStatus === 429) return;
  const savedBooking = getSafeCustomerBookingUrl(bookingUrl);
  if (savedBooking && routeIdentity(savedBooking) !== routeIdentity(failed.requestedUrl)) {
    if (!state.history.some(entry => entry.outcome !== "CAPACITY_BUSY" && routeIdentity(entry.requestedUrl) === routeIdentity(savedBooking))) {
      throw new Error("A failed simulator homepage needs its distinct saved official booking read before retry; a failed rendered homepage does not replace it.");
    }
    return;
  }
  if (!state.history.slice(failedIndex + 1).some(entry => entry.rendered && routeIdentity(entry.requestedUrl) === routeIdentity(failed.requestedUrl) ||
    (entry.source === "booking" || entry.source === "link") && routeIdentity(entry.requestedUrl) !== routeIdentity(failed.requestedUrl) &&
    (!bookingUrl || routeIdentity(entry.requestedUrl) === routeIdentity(bookingUrl) || entry.source === "link"))) {
    throw new Error("A failed simulator homepage needs a distinct official booking read or a bounded rendered official-site read before retry.");
  }
}
