import type { TeeTimeSlot } from "@/lib/tee-times/matching";
import { parseTeeItUpV2PublicSource } from "./teeitup-public-source";

import { fetchWithProviderTimeout, providerHttpError } from "./fetch-with-timeout";
import { readPublicInventory } from "./public-inventory";
import {
  getBookingWindowFromEvidence,
  parseBookingReleaseMessage,
  type BookingWindowEvidence
} from "@/lib/courses/booking-window";

const TEEITUP_API_BASE_URL = "https://phx-api-be-east-1b.kenna.io";

export type TeeItUpMetadata = {
  aliases: string[];
  bookingBaseUrl: string;
  facilityIds?: number[];
  // Preserve a verified public directory mapping across later checks.
  // Never derive an alternate tenant by stripping a suffix from a URL.
  publicDirectory?: { alias: string; courseId: string };
};

type TeeItUpFacility = {
  isSimulator?: boolean;
  locality?: string;
  region?: string;
  country?: string;
  id?: number;
  courseId?: string;
  name?: string;
  timeZone?: string;
};

type TeeItUpRate = {
  _id?: number | string;
  allowedPlayers?: number[];
  holes?: number;
  greenFeeCart?: number;
};

type TeeItUpApiSlot = {
  courseId?: string;
  teetime?: string;
  rates?: TeeItUpRate[];
};

type TeeItUpApiDay = {
  teetimes?: TeeItUpApiSlot[];
  courseId?: string;
  message?: string;
};

export type TeeItUpTeeSheetResult = {
  slots: TeeTimeSlot[];
  /** Raw inventory for one confirmed municipal course and date, before party filtering. */
  municipalTimesListed?: boolean;
  targetDateStatus: "OPEN" | "NOT_OPEN" | "UNKNOWN";
  bookingWindowEvidence: BookingWindowEvidence | null;
};

export function isTeeItUpMetadata(value: unknown): value is TeeItUpMetadata {
  if (!value || typeof value !== "object") {
    return false;
  }

  const metadata = value as Partial<TeeItUpMetadata>;
  const aliases = metadata.aliases;
  const hasValidAliases =
    Array.isArray(aliases) &&
    aliases.length > 0 &&
    aliases.every(
      (alias) =>
        typeof alias === "string" &&
        /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(alias)
    ) &&
    new Set(aliases.map((alias) => alias.toLocaleLowerCase("en-US"))).size ===
      aliases.length;
  if (!hasValidAliases || typeof metadata.bookingBaseUrl !== "string") {
    return false;
  }

  const bookingUrl = parseCanonicalTeeItUpBookingUrl(
    metadata.bookingBaseUrl
  );
  // A V2 tenant URL names one observed alias; never synthesize sibling tenants.
  if (parseTeeItUpV2PublicSource(metadata.bookingBaseUrl) && aliases.length !== 1) return false;
  if (
    !bookingUrl ||
    !aliases.some(
      (alias) =>
        alias.toLocaleLowerCase("en-US") ===
        bookingUrl.alias.toLocaleLowerCase("en-US")
    )
  ) {
    return false;
  }

  if (metadata.publicDirectory !== undefined) {
    const directory = metadata.publicDirectory;
    if (!directory || typeof directory.alias !== "string" ||
        !/^[a-z0-9](?:[a-z0-9-]{0,54}[a-z0-9])?$/u.test(directory.alias) ||
        typeof directory.courseId !== "string" || !/^[a-f0-9]{24}$/u.test(directory.courseId) ||
        aliases.length !== 1 || (aliases[0] !== directory.alias + "-public" &&
          !(aliases[0]==="city-of-omaha" && directory.alias===aliases[0] &&
            metadata.bookingBaseUrl==="https://city-of-omaha.book.teeitup.com/?course="+bookingUrl.facilityId)) ||
        !bookingUrl.facilityId || parseTeeItUpV2PublicSource(metadata.bookingBaseUrl)) return false;
  }

  if (metadata.facilityIds === undefined) {
    return bookingUrl.facilityId === undefined;
  }

  if (
    !Array.isArray(metadata.facilityIds) ||
    metadata.facilityIds.length < 1 ||
    metadata.facilityIds.length > 20 ||
    metadata.facilityIds.some((facilityId) => !isPositiveSafeInteger(facilityId)) ||
    new Set(metadata.facilityIds).size !== metadata.facilityIds.length ||
    aliases.length !== 1
  ) {
    return false;
  }

  if (
    bookingUrl.alias.toLocaleLowerCase("en-US") !==
    aliases[0].toLocaleLowerCase("en-US")
  ) {
    return false;
  }

  return bookingUrl.facilityId === undefined
    ? metadata.facilityIds.length > 1
    : metadata.facilityIds.length === 1 &&
        bookingUrl.facilityId === metadata.facilityIds[0];
}

