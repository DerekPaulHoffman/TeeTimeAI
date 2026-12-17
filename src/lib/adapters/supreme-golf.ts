import { z } from "zod";

import type { TeeTimeSlot } from "@/lib/tee-times/matching";

import { fetchWithProviderTimeout, providerHttpError } from "./fetch-with-timeout";

const SUPREME_GOLF_HOST = "sgnavigator.app";
const SUPREME_GOLF_BOOKING_PATH =
  /^\/portal\/([a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?)\/book(?:\/([1-9]\d{0,9}))?\/?$/i;
const MAX_HTML_BYTES = 512 * 1024;

export type SupremeGolfMetadata = {
  provider: "SUPREME_GOLF";
  bookingBaseUrl: string;
};

export type SupremeGolfTeeSheetResult = {
  slots: TeeTimeSlot[];
  targetDateStatus: "OPEN" | "UNKNOWN";
  bookingWindowEvidence: null;
};

export function isSupremeGolfMetadata(value: unknown): value is SupremeGolfMetadata {
  if (!value || typeof value !== "object") {
    return false;
  }
  const metadata = value as Partial<SupremeGolfMetadata>;
  if (
    metadata.provider !== "SUPREME_GOLF" ||
    typeof metadata.bookingBaseUrl !== "string"
  ) {
    return false;
  }
  try {
    const url = new URL(metadata.bookingBaseUrl);
    return Boolean(
      url.protocol === "https:" &&
      url.hostname === SUPREME_GOLF_HOST &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search &&
      !url.hash &&
      SUPREME_GOLF_BOOKING_PATH.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export async function fetchSupremeGolfTeeSheet(
  input: {
    courseId: string;
    date: Date;
    players: number;
    metadata: SupremeGolfMetadata;
  },
  fetchImpl: typeof fetch = fetch
): Promise<SupremeGolfTeeSheetResult> {
  const metadataUrl = new URL(input.metadata.bookingBaseUrl);
  const metadataMatch = SUPREME_GOLF_BOOKING_PATH.exec(metadataUrl.pathname);
  if (!metadataMatch || !isSupremeGolfMetadata(input.metadata)) {
    throw new Error("Supreme Golf metadata did not include a valid booking route");
  }

  let routeId: string | null = metadataMatch[2] ?? null;
  if (!routeId) {
    const landing = await fetchHtml(metadataUrl, "Supreme Golf booking page", fetchImpl, metadataMatch[1]);
    routeId = landing.routeId ?? findCourseRouteId(landing.html, metadataMatch[1]);
  }
  if (!routeId) {
    throw new Error("Supreme Golf booking page did not include a public course route");
  }

  const targetDate = input.date.toISOString().slice(0, 10);
  const datedUrl = new URL(
    `/portal/${metadataMatch[1]}/book/${routeId}`,
    metadataUrl.origin
  );
  const resolvedBookingUrl = datedUrl.toString();
  datedUrl.searchParams.set("day", targetDate);
  const { html } = await fetchHtml(datedUrl, "Supreme Golf tee times", fetchImpl);
  const { slots, hasTeeTimeCards } = parseSlots(html, {
    slug: metadataMatch[1],
    courseId: input.courseId,
    players: input.players,
    routeId,
    targetDate,
    bookingUrl: resolvedBookingUrl,
    evidenceUrl: datedUrl.toString()
  });

  return {
    slots,
    targetDateStatus: hasTeeTimeCards && /<[a-z][^>]*\bdata-testid=["']portal-book-grid["']/i.test(html)
      ? "OPEN"
      : "UNKNOWN",
    bookingWindowEvidence: null
  };
}

async function fetchHtml(
  url: URL,
  label: string,
  fetchImpl: typeof fetch,
  landingSlug?: string
) {
  const response = await fetchWithProviderTimeout(
    url,
    {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "TeeTimeSpot/1.0 (+https://teetimespot.com)"
      },
      redirect: landingSlug ? "manual" : "error"
    },
    fetchImpl
  );
  // Some landing pages redirect directly to a numbered tee sheet. Extract
  // only the number and always construct the dated URL ourselves.
  const location = response.headers.get("location");
  if (landingSlug && location && [301, 302, 303, 307, 308].includes(response.status)) {
    const target = new URL(location, url);
    const match = SUPREME_GOLF_BOOKING_PATH.exec(target.pathname);
    // Ignore the default day. The caller supplies the golfer's requested date.
    const defaultDay = !target.search || /^\?day=\d{4}-\d{2}-\d{2}$/.test(target.search);
    if (target.origin === url.origin && !target.username && !target.password && defaultDay && !target.hash &&
      match?.[1] === landingSlug && match[2] && Number(match[2]) <= 2_147_483_647) {
      return { html: "", routeId: match[2] };
    }
    throw new Error("Supreme Golf booking page redirected outside the requested course");
  }
  if (!response.ok) {
    throw providerHttpError(label, response);
  }
  const html = await response.text();
  if (html.length > MAX_HTML_BYTES) {
    throw new Error(`${label} exceeded the response size limit`);
  }
  return { html, routeId: null };
}

function findCourseRouteId(html: string, slug: string) {
  const escapedSlug = slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const routeId = new RegExp(
    `(?:\\\\u002F|/)portal(?:\\\\u002F|/)${escapedSlug}(?:\\\\u002F|/)book(?:\\\\u002F|/)([1-9]\\d{0,9})(?=[?\"'\\\\]|<)`,
    "i"
  ).exec(html)?.[1];
  return routeId && Number(routeId) <= 2_147_483_647 ? routeId : null;
}

const publishedSlot = z.object({
  time: z.string(),
  available: z.literal(true),
  blocked: z.literal(false),
  spotsRemaining: z.number().int().positive(),
  minPlayers: z.number().int().positive(),
  maxPlayers: z.number().int().positive()
});

// "Players left" states capacity, not the minimum group size. Read only the
// signed-out page's matching tee sheet. Never execute the streamed scripts.
function publishedLimits(html: string, input: { slug: string; routeId: string; targetDate: string }) {
  const chunks: string[] = [];
  for (const match of html.matchAll(/<script\b[^>]*>self\.__next_f\.push\((\[1,[^\n]*?\])\)<\/script>/g)) {
    try {
      const chunk: unknown = JSON.parse(match[1]);
      if (Array.isArray(chunk) && typeof chunk[1] === "string") chunks.push(chunk[1]);
    } catch {
      return null;
    }
  }
  const lines = chunks.join("").split("\n").filter(line => line.includes('"initialSlots":'));
  if (lines.length !== 1) return null;
  try {
    const row: unknown = JSON.parse(lines[0].slice(lines[0].indexOf(":") + 1));
    const sheet = Array.isArray(row) && row[3];
    if (sheet?.courseSlug !== input.slug || sheet.urlTeeSheetId !== Number(input.routeId) ||
      sheet.selectedDay !== input.targetDate || !Array.isArray(sheet.initialSlots)) return null;
    const limits = new Map<string, z.infer<typeof publishedSlot>>();
    for (const slot of sheet.initialSlots) {
      const valid = publishedSlot.safeParse(slot);
      if (!valid.success) continue;
      if (limits.has(valid.data.time)) return null;
      limits.set(valid.data.time, valid.data);
    }
    return limits;
  } catch {
    return null;
  }
}

function parseSlots(
  html: string,
  input: {
    slug: string;
    courseId: string;
    players: number;
    routeId: string;
    targetDate: string;
    bookingUrl: string;
    evidenceUrl: string;
  }
) {
  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  const cards = [
    ...markup.matchAll(
      /<button\b[^>]*data-testid=["']portal-book-tee-time-card-([^"']*)["'][^>]*>([\s\S]*?)<\/button>/gi
    )
  ];
  const hasGrid = /\bdata-testid=["']portal-book-grid["']/i.test(markup);
  const limits = hasGrid && /\bplayers?\s+left\b/i.test(markup) ? publishedLimits(html, input) : null;
  const slots = cards.flatMap((card): TeeTimeSlot[] => {
    const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(card[1]) ? card[1] : null;
    const text = stripHtml(card[2]);
    const playerRange = /\b(\d+)\s*-\s*(\d+)\s+players?\b/i.exec(text);
    const remaining = /\b(\d+)\s+players?\s+left\b/i.exec(text);
    const limit = time && remaining ? limits?.get(time) : null;
    const openingTag = card[0].slice(0, card[0].indexOf(">") + 1);
    const disabled = /\s(?:disabled(?=[\s=>])|aria-disabled=["']true["'])/i.test(openingTag);
    if (remaining && (!limit || limit.spotsRemaining !== Number(remaining[1]) || disabled)) {
      throw new Error("Supreme Golf remaining capacity did not match the dated tee sheet");
    }
    const minimumPlayers = limit ? limit.minPlayers : Number(playerRange?.[1]);
    const maximumPlayers = limit ? Math.min(limit.maxPlayers, limit.spotsRemaining) : Number(playerRange?.[2]);
    if (!time || !Number.isSafeInteger(minimumPlayers) || !Number.isSafeInteger(maximumPlayers) ||
      minimumPlayers < 1 || maximumPlayers < minimumPlayers) {
      throw new Error("Supreme Golf booking grid contained an unverified tee-time card");
    }
    if (input.players < minimumPlayers || input.players > maximumPlayers) return [];
    const price = /\$\s*(\d{1,4})(?:\.(\d{2}))?/.exec(text);
    return [{
      sourceId: `supreme-golf-${input.routeId}-${time.replace(":", "")}`,
      courseId: input.courseId,
      startsAt: `${input.targetDate}T${time}`,
      availableSpots: maximumPlayers,
      bookingUrl: input.bookingUrl,
      ...(price
        ? { priceCents: Number(price[1]) * 100 + Number(price[2] ?? "0") }
        : {}),
      bookableHoleCounts: [],
      evidenceUrl: input.evidenceUrl
    }];
  });
  return { slots, hasTeeTimeCards: cards.length > 0 };
}

function stripHtml(value: string) {
  return value
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}
