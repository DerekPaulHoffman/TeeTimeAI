import type { Browser, Page, Request } from "@playwright/test";
import { createNativePublicBrowserProxy } from "../../src/lib/course-discovery/native-public-browser";
import { launchPublicReadBrowser } from "../../src/lib/course-discovery/public-browser-launch";
import { prepareCalendarBrowser, simulatorBrowserEnv } from "./simulator-calendar-browser";
import {
  calendarJob,
  addDays,
  calendars,
  hourStart,
  localIsoDay,
  validCalendarDays,
  venueClock,
  type CalendarDay,
  type CalendarKey,
} from "../../src/lib/simulators/browser-calendar";
import { readAppointments, readHourSheet, readPublicBays, readReviewedBackNineFranchise, requireProof } from "./simulator-calendar-data";

type Query = { kind: "asset" } | { kind: "sheet" | "bays" | "appointments"; date: string; resource: string; franchiseId?: number };
const asset = { kind: "asset" } as const;
const validDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s);
const keysWithin = (data: Record<string, unknown>, keys: string[]) =>
  Object.keys(data).every((key) => keys.includes(key));

// Admit only the reviewed anonymous page, its assets and its own read calls.
// Do not forward, persist, generate or replay browser credentials or form values.
export function calendarRequest(
  key: CalendarKey,
  raw: string,
  method: string,
  type: string,
  body: Record<string, unknown> = {},
): Query | null {
  const root = calendars[key].root,
    origin = new URL(root),
    url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    !["document", "script", "stylesheet", "xhr", "fetch", "other"].includes(type)
  )
    return null;
  const { hostname: host, pathname: path } = url;
  const same = host === origin.hostname;
  const snap = key === "anthony" || key === "shattuck";
  if (method === "GET") {
    if (type === "document") return raw === root ? asset : null;
    if (
      (same || (key === "mullys" && ["static.parastorage.com", "static.wixstatic.com"].includes(host))) &&
      /\.(?:js|css)$/i.test(path) &&
      !/analytics|tracking|tag-manager|challenge|stripe/i.test(path)
    )
      return asset;
    if (
      key === "mullys" &&
      ((host === "siteassets.parastorage.com" && path === "/pages/pages/thunderbolt") ||
        (host === "static.parastorage.com" && path.startsWith("/services/") && path.endsWith(".json")) ||
        (same &&
          (path.startsWith("/_api/public-csm-server/v1/client-spec-map/public/") || path === "/_api/v1/access-tokens")))
    )
      return asset;
    if (snap && host === origin.hostname.replace(".teesnap.net", ".api.teesnap.net")) {
      if (path === "/api/bookingsite/property" && !url.search) return asset;
      const id = /^\/api\/bookingsite\/simulators\/(\d+)\/teetimes-day$/.exec(path)?.[1];
      const date = url.searchParams.get("date");
      if (id && calendars[key].resources.includes(id) && validDay(date) && url.searchParams.size === 1)
        return { kind: "sheet", date, resource: id };
    }
  }
  if (method !== "POST" || !same || url.search || !["xhr", "fetch"].includes(type)) return null;
  if (
    (key === "concord" || key === "berlin") &&
    path === origin.pathname + "fetch_availability" &&
    (typeof body.franchise_id === "number" || typeof body.franchise_id === "string" && /^[1-9]\d{0,9}$/u.test(body.franchise_id)) &&
    Number.isSafeInteger(Number(body.franchise_id)) && Number(body.franchise_id) > 0 && Number(body.franchise_id) <= 1_000_000_000 &&
    (calendars[key].backNine.franchiseId === null || Number(body.franchise_id) === calendars[key].backNine.franchiseId) &&
    body.booking_type === "booking" &&
    validDay(body.date) &&
    keysWithin(body, ["franchise_id", "booking_type", "date", "telemetry_session_key"])
  )
    return { kind: "bays", date: body.date, resource: "public", franchiseId: Number(body.franchise_id) };
  if (key === "mullys") {
    if (path === "/_api/bookings/v2/services/query" && keysWithin(body, ["query", "conditionalFields"])) return asset;
    if (
      path === "/_api/service-availability/v2/time-slots" &&
      body.serviceId === calendars.mullys.service &&
      body.timeZone === venueClock &&
      typeof body.fromLocalDate === "string" &&
      keysWithin(body, [
        "serviceId",
        "fromLocalDate",
        "toLocalDate",
        "timeZone",
        "includeNonBookable",
        "timeSlotsPerDay",
        "shouldReturnAllResources",
      ])
    ) {
      const date = body.fromLocalDate.slice(0, 10);
      // The month preview is truncated to one offer per day. It never proves a full calendar.
      if (
        validDay(date) &&
        body.fromLocalDate === date + "T00:00:00" &&
        body.toLocalDate === date + "T23:59:59" &&
        body.timeSlotsPerDay === undefined
      )
        return { kind: "appointments", date, resource: "ANY" };
      return asset;
    }
  }
  return null;
}