export async function fetchTeeItUpSlots(input: {
  courseId: string;
  date: Date;
  players?: number;
  timeZone?: string;
  metadata: TeeItUpMetadata;
}, fetchImpl: typeof fetch = fetch): Promise<TeeTimeSlot[]> {
  return (await fetchTeeItUpTeeSheet(input, fetchImpl)).slots;
}

export async function fetchTeeItUpTeeSheet(input: {
  courseId: string;
  date: Date;
  players?: number;
  timeZone?: string;
  metadata: TeeItUpMetadata;
}, fetchImpl: typeof fetch = fetch, resolvedPublicApiAlias?: string): Promise<TeeItUpTeeSheetResult> {
  if (!isTeeItUpMetadata(input.metadata)) {
    throw new Error("TeeItUp metadata is invalid or ambiguously scoped");
  }
  if (resolvedPublicApiAlias !== undefined && (input.metadata.aliases.length !== 1 ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(resolvedPublicApiAlias))) throw new Error("TeeItUp public configuration alias is invalid");
  if (input.players !== undefined && (!Number.isInteger(input.players) || input.players < 1 || input.players > 100)) {
    throw new Error("TeeItUp player count is invalid");
  }

  const slots: TeeTimeSlot[] = [];
  let observedPublicTargetDate = false;
  let incompleteAvailability = false;
  let bookingWindowEvidence: BookingWindowEvidence | null = null;
  const targetDate = formatDate(input.date);
  const directory = input.metadata.publicDirectory;
  const municipal = directory?.alias==="city-of-omaha" && input.metadata.aliases[0]===directory.alias;
  let municipalTimesListed: boolean | undefined;
  const read:typeof fetch=municipal
    ? (url,init)=>fetchImpl(url,{...init,credentials:"omit",redirect:"error",cache:"no-store"})
    : fetchImpl;
  if (directory && resolvedPublicApiAlias !== undefined && resolvedPublicApiAlias !== directory.alias) {
    throw new Error("TeeItUp public directory conflicts with the verified source");
  }

  for (const alias of input.metadata.aliases) {
    const aliasBookingBaseUrl = getAliasBookingBaseUrl(alias, input.metadata);
    const facilityResolution = await fetchFacilities(
      alias,
      aliasBookingBaseUrl,
      input.timeZone ?? "America/New_York", read, resolvedPublicApiAlias ?? directory?.alias
    );
    const discoveredFacilities = facilityResolution.facilities;
    const facilities = input.metadata.facilityIds
      ? discoveredFacilities.filter(
          (facility) =>
            typeof facility.id === "number" &&
            input.metadata.facilityIds?.includes(facility.id)
        )
      : discoveredFacilities;
    if (!input.metadata.facilityIds && facilities.length !== 1) {
      throw new Error(
        "TeeItUp returned an ambiguous facility set for an unscoped booking alias"
      );
    }
    if (
      input.metadata.facilityIds &&
      facilities.length !== input.metadata.facilityIds.length
    ) {
      throw new Error(
        "TeeItUp did not return the selected facility set for the scoped booking link"
      );
    }
    if (!facilities.every((facility) => isPositiveSafeInteger(facility.id))) {
      throw new Error("TeeItUp returned an invalid facility identifier");
    }
    if (directory && (!input.timeZone || facilities.length !== 1 || facilities[0].courseId !== directory.courseId ||
        (municipal && (input.timeZone!=="America/Chicago" || facilities[0].isSimulator!==false ||
          facilities[0].locality!=="Omaha" || facilities[0].region!=="NE" || facilities[0].country!=="US")) ||
        facilities[0].timeZone !== input.timeZone ||
        discoveredFacilities.filter(facility => facility.courseId === directory.courseId).length !== 1)) {
      throw new Error("TeeItUp public directory no longer matches the selected course");
    }

    const facilityIds = facilities
      .map((facility) => facility.id)
      .filter((id): id is number => isPositiveSafeInteger(id));

    const daySlots = await fetchFacilitySlots(
      facilityResolution.apiAlias,
      input.date,
      facilityIds,
      aliasBookingBaseUrl, read, alias
    );
    if(municipal && (daySlots.length!==1 || daySlots[0]?.courseId!==directory.courseId ||
        !Array.isArray(daySlots[0].teetimes) || daySlots[0].teetimes.some(slot=>slot?.courseId!==directory.courseId)))
      throw Error("TeeItUp municipal inventory does not match the verified course");
    if (municipal) municipalTimesListed = daySlots[0].teetimes!.length > 0;
    const facilityByCourseId = new Map(
      facilities
        .filter((facility) => facility.courseId)
        .map((facility) => [facility.courseId as string, facility])
    );

    for (const day of daySlots) {
      if (!day || typeof day !== "object" || Array.isArray(day) ||
        (day.courseId !== undefined && typeof day.courseId !== "string")) {
        incompleteAvailability = true;
        continue;
      }
      if (day.courseId) resolveResponseFacility(day.courseId, facilities, facilityByCourseId);
      if (day.message) {
        const facility = resolveResponseFacility(
          day.courseId,
          facilities,
          facilityByCourseId
        );
        if (!facility) {
          throw new Error(
            "TeeItUp returned booking-window evidence without an unambiguous facility"
          );
        }
        const evidence = parseBookingReleaseMessage({
          message: day.message,
          targetDate: input.date,
          timeZone:
            facility.timeZone ?? input.timeZone ?? "America/New_York",
          evidenceUrl: buildTeeTimesUrl(input.date, facilityIds).toString()
        });
        bookingWindowEvidence = pickEarlierBookingWindow(
          input.date,
          facility.timeZone ?? input.timeZone ?? "America/New_York",
          bookingWindowEvidence,
          evidence
        );
        if (!evidence) incompleteAvailability = true;
      }

      if (!Array.isArray(day.teetimes)) {
        incompleteAvailability = true;
        continue;
      }
      if (!day.message && day.teetimes.length === 0 && day.courseId && facilityByCourseId.has(day.courseId)) {
        observedPublicTargetDate = true;
      }
      for (const slot of day.teetimes) {
        if (typeof slot?.teetime !== "string" || !/(?:Z|[+-]\d{2}:?\d{2})$/iu.test(slot.teetime) ||
          !Number.isFinite(Date.parse(slot.teetime))) {
          incompleteAvailability = true;
          continue;
        }

        // Allowed counts can be discrete (for example [3, 4]); the maximum
        // does not authorize a smaller party. Choose rates only after this test.
        const rawRates = Array.isArray(slot.rates) ? slot.rates : [];
        const validRates = rawRates.filter(rate => Array.isArray(rate?.allowedPlayers) &&
          rate.allowedPlayers.length > 0 && rate.allowedPlayers.every(players => Number.isInteger(players) && players > 0 && players <= 100));
        const facility = resolveResponseFacility(slot.courseId, facilities, facilityByCourseId);
        if (!facility?.id) {
          throw new Error("TeeItUp returned a tee time without an unambiguous selected facility");
        }
        const startsAt = toLocalDateTime(slot.teetime, facility.timeZone ?? input.timeZone ?? "America/New_York");
        if (!startsAt.startsWith(`${targetDate}T`)) {
          incompleteAvailability = true;
          continue;
        }
        if (!Array.isArray(slot.rates) || validRates.length !== rawRates.length) {
          incompleteAvailability = true;
        }
        if (validRates.length > 0) {
          observedPublicTargetDate = true;
        }
        const rates = input.players === undefined ? validRates : validRates.filter(rate => rate.allowedPlayers!.includes(input.players!));
        const rate = pickBestRate(rates);
        const availableSpots = getAvailableSpots(rates);
        if (availableSpots < 1) {
          continue;
        }

        slots.push({
          courseId: input.courseId,
          sourceId: `teeitup-${facility.id}-${slot.courseId ?? "course"}-${slot.teetime}`,
          startsAt,
          availableSpots,
          bookingUrl: withDateParam(aliasBookingBaseUrl, input.date),
          priceCents: rate?.greenFeeCart,
          holes: rate?.holes,
          priceOptions: getPriceOptions(rates),
          evidenceUrl: buildTeeTimesUrl(input.date, facilityIds).toString()
        });
      }
    }
  }

  const targetDateStatus=bookingWindowEvidence ? "NOT_OPEN" :
    !incompleteAvailability && observedPublicTargetDate ? "OPEN" : "UNKNOWN";
  return {
    // A city pause can accompany stale slot rows. Slot-only consumers
    // must not be able to use those rows after an initial verification.
    slots:municipal && targetDateStatus!=="OPEN" ? [] : slots,
    ...(targetDateStatus==="OPEN" && municipalTimesListed!==undefined ? {municipalTimesListed} : {}),
    targetDateStatus,
    bookingWindowEvidence
  };
}

