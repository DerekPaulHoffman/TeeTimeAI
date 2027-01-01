import {
  applyBrowserDiscoveryToCourse,
  applyRecoveredOfficialWebsiteToCourse,
  applyRecoveredGenericCourseIdentityToCourse,
  listRecentCourseAutomationDiscoveries,
  recordAndApplyBrowserDiscoveryToCourse,
  recordBrowserDiscovery,
  retireLegacyPolicyOnlyCourseBlock,
  type ActiveAutomationSearch,
  type BrowserDiscoveryUnownedIncidentExpectation
} from "@/lib/automation/db-service";
import {
  buildBrowserDiscovery,
  enrichClubCaddieDiscovery,
  enrichCpsDiscovery,
  enrichChronogolfDiscovery,
  enrichQuick18Discovery,
  enrichTeesnapDiscovery,
  findCorroboratingAccessBarrier,
  getBestProbeUrl,
  getBestUnsupportedCoverageProbeUrl,
  hasCurrentRepeatedMonitoringFailure,
  isEvidenceOnlyOfficialBookingAccountLink,
  isLegacyTeeItUpPlayUrl,
  keepPolicyOnlyDiscoveryActionable,
  membersOnlyTeeTimeLabel,
  prioritizeBrowserDiscoveryLinks,
  sanitizeBrowserDiscoveryAccessEvidence,
  shouldQueueBrowserProbe,
  type BrowserProbeCourseInput,
  type BrowserDiscovery,
  type BrowserDiscoveryEvidence
} from "@/lib/automation/browser-discovery";
import {
  getProviderPublicBookingLandingIdentity,
  isProviderInfrastructureUrl,
  isProviderPublicBookingLandingUrl,
  isProviderTrackingQueryParameter,
  resolveProviderCapability
} from "@/lib/automation/provider-capabilities";
import { runProviderFamilyTasks } from "@/lib/automation/provider-concurrency";
import { getCourseLocalDateStorageBoundary } from "@/lib/automation/date-boundary";
import {
  beginCourseProviderObservation,
  markCourseProviderObservationUnreconciled,
  releaseCourseProviderObservation,
  startCourseProviderObservationHeartbeat,
  type CourseProviderObservationLease
} from "@/lib/automation/provider-execution-marker";
import { runWithProviderRequestLease } from "@/lib/automation/provider-request-lease";
import { enrichGolfGeekDiscovery } from "@/lib/automation/golf-geek-discovery";
import { isGolfGeekMetadata } from "@/lib/adapters/golf-geek";
import {
  createAddressPinnedPublicFetchTransport,
  type AddressPinnedPublicFetchDependencies
} from "@/lib/automation/address-pinned-public-fetch";
import { evaluateMonitoringGate } from "@/lib/automation/policy";
import {
  haveCompatibleCourseNames,
  haveCompatibleOfficialPageCourseNames,
  haveCompatibleOfficialPageCourseNamesWithVerifiedLayout,
  hasConflictingOfficialCourseIdentityDiscriminator,
  isConflictingOfficialPageCourseIdentity,
  isExplicitCourseIdentityName,
  isGenericCourseName,
  isOfficialOrganizationIdentityCorroboratedByUrl,
  normalizeOfficialPagePresentationIdentity,
  normalizeCourseIdentityName
} from "@/lib/places/course-identity";
import { normalizeLayoutHoleCounts } from "@/lib/courses/course-layout";
import { getGooglePlacesApiKey, searchNearbyGolfCourses } from "@/lib/places/google";
import { isSufficientNearbyCourseName, selectUniqueNearbyOfficialCourse, type NearbyOfficialCourse } from "@/lib/automation/generic-course-nearby-source";
import { getLocalReaderCourseKey } from "@/lib/local-reader/service";
import { prisma } from "@/lib/prisma";
import { detectOfficialSharedFacility, type DetectedFacility } from "@/lib/courses/shared-facility-detection";
import { detectAndSaveFacilityCourses } from "@/lib/courses/detect-and-save-facility";

const DISCOVERY_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const DISCOVERY_RETRY_DELAY_MS = 30 * 60 * 1000;
const MAX_DISCOVERY_ATTEMPTS_PER_DAY = 2;
const MAX_REPLAY_REVIEW_WINDOW_MS = 181 * 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 4;
const MAX_BOOKING_LINK_FOLLOWUPS = 2;
const MAX_HTML_BYTES = 1_500_000;
const ADDRESS_PINNED_REDIRECT_LIMIT = 4;
const LEGACY_POLICY_RECONCILIATION_MARKER = "legacy-policy-reconciliation";

type PublicHtmlUrlPolicy = (url: URL) => boolean;

export function createAddressPinnedPublicFetch(
  dependencies: AddressPinnedPublicFetchDependencies = {}
): typeof fetch {
  return createAddressPinnedPublicFetchTransport(
    {
      parseUrl: parseSafePublicUrl,
      maxResponseBytes: MAX_HTML_BYTES,
      redirectLimit: ADDRESS_PINNED_REDIRECT_LIMIT,
      timeoutMs: FETCH_TIMEOUT_MS
    },
    dependencies
  );
}

const addressPinnedPublicFetch = createAddressPinnedPublicFetch();

/** Scope the provider's public bootstrap state to this one identity read. */
export function createClubCaddieIdentityPublicFetch(
  bookingUrl: string,
  dependencies: AddressPinnedPublicFetchDependencies = {}
): typeof fetch {
  if (!isProviderPublicBookingLandingUrl(bookingUrl) ||
      resolveProviderCapability({ detectedBookingUrl: bookingUrl }).providerFamilyKey !== "CLUB_CADDIE") {
    throw new Error("Identity read requires a public Club Caddie landing");
  }
  const base = new URL(bookingUrl);
  if (base.search || base.hash) throw new Error("Identity read requires a canonical landing");
  const scope = getProviderPublicBookingLandingIdentity(base);
  let publicInteraction: string | null = null;
  const pinned = createAddressPinnedPublicFetchTransport({
    maxResponseBytes: MAX_HTML_BYTES, redirectLimit: 0, timeoutMs: FETCH_TIMEOUT_MS,
    parseUrl: (value) => {
      const url = new URL(value);
      const canonical = new URL(url);
      canonical.search = "";
      if (!isProviderPublicBookingLandingUrl(canonical) ||
          getProviderPublicBookingLandingIdentity(canonical) !== scope || url.hash) {
        throw new Error("Public identity request changed provider scope");
      }
      const entries = [...url.searchParams.entries()];
      const isBootstrap = entries.length === 1 && entries[0][0] === "SetSessionIdInLocalStorage" && entries[0][1] === "true";
      const isCurrentPublicSession = publicInteraction !== null &&
        url.searchParams.get("Interaction") === publicInteraction &&
        new Set(entries.map(([key]) => key)).size === entries.length &&
        entries.every(([key, entry]) => key === "Interaction" ||
          (key === "date" && /^(?:\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4})$/.test(entry)) ||
          (key === "player" && /^[0-4]$/.test(entry)) ||
          (key === "ratetype" && /^[a-z0-9_-]{1,40}$/i.test(entry)));
      if (!isBootstrap && !isCurrentPublicSession) throw new Error("Public identity request has unverified session state");
      return url;
    }
  }, dependencies);
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (init?.redirect !== "manual") throw new Error("Identity redirects must be checked by the provider reader");
    const response = await pinned(input, init);
    const requestUrl = new URL(input instanceof Request ? input.url : String(input));
    if (requestUrl.searchParams.get("SetSessionIdInLocalStorage") === "true" && response.ok) {
      const received = response.headers.get("session-id");
      publicInteraction = received && /^[a-z0-9_-]{8,128}$/i.test(received) ? received : null;
    }
    return response;
  }) as typeof fetch;
}

class ProviderDiscoveryLeaseDeferredError extends Error {
  constructor() {
    super("Provider discovery capacity is temporarily unavailable");
    this.name = "ProviderDiscoveryLeaseDeferredError";
  }
}

type MonitoringDiscoveryProviderObservation = {
  lease: CourseProviderObservationLease;
  providerObservedAt: Date;
  markProviderExecutionStarted: () => void;
  assertObservationOwned: () => void;
};

async function runWithMonitoringDiscoveryProviderObservation<T>(input: {
  courseId: string;
  worker: (observation: MonitoringDiscoveryProviderObservation) => Promise<T>;
}): Promise<{ acquired: false } | { acquired: true; value: T }> {
  const lease = await beginCourseProviderObservation({
    courseId: input.courseId
  });
  if (!lease) return { acquired: false };

  const heartbeat = startCourseProviderObservationHeartbeat(lease);
  let providerExecutionStarted = false;
  let heartbeatError: unknown = null;
  try {
    return {
      acquired: true,
      value: await input.worker({
        lease,
        providerObservedAt: lease.observationStartedAt,
        markProviderExecutionStarted: () => {
          providerExecutionStarted = true;
        },
        assertObservationOwned: () => heartbeat.assertOwned()
      })
    };
  } finally {
    try {
      await heartbeat.stop();
    } catch (error) {
      heartbeatError = error;
    }

    try {
      if (providerExecutionStarted) {
        // Landing-page and directory discovery can update durable provider
        // metadata, but it does not reconcile current tee-sheet availability.
        // Keep its source watermark until a later canonical monitoring check
        // advances match/status state and safely replaces this marker.
        const retained = await markCourseProviderObservationUnreconciled(lease);
        if (!retained && !heartbeatError) {
          heartbeatError = new Error(
            "Provider discovery source could not be retained for reconciliation."
          );
        }
      } else if (lease.supersededUnresolvedObservationStartedAt) {
        const retained = await markCourseProviderObservationUnreconciled(lease, {
          preserveSupersededSource: true
        });
        if (!retained && !heartbeatError) {
          heartbeatError = new Error(
            "Superseded provider discovery source could not be retained."
          );
        }
      } else {
        await releaseCourseProviderObservation(lease);
      }
    } catch (error) {
      heartbeatError ??= error;
    }

    if (heartbeatError) throw heartbeatError;
  }
}

export class OfficialSiteHttpError extends Error {
  constructor(
    readonly status: number,
    readonly finalUrl: string
  ) {
    super(`Official site returned HTTP ${status}`);
    this.name = "OfficialSiteHttpError";
  }
}

class LegacyProphetCookielessSessionRedirectError extends Error {
  constructor() {
    super("Legacy Prophet returned a cookieless session redirect");
    this.name = "LegacyProphetCookielessSessionRedirectError";
  }
}

class OfficialSiteWaitingRoomRedirectError extends Error {
  constructor() {
    super("Official source redirected to a waiting room; redirect was not followed");
    this.name = "OfficialSiteWaitingRoomRedirectError";
  }
}

type LegacyProphetConfiguration = {
  providerUrl: string;
  courseName: string;
  courseIds: number[];
  sourceKind: "WIDGET" | "OFFICIAL_LINK";
};

type LegacyProphetFollowupOutcome = {
  providerUrl: string;
  outcome:
    | "MANAGED_CHALLENGE"
    | "MODERN_CPS_TENANT"
    | "NO_MODERN_CPS_TENANT"
    | "HTTP_ACCESS"
    | "HTTP_5XX"
    | "HTTP_ERROR"
    | "TIMEOUT"
    | "FETCH_FAILED";
  status?: number;
  modernCpsUrl?: string;
};

type CollectedPageEvidence = Pick<
  BrowserDiscoveryEvidence,
  | "sourceUrl"
  | "finalUrl"
  | "sourcePageAvailability"
  | "observedUrls"
  | "linkCandidates"
  | "officialPage"
  | "visibleText"
  | "bookingSurfaceText"
  | "accessBarriers"
  | "corroboratedAccessBarrier"
  | "teeItUpLegacyConfigurations"
> & {
  detectedFacility?: DetectedFacility;
  legacyProphetConfigurations: LegacyProphetConfiguration[];
  legacyProphetFollowupOutcomes: LegacyProphetFollowupOutcome[];
};

type CollectedLinkCandidate = {
  url: string;
  label: string;
  evidenceOnlyAccountAccess?: boolean;
  targetScopedRedirect?: boolean;
  inferredCourseBookingRoute?: boolean;
  embeddedProviderEvidence?: boolean;
  legacyProphetConfiguration?: LegacyProphetConfiguration;
};

type RecentCourseAutomationDiscovery = Awaited<
  ReturnType<typeof listRecentCourseAutomationDiscoveries>
>[number];

type MonitoringDiscoveryCourse = ActiveAutomationSearch["preferences"][number]["course"] &
  Pick<BrowserProbeCourseInput, "monitoringFailureEvidence">;

type MonitoringDiscoveryCandidate = {
  course: MonitoringDiscoveryCourse;
  sourceUrl: string;
};

type RemediationDiscoveryContext = {
  courseIds: string[];
  dispatchedAt: Date;
};

async function resolveRemediationDiscoveryContext(
  search: ActiveAutomationSearch,
  now: Date
): Promise<RemediationDiscoveryContext | null> {
  const remediationDispatchVersion = search.remediationDispatchVersion;
  const checkLeaseExpiresAt = search.checkLeaseExpiresAt;
  if (
    !search.remediationDispatchKey ||
    remediationDispatchVersion === null ||
    (search.scheduleVersion !== remediationDispatchVersion &&
      search.scheduleVersion !== remediationDispatchVersion + 1) ||
    !search.checkLeaseToken ||
    !checkLeaseExpiresAt ||
    checkLeaseExpiresAt.getTime() <= now.getTime()
  ) {
    return null;
  }

  const preferenceCourseIds = search.preferences.map((preference) => preference.course.id);
  if (preferenceCourseIds.length === 0) {
    return null;
  }

  const dispatches = await prisma.courseSupportBatchSearch.findMany({
    where: {
      teeSearchId: search.id,
      scheduleVersion: remediationDispatchVersion,
      removedAt: null,
      teeSearch: {
        is: {
          status: "ACTIVE",
          mode: "OUTDOOR",
          scheduleVersion: search.scheduleVersion,
          remediationDispatchKey: search.remediationDispatchKey,
          remediationDispatchVersion,
          checkLeaseToken: search.checkLeaseToken,
          checkLeaseExpiresAt: {
            equals: checkLeaseExpiresAt,
            gt: now
          }
        }
      },
      batch: {
        is: {
          status: "VERIFYING",
          recheckDispatchKey: search.remediationDispatchKey,
          releaseSha: { not: null },
          deployedAt: { not: null },
          recheckDispatchStartedAt: { not: null },
          recheckDispatchedAt: { not: null }
        }
      }
    },
    select: {
      scheduleVersion: true,
      removedAt: true,
      teeSearch: {
        select: {
          id: true,
          status: true,
          mode: true,
          scheduleVersion: true,
          remediationDispatchKey: true,
          remediationDispatchVersion: true,
          checkLeaseToken: true,
          checkLeaseExpiresAt: true,
          preferences: {
            where: { courseId: { in: preferenceCourseIds } },
            select: { courseId: true }
          }
        }
      },
      batch: {
        select: {
          status: true,
          releaseSha: true,
          deployedAt: true,
          recheckDispatchKey: true,
          recheckDispatchStartedAt: true,
          recheckDispatchedAt: true,
          incidents: {
            where: {
              result: { not: "FINAL_DISPOSITION" },
              courseId: { in: preferenceCourseIds }
            },
            select: {
              courseId: true
            }
          }
        }
      }
    },
    take: 2
  });
  if (dispatches.length !== 1) {
    return null;
  }

  const dispatch = dispatches[0];
  const currentSearch = dispatch.teeSearch;
  if (
    dispatch.scheduleVersion !== remediationDispatchVersion ||
    dispatch.removedAt !== null ||
    !currentSearch ||
    currentSearch.id !== search.id ||
    currentSearch.status !== "ACTIVE" ||
    currentSearch.mode === "SIMULATOR" ||
    currentSearch.scheduleVersion !== search.scheduleVersion ||
    currentSearch.remediationDispatchKey !== search.remediationDispatchKey ||
    currentSearch.remediationDispatchVersion !== remediationDispatchVersion ||
    currentSearch.checkLeaseToken !== search.checkLeaseToken ||
    !currentSearch.checkLeaseExpiresAt ||
    currentSearch.checkLeaseExpiresAt.getTime() !== checkLeaseExpiresAt.getTime() ||
    currentSearch.checkLeaseExpiresAt.getTime() <= now.getTime() ||
    dispatch.batch.status !== "VERIFYING" ||
    dispatch.batch.recheckDispatchKey !== search.remediationDispatchKey ||
    !dispatch.batch.releaseSha ||
    !dispatch.batch.deployedAt ||
    !dispatch.batch.recheckDispatchStartedAt ||
    !dispatch.batch.recheckDispatchedAt
  ) {
    return null;
  }

  const currentPreferenceIds = new Set(
    currentSearch.preferences.map((preference) => preference.courseId)
  );
  const courseIds = [
    ...new Set(
      dispatch.batch.incidents
        .map((incident) => incident.courseId)
        .filter((courseId) => currentPreferenceIds.has(courseId))
    )
  ];
  if (courseIds.length === 0) {
    return null;
  }

  return {
    courseIds,
    dispatchedAt: dispatch.batch.recheckDispatchStartedAt
  };
}

export type SearchMonitoringDiscoveryResult = {
  attemptedCourseIds: string[];
  appliedCourseIds: string[];
  failedCourseIds: string[];
  deferredCourseIds: string[];
  retryCourseIds: string[];
};

type SearchMonitoringDiscoveryOptions = {
  includeCourseIds?: readonly string[];
  forceFreshCourseIds?: readonly string[];
  preferOfficialWebsiteForUnsupportedCourseIds?: readonly string[];
  expectedUnownedIncidentsByCourseId?: ReadonlyMap<
    string,
    BrowserDiscoveryUnownedIncidentExpectation
  >;
  onSharedFacilityDetected?: (courseId: string, detection: DetectedFacility) => void;
};

type MissingOfficialWebsiteCourse = {
  id: string;
  googlePlaceId: string | null;
  name: string;
  address: string | null;
  city: string | null;
  stateCode: string | null;
  latitude: number;
  longitude: number;
  website: string | null;
  isPublic: boolean | null;
  detectedBookingUrl: string | null;
  updatedAt: Date;
};

export function corroborateNearbyCourseOnOfficialPage(
  candidate: NearbyOfficialCourse, html: string, pageUrl: string,
) {
  if (!isSufficientNearbyCourseName(candidate.name)) return null;
  const names = [candidate.name,
    candidate.name.replace(/\s+(?:and|&)\s+(?:banquet\s+facility|event\s+(?:center|centre|venue))\s*$/iu, "").trim(),
  ].filter((name, index, all) => Boolean(name) && all.indexOf(name) === index);
  const title = getOfficialPageMarkupIdentities(html).primary[0] ?? "";
  const titleSegments = title.split(/\s+(?:\||[•–—]|-\s)\s*/u).map(segment => segment.trim());
  for (const name of names) {
    if (titleSegments.some(segment =>
      getFirstPartyOfficialPageIdentityStatus(name, segment, [], pageUrl) === "MATCH")) {
      return name;
    }
  }
  const streetTokens = normalizeAddressTokens(candidate.address?.split(",")[0]);
  if (streetTokens.length < 3 || !/^\d+$/u.test(streetTokens[0])) return null;
  const visibleHtml = html.replace(/<(script|style|template|textarea|svg)\b[^>]*>[\s\S]*?<\/\1>/giu, " ");
  const words = normalizeAddressTokens(stripHtml(decodeHtmlEntities(visibleHtml)));
  for (const name of names) {
    const nameTokens = normalizeAddressTokens(name);
    for (let i = 0; i <= words.length - nameTokens.length; i += 1) {
      if (!nameTokens.every((token, offset) => words[i + offset] === token)) continue;
      for (let j = i + nameTokens.length; j <= Math.min(i + nameTokens.length + 3,
        words.length - streetTokens.length); j += 1) {
        if (streetTokens.every((token, offset) => words[j + offset] === token)) return name;
      }
    }
  }
  return null;
}

async function readExactGenericPlace(
  course: MissingOfficialWebsiteCourse,
  googleFetch: typeof fetch,
): Promise<NearbyOfficialCourse | null> {
  const placeId = course.googlePlaceId?.trim().replace(/^places\//u, "");
  const apiKey = getGooglePlacesApiKey();
  if (!placeId || !/^[A-Za-z0-9_-]{10,200}$/u.test(placeId) || !apiKey) return null;
  const response = await googleFetch(
    `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`,
    { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: {
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": "id,displayName,location,types,primaryType,businessStatus",
    } },
  );
  if (!response.ok) return null;
  const place = (await response.json()) as GoogleOfficialWebsiteCandidate;
  const exactId = typeof place.id === "string" ? place.id.replace(/^places\//u, "") : null;
  const name = place.displayName?.text;
  const latitude = place.location?.latitude;
  const longitude = place.location?.longitude;
  if (exactId !== placeId || typeof name !== "string" || !isGenericCourseName(name) ||
      typeof latitude !== "number" || !Number.isFinite(latitude) ||
      typeof longitude !== "number" || !Number.isFinite(longitude) ||
      place.businessStatus === "CLOSED_PERMANENTLY" ||
      place.primaryType !== "golf_course" &&
        (!Array.isArray(place.types) || !place.types.includes("golf_course"))) return null;
  return { googlePlaceId: placeId, name, address: course.address,
    city: course.city, stateCode: course.stateCode,
    latitude, longitude, website: null };
}

async function readPublishedNearbyCourses(
  course: MissingOfficialWebsiteCourse,
  publicFetch: typeof fetch,
): Promise<NearbyOfficialCourse[]> {
  let site: URL;
  try {
    site = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "");
  } catch { return []; }
  if (site.protocol !== "https:" || site.hostname !== "teetimespot.com" ||
      site.username || site.password || site.port || site.pathname !== "/" ||
      site.search || site.hash) return [];
  const url = new URL("/api/courses/discover", site.origin);
  url.searchParams.set("latitude", String(course.latitude));
  url.searchParams.set("longitude", String(course.longitude));
  url.searchParams.set("radiusMeters", "1000");
  const response = await publicFetch(url, { cache: "no-store", redirect: "error",
    headers: { Accept: "application/json" } });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return [];
  const payload = (await response.json()) as { demo?: unknown; courses?: unknown };
  if (payload.demo !== false || !Array.isArray(payload.courses) ||
      payload.courses.length > 200) return [];
  return payload.courses.flatMap((value): NearbyOfficialCourse[] => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const candidate = value as Record<string, unknown>;
    if (typeof candidate.googlePlaceId !== "string" || candidate.googlePlaceId.length > 200 ||
        typeof candidate.name !== "string" || candidate.name.length > 200 ||
        typeof candidate.latitude !== "number" || !Number.isFinite(candidate.latitude) ||
        typeof candidate.longitude !== "number" || !Number.isFinite(candidate.longitude)) return [];
    return [{ googlePlaceId: candidate.googlePlaceId, name: candidate.name,
      address: typeof candidate.address === "string" ? candidate.address : null,
      city: typeof candidate.city === "string" ? candidate.city : null,
      stateCode: typeof candidate.stateCode === "string" ? candidate.stateCode : null,
      latitude: candidate.latitude, longitude: candidate.longitude,
      website: typeof candidate.website === "string" ? candidate.website : null }];
  });
}

export async function researchGenericCourseIdentity(
  course: MissingOfficialWebsiteCourse,
  publicFetch: typeof fetch,
  googleFetch: typeof fetch = fetch,
) {
  if (!isGenericCourseName(course.name) || course.isPublic !== true ||
      !course.googlePlaceId || !course.stateCode ||
      !Number.isFinite(course.latitude) || !Number.isFinite(course.longitude)) return null;
  let nearby: NearbyOfficialCourse[];
  if (getGooglePlacesApiKey()) {
    // Public discovery can omit a generic map feature. Read its exact Google
    // ID separately to anchor the nearby selection to the stored place.
    // The address-pinned official-site transport intentionally rejects API
    // hosts. The exact Google Places lookup uses its own fixed API endpoint.
    const exactPlace = await readExactGenericPlace(course, googleFetch);
    if (!exactPlace) return null;
    nearby = [exactPlace, ...(await searchNearbyGolfCourses({
      latitude: course.latitude, longitude: course.longitude, radiusMeters: 1_000,
    })).map(candidate => ({
      googlePlaceId: candidate.googlePlaceId, name: candidate.name,
      address: candidate.address ?? null, city: candidate.city ?? null,
      stateCode: candidate.stateCode ?? null,
      latitude: candidate.latitude, longitude: candidate.longitude,
      website: candidate.website ?? null,
    }))];
  } else {
    // The local responder has no protected Google key. It may use only the
    // production app's public, non-demo discovery response as research input.
    nearby = await readPublishedNearbyCourses(course, publicFetch);
  }
  const unique = selectUniqueNearbyOfficialCourse(course, nearby);
  if (!unique?.candidate.website) return null;
  const website = readSafePublicUrl(unique.candidate.website);
  if (!website) return null;
  const page = await fetchPublicHtmlWithProviderBoundary(website, publicFetch);
  if (!haveSameReplayHostname(website, page.finalUrl) ||
      isInitialOfficialSiteSoftNotFoundPage(page.html)) return null;
  const name = corroborateNearbyCourseOnOfficialPage(unique.candidate, page.html, page.finalUrl);
  if (!name) return null;
  return { name, website, candidatePlaceId: unique.candidate.googlePlaceId,
    evidenceUrl: page.finalUrl };
}

