import { parse, type DefaultTreeAdapterMap } from "parse5";
import { z } from "zod";

import type { TeeTimeSlot } from "@/lib/tee-times/matching";
import { haveCompatibleCourseNames } from "@/lib/places/course-identity";

import { fetchWithProviderTimeout, providerHttpError } from "./fetch-with-timeout";

const MAX_HTML_BYTES = 256_000;
const MAX_SLOTS = 200;
const TENANT_HOST = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.quick18\.com$/u;
const RESERVED_TENANTS = new Set(["api", "admin", "auth", "cdn", "dev", "www"]);

type HtmlNode = DefaultTreeAdapterMap["node"];
type HtmlElement = DefaultTreeAdapterMap["element"];

export type Quick18Metadata = {
  provider: "QUICK18";
  bookingBaseUrl: string;
  singleCourseMatrix?: true;
  providerCourseId?: string;
  courseName?: string;
  providerCourses?: Array<{ providerCourseId: string; courseName: string }>;
};

export function isQuick18PublicSearchUrl(value: string | URL): boolean {
  try {
    const url = value instanceof URL ? value : new URL(value);
    const tenant = url.hostname.match(TENANT_HOST)?.[1];
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !tenant ||
      RESERVED_TENANTS.has(tenant) ||
      url.pathname !== "/teetimes/searchmatrix" ||
      url.hash
    ) {
      return false;
    }
    const entries = [...url.searchParams.entries()];
    return (
      entries.length === 0 ||
      (entries.length === 1 &&
        entries[0][0] === "teedate" &&
        isCompactDate(entries[0][1]))
    );
  } catch {
    return false;
  }
}

export function isQuick18Metadata(value: unknown): value is Quick18Metadata {
  if (!value || typeof value !== "object") return false;
  const metadata = value as Partial<Quick18Metadata>;
  return (
    metadata.provider === "QUICK18" &&
    typeof metadata.bookingBaseUrl === "string" &&
    (metadata.singleCourseMatrix === undefined ||
      (metadata.singleCourseMatrix === true && !!metadata.courseName && !metadata.providerCourses && !metadata.providerCourseId)) &&
    (metadata.providerCourses === undefined || (
      metadata.providerCourseId === undefined && metadata.courseName === undefined &&
      Array.isArray(metadata.providerCourses) && metadata.providerCourses.length > 0 &&
      metadata.providerCourses.length <= 4 &&
      metadata.providerCourses.every((course) => course &&
        typeof course.providerCourseId === "string" && /^[1-9]\d{0,9}$/u.test(course.providerCourseId) &&
        typeof course.courseName === "string" && course.courseName.trim().length > 0 && course.courseName.length <= 200) &&
      new Set(metadata.providerCourses.map((course) => course.providerCourseId)).size === metadata.providerCourses.length
    )) &&
    isQuick18PublicSearchUrl(metadata.bookingBaseUrl) &&
    (metadata.providerCourseId === undefined ||
      (typeof metadata.providerCourseId === "string" && /^[1-9]\d{0,9}$/u.test(metadata.providerCourseId))) &&
    (metadata.courseName === undefined ||
      (typeof metadata.courseName === "string" && metadata.courseName.trim().length > 0 && metadata.courseName.length <= 200))
  );
}