function getAliasBookingBaseUrl(
  alias: string,
  metadata: TeeItUpMetadata
) {
  if (metadata.aliases.length === 1) {
    return metadata.bookingBaseUrl;
  }

  const bookingUrl = new URL(metadata.bookingBaseUrl);
  const domainMatch = bookingUrl.hostname.match(/\.book\.teeitup\.(golf|com)$/i);
  if (!domainMatch?.[1]) {
    throw new Error("TeeItUp booking domain is invalid");
  }

  return `https://${alias}.book.teeitup.${domainMatch[1].toLowerCase()}/`;
}

function resolveResponseFacility(
  courseId: string | undefined,
  facilities: TeeItUpFacility[],
  facilityByCourseId: Map<string, TeeItUpFacility>
) {
  if (courseId) {
    const facility = facilityByCourseId.get(courseId);
    if (!facility && facilities.length === 1 && !facilities[0]?.courseId) {
      return facilities[0];
    }
    if (!facility) {
      throw new Error(
        "TeeItUp returned a course outside the selected facility set"
      );
    }
    return facility;
  }

  return facilities.length === 1 ? facilities[0] : undefined;
}

function pickEarlierBookingWindow(
  targetDate: Date,
  timeZone: string,
  current: BookingWindowEvidence | null,
  candidate: BookingWindowEvidence | null
) {
  if (!candidate) {
    return current;
  }
  if (!current) {
    return candidate;
  }
  const currentWindow = getBookingWindowFromEvidence(targetDate, timeZone, current);
  const candidateWindow = getBookingWindowFromEvidence(targetDate, timeZone, candidate);
  return candidateWindow && currentWindow && candidateWindow.opensAt < currentWindow.opensAt
    ? candidate
    : current;
}