async function refreshGenericCourseIdentities(
  courses: MissingOfficialWebsiteCourse[], publicFetch: typeof fetch,
  googleFetch: typeof fetch,
  expectedUnownedIncidentsByCourseId: SearchMonitoringDiscoveryOptions["expectedUnownedIncidentsByCourseId"],
) {
  for (const course of courses) {
    if (!isGenericCourseName(course.name)) continue;
    await runWithMonitoringDiscoveryProviderObservation({courseId: course.id, worker: async observation => {
      const execution = await runWithProviderRequestLease("SOURCE_MISSING", async () => {
        observation.markProviderExecutionStarted();
        try {
          return await researchGenericCourseIdentity(course, publicFetch, googleFetch);
        } catch {
          // A provider or review-read failure is inconclusive for this course.
          return null;
        }
      });
      if (!execution.acquired || !execution.value) return;
      observation.assertObservationOwned();
      const expectedUnownedIncident = expectedUnownedIncidentsByCourseId?.get(course.id);
      const applied = await applyRecoveredGenericCourseIdentityToCourse({
        courseId: course.id, name: execution.value.name, website: execution.value.website,
        candidatePlaceId: execution.value.candidatePlaceId,
        evidenceUrl: execution.value.evidenceUrl,
        expectedUpdatedAt: course.updatedAt,
        ...(expectedUnownedIncident ? { expectedUnownedIncident } : {}),
        observedAt: observation.providerObservedAt, providerObservation: observation.lease,
      });
      if (applied) {
        course.name = applied.name;
        course.website = applied.website;
        course.updatedAt = applied.updatedAt;
      }
    }});
  }
}

type GoogleOfficialWebsiteCandidate = {
  id?: unknown;
  displayName?: { text?: unknown };
  formattedAddress?: unknown;
  location?: { latitude?: unknown; longitude?: unknown };
  websiteUri?: unknown;
  types?: unknown;
  primaryType?: unknown;
  businessStatus?: unknown;
};

function applyMonitoringDiscovery(
  discovery: BrowserDiscovery,
  expectedCourse: Parameters<typeof applyBrowserDiscoveryToCourse>[1],
  expectedUnownedIncident:
    BrowserDiscoveryUnownedIncidentExpectation | undefined,
  observedAt?: Date
) {
  if (expectedUnownedIncident || observedAt) {
    return applyBrowserDiscoveryToCourse(
      discovery,
      expectedCourse,
      undefined,
      undefined,
      expectedUnownedIncident,
      observedAt
    );
  }
  return expectedCourse
    ? applyBrowserDiscoveryToCourse(discovery, expectedCourse)
    : applyBrowserDiscoveryToCourse(discovery);
}

function retireMonitoringLegacyPolicyBlock(
  courseId: string,
  expectedCourse: Parameters<typeof retireLegacyPolicyOnlyCourseBlock>[1],
  preservation: Parameters<typeof retireLegacyPolicyOnlyCourseBlock>[2],
  expectedUnownedIncident: Parameters<
    typeof retireLegacyPolicyOnlyCourseBlock
  >[3],
  observedAt?: Date,
  providerObservation?: CourseProviderObservationLease
) {
  if (observedAt || providerObservation) {
    return retireLegacyPolicyOnlyCourseBlock(
      courseId,
      expectedCourse,
      preservation,
      expectedUnownedIncident,
      observedAt,
      providerObservation
    );
  }
  return expectedUnownedIncident
    ? retireLegacyPolicyOnlyCourseBlock(
        courseId,
        expectedCourse,
        preservation,
        expectedUnownedIncident
      )
    : retireLegacyPolicyOnlyCourseBlock(courseId, expectedCourse, preservation);
}

async function refreshMissingOfficialWebsites(
  courses: MissingOfficialWebsiteCourse[],
  publicFetch: typeof fetch,
  expectedUnownedIncidentsByCourseId:
    SearchMonitoringDiscoveryOptions["expectedUnownedIncidentsByCourseId"]
) {
  const apiKey = getGooglePlacesApiKey();
  if (!apiKey) {
    return;
  }

  for (const course of courses) {
    const placeId = course.googlePlaceId?.trim();
    if (course.website || course.detectedBookingUrl) {
      continue;
    }
    await runWithMonitoringDiscoveryProviderObservation({
      courseId: course.id,
      worker: async (observation) => {
        const execution = await runWithProviderRequestLease(
          "SOURCE_MISSING",
          async () => {
            observation.markProviderExecutionStarted();
            if (placeId) {
              const response = await publicFetch(
                `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`,
                {
                  cache: "no-store",
                  headers: {
                    "X-Goog-Api-Key": apiKey,
                    "X-Goog-FieldMask": "websiteUri"
                  }
                }
              );
              if (response.ok) {
                const place = (await response.json()) as { websiteUri?: unknown };
                const website = typeof place.websiteUri === "string"
                  ? readSafePublicUrl(place.websiteUri)
                  : null;
                if (website) {
                  return website;
                }
              }
            }

            return searchGooglePlacesForExactOfficialWebsite(
              course,
              apiKey,
              publicFetch
            );
          }
        );
        if (!execution.acquired || !execution.value) {
          return;
        }

        observation.assertObservationOwned();
        const expectedUnownedIncident =
          expectedUnownedIncidentsByCourseId?.get(course.id);
        const applied = await applyRecoveredOfficialWebsiteToCourse({
          courseId: course.id,
          website: execution.value,
          expectedUpdatedAt: course.updatedAt,
          ...(expectedUnownedIncident ? { expectedUnownedIncident } : {}),
          observedAt: observation.providerObservedAt,
          providerObservation: observation.lease
        });
        if (applied?.website === execution.value) {
          course.website = applied.website;
          course.updatedAt = applied.updatedAt;
        }
      }
    });
  }
}

async function searchGooglePlacesForExactOfficialWebsite(
  course: MissingOfficialWebsiteCourse,
  apiKey: string,
  publicFetch: typeof fetch
) {
  const query = [course.name, course.address, course.city, course.stateCode]
    .map((value) => value?.trim())
    .filter(Boolean)
    .join(", ");
  if (!query) {
    return null;
  }

  const response = await publicFetch(
    "https://places.googleapis.com/v1/places:searchText",
    {
      method: "POST",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask":
          "places.id,places.displayName,places.formattedAddress,places.location,places.websiteUri,places.types,places.primaryType,places.businessStatus"
      },
      body: JSON.stringify({
        textQuery: query,
        languageCode: "en",
        includedType: "golf_course",
        strictTypeFiltering: true,
        pageSize: 5,
        rankPreference: "RELEVANCE",
        ...(Number.isFinite(course.latitude) && Number.isFinite(course.longitude)
          ? {
              locationBias: {
                circle: {
                  center: {
                    latitude: course.latitude,
                    longitude: course.longitude
                  },
                  radius: 10_000
                }
              }
            }
          : {})
      })
    }
  );
  if (!response.ok) {
    return null;
  }

  const payload = (await response.json()) as {
    places?: GoogleOfficialWebsiteCandidate[];
  };
  const matches = (payload.places ?? []).flatMap((candidate) => {
    const website = typeof candidate.websiteUri === "string"
      ? readSafePublicUrl(candidate.websiteUri)
      : null;
    if (!website || !isExactGoogleOfficialWebsiteCandidate(course, candidate)) {
      return [];
    }
    return [website];
  });
  const unique = [...new Set(matches)];
  return unique.length === 1 ? unique[0] : null;
}

function isExactGoogleOfficialWebsiteCandidate(
  course: MissingOfficialWebsiteCourse,
  candidate: GoogleOfficialWebsiteCandidate
) {
  const candidateTypes = Array.isArray(candidate.types)
    ? candidate.types.filter((value): value is string => typeof value === "string")
    : [];
  if (
    candidate.primaryType !== "golf_course" ||
    !candidateTypes.includes("golf_course") ||
    candidate.businessStatus === "CLOSED_PERMANENTLY"
  ) {
    return false;
  }

  const expectedPlaceId = normalizeGooglePlaceId(course.googlePlaceId);
  const candidatePlaceId = normalizeGooglePlaceId(candidate.id);
  if (expectedPlaceId) {
    return candidatePlaceId === expectedPlaceId;
  }

  const candidateName = candidate.displayName?.text;
  const candidateAddress =
    typeof candidate.formattedAddress === "string" ? candidate.formattedAddress : null;
  const latitude = candidate.location?.latitude;
  const longitude = candidate.location?.longitude;
  return Boolean(
    typeof candidateName === "string" &&
      haveCompatibleOfficialPageCourseNames(course.name, candidateName) &&
      hasExactGoogleCandidateAddressCorroboration(course, candidateAddress) &&
      typeof latitude === "number" &&
      typeof longitude === "number" &&
      Number.isFinite(course.latitude) &&
      Number.isFinite(course.longitude) &&
      getCoordinateDistanceMeters(
        course.latitude,
        course.longitude,
        latitude,
        longitude
      ) <= 2_000
  );
}

const ADDRESS_TOKEN_ALIASES: Readonly<Record<string, string>> = {
  avenue: "ave",
  boulevard: "blvd",
  circle: "cir",
  court: "ct",
  drive: "dr",
  east: "e",
  highway: "hwy",
  lane: "ln",
  north: "n",
  parkway: "pkwy",
  place: "pl",
  road: "rd",
  route: "rt",
  south: "s",
  street: "st",
  terrace: "ter",
  trail: "trl",
  west: "w"
};

function hasExactGoogleCandidateAddressCorroboration(
  course: MissingOfficialWebsiteCourse,
  candidateAddress: string | null
) {
  const expectedAddressTokens = normalizeAddressTokens(course.address?.split(",")[0] ?? null);
  const expectedCityTokens = normalizeAddressTokens(course.city);
  const expectedStateTokens = normalizeAddressTokens(course.stateCode);
  if (
    expectedAddressTokens.length === 0 ||
    expectedCityTokens.length === 0 ||
    expectedStateTokens.length === 0
  ) {
    return false;
  }
  if (!candidateAddress) {
    return false;
  }
  const candidateParts = candidateAddress.split(",");
  const candidateAddressTokens = new Set(normalizeAddressTokens(candidateParts[0]));
  const candidateLocalityTokens = new Set(
    normalizeAddressTokens(candidateParts.slice(1).join(" "))
  );
  return (
    expectedAddressTokens.every((token) => candidateAddressTokens.has(token)) &&
    expectedCityTokens.every((token) => candidateLocalityTokens.has(token)) &&
    expectedStateTokens.every((token) => candidateLocalityTokens.has(token))
  );
}

function normalizeAddressTokens(value: string | null | undefined) {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLocaleLowerCase("en-US")
    .match(/[a-z0-9]+/gu)
    ?.map((token) => ADDRESS_TOKEN_ALIASES[token] ?? token) ?? [];
}

function normalizeGooglePlaceId(value: unknown) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/^places\//u, "");
  return normalized || null;
}

function getCoordinateDistanceMeters(
  leftLatitude: number,
  leftLongitude: number,
  rightLatitude: number,
  rightLongitude: number
) {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const latitudeDelta = radians(rightLatitude - leftLatitude);
  const longitudeDelta = radians(rightLongitude - leftLongitude);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(leftLatitude)) *
      Math.cos(radians(rightLatitude)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function prepareSearchMonitoring(
  search: ActiveAutomationSearch,
  fetchImpl: typeof fetch | undefined = undefined,
  now = new Date(),
  options: SearchMonitoringDiscoveryOptions = {}
): Promise<SearchMonitoringDiscoveryResult> {
  // Simulator offerings have independent evidence and must not update outdoor course knowledge.
  if (search.mode === "SIMULATOR") return {
    attemptedCourseIds: [], appliedCourseIds: [], failedCourseIds: [],
    deferredCourseIds: [], retryCourseIds: [],
  };
  const publicFetch = fetchImpl ?? addressPinnedPublicFetch;
  const includeCourseIds = new Set(options.includeCourseIds ?? []);
  const forceFreshCourseIds = new Set(options.forceFreshCourseIds ?? []);
  const officialWebsiteFirstCourseIds = new Set(
    options.preferOfficialWebsiteForUnsupportedCourseIds ?? []
  );
  const remediationContext = await resolveRemediationDiscoveryContext(search, now);
  const sourceRefreshCourseIds = new Set([
    ...includeCourseIds,
    ...forceFreshCourseIds,
    ...(remediationContext?.courseIds ?? [])
  ]);
  const sourceRefreshCourses = search.preferences
    .map(preference => preference.course)
    .filter(course => sourceRefreshCourseIds.has(course.id));
  await refreshGenericCourseIdentities(sourceRefreshCourses, publicFetch,
    fetchImpl ?? fetch,
    options.expectedUnownedIncidentsByCourseId);
  await refreshMissingOfficialWebsites(
    sourceRefreshCourses,
    publicFetch,
    options.expectedUnownedIncidentsByCourseId
  );
  const repeatedFailureEvidenceByCourse = await listRepeatedMonitoringFailureEvidence(
    search.preferences.map((preference) => preference.course.id)
  );
  const probeCourses = search.preferences
    .map((preference) => ({
      ...preference.course,
      monitoringFailureEvidence: repeatedFailureEvidenceByCourse.get(preference.course.id)
    }))
    .filter(
      (course) =>
        course.monitoringMode !== "LOCAL_READER_ONLY" &&
        course.monitoringMode !== "BROWSER_ONLY" &&
        course.monitoringMode !== "CONTACT_ONLY"
    )
    .filter(
      (course) =>
        includeCourseIds.has(course.id) ||
        forceFreshCourseIds.has(course.id) ||
        shouldQueueBrowserProbe(course) ||
        shouldRevalidatePrivateCourseIdentity(course, now) ||
        shouldRediscoverFailedRunnableProvider(
          course,
          repeatedFailureEvidenceByCourse.get(course.id),
          now
        ) ||
        isLegacyPolicyOnlyBlock(course)
    );
  const candidateInputs = probeCourses.map((course) => {
    const repeatedFailureEvidence = repeatedFailureEvidenceByCourse.get(course.id);
    return {
      course,
      sourceUrl: shouldRevalidatePrivateCourseIdentity(course, now)
        ? getSafePrivateIdentityRevalidationUrl(course)
        : shouldRediscoverFailedRunnableProvider(course, repeatedFailureEvidence, now)
          ? getSafeRunnableProviderRediscoveryUrl(course)
          : getSafeMonitoringProbeUrl(course,
              forceFreshCourseIds.has(course.id) && officialWebsiteFirstCourseIds.has(course.id))
    };
  });
  const appliedCourseIds: string[] = [];
  const deferredCourseIds: string[] = [];
  for (const { course, sourceUrl } of candidateInputs) {
    if (sourceUrl || !isLegacyPolicyOnlyBlock(course)) {
      continue;
    }
    const expectedCourse = getMonitoringCourseExpectation(course);
    const expectedUnownedIncident =
      options.expectedUnownedIncidentsByCourseId?.get(course.id);
    const retired = expectedCourse
      ? await retireMonitoringLegacyPolicyBlock(
          course.id,
          expectedCourse,
          getLegacyPolicyEvidencePreservation(course),
          expectedUnownedIncident
        )
      : null;
    if (retired) {
      appliedCourseIds.push(course.id);
    } else if (expectedUnownedIncident) {
      deferredCourseIds.push(course.id);
  }
  }
  const candidates = candidateInputs.filter(
    (candidate): candidate is typeof candidate & { sourceUrl: string } =>
      Boolean(candidate.sourceUrl)
  );

  if (candidates.length === 0) {
    return {
      attemptedCourseIds: [],
      appliedCourseIds,
      failedCourseIds: [],
      deferredCourseIds,
      retryCourseIds: []
    };
  }

  const normalLookbackStartedAt = new Date(now.getTime() - DISCOVERY_LOOKBACK_MS);
  const requestedLookbackStartedAt = remediationContext
    ? new Date(
        Math.min(normalLookbackStartedAt.getTime(), remediationContext.dispatchedAt.getTime()) - 1
      )
    : normalLookbackStartedAt;
  const recentDiscoveries = await listRecentCourseAutomationDiscoveries(
    candidates.map((candidate) => candidate.course.id),
    requestedLookbackStartedAt
  );
  const remediationCourseIds = new Set(remediationContext?.courseIds ?? []);
  const postDispatchDiscoveryCourseIds = new Set(
    remediationContext
      ? recentDiscoveries
          .filter(
            (discovery) =>
              remediationCourseIds.has(discovery.courseId) &&
              discovery.createdAt.getTime() >= remediationContext.dispatchedAt.getTime()
          )
          .map((discovery) => discovery.courseId)
      : []
  );
  const discoveriesByCourse = new Map<string, Date[]>();
  const recentDiscoveriesByCourse = new Map<string, RecentCourseAutomationDiscovery[]>();
  const previousEvidenceByCourse = new Map<string, unknown>();
  for (const discovery of recentDiscoveries
    .filter((candidate) => isFreshDiscovery(candidate.createdAt, now))
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())) {
    const attempts = discoveriesByCourse.get(discovery.courseId) ?? [];
    attempts.push(discovery.createdAt);
    discoveriesByCourse.set(discovery.courseId, attempts);
    const courseDiscoveries = recentDiscoveriesByCourse.get(discovery.courseId) ?? [];
    courseDiscoveries.push(discovery);
    recentDiscoveriesByCourse.set(discovery.courseId, courseDiscoveries);
    if (!previousEvidenceByCourse.has(discovery.courseId)) {
      previousEvidenceByCourse.set(discovery.courseId, discovery.evidence);
    }
  }

  const attemptedCourseIds: string[] = [];
  const failedCourseIds: string[] = [];
  const resolvedLegacyPolicyCourseIds = new Set<string>();
  const replayAppliedCourseIds = new Set<string>();

  for (const candidate of candidates) {
    if (forceFreshCourseIds.has(candidate.course.id)) {
      continue;
    }
    if (
      (discoveriesByCourse.get(candidate.course.id)?.length ?? 0) < MAX_DISCOVERY_ATTEMPTS_PER_DAY
    ) {
      continue;
    }
    const replayed = replayRecentInspectedDiscovery(
      candidate,
      recentDiscoveriesByCourse.get(candidate.course.id) ?? [],
      now
    );
    if (!replayed) {
      continue;
    }
    const expectedCourse = getMonitoringCourseExpectation(candidate.course);
    const expectedUnownedIncident =
      options.expectedUnownedIncidentsByCourseId?.get(candidate.course.id);
    const applied = await applyMonitoringDiscovery(
      replayed.discovery,
      expectedCourse,
      expectedUnownedIncident,
      replayed.observedAt
    );
    if (expectedUnownedIncident && !applied) {
      deferredCourseIds.push(candidate.course.id);
      continue;
    }
    if (applied) {
      appliedCourseIds.push(candidate.course.id);
      replayAppliedCourseIds.add(candidate.course.id);
      if (
        isLegacyPolicyOnlyBlock(candidate.course) &&
        replacesLegacyPolicyOnlyBlock(replayed.discovery)
      ) {
        resolvedLegacyPolicyCourseIds.add(candidate.course.id);
      }
    }
  }

  const forcedPolicyReconciliationCourseIds = new Set(
    candidates
      .filter(({ course }) =>
        shouldForceLegacyPolicyReconciliation(
          course,
          discoveriesByCourse.get(course.id) ?? [],
          recentDiscoveriesByCourse.get(course.id) ?? [],
          now
        )
      )
      .map(({ course }) => course.id)
  );
  const dueCandidates = candidates.filter(({ course }) => {
    const attempts = discoveriesByCourse.get(course.id) ?? [];
    const remediationOverrideEligible = Boolean(
      remediationContext &&
      remediationCourseIds.has(course.id) &&
      !postDispatchDiscoveryCourseIds.has(course.id) &&
      !replayAppliedCourseIds.has(course.id)
    );
    return (
      forceFreshCourseIds.has(course.id) ||
      forcedPolicyReconciliationCourseIds.has(course.id) ||
      shouldAttemptMonitoringDiscovery(attempts, now) ||
      remediationOverrideEligible
    );
  });
  await runProviderFamilyTasks(
    dueCandidates,
    ({ course, sourceUrl }) =>
      resolveProviderCapability({
        ...course,
        detectedBookingUrl: sourceUrl
      }).providerFamilyKey,
    async ({ course, sourceUrl }) => {
      const observation = await runWithMonitoringDiscoveryProviderObservation({
        courseId: course.id,
        worker: async (providerObservation) => {
          const bindObservedFetch = (transport: typeof fetch) => createProviderLeasedDiscoveryFetch((async (
            input: Parameters<typeof fetch>[0],
            init?: RequestInit
          ) => {
            providerObservation.markProviderExecutionStarted();
            return transport(input, init);
          }) as typeof fetch);
          const leasedFetch = bindObservedFetch(publicFetch);
          const forcedPolicyReconciliation =
            forcedPolicyReconciliationCourseIds.has(course.id);
          const markAttempted = () => {
            if (!attemptedCourseIds.includes(course.id)) {
              attemptedCourseIds.push(course.id);
            }
          };
          let discovery: BrowserDiscovery;
          let detectedFacility: DetectedFacility | undefined;
          try {
            const officialWebsite = readSafePublicUrl(course.website);
            const verifiedLayoutHoleCounts = course.layoutHolesVerifiedAt
              ? normalizeLayoutHoleCounts(course.layoutHoleCounts)
              : [];
            const collected = await collectOfficialSiteEvidence(
              sourceUrl,
              leasedFetch,
              course.name,
              new Map<
                string,
                Promise<Awaited<ReturnType<typeof fetchPublicHtml>>>
              >(),
              new Map<string, Promise<string | null>>(),
              course.website,
              verifiedLayoutHoleCounts
            );
            const collectedWithCorroboration = {
              ...collected,
              ...(officialWebsite
                ? { officialCourseWebsite: officialWebsite }
                : {}),
              corroboratedAccessBarrier:
                findCorroboratingAccessBarrier(
                  previousEvidenceByCourse.get(course.id),
                  collected.accessBarriers
                ) ?? undefined,
              courseId: course.id,
              courseName: course.name,
              ...(course.detectedPlatform === "TEEITUP" &&
              readSafePublicUrl(course.detectedBookingUrl)
                ? {
                    persistedTeeItUpBookingUrl: readSafePublicUrl(
                      course.detectedBookingUrl
                    )
                  }
                : {}),
              ...(verifiedLayoutHoleCounts.length > 0
                ? { verifiedLayoutHoleCounts }
                : {})
            };
            detectedFacility = collected.detectedFacility;
            const initialDiscovery = buildBrowserDiscovery(
              collectedWithCorroboration
            );
            const legacyProphetAwareDiscovery =
              buildLegacyProphetFallbackDiscovery(
                initialDiscovery,
                collectedWithCorroboration
              );
            const clubCaddieDiscovery = await enrichClubCaddieDiscovery(
              legacyProphetAwareDiscovery, course.name,
              legacyProphetAwareDiscovery.evidence.clubCaddieIdentityCandidate
                ? bindObservedFetch(fetchImpl ?? createClubCaddieIdentityPublicFetch(
                    legacyProphetAwareDiscovery.evidence.clubCaddieIdentityCandidate.providerUrl
                  ))
                : leasedFetch
            );
            let quick18LeaseDeferred = false;
            const quick18Fetch = (async (
              input: Parameters<typeof fetch>[0],
              init?: RequestInit
            ) => {
              try {
                return await leasedFetch(input, init);
              } catch (error) {
                if (error instanceof ProviderDiscoveryLeaseDeferredError) {
                  quick18LeaseDeferred = true;
                }
                throw error;
              }
            }) as typeof fetch;
            const quick18Discovery = await enrichQuick18Discovery(
              clubCaddieDiscovery,
              course.name,
              quick18Fetch,
              getQuick18PublicEvidenceDate(search, course.timeZone, now)
            );
            if (quick18LeaseDeferred) {
              throw new ProviderDiscoveryLeaseDeferredError();
            }
            const chronogolfDiscovery = await enrichChronogolfDiscovery(
              quick18Discovery,
              leasedFetch
            );
            const cpsDiscovery = await enrichCpsDiscovery(
              chronogolfDiscovery,
              course.name,
              leasedFetch
            );
            const golfGeekDiscovery = await enrichGolfGeekDiscovery({
              discovery: cpsDiscovery,
              sourceEvidence: collectedWithCorroboration,
              courseName: course.name,
              courseCity: course.city,
              courseState: course.stateCode,
              officialWebsite,
              publicFetch: leasedFetch,
              apiFetch: bindObservedFetch(fetchImpl ?? fetch)
            });
            const reviewableCpsDiscovery =
              keepIncompleteCpsDiscoveryActionable(golfGeekDiscovery);
            const reasonAwareDiscovery = sanitizeBrowserDiscoveryAccessEvidence(
              keepPolicyOnlyDiscoveryActionable(
                await enrichTeesnapDiscovery(
                  reviewableCpsDiscovery,
                  course.name,
                  leasedFetch
                )
              ),
              collected.accessBarriers
            );
            discovery = forcedPolicyReconciliation
              ? markLegacyPolicyReconciliation(reasonAwareDiscovery)
              : reasonAwareDiscovery;
            detectedFacility = discovery.evidence.detectedFacility ?? detectedFacility;
            if (detectedFacility) discovery = { ...discovery, evidence: { ...discovery.evidence, detectedFacility } };
          } catch (error) {
            if (error instanceof ProviderDiscoveryLeaseDeferredError) {
              deferredCourseIds.push(course.id);
              return;
            }
            markAttempted();
            providerObservation.assertObservationOwned();
            const failedDiscovery = buildFailedDiscovery({
              courseId: course.id,
              sourceUrl,
              detectedPlatform: course.detectedPlatform,
              ...(error instanceof OfficialSiteWaitingRoomRedirectError
                ? { learnedFrom: "official-site-waiting-room-redirect" as const }
                : {}),
              message:
                error instanceof Error
                  ? error.message
                  : "Official-site discovery failed"
            });
            const persistenceInput = forcedPolicyReconciliation
              ? markLegacyPolicyReconciliation(failedDiscovery)
              : failedDiscovery;
            const expectedUnownedIncident =
              options.expectedUnownedIncidentsByCourseId?.get(course.id);
            const persisted = await recordBrowserDiscovery(
              persistenceInput,
              undefined,
              undefined,
              expectedUnownedIncident,
              providerObservation.providerObservedAt,
              providerObservation.lease
            );
            if (expectedUnownedIncident && !persisted) {
              deferredCourseIds.push(course.id);
              return;
            }
            if (isLegacyPolicyOnlyBlock(course)) {
              providerObservation.assertObservationOwned();
              const expectedCourse = getMonitoringCourseExpectation(course);
              const retired = expectedCourse
                ? await retireMonitoringLegacyPolicyBlock(
                    course.id,
                    expectedCourse,
                    getLegacyPolicyEvidencePreservation(course),
                    expectedUnownedIncident,
                    providerObservation.providerObservedAt,
                    providerObservation.lease
                  )
                : null;
              if (retired) {
                appliedCourseIds.push(course.id);
                resolvedLegacyPolicyCourseIds.add(course.id);
              } else if (expectedUnownedIncident) {
                deferredCourseIds.push(course.id);
              }
            }
            failedCourseIds.push(course.id);
            return;
          }

          markAttempted();
          const expectedCourse = getMonitoringCourseExpectation(course);
          const expectedUnownedIncident =
            options.expectedUnownedIncidentsByCourseId?.get(course.id);
          const replacesLegacyPolicy =
            isLegacyPolicyOnlyBlock(course) &&
            replacesLegacyPolicyOnlyBlock(discovery);
          let applied = null;
          providerObservation.assertObservationOwned();
          if (isLegacyPolicyOnlyBlock(course) && !replacesLegacyPolicy) {
            const persisted = await recordBrowserDiscovery(
              discovery,
              undefined,
              undefined,
              expectedUnownedIncident,
              providerObservation.providerObservedAt,
              providerObservation.lease
            );
            if (expectedUnownedIncident && !persisted) {
              deferredCourseIds.push(course.id);
              return;
            }

            providerObservation.assertObservationOwned();
            const retired = expectedCourse
              ? await retireMonitoringLegacyPolicyBlock(
                  course.id,
                  expectedCourse,
                  getLegacyPolicyEvidencePreservation(course),
                  expectedUnownedIncident,
                  providerObservation.providerObservedAt,
                  providerObservation.lease
                )
              : null;
            if (retired) {
              applied = retired;
              resolvedLegacyPolicyCourseIds.add(course.id);
            } else if (expectedUnownedIncident) {
              deferredCourseIds.push(course.id);
            }
          } else {
            const persisted = await recordAndApplyBrowserDiscoveryToCourse(
              discovery,
              expectedCourse,
              expectedUnownedIncident,
              {
                observedAt: providerObservation.providerObservedAt,
                providerObservation: providerObservation.lease
              }
            );
            if (expectedUnownedIncident && !persisted) {
              deferredCourseIds.push(course.id);
              return;
            }
            applied = persisted?.applied ?? null;
          }
          if (applied) {
            if (detectedFacility) {
              if (options.onSharedFacilityDetected) options.onSharedFacilityDetected(course.id, detectedFacility);
              else await detectAndSaveFacilityCourses(course.id, detectedFacility);
            }
            appliedCourseIds.push(course.id);
            if (replacesLegacyPolicy) {
              resolvedLegacyPolicyCourseIds.add(course.id);
            }
          }
        }
      });
      if (!observation.acquired) {
        deferredCourseIds.push(course.id);
      }
    }
  );

  const attemptedCourseIdSet = new Set(attemptedCourseIds);
  for (const { course } of candidates) {
    if (
      !isLegacyPolicyOnlyBlock(course) ||
      resolvedLegacyPolicyCourseIds.has(course.id) ||
      (!attemptedCourseIdSet.has(course.id) &&
        !hasRecentLegacyPolicyReconciliation(recentDiscoveriesByCourse.get(course.id) ?? []))
    ) {
      continue;
    }
    const expectedCourse = getMonitoringCourseExpectation(course);
    const expectedUnownedIncident =
      options.expectedUnownedIncidentsByCourseId?.get(course.id);
    const reconciliationObservedAt =
      recentDiscoveriesByCourse.get(course.id)?.[0]?.createdAt;
    const retired = expectedCourse
      ? await retireMonitoringLegacyPolicyBlock(
          course.id,
          expectedCourse,
          getLegacyPolicyEvidencePreservation(course),
          expectedUnownedIncident,
          reconciliationObservedAt
        )
      : null;
    if (retired && !appliedCourseIds.includes(course.id)) {
      appliedCourseIds.push(course.id);
    } else if (
      expectedUnownedIncident &&
      !retired &&
      !deferredCourseIds.includes(course.id)
    ) {
      deferredCourseIds.push(course.id);
  }
  }
  const appliedCourseIdSet = new Set(appliedCourseIds);
  const retryCourseIds = candidates
    .filter(({ course }) => {
      if (isLegacyPolicyOnlyBlock(course)) {
        const attempts = discoveriesByCourse.get(course.id) ?? [];
        const completedThisRun = attemptedCourseIdSet.has(course.id) ? 1 : 0;
        const postRunAttemptCount = attempts.length + completedThisRun;
        if (postRunAttemptCount >= MAX_DISCOVERY_ATTEMPTS_PER_DAY) {
          const alreadyMarked = hasRecentLegacyPolicyReconciliation(
            recentDiscoveriesByCourse.get(course.id) ?? []
          );
          const markedThisRun = Boolean(
            forcedPolicyReconciliationCourseIds.has(course.id) &&
            attemptedCourseIdSet.has(course.id)
          );
          return Boolean(!alreadyMarked && !markedThisRun && !appliedCourseIdSet.has(course.id));
        }
      }
      const persistedAttempts = discoveriesByCourse.get(course.id)?.length ?? 0;
      const completedThisRun = attemptedCourseIdSet.has(course.id) ? 1 : 0;
      return ( persistedAttempts + completedThisRun < MAX_DISCOVERY_ATTEMPTS_PER_DAY
      );
    })
    .map(({ course }) => course.id);

  return {
    attemptedCourseIds,
    appliedCourseIds,
    failedCourseIds,
    deferredCourseIds,
    retryCourseIds
  };
}