export async function fetchQuick18TeeSheet(
  input: {
    courseId: string;
    date: Date;
    players: number;
    metadata: Quick18Metadata;
    historyCourseName?: string;
  },
  fetchImpl: typeof fetch = fetch
): Promise<{
  slots: TeeTimeSlot[];
  targetDateStatus: "OPEN";
  bookingWindowEvidence: null;
}> {
  if (!isQuick18Metadata(input.metadata)) {
    throw schemaError("Quick18 booking source is not a public search page");
  }
  if (!Number.isInteger(input.players) || input.players < 1 || input.players > 4) {
    throw schemaError("Quick18 player count is outside the supported range");
  }
  const targetDate = input.date.toISOString().slice(0, 10);
  const compactDate = targetDate.replaceAll("-", "");
  const evidenceUrl = new URL(input.metadata.bookingBaseUrl);
  evidenceUrl.search = "";
  evidenceUrl.searchParams.set("teedate", compactDate);

  const response = await fetchWithProviderTimeout(
    evidenceUrl.toString(),
    {
      method: "GET",
      redirect: "manual",
      headers: {
        Accept: "text/html",
        "User-Agent": "TeeTimeSpot/1.0 (+https://teetimespot.com)"
      }
    },
    fetchImpl
  );
  const expectedName = input.historyCourseName ?? input.metadata.courseName;
  if (response.status === 302 && expectedName && input.metadata.providerCourseId &&
      !input.metadata.providerCourses?.length) {
    // Only the provider's dated, same-tenant replacement matrix. Never
    // navigate to a rate, tee-time selection or any further redirect.
    const target = new URL("/book?teedate=" + compactDate, evidenceUrl);
    const location = response.headers.get("location");
    if (location && new URL(location, evidenceUrl).href === target.href) {
      await response.body?.cancel();
      const matrix = await fetchWithProviderTimeout(target.href, {
        redirect: "error", headers: { Accept: "text/html", "User-Agent": "TeeTimeSpot/1.0 (+https://teetimespot.com)" }
      }, fetchImpl);
      if (!matrix.ok) throw providerHttpError("Quick18 public calendar", matrix);
      if (matrix.redirected || matrix.url && matrix.url !== target.href ||
          !/^text\/html(?:;|$)/iu.test(matrix.headers.get("content-type") ?? "")) throw schemaError("Quick18 unexpected calendar");
      const slots = publicCalendar(await readBoundedHtml(matrix, 1_024_000), targetDate,
        input.courseId, expectedName, input.metadata.providerCourseId, input.players, evidenceUrl.href);
      return { slots, targetDateStatus: "OPEN", bookingWindowEvidence: null };
    }
  }
  if (!response.ok) throw providerHttpError("Quick18 tee times", response);
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType && !/^text\/html(?:\s*;|$)/iu.test(contentType)) {
    throw schemaError("Quick18 tee sheet did not return HTML");
  }
  if (response.url && !isExpectedResponseUrl(response.url, evidenceUrl)) {
    throw schemaError("Quick18 tee sheet changed the requested destination");
  }

  const html = await readBoundedHtml(response);
  const slots = parseQuick18Slots({
    html,
    singleCourseMatrix: input.metadata.singleCourseMatrix,
    courseId: input.courseId,
    targetDate,
    players: input.players,
    evidenceUrl: evidenceUrl.toString(),
    providerCourseId: input.metadata.providerCourseId,
    courseName: input.metadata.courseName,
    providerCourses: input.metadata.providerCourses
  });
  return {
    slots,
    targetDateStatus: "OPEN",
    bookingWindowEvidence: null
  };
}

const calendarRows = z.array(z.object({
  key: z.string(), teeDateTime: z.string(), courseName: z.string().min(3).max(200),
  options: z.array(z.object({
    teeDateTime: z.string(), teeTimeId: z.string().regex(/^\d{14}$/u),
    courseId: z.number().int().positive(), courseName: z.string(),
    holes: z.union([z.literal(9), z.literal(18)]),
    allowedGroupSizes: z.array(z.number().int().min(1).max(4)).max(4),
    validPrices: z.array(z.object({
      priceColumnName: z.string(), groupSize: z.string(), effectivePrice: z.number().nonnegative()
    })).max(50)
  })).min(1).max(8)
})).min(1).max(MAX_SLOTS);

