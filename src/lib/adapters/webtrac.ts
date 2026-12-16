import type { BookingWindowEvidence } from "@/lib/courses/booking-window";
import type { TeeTimeSlot } from "@/lib/tee-times/matching";
import { parse, type DefaultTreeAdapterMap } from "parse5";

import { fetchWithProviderTimeout, providerHttpError } from "./fetch-with-timeout";

const WEBTRAC_SEARCH_PATH =
  /^\/(?:[a-z0-9_-]+\/)?webtrac\/web\/search\.html$/i;

export type WebTracMetadata = {
  provider: "WEBTRAC";
  bookingBaseUrl: string;
  courseCode?: string;
  bookingWindowDaysAhead?: number;
  bookingWindowEvidenceUrl?: string;
};

export type WebTracTeeSheetResult = {
  slots: TeeTimeSlot[];
  targetDateStatus: "OPEN" | "UNKNOWN";
  bookingWindowEvidence: BookingWindowEvidence | null;
};

export function isWebTracMetadata(value: unknown): value is WebTracMetadata {
  if (!value || typeof value !== "object") {
    return false;
  }
  const metadata = value as Partial<WebTracMetadata>;
  if (
    metadata.provider !== "WEBTRAC" ||
    typeof metadata.bookingBaseUrl !== "string" ||
    (metadata.courseCode !== undefined &&
      (typeof metadata.courseCode !== "string" ||
        !/^[a-z0-9_-]{1,24}$/i.test(metadata.courseCode))) ||
    (metadata.bookingWindowDaysAhead !== undefined &&
      (!Number.isInteger(metadata.bookingWindowDaysAhead) ||
        metadata.bookingWindowDaysAhead < 0 ||
        metadata.bookingWindowDaysAhead > 31))
  ) {
    return false;
  }

  try {
    const url = new URL(metadata.bookingBaseUrl);
    const isNavyWebTrac =
      url.hostname === "navyaims.com" || url.hostname.endsWith(".navyaims.com");
    const isMyVsCloudWebTrac =
      url.hostname === "myvscloud.com" || url.hostname.endsWith(".myvscloud.com");
    const secondaryCode = url.searchParams.get("secondarycode") ?? undefined;
    const allowedQueryKeys = new Set([
      "interfaceparameter",
      "module",
      "secondarycode"
    ]);
    return (
      url.protocol === "https:" &&
      (isNavyWebTrac || isMyVsCloudWebTrac) &&
      WEBTRAC_SEARCH_PATH.test(url.pathname) &&
      url.searchParams.get("module")?.toUpperCase() === "GR" &&
      secondaryCode === metadata.courseCode &&
      (!isNavyWebTrac || Boolean(metadata.courseCode)) &&
      [...url.searchParams.entries()].every(([key, entry]) => {
        const normalizedKey = key.toLowerCase();
        if (!allowedQueryKeys.has(normalizedKey)) {
          return false;
        }
        if (normalizedKey === "interfaceparameter") {
          return entry.toLowerCase() === "webtrac_se";
        }
        return /^[a-z0-9_-]{1,24}$/i.test(entry);
      })
    );
  } catch {
    return false;
  }
}

export async function fetchWebTracTeeSheet(
  input: {
    courseId: string;
    date: Date;
    players: number;
    metadata: WebTracMetadata;
    discoverBookingWindow?: boolean;
  },
  fetchImpl: typeof fetch = fetch
): Promise<WebTracTeeSheetResult> {
  const url = buildSearchUrl(input.metadata, input.date, input.players);
  const response = await fetchWithProviderTimeout(url, {
    headers: {
      Accept: "text/html,application/xhtml+xml",
      "User-Agent": "TeeTimeSpot/1.0 (+https://teetimespot.com)"
    },
    redirect: "error"
  }, fetchImpl);
  if (!response.ok) {
    throw providerHttpError("WebTrac tee times", response);
  }

  const html = await response.text();
  const { slots, hasTeeTimeRows } = parseWebTracSlots(html, input, url);
  const bookingWindowEvidence =
    input.discoverBookingWindow && input.metadata.bookingWindowDaysAhead !== undefined
      ? {
          daysAhead: input.metadata.bookingWindowDaysAhead,
          releaseTimeLocal: null,
          source: "OFFICIAL_BOOKING_PAGE" as const,
          confidence: 0.9,
          evidenceUrl:
            input.metadata.bookingWindowEvidenceUrl ?? input.metadata.bookingBaseUrl
        }
      : null;

  return {
    slots,
    targetDateStatus: (hasTeeTimeRows && /Tee Time Search Results/i.test(html)) ||
      (!hasTeeTimeRows && confirmsEmptySearch(html, new URL(url))) ? "OPEN" : "UNKNOWN",
    bookingWindowEvidence
  };
}