function buildLegacyProphetFallbackDiscovery(
  discovery: BrowserDiscovery,
  evidence: CollectedPageEvidence & Pick<BrowserDiscoveryEvidence, "courseId" | "courseName">
): BrowserDiscovery {
  if (
    discovery.detectedPlatform !== "UNKNOWN" ||
    !evidence.officialPage ||
    evidence.legacyProphetConfigurations.length !== 1
  ) {
    return discovery;
  }

  const configuration = evidence.legacyProphetConfigurations[0];
  const exactOfficialWidget = evidence.officialPage.linkCandidates.some(
    (candidate) =>
      normalizeSourceKey(candidate.url) === normalizeSourceKey(configuration.providerUrl) &&
      candidate.label === `Book tee times at ${evidence.courseName}`
  );
  const followup = evidence.legacyProphetFollowupOutcomes.find(
    (candidate) =>
      normalizeSourceKey(candidate.providerUrl) === normalizeSourceKey(configuration.providerUrl)
  );
  if (!exactOfficialWidget || !followup || followup.outcome === "MODERN_CPS_TENANT") {
    return discovery;
  }

  const corroboratedManagedChallenge = Boolean(
    followup.outcome === "MANAGED_CHALLENGE" &&
    evidence.corroboratedAccessBarrier &&
    evidence.corroboratedAccessBarrier.status === 403 &&
    normalizeSourceKey(evidence.corroboratedAccessBarrier.url) ===
      normalizeSourceKey(configuration.providerUrl)
  );
  const observedUrls = uniqueStrings([
    evidence.sourceUrl,
    evidence.officialPage.url,
    configuration.providerUrl,
    followup.modernCpsUrl
  ]);
  const learnedFrom = getLegacyProphetFallbackEvidenceKind(
    followup,
    corroboratedManagedChallenge,
    configuration.sourceKind
  );

  if (corroboratedManagedChallenge) {
    return {
      courseId: evidence.courseId,
      status: "VERIFIED",
      detectedPlatform: "CUSTOM",
      sourceUrl: evidence.sourceUrl,
      bookingUrl: evidence.officialPage.url,
      bookingMethod: "PUBLIC_ONLINE",
      automationEligibility: "BLOCKED",
      automationReason: "CAPTCHA_OR_QUEUE",
      policyNotes:
        "The official course page exposes a course-scoped legacy Club Prophet tee-time booking surface, but repeated signed-out reads reach a managed access challenge. Tee Time Spot does not bypass challenges, queues, or other access controls.",
      intelligenceReviewAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      confidence: 0.98,
      evidence: {
        finalUrl: evidence.officialPage.url,
        observedUrls,
        visibleText:
          "Official course page exposes one course-scoped legacy Club Prophet tee-time booking surface; repeated public reads reached a managed access challenge.",
        accessBarriers: evidence.accessBarriers,
        learnedFrom
      }
    };
  }

  const automationReason =
    followup.outcome === "NO_MODERN_CPS_TENANT"
      ? "UNSUPPORTED_PLATFORM"
      : followup.outcome === "MANAGED_CHALLENGE"
        ? "CAPTCHA_OR_QUEUE"
        : "TEMPORARILY_UNAVAILABLE";
  return {
    courseId: evidence.courseId,
    status: "INSPECTED",
    detectedPlatform: "CUSTOM",
    sourceUrl: evidence.sourceUrl,
    bookingUrl: evidence.officialPage.url,
    bookingMethod: "PUBLIC_ONLINE",
    automationEligibility: "NEEDS_REVIEW",
    automationReason,
    confidence: 0.9,
    evidence: {
      finalUrl: evidence.officialPage.url,
      observedUrls,
      visibleText:
        "Official course page exposes one course-scoped legacy Club Prophet tee-time booking surface, but no validated modern public read-only tenant was observed.",
      ...(followup.outcome === "MANAGED_CHALLENGE" && evidence.accessBarriers
        ? { accessBarriers: evidence.accessBarriers }
        : {}),
      learnedFrom
    }
  };
}

function keepIncompleteCpsDiscoveryActionable(discovery: BrowserDiscovery): BrowserDiscovery {
  const learnedFrom = discovery.evidence.learnedFrom;
  if (
    discovery.detectedPlatform !== "CUSTOM" ||
    discovery.status !== "LEARNED" ||
    ![
      "cps-public-configuration-invalid",
      "cps-public-configuration-redirected",
      "cps-public-configuration-unavailable"
    ].includes(learnedFrom)
  ) {
    return discovery;
  }
  return {
    ...discovery,
    status: "INSPECTED",
    bookingMethod: "PUBLIC_ONLINE",
    automationEligibility: "NEEDS_REVIEW",
    automationReason:
      learnedFrom === "cps-public-configuration-unavailable"
        ? "TEMPORARILY_UNAVAILABLE"
        : "UNSUPPORTED_PLATFORM",
    confidence: Math.max(discovery.confidence, 0.9)
  };
}

function getLegacyProphetFallbackEvidenceKind(
  followup: LegacyProphetFollowupOutcome,
  corroboratedManagedChallenge: boolean,
  sourceKind: LegacyProphetConfiguration["sourceKind"]
) {
  if (followup.outcome === "MANAGED_CHALLENGE") {
    return corroboratedManagedChallenge
      ? "legacy-prophet-managed-challenge-confirmed"
      : "legacy-prophet-managed-challenge-unconfirmed";
  }
  if (followup.outcome === "NO_MODERN_CPS_TENANT" && sourceKind === "OFFICIAL_LINK") {
    return "legacy-prophet-official-link-without-modern-tenant";
  }
  return {
    NO_MODERN_CPS_TENANT: "legacy-prophet-widget-without-modern-tenant",
    HTTP_ACCESS: "legacy-prophet-http-access-unavailable",
    HTTP_5XX: "legacy-prophet-provider-5xx",
    HTTP_ERROR: "legacy-prophet-provider-http-error",
    TIMEOUT: "legacy-prophet-provider-timeout",
    FETCH_FAILED: "legacy-prophet-provider-fetch-failed",
    MODERN_CPS_TENANT: "legacy-prophet-modern-tenant"
  }[followup.outcome];
}

function getSafeMonitoringProbeUrl(
  course: MonitoringDiscoveryCandidate["course"],
  preferOfficialWebsiteForUnsupported = false
) {
  // Explicit source rediscovery starts from retained official navigation; it
  // must not redirect routine verification or already runnable providers.
  const probeUrl = preferOfficialWebsiteForUnsupported && !resolveProviderCapability(course).isRunnable
    ? getBestUnsupportedCoverageProbeUrl(course)
    : getBestProbeUrl(course);
  const safeUrl = readSafePublicUrl(probeUrl);
  return safeUrl ? parseSafePublicUrl(safeUrl).toString() : null;
}

function getSafeRunnableProviderRediscoveryUrl(
  course: MonitoringDiscoveryCandidate["course"]
) {
  const officialUrl = readSafePublicUrl(course.website);
  return officialUrl
    ? parseSafePublicUrl(officialUrl).toString()
    : getSafeMonitoringProbeUrl(course);
}

function shouldRediscoverFailedRunnableProvider(
  course: MonitoringDiscoveryCourse,
  monitoringFailureEvidence: BrowserProbeCourseInput["monitoringFailureEvidence"],
  now: Date
) {
  return Boolean(
    course.automationEligibility !== "BLOCKED" &&
    resolveProviderCapability(course).isRunnable &&
    hasCurrentRepeatedMonitoringFailure(monitoringFailureEvidence, now) &&
    getBestProbeUrl(course)
  );
}

async function listRepeatedMonitoringFailureEvidence(courseIds: string[]) {
  const uniqueCourseIds = [...new Set(courseIds)];
  if (uniqueCourseIds.length === 0) {
    return new Map<string, BrowserProbeCourseInput["monitoringFailureEvidence"]>();
  }
  const incidents = await prisma.courseSupportIncident.findMany({
    where: {
      courseId: { in: uniqueCourseIds },
      status: { not: "RESOLVED" },
      kind: "FETCH_FAILED",
      occurrenceCount: { gte: 2 }
    },
    select: {
      courseId: true,
      occurrenceCount: true,
      lastSeenAt: true,
      course: {
        select: {
          probes: {
            where: { teeSearch: { mode: "OUTDOOR" } },
            orderBy: { observedAt: "desc" },
            take: 1,
            select: { outcome: true, observedAt: true }
          }
        }
      }
    }
  });

  return new Map(
    incidents.map((incident) => {
      const latestProbe = incident.course.probes[0];
      const latestSuccessfulAt =
        latestProbe && (latestProbe.outcome === "MATCH_FOUND" || latestProbe.outcome === "NO_MATCH")
          ? latestProbe.observedAt
          : null;
      return [
        incident.courseId,
        {
          kind: "FETCH_FAILED" as const,
          occurrenceCount: incident.occurrenceCount,
          latestFailureAt: incident.lastSeenAt,
          latestSuccessfulAt
        }
      ];
    })
  );
}

function getMonitoringCourseExpectation(course: MonitoringDiscoveryCandidate["course"]) {
  return course.updatedAt instanceof Date
    ? {
        updatedAt: course.updatedAt,
        detectedBookingUrl: course.detectedBookingUrl,
        bookingMethod: course.bookingMethod,
        automationEligibility: course.automationEligibility
      }
    : undefined;
}

function getLegacyPolicyEvidencePreservation(course: MonitoringDiscoveryCandidate["course"]) {
  return {
    preserveWebsite: Boolean(course.website && readSafeCustomerReferenceUrl(course.website)),
    preserveDetectedBookingUrl: Boolean(
      course.detectedBookingUrl && readSafeCustomerReferenceUrl(course.detectedBookingUrl)
    ),
    preserveBookingMetadata: Boolean(
      course.bookingMetadata && hasProviderCoherentPersistedMetadata(course)
    )
  };
}