function publicCalendar(html: string, date: string, courseId: string, name: string, sheet: string,
  players: number, bookingUrl: string) {
  // Read inert JSON only. For an empty matrix require separate sheet ID proof.
  const matches = [...html.matchAll(/^\s*window\.teeTimeRows = (\[[^\r\n]*\]);\s*$/gmu)];
  const dates = [...html.matchAll(/^\s*teedate: '(\d{8})',/gmu)];
  if (matches.length !== 1 || dates.length !== 1 || dates[0][1] !== date.replaceAll("-", "") ||
      !/<\/html>/iu.test(html)) throw schemaError("Quick18 calendar is incomplete");
  if (matches[0][1] === "[]") {
    const doc = parse(html);
    const dateInputs = findElements(doc, "input").filter(el => attribute(el, "name") === "teedate");
    const selectors = findElements(doc, "select").filter(el => attribute(el, "name") === "courseid");
    const choices = selectors.length === 1 ? findElements(selectors[0], "option") : [];
    const message = visibleText(doc).replace(/\s+/gu, " ");
    if (dateInputs.length === 1 && attribute(dateInputs[0], "id") === "search-date" &&
        attribute(dateInputs[0], "value") === dates[0][1] && choices.length === 2 &&
        attribute(selectors[0], "id") === "search-course" && attribute(choices[0], "value") === "0" &&
        textContent(choices[0]).trim() === "Any" && attribute(choices[1], "value") === sheet &&
        haveCompatibleQuick18CourseNames(name, textContent(choices[1]).trim()) &&
        message.includes("Tee Times Are Sold Out") &&
        message.includes("There are no tee times currently available this day.") &&
        // Only a named seasonal banner alongside the independently verified
        // dated sold-out result is compatible with a real empty sheet.
        !/closed for|temporarily unavailable|maintenance|unable to load|sign in to view|captcha|loading tee times/iu.test(
          message.replace(name + " IS CLOSED FOR THE SEASON!!", ""))) {
      return [];
    }
    throw schemaError("Quick18 empty calendar could not be verified");
  }
  let rows;
  try { rows = calendarRows.parse(JSON.parse(matches[0][1])); }
  catch { throw schemaError("Quick18 calendar rows are incomplete"); }
  const seen = new Set<string>();
  const slots: TeeTimeSlot[] = [];
  for (const row of rows) {
    const start = row.teeDateTime;
    if (start.slice(0, 10) !== date || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:00$/u.test(start) ||
        !haveCompatibleQuick18CourseNames(name, row.courseName) || seen.has(start)) {
      throw schemaError("Quick18 calendar changed date or course");
    }
    seen.add(start);
    for (const option of row.options) {
      if (String(option.courseId) !== sheet || option.courseName !== row.courseName || option.teeDateTime !== start ||
          row.key !== sheet + ":" + option.teeTimeId ||
          !option.teeTimeId.startsWith(start.slice(0, 16).replace(/\D/gu, ""))) throw schemaError("Quick18 calendar changed sheet");
      const rates = option.validPrices.filter(rate => rate.priceColumnName === "Daily Fee");
      if (rates.length !== 1 || !rates[0].effectivePrice) throw schemaError("Quick18 public rate is unverified");
      const label = rates[0].groupSize;
      const size = label === "1 player" ? 1 : label === "1 or 2 players" ? 2 :
        Number(/^1 to ([34]) players$/u.exec(label)?.[1]);
      if (!size || option.allowedGroupSizes.join(",") !== [1, 2, 3, 4].slice(0, size).join(",")) {
        throw schemaError("Quick18 public group size is unverified");
      }
      if (size >= players) slots.push({ courseId, sourceId: "quick18-" + row.key,
        startsAt: start.slice(0, 16), availableSpots: size, holes: option.holes, bookingUrl });
    }
  }
  return slots;
}

