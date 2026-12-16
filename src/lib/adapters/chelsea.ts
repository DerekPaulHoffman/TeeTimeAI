import { parse, type DefaultTreeAdapterMap } from "parse5";

import type { BookingWindowEvidence } from "@/lib/courses/booking-window";
import { getBookingWindowFromEvidence } from "@/lib/courses/booking-window";
import type { TeeTimeSlot } from "@/lib/tee-times/matching";

import { providerHttpError, ReservationsPausedError } from "./fetch-with-timeout";

const CHELSEA_REQUEST_TIMEOUT_MS = 10_000;
const CHELSEA_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export type ChelseaMetadata = {
  provider: "CHELSEA";
  bookingBaseUrl: string;
  courseCode: number;
  courseLabel: string;
  publicBookingPath?: "/nonmember/code/Booking/booking1.aspx";
  publicMemberTypeCode?: string;
  bookingWindowDaysAhead?: number;
  bookingWindowEvidenceUrl?: string;
};

export type ChelseaTeeSheetResult = {
  slots: TeeTimeSlot[];
  targetDateStatus: "OPEN" | "NOT_OPEN" | "UNKNOWN";
  bookingWindowEvidence: BookingWindowEvidence | null;
};

type ChelseaPage = {
  html: string;
  url: string;
};

export function isChelseaMetadata(value: unknown): value is ChelseaMetadata {
  if (!value || typeof value !== "object") {
    return false;
  }

  const metadata = value as Partial<ChelseaMetadata>;
  return (
    metadata.provider === "CHELSEA" &&
    isChelseaPublicUrl(metadata.bookingBaseUrl) &&
    Number.isInteger(metadata.courseCode) &&
    (metadata.courseCode ?? 0) > 0 &&
    typeof metadata.courseLabel === "string" &&
    metadata.courseLabel.trim().length > 0 &&
    (metadata.publicBookingPath === undefined ||
      metadata.publicBookingPath === "/nonmember/code/Booking/booking1.aspx") &&
    (metadata.publicMemberTypeCode === undefined ||
      /^\d{2}$/.test(metadata.publicMemberTypeCode)) &&
    (metadata.bookingWindowDaysAhead === undefined ||
      (Number.isInteger(metadata.bookingWindowDaysAhead) &&
        metadata.bookingWindowDaysAhead >= 0 &&
        metadata.bookingWindowDaysAhead <= 90)) &&
    (metadata.bookingWindowEvidenceUrl === undefined ||
      isPublicHttpUrl(metadata.bookingWindowEvidenceUrl))
  );
}