function readSafeCustomerReferenceUrl(value: unknown) {
  const strictPublicUrl = readSafePublicUrl(value);
  if (strictPublicUrl) {
    return strictPublicUrl;
  }
  if (typeof value !== "string" || value.length > 2_048 || !value.trim()) {
    return null;
  }
  try {
    const url = new URL(value.trim());
    const hasInvalidPort = Boolean(
      url.port &&
      !(
        (url.protocol === "http:" && url.port === "80") ||
        (url.protocol === "https:" && url.port === "443")
      )
    );
    const decodedPath = decodePublicUrlPath(url.pathname);
    if (
      !decodedPath ||
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      hasInvalidPort ||
      url.hostname.endsWith(".") ||
      isPrivateHostname(url.hostname) ||
      isForbiddenProviderSurfaceHostname(url.hostname) ||
      url.search ||
      url.hash ||
      !isAllowedCredentialFreeCustomerPath(decodedPath)
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

function isAllowedCredentialFreeCustomerPath(pathname: string) {
  const segments = pathname
    .split(/[/;=]+/u)
    .map((segment) =>
      segment
        .normalize("NFKC")
        .replace(/[^a-z0-9]/giu, "")
        .toLowerCase()
    )
    .filter(Boolean);
  const accessRoots = new Set([
    "account",
    "accounts",
    "login",
    "member",
    "members",
    "membership",
    "myaccount",
    "signin",
    "signon"
  ]);
  const accessDestinations = new Set([
    "booking",
    "golf",
    "home",
    "reservations",
    "reservation",
    "teetime",
    "teetimes"
  ]);
  const queueRoots = new Set(["queue", "queueit", "waitingroom"]);
  const queueDestinations = new Set(["landing", "status", "wait"]);
  return Boolean(
    (segments.length === 1 && (accessRoots.has(segments[0]!) || queueRoots.has(segments[0]!))) ||
    (segments.length === 2 &&
      ((accessRoots.has(segments[0]!) && accessDestinations.has(segments[1]!)) ||
        (queueRoots.has(segments[0]!) && queueDestinations.has(segments[1]!))))
  );
}

function hasProviderCoherentPersistedMetadata(course: MonitoringDiscoveryCandidate["course"]) {
  if (
    !course.bookingMetadata ||
    !isPlainRecord(course.bookingMetadata) ||
    !hasOnlySafePersistedProviderMetadata(course.bookingMetadata)
  ) {
    return false;
  }
  const provider = resolveProviderCapability(course);
  if (provider.providerFamilyKey === "GOLF_GEEK") {
    return provider.isRunnable && isGolfGeekMetadata(course.bookingMetadata);
  }
  const bookingBaseUrl = readSafePublicUrl(course.bookingMetadata.bookingBaseUrl);
  if (!provider.isRunnable || !bookingBaseUrl) {
    return false;
  }
  const bookingUrlProvider = resolveProviderCapability({
    detectedBookingUrl: bookingBaseUrl
  });
  if (
    !bookingUrlProvider.capability ||
    bookingUrlProvider.providerFamilyKey !== provider.providerFamilyKey
  ) {
    return false;
  }
  if (provider.providerFamilyKey !== "CPS") {
    return true;
  }
  const bookingUrl = parseSafePublicUrl(bookingBaseUrl);
  if (bookingUrl.protocol !== "https:") {
    return false;
  }
  for (const key of ["authorityBaseUrl", "onlineApi"] as const) {
    const endpoint = course.bookingMetadata[key];
    if (endpoint === undefined) {
      continue;
    }
    const safeEndpoint = readSafePublicUrl(endpoint);
    if (!safeEndpoint) {
      return false;
    }
    const endpointUrl = parseSafePublicUrl(safeEndpoint);
    if (
      endpointUrl.protocol !== "https:" ||
      endpointUrl.hostname !== bookingUrl.hostname ||
      endpointUrl.search ||
      endpointUrl.hash
    ) {
      return false;
    }
  }
  return true;
}

function hasOnlySafePersistedProviderMetadata(
  value: unknown,
  depth = 0,
  seen = new Set<object>()
): boolean {
  if (value === null || value === undefined) {
    return true;
  }
  if (["boolean", "number"].includes(typeof value)) {
    return true;
  }
  if (typeof value === "string") {
    return ( !/^https?:/iu.test(value.trim()) || Boolean(readSafePublicUrl(value))
    );
  }
  if (typeof value !== "object" || depth > 6 || seen.has(value)) {
    return false;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return (
      value.length <= 100 &&
      value.every((item) => hasOnlySafePersistedProviderMetadata(item, depth + 1, seen))
    );
  }
  const entries = Object.entries(value);
  if (entries.length > 100) {
    return false;
  }
  return entries.every(([key, item]) => {
    const normalizedKey = key.replace(/[^a-z0-9]/giu, "").toLowerCase();
    if (
      /(?:token|secret|password|credential|authorization|cookie|session|signature|apikey)/u.test(
        normalizedKey
      )
    ) {
      return item === null || item === undefined || item === "";
    }
    if (/(?:url|uri|endpoint|origin)$/u.test(normalizedKey)) {
      return typeof item === "string" && Boolean(readSafePublicUrl(item));
    }
    return hasOnlySafePersistedProviderMetadata(item, depth + 1, seen);
  });
}

function replacesLegacyPolicyOnlyBlock(discovery: BrowserDiscovery) {
  return Boolean(
    discovery.status === "LEARNED" ||
    (discovery.automationEligibility &&
      !(
        discovery.automationEligibility === "BLOCKED" &&
        discovery.automationReason === "AUTOMATION_PROHIBITED"
      ))
  );
}

function isLegacyPolicyOnlyBlock(
  course: Pick<MonitoringDiscoveryCandidate["course"], "automationEligibility" | "automationReason">
) {
  return (
    course.automationEligibility === "BLOCKED" &&
    course.automationReason === "AUTOMATION_PROHIBITED"
  );
}

function shouldForceLegacyPolicyReconciliation(
  course: Pick<
    MonitoringDiscoveryCandidate["course"],
    "automationEligibility" | "automationReason"
  >,
  attempts: Date[],
  discoveries: RecentCourseAutomationDiscovery[],
  now: Date
) {
  return Boolean(
    isLegacyPolicyOnlyBlock(course) &&
    attempts.length >= MAX_DISCOVERY_ATTEMPTS_PER_DAY &&
    hasDiscoveryRetryDelayElapsed(attempts, now) &&
    !hasRecentLegacyPolicyReconciliation(discoveries)
  );
}

function hasRecentLegacyPolicyReconciliation(discoveries: RecentCourseAutomationDiscovery[]) {
  return discoveries.some((discovery) => {
    if (!isPlainRecord(discovery.evidence)) {
      return false;
    }
    const learnedFrom = discovery.evidence.learnedFrom;
    return Boolean(
      typeof learnedFrom === "string" &&
      learnedFrom.split(":").includes(LEGACY_POLICY_RECONCILIATION_MARKER)
    );
  });
}

function markLegacyPolicyReconciliation(discovery: BrowserDiscovery): BrowserDiscovery {
  if (discovery.evidence.learnedFrom.split(":").includes(LEGACY_POLICY_RECONCILIATION_MARKER)) {
    return discovery;
  }
  return {
    ...discovery,
    evidence: {
      ...discovery.evidence,
      learnedFrom: `${discovery.evidence.learnedFrom}:${LEGACY_POLICY_RECONCILIATION_MARKER}`
    }
  };
}

function hasDiscoveryRetryDelayElapsed(attempts: Date[], now: Date) {
  const latestAttempt = attempts.reduce<Date | null>(
    (latest, attempt) => (!latest || attempt > latest ? attempt : latest),
    null
  );
  return ( !latestAttempt || now.getTime() - latestAttempt.getTime() >= DISCOVERY_RETRY_DELAY_MS
  );
}

export function shouldAttemptMonitoringDiscovery(attempts: Date[], now = new Date()) {
  if (attempts.length >= MAX_DISCOVERY_ATTEMPTS_PER_DAY) {
    return false;
  }

  return hasDiscoveryRetryDelayElapsed(attempts, now);
}

function replayRecentInspectedDiscovery(
  candidate: MonitoringDiscoveryCandidate,
  discoveries: RecentCourseAutomationDiscovery[],
  now: Date
) {
  if (hasCurrentCourseOnlineBookingEvidence(candidate.course)) {
    return null;
  }
  for (const discovery of discoveries
    .filter(
      (item) => item.courseId === candidate.course.id && isFreshDiscovery(item.createdAt, now)
    )
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())) {
    if (discovery.status === "FAILED") {
      continue;
    }
    if (discovery.status !== "INSPECTED") {
      return null;
    }
    if (isRejectedManualReplayEvidence(discovery)) {
      return null;
    }
    try {
      const evidence = readPersistedDiscoveryEvidence(candidate, discovery);
      if (!evidence) {
        return null;
      }
      const rebuiltAt = new Date();
      const rebuilt = buildBrowserDiscovery(evidence);
      if (hasNewerOnlineBookingContradiction(rebuilt, evidence)) {
        return null;
      }
      if (isTrustedReplayClassification(rebuilt)) {
        const replay = preserveReplayFreshness(
          rebuilt,
          discovery.createdAt,
          rebuiltAt,
          now
        );
        return replay
          ? { discovery: replay, observedAt: discovery.createdAt }
          : null;
      }
    } catch {
      // A corrupt durable snapshot is not proof and must not fail the live search check.
      return null;
    }
  }
  return null;
}

function preserveReplayFreshness(
  discovery: BrowserDiscovery,
  observedAt: Date,
  rebuiltAt: Date,
  now: Date
): BrowserDiscovery | null {
  if (!discovery.intelligenceReviewAt) {
    return discovery;
  }
  const generatedReviewAt = new Date(discovery.intelligenceReviewAt);
  const reviewWindowMs = generatedReviewAt.getTime() - rebuiltAt.getTime();
  if (
    !Number.isFinite(reviewWindowMs) ||
    reviewWindowMs <= 0 ||
    reviewWindowMs > MAX_REPLAY_REVIEW_WINDOW_MS
  ) {
    return null;
  }
  const intelligenceReviewAt = new Date(observedAt.getTime() + reviewWindowMs);
  if (intelligenceReviewAt.getTime() <= now.getTime()) {
    return null;
  }
  return { ...discovery, intelligenceReviewAt };
}

function isRejectedManualReplayEvidence(discovery: RecentCourseAutomationDiscovery) {
  if (!isPlainRecord(discovery.evidence)) {
    return false;
  }
  const learnedFrom = discovery.evidence.learnedFrom;
  return Boolean(
    typeof learnedFrom === "string" &&
    learnedFrom.startsWith("official-phone-reservation-rejected:")
  );
}

function readPersistedDiscoveryEvidence(
  candidate: MonitoringDiscoveryCandidate,
  discovery: RecentCourseAutomationDiscovery
): BrowserDiscoveryEvidence | null {
  if (
    discovery.courseId !== candidate.course.id ||
    !candidate.course.name.trim() ||
    !isPlainRecord(discovery.evidence)
  ) {
    return null;
  }
  const sourceUrl = readSafePublicUrl(discovery.sourceUrl);
  if (!sourceUrl || !haveSameReplayHostname(candidate.sourceUrl, sourceUrl)) {
    return null;
  }
  const observedUrls = readSafeUrlList(discovery.evidence.observedUrls, 200);
  const finalUrl = readOptionalSafePublicUrl(discovery.evidence.finalUrl);
  const visibleText = readOptionalBoundedText(discovery.evidence.visibleText, 12_000);
  const accessBarriers = readOptionalAccessBarriers(discovery.evidence.accessBarriers);
  const bookingCallToAction = readOptionalBoolean(discovery.evidence.bookingCallToAction);
  if (
    !observedUrls ||
    finalUrl === null ||
    visibleText === null ||
    accessBarriers === null ||
    bookingCallToAction === null
  ) {
    return null;
  }
  if (
    !isCurrentBookingUrlRepresented(candidate.course.detectedBookingUrl, [
      sourceUrl,
      finalUrl,
      ...observedUrls
    ])
  ) {
    return null;
  }
  return {
    courseId: candidate.course.id,
    courseName: candidate.course.name,
    sourceUrl,
    ...(finalUrl ? { finalUrl } : {}),
    observedUrls,
    ...(visibleText !== undefined ? { visibleText } : {}),
    ...(accessBarriers ? { accessBarriers } : {}),
    ...(bookingCallToAction !== undefined ? { bookingCallToAction } : {})
  };
}

function hasCurrentCourseOnlineBookingEvidence(course: MonitoringDiscoveryCandidate["course"]) {
  if (course.bookingMethod === "PUBLIC_ONLINE" || course.automationEligibility === "ALLOWED") {
    return true;
  }
  const provider = resolveProviderCapability(course);
  if (provider.capability || provider.isRunnable || provider.evidenceConflict) {
    return true;
  }
  const currentBookingUrl = course.detectedBookingUrl?.trim();
  if (!currentBookingUrl) {
    return false;
  }
  try {
    return hasExplicitReplayTeeTimeDestination(parseSafePublicUrl(currentBookingUrl));
  } catch {
    return true;
  }
}

function isCurrentBookingUrlRepresented(
  currentBookingUrl: string | null,
  replayUrls: Array<string | undefined>
) {
  const current = currentBookingUrl?.trim();
  if (!current) {
    return true;
  }
  try {
    const normalizedCurrent = normalizeSourceKey(parseSafePublicUrl(current).toString());
    return replayUrls.some((value) => {
      if (!value) {
        return false;
      }
      try {
        return ( normalizeSourceKey(parseSafePublicUrl(value).toString()) === normalizedCurrent
        );
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

function isTrustedReplayClassification(discovery: BrowserDiscovery) {
  if (!Number.isFinite(discovery.confidence) || discovery.confidence < 0.8) {
    return false;
  }
  return (
    discovery.status === "VERIFIED" &&
    discovery.automationEligibility === "BLOCKED" &&
    discovery.automationReason === "NO_ONLINE_BOOKING" &&
    ["PHONE_ONLY", "CONTACT_COURSE", "WALK_IN"].includes(discovery.bookingMethod ?? "")
  );
}

function hasNewerOnlineBookingContradiction(
  discovery: BrowserDiscovery,
  evidence: BrowserDiscoveryEvidence
) {
  if (
    discovery.bookingMethod === "PUBLIC_ONLINE" ||
    discovery.evidence.learnedFrom.startsWith("official-phone-reservation-rejected:")
  ) {
    return true;
  }
  if (hasReplayPositiveOnlineBookingText(evidence.visibleText ?? "")) {
    return true;
  }
  return evidence.observedUrls.some((url) => {
    if (resolveProviderCapability({ detectedBookingUrl: url }).capability) {
      return true;
    }
    const parsed = parseSafePublicUrl(url);
    if (hasExplicitReplayTeeTimeDestination(parsed)) {
      return true;
    }
    return false;
  });
}

function hasExplicitReplayTeeTimeDestination(url: URL) {
  return /(?:^|\/)(?:(?:book|reserve|schedule)[-_ ]+(?:a[-_ ]+)?)?tee[-_ ]?times?(?:[-_ ]+(?:booking|reservations?))?(?:\.(?:aspx?|php\d?|s?html?|xhtml|jspx?|cfm|cgi|do|action))?(?:\/|$)/i.test(
    url.pathname
  );
}

function hasReplayPositiveOnlineBookingText(value: string) {
  return normalizeReplayTeeTimeTypography(value)
    .split(/[.!?]+/)
    .some((statement) => {
      const normalized = statement.replace(/\s+/g, " ").trim();
      const hasExplicitTeeTimeText = /\btee\s*times?\b/i.test(normalized);
      if (
        /\b(?:no|not|never|without|do\s+not|does\s+not|cannot|can['’]t)\b.{0,60}\bonline\b/i.test(
          normalized
        ) ||
        /\bonline\s+(?:booking|reservations?|tee\s*times?)\b.{0,40}\b(?:not\s+available|unavailable|disabled)\b/i.test(
          normalized
        )
      ) {
        return false;
      }
      if (!hasExplicitTeeTimeText) {
        return false;
      }
      if (/\b(?:call(?:ing)?|phone)\b/i.test(normalized) && !/\bonline\b/i.test(normalized)) {
        return false;
      }
      return (
        /\bonline\b/i.test(normalized) ||
        /^(?:book|reserve|schedule|view|see|search|find|check|make)\b.{0,80}\btee\s*times?\b/i.test(
          normalized
        )
      );
    });
}

function normalizeReplayTeeTimeTypography(value: string) {
  return value.replace(/\btee(?:[\s\x2d\u00ad\u2010-\u2015\u2212])+(times?)\b/giu, "tee $1");
}

function isFreshDiscovery(createdAt: Date, now: Date) {
  if (!(createdAt instanceof Date) || Number.isNaN(createdAt.getTime())) {
    return false;
  }
  const ageMs = now.getTime() - createdAt.getTime();
  return ageMs >= 0 && ageMs < DISCOVERY_LOOKBACK_MS;
}

function readSafePublicUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2_048 || !value.trim()) {
    return null;
  }
  try {
    parseSafePublicUrl(value.trim());
    return value.trim();
  } catch {
    return null;
  }
}

function readOptionalSafePublicUrl(value: unknown) {
  return value === undefined || value === null ? undefined : readSafePublicUrl(value);
}

function readSafeUrlList(value: unknown, limit: number) {
  if (!Array.isArray(value) || value.length > limit) {
    return null;
  }
  const urls = value.map(readSafePublicUrl);
  return urls.some((url) => !url) ? null : (urls as string[]);
}

function readOptionalBoundedText(value: unknown, limit: number) {
  if (value === undefined || value === null) {
    return undefined;
  }
  return typeof value === "string" && value.length <= limit ? value : null;
}

function readOptionalBoolean(value: unknown) {
  if (value === undefined || value === null) {
    return undefined;
  }
  return typeof value === "boolean" ? value : null;
}

function readOptionalAccessBarriers(value: unknown) {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value) || value.length > 20) {
    return null;
  }
  const barriers: NonNullable<BrowserDiscoveryEvidence["accessBarriers"]> = [];
  for (const barrier of value) {
    if (!isPlainRecord(barrier) || (barrier.status !== 401 && barrier.status !== 403)) {
      return null;
    }
    const url = readSafePublicUrl(barrier.url);
    if (!url) {
      return null;
    }
    barriers.push({ url, status: barrier.status });
  }
  return barriers;
}

function haveSameReplayHostname(left: string, right: string) {
  try {
    const normalize = (hostname: string) => hostname.toLowerCase().replace(/^www\./u, "");
    return (
      normalize(parseSafePublicUrl(left).hostname) === normalize(parseSafePublicUrl(right).hostname)
    );
  } catch {
    return false;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export async function collectOfficialSiteEvidence(
  sourceUrl: string,
  fetchImpl: typeof fetch | undefined = undefined,
  courseName?: string,
  pageFetches = new Map<string, Promise<Awaited<ReturnType<typeof fetchPublicHtml>>>>(),
  wordpressContentFetches = new Map<string, Promise<string | null>>(),
  expectedOfficialWebsite: string | null | undefined = null,
  verifiedLayoutHoleCounts: readonly (9 | 18)[] = [],
  preferredInstructions?: (link: { url: string; label: string }) => boolean
): Promise<CollectedPageEvidence> {
  const publicFetch = fetchImpl ?? addressPinnedPublicFetch;
  let providerHandoffScopeUrl: string | null = null;
  const lockProviderHandoff = (finalUrl: string) => {
    if (!isProviderPublicBookingLandingUrl(finalUrl)) {
      if (providerHandoffScopeUrl) {
        throw new Error("Provider handoff left the validated booking surface");
      }
      return;
    }
    if (
      providerHandoffScopeUrl &&
      !isWithinProviderHandoffScope(providerHandoffScopeUrl, finalUrl)
    ) {
      throw new Error("Provider handoff changed provider scope");
    }
    providerHandoffScopeUrl ??= finalUrl;
  };
  const assertCollectionFetchScope = (url: string) => {
    if (providerHandoffScopeUrl && !isWithinProviderHandoffScope(providerHandoffScopeUrl, url)) {
      throw new Error("Provider handoff follow-up left the validated booking surface");
    }
  };
  const fetchPage = async (url: string) => {
    assertCollectionFetchScope(url);
    const key = normalizeSourceKey(url);
    let page = pageFetches.get(key);
    if (!page) {
      page = fetchPublicHtmlWithProviderBoundary(url, publicFetch);
      pageFetches.set(key, page);
    }
    const fetched = await page;
    lockProviderHandoff(fetched.finalUrl);
    return fetched;
  };
  const fetchTargetScopedProviderPage = async (url: string) => {
    assertCollectionFetchScope(url);
    const key = `target-provider:${normalizeSourceKey(url)}`;
    let page = pageFetches.get(key);
    if (!page) {
      page = fetchPublicProviderLandingHtml(url, publicFetch);
      pageFetches.set(key, page);
    }
    const fetched = await page;
    lockProviderHandoff(fetched.finalUrl);
    return fetched;
  };
  const parsedSource = parseSafePublicUrl(sourceUrl);
  const sourceCapability = resolveProviderCapability({
    detectedBookingUrl: parsedSource.toString()
  });
  const firstPage = await (sourceCapability.capability
    ? fetchTargetScopedProviderPage(parsedSource.toString())
    : fetchPage(parsedSource.toString()));
  if (isInitialOfficialSiteSoftNotFoundPage(firstPage.html)) {
    const canonicalSource = canonicalizeCollectedOfficialUrl(sourceUrl);
    const canonicalFinal = canonicalizeCollectedOfficialUrl(firstPage.finalUrl);
    const trustedOfficialSource = Boolean(
      isSelectedPersistedOfficialSource(sourceUrl, expectedOfficialWebsite) &&
      haveSameReplayHostname(sourceUrl, firstPage.finalUrl)
    );
    return {
      sourceUrl: canonicalSource,
      finalUrl: trustedOfficialSource ? canonicalFinal : canonicalSource,
      ...(trustedOfficialSource ? { sourcePageAvailability: "SOFT_NOT_FOUND" as const } : {}),
      observedUrls: trustedOfficialSource
        ? uniqueStrings([canonicalSource, canonicalFinal])
        : [canonicalSource],
      linkCandidates: [],
      bookingSurfaceText: "",
      teeItUpLegacyConfigurations: [],
      legacyProphetConfigurations: [],
      legacyProphetFollowupOutcomes: [],
      accessBarriers: []
    };
  }
  const rawFirstPageEvidence = extractHtmlEvidence(firstPage.html, firstPage.finalUrl, courseName);
  const firstPageEvidence = providerHandoffScopeUrl
    ? sanitizeTargetScopedProviderLandingEvidence(
        rawFirstPageEvidence,
        providerHandoffScopeUrl,
        firstPage.html
      )
    : rawFirstPageEvidence;
  const pages = [
    {
      ...firstPage,
      evidence: firstPageEvidence
    }
  ];
  let matchedCoursePage =
    courseName &&
    doesPageMarkupOrFallbackIdentifyCourse(
      firstPage.html,
      courseName,
      doesPageUrlIdentifyCourse(firstPage.finalUrl, courseName) ||
        hasTargetScopedDirectLegacyProphetLink(
          pages[0].evidence.linkCandidates
        ),
      verifiedLayoutHoleCounts,
      firstPage.finalUrl
    )
      ? pages[0]
      : undefined;
  const sourcePageSupportsBookingRouteInference = Boolean(
    courseName &&
    (matchedCoursePage ||
      doesPageMarkupOrFallbackIdentifyCourse(
        firstPage.html,
        courseName,
        doesSecondaryHeadingIdentifyCourse(firstPage.html, courseName),
        verifiedLayoutHoleCounts,
        firstPage.finalUrl
      ))
  );
  const visited = new Set([normalizeSourceKey(firstPage.finalUrl)]);
  const targetScopedOfficialRedirects: Array<{
    url: string;
    label: string;
  }> = [];
  const targetScopedBookingProviderLinks: CollectedLinkCandidate[] = [];
  const targetScopedProviderObservedUrls: string[] = [];
  const legacyProphetFollowupOutcomes: LegacyProphetFollowupOutcome[] = [];
  const legacyProphetAccessBarriers: Array<{ url: string; status: 403 }> = [];
  const failedFollowupObservedUrls: string[] = [];
  let wordpressContentAttempted = false;

  let followupLimit = MAX_BOOKING_LINK_FOLLOWUPS;
  for (let followup = 0; followup < followupLimit; followup += 1) {
    const observedLinkCandidates = pages.flatMap((page) => page.evidence.linkCandidates);
    const linkCandidates = uniqueLinkCandidates<CollectedLinkCandidate>([
      ...(sourcePageSupportsBookingRouteInference
        ? deriveSameOriginBookingRouteCandidates(observedLinkCandidates, firstPage.finalUrl)
        : []),
      ...observedLinkCandidates
    ]);
    const unvisitedCandidates = linkCandidates.filter(
      (candidate) =>
        !candidate.embeddedProviderEvidence &&
        !candidate.evidenceOnlyAccountAccess &&
        !unrelatedBookingLink(candidate) &&
        !visited.has(normalizeSourceKey(candidate.url)) &&
        isInspectablePublicHtmlLink(candidate.url)
    );
    // A scheduled course-only review can stop on an explicit first-party
    // booking page. Never promote guessed routes or external links here.
    const instructions = followup === 0 && preferredInstructions
      ? unvisitedCandidates.find(candidate =>
          !candidate.inferredCourseBookingRoute &&
          new URL(candidate.url).origin === new URL(firstPage.finalUrl).origin &&
          preferredInstructions(candidate))
      : undefined;
    if (instructions) followupLimit = 1;
    const inferredBookingRoute = unvisitedCandidates.find(
      (candidate) => candidate.inferredCourseBookingRoute
    )?.url;
    const targetScopedProviderFollowup = targetScopedBookingProviderLinks.find((providerLink) =>
      unvisitedCandidates.some(
        (candidate) => normalizeSourceKey(candidate.url) === normalizeSourceKey(providerLink.url)
      )
    )?.url;
    const followupCandidate =
      instructions?.url ??
      pickExactCourseBookingCandidate(unvisitedCandidates, courseName) ??
      inferredBookingRoute ??
      targetScopedProviderFollowup ??
      (matchedCoursePage
        ? pickBookingSurfaceCandidate(unvisitedCandidates, firstPage.finalUrl, courseName)
        : undefined) ??
      pickOfficialPolicyCandidate(unvisitedCandidates, firstPage.finalUrl) ??
      pickOfficialCourseDetailCandidate(unvisitedCandidates, courseName, firstPage.finalUrl) ??
      pickLikelyBookingCandidate(unvisitedCandidates, firstPage.finalUrl, courseName) ??
      pickPrivateClubInformationCandidate(
        unvisitedCandidates,
        pages.map((page) => page.evidence.visibleText).join(" "),
        firstPage.finalUrl
      );
    if (!followupCandidate) {
      break;
    }
    const matchingFollowedLinkCandidates = linkCandidates.filter(
      (candidate) => normalizeSourceKey(candidate.url) === normalizeSourceKey(followupCandidate)
    );
    const followedLinkCandidate =
      matchingFollowedLinkCandidates.find((candidate) => candidate.legacyProphetConfiguration) ??
      matchingFollowedLinkCandidates[0];
    const followsTargetScopedProviderLink = Boolean(
      followedLinkCandidate &&
      targetScopedBookingProviderLinks.some(
        (providerLink) =>
          normalizeSourceKey(providerLink.url) === normalizeSourceKey(followedLinkCandidate.url)
      )
    );
    const followsBookingPageFromMatchedCourse = Boolean(
      matchedCoursePage &&
      followedLinkCandidate &&
      haveSameReplayHostname(firstPage.finalUrl, followedLinkCandidate.url) &&
      isBookingLikeOfficialFollowup(followedLinkCandidate) &&
      matchedCoursePage.evidence.linkCandidates.some(
        (candidate) =>
          normalizeSourceKey(candidate.url) === normalizeSourceKey(followedLinkCandidate.url)
      )
    );
    const exactTargetOfficialRedirect =
      courseName &&
      followedLinkCandidate &&
      (followedLinkCandidate.targetScopedRedirect ||
        haveSameReplayHostname(firstPage.finalUrl, followedLinkCandidate.url)) &&
      doesProviderLinkLabelExactlyIdentifyCourse(followedLinkCandidate.label, courseName)
        ? followedLinkCandidate
        : undefined;
    const identifiesTargetCourse = Boolean(
      courseName && doesFollowupIdentifyCourse(followupCandidate, linkCandidates, courseName)
    );
    visited.add(normalizeSourceKey(followupCandidate));

    try {
      const fetched = await (followsTargetScopedProviderLink
        ? fetchTargetScopedProviderPage(followupCandidate)
        : fetchPage(followupCandidate));
      const fetchedProviderHandoff = Boolean(
        providerHandoffScopeUrl &&
        isWithinProviderHandoffScope(providerHandoffScopeUrl, fetched.finalUrl)
      );
      let extractedEvidence = extractHtmlEvidence(fetched.html, fetched.finalUrl, courseName);
      if (
        followedLinkCandidate &&
        !wordpressContentAttempted &&
        !fetchedProviderHandoff &&
        haveSameReplayHostname(firstPage.finalUrl, fetched.finalUrl) &&
        isBookingLikeOfficialFollowup(followedLinkCandidate)
      ) {
        wordpressContentAttempted = true;
        try {
          const renderedContent = await fetchWordPressRenderedPageContent(
            fetched.html,
            fetched.finalUrl,
            publicFetch,
            wordpressContentFetches
          );
          if (renderedContent) {
            extractedEvidence = mergeHtmlEvidence(
              extractedEvidence,
              extractHtmlEvidence(renderedContent, fetched.finalUrl, courseName)
            );
          }
        } catch (error) {
          if (error instanceof ProviderDiscoveryLeaseDeferredError) {
            throw error;
          }
          // WordPress content enrichment is optional; the fetched HTML remains valid evidence.
        }
      }
      const page = {
        ...fetched,
        evidence: fetchedProviderHandoff
          ? sanitizeTargetScopedProviderLandingEvidence(
              extractedEvidence,
              providerHandoffScopeUrl!,
              fetched.html
            )
          : extractedEvidence
      };
      if (followsBookingPageFromMatchedCourse && courseName) {
        const providerLink = getUniqueTargetScopedBookingProviderLink(
          page.evidence.linkCandidates,
          firstPage.finalUrl,
          page.finalUrl,
          courseName
        );
        if (
          providerLink &&
          doesPageMarkupOrFallbackIdentifyCourse(
            fetched.html,
            courseName,
            doesOfficialHostnameIdentifyCourse(
              firstPage.finalUrl,
              courseName
            ) ||
              doesProviderLandingHostnameIdentifyCourse(
                providerLink.url,
                courseName
              ),
            verifiedLayoutHoleCounts,
            fetched.finalUrl
          )
        ) {
          targetScopedBookingProviderLinks.push(providerLink);
        }
      }
      if (followsTargetScopedProviderLink) {
        targetScopedProviderObservedUrls.push(page.finalUrl, ...page.evidence.observedUrls);
      }
      if (followedLinkCandidate?.legacyProphetConfiguration) {
        const modernCpsUrl = findStrictModernCpsUrl([page.finalUrl]);
        legacyProphetFollowupOutcomes.push({
          providerUrl: followedLinkCandidate.url,
          outcome: modernCpsUrl
            ? "MODERN_CPS_TENANT"
            : page.accessBarrier === "MANAGED_CHALLENGE"
              ? "MANAGED_CHALLENGE"
              : "NO_MODERN_CPS_TENANT",
          status: page.status,
          ...(modernCpsUrl ? { modernCpsUrl } : {})
        });
        if (!modernCpsUrl) {
          if (page.accessBarrier === "MANAGED_CHALLENGE") {
            legacyProphetAccessBarriers.push({
              url: page.finalUrl,
              status: 403
            });
          }
          visited.add(normalizeSourceKey(page.finalUrl));
          continue;
        }
      }
      pages.push(page);
      if (
        exactTargetOfficialRedirect &&
        !haveSameReplayHostname(firstPage.finalUrl, page.finalUrl)
      ) {
        targetScopedOfficialRedirects.push({
          url: page.finalUrl,
          label: exactTargetOfficialRedirect.label
        });
      }
      if (
        courseName &&
        haveSameReplayHostname(firstPage.finalUrl, page.finalUrl) &&
        ((identifiesTargetCourse &&
          doesPageMarkupOrFallbackIdentifyCourse(
            fetched.html,
            courseName,
            doesPageUrlIdentifyCourse(page.finalUrl, courseName) ||
              hasTargetScopedDirectLegacyProphetLink(
                page.evidence.linkCandidates
              ) ||
              (identifiesTargetCourse &&
                normalizeSourceKey(followupCandidate) ===
                  normalizeSourceKey(page.finalUrl)),
            verifiedLayoutHoleCounts,
            page.finalUrl
          )) ||
          (followedLinkCandidate?.inferredCourseBookingRoute &&
            page.evidence.linkCandidates.some(
              (candidate) => candidate.targetScopedRedirect
            ) &&
            doesPageMarkupOrFallbackIdentifyCourse(
              fetched.html,
              courseName,
              true,
              verifiedLayoutHoleCounts,
              page.finalUrl
            )))
      ) {
        matchedCoursePage = page;
      }
      visited.add(normalizeSourceKey(page.finalUrl));
    } catch (error) {
      if (error instanceof ProviderDiscoveryLeaseDeferredError) {
        throw error;
      }
      if (followedLinkCandidate?.legacyProphetConfiguration) {
        const outcome = classifyLegacyProphetFollowupFailure(followedLinkCandidate.url, error);
        legacyProphetFollowupOutcomes.push(outcome);
        if (outcome.modernCpsUrl) {
          failedFollowupObservedUrls.push(outcome.modernCpsUrl);
          targetScopedOfficialRedirects.push({
            url: outcome.modernCpsUrl,
            label: followedLinkCandidate.label
          });
        }
      }
      // A failed PDF or booking shell must not prevent inspection of another official policy page.
      continue;
    }
  }

  const finalPage = pages.at(-1)!;
  const targetScopedOfficialLinks =
    matchedCoursePage && courseName
      ? uniqueLinkCandidates([
          ...pages.flatMap((page) => {
            if (!haveSameReplayHostname(firstPage.finalUrl, page.finalUrl)) {
              return [];
            }
            const pageIdentifiesCourse = doesPageMarkupOrFallbackIdentifyCourse(
              page.html,
              courseName,
              doesPageUrlIdentifyCourse(page.finalUrl, courseName),
              verifiedLayoutHoleCounts,
              page.finalUrl
            );
            return page.evidence.linkCandidates.filter(
              (candidate) =>
                !haveSameReplayHostname(firstPage.finalUrl, candidate.url) &&
                (doesProviderLinkLabelExactlyIdentifyCourse(candidate.label, courseName) ||
                  (pageIdentifiesCourse && isLegacyTeeItUpPlayUrl(candidate.url)))
            );
          }),
          ...targetScopedOfficialRedirects,
          ...targetScopedBookingProviderLinks
        ])
      : [];
  const officialPageLinkCandidates =
    matchedCoursePage && courseName
      ? prioritizeBrowserDiscoveryLinks( uniqueLinkCandidates([
          ...matchedCoursePage.evidence.linkCandidates,
          ...targetScopedOfficialLinks
        ]), 200)
          .map(({ url, label }) => ({ url, label }))
      : [];
  const officialPageLinkKeys = new Set(
    officialPageLinkCandidates.map((candidate) => normalizeSourceKey(candidate.url))
  );
  const officialPageUnlabeledObservedUrls = matchedCoursePage
    ? uniqueStrings([
        ...matchedCoursePage.evidence.observedUrls,
        ...targetScopedProviderObservedUrls
      ])
        .filter((url) => !officialPageLinkKeys.has(normalizeSourceKey(url)))
        .slice(0, 200)
    : [];
  const detectedFacility = courseName && expectedOfficialWebsite && haveSameReplayHostname(expectedOfficialWebsite, firstPage.finalUrl)
    ? detectOfficialSharedFacility({ html: firstPage.html, sourceUrl: firstPage.finalUrl, courseName }) : null;
  return {
    sourceUrl,
    finalUrl: finalPage.finalUrl,
    ...(detectedFacility ? { detectedFacility } : {}),
    observedUrls: uniqueStrings([
      ...pages.flatMap((page) => [page.finalUrl, ...page.evidence.observedUrls]),
      ...failedFollowupObservedUrls
    ]),
    linkCandidates: prioritizeBrowserDiscoveryLinks( uniqueLinkCandidates(pages.flatMap((page) => page.evidence.linkCandidates)), 200)
      .map(({ url, label }) => ({ url, label })),
    ...(matchedCoursePage && courseName
      ? {
          officialPage: {
            url: matchedCoursePage.finalUrl,
            linkCandidates: officialPageLinkCandidates,
            ...(officialPageUnlabeledObservedUrls.length > 0
              ? { observedUrls: officialPageUnlabeledObservedUrls }
              : {}),
            courseName,
            visibleText: matchedCoursePage.evidence.visibleText.slice(0, 12_000)
          }
        }
      : {}),
    visibleText: pages
      .slice()
      .reverse()
      .map((page) => page.evidence.visibleText)
      .filter(Boolean)
      .join("\n")
      .slice(0, 12_000),
    bookingSurfaceText: pages
      .filter((page) => /(^|\.)app\.whoosh\.io$/i.test(new URL(page.finalUrl).hostname))
      .map((page) => page.evidence.visibleText)
      .filter(Boolean)
      .join("\n")
      .slice(0, 4_000),
    teeItUpLegacyConfigurations: uniqueTeeItUpLegacyConfigurations(
      pages.flatMap((page) => page.evidence.teeItUpLegacyConfigurations)
    ),
    legacyProphetConfigurations: uniqueLegacyProphetConfigurations(
      pages.flatMap((page) =>
        page.evidence.linkCandidates.flatMap((candidate) =>
          candidate.legacyProphetConfiguration ? [candidate.legacyProphetConfiguration] : []
        )
      )
    ),
    legacyProphetFollowupOutcomes,
    accessBarriers: [
      ...pages
        .filter((page) => page.accessBarrier === "MANAGED_CHALLENGE")
        .map((page) => ({ url: page.finalUrl, status: 403 as const })),
      ...legacyProphetAccessBarriers
    ]
  };
}

function shouldRevalidatePrivateCourseIdentity(course: BrowserProbeCourseInput, now: Date) {
  if (course.isPublic !== false) {
    return false;
  }
  const gate = evaluateMonitoringGate({ ...course, now });
  return gate.requiresRevalidation;
}

function getSafePrivateIdentityRevalidationUrl(course: BrowserProbeCourseInput) {
  const website = readSafePublicUrl(course.website);
  if (!website || resolveProviderCapability({ detectedBookingUrl: website }).capability) {
    return null;
  }
  return website;
}

function doesFollowupIdentifyCourse(
  url: string,
  candidates: Array<{ url: string; label: string }>,
  courseName: string
) {
  if (doesPageUrlIdentifyCourse(url, courseName)) {
    return true;
  }
  const key = normalizeSourceKey(url);
  return candidates.some(
    (candidate) =>
      normalizeSourceKey(candidate.url) === key &&
      haveCompatibleFirstPartyOfficialPageCourseNames(courseName, candidate.label)
  );
}

function doesPageUrlIdentifyCourse(value: string, courseName: string) {
  try {
    const url = new URL(value);
    const decodedPath = decodeURIComponent(url.pathname);
    const pathIdentities = [...decodedPath.split("/").filter(Boolean).slice(-1), decodedPath].map(
      (identity) =>
      stripSafeOfficialPageExtension( identity).replace(/[-_]+/g, " ").replace(/\btee\s*times?\b/gi, " ")
    );
    return pathIdentities.some((identity) =>
      haveCompatibleFirstPartyOfficialPageCourseNames(courseName, identity));
  } catch {
    return false;
  }
}

function stripSafeOfficialPageExtension(value: string) {
  return value.replace(/\.(?:html?|xhtml)$/iu, "");
}

async function fetchPublicHtml(
  sourceUrl: string,
  fetchImpl: typeof fetch,
  urlPolicy?: PublicHtmlUrlPolicy
) {
  const parsedSource = parseSafePublicUrl(sourceUrl);
  assertPublicHtmlUrlPolicy(parsedSource, urlPolicy);
  if (parsedSource.protocol === "http:") {
    const secureSource = new URL(parsedSource);
    secureSource.protocol = "https:";
    secureSource.port = "";
    const secureCandidates = [secureSource];
    if (secureSource.hostname.toLowerCase().startsWith("www.")) {
      const apexSource = new URL(secureSource);
      apexSource.hostname = secureSource.hostname.slice(4);
      secureCandidates.push(apexSource);
    }
    for (const candidate of secureCandidates) {
      try {
        assertPublicHtmlUrlPolicy(candidate, urlPolicy);
        return await fetchPublicHtmlFromUrl(candidate.toString(), fetchImpl, urlPolicy);
      } catch (error) {
        if (error instanceof ProviderDiscoveryLeaseDeferredError) {
          throw error;
        }
        // Try the equivalent secure apex before the stored HTTP URL.
      }
    }
    return fetchPublicHtmlFromUrl(parsedSource.toString(), fetchImpl, urlPolicy);
  }

  return fetchPublicHtmlFromUrl(parsedSource.toString(), fetchImpl, urlPolicy);
}

function fetchPublicHtmlWithProviderBoundary(sourceUrl: string, fetchImpl: typeof fetch) {
  let scopedProviderFamily: string | null = null;
  let scopedProviderUrl: string | null = null;
  return fetchPublicHtml(sourceUrl, fetchImpl, (candidate) => {
    const candidateCapability = resolveProviderCapability({
      detectedBookingUrl: candidate.toString()
    });
    if (!candidateCapability.capability) {
      return scopedProviderFamily === null;
    }
    if (!isProviderPublicBookingLandingUrl(candidate)) {
      return false;
    }
    if (scopedProviderFamily === null) {
      scopedProviderFamily = candidateCapability.providerFamilyKey;
      scopedProviderUrl = candidate.toString();
      return true;
    }
    return Boolean(
      scopedProviderUrl &&
      candidateCapability.providerFamilyKey === scopedProviderFamily &&
      haveSameReplayHostname(scopedProviderUrl, candidate.toString()) &&
      getProviderPublicBookingLandingIdentity(scopedProviderUrl) ===
        getProviderPublicBookingLandingIdentity(candidate)
    );
  });
}

function fetchPublicProviderLandingHtml(sourceUrl: string, fetchImpl: typeof fetch) {
  const parsedSource = parseSafePublicUrl(sourceUrl);
  const source = new URL(parsedSource);
  if (source.protocol === "http:") {
    source.protocol = "https:";
    source.port = "";
  }
  const sourceCapability = resolveProviderCapability({
    detectedBookingUrl: source.toString()
  });
  if (!sourceCapability.capability || !isProviderPublicBookingLandingUrl(source)) {
    throw new Error("Provider handoff is not a public booking landing page");
  }

  return fetchPublicHtml(source.toString(), fetchImpl, (candidate) => {
    const candidateCapability = resolveProviderCapability({
      detectedBookingUrl: candidate.toString()
    });
    return Boolean(
      candidateCapability.capability &&
      candidateCapability.providerFamilyKey === sourceCapability.providerFamilyKey &&
      haveSameReplayHostname(source.toString(), candidate.toString()) &&
      isProviderPublicBookingLandingUrl(candidate) &&
      getProviderPublicBookingLandingIdentity(source) ===
        getProviderPublicBookingLandingIdentity(candidate)
    );
  });
}

function assertPublicHtmlUrlPolicy(url: URL, urlPolicy: PublicHtmlUrlPolicy | undefined) {
  if (urlPolicy && !urlPolicy(url)) {
    throw new Error("Provider landing page left the validated booking surface");
  }
}

function createProviderLeasedDiscoveryFetch(fetchImpl: typeof fetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    const providerFamilyKey = resolveProviderCapability({
      detectedBookingUrl: url
    }).providerFamilyKey;
    const execution = await runWithProviderRequestLease(providerFamilyKey, () =>
      fetchImpl(input, init)
    );
    if (!execution.acquired) {
      throw new ProviderDiscoveryLeaseDeferredError();
    }
    return execution.value;
  }) as typeof fetch;
}

export async function readOfficialOutdoorPage(url: string, website: string) {
  const domain = parseSafePublicUrl(website).hostname.replace(/^www\./,"");
  const page = await fetchPublicHtmlFromUrl(url, addressPinnedPublicFetch,
    candidate => candidate.hostname.replace(/^www\./,"") === domain, "reject");
  if (page.accessBarrier || page.status !== 200) throw Error("Official page unavailable");
  return page;
}

// One known course homepage currently redirects to its owners association.
// A move back to the original site must be visible on the next review.
// This exception is only for that source review, never a calendar read.
export const associationHome = "https://www.tucsonestates.com/";
export const associationNotice = "https://engage.goenumerate.com/s/TucsonEstates/";
export async function readAssociationHome() {
  const page = await fetchPublicHtmlFromUrl(associationHome, addressPinnedPublicFetch,
    candidate => candidate.href === associationHome || candidate.href === associationNotice, "reject");
  if (page.accessBarrier || page.status !== 200) throw Error("Association page unavailable");
  return page;
}

async function fetchPublicHtmlFromUrl(
  sourceUrl: string,
  fetchImpl: typeof fetch,
  urlPolicy?: PublicHtmlUrlPolicy,
  challengeHandling: "classify" | "reject" = "classify"
) {
  let currentUrl = parseSafePublicUrl(sourceUrl).toString();
  assertPublicHtmlUrlPolicy(new URL(currentUrl), urlPolicy);

  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    const response = await fetchImpl(currentUrl, {
      headers: {
        Accept: "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5",
        "User-Agent": "TeeTimeSpot/1.0 (+https://teetimespot.com)"
      },
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || redirectCount === MAX_REDIRECTS) {
        throw new Error("Official site returned an incomplete redirect");
      }
      const redirectUrl = new URL(location, currentUrl);
      if (isLegacyProphetCookielessSessionRedirect(sourceUrl, redirectUrl)) {
        throw new LegacyProphetCookielessSessionRedirectError();
      }
      if (isWaitingRoomRedirectHostname(redirectUrl.hostname)) {
        throw new OfficialSiteWaitingRoomRedirectError();
      }
      const safeRedirectUrl = parseSafePublicUrl(redirectUrl.toString());
      assertPublicHtmlUrlPolicy(safeRedirectUrl, urlPolicy);
      currentUrl = safeRedirectUrl.toString();
      continue;
    }

    const managedChallenge =
      response.status === 403 &&
      response.headers.get("cf-mitigated")?.toLowerCase() === "challenge";
    // The official page reader never uses a challenge document. Keep the
    // status and actual destination just as we do for an ordinary refusal.
    if (!response.ok && (!managedChallenge || challengeHandling === "reject")) {
      throw new OfficialSiteHttpError(response.status, currentUrl);
    }
    const contentType = response.headers.get("content-type")?.toLowerCase();
    if (
      contentType &&
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml") &&
      !contentType.includes("text/plain")
    ) {
      throw new Error("Official site did not return an HTML page");
    }
    const contentLength = Number(response.headers.get("content-length") ?? 0);
    if (contentLength > MAX_HTML_BYTES) {
      throw new Error("Official site page is too large to inspect safely");
    }

    const finalUrl = parseSafePublicUrl(response.url || currentUrl);
    assertPublicHtmlUrlPolicy(finalUrl, urlPolicy);
    return {
      finalUrl: finalUrl.toString(),
      html: (await response.text()).slice(0, MAX_HTML_BYTES),
      status: response.status,
      accessBarrier: managedChallenge ? ("MANAGED_CHALLENGE" as const) : undefined
    };
  }

  throw new Error("Official site exceeded the redirect limit");
}

const SOFT_NOT_FOUND_PAGE_IDENTITIES = new Set([
  "404",
  "404 error",
  "404 not found",
  "404 page not found",
  "error 404",
  "error 404 not found",
  "error 404 page not found",
  "not found",
  "page not found",
  "page not found 404"
]);
const GENERIC_PAGE_TITLE_IDENTITIES = new Set([
  "",
  "home",
  "home page",
  "official site",
  "official website",
  "site",
  "untitled",
  "website",
  "welcome"
]);

function isInitialOfficialSiteSoftNotFoundPage(html: string) {
  const structuralHtml = html
    .replace(/<!--[\s\S]*?-->/gu, "")
    .replace(/<(script|style|template|textarea)\b[^>]*>[\s\S]*?<\/\1>/giu, "");
  const normalizeIdentity = (value: string) =>
    stripHtml(decodeHtmlEntities(value))
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/gu, "")
      .toLocaleLowerCase("en-US")
      .replace(/[^a-z0-9]+/gu, " ")
      .trim();
  const headHtml = structuralHtml.match(/<head\b[^>]*>([\s\S]*?)<\/head>/iu)?.[1] ?? "";
  const titleIdentity = normalizeIdentity(
    headHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/iu)?.[1] ?? ""
  );
  if (SOFT_NOT_FOUND_PAGE_IDENTITIES.has(titleIdentity)) {
    return true;
  }
  if (!GENERIC_PAGE_TITLE_IDENTITIES.has(titleIdentity)) {
    return false;
  }
  const firstHeading = structuralHtml.match(/<h1\b([^>]*)>([\s\S]*?)<\/h1>/iu);
  if (
    !firstHeading ||
    /(?:^|\s)hidden(?:\s|=|$)|\baria-hidden\s*=\s*["']?true\b|\bstyle\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden)/iu.test(
      firstHeading[1] ?? ""
    )
  ) {
    return false;
  }
  return SOFT_NOT_FOUND_PAGE_IDENTITIES.has(normalizeIdentity(firstHeading[2] ?? ""));
}

function isSelectedPersistedOfficialSource(
  sourceUrl: string,
  expectedOfficialWebsite: string | null | undefined
) {
  if (!expectedOfficialWebsite) {
    return false;
  }
  try {
    const source = parseSafePublicUrl(sourceUrl);
    const expected = parseSafePublicUrl(expectedOfficialWebsite);
    const normalizePath = (url: URL) =>
      decodePublicUrlPath(url.pathname)?.replace(/\/+$/u, "") || "/";
    return Boolean(
      !resolveProviderCapability({ detectedBookingUrl: source.toString() }).capability &&
      haveSameReplayHostname(source.toString(), expected.toString()) &&
      normalizePath(source) === normalizePath(expected)
    );
  } catch {
    return false;
  }
}

function canonicalizeCollectedOfficialUrl(value: string) {
  const url = parseSafePublicUrl(value);
  url.search = "";
  url.hash = "";
  return url.toString();
}

function getPageMarkupCourseIdentityStatus(
  html: string,
  courseName: string,
  verifiedLayoutHoleCounts: readonly (9 | 18)[] = [],
  pageUrl?: string
): "MATCH" | "CONFLICT" | "ABSENT" {
  const identities = getOfficialPageMarkupIdentities(html);
  const getStatus = (identity: string) =>
    getFirstPartyOfficialPageIdentityStatus(
      courseName,
      identity,
      verifiedLayoutHoleCounts,
      pageUrl
    );
  const primaryStatuses = identities.primary.map(getStatus);
  const secondaryStatuses = identities.secondary.map(getStatus);
  const explicitConflict = identities.primary.some(
    (identity, index) =>
      primaryStatuses[index] === "CONFLICT" &&
      isExplicitConflictingCourseHeading(identity, courseName)
  ) || identities.secondary.some(
    (identity, index) =>
      secondaryStatuses[index] === "CONFLICT" &&
      isExplicitConflictingCourseHeading(identity, courseName)
  );
  // A venue can use a short brand in its title and H1 while naming its
  // specific course in the opening prose. Only first-party main content can
  // supply that exact identity; navigation, footers and linked sibling names
  // cannot, and an explicit competing course heading still vetoes it.
  const exactMainIdentity = Boolean(
    pageUrl &&
    !resolveProviderCapability({ detectedBookingUrl: pageUrl }).capability &&
    hasExactCourseIdentityInMainProse(html, courseName, pageUrl)
  );
  if (explicitConflict || (primaryStatuses.includes("CONFLICT") && !exactMainIdentity)) {
    return "CONFLICT";
  }
  if (primaryStatuses.includes("MATCH") || exactMainIdentity) {
    return "MATCH";
  }
  return pageUrl &&
    secondaryStatuses.includes("MATCH") &&
    doesExactCourseDetailUrlIdentifyCourse(pageUrl, courseName)
    ? "MATCH"
    : "ABSENT";
}

function getQuick18PublicEvidenceDate(
  search: ActiveAutomationSearch,
  courseTimeZone: string | null | undefined,
  now: Date
) {
  const localToday = getCourseLocalDateStorageBoundary(courseTimeZone, now);
  const requestedDate = search.date;
  if (
    requestedDate instanceof Date &&
    Number.isFinite(requestedDate.getTime()) &&
    requestedDate >= localToday &&
    requestedDate.getTime() <= localToday.getTime() + 14 * 24 * 60 * 60 * 1000
  ) {
    return requestedDate;
  }
  return new Date(localToday.getTime() + 24 * 60 * 60 * 1000);
}

function hasExactCourseIdentityInMainProse(
  html: string,
  courseName: string,
  pageUrl: string
) {
  const page = parseSafePublicUrl(pageUrl);
  const hostnameLabels = page.hostname.toLocaleLowerCase("en-US").split(".");
  const brand = hostnameLabels[0] === "www" ? hostnameLabels[1] : hostnameLabels[0];
  // A shared operator or municipal site can mention a course in prose while
  // linking a different course's tee sheet. This fallback needs a dedicated
  // first-party host whose brand is an exact prefix of the course name.
  if (!brand || brand.length < 12 ||
      !normalizeCourseLinkName(courseName).startsWith(brand)) return false;
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/iu)?.[1]?.slice(0, 4_000);
  if (!main) return false;
  const normalize = (value: string) => value.normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLocaleLowerCase("en-US")
    .replace(/&/gu, " and ")
    .replace(/[^a-z0-9]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
  const exactName = normalize(courseName);
  if (!exactName || exactName.split(" ").length < 2) return false;
  const openingParagraphs = [...main.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/giu)]
    .slice(0, 3);
  return openingParagraphs.some((paragraph) =>
    ` ${normalize(stripHtml(decodeHtmlEntities(paragraph[1])))} `.includes(` ${exactName} `)
  );
}