export function parseQuick18Slots(input: {
  html: string;
  singleCourseMatrix?: true;
  courseId: string;
  targetDate: string;
  players: number;
  evidenceUrl: string;
  providerCourseId?: string;
  courseName?: string;
  providerCourses?: Quick18Metadata["providerCourses"];
}): TeeTimeSlot[] {
  const document = parse(input.html);
  const selectedDate = findElements(document, "input").find(
    (element) => attribute(element, "id") === "SearchForm_Date"
  );
  if (!selectedDate || parseDisplayedDate(attribute(selectedDate, "value")) !== input.targetDate) {
    throw schemaError("Quick18 tee sheet did not select the requested date");
  }
  const matrixContainer = findElements(document, "div").find(
    (element) => attribute(element, "id") === "searchMatrix"
  );
  if (!matrixContainer) throw schemaError("Quick18 public tee-time matrix is missing");
  const expectedDate = input.targetDate.replaceAll("-", "");
  const expectedOrigin = new URL(input.evidenceUrl).origin;
  const hasRequestedDay = findElements(matrixContainer, "a").some((link) => {
    try {
      const url = new URL(attribute(link, "href") ?? "", expectedOrigin);
      return (
        url.origin === expectedOrigin &&
        isQuick18PublicSearchUrl(url) &&
        url.searchParams.get("teedate") === expectedDate
      );
    } catch {
      return false;
    }
  });
  if (!hasRequestedDay) {
    throw schemaError("Quick18 tee sheet did not show the requested date");
  }
  const matrix = findElements(matrixContainer, "table").find((element) =>
    (attribute(element, "class") ?? "").split(/\s+/u).includes("matrixTable")
  );
  if (!matrix) throw schemaError("Quick18 public tee-time table is missing");
  const bodies = findElements(matrix, "tbody");
  if (bodies.length !== 1) {
    throw schemaError("Quick18 public tee-time table body is missing");
  }
  const tableBody = bodies[0];

  const headers = findElements(matrix, "th").map((element) => textContent(element).trim());
  const courseColumn = headers[1] === "Course" ? 1 : null;
  const playersColumn = courseColumn === null ? 1 : 2;
  if (
    headers[0] !== "Tee Time" ||
    headers[playersColumn] !== "Players" ||
    headers.filter((header) => header === "Players").length !== 1 ||
    headers.filter((header) => header === "Course").length > (courseColumn === null ? 0 : 1)
  ) {
    throw schemaError("Quick18 tee-time table columns changed");
  }
  if (courseColumn !== null && !input.courseName && !input.providerCourses?.length) {
    throw schemaError("Quick18 tee-time matrix course identity is unbound");
  }
  const publicColumns = headers.flatMap((header, index) =>
    index > playersColumn && isPublicRateHeader(header) ? [index] : []
  ).sort((left, right) => roundRatePriority(headers[left]) - roundRatePriority(headers[right]));
  if (publicColumns.length === 0) {
    throw schemaError("Quick18 public rate column is missing");
  }
  if (input.singleCourseMatrix) {
    // The tenant's zero-valued filter is not a provider course ID. Bind to
    // the exact masthead and the selected day again on every read instead.
    const normalize = (name: string) => name.trim().replace(/\s+/gu, " ").toLowerCase();
    const titles = findElements(document, "div").filter(e => attribute(e, "id") === "be_coursename");
    const filters = findElements(document, "input").filter(e => attribute(e, "id") === "SearchForm_CourseId");
    const selected = findElements(matrixContainer, "li").filter(e => attribute(e, "class") === "matrixToday");
    const links = selected.length === 1 ? findElements(selected[0], "a") : [];
    if (!input.courseName || titles.length !== 1 || normalize(textContent(titles[0])) !== normalize(input.courseName) ||
        courseColumn !== null || filters.length !== 1 || attribute(filters[0], "type") !== "hidden" ||
        attribute(filters[0], "value") !== "0" ||
        findElements(document, "select").some(e => /course/iu.test(attribute(e, "name") ?? "")) ||
        findElements(document, "input").filter(e => attribute(e, "id") === "SearchForm_Date").length !== 1 ||
        findElements(document, "div").filter(e => attribute(e, "id") === "searchMatrix").length !== 1 ||
        findElements(matrixContainer, "table").filter(e => (attribute(e, "class") ?? "").split(/\s+/u).includes("matrixTable")).length !== 1 ||
        !links.length || links.some(e => attribute(e, "href") !== "/teetimes/searchmatrix?teedate=" + expectedDate) ||
        !publicColumns.some(index => /^public\b/iu.test(headers[index]))) {
      throw schemaError("Quick18 single-course page did not confirm the course and date");
    }
  }
  for (const roundPriority of [0, 1]) {
    if (publicColumns.filter((index) => roundRatePriority(headers[index]) === roundPriority).length > 1) {
      throw schemaError("Quick18 tee-time table columns changed");
    }
  }

  const origin = new URL(input.evidenceUrl).origin;
  const compactDate = input.targetDate.replaceAll("-", "");
  const slots: TeeTimeSlot[] = [];
  let sawTimeRow = false;
  let explicitNoTimes = false;
  let displayedCourse: string | null = null;
  let observedProviderCourseId: string | null = null;
  const scopedCourses = input.providerCourses ?? (input.providerCourseId && input.courseName
    ? [{ providerCourseId: input.providerCourseId, courseName: input.courseName }] : null);
  let scopedRowCount = 0;
  for (const row of findElements(matrix, "tr")) {
    const cells = children(row, "td");
    if (cells.length === 0) continue;
    if (
      cells.length === 1 &&
      /\b(?:no tee times|no availability|no times available)\b/iu.test(
        textContent(cells[0])
      )
    ) {
      explicitNoTimes = true;
      continue;
    }
    if (cells.length !== headers.length) {
      throw schemaError("Quick18 tee-time row columns changed");
    }
    const time = parseLocalTime(textContent(cells[0]));
    const range = parsePlayerRange(textContent(cells[playersColumn]));
    if (!time || !range || (courseColumn !== null && !textContent(cells[courseColumn]).trim())) {
      throw schemaError("Quick18 tee-time row could not be read");
    }
    sawTimeRow = true;

    const publicBookings: Array<{ url: string; priceCents: number | null; holes: 9 | 18 | null }> = [];
    for (const index of publicColumns) {
      const rateText = textContent(cells[index]);
      const roundRate = isUnqualifiedRoundRateHeader(headers[index]);
      const priceCents = parseUnambiguousPriceCents(rateText);
      const holes = roundRate ? Number(headers[index].trim().split(/\s+/u)[0]) as 9 | 18 : null;
      const rateLinks = findElements(cells[index], "a");
      if (rateLinks.length > 1) throw schemaError("Quick18 public rate is ambiguous");
      for (const link of rateLinks) {
        // An unqualified hole-count column is usable only when its cell shows one
        // positive price. Never turn a free, special, or member offer into a slot.
        if (
          (priceCents === null && (roundRate || rateText.includes("$"))) ||
          priceCents === 0 ||
          /\b(?:group|members?|membership|special|locals?|twilight|league|resident|staff|private|employee|passholder|season pass|corporate)\b/iu.test(
            rateText.replace(/non[- ]?member/giu, "")
          )
        ) throw schemaError("Quick18 public rate is ambiguous");
        const href = attribute(link, "href");
        const url = href
          ? parsePublicSelectionUrl(href, origin, compactDate, time)
          : null;
        if (!url) {
          throw schemaError("Quick18 public rate exposed an unsafe booking link");
        }
        publicBookings.push({ url, priceCents, holes });
      }
    }
    const booking = publicBookings[0];
    if (!booking) continue;
    const rowProviderIds = publicBookings.map((option) => new URL(option.url).pathname.match(
      /^\/teetimes\/course\/([1-9]\d{0,9})\/teetime\//u
    )?.[1]);
    let scopedCourse: { providerCourseId: string; courseName: string } | undefined;
    if (scopedCourses) {
      if (rowProviderIds.some((id) => !id || id !== rowProviderIds[0])) {
        throw schemaError("Quick18 public rates mix provider courses within one row");
      }
      scopedCourse = scopedCourses.find((course) => course.providerCourseId === rowProviderIds[0]);
      if (!scopedCourse) continue;
      if (courseColumn === null || !haveCompatibleQuick18CourseNames(
        scopedCourse.courseName, textContent(cells[courseColumn]).replace(/\s+/gu, " ").trim()
      )) throw schemaError("Quick18 scoped provider course does not match its verified name");
      scopedRowCount += 1;
    }
    // Back-nine and other products can remain in the matrix while their
    // ordinary public rate is unavailable. They contribute no inventory to
    // this read; bind identity only for rows that expose a public selection.
    if (courseColumn !== null && !scopedCourses) {
      const courseName = textContent(cells[courseColumn]).replace(/\s+/gu, " ").trim().toLowerCase();
      if (displayedCourse !== null && displayedCourse !== courseName) {
        throw schemaError("Quick18 tee-time matrix mixes courses");
      }
      if (input.courseName && !haveCompatibleQuick18CourseNames(input.courseName, courseName)) {
        throw schemaError("Quick18 tee-time matrix does not match the official course");
      }
      displayedCourse = courseName;
    }
    for (const publicBooking of publicBookings) {
      const providerCourseId = new URL(publicBooking.url).pathname.match(
        /^\/teetimes\/course\/([1-9]\d{0,9})\/teetime\//u
      )?.[1];
      if (
        !providerCourseId ||
        (input.providerCourseId && input.providerCourseId !== providerCourseId) ||
        (!scopedCourses && observedProviderCourseId !== null && observedProviderCourseId !== providerCourseId)
      ) {
        throw schemaError("Quick18 tee-time matrix mixes provider courses");
      }
      observedProviderCourseId = providerCourseId;
    }
    if (input.players < range.min || input.players > range.max) continue;
    const roundPrices = publicBookings.flatMap((option) =>
      option.holes !== null && option.priceCents !== null
        ? [{ holes: option.holes, priceCents: option.priceCents }]
        : []
    );
    slots.push({
      sourceId: `quick18-${new URL(origin).hostname.split(".")[0]}-${observedProviderCourseId}-${compactDate}${time.replace(":", "")}`,
      courseId: input.courseId,
      startsAt: `${input.targetDate}T${time}`,
      availableSpots: range.max,
      bookingUrl: booking.url,
      ...(booking.priceCents === null ? {} : { priceCents: booking.priceCents }),
      ...(booking.holes === null ? {} : { holes: booking.holes }),
      ...(roundPrices.length === 0 ? {} : {
        bookableHoleCounts: roundPrices.map((option) => option.holes),
        priceOptions: roundPrices
      }),
      evidenceUrl: input.evidenceUrl
    });
    if (slots.length > MAX_SLOTS) {
      throw schemaError("Quick18 tee sheet exceeded the supported slot count");
    }
  }
  if (slots.length === 0) {
    if (scopedCourses && sawTimeRow && scopedRowCount === 0) {
      throw schemaError("Quick18 matrix did not corroborate the scoped provider course");
    }
    if (/\b(?:loading tee times|please wait|updating tee times|unable to load|error loading|temporarily unavailable)\b/iu.test(visibleText(document))) {
      throw schemaError("Quick18 tee sheet is still loading or unavailable");
    }
    if (!/<\/body>\s*<\/html>\s*$/iu.test(input.html)) {
      throw schemaError("Quick18 empty tee-time document is incomplete");
    }
    const emptyServerRenderedBody = tableBody.childNodes.every((child) =>
      child.nodeName === "#text" && !textContent(child).trim()
    );
    if (!sawTimeRow && !explicitNoTimes && !emptyServerRenderedBody) {
      throw schemaError("Quick18 empty tee-time matrix is ambiguous");
    }
  }
  return slots;
}