export async function fetchChelseaTeeSheet(
  input: {
    courseId: string;
    date: Date;
    players: number;
    timeZone?: string;
    metadata: ChelseaMetadata;
  },
  fetchImpl: typeof fetch = fetch,
  now = new Date()
): Promise<ChelseaTeeSheetResult> {
  const targetDate = input.date.toISOString().slice(0, 10);
  const bookingWindowEvidence = getBookingWindowEvidence(input.metadata);
  if (bookingWindowEvidence) {
    const bookingWindow = getBookingWindowFromEvidence(
      input.date,
      input.timeZone ?? "America/New_York",
      bookingWindowEvidence
    );
    if (bookingWindow && bookingWindow.opensAt > now) {
      return {
        slots: [],
        targetDateStatus: "NOT_OPEN",
        bookingWindowEvidence
      };
    }
  }

  const bookingPageUrl = new URL(
    input.metadata.publicBookingPath ?? "/GPInprocess/code/Booking/booking1.aspx",
    input.metadata.bookingBaseUrl
  ).toString();
  const cookies = new Map<string, string>();
  let page = await requestChelseaPage(bookingPageUrl, undefined, cookies, fetchImpl);
  let confirmAdultDefault = false;
  if (input.metadata.publicMemberTypeCode) {
    const memberSelect = page.html.match(
      /<select[^>]+(?:id|name)=["']ddlMemberType["'][^>]*>([\s\S]*?)<\/select>/i
    )?.[1];
    const publicCode = memberSelect?.match(
      /<option[^>]+value=["'](\d{2})["'][^>]*>\s*General Public\s*<\/option>/i
    )?.[1];
    confirmAdultDefault = !publicCode && matchesPublicAdultDefaults(page.html, input.metadata);
    if (publicCode !== input.metadata.publicMemberTypeCode && !confirmAdultDefault) {
      throw new Error("Chelsea public member type is not corroborated by the current page");
    }
  }

  let dayButton = findTargetDayButton(page.html, targetDate);
  if (!dayButton) {
    const nextWeek = page.html.match(/<a\b[^>]*\bid=["']btnDowNextWeek["'][^>]*>/iu)?.[0];
    const useCalendarLink = nextWeek && decodeHtmlEntities(readTagAttribute(nextWeek, "href") ?? "") ===
      "javascript:__doPostBack('btnDowNextWeek','')";
    page = await postChelseaForm(
      page,
      {
        ...baseSearchFields(input.metadata, input.players, page.html),
        __EVENTTARGET: useCalendarLink ? "btnDowNextWeek" : "gaNextWeek",
        __EVENTARGUMENT: ""
      },
      cookies,
      fetchImpl
    );
    dayButton = findTargetDayButton(page.html, targetDate);
  }

  if (!dayButton) {
    throw chelseaSchemaError("Chelsea tee sheet did not show the requested date");
  }
  if (confirmAdultDefault && !matchesPublicAdultDefaults(page.html, input.metadata)) {
    throw chelseaSchemaError("Chelsea public defaults changed while finding a date");
  }

  page = await postChelseaForm(
    page,
    {
      ...baseSearchFields(input.metadata, input.players, page.html),
      [dayButton]: ""
    },
    cookies,
    fetchImpl
  );
  if (normalizeChelseaDate(readHiddenValue(page.html, "hdSelectedDate")) !== targetDate) {
    throw chelseaSchemaError("Chelsea tee sheet did not select the requested date");
  }

  const selectedDatePage = page.html;
  if (confirmAdultDefault && !matchesPublicAdultDefaults(selectedDatePage, input.metadata)) {
    throw chelseaSchemaError("Chelsea public defaults changed while selecting a date");
  }
  page = await postChelseaForm(
    page,
    {
      ...baseSearchFields(input.metadata, input.players, page.html),
      btnDisplayTimes: "GO >"
    },
    cookies,
    fetchImpl
  );
  const results = readChelseaResultEnvelope(page.html);
  const formatted = new Intl.DateTimeFormat("en-US", {
    weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC"
  }).format(input.date).replace(", ", " - ");
  const notice = readChelseaResultEnvelope(page.html, "lblCardVal")?.replace(/\s+/gu, " ");
  if (normalizeChelseaDate(readHiddenValue(page.html, "hdSelectedDate")) === targetDate &&
      !/garesultMainDiv|garesultReserveButton/iu.test(results ?? "") && (
        (!results && notice === '<font color="Red">' + formatted +
          ' is no longer available for bookings. Please select another date.</font>') ||
        (!results && /^<font color="Red">This date is not available for bookings\. Please call the Pro Shop at \(\d{3}\)\s?\d{3}-\d{4} for more information\.<\/font>$/u.test(notice ?? "")) ||
        (notice === '<font color="Red">This date is not available for bookings. Please see the Pro Shop for more information.</font>' &&
          results?.replace(/<[^>]+>/gu, "").trim() === "Tee Times for " + input.metadata.courseLabel + " Course on " + formatted)
      )) throw new ReservationsPausedError("Chelsea has closed this date for reservations");
  if (normalizeChelseaDate(readHiddenValue(page.html, "hdSelectedDate")) !== targetDate ||
    results === null || (results === "" && readChelseaResultEnvelope(selectedDatePage) === "")) {
    throw chelseaSchemaError("Chelsea tee sheet did not confirm results for the requested date");
  }

  const slots = parseChelseaSlots({
    html: results,
    targetDate,
    courseId: input.courseId,
    bookingUrl: input.metadata.bookingBaseUrl,
    evidenceUrl: bookingPageUrl,
    providerKey: new URL(input.metadata.bookingBaseUrl).hostname.split(".")[0],
    courseLabel: input.metadata.courseLabel
  });

  return {
    slots,
    targetDateStatus: "OPEN",
    bookingWindowEvidence
  };
}

// Some public calendars use a venue-prefixed nonresident adult rate instead
// of General Public. Confirm the provider's live selection on the public route.
function matchesPublicAdultDefaults(html: string, metadata: ChelseaMetadata) {
  if (metadata.publicBookingPath) return false;
  const values = new Map<string, { code: string; text: string }>();
  const pending: DefaultTreeAdapterMap["node"][] = [parse(html)];
  while (pending.length) {
    const node = pending.pop()!;
    if ("tagName" in node && node.tagName === "select") {
      const id = node.attrs.find(a => a.name === "id")?.value;
      if (id !== "ddlCourse1" && id !== "ddlMemberType") continue;
      if (values.has(id) || node.attrs.some(a => a.name === "disabled")) return false;
      const options = node.childNodes.filter((n): n is DefaultTreeAdapterMap["element"] =>
        "tagName" in n && n.tagName === "option");
      const selected = options.filter(n => n.attrs.some(a => a.name === "selected"));
      if (selected.length !== 1 || selected[0].attrs.some(a => a.name === "disabled" || a.name === "hidden")) return false;
      const code = selected[0].attrs.find(a => a.name === "value")?.value;
      if (!code || options.filter(n => n.attrs.some(a => a.name === "value" && a.value === code)).length !== 1) return false;
      const text = selected[0].childNodes.map(n => "value" in n ? n.value : "").join("").trim();
      values.set(id, { code, text });
    } else if ("childNodes" in node) pending.push(...node.childNodes);
  }
  const course = values.get("ddlCourse1");
  const type = values.get("ddlMemberType");
  return course?.code === String(metadata.courseCode) && course.text === metadata.courseLabel &&
    type?.code === metadata.publicMemberTypeCode && !!type &&
    /^(?:[A-Z]{2,4} )?NonResident Adult$/u.test(type.text);
}

function readChelseaResultEnvelope(html: string, id = "lblTimes"): string | null {
  const pending: DefaultTreeAdapterMap["node"][] = [parse(html, { sourceCodeLocationInfo: true })];
  let results: string | null = null;
  while (pending.length) {
    const node = pending.pop()!;
    if ("tagName" in node && node.attrs.some(attribute => attribute.name === "id" && attribute.value === id)) {
      const location = node.sourceCodeLocation;
      if (results !== null || node.tagName !== "span" || !location?.startTag || !location.endTag ||
        node.attrs.some(attribute => attribute.name === "hidden" || attribute.name === "aria-hidden" && attribute.value === "true" ||
          attribute.name === "style" && /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attribute.value))) return null;
      results = html.slice(location.startTag.endOffset, location.endTag.startOffset).trim();
    }
    if ("childNodes" in node) for (const child of node.childNodes) pending.push(child);
  }
  return results;
}

function getBookingWindowEvidence(metadata: ChelseaMetadata): BookingWindowEvidence | null {
  if (
    metadata.bookingWindowDaysAhead === undefined ||
    !metadata.bookingWindowEvidenceUrl
  ) {
    return null;
  }
  return {
    daysAhead: metadata.bookingWindowDaysAhead,
    releaseTimeLocal: null,
    source: "OFFICIAL_BOOKING_PAGE",
    confidence: 0.98,
    evidenceUrl: metadata.bookingWindowEvidenceUrl
  };
}

function baseSearchFields(metadata: ChelseaMetadata, players: number, html: string) {
  const values = (id: string) => {
    const select = html.match(new RegExp(
      `<select[^>]+(?:id|name)=["']${id}["'][^>]*>([\\s\\S]*?)<\\/select>`, "i"
    ))?.[1];
    return [...(select ?? "").matchAll(/<option[^>]+value=["'](\d{2}:\d{2})["']/gi)]
      .map((match) => match[1]).sort();
  };
  const starts = values("ddlTime");
  const ends = values("ddlTimeEnd");
  return {
    ddlCourse1: String(metadata.courseCode),
    ddlTime: starts[0] ?? "05:00",
    ddlTimeEnd: ends.at(-1) ?? "18:00",
    ddlQuantity: String(Math.min(4, Math.max(1, players))),
    ddlMemberType: metadata.publicMemberTypeCode ?? "05"
  };
}

async function postChelseaForm(
  page: ChelseaPage,
  fields: Record<string, string>,
  cookies: Map<string, string>,
  fetchImpl: typeof fetch
) {
  const form = new URLSearchParams({
    ...extractHiddenFields(page.html),
    ...fields
  });
  return requestChelseaPage(page.url, form, cookies, fetchImpl);
}

async function requestChelseaPage(
  url: string,
  body: URLSearchParams | undefined,
  cookies: Map<string, string>,
  fetchImpl: typeof fetch
): Promise<ChelseaPage> {
  const response = await fetchImpl(url, {
    method: body ? "POST" : "GET",
    headers: {
      Accept: "text/html,application/xhtml+xml;q=0.9",
      "User-Agent": "TeeTimeSpot/1.0 (+https://teetimespot.com)",
      ...(cookies.size > 0 ? { Cookie: serializeCookies(cookies) } : {}),
      ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {})
    },
    body,
    redirect: "follow",
    signal: AbortSignal.timeout(CHELSEA_REQUEST_TIMEOUT_MS)
  });
  updateCookies(cookies, response.headers);
  if (!response.ok) {
    throw providerHttpError("Chelsea tee sheet", response);
  }
  const contentLength = Number(response.headers.get("content-length") ?? 0);
  if (contentLength > CHELSEA_MAX_RESPONSE_BYTES) {
    throw new Error("Chelsea tee sheet response exceeded the size limit");
  }
  const html = await response.text();
  if (Buffer.byteLength(html, "utf8") > CHELSEA_MAX_RESPONSE_BYTES) {
    throw new Error("Chelsea tee sheet response exceeded the size limit");
  }
  return { html, url: response.url || url };
}

function extractHiddenFields(html: string) {
  const fields: Record<string, string> = {};
  for (const match of html.matchAll(/<input\b[^>]*\btype=["']hidden["'][^>]*>/gi)) {
    const name = readTagAttribute(match[0], "name");
    if (name) {
      fields[name] = decodeHtmlEntities(readTagAttribute(match[0], "value") ?? "");
    }
  }
  return fields;
}

function findTargetDayButton(html: string, targetDate: string) {
  const [, targetMonth, targetDay] = targetDate.split("-").map(Number);
  for (let index = 1; index <= 7; index += 1) {
    const monthText = html.match(
      new RegExp(`<span[^>]+id=["']lblDowMonth${index}["'][^>]*>([^<]+)<\\/span>`, "i")
    )?.[1];
    const dayText = html.match(
      new RegExp(`<span[^>]+id=["']lblDowDay${index}["'][^>]*>([^<]+)<\\/span>`, "i")
    )?.[1];
    if (monthNumber(monthText) === targetMonth && Number(dayText) === targetDay) {
      return `gaDOWButton${index}`;
    }
  }
  return null;
}

function parseChelseaSlots(input: {
  html: string;
  targetDate: string;
  courseId: string;
  bookingUrl: string;
  evidenceUrl: string;
  providerKey: string;
  courseLabel: string;
}) {
  const slots: TeeTimeSlot[] = [];
  const seen = new Set<string>();
  const rowCount = [...input.html.matchAll(/<div[^>]+class=["']garesultMainDiv["'][^>]*>/gi)].length;
  const slotPattern =
    /<div[^>]+class=["']garesultTime["'][^>]*>([^<]+)<\/div>[\s\S]*?<div[^>]+class=["']garesultCourseName["'][^>]*>([^<]+)[\s\S]*?<select[^>]+class=["']garesultPlayerSelect["'][^>]*>([\s\S]*?)<\/select>[\s\S]*?<img[^>]+(?:alt|title)=["']([^"']*Hole Time)["'][^>]*>[\s\S]*?<button([^>]*)>\s*Reserve\s*<\/button>/gi;
  for (const match of input.html.matchAll(slotPattern)) {
    const time = parseChelseaTime(match[1]);
    const courseName = decodeHtmlEntities(match[2]).trim();
    const availableSpots = Math.max(
      0,
      ...[...match[3].matchAll(/<option[^>]*>\s*(\d+)\s*<\/option>/gi)].map((option) =>
        Number(option[1])
      )
    );
    const holes = Number(match[4].match(/\b(9|18)\b/)?.[1]);
    const reserveId = readTagAttribute(match[5], "id");
    if (
      !time ||
      availableSpots < 1 ||
      !reserveId ||
      seen.has(reserveId) ||
      !courseName.toLowerCase().includes(input.courseLabel.toLowerCase())
    ) {
      throw chelseaSchemaError("Chelsea tee sheet returned an unverifiable result row");
    }
    seen.add(reserveId);
    slots.push({
      courseId: input.courseId,
      sourceId: `chelsea-${input.providerKey}-${reserveId}`,
      startsAt: `${input.targetDate}T${time}`,
      availableSpots,
      bookingUrl: input.bookingUrl,
      ...(holes === 9 || holes === 18 ? { holes } : {}),
      evidenceUrl: input.evidenceUrl
    });
  }
  if (slots.length !== rowCount || (!slots.length && input.html)) {
    throw chelseaSchemaError("Chelsea tee sheet returned an incomplete result envelope");
  }
  return slots;
}

function parseChelseaTime(value: string) {
  const match = decodeHtmlEntities(value).match(/\b(\d{1,2}):(\d{2})\s*(AM|PM)\b/i);
  if (!match || Number(match[1]) < 1 || Number(match[1]) > 12 || Number(match[2]) > 59) {
    return null;
  }
  let hour = Number(match[1]);
  if (match[3].toUpperCase() === "AM") {
    hour = hour === 12 ? 0 : hour;
  } else {
    hour = hour === 12 ? 12 : hour + 12;
  }
  return `${String(hour).padStart(2, "0")}:${match[2]}`;
}

function chelseaSchemaError(message: string) {
  return Object.assign(new Error(message), { failureClass: "SCHEMA" as const });
}

function readHiddenValue(html: string, id: string) {
  const tag = html.match(new RegExp(`<input[^>]+id=["']${id}["'][^>]*>`, "i"))?.[0];
  return tag ? decodeHtmlEntities(readTagAttribute(tag, "value") ?? "") : "";
}

function readTagAttribute(tag: string, name: string) {
  return tag.match(new RegExp(`\\b${name}=["']([^"']*)["']`, "i"))?.[1];
}

function normalizeChelseaDate(value: string) {
  const match = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return match
    ? `${match[3]}-${match[1].padStart(2, "0")}-${match[2].padStart(2, "0")}`
    : value;
}

function monthNumber(value?: string) {
  return value
    ? ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(
        value.trim().slice(0, 3).toLowerCase()
      ) + 1
    : 0;
}

function updateCookies(cookies: Map<string, string>, headers: Headers) {
  const setCookies =
    "getSetCookie" in headers && typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : [headers.get("set-cookie")].filter((value): value is string => Boolean(value));
  for (const setCookie of setCookies) {
    const pair = setCookie.split(";", 1)[0];
    const separator = pair.indexOf("=");
    if (separator > 0) {
      cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
  }
}

function serializeCookies(cookies: Map<string, string>) {
  return [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
}

function decodeHtmlEntities(value: string) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal: string) => String.fromCodePoint(Number(decimal)))
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

function isChelseaPublicUrl(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      /(^|\.)chelseareservations\.com$/i.test(url.hostname) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function isPublicHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}