function getOfficialPageMarkupIdentities(html: string) {
  const structuralHtml = html
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(
      /<(script|style|template|textarea|svg)\b[^>]*>[\s\S]*?<\/\1>/giu,
      " "
    );
  const explicitHead = structuralHtml.match(
    /<head\b[^>]*>([\s\S]*?)<\/head>/iu
  )?.[1];
  const implicitHead = structuralHtml.split(/<body\b[^>]*>/iu, 1)[0] ?? "";
  const documentTitle = (explicitHead ?? implicitHead).match(
    /<title\b[^>]*>([\s\S]*?)<\/title>/iu
  )?.[1];
  const normalizeIdentity = (value: string | undefined) =>
    stripHtml(decodeHtmlEntities(value ?? "")).trim();
  const headings = (level: 1 | 2 | 3) => [
    ...structuralHtml.matchAll(
      new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)<\\/h${level}>`, "giu")
    )
  ]
    .map((match) => normalizeIdentity(match[1]))
    .filter(Boolean);
  return {
    primary: [normalizeIdentity(documentTitle), ...headings(1)].filter(Boolean),
    secondary: [...headings(2), ...headings(3)]
  };
}

function doesExactCourseDetailUrlIdentifyCourse(
  value: string,
  courseName: string
) {
  try {
    const page = parseSafePublicUrl(value);
    if (page.search || page.hash) {
      return false;
    }
    const decodedPath = decodePublicUrlPath(page.pathname);
    const rawIdentity = decodedPath?.split("/").filter(Boolean).at(-1);
    if (!rawIdentity) {
      return false;
    }
    const identity = stripSafeOfficialPageExtension(rawIdentity)
      .replace(/[-_]+/gu, " ")
      .trim();
    const identities = [
      identity,
      identity.replace(/\s+\d{1,12}\s*$/u, "").trim()
    ].filter(
      (candidate, index, candidates) =>
        Boolean(candidate) && candidates.indexOf(candidate) === index
    );
    return identities.some((candidate) =>
      haveCompatibleFirstPartyOfficialPageCourseNames(courseName, candidate)
    );
  } catch {
    return false;
  }
}

function isExplicitConflictingCourseHeading(
  identity: string,
  courseName: string
) {
  return Boolean(
    isExplicitCourseIdentityName(identity) ||
      hasConflictingOfficialCourseIdentityDiscriminator(courseName, identity)
  );
}

function doesPageMarkupOrFallbackIdentifyCourse(
  html: string,
  courseName: string,
  fallbackIdentifiesCourse: boolean,
  verifiedLayoutHoleCounts: readonly (9 | 18)[] = [],
  pageUrl?: string
) {
  const markupStatus = getPageMarkupCourseIdentityStatus(
    html,
    courseName,
    verifiedLayoutHoleCounts,
    pageUrl
  );
  return (
    markupStatus === "MATCH" ||
    (markupStatus === "ABSENT" && fallbackIdentifiesCourse)
  );
}

function haveCompatibleFirstPartyOfficialPageCourseNames(
  courseName: string,
  pageIdentity: string,
  verifiedLayoutHoleCounts: readonly (9 | 18)[] = []
) {
  return (
    getFirstPartyOfficialPageIdentityStatus(
      courseName,
      pageIdentity,
      verifiedLayoutHoleCounts
    ) === "MATCH"
  );
}

function getFirstPartyOfficialPageIdentityStatus(
  courseName: string,
  pageIdentity: string,
  verifiedLayoutHoleCounts: readonly (9 | 18)[] = [],
  pageUrl?: string
): "MATCH" | "CONFLICT" | "ABSENT" {
  const courseNames = [courseName, getHostedCourseCoreName(courseName)].filter(
    (value): value is string => Boolean(value)
  );
  const targetCourseNames = [
    ...courseNames,
    ...courseNames.map(stripTrailingGolfEntityType)
  ].filter(
    (value, index, values): value is string =>
      Boolean(value) && values.indexOf(value) === index
  );
  const pageIdentities = getFirstPartyOfficialIdentityVariants(pageIdentity);
  const statuses = pageIdentities.map((identity) => {
    if (
      targetCourseNames.some((targetName) =>
        haveCompatibleOfficialPageCourseNamesWithVerifiedLayout(
          targetName,
          identity,
          verifiedLayoutHoleCounts
        )
      )
    ) {
      return "MATCH" as const;
    }
    if (
      pageUrl &&
      isOfficialOrganizationIdentityCorroboratedByUrl(identity, pageUrl)
    ) {
      return "ABSENT" as const;
    }
    return targetCourseNames.some((targetName) =>
      isConflictingOfficialPageCourseIdentity(targetName, identity)
    )
      ? ("CONFLICT" as const)
      : ("ABSENT" as const);
  });
  if (statuses.includes("CONFLICT")) {
    return "CONFLICT";
  }
  return statuses.includes("MATCH") ? "MATCH" : "ABSENT";
}

function getFirstPartyOfficialIdentityVariants(pageIdentity: string) {
  const decoratedSegments = pageIdentity
    .split(/\s+(?:\||[•–—]|-\s)\s*/u)
    .map((segment) => segment.trim())
    .filter(Boolean);
  const baseIdentities =
    decoratedSegments.length > 1 ? decoratedSegments : [pageIdentity];
  return baseIdentities
    .map(normalizeOfficialPagePresentationIdentity)
    .filter(
      (value, index, values): value is string =>
        Boolean(value) && values.indexOf(value) === index
    );
}

function stripTrailingGolfEntityType(value: string) {
  return value
    .replace(/\s+(?:golf\s+(?:club|course|links)|country\s+club)\s*$/iu, "")
    .trim();
}

function getHostedCourseCoreName(courseName: string) {
  return courseName
    .match(
      /^(.+?\b(?:golf\s+(?:club|course)|country\s+club|links))\s+at\s+(?:the\s+)?\S[\s\S]*$/iu
    )?.[1]
    ?.trim();
}

function doesOfficialHostnameIdentifyCourse(pageUrl: string, courseName: string) {
  const targetIdentity = normalizeCourseIdentityName(courseName).replace(/\s+/gu, "");
  if (targetIdentity.length < 4) {
    return false;
  }
  try {
    return parseSafePublicUrl(pageUrl)
      .hostname.toLocaleLowerCase("en-US")
      .replace(/^www\./u, "")
      .split(".")
      .some((label) => {
        const labelIdentity = normalizeCourseIdentityName(
          label.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").replace(/[-_]+/gu, " ")
        ).replace(/\s+/gu, "");
        return labelIdentity.length >= 4 && labelIdentity === targetIdentity;
      });
  } catch {
    return false;
  }
}

function doesProviderLandingHostnameIdentifyCourse(
  pageUrl: string,
  courseName: string
) {
  try {
    const page = parseSafePublicUrl(pageUrl);
    const aliasIdentity = page.hostname
      .toLocaleLowerCase("en-US")
      .replace(/^www\./u, "")
      .split(".")[0]
      ?.replace(/[-_]+/gu, " ")
      .trim();
    if (!aliasIdentity) {
      return false;
    }
    const courseNames = [
      courseName,
      getHostedCourseCoreName(courseName),
      stripTrailingGolfEntityType(courseName)
    ].filter((value): value is string => Boolean(value));
    return courseNames.some(
      (targetName) =>
        haveCompatibleOfficialPageCourseNames(targetName, aliasIdentity) ||
        normalizeCourseLinkName(targetName) ===
          normalizeCourseLinkName(aliasIdentity)
    );
  } catch {
    return false;
  }
}

function doesSecondaryHeadingIdentifyCourse(html: string, courseName: string) {
  const identities = getOfficialPageMarkupIdentities(html);
  const primaryStatuses = identities.primary.map((identity) =>
    getFirstPartyOfficialPageIdentityStatus(courseName, identity)
  );
  const secondaryStatuses = identities.secondary.map((identity) =>
    getFirstPartyOfficialPageIdentityStatus(courseName, identity)
  );
  if (
    primaryStatuses.includes("CONFLICT") ||
    identities.secondary.some(
      (identity, index) =>
        secondaryStatuses[index] === "CONFLICT" &&
        isExplicitConflictingCourseHeading(identity, courseName)
    )
  ) {
    return false;
  }
  return identities.secondary.some((identity) =>
    haveCompatibleFirstPartyOfficialPageCourseNames(courseName, identity)
  );
}

async function fetchWordPressRenderedPageContent(
  sourceHtml: string,
  sourcePageUrl: string,
  fetchImpl: typeof fetch,
  contentFetches: Map<string, Promise<string | null>>
) {
  const apiUrl = findWordPressRenderedPageContentUrl(sourceHtml, sourcePageUrl);
  if (!apiUrl) {
    return null;
  }

  const cacheKey = `${normalizeSourceKey(apiUrl)}\u0000${normalizeSourceKey(sourcePageUrl)}`;
  let renderedContent = contentFetches.get(cacheKey);
  if (!renderedContent) {
    renderedContent = fetchWordPressRenderedPageContentFromUrl(apiUrl, sourcePageUrl, fetchImpl);
    contentFetches.set(cacheKey, renderedContent);
  }
  return renderedContent;
}

async function fetchWordPressRenderedPageContentFromUrl(
  apiUrl: string,
  sourcePageUrl: string,
  fetchImpl: typeof fetch
) {
  const response = await fetchImpl(apiUrl, {
    headers: {
      Accept: "application/json",
      "User-Agent": "TeeTimeSpot/1.0 (+https://teetimespot.com)"
    },
    redirect: "manual",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  });
  if (!response.ok) {
    throw new Error(`Official WordPress content returned HTTP ${response.status}`);
  }
  const contentType = response.headers.get("content-type")?.toLowerCase();
  if (!contentType?.includes("application/json")) {
    throw new Error("Official WordPress content did not return JSON");
  }
  const contentLength = Number(response.headers.get("content-length") ?? 0);
  if (contentLength > MAX_HTML_BYTES) {
    throw new Error("Official WordPress content is too large to inspect safely");
  }
  const body = await response.text();
  if (body.length > MAX_HTML_BYTES) {
    throw new Error("Official WordPress content exceeded the inspection limit");
  }
  const payload: unknown = JSON.parse(body);
  if (
    !isPlainRecord(payload) ||
    typeof payload.link !== "string" ||
    normalizeSourceKey(payload.link) !== normalizeSourceKey(sourcePageUrl) ||
    !isPlainRecord(payload.content) ||
    payload.content.protected !== false ||
    typeof payload.content.rendered !== "string"
  ) {
    throw new Error("Official WordPress content did not match the source page");
  }
  return payload.content.rendered;
}

function findWordPressRenderedPageContentUrl(sourceHtml: string, sourcePageUrl: string) {
  const source = parseSafePublicUrl(sourcePageUrl);
  const decodedHtml = decodeHtmlEntities(sourceHtml);
  const candidates: string[] = [];
  for (const match of decodedHtml.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    const rel = readHtmlTagAttribute(tag, "rel")?.toLowerCase();
    const type = readHtmlTagAttribute(tag, "type")?.toLowerCase();
    const href = readHtmlTagAttribute(tag, "href");
    if (!rel?.split(/\s+/u).includes("alternate") || type !== "application/json" || !href) {
      continue;
    }
    const resolved = resolveHttpUrl(href, source.toString());
    if (!resolved) {
      continue;
    }
    const candidate = parseSafePublicUrl(resolved);
    if (
      candidate.origin === source.origin &&
      /^\/wp-json\/wp\/v2\/pages\/[1-9]\d*\/?$/iu.test(candidate.pathname) &&
      !candidate.search &&
      !candidate.hash
    ) {
      candidates.push(candidate.toString());
    }
  }
  const uniqueCandidates = uniqueStrings(candidates);
  return uniqueCandidates.length === 1 ? uniqueCandidates[0] : null;
}

function readHtmlTagAttribute(tag: string, attribute: string) {
  const escapedAttribute = attribute.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = tag.match(
    new RegExp(`(?:^|\\s)${escapedAttribute}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i")
  );
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

function isBookingLikeOfficialFollowup(candidate: { url: string; label: string; }) {
  const parsed = parseSafePublicUrl(candidate.url);
  return /\b(?:book(?:ing)?|tee\s*times?|reservations?|reserve)\b/iu.test(
    `${candidate.label} ${parsed.hostname.replace(
      /[._-]+/gu,
      " "
    )} ${parsed.pathname.replace(/[-_]+/gu, " ")}`
  );
}

function getUniqueTargetScopedBookingProviderLink(
  candidates: CollectedLinkCandidate[],
  officialUrl: string,
  bookingPageUrl: string,
  courseName: string | undefined
) {
  const hasAnotherOfficialBookingChoice = candidates.some(
    (candidate) =>
      haveSameReplayHostname(officialUrl, candidate.url) &&
      normalizeSourceKey(candidate.url) !== normalizeSourceKey(bookingPageUrl) &&
      !isDifferentBookingProduct(candidate) &&
      isBookingLikeOfficialFollowup(candidate)
  );
  if (hasAnotherOfficialBookingChoice) {
    return undefined;
  }

  const externalBookingLinks = new Map<string, CollectedLinkCandidate[]>();
  for (const candidate of candidates) {
    if (
      candidate.evidenceOnlyAccountAccess ||
      haveSameReplayHostname(officialUrl, candidate.url) ||
      isDifferentBookingProduct(candidate) ||
      !isBookingLikeOfficialFollowup(candidate)
    ) {
      continue;
    }
    try {
      const parsed = parseSafePublicUrl(candidate.url);
      const key = normalizeSourceKey(parsed.toString());
      const links = externalBookingLinks.get(key) ?? [];
      links.push({
        ...candidate,
        url: parsed.toString()
      });
      externalBookingLinks.set(key, links);
    } catch {
      // Unsafe, signed, or non-public destinations never become course evidence.
    }
  }
  if (externalBookingLinks.size !== 1) {
    return undefined;
  }
  const providerLinks = externalBookingLinks.values().next().value;
  if (
    !providerLinks?.length ||
    (courseName &&
      providerLinks.some((providerLink) =>
        doesBookingLabelIdentifyAnotherCourse(providerLink.label, courseName)
      )) ||
    !isRecognizedProviderLandingUrl(providerLinks[0]?.url)
  ) {
    return undefined;
  }
  return (
    (courseName
      ? providerLinks.find((providerLink) =>
          doesProviderLinkLabelExactlyIdentifyCourse(providerLink.label, courseName)
        )
      : undefined) ?? providerLinks[0]
  );
}

function isDifferentBookingProduct(candidate: { url: string; label: string }) {
  if (membersOnlyTeeTimeLabel(candidate.label)) return true;
  const page = parseSafePublicUrl(candidate.url);
  const description = `${candidate.label} ${page.pathname.replace(/[-_]+/gu, " ")}`;
  return /\b(?:simulator|indoor)(?:\s+golf)?\s+(?:booking|time|tee\s*times?)\b|\bmembers?\s+(?:booking|access|tee\s*times?)\b/iu.test(
    description
  );
}

function isInspectablePublicHtmlLink(value: string) {
  try {
    const url = parseSafePublicUrl(value);
    const capability = resolveProviderCapability({
      detectedBookingUrl: url.toString()
    });
    return Boolean(
      !isProviderInfrastructureUrl(url) &&
      (!capability.capability || isProviderPublicBookingLandingUrl(url))
    );
  } catch {
    return false;
  }
}

function isRecognizedProviderLandingUrl(value: string | undefined) {
  if (!value) {
    return false;
  }
  try {
    const url = parseSafePublicUrl(value);
    return isProviderPublicBookingLandingUrl(url);
  } catch {
    return false;
  }
}

function sanitizeTargetScopedProviderLandingEvidence(
  evidence: ReturnType<typeof extractHtmlEvidence>,
  providerUrl: string,
  html: string
) {
  const providerFamilyKey = resolveProviderCapability({
    detectedBookingUrl: providerUrl
  }).providerFamilyKey;
  const belongsToProviderHandoff = (value: string) => {
    try {
      const url = parseSafePublicUrl(value);
      const capability = resolveProviderCapability({
        detectedBookingUrl: url.toString()
      });
      return Boolean(
        capability.capability &&
        capability.providerFamilyKey === providerFamilyKey &&
        haveSameReplayHostname(providerUrl, url.toString()) &&
        isProviderPublicBookingLandingUrl(url) &&
        getProviderPublicBookingLandingIdentity(providerUrl) ===
          getProviderPublicBookingLandingIdentity(url)
      );
    } catch {
      return false;
    }
  };

  return {
    observedUrls: evidence.observedUrls.filter(belongsToProviderHandoff),
    linkCandidates: evidence.linkCandidates.filter((candidate) =>
      belongsToProviderHandoff(candidate.url)
    ),
    visibleText: stripHtmlPreservingBlockBoundaries(
      decodeHtmlEntities(html)
        .replace(/<script\b[^>]*>[\s\S]*?(?:<\/script\s*>|$)/giu, " ")
        .replace(/<style\b[^>]*>[\s\S]*?(?:<\/style\s*>|$)/giu, " ")
        .replace(/<(nav|header)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, " ")
    )
      .split(/\n+/u)
      .map((line) => line.replace(/\s+/gu, " ").trim())
      .filter(Boolean)
      .join("\n")
      .slice(0, 12_000),
    teeItUpLegacyConfigurations:
      providerFamilyKey === "TEEITUP"
        ? evidence.teeItUpLegacyConfigurations.filter((configuration) =>
            belongsToProviderHandoff(configuration.providerUrl)
          )
        : []
  };
}

function isWithinProviderHandoffScope(scopeUrl: string, candidateUrl: string) {
  try {
    const scope = parseSafePublicUrl(scopeUrl);
    const candidate = parseSafePublicUrl(candidateUrl);
    const scopeCapability = resolveProviderCapability({
      detectedBookingUrl: scope.toString()
    });
    const candidateCapability = resolveProviderCapability({
      detectedBookingUrl: candidate.toString()
    });
    return Boolean(
      scopeCapability.capability &&
      candidateCapability.capability &&
      scopeCapability.providerFamilyKey === candidateCapability.providerFamilyKey &&
      haveSameReplayHostname(scope.toString(), candidate.toString()) &&
      isProviderPublicBookingLandingUrl(candidate) &&
      getProviderPublicBookingLandingIdentity(scope) ===
        getProviderPublicBookingLandingIdentity(candidate)
    );
  } catch {
    return false;
  }
}

function doesBookingLabelIdentifyAnotherCourse(label: string, courseName: string) {
  const normalized = label.replace(/\s+/gu, " ").trim();
  const venueBrand = courseName.replace(
    /\s+golf\s+course\s*(?:&|and)\s+banquet\s+cent(?:er|re)\s*$/iu,
    ""
  );
  const labeledBrand = normalized.replace(
    /\s+(?:public\s+)?tee\s*times?\s+booking\s*$/iu,
    ""
  );
  if (venueBrand !== courseName &&
      normalizeCourseLinkName(labeledBrand) === normalizeCourseLinkName(venueBrand)) {
    return false;
  }
  if (
    /^(?:book(?:\s+(?:a|your))?(?:\s+tee\s*times?)?|book\s+online|general\s+public|public|reserve(?:\s+(?:a|your))?(?:\s+tee\s*times?)?|tee\s*times?|(?:view|check|find|search|continue\s+to)(?:\s+(?:the|public|live|available))*\s+tee\s*times?(?:\s+(?:booking|availability|online))?)$/iu.test(
      normalized
    )
  ) {
    return false;
  }
  return (
    /\b(?:club|course|golf|tee\s*times?)\b/iu.test(normalized) &&
    !doesProviderLinkLabelExactlyIdentifyCourse(normalized, courseName)
  );
}

function deriveSameOriginBookingRouteCandidates(
  candidates: CollectedLinkCandidate[],
  officialUrl: string
): CollectedLinkCandidate[] {
  const official = parseSafePublicUrl(officialUrl);
  return candidates.flatMap((candidate) => {
    if (candidate.evidenceOnlyAccountAccess) {
      return [];
    }
    const label = candidate.label
      .replace(/[\u200B-\u200D\uFEFF]/gu, "")
      .replace(/\s+/gu, " ")
      .trim();
    if (!/^(?:book|reserve)(?:\s+(?:a|your))?\s+tee\s*times?$/iu.test(label)) {
      return [];
    }

    const observedTarget = parseSafePublicUrl(candidate.url);
    if (observedTarget.origin !== official.origin) {
      return [];
    }
    const observedRoute = decodeURIComponent(observedTarget.pathname).replace(/[-_]+/gu, " ");
    if (/\b(?:book(?:ing)?|tee\s*times?|reservations?|reserve)\b/iu.test(observedRoute)) {
      return [];
    }

    const slug = label
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/gu, "")
      .toLocaleLowerCase("en-US")
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "");
    const inferred = parseSafePublicUrl(new URL(`/${slug}`, official.origin).toString()).toString();
    if (normalizeSourceKey(inferred) === normalizeSourceKey(candidate.url)) {
      return [];
    }
    return [{ url: inferred, label, inferredCourseBookingRoute: true }];
  });
}