async function fetchFacilities(
  alias: string,
  bookingBaseUrl: string,
  timeZone: string, fetchImpl: typeof fetch, resolvedPublicApiAlias?: string
): Promise<{ apiAlias: string; facilities: TeeItUpFacility[] }> {
  const directoryAlias = resolvedPublicApiAlias ?? alias;
  const url = `${TEEITUP_API_BASE_URL}/alias/${directoryAlias}/facilities`;
  const response = await fetchWithProviderTimeout(url, {
    headers: teeItUpHeaders(directoryAlias, bookingBaseUrl, alias)
  }, fetchImpl);

  if (response.ok) {
    return {
      apiAlias: directoryAlias,
      facilities: (await response.json()) as TeeItUpFacility[]
    };
  }

  if (response.status !== 404 || resolvedPublicApiAlias !== undefined) {
    throw providerHttpError("TeeItUp facilities", response);
  }

  const configuration = await fetchBookingPageConfiguration(bookingBaseUrl, fetchImpl);
  if (!configuration) {
    throw providerHttpError("TeeItUp facilities", response);
  }

  return {
    apiAlias: configuration.apiAlias,
    facilities: configuration.facilityIds.map((id) => ({
      id,
      timeZone
    }))
  };
}

async function fetchFacilitySlots(
  alias: string,
  date: Date,
  facilityIds: number[],
  bookingBaseUrl: string, fetchImpl: typeof fetch, publicAlias = alias
) {
  const url = buildTeeTimesUrl(date, facilityIds);
  const payload = await readPublicInventory("TeeItUp tee times", url.toString(),
    teeItUpHeaders(alias, bookingBaseUrl, publicAlias), fetchImpl);
  if (!Array.isArray(payload)) throw new Error("TeeItUp returned an invalid response schema");
  return payload as TeeItUpApiDay[];
}