function isPublicRateHeader(header: string) {
  return (
    isUnqualifiedRoundRateHeader(header) ||
    /^(?:best rate available|best available rate|best rate guarantee|out of state(?:\s*\(\d{1,3}-\d{1,3}\))?)$/iu.test(header.replace(/\s+/gu, " ").trim()) ||
    (/\b(?:daily rate|public|non[- ]?member|guest)\b/iu.test(header) &&
      !/\b(?:back\s+9|members?|membership|group|special|locals?|twilight|league|resident|staff|private|employee|passholder|season pass|corporate)\b/iu.test(
        header.replace(/non[- ]?member/iu, "")
      ))
  );
}

function isUnqualifiedRoundRateHeader(header: string) {
  return /^(?:18|9)\s+holes?(?:\s+rate)?$/iu.test(header.replace(/\s+/gu, " ").trim());
}

function haveCompatibleQuick18CourseNames(officialName: string, matrixName: string) {
  if (haveCompatibleCourseNames(officialName, matrixName)) return true;
  // Some official course names append a venue business after the course brand.
  // Remove only this known suffix before comparing the public matrix label.
  const courseBrand = officialName.replace(/\s+Golf Course\s*(?:&|and)\s*Banquet Center\s*$/iu, "");
  return courseBrand !== officialName && haveCompatibleCourseNames(courseBrand, matrixName);
}