function mergeHtmlEvidence(
  left: ReturnType<typeof extractHtmlEvidence>,
  right: ReturnType<typeof extractHtmlEvidence>
) {
  return {
    observedUrls: uniqueStrings([...left.observedUrls, ...right.observedUrls]),
    linkCandidates: uniqueLinkCandidates([...left.linkCandidates, ...right.linkCandidates]),
    visibleText: [left.visibleText, right.visibleText].filter(Boolean).join("\n").slice(0, 12_000),
    teeItUpLegacyConfigurations: uniqueTeeItUpLegacyConfigurations([
      ...left.teeItUpLegacyConfigurations,
      ...right.teeItUpLegacyConfigurations
    ])
  };
}

export async function prepareCourseSupportVerificationMonitoring(
  courseId: string,
  fetchImpl: typeof fetch | undefined = undefined,
  now = new Date(),
  options: { forceFresh?: boolean;
    preferOfficialWebsiteForUnsupported?: boolean;
    expectedUnownedIncident?: BrowserDiscoveryUnownedIncidentExpectation; } = {}
): Promise<SearchMonitoringDiscoveryResult> {
  const course = await prisma.course.findUnique({ where: { id: courseId } });
  if (!course) {
    throw new Error("Course-support verification course was not found.");
  }
  if (course.monitoringMode === "LOCAL_READER_ONLY" || course.monitoringMode === "BROWSER_ONLY") {
    const bookingUrl = course.detectedBookingUrl ?? course.website;
    return getLocalReaderCourseKey(bookingUrl)
      ? {
          attemptedCourseIds: [courseId],
          appliedCourseIds: [],
          failedCourseIds: [],
          deferredCourseIds: [],
          retryCourseIds: []
        }
      : {
          attemptedCourseIds: [],
          appliedCourseIds: [],
          failedCourseIds: [courseId],
          deferredCourseIds: [],
          retryCourseIds: []
        };
  }
  if (course.monitoringMode === "CONTACT_ONLY") {
    return {
      attemptedCourseIds: [],
      appliedCourseIds: [],
      failedCourseIds: [],
      deferredCourseIds: [],
      retryCourseIds: []
    };
  }

  const detachedSearch = {
    id: "course-support-verification",
    scheduleVersion: 0,
    remediationDispatchKey: null,
    remediationDispatchVersion: null,
    checkLeaseToken: null,
    checkLeaseExpiresAt: null,
    preferences: [{ course }]
  } as ActiveAutomationSearch;
  const forceFresh = options.forceFresh ?? true;
  return prepareSearchMonitoring(detachedSearch, fetchImpl, now, {
    includeCourseIds: [courseId],
    forceFreshCourseIds: forceFresh ? [courseId] : [],
    ...(forceFresh && options.preferOfficialWebsiteForUnsupported === true
      ? { preferOfficialWebsiteForUnsupportedCourseIds: [courseId] }
      : {}),
    ...(options.expectedUnownedIncident
      ? {
          expectedUnownedIncidentsByCourseId: new Map([
            [courseId, options.expectedUnownedIncident]
          ])
  }
      : {})
  });
}