function buildTeeTimesUrl(date: Date, facilityIds: number[]) {
  const url = new URL(`${TEEITUP_API_BASE_URL}/v2/tee-times`);
  url.searchParams.set("date", formatDate(date));
  url.searchParams.set("facilityIds", facilityIds.join(","));
  url.searchParams.set("returnPromotedRates", "true");
  return url;
}

function teeItUpHeaders(alias: string, bookingBaseUrl: string, publicAlias = alias) {
  const bookingOrigin = getBookingOrigin(publicAlias, bookingBaseUrl);

  return {
    accept: "application/json",
    "x-be-alias": alias,
    origin: bookingOrigin,
    referer: `${bookingOrigin}/`
  };
}

async function fetchBookingPageConfiguration(bookingBaseUrl: string, fetchImpl: typeof fetch) {
  const bookingOrigin = new URL(bookingBaseUrl).origin;
  const response = await fetchWithProviderTimeout(bookingBaseUrl, {
    headers: {
      accept: "text/html,application/xhtml+xml;q=0.9"
    }
  }, fetchImpl);
  if (!response.ok || new URL(response.url || bookingBaseUrl).origin !== bookingOrigin) {
    return null;
  }

  return parseBookingPageConfiguration(await response.text());
}

function parseBookingPageConfiguration(html: string) {
  const normalized = html
    .replace(/&quot;/giu, '"')
    .replace(/\\+"/gu, '"');
  const facilityMatch = normalized.match(
    /"gnFacilityIds"\s*:\s*\[([^\]]*)\]/u
  );
  if (!facilityMatch || facilityMatch.index === undefined) {
    return null;
  }
  const facilityIds = [
    ...new Set(
      facilityMatch[1]
        .split(",")
        .map((value) => Number(value.trim()))
        .filter(isPositiveSafeInteger)
    )
  ];
  const aliasMatches = [
    ...normalized
      .slice(0, facilityMatch.index)
      .matchAll(/"alias"\s*:\s*"([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)"/giu)
  ];
  const apiAlias = aliasMatches.at(-1)?.[1];
  if (
    !apiAlias ||
    facilityIds.length < 1 ||
    facilityIds.length > 20
  ) {
    return null;
  }

  return { apiAlias, facilityIds };
}