function longDate(day: string) {
  const d = new Date(day + "T12:00:00Z");
  const label = (options: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
  const full = label({ month: "long", day: "numeric", year: "numeric" });
  const n = d.getUTCDate();
  const suffix = n >= 11 && n <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  const ordinal = label({ weekday: "long", month: "long", day: "numeric" }) + suffix;
  return { full, ordinal, year: d.getUTCFullYear() };
}

async function chooseDay(page: Page, key: CalendarKey, date: string, previous: string) {
  const label = longDate(date);
  if (key === "mullys") {
    const day = page.getByRole("button", { name: label.ordinal + ", " + label.year, exact: true });
    if (date.slice(0, 7) !== previous.slice(0, 7) && !(await day.isVisible())) {
      await page.getByRole("button", { name: /^Next month/i }).click();
    }
    if (await day.isDisabled()) return false;
    await day.click();
  } else {
    await page.getByRole("textbox", { name: "Date:", exact: true }).click();
    const button = page.locator('.flatpickr-calendar.open .flatpickr-day[aria-label="' + label.full + '"]');
    if (date.slice(0, 7) !== previous.slice(0, 7) && !(await button.isVisible())) {
      await page.locator(".flatpickr-calendar.open .flatpickr-next-month").click();
    }
    await button.waitFor();
    if (/flatpickr-disabled/.test((await button.getAttribute("class")) ?? "")) {
      await page.keyboard.press("Escape");
      return false;
    }
    await button.click();
  }
  return true;
}

async function sheetStarts(page: Page, key: "anthony" | "shattuck", date: string, sheets: Map<string, Set<string>>) {
  const venue = calendars[key];
  const label = longDate(date);
  requireProof(
    (await page.getByRole("textbox", { name: "Date:", exact: true }).inputValue()) === label.ordinal + " " + label.year,
  );
  if ((await page.getByRole("option", { name: "1 Hour", exact: true, selected: true }).count()) !== 1) {
    // Snap replaces the duration choices with a disabled dash when a date
    // has no remaining starts. Only a complete sheet with no future offer
    // can corroborate that empty UI; a missing control never proves empty.
    const duration = page.locator("#sim-session");
    requireProof((await duration.count()) === 1 && (await duration.isDisabled()) &&
      (await duration.locator("option").count()) === 1 && (await duration.innerText()).trim() === "—" &&
      noFutureSheetStarts(key, date, sheets, new Date()) &&
      (await page.getByRole("button", { name: /, 1 hr, .*Simulator \d+$/i, disabled: false }).count()) === 0);
    return { date, starts: [] };
  }
  const buttons = page.getByRole("button", { name: "View All Times", exact: true });
  const count = await buttons.count();
  requireProof(count <= venue.resources.length);
  for (let i = count - 1; i >= 0; i--) await buttons.nth(i).click();
  await buttons.first().waitFor({ state: "hidden" });
  const links = page.getByRole("button", { name: /, 1 hr, .*Simulator \d+$/i, disabled: false });
  const starts: CalendarDay["starts"] = [];
  for (const name of await links.evaluateAll((nodes) => nodes.map((n) => n.getAttribute("aria-label") ?? ""))) {
    const m = /^(\d{1,2}):(\d\d)(am|pm), 1 hr, \$[\d.]+, Simulator (\d+)$/.exec(name);
    requireProof(m);
    const resource = venue.resources[Number(m[4]) - 1];
    const time = String((Number(m[1]) % 12) + (m[3] === "pm" ? 12 : 0)).padStart(2, "0") + ":" + m[2];
    requireProof(resource && sheets.get(date + "/" + resource)?.has(time));
    starts.push({ time, resource });
  }
  for (const resource of venue.resources) {
    const offers = sheets.get(date + "/" + resource);
    requireProof(offers);
    for (const time of offers) {
      requireProof(
        +hourStart(date, time) <= Date.now() || starts.some((s) => s.resource === resource && s.time === time),
      );
    }
  }
  return { date, starts };
}

type Result = { days: CalendarDay[] } | { failure: "PAGE" | "IDENTITY" | "CALENDAR" | "TIMEOUT" };
export function noFutureSheetStarts(key: "anthony" | "shattuck", date: string, sheets: Map<string, Set<string>>, now: Date) {
  return calendars[key].resources.every(resource => {
    const starts = sheets.get(date + "/" + resource);
    return starts !== undefined && [...starts].every(time => +hourStart(date, time) <= +now);
  });
}
export function calendarPageMatches(key: CalendarKey, raw: string, date: string) {
  const root = calendars[key].root, u = new URL(raw);
  if (key !== "anthony" && key !== "shattuck") return u.href === root;
  return u.origin + u.pathname === root && !u.username && !u.password && !u.hash &&
    [...u.searchParams.keys()].every(k => ["date", "session", "players"].includes(k) && u.searchParams.getAll(k).length === 1) &&
    u.searchParams.get("date") === date && u.searchParams.get("players") === "1" &&
    // Snap omits its default hour from some dated URLs. The exact 60-minute
    // sheet still needs a selected 1 Hour UI or the corroborated empty UI.
    (!u.searchParams.has("session") || u.searchParams.get("session") === "60");
}
// Chrome startup and first paint slow down together when the host is busy.
// Spend only the unused part of this lease. Never navigate twice or extend it.
const afterLaunchReserve = 35_000;
const minimumRelaunchWindow = afterLaunchReserve + 5_000;
const phaseLimits = {
  launch: { cap: 25_000, reserve: afterLaunchReserve },
  navigation: { cap: 35_000, reserve: 20_000 },
  identity: { cap: 12_000, reserve: 15_000 },
};
export function calendarPhaseBudget(phase: keyof typeof phaseLimits, left: number) {
  const { cap, reserve } = phaseLimits[phase];
  if (!Number.isFinite(left) || left < 1000) throw Error("Calendar deadline elapsed");
  return Math.min(cap, Math.max(Math.min(left, 5000), left - reserve));
}
export async function readCalendar(input: unknown, signal: AbortSignal,
  progress?: (stage: "LAUNCH" | "RELAUNCH" | "NAVIGATION" | "IDENTITY" | "CALENDAR") => void): Promise<Result> {
  const job = calendarJob.parse(input);
  const { key, dates } = job;
  const remaining = Math.min(70_000, Date.parse(job.deadline) - Date.now() - 3000);
  const finishBy = Date.now() + remaining;
  if (remaining < 1000 || signal.aborted) return { failure: "TIMEOUT" };
  const cancel = new AbortController();
  const stop = AbortSignal.any([signal, cancel.signal, AbortSignal.timeout(remaining)]);
  const proxy = await createNativePublicBrowserProxy({ signal: stop, requireHostAdmission: true });
  let browser: Browser | undefined;
  let launcher: Awaited<ReturnType<typeof prepareCalendarBrowser>> | undefined;
  let phase: "PAGE" | "IDENTITY" | "CALENDAR" = "PAGE";
  const root = calendars[key].root;
  const snap = key === "anthony" || key === "shattuck";
  const backNineKey = key === "concord" || key === "berlin" ? key : null;
  try {
    const env = simulatorBrowserEnv();
    // Only the local launch can be retried. No provider page has been
    // requested yet. Keep the original lease, abort signal and proxy.
    for (let attempt = 0; ; attempt++) {
      stop.throwIfAborted();
      if (attempt && finishBy - Date.now() < minimumRelaunchWindow) return { failure: "TIMEOUT" };
      progress?.(attempt ? "RELAUNCH" : "LAUNCH");
      launcher = await prepareCalendarBrowser(env);
      stop.throwIfAborted();
      const left = finishBy - Date.now();
      if (attempt && left < minimumRelaunchWindow) return { failure: "TIMEOUT" };
      try {
        browser = await launchPublicReadBrowser({
          ...launcher.options,
          env,
          args: ["--disable-quic"],
          timeout: calendarPhaseBudget("launch", left),
          proxy: { server: proxy.server, bypass: "<-loopback>" },
        });
        break;
      } catch (error) {
        if (attempt || stop.aborted || !(error instanceof Error) || error.name !== "TimeoutError" ||
            finishBy - Date.now() < minimumRelaunchWindow) throw error;
        // The failed launch has already released its profile. Retire
        // the executable before preparing one more isolated launcher.
        const failedLauncher = launcher;
        launcher = undefined;
        await failedLauncher.cleanup();
      }
    }
    stop.throwIfAborted();
    stop.addEventListener("abort", () => void browser?.close().catch(() => {}), { once: true });
    const context = await browser.newContext({
      timezoneId: venueClock,
      locale: "en-US",
      acceptDownloads: false,
      serviceWorkers: "block",
    });
    await context.addInitScript(() => sessionStorage.setItem("tee-time-spot:traffic-class", "AUTOMATION"));
    await context.routeWebSocket("**/*", (ws) => ws.close());
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const admitted = new Map<Request, Query>();
    const days = new Map<string, CalendarDay>(),
      sheets = new Map<string, Set<string>>();
    let property = false,
      failed = false,
      requests = 0;
    let backNineFranchise: number | undefined;
    await context.route("**/*", async (route) => {
      const req = route.request();
      try {
        if (
          ++requests > 500 ||
          stop.aborted ||
          (req.isNavigationRequest() && (req.frame() !== page.mainFrame() || req.url() !== root)) ||
          (req.postDataBuffer()?.length ?? 0) > 32000
        )
          return await route.abort();
        const query = calendarRequest(
          key,
          req.url(),
          req.method(),
          req.resourceType(),
          req.method() === "POST" ? req.postDataJSON() : {},
        );
        // The last visible range can prefetch beyond the assigned week.
        if (!query || (query.kind === "bays" && !dates.includes(query.date))) return await route.abort();
        admitted.set(req, query);
        proxy.allowHostConnections(new URL(req.url()).hostname);
        await route.continue();
      } catch {
        await route.abort().catch(() => {});
      }
    });
    page.on("response", async (response) => {
      const query = admitted.get(response.request());
      try {
        if (!query) return;
        if (query.kind === "asset") {
          if (snap && new URL(response.url()).pathname === "/api/bookingsite/property") {
            const list = (await response.json()).data.simulators;
            requireProof(
              Array.isArray(list) &&
                list.length === calendars[key].resources.length &&
                calendars[key].resources.every((id, i) =>
                  list.some((v) => String(v.id) === id && v.name === "Simulator " + (i + 1)),
                ),
            );
            property = true;
          }
          return;
        }
        const { date, resource } = query;
        if (!dates.includes(date)) return;
        requireProof(response.status() === 200);
        const bytes = await response.body();
        requireProof(bytes.length < 2000000);
        const body = JSON.parse(bytes.toString("utf8"));
        if (query.kind === "sheet") sheets.set(date + "/" + resource, readHourSheet(date, body));
        else if (query.kind === "appointments") days.set(date, readAppointments(date, body));
        else {
          requireProof(backNineKey && query.franchiseId !== undefined);
          const franchiseId = readReviewedBackNineFranchise(backNineKey, body, query.franchiseId);
          requireProof(backNineFranchise === undefined || backNineFranchise === franchiseId);
          backNineFranchise = franchiseId;
          days.set(date, readPublicBays(date, body, backNineKey, franchiseId));
        }
      } catch {
        failed = true;
      }
    });
    progress?.("NAVIGATION");
    const visit = await page.goto(root, {
      waitUntil: "domcontentloaded", timeout: calendarPhaseBudget("navigation", finishBy - Date.now()),
    });
    requireProof(visit?.status() === 200 && page.url() === root);
    phase = "IDENTITY";
    progress?.(phase);
    if (snap) {
      // The venue name can render well after DOMContentLoaded. Spend only
      // spare time on this same page and still require the exact address.
      await page.getByText(calendars[key].name, { exact: true }).first().waitFor({
        timeout: calendarPhaseBudget("identity", finishBy - Date.now()),
      });
      requireProof((await page.locator("body").innerText()).includes(calendars[key].address));
    } else if (backNineKey) {
      await page.getByText("Members Only", { exact: true }).first().waitFor({ timeout: 12000 });
      requireProof(
        (await page.locator("body").innerText()).replace(/\s+/gu, " ").includes(`Booking at ${calendars[backNineKey].backNine.locality}`) &&
          (await page.getByRole("columnheader", { name: /Public Bay/i }).count()) >= calendars[backNineKey].resources.length,
      );
    } else {
      await page.getByText("Staff (All)", { exact: true }).first().waitFor({ timeout: 15000 });
      requireProof(/1 Hour/i.test(await page.title()));
    }
    phase = "CALENDAR";
    progress?.(phase);
    let previous = localIsoDay(new Date());
    let backNineThrough = backNineKey ? addDays(previous, calendars[backNineKey].backNine.rangeDays - 1) : null;
    let rangeAdvances = 0;
    const correctPage = () => calendarPageMatches(key, page.url(), previous);
    const collected: CalendarDay[] = [];
    let snapDateSelected = false;
    for (const date of dates) {
      // Snap's initial bare URL has not established a dated, one-hour,
      // single-player view, even when its default date happens to be today.
      if (!backNineKey && (previous !== date || (snap && !snapDateSelected))) {
        if (!(await chooseDay(page, key, date, previous))) continue;
        if (snap) snapDateSelected = true;
      }
      previous = date;
      const ready = () =>
        snap ? property && calendars[key].resources.every((id) => sheets.has(date + "/" + id)) : days.has(date);
      while (backNineKey && backNineThrough && date > backNineThrough) {
        requireProof(rangeAdvances < Math.ceil(7 / calendars[backNineKey].backNine.rangeDays) - 1);
        rangeAdvances++;
        await page.getByRole("button", { name: "Next range", exact: true }).click();
        backNineThrough = addDays(backNineThrough, calendars[backNineKey].backNine.rangeDays);
      }
      const until = Date.now() + 8000;
      while (!failed && !ready() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100));
      requireProof(!failed && correctPage());
      if (!ready()) continue;
      if (snap) {
        // The dated sheet and the loaded one-hour buttons must agree.
        const target = await sheetStarts(page, key, date, sheets);
        collected.push(target);
      } else collected.push(days.get(date)!);
    }
    requireProof(
      !failed &&
        correctPage() &&
        validCalendarDays(
          key,
          collected.map((day) => day.date),
          collected,
        ),
    );
    return { days: collected };
  } catch {
    return { failure: stop.aborted ? "TIMEOUT" : phase };
  } finally {
    cancel.abort();
    await browser?.close().catch(() => {});
    await launcher?.cleanup().catch(() => {});
    await proxy.close();
  }
}