function extractHtmlEvidence(html: string, pageUrl: string, courseName?: string) {
  const observedUrls: string[] = [];
  const linkCandidates: CollectedLinkCandidate[] = [];
  const decodedHtml = decodeHtmlEntities(html);
  const embeddedContent = decodeEmbeddedContent(decodedHtml);

  for (const match of decodedHtml.matchAll(
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi
  )) {
    const rawHref =match[1] ?? match[2] ?? match[3];
    const tag = match[0].slice(0, match[0].indexOf(">") + 1);
    const label = stripHtml(match[4] ?? "").trim() ||
      readHtmlTagAttribute(tag, "aria-label")?.trim() ||
      readHtmlTagAttribute(tag, "title")?.trim() || "";
    const publicUrl = resolveHttpUrl(rawHref, pageUrl);
    const evidenceOnlyAccountAccessUrl = publicUrl
      ? null
      : resolveEvidenceOnlyOfficialBookingAccountUrl(rawHref, label, pageUrl);
    const url = publicUrl ?? evidenceOnlyAccountAccessUrl;
    if (!url) {
      continue;
    }
    observedUrls.push(url);
    linkCandidates.push({ url, label,
      ...(evidenceOnlyAccountAccessUrl
        ? { evidenceOnlyAccountAccess: true }
        : {}) });
  }

  for (const match of decodedHtml.matchAll(
    /<iframe\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi
  )) {
    const url = resolveHttpUrl(match[1] ?? match[2] ?? match[3], pageUrl);
    if (!url) {
      continue;
    }
    const chronogolfProfileUrl = deriveChronogolfWidgetProfileUrl(url);
    if (/^https:\/\/bookateetime\.teequest\.com\/course\/[1-9]\d{0,8}\/?$/.test(url)) {
      // Frame evidence only. Never navigate or infer an adapter from it.
      observedUrls.push(url);
      linkCandidates.push({ url, label: "Book tee times", embeddedProviderEvidence: true });
      continue;
    }
    if (!isLegacyTeeItUpPlayUrl(url) && !chronogolfProfileUrl) {
      continue;
    }
    observedUrls.push(url);
    if (chronogolfProfileUrl) {
      observedUrls.push(chronogolfProfileUrl);
      linkCandidates.push({
        url: chronogolfProfileUrl,
        label: "Book tee times",
        embeddedProviderEvidence: true
      });
    } else {
      linkCandidates.push({ url, label: "Book tee times" });
    }
  }

  for (const match of decodedHtml.matchAll(
    /\b(?:href|src|action)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi
  )) {
    const url = resolveHttpUrl(match[1] ?? match[2] ?? match[3], pageUrl);
    if (url) {
      observedUrls.push(url);
    }
  }

  for (const match of embeddedContent.matchAll(
    /"title"\s*:\s*"([^"]{1,160})"[\s\S]{0,600}?"(?:url|link)"\s*:\s*"([^"]+)"/gi
  )) {
    const url = resolveHttpUrl(match[2], pageUrl);
    if (!url) {
      continue;
    }
    observedUrls.push(url);
    linkCandidates.push({ url, label: match[1] });
  }

  for (const match of embeddedContent.matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) {
    const url = resolveHttpUrl(match[0], pageUrl);
    if (url) {
      observedUrls.push(url);
    }
  }

  const decodedWidgetConfigs = [
    ...decodedHtml.matchAll(/\bdata-widget-config\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)
  ]
    .map((match) => decodeWidgetConfig(match[1] ?? match[2]))
    .filter(Boolean);
  for (const candidate of extractLegacyProphetWidgetBookingCandidates(
    decodedWidgetConfigs,
    courseName
  )) {
    observedUrls.push(candidate.url);
    linkCandidates.push(candidate);
  }
  const widgetConfigs = decodedWidgetConfigs.join("\n");
  const relevantScripts = [...decodedHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((match) => match[1] ?? "")
    .filter((script) =>
      /window\.(?:courses|property|chronogolfSettings)|baseURL|courseId|schedule_id/i.test(script)
    )
    .join("\n")
    .slice(0, 8_000);
  const visibleText = [
    relevantScripts,
    widgetConfigs,
    stripHtmlPreservingBlockBoundaries(
      decodedHtml
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
        .replace(/<(?:style|nav|header)\b[^>]*>[\s\S]*?<\/(?:style|nav|header)>/gi, " ")
    )
  ]
    .filter(Boolean)
    .join("\n")
    .split(/\n+/u)
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 12_000);
  const courseScopedLinkCandidates = annotateDirectLegacyProphetBookingLinks({
    candidates: linkCandidates,
    decodedHtml,
    visibleText,
    courseName
  });

  return {
    observedUrls: uniqueStrings(observedUrls),
    linkCandidates: courseScopedLinkCandidates,
    visibleText,
    teeItUpLegacyConfigurations: extractTeeItUpLegacyConfigurations(embeddedContent, pageUrl)
  };
}

function deriveChronogolfWidgetProfileUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !/^(?:www\.)?chronogolf\.com$/iu.test(url.hostname) ||
    url.hash
  ) {
    return null;
  }
  const clubId = url.pathname.match(
    /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?club\/([1-9]\d{0,9})\/widget\/?$/iu
  )?.[1];
  if (!clubId || Number(clubId) > 2_147_483_647) {
    return null;
  }
  const entries = [...url.searchParams.entries()];
  const keys = entries.map(([key]) => key.toLocaleLowerCase("en-US"));
  if (
    new Set(keys).size !== keys.length ||
    entries.some(([key, value]) => {
      const normalizedKey = key.toLocaleLowerCase("en-US");
      const normalizedValue = value.toLocaleLowerCase("en-US");
      return !(
        (normalizedKey === "medium" && normalizedValue === "widget") ||
        (normalizedKey === "source" && normalizedValue === "club")
      );
    })
  ) {
    return null;
  }
  return `https://www.chronogolf.com/club/${clubId}`;
}

function extractTeeItUpLegacyConfigurations(embeddedContent: string, pageUrl: string) {
  if (!isLegacyTeeItUpPlayUrl(pageUrl)) {
    return [];
  }
  const providerUrl = new URL(pageUrl);
  const alias = providerUrl.hostname.match(/^(.+)\.play\.teeitup\.(?:golf|com)$/i)?.[1];
  if (!alias) {
    return [];
  }

  const configurations = [
    ...embeddedContent.matchAll(
      /"alias"\s*:\s*"([^"]+)"[\s\S]{0,600}?"gnFacilityIds"\s*:\s*\[([^\]]*)\][\s\S]{0,600}?"name"\s*:\s*"([^"]{1,160})"/gi
    )
  ].flatMap((match) => {
    const observedAlias = match[1]?.trim();
    const facilityIds = (match[2] ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .map(Number);
    const courseName = match[3]?.trim();
    if (
      !observedAlias ||
      observedAlias.toLocaleLowerCase("en-US") !== alias.toLocaleLowerCase("en-US") ||
      !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(observedAlias) ||
      facilityIds.length === 0 ||
      facilityIds.length > 20 ||
      facilityIds.some((facilityId) => !Number.isSafeInteger(facilityId) || facilityId <= 0) ||
      new Set(facilityIds).size !== facilityIds.length ||
      !courseName
    ) {
      return [];
    }
    return [
      {
        providerUrl: `https://${providerUrl.hostname.toLocaleLowerCase("en-US")}/`,
        alias: observedAlias,
        facilityIds,
        courseName
      }
    ];
  });

  return uniqueTeeItUpLegacyConfigurations(configurations);
}

function uniqueTeeItUpLegacyConfigurations<
  T extends {
    providerUrl: string;
    alias: string;
    facilityIds: number[];
    courseName: string;
  }
>(configurations: T[]) {
  const seen = new Set<string>();
  return configurations.filter((configuration) => {
    const key = JSON.stringify(configuration);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function pickLikelyBookingCandidate(
  candidates: Array<{ url: string; label: string }>,
  currentUrl: string,
  courseName?: string
) {
  return candidates
    .map((candidate) => ({
      ...candidate,
      score: scoreBookingCandidate(candidate, currentUrl, courseName)
    }))
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score)[0]?.url;
}

function pickBookingSurfaceCandidate(
  candidates: Array<{ url: string; label: string }>,
  currentUrl: string,
  courseName: string | undefined
) {
  return pickLikelyBookingCandidate(
    candidates.filter(
      (candidate) =>
        haveSameReplayHostname(currentUrl, candidate.url) &&
        isBookingLikeOfficialFollowup(candidate)
    ),
    currentUrl,
    courseName
  );
}

function pickExactCourseBookingCandidate(
  candidates: Array<{ url: string; label: string }>,
  courseName: string | undefined
) {
  if (!courseName) {
    return undefined;
  }

  return candidates.find(
    (candidate) =>
      isBookingLikeOfficialFollowup(candidate) &&
      doesProviderLinkLabelExactlyIdentifyCourse(candidate.label, courseName)
  )?.url;
}

function pickOfficialCourseDetailCandidate(
  candidates: Array<{ url: string; label: string }>,
  courseName: string | undefined,
  officialUrl: string
) {
  if (!courseName) {
    return undefined;
  }

  const officialOrigin = new URL(officialUrl).origin;
  const normalizedTarget = normalizeCourseLinkName(courseName);
  return candidates.find((candidate) => {
    const parsed = new URL(candidate.url);
    if (parsed.origin !== officialOrigin) {
      return false;
    }

    const normalizedLabel = normalizeCourseLinkName(
      candidate.label.replace(/\s*\([^)]*\)\s*$/u, "")
    );
    const pathSegment = stripSafeOfficialPageExtension( parsed.pathname.split("/").filter(Boolean).at(-1) ?? ""
    );
    return (
      normalizedLabel === normalizedTarget ||
      normalizeCourseLinkName(pathSegment) === normalizedTarget ||
      haveCompatibleFirstPartyOfficialPageCourseNames(courseName, candidate.label) ||
      haveCompatibleFirstPartyOfficialPageCourseNames(courseName, pathSegment.replace(/[-_]+/g, " "))
    );
  })?.url;
}

function normalizeCourseLinkName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/gi, "")
    .toLowerCase();
}

function doesProviderLinkLabelExactlyIdentifyCourse(label: string, courseName: string) {
  const courseLabel = label
    .replace(
      /^\s*(?:book(?:ing)?|reserve)(?:\s+(?:a|your))?\s+tee\s*times?(?:\s+(?:at|for))?(?:\s*[-:|]\s*|\s+)/i,
      ""
    )
    .replace(
      /\s*(?:[-:|]\s*)?(?:(?:general\s+public)\s+)?(?:tee\s*times?|online\s+booking|book\s+online|reservations?)\s*$/i,
      ""
    );
  return (
    Boolean(courseLabel.trim()) &&
    normalizeCourseLinkName(courseLabel) === normalizeCourseLinkName(courseName)
  );
}