function getBookingOrigin(alias: string, bookingBaseUrl: string) {
  const v2 = parseTeeItUpV2PublicSource(bookingBaseUrl);
  if (v2 && v2.alias.toLowerCase() === alias.toLowerCase()) return v2.origin;
  try {
    const bookingUrl = new URL(bookingBaseUrl);
    const domainMatch = bookingUrl.hostname.match(/\.book\.teeitup\.(golf|com)$/i);
    if (domainMatch?.[1]) {
      return bookingUrl.origin;
    }
  } catch {
    // Metadata validation only guarantees a string; keep the legacy provider origin as fallback.
  }

  return `https://${alias}.book.teeitup.golf`;
}

function pickBestRate(rates: TeeItUpRate[] = []) {
  return [...rates].sort((a, b) => (b.holes ?? 0) - (a.holes ?? 0))[0];
}

function getPriceOptions(rates: TeeItUpRate[] = []): NonNullable<TeeTimeSlot["priceOptions"]> {
  return rates.flatMap((rate) =>
    (rate.holes === 9 || rate.holes === 18) &&
    typeof rate.greenFeeCart === "number" &&
    Number.isInteger(rate.greenFeeCart) &&
    rate.greenFeeCart >= 0
      ? [{ holes: rate.holes as 9 | 18, priceCents: rate.greenFeeCart }]
      : []
  );
}

function getAvailableSpots(rates: TeeItUpRate[] = []) {
  return Math.max(0, ...rates.flatMap((rate) => rate.allowedPlayers ?? []));
}

function formatDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

function toLocalDateTime(isoTime: string, timeZone: string) {
  const date = new Date(isoTime);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const byType = new Map(parts.map((part) => [part.type, part.value]));

  return `${byType.get("year")}-${byType.get("month")}-${byType.get("day")}T${byType.get("hour")}:${byType.get("minute")}`;
}

function withDateParam(bookingBaseUrl: string, date: Date) {
  const url = new URL(bookingBaseUrl);
  url.searchParams.set("date", formatDate(date));
  return url.toString();
}

function parseCanonicalTeeItUpBookingUrl(value: string) {
  const v2 = parseTeeItUpV2PublicSource(value);
  if (v2) {
    if (v2.date !== undefined || v2.selectedIds && v2.selectedIds.length !== 1 || value !== v2.url) return null;
    return { alias: v2.alias, facilityId: v2.selectedIds?.[0] };
  }
  try {
    const url = new URL(value);
    const hostMatch = url.hostname.match(
      /^(.+)\.book\.teeitup\.(?:golf|com)$/i
    );
    const selectors = url.searchParams.getAll("course");
    const queryKeys = [...url.searchParams.keys()];
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      url.pathname !== "/" ||
      !hostMatch?.[1] ||
      (queryKeys.length > 0 &&
        (selectors.length !== 1 ||
          queryKeys.length !== 1 ||
          queryKeys[0] !== "course"))
    ) {
      return null;
    }
    if (selectors.length === 0) {
      const canonicalUrl = `https://${url.hostname}/`;
      return value === canonicalUrl
        ? { alias: hostMatch[1], facilityId: undefined }
        : null;
    }
    if (!/^[1-9]\d*$/.test(selectors[0])) {
      return null;
    }
    const facilityId = Number(selectors[0]);
    if (!isPositiveSafeInteger(facilityId)) {
      return null;
    }
    const canonicalUrl = new URL(`https://${url.hostname}/`);
    canonicalUrl.searchParams.set("course", String(facilityId));
    return value === canonicalUrl.toString()
      ? { alias: hostMatch[1], facilityId }
      : null;
  } catch {
    return null;
  }
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