function roundRatePriority(header: string) {
  if (/^18\s+holes?(?:\s+rate)?$/iu.test(header.replace(/\s+/gu, " ").trim())) return 0;
  if (/^9\s+holes?(?:\s+rate)?$/iu.test(header.replace(/\s+/gu, " ").trim())) return 1;
  return 2;
}

function isExpectedResponseUrl(value: string, requested: URL) {
  try {
    const actual = new URL(value);
    return actual.toString() === requested.toString();
  } catch {
    return false;
  }
}

function parsePublicSelectionUrl(
  href: string,
  origin: string,
  compactDate: string,
  time: string
) {
  try {
    const url = new URL(href, origin);
    if (
      url.origin !== origin ||
      url.username ||
      url.password ||
      url.hash ||
      !/^\/teetimes\/course\/[1-9]\d{0,9}\/teetime\/[0-9]{12}$/u.test(url.pathname) ||
      !url.pathname.endsWith(`${compactDate}${time.replace(":", "")}`)
    ) {
      return null;
    }
    const entries = [...url.searchParams.entries()];
    if (
      entries.length !== 2 ||
      !/^[1-9]\d{0,9}$/u.test(url.searchParams.get("psid") ?? "") ||
      !/^[0-4]$/u.test(url.searchParams.get("p") ?? "") ||
      entries.some(([key]) => key !== "psid" && key !== "p")
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

function parseDisplayedDate(value: string | null) {
  const match = value?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u);
  if (!match) return null;
  const [, month, day, year] = match;
  const compact = `${year}${month.padStart(2, "0")}${day.padStart(2, "0")}`;
  return isCompactDate(compact)
    ? `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`
    : null;
}

function isCompactDate(value: string) {
  if (!/^\d{8}$/u.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() + 1 === month &&
    date.getUTCDate() === day
  );
}

function parseLocalTime(value: string) {
  const match = value.replace(/\s+/gu, " ").trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/iu);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 1 || hour > 12 || minute > 59) return null;
  return `${String((hour % 12) + (match[3].toUpperCase() === "PM" ? 12 : 0)).padStart(2, "0")}:${match[2]}`;
}