function confirmsEmptySearch(html: string, requested: URL) {
  if (html.length > 512_000 || !requested.searchParams.get("secondarycode") ||
      !html.includes("</html>") || /GRFMIDList=|Open Slots|captcha|access denied/iu.test(html)) return false;
  type Element = DefaultTreeAdapterMap["element"];
  const attr = (el: Element, key: string) => el.attrs.find(a => a.name === key)?.value;
  const fields = new Map<string, Element>();
  const nodes: DefaultTreeAdapterMap["node"][] = [parse(html)];
  while (nodes.length) {
    const node = nodes.pop()!;
    if ("tagName" in node) {
      const id = attr(node, "id");
      if (id && ["module", "secondarycode", "numberofplayers", "begindate", "grwebsearch_noresultsmessage"].includes(id)) {
        if (fields.has(id)) return false;
        fields.set(id, node);
      }
      if (attr(node, "hidden") !== undefined || attr(node, "aria-hidden") === "true" ||
          /display\s*:\s*none|visibility\s*:\s*hidden/iu.test(attr(node, "style") ?? "")) continue;
    }
    if ("childNodes" in node) nodes.push(...node.childNodes);
  }
  for (const key of ["module", "secondarycode", "numberofplayers", "begindate"]) {
    const field = fields.get(key);
    if (!field || attr(field, "name") !== key) return false;
    const selected = field.childNodes.filter((n): n is Element =>
      "tagName" in n && n.tagName === "option" && attr(n, "selected") !== undefined);
    const value = field.tagName === "input" ? attr(field, "value") :
      field.tagName === "select" && selected.length === 1 ? attr(selected[0], "value") : null;
    if (value !== requested.searchParams.get(key)) return false;
  }
  const message = fields.get("grwebsearch_noresultsmessage");
  const paragraph = message?.childNodes[0];
  if (message?.tagName !== "div" || message.childNodes.length !== 1 || !paragraph ||
      !("tagName" in paragraph) || paragraph.tagName !== "p" || paragraph.childNodes.length !== 1 ||
      message.attrs.some(a => ["hidden", "aria-hidden", "style"].includes(a.name))) return false;
  const text = paragraph.childNodes[0];
  return "value" in text && text.value === "Your search did not return any matching results. Please try changing some of your filter settings and search again.";
}

function buildSearchUrl(metadata: WebTracMetadata, date: Date, players: number) {
  const url = new URL(metadata.bookingBaseUrl);
  const targetDate = date.toISOString().slice(0, 10);
  const [year, month, day] = targetDate.split("-");
  url.searchParams.set("Action", "Start");
  url.searchParams.set("begindate", `${month}/${day}/${year}`);
  url.searchParams.set("begintime", "07:00 am");
  url.searchParams.set("display", "Detail");
  url.searchParams.set("grwebsearch_buttonsearch", "yes");
  url.searchParams.set("module", "GR");
  url.searchParams.set("numberofplayers", String(Math.max(1, Math.min(5, players))));
  url.searchParams.set("page", "1");
  url.searchParams.set("search", "yes");
  if (metadata.courseCode) {
    url.searchParams.set("secondarycode", metadata.courseCode);
  } else {
    url.searchParams.delete("secondarycode");
  }
  return url.toString();
}

function parseWebTracSlots(
  html: string,
  input: { courseId: string; date: Date; players: number; metadata: WebTracMetadata },
  evidenceUrl: string
) {
  const targetDate = input.date.toISOString().slice(0, 10);
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
    .map(row => row[1])
    .filter(row => /GRFMIDList=|<td\b[^>]*\bdata-title=["']Open Slots["']/i.test(row));
  const slots = rows.flatMap(
    (rowHtml): TeeTimeSlot[] => {
      const providerId = /GRFMIDList=(\d+)/i.exec(rowHtml)?.[1];
      const time = cellText(rowHtml, "Time");
      const date = cellText(rowHtml, "Date");
      const openSlotsText = cellText(rowHtml, "Open Slots");
      const openSlots = Number(openSlotsText);
      const holesText = cellText(rowHtml, "Holes");
      const startsAt = parseLocalDateTime(date, time);
      const holes = /\b9\b/.test(holesText) ? 9 : /\b18\b/.test(holesText) ? 18 : undefined;
      if (!startsAt || startsAt.slice(0, 10) !== targetDate || !/^\d+$/u.test(openSlotsText) || !Number.isSafeInteger(openSlots)) {
        throw new Error("WebTrac search returned an unverified tee-time row");
      }
      if (openSlots < input.players) return [];
      if (!providerId) throw new Error("WebTrac search returned an unverified tee-time row");
      return [{
        sourceId: `webtrac-${input.metadata.courseCode ?? "default"}-${providerId}`,
        courseId: input.courseId,
        startsAt,
        availableSpots: openSlots,
        bookingUrl: input.metadata.bookingBaseUrl,
        holes,
        bookableHoleCounts: holes ? [holes] : [],
        evidenceUrl
      }];
    }
  );
  return { slots, hasTeeTimeRows: rows.length > 0 };
}

function cellText(rowHtml: string, title: string) {
  const escapedTitle = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(
    `<td\\b[^>]*data-title=["']${escapedTitle}["'][^>]*>([\\s\\S]*?)<\\/td>`,
    "i"
  ).exec(rowHtml);
  return decodeHtml(match?.[1]?.replace(/<[^>]+>/g, " ") ?? "").replace(/\s+/g, " ").trim();
}

function parseLocalDateTime(date: string, time: string) {
  const dateMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date);
  const timeMatch = /^(0?[1-9]|1[0-2]):([0-5]\d)\s*(am|pm)$/i.exec(time);
  if (!dateMatch || !timeMatch) {
    return null;
  }
  let hour = Number(timeMatch[1]) % 12;
  if (timeMatch[3].toLowerCase() === "pm") {
    hour += 12;
  }
  return `${dateMatch[3]}-${dateMatch[1].padStart(2, "0")}-${dateMatch[2].padStart(2, "0")}T${String(hour).padStart(2, "0")}:${timeMatch[2]}`;
}

function decodeHtml(value: string) {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}