function pickOfficialPolicyCandidate(
  candidates: Array<{ url: string; label: string }>,
  officialUrl: string
) {
  const officialOrigin = new URL(officialUrl).origin;
  return candidates
    .map((candidate) => {
      const parsed = new URL(candidate.url);
      const searchable = `${candidate.label} ${parsed.pathname}`;
      let score = 0;
      if (parsed.origin !== officialOrigin) {
        return { ...candidate, score: -1 };
      }
      if (/\bfaqs?\b/i.test(searchable)) {
        score += 50;
      }
      if (/\bterms? and conditions?\b|terms-and-conditions/i.test(searchable)) {
        score += 30;
      }
      if (/\b(?:registration|booking) instructions?\b/i.test(searchable)) {
        score += 20;
      }
      if (/\.(?:pdf|docx?)(?:$|[?#])/i.test(parsed.pathname)) {
        score -= 100;
      }
      return { ...candidate, score };
    })
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score)[0]?.url;
}

function pickPrivateClubInformationCandidate(
  candidates: Array<{ url: string; label: string }>,
  visibleText: string,
  currentUrl: string
) {
  if (!/\bPrivate Golf Club sites by MembersFirst\b/i.test(visibleText)) {
    return undefined;
  }

  const currentOrigin = new URL(currentUrl).origin;
  return candidates.find((candidate) => {
    const parsed = new URL(candidate.url);
    return (
      parsed.origin === currentOrigin &&
      (/^The Club$/i.test(candidate.label.trim()) || /\/public\/?$/i.test(parsed.pathname))
    );
  })?.url;
}

function scoreBookingCandidate(
  candidate: { url: string; label: string },
  currentUrl: string,
  courseName?: string
) {
  const parsed = new URL(candidate.url);
  const searchable = `${candidate.label} ${parsed.hostname} ${parsed.pathname} ${parsed.search}`;
  if (unrelatedBookingLink(candidate)) return 0;
  let score = 0;
  if (
    isProviderPublicBookingLandingUrl(parsed) ||
    /foreupsoftware\.com|\.book\.teeitup\.(?:golf|com)|\.cps\.golf|\.teesnap\.net|fox\.tenfore\.golf/i.test(
      candidate.url
    )
  ) {
    score += 100;
  }
  if (membersOnlyTeeTimeLabel(candidate.label)) return 0;
  if (/tee.?times?/i.test(searchable)) {
    score += 25;
  }
  if (/book|reserve|reservation/i.test(searchable)) {
    score += 15;
  }
  if (
    parsed.origin === new URL(currentUrl).origin &&
    /\b(?:member\s+for\s+(?:a\s+)?day|public\s+play|guest\s+play)\b/i.test(
      `${candidate.label} ${parsed.pathname.replace(/[-_]+/g, " ")}`
    )
  ) {
    score += 20;
  }
  if (courseName && candidate.label && haveCompatibleCourseNames(courseName, candidate.label)) {
    score += 80;
  }
  if (courseName && parsed.hostname.endsWith(".cps.golf")) {
    const targetIdentity = normalizeCourseIdentityName(
      courseName.replace(/\b(?:and|at|of)\b/gi, " ")
    ).replace(/\s+/g, "");
    const tenant = parsed.hostname
      .split(".")[0]
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "");
    if (
      targetIdentity.length >= 4 &&
      (tenant.includes(targetIdentity) || targetIdentity.includes(tenant))
    ) {
      score += 80;
    }
  }
  if (normalizeSourceKey(candidate.url) === normalizeSourceKey(currentUrl)) {
    score -= 100;
  }
  if (
    /facebook\.com|instagram\.com|youtube\.com|linkedin\.com|twitter\.com|x\.com/i.test(
      parsed.hostname
    )
  ) {
    score -= 100;
  }
  if (/\.(?:css|js|mjs|png|jpe?g|gif|webp|svg|ico|woff2?)(?:$|[?#])/i.test(parsed.pathname)) {
    score -= 100;
  }
  return score;
}

export function unrelatedBookingLink(candidate: {url: string; label: string}) {
  const path = new URL(candidate.url).pathname.replace(/[-_]+/g, " ");
  return /\b(?:(?:yardage|parks?|history|city of parks|rule|coupon) books?|book (?:an? |your )?(?:outing|event|lesson|party)|reserve (?:an? )?(?:shelter|pavilion)|cancel (?:a |your )?tee times?|player development|gift cards?)\b/i.test(
    candidate.label + " " + path,
  );
}

function parseSafePublicUrl(value: string) {
  const url = new URL(value);
  const hasInvalidPort = Boolean(
    url.port &&
    !(
      (url.protocol === "http:" && url.port === "80") ||
      (url.protocol === "https:" && url.port === "443")
    )
  );
  if (
    !["http:", "https:"].includes(url.protocol) ||
    Boolean(url.username || url.password) ||
    hasInvalidPort ||
    url.hostname.endsWith(".") ||
    isPrivateHostname(url.hostname) ||
    isForbiddenProviderSurfaceHostname(url.hostname) ||
    hasSensitivePublicUrlState(url)
  ) {
    throw new Error("Official site URL is not a safe public HTTP address");
  }
  return url;
}

function isPrivateHostname(hostname: string) {
  const normalized = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (
    !normalized.includes(".") ||
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    normalized.endsWith(".lan") ||
    normalized.endsWith(".home") ||
    normalized.endsWith(".corp") ||
    normalized === "::1" ||
    (normalized.includes(":") &&
      (normalized.startsWith("fc") ||
        normalized.startsWith("fd") ||
        normalized.startsWith("fe80:"))) ||
    /^\d+$|^0x[\da-f]+$/i.test(normalized)
  ) {
    return true;
  }
  const ipv4 = normalized.split(".").map(Number);
  if (ipv4.length !== 4 || ipv4.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [first, second] = ipv4;
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    first >= 224
  );
}

function hasSensitivePublicUrlState(url: URL, nestingDepth = 0) {
  for (const [key, value] of url.searchParams) {
    const decodedKey = decodePublicUrlComponent(key);
    const decodedValue = decodePublicUrlComponent(value);
    if (
      !decodedKey ||
      decodedValue === null ||
      isSensitivePublicUrlKey(decodedKey) ||
      isContextualSensitivePublicUrlParameter(decodedKey, decodedValue, url) ||
      isOpaquePublicCredentialValue(decodedValue) ||
      hasUnsafeNestedPublicUrl(decodedValue, url, nestingDepth, decodedKey)
    ) {
      return true;
    }
  }
  const decodedPath = decodePublicUrlPath(url.pathname);
  if (!decodedPath) {
    return true;
  }
  const pathSegments = decodedPath
    .split(/[/;=]+/u)
    .map((segment) => segment.trim())
    .filter(Boolean);
  const decodedHash = decodePublicUrlComponent(url.hash.slice(1));
  if (decodedHash === null) {
    return true;
  }
  if (hasSensitivePublicFragmentState(decodedHash, url, nestingDepth)) {
    return true;
  }
  const hashSegments = decodedHash
    .split(/[/;=?&]+/u)
    .map((segment) => segment.trim())
    .filter(Boolean);
  return (
    pathSegments.some(isForbiddenPublicPathSegment) ||
    hasForbiddenAdjacentPublicPathSegments(pathSegments) ||
    hasRestrictedPublicBookingPathSegments(pathSegments) ||
    pathSegments.some(
      (segment, index) =>
        (isOpaquePublicCredentialValue(segment) ||
          isOpaquePublicRedirectPathSegment(pathSegments, index)) &&
        !isAllowedPublicOpaquePathSegment(pathSegments, index)
    ) ||
    hashSegments.some(isForbiddenPublicPathSegment) ||
    hasForbiddenAdjacentPublicPathSegments(hashSegments) ||
    hasRestrictedPublicBookingPathSegments(hashSegments) ||
    hashSegments.some(
      (segment, index) =>
        (isOpaquePublicCredentialValue(segment) ||
          isOpaquePublicRedirectPathSegment(hashSegments, index)) &&
        !isAllowedPublicOpaquePathSegment(hashSegments, index)
    )
  );
}

function hasForbiddenAdjacentPublicPathSegments(segments: string[]) {
  return segments.some((segment, index) => {
    if (index === 0) {
      return false;
    }
    const adjacent = `${segments[index - 1] ?? ""}${segment}`
      .replace(/[^a-z0-9]/gi, "")
      .toLowerCase();
    return isForbiddenCompactPublicSecurityRoute(adjacent);
  });
}

function hasRestrictedPublicBookingPathSegments(segments: string[]) {
  const normalized = segments.map((segment) =>
    segment
      .replace(/\.(?:aspx?|php\d?|s?html?|xhtml|jspx?|cfm|cgi|do|action)$/i, "")
      .replace(/[^a-z0-9]/gi, "")
      .toLowerCase()
  );
  return normalized.some((segment, index) => {
    if (
      !/^(?:admins?|staff|members?|customers?|users?|clients?|partners?|employees?|secure|accounts?|myaccount|portal)(?:v?\d+)?$/.test(
        segment
      )
    ) {
      return false;
    }
    const tailSegments = normalized.slice(index + 1);
    return (
      tailSegments.join("").includes("teetime") ||
      tailSegments.some((tailSegment) =>
        /^(?:book|booking|reserve|reservation|schedule|checkout|cart|portal|dashboard|account)$/.test(
          tailSegment
        )
      )
    );
  });
}

function hasSensitivePublicFragmentState(value: string, parentUrl: URL, nestingDepth: number) {
  const fragment = value.replace(/^\/+/, "");
  const queryLike = fragment.includes("?") ? fragment.slice(fragment.indexOf("?") + 1) : fragment;
  if (!queryLike.includes("=")) {
    return false;
  }
  return queryLike.split("&").some((part) => {
    const separator = part.indexOf("=");
    if (separator < 1) {
      return false;
    }
    const key = decodePublicUrlComponent(part.slice(0, separator));
    const valuePart = decodePublicUrlComponent(part.slice(separator + 1));
    return (
      !key ||
      valuePart === null ||
      isSensitivePublicUrlKey(key) ||
      isContextualSensitivePublicUrlParameter(key, valuePart, parentUrl) ||
      isOpaquePublicCredentialValue(valuePart) ||
      hasUnsafeNestedPublicUrl(valuePart, parentUrl, nestingDepth, key)
    );
  });
}

function hasUnsafeNestedPublicUrl(
  value: string,
  parentUrl: URL,
  nestingDepth: number,
  parameterKey?: string
) {
  const trimmed = value.trim();
  if (
    nestingDepth >= 2 ||
    !(
      /^(?:https?:\/\/|\/\/|\/|\.\.?(?:\/|$))/i.test(trimmed) ||
      /^[^?#\s]+\/[^\s]*$/.test(trimmed) ||
      (parameterKey && isNavigationPublicUrlKey(parameterKey))
    )
  ) {
    return false;
  }
  try {
    const nested = new URL(trimmed, parentUrl);
    const hasInvalidPort = Boolean(
      nested.port &&
      !(
        (nested.protocol === "http:" && nested.port === "80") ||
        (nested.protocol === "https:" && nested.port === "443")
      )
    );
    return (
      !["http:", "https:"].includes(nested.protocol) ||
      Boolean(nested.username || nested.password) ||
      hasInvalidPort ||
      nested.hostname.endsWith(".") ||
      isPrivateHostname(nested.hostname) ||
      isForbiddenProviderSurfaceHostname(nested.hostname) ||
      hasSensitivePublicUrlState(nested, nestingDepth + 1)
    );
  } catch {
    return true;
  }
}

function isNavigationPublicUrlKey(value: string) {
  const normalized = value
    .normalize("NFKC")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
  return /^(?:url|uri|(?:next|continue|destination|dest|goto|return|redirect|success|cancel|callback|forward|target|relay)(?:to|url|uri|path|location|destination)?)$/.test(
    normalized
  );
}

function decodePublicUrlComponent(value: string) {
  let decoded = value;
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const next = decodeURIComponent(decoded);
      if (next === decoded) {
        return decoded;
      }
      decoded = next;
    }
    return /%[0-9a-f]{2}/i.test(decoded) ? null : decoded;
  } catch {
    return null;
  }
}

const decodePublicUrlPath = decodePublicUrlComponent;

function isForbiddenPublicPathSegment(value: string) {
  const normalized = value.replace(/[^a-z0-9]/gi, "").toLowerCase();
  const tokens = getPublicSecurityTokens(value);
  const hasStrongSensitiveToken = tokens.some((token) =>
    /^(?:accounts?|myaccount|useraccount|memberaccount|customeraccount|login|signin|signup|logout|register|registration|session|jsessionid|signed|signature|token|auth\d*|authentication|authorize|authorization|oauth\d*|openid|oidc|sso\d*|saml|assertion|relaystate|ticket|credential|password|passwordless|secret|consent|mfa|2fa|webauthn|captcha|recaptcha|turnstile|queue|queueit|waitingroom|verify|verification|magiclink|invite|invitation|checkout)$/i.test(
      token
    )
  );
  const hasSensitiveFlowPair =
    tokens.some((token) => /^(?:payment|pay|cart|purchase|order|challenge)$/i.test(token)) &&
    tokens.some((token) =>
      /^(?:callback|redirect|flow|session|step|start|confirm|confirmation|verify|verification|response|request|status|page|wait|waiting|progress|acs|connect|provider|gateway|settings|reset|recover|recovery|forgot|checkout|booking|reservation)$/i.test(
        token
      )
    );
  const hasAccountSurfacePair =
    tokens.some((token) => /^(?:admin|staff|member|customer|user)$/i.test(token)) &&
    tokens.some((token) =>
      /^(?:account|dashboard|portal|profile|settings|login|signin)$/i.test(token)
    );
  const hasIdentityRecoveryPair =
    tokens.some((token) =>
      /^(?:forgot|reset|recover|recovery|confirm|confirmation|verify|verification)$/i.test(token)
    ) && tokens.some((token) => /^(?:username|email|password|account)$/i.test(token));
  return (
    hasStrongSensitiveToken ||
    hasSensitiveFlowPair ||
    hasAccountSurfacePair ||
    hasIdentityRecoveryPair ||
    isForbiddenCompactPublicSecurityRoute(normalized) ||
    /^(?:checkout|securecheckout|payment|pay|cart|shoppingcart|purchase|order|myaccount|useraccount|memberaccount|customeraccount|account|accountlogin|accountsignin|accountsignup|accountportal|memberportal|customerportal|login|userlogin|memberlogin|customerlogin|loginredirect|signin|signup|logout|register|registration|createaccount|session|jsessionid|signed|signature|token|auth|authentication|authcallback|auth0|oauth\d*|oauthcallback|authorize|authorization|openid|oidc|sso|ssologin|saml|assertion|relaystate|ticket|credential|password|passwordless|resetpassword|passwordreset|secret|consent|mfa|2fa|webauthn|captcha|recaptcha|captchachallenge|turnstile|queue|queueit|waitingroom|challenge|challengeplatform|verify|verification|verifyemail|emailverification|magiclink|invite|invitation)$/.test(
      normalized
    ) ||
    /^(?:(?:forgot|reset|recover|recovery)(?:my)?(?:password|account)(?:confirm|confirmation)?|(?:password|account)(?:forgot|reset|recover|recovery|settings)(?:confirm|confirmation)?|(?:login|signin|auth|oauth\d*|oidc|sso)(?:callback|redirect|oidc|sso|oauth\d*)|(?:callback|redirect)(?:login|signin|auth|oauth\d*|oidc|sso)|(?:checkout|payment|captcha|recaptcha|queue|challenge)(?:session|flow|status|page|wait|waiting|redirect|response|confirm|confirmation|verify|verification|v\d+))$/.test(
      normalized
    )
  );
}

function isForbiddenCompactPublicSecurityRoute(normalized: string) {
  return (
    normalized.includes("login") ||
    /^(?:(?:admin|staff|member|customer|user|client|partner|employee|regional|secure)?(?:signon|logon))[a-z0-9]*$/.test(
      normalized
    ) ||
    /^(?:saml|openid|oidc|oauth\d*|adfs|identity|idp|mfa|2fa|webauthn|captcha|recaptcha|hcaptcha|funcaptcha|turnstile|queue|queueit|waitingroom|checkout|authorize|authorization|authentication|signin|signup|logout|register|registration|password|session|token|magiclink|invite|invitation|verify|verification|wresult)[a-z0-9]*$/.test(
      normalized
    ) ||
    /^auth\d*(?:callback|redirect|flow|session|step|start|confirm|confirmation|verify|verification|response|request|status|challenge|login|signin|provider|gateway|server|service|proxy)[a-z0-9]*$/.test(
      normalized
    ) ||
    /^auth(?:n|z|enticate|entication|orize|orization)[a-z0-9]*$/.test(normalized) ||
    /^(?:accounts?|myaccount|useraccount|memberaccount|customeraccount|clientaccount|partneraccount|employeeaccount|regionalaccount)(?:(?:login|signin|signup|portal|dashboard|profile|settings|callback|redirect|recovery|recover|reset|management|manage)[a-z0-9]*)?$/.test(
      normalized
    ) ||
    /^(?:login\d*|(?:admin|staff|member|customer|user|secure|portal|prod|tenant)login\d*)(?:callback|redirect|flow|session|step|start|portal|dashboard|secure|provider|gateway|us|eu|prod|dev|stage|staging|\d*)?$/.test(
      normalized
    ) ||
    /^(?:admin|staff|member|customer|user)(?:account|dashboard|portal|profile|settings|login|signin)[a-z0-9]*$/.test(
      normalized
    ) ||
    /^(?:members?|admin|staff|customer|user|client|partner|employee|regional|secure)(?:center|centre|booking|portal|dashboard|profile|settings|account)[a-z0-9]*$/.test(
      normalized
    ) ||
    /^(?:forgot|reset|recover|recovery|confirm|confirmation|verify|verification)(?:username|email|password|account)[a-z0-9]*$/.test(
      normalized
    ) ||
    /^(?:email|username)(?:verify|verification|confirm|confirmation|reset|recovery)[a-z0-9]*$/.test(
      normalized
    ) ||
    /^billing(?:portal|account|history|settings|payment|invoices?|details?)?$/.test(normalized) ||
    /^payment[a-z0-9]*$/.test(normalized) ||
    /^(?:credentials?|signature|signed(?:url)?|assertion|relaystate|consent|jsessionid|authcode|nonce|jwt|bearer)[a-z0-9]*$/.test(
      normalized
    ) ||
    /^(?:token|secret|ticket)[a-z0-9]*$/.test(normalized) ||
    /^(?:access|refresh|id|api|client|service|login|auth)(?:token|key|secret|ticket)[a-z0-9]*$/.test(
      normalized
    ) ||
    /^(?:pay(?:portal|account|method|ment)?|basket|shoppingbag|placeorder|completepurchase|orderhistory|purchasehistory|transactionhistory)$/.test(
      normalized
    ) ||
    /^(?:order|cart)(?:review|summary|confirm|confirmation|checkout|payment|billing)[a-z0-9]*$/.test(
      normalized
    ) ||
    /^(?:booking|reservation|cart)(?:payment|checkout)[a-z0-9]*$/.test(normalized) ||
    /^(?:payment|pay|cart|purchase|order|challenge)(?:callback|redirect|flow|session|step|start|confirm|confirmation|verify|verification|response|request|status|page|wait|waiting|progress|checkout)[a-z0-9]*$/.test(
      normalized
    )
  );
}

function getPublicSecurityTokens(value: string) {
  return value
    .normalize("NFKC")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function isSensitivePublicUrlKey(value: string) {
  const normalized = value
    .normalize("NFKC")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
  return (
    /^(?:token|secret|nonce|jwt|ticket|loginticket|serviceticket|authorization|signature|signed|sig|credential|password|expires?|expiry|expiration|assertion|relaystate|saml(?:response|art)?|oauth(?:token|code|state|verifier)?|authcode|verificationcode|session(?:id|token|key|state)?|clientid|responsetype|redirecturi|granttype|scope|codechallenge|codeverifier|(?:access|auth|id|api|client)(?:token|key|secret))$/.test(
      normalized
    ) ||
    /^(?:saml|oauth|openid|oidc|auth|authentication|login)[a-z0-9]*$/.test(normalized) ||
    /^(?:sigalg|openidmode|openidreturnto|openidclaimedid|openididentity|openidrealm|openidassochandle|openidresponse(?:nonce)?|samlrequest|oauthnonce|oauthcallback)$/.test(
      normalized
    ) ||
    /^(?:prompt|codechallengemethod|responsemode|wresult|wctx|wreply|wtrealm|wa)$/.test(
      normalized
    ) ||
    /^(?:csrf|csrftoken|xcsrftoken|csrfmiddlewaretoken|xsrf|xsrftoken|formkey|requestverificationtoken|antiforgerytoken|anticsrftoken|authenticitytoken|verificationtoken|checkoutsessionid|paymentintent|orderid|transactionid|invoiceid|cartid)$/.test(
      normalized
    ) ||
    /(?:password|credential|signature|authorization|assertion|relaystate)/.test(normalized)
  );
}

function isContextualSensitivePublicUrlParameter(key: string, value: string, url: URL) {
  const normalizedKey = key
    .normalize("NFKC")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
  if (!/^(?:code|state|key)$/.test(normalizedKey)) {
    return false;
  }
  const hasAuthenticationContext = `${url.hostname}/${url.pathname}`
    .split(/[./_-]+/u)
    .map((segment) => segment.replace(/[^a-z0-9]/gi, "").toLowerCase())
    .some((segment) =>
      /^(?:callback(?:v?\d+)?|(?:auth(?:entication|orization|enticate|orize|n|z)?|oauth\d*|oidc|openid|saml|sso|signin|login)(?:callback(?:v?\d+)?)?)$/.test(
        segment
      )
    );
  const hasSensitiveCompanion = [...url.searchParams.keys()].some((candidate) => {
    const normalizedCandidate = candidate
      .normalize("NFKC")
      .replace(/[^a-z0-9]/gi, "")
      .toLowerCase();
    return ( normalizedCandidate !== normalizedKey && isSensitivePublicUrlKey(candidate)
      );
  });
  const hasSecretShapedValue =
    /(?:^|[^a-z0-9])(?:private|secret|token|credential|signature|session|nonce|ticket|auth)(?:[^a-z0-9]|$)/i.test(
      value
    );
  return ( hasAuthenticationContext || hasSensitiveCompanion || hasSecretShapedValue
  );
}

function isOpaquePublicCredentialValue(value: string) {
  return (
    /^(?:sk|pk|rk)_(?:test|live)_[A-Za-z0-9_-]{12,}$/i.test(value) ||
    /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/.test(value) ||
    /^[A-Za-z0-9+/_-]{16,}={1,2}$/.test(value) ||
    (/^[A-Za-z0-9]{19,}$/.test(value) && /[A-Za-z]/.test(value) && /\d/.test(value)) ||
    (/^[A-Za-z]{19,}$/.test(value) && /[a-z]/.test(value) && /[A-Z]/.test(value))
  );
}

function isAllowedPublicOpaquePathSegment(segments: string[], index: number) {
  return (
    /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.test(
      segments[index] ?? ""
    ) && /^(?:programs?|courses?)$/i.test(segments[index - 1] ?? "")
  );
}

function isOpaquePublicRedirectPathSegment(segments: string[], index: number) {
  return (
    /^(?:go|r|redirect|link|magic|invite|token)$/i.test(segments[index - 1] ?? "") &&
    /^[A-Za-z0-9_-]{16,}$/.test(segments[index] ?? "")
  );
}

function isForbiddenProviderSurfaceHostname(hostname: string) {
  const normalized = hostname.toLowerCase().replace(/\.+$/u, "");
  const hasForbiddenLabel = normalized.split(".").some((label) => {
    const compact = label.replace(/[^a-z0-9]/gi, "").toLowerCase();
    const tokens = getPublicSecurityTokens(label);
    return (
      isForbiddenCompactPublicSecurityRoute(compact) ||
      /^(?:(?:secure|portal|customer|member|user|prod|tenant)?(?:accounts?|myaccount|login|signin|auth\d*|authentication|authorize|sso\d*|oauth\d*|oidc|idp|identity|checkout|queue|captcha|challenge|verify|register|registration)(?:secure|portal|gateway|provider|login)?|(?:accounts?|myaccount|login|signin|auth\d*|authentication|authorize|sso\d*|oauth\d*|oidc|idp|identity|checkout|queue|captcha|challenge|verify|register|registration)(?:secure|portal|gateway|provider))$/.test(
        compact
      ) ||
      tokens.some((token) =>
        /^(?:accounts?|myaccount|login\d*|signin|auth\d*|authentication|authorization|authorize|sso\d*|oauth\d*|openid|oidc|saml|adfs|idp|identity|identityserver|checkout|queue|queueit|waitingroom|captcha|recaptcha|hcaptcha|funcaptcha|turnstile|mfa|2fa|webauthn|verify|verification|register|registration)$/i.test(
          token
        )
      ) ||
      /^(?:(?:admin|staff|member|customer|user|secure|portal|prod|tenant)?(?:login\d*|accounts?|myaccount|auth\d*|authentication|authorization|authorize|sso\d*|oauth\d*|openid|oidc|saml|adfs|idp|identity(?:server|provider)?|checkout|queue|queueit|waitingroom|captcha|recaptcha|hcaptcha|funcaptcha|turnstile|challenge|mfa|2fa|webauthn|verify|verification|register|registration)(?:us|eu|prod|dev|stage|staging|secure|portal|gateway|provider|server|callback|redirect|flow|session|step|start|connect|progress|challenge|platform|dashboard|settings|acs|authnrequest|request|response|confirm|confirmation|verification|verify|\d*)?)$/.test(
        compact
      ) ||
      /^(?:admin|staff|member|customer|user)(?:account|dashboard|portal|profile|settings|login|signin)[a-z0-9]*$/.test(
        compact
      ) ||
      /^(?:arkose|arkoselabs|okta|onelogin|cloudflareaccess)$/.test(compact)
    );
  });
  return (
    hasForbiddenLabel ||
    normalized === "queue-it.net" ||
    normalized.endsWith(".queue-it.net") ||
    normalized === "challenges.cloudflare.com" ||
    normalized === "hcaptcha.com" ||
    normalized.endsWith(".hcaptcha.com") ||
    normalized === "funcaptcha.com" ||
    normalized.endsWith(".funcaptcha.com") ||
    normalized === "arkoselabs.com" ||
    normalized.endsWith(".arkoselabs.com") ||
    normalized === "auth0.com" ||
    normalized.endsWith(".auth0.com") ||
    normalized === "okta.com" ||
    normalized.endsWith(".okta.com") ||
    normalized === "onelogin.com" ||
    normalized.endsWith(".onelogin.com") ||
    normalized === "cloudflareaccess.com" ||
    normalized.endsWith(".cloudflareaccess.com")
  );
}

function isWaitingRoomRedirectHostname(hostname: string) {
  return hostname.toLowerCase().split(".").some((label) =>
    label.replace(/[^a-z0-9]/gu, "") === "waitingroom"
  );
}

function resolveHttpUrl(value: string | undefined, baseUrl: string) {
  const normalized = value?.trim();
  if (
    !normalized ||
    normalized.startsWith("#") ||
    normalized.startsWith("mailto:") ||
    normalized.startsWith("tel:") ||
    normalized.includes("\\") ||
    /(?:%22|<%|%3c%25)/i.test(normalized)
  ) {
    return null;
  }
  try {
    const resolved = new URL(normalized, baseUrl).toString();
    if (/(?:%22|%3c%25)/i.test(resolved)) {
      return null;
    }
    return parseSafePublicUrl(resolved).toString();
  } catch {
    return null;
  }
}

function resolveEvidenceOnlyOfficialBookingAccountUrl(
  value: string | undefined,
  label: string,
  officialPageUrl: string
) {
  const normalized = value?.trim();
  if (
    !normalized ||
    normalized.startsWith("#") ||
    normalized.startsWith("mailto:") ||
    normalized.startsWith("tel:") ||
    normalized.includes("\\") ||
    /(?:%22|<%|%3c%25)/iu.test(normalized)
  ) {
    return null;
  }
  try {
    const url = new URL(normalized, officialPageUrl).toString();
    return isEvidenceOnlyOfficialBookingAccountLink(
      { url, label },
      officialPageUrl
    )
      ? url
      : null;
  } catch {
    return null;
  }
}

function buildFailedDiscovery(input: {
  courseId: string;
  sourceUrl: string;
  detectedPlatform: string;
  message: string;
  learnedFrom?: "official-site-waiting-room-redirect";
}): BrowserDiscovery {
  const detectedPlatform = [
    "FOREUP",
    "GOLFNOW",
    "TEEITUP",
    "CHRONOGOLF",
    "CLUB_CADDIE",
    "CUSTOM"
  ].includes(input.detectedPlatform)
    ? (input.detectedPlatform as BrowserDiscovery["detectedPlatform"])
    : "UNKNOWN";
  return {
    courseId: input.courseId,
    status: "FAILED",
    detectedPlatform,
    sourceUrl: input.sourceUrl,
    confidence: 0,
    evidence: {
      observedUrls: [input.sourceUrl],
      visibleText: input.message.slice(0, 500),
      learnedFrom: input.learnedFrom ?? "official-site-fetch-failed"
    }
  };
}

function decodeWidgetConfig(value: string) {
  try {
    return Buffer.from(value, "base64").toString("utf8").slice(0, 8_000);
  } catch {
    return "";
  }
}

function findStrictModernCpsUrl(values: Array<string | undefined>) {
  for (const value of values) {
    const safeValue = value ? readSafePublicUrl(value) : null;
    if (!safeValue) {
      continue;
    }
    const url = new URL(safeValue);
    if (
      url.protocol === "https:" &&
      /^[a-z0-9](?:[a-z0-9-]{0,62})\.cps\.golf$/iu.test(url.hostname) &&
      url.hostname.toLowerCase() !== "sc.cps.golf" &&
      (url.pathname === "/" ||
        /\/(?:onlineresweb|onlineres\/onlineapi)(?:\/|$)/iu.test(url.pathname))
    ) {
      return url.toString();
    }
  }
  return undefined;
}

function classifyLegacyProphetFollowupFailure(
  providerUrl: string,
  error: unknown
): LegacyProphetFollowupOutcome {
  if (error instanceof LegacyProphetCookielessSessionRedirectError) {
    return { providerUrl, outcome: "NO_MODERN_CPS_TENANT" };
  }
  if (error instanceof OfficialSiteHttpError) {
    const modernCpsUrl = findStrictModernCpsUrl([error.finalUrl]);
    return {
      providerUrl,
      outcome:
        error.status === 401 || error.status === 403
          ? "HTTP_ACCESS"
          : error.status >= 500
            ? "HTTP_5XX"
            : "HTTP_ERROR",
      status: error.status,
      ...(modernCpsUrl ? { modernCpsUrl } : {})
    };
  }
  if (error instanceof Error && /(?:abort|timeout)/iu.test(`${error.name} ${error.message}`)) {
    return { providerUrl, outcome: "TIMEOUT" };
  }
  return { providerUrl, outcome: "FETCH_FAILED" };
}

function uniqueLegacyProphetConfigurations(values: LegacyProphetConfiguration[]) {
  const seen = new Set<string>();
  const exactConfigurations = values.filter((configuration) => {
    const key = [
      normalizeSourceKey(configuration.providerUrl),
      normalizeCourseLinkName(configuration.courseName),
      [...configuration.courseIds].sort((left, right) => left - right).join(",")
    ].join("\u0000");
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
  const widgetRoots = new Set(
    exactConfigurations
      .filter((configuration) => configuration.sourceKind === "WIDGET")
      .map((configuration) => normalizeSourceKey(configuration.providerUrl))
  );
  return exactConfigurations.filter(
    (configuration) =>
      configuration.sourceKind === "WIDGET" ||
      !widgetRoots.has(normalizeSourceKey(configuration.providerUrl))
  );
}

function extractLegacyProphetWidgetBookingCandidates(configs: string[], courseName?: string) {
  if (!courseName) {
    return [];
  }
  const candidates: CollectedLinkCandidate[] = [];
  for (const config of configs) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(config);
    } catch {
      continue;
    }
    if (
      !isPlainRecord(parsed) ||
      parsed.newBookingEngine !== false ||
      typeof parsed.baseURL !== "string" ||
      !Array.isArray(parsed.locations) ||
      parsed.locations.length === 0 ||
      parsed.locations.length > 20
    ) {
      continue;
    }
    const matchingLocations = parsed.locations.filter((location) => {
      if (
        !isPlainRecord(location) ||
        typeof location.name !== "string" ||
        location.name.length > 160 ||
        typeof location.courseId !== "string" ||
        !/^[1-9]\d{0,9}$/u.test(location.courseId)
      ) {
        return false;
      }
      return haveCompatibleCourseNames(location.name, courseName);
    });
    if (matchingLocations.length !== 1) {
      continue;
    }
    const url = getSafeLegacyProphetWidgetRoot(parsed.baseURL);
    if (url) {
      const matchingLocation = matchingLocations[0];
      candidates.push({
        url,
        label: `Book tee times at ${courseName}`,
        targetScopedRedirect: true,
        legacyProphetConfiguration: {
          providerUrl: url,
          courseName: matchingLocation.name,
          courseIds: [Number(matchingLocation.courseId)],
          sourceKind: "WIDGET"
        }
      });
    }
  }
  return uniqueLinkCandidates(candidates);
}

function annotateDirectLegacyProphetBookingLinks(input: {
  candidates: CollectedLinkCandidate[];
  decodedHtml: string;
  visibleText: string;
  courseName?: string;
}) {
  const courseName = input.courseName?.trim();
  if (
    !courseName ||
    !doesLegacyProphetPageMarkupIdentifyCourse(input.decodedHtml, courseName) ||
    !hasDirectLegacyProphetTeeTimeContext(input.visibleText)
  ) {
    return input.candidates;
  }

  return input.candidates.map((candidate) => {
    const providerUrl = getSafeLegacyProphetWidgetRoot(candidate.url);
    if (
      !providerUrl ||
      !isDirectLegacyProphetBookingLabel(candidate.label) ||
      !doesLegacyProphetRootIdentifyCourse(providerUrl, courseName)
    ) {
      return candidate;
    }
    return {
      ...candidate,
      url: providerUrl,
      label: `Book tee times at ${courseName}`,
      targetScopedRedirect: true,
      legacyProphetConfiguration: {
        providerUrl,
        courseName,
        courseIds: [],
        sourceKind: "OFFICIAL_LINK" as const
      }
    };
  });
}

function hasTargetScopedDirectLegacyProphetLink(candidates: CollectedLinkCandidate[]) {
  return candidates.some(
    (candidate) => candidate.legacyProphetConfiguration?.sourceKind === "OFFICIAL_LINK"
  );
}

function doesLegacyProphetPageMarkupIdentifyCourse(html: string, courseName: string) {
  const targetKey = normalizeLegacyProphetCourseKey(courseName);
  if (targetKey.length < 5) {
    return false;
  }
  return [
    ...html.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/giu),
    ...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/giu)
  ]
    .map((match) => normalizeLegacyProphetCourseKey(stripHtml(decodeHtmlEntities(match[1] ?? ""))))
    .some((identityKey) => identityKey.length >= 5 && identityKey === targetKey);
}

function hasDirectLegacyProphetTeeTimeContext(visibleText: string) {
  return (
    /\b(?:book|reserve)\s+(?:a\s+)?tee\s*times?\b/iu.test(visibleText) ||
    /\btee\s*times?\b[\s\S]{0,180}\b(?:book(?:ed|ing)?\s+online|online\s+booking)\b/iu.test(
      visibleText
    ) ||
    /\bbook\s+online\s+tee\s*times?\b/iu.test(visibleText)
  );
}

function isDirectLegacyProphetBookingLabel(label: string) {
  return /^(?:book(?:\s+(?:a|your))?\s+)?(?:online\s+)?tee\s*times?$|^book\s+online(?:\s+tee\s*times?)?$|^reserve(?:\s+(?:a|your))?\s+tee\s*times?$/iu.test(
    label.replace(/\s+/gu, " ").trim()
  );
}

function doesLegacyProphetRootIdentifyCourse(providerUrl: string, courseName: string) {
  const segment = new URL(providerUrl).pathname.split("/").filter(Boolean)[0];
  const providerKey = normalizeLegacyProphetCourseKey(segment.replace(/v\d+$/iu, ""));
  const courseKey = normalizeLegacyProphetCourseKey(courseName);
  return Boolean(providerKey.length >= 5 && courseKey.length >= 5 && providerKey === courseKey);
}

function normalizeLegacyProphetCourseKey(value: string) {
  return value
    .normalize("NFKD")
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLocaleLowerCase("en-US")
    .split(/[^a-z0-9]+/gu)
    .filter(
      (token) =>
        token &&
        !["club", "cc", "course", "country", "gc", "golf", "municipal", "park", "the"].includes(
          token
        )
    )
    .join("");
}

function isLegacyProphetCookielessSessionRedirect(sourceUrl: string, redirectUrl: URL) {
  const decodedPath = decodePublicUrlPath(redirectUrl.pathname);
  return Boolean(
    getSafeLegacyProphetWidgetRoot(sourceUrl) &&
    redirectUrl.protocol === "https:" &&
    redirectUrl.hostname.toLowerCase() === "secure.east.prophetservices.com" &&
    !redirectUrl.username &&
    !redirectUrl.password &&
    !redirectUrl.port &&
    decodedPath &&
    /^\/\(S\([^/]{8,512}\)\)(?:\/|$)/iu.test(decodedPath)
  );
}

function getSafeLegacyProphetWidgetRoot(value: string) {
  try {
    const url = new URL(value);
    const segments = url.pathname.split("/").filter(Boolean);
    const isTenantRoot = segments.length === 1;
    const isExactLegacySearchLanding = Boolean(
      segments.length === 3 &&
      segments[1]?.toLocaleLowerCase("en-US") === "home" &&
      segments[2]?.toLocaleLowerCase("en-US") === "nindex"
    );
    if (
      url.protocol !== "https:" ||
      url.hostname.toLowerCase() !== "secure.east.prophetservices.com" ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash ||
      (!isTenantRoot && !isExactLegacySearchLanding) ||
      !/^[a-z0-9][a-z0-9_-]{0,79}$/iu.test(segments[0]) ||
      /(?:account|auth|captcha|checkout|login|queue|session|webstore)/iu.test(segments[0])
    ) {
      return null;
    }
    url.pathname = `/${segments[0]}`;
    return url.toString();
  } catch {
    return null;
  }
}

function decodeHtmlEntities(value: string) {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (entity, hexadecimal, decimal) => {
      const codePoint = Number.parseInt(hexadecimal ?? decimal, hexadecimal ? 16 : 10);
      if (!Number.isSafeInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
        return entity;
      }
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return entity;
      }
    });
}

function decodeEmbeddedContent(value: string) {
  return value
    .replace(/\\u003c/gi, "<")
    .replace(/\\u003e/gi, ">")
    .replace(/\\u003a/gi, ":")
    .replace(/\\u002f/gi, "/")
    .replace(/\\u0026/gi, "&")
    .replaceAll("\\/", "/")
    .replaceAll('\\"', '"');
}

function stripHtml(value: string) {
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripHtmlPreservingBlockBoundaries(value: string) {
  return value
    .replace(/<\/(?:td|th)>\s*<(?:td|th)\b[^>]*>/gi, " ")
    .replace(
      /<\/?(?:address|article|aside|blockquote|br|dd|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|hr|li|main|ol|p|section|table|tbody|td|tfoot|th|thead|tr|ul)\b[^>]*>/gi,
      "\n"
    )
    .replace(/<[^>]*>/g, " ")
    .split(/\n+/u)
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function normalizeSourceKey(value: string) {
  const url = new URL(value);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (isTrackingQueryParameter(key)) {
      url.searchParams.delete(key);
    }
  }
  url.searchParams.sort();
  return url.toString();
}

function isTrackingQueryParameter(key: string) {
  return isProviderTrackingQueryParameter(key);
}

function uniqueStrings(values: Array<string | undefined>) {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

function uniqueLinkCandidates<T extends { url: string; label: string }>(values: T[]) {
  const seen = new Set<string>();
  return values.filter((candidate) => {
    const key = `${candidate.url}\u0000${candidate.label}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