function parsePlayerRange(value: string) {
  const text = value.replace(/\s+/gu, " ").trim();
  const range = text.match(/^(\d)\s+(?:to|or)\s+(\d)\s+players?$/iu);
  const single = text.match(/^(\d)\s+players?$/iu);
  const min = Number(range?.[1] ?? single?.[1]);
  const max = Number(range?.[2] ?? single?.[1]);
  return min >= 1 && max <= 4 && min <= max ? { min, max } : null;
}

function parseUnambiguousPriceCents(value: string) {
  const prices = [...value.matchAll(/\$\s*(\d{1,5})(?:\.(\d{2}))?\b/gu)];
  if (prices.length !== 1) return null;
  return Number(prices[0][1]) * 100 + Number(prices[0][2] ?? "0");
}

function findElements(node: HtmlNode, tagName: string): HtmlElement[] {
  const found: HtmlElement[] = [];
  if ("tagName" in node && node.tagName === tagName) found.push(node);
  if ("childNodes" in node) {
    for (const child of node.childNodes) found.push(...findElements(child, tagName));
  }
  return found;
}

function children(node: HtmlElement, tagName: string) {
  return node.childNodes.filter(
    (child): child is HtmlElement => "tagName" in child && child.tagName === tagName
  );
}

function attribute(element: HtmlElement, name: string) {
  return element.attrs.find((entry) => entry.name === name)?.value ?? null;
}

function textContent(node: HtmlNode): string {
  if (node.nodeName === "#text") return (node as DefaultTreeAdapterMap["textNode"]).value;
  return "childNodes" in node ? node.childNodes.map(textContent).join(" ") : "";
}

function visibleText(node: HtmlNode): string {
  if (node.nodeName === "#text") return (node as DefaultTreeAdapterMap["textNode"]).value;
  if ("tagName" in node && ["script", "style", "noscript", "template"].includes(node.tagName)) {
    return "";
  }
  return "childNodes" in node ? node.childNodes.map(visibleText).join(" ") : "";
}

async function readBoundedHtml(response: Response, limit = MAX_HTML_BYTES) {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > limit) {
    throw schemaError("Quick18 tee sheet exceeded the response limit");
  }
  if (!response.body) throw schemaError("Quick18 tee sheet body is missing");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw schemaError("Quick18 tee sheet exceeded the response limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function schemaError(message: string) {
  return Object.assign(new Error(message), { failureClass: "SCHEMA" as const });
}
