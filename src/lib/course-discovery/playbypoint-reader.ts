import { createHash } from "node:crypto";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import type { Browser, Response as BrowserResponse } from "@playwright/test";
import { createAddressPinnedPublicFetchTransport, resolvePinnedPublicAddress } from "@/lib/automation/address-pinned-public-fetch";
import { runWithProviderRequestLease } from "@/lib/automation/provider-request-lease";
import { createSimulatorBrowserRequestQueue } from "@/lib/automation/simulator-browser-request-queue";
import { launchPublicReadBrowser } from "./public-browser-launch";
import { createNativePublicBrowserProxy } from "./native-public-browser";
import { isSafeBrowserAssetUrl, isSafeRecipeUrl, type AccessExecutionInput } from "./recipe";
import { teeItUpCompleteStreetAddress } from "./teeitup-official-booking-source";
import { playbyPointClientHash, parsePlaybyPointWidget, playbyPointMetadataSchema,
  playbyPointOptionsSchema, playbyPointOptionsDiagnostic, playbyPointHourLabel, playbyPointPublicHeader, playbyPointReadInput, playbyPointReadDiagnostic, playbyPointResourceSelection, isPlaybyPointPublicFacilityRead,
  type PlaybyPointMetadata, type PlaybyPointOptions, type PlaybyPointSource } from "./playbypoint-public";

type Dependencies = { deadlineAt?: Date; localCapabilities?: readonly "LOCAL_CHROME"[];
  requestLease?: <T>(family: string, work: () => Promise<T>) => Promise<{ acquired: true; value: T } | { acquired: false }>;
  launchBrowser?: (proxy: string) => Promise<Browser>;
  toInstant?: (value: unknown, input: AccessExecutionInput) => Date };
function fail(code: string): never { throw Error(code); }
export function playbyPointFailureCode(error: unknown, phase: string) {
  const allowed = ["LAUNCH", "IDENTITY", "DATE_CONTROL", "DATE_CLICK", "SIMULATOR_CONTROL", "SIMULATOR_RESPONSE", "AVAILABILITY"];
  if (error instanceof Error && /^[A-Z_]{1,80}$/u.test(error.message)) return error.message;
  const stage = allowed.includes(phase) ? phase : "UNKNOWN";
  return `PLAYBYPOINT_${stage}_${error instanceof Error && error.name === "TimeoutError" ? "TIMEOUT" : "FAILED"}`;
}
const nameKey = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** Preserve a single letter attached to the house number. All other address
 * components still pass the existing complete-street parser unchanged. */
export function playbyPointStreetAddress(value: string) {
  if (typeof value !== "string" || value.length > 1024 || /[\u0000-\u001f\u007f]/u.test(value)) return;
  const ordinary = teeItUpCompleteStreetAddress(value);
  if (ordinary) return { ...ordinary, numberSuffix: "" };
  const suffixed = /^(\d{1,7})([a-z])(\s+.+)$/iu.exec(value.trim());
  if (!suffixed) return;
  const address = teeItUpCompleteStreetAddress(suffixed[1] + suffixed[3]);
  return address ? { ...address, numberSuffix: suffixed[2].toLowerCase() } : undefined;
}
function officialBookingLinks(html: string, officialUrl: string) {
  const roots = new Set<string>(), official = new URL(officialUrl);
  const walk = (node: DefaultTreeAdapterMap["node"]) => {
    if ("tagName" in node && node.tagName === "a") {
      const value = node.attrs.find(attr => attr.name === "href")?.value;
      try {
        const url = value && new URL(value, official);
        if (url && url.protocol === "https:" && !url.username && !url.password && !url.port &&
          url.hostname === "book." + official.hostname.replace(/^www\./u, "")) roots.add(url.origin + "/");
      } catch { /* Invalid links cannot prove an official booking source. */ }
    }
    if ("childNodes" in node) node.childNodes.forEach(walk);
  };
  parse(html).childNodes.forEach(walk);
  return [...roots];
}
export function playbyPointOfficialSimulatorBayCount(html:string,officialUrl:string,bookingRoot:string){
  const official=new URL(officialUrl);
  if(official.protocol!=="https:"||official.username||official.password||official.port||official.search||official.hash||
    !/^\/golf-simulators?\/?$/u.test(official.pathname))return null;
  const texts:string[]=[],links:string[]=[];
  const walk=(node:DefaultTreeAdapterMap["node"]):string=>{
    if("tagName" in node){
      const attr=(key:string)=>node.attrs.find(row=>row.name===key)?.value;
      if(["script","style","template","noscript"].includes(node.tagName)||attr("hidden")!==undefined||attr("inert")!==undefined||
        attr("aria-hidden")==="true"||/display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:[;\s]|$)/iu.test(attr("style")??""))return "";
    }
    if("value" in node)return node.value;
    const content="childNodes" in node?node.childNodes.map(walk).join(" ").replace(/\s+/gu," ").trim():"";
    if("tagName" in node&&node.tagName==="a"){
      const href=node.attrs.find(row=>row.name==="href")?.value;
      if(href&&/\bsimulators?\b/iu.test(content)&&/\b(?:book|booking|reserve)\b/iu.test(content)){
        try{if(new URL(href,official).href===bookingRoot)links.push(bookingRoot);}catch{/* Not evidence. */}
      }
    }
    return content;
  };
  texts.push(walk(parse(html)));
  const counts=[...texts.join(" ").matchAll(/\b([1-9]|1[0-2])\s+(?:TrackMan\s+)?simulator bays?\b/giu)].map(match=>Number(match[1]));
  return links.length>0&&new Set(counts).size===1?counts[0]:null;
}
export function isPlaybyPointCandidate(source: PlaybyPointSource) {
  try {
    return Boolean(source.officialUrl && source.venueAddress && isSafeRecipeUrl(source.bookingUrl) &&
      (source.bookingUrl === source.officialUrl || dedicatedSimulatorSource(source) || new URL(source.bookingUrl).hostname ===
        "book." + new URL(source.officialUrl).hostname.replace(/^www\./u, "")));
  } catch { return false; }
}
function dedicatedSimulatorSource(source:PlaybyPointSource){
  try{const booking=new URL(source.bookingUrl),official=new URL(source.officialUrl!);
    return booking.protocol==="https:"&&official.protocol==="https:"&&!booking.username&&!booking.password&&!booking.port&&!booking.search&&!booking.hash&&
      !official.username&&!official.password&&!official.port&&!official.search&&!official.hash&&booking.origin===official.origin&&
      /^\/golf-simulators?\/?$/u.test(booking.pathname);
  }catch{return false;}
}
export function playbyPointRouteAllowed(request: {
  url: string; method: string; type: string; body: string | null; headers: Record<string, string>;
}, scope: { root: string; widget: string | null; date: string; golfControlBound?: boolean }) {
  try {
    const url = new URL(request.url), root = new URL(scope.root), widget = scope.widget && parsePlaybyPointWidget(scope.widget);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return false;
    const api = widget && "https://app.playbypoint.com/v1/" + widget.facilityUuid + "/graphql";
    if (request.url === api && request.method === "POST") {
      const input = playbyPointReadInput(request.body, scope.golfControlBound);
      const bootstrap = input && Object.keys(input).length === 0 || isPlaybyPointPublicFacilityRead(request.body);
      const dated = input?.date && input.dateFrom && input.dateTo && input.date >= input.dateFrom && input.date <= input.dateTo &&
        (input.sport === undefined || input.date === scope.date);
      return Boolean((bootstrap || dated) && playbyPointPublicHeader(request.headers));
    }
    if (request.url === api && request.method === "OPTIONS") {
      return request.headers.origin === "https://greenfield.playbypoint.com" &&
        request.headers["access-control-request-method"] === "POST" && !request.body &&
        (request.headers["access-control-request-headers"] ?? "").split(",").every(key =>
          ["authorization", "content-type", "fooly"].includes(key.trim().toLowerCase()));
    }
    if (request.method !== "GET" || request.body || Object.keys(request.headers).some(key =>
      /^(?:authorization|proxy-authorization|token|x-api-key)$/iu.test(key))) return false;
    if (url.origin === root.origin && /^\/page_builder\/api\/facilities\/[A-Za-z0-9_-]{1,100}\/pages\/home$/u.test(url.pathname) &&
      !url.search && ["fetch", "xhr"].includes(request.type)) return true;
    if (request.type === "document") return request.url === scope.root || request.url === root.origin + "/book" ||
      /^\/book\/[A-Za-z0-9_-]{1,100}$/u.test(url.pathname) &&
        !/^\/book\/(?:checkout|cart|payment|session|account|login|confirm|cancel)$/iu.test(url.pathname) &&
        url.origin === root.origin && !url.search ||
      request.url === scope.widget;
    if (url.origin === "https://greenfield.playbypoint.com" && url.pathname === "/bootstrap-platform-auth.js" && !url.search) return true;
    return ["script", "stylesheet"].includes(request.type) &&
      [root.hostname, "greenfield.playbypoint.com", "assets.playbypoint.com"].includes(url.hostname) &&
      isSafeBrowserAssetUrl(request.url, request.type, "GET");
  } catch { return false; }
}
export async function readPlaybyPoint(source: PlaybyPointSource, input: AccessExecutionInput, deps: Dependencies,
  saved?: PlaybyPointMetadata) {
  if (!deps.localCapabilities?.includes("LOCAL_CHROME")) fail("LOCAL_CHROME_REQUIRED");
  if (!isPlaybyPointCandidate(source) || input.timeZone !== source.timeZone || input.durationMinutes !== 60) fail("ADAPTER_TARGET_MISMATCH");
  const remaining = Math.min(100_000, (deps.deadlineAt?.getTime() ?? Infinity) - Date.now());
  if (remaining <= 0) fail("DEADLINE_EXCEEDED");
  const controller = new AbortController(), signal = AbortSignal.any([controller.signal, AbortSignal.timeout(remaining)]);
  const queue = createSimulatorBrowserRequestQueue(deps.requestLease ?? runWithProviderRequestLease, signal);
  const officialUrl = dedicatedSimulatorSource(source)?source.bookingUrl:source.officialUrl!;
  const transport = createAddressPinnedPublicFetchTransport({ parseUrl: value => {
    if (value !== officialUrl) fail("UNSCOPED_ADAPTER_REQUEST"); return new URL(value);
  }, maxResponseBytes: 2_000_000, timeoutMs: 12_000, redirectLimit: 0 });
  const roots = await queue.run(new URL(officialUrl).hostname, async () => {
    const response = await transport(officialUrl, { method: "GET", credentials: "omit", redirect: "manual", signal });
    try {
      if (response.status !== 200 || !/text\/html/iu.test(response.headers.get("content-type") ?? "")) fail("PLAYBYPOINT_OFFICIAL_SOURCE_UNVERIFIED");
      const html=await response.text(),links=officialBookingLinks(html,officialUrl);
      return {links,bayCount:links.length===1?playbyPointOfficialSimulatorBayCount(html,officialUrl,links[0]):null};
    } finally { await response.body?.cancel().catch(() => {}); }
  }).catch(error => { controller.abort(); queue.dispose(); throw error; });
  if (roots.links.length !== 1 || source.bookingUrl !== officialUrl && new URL(source.bookingUrl).origin !== new URL(roots.links[0]).origin)
    { controller.abort(); queue.dispose(); fail("PLAYBYPOINT_OFFICIAL_SOURCE_UNVERIFIED"); }
  const root = roots.links[0], scope = { root, widget: null as string | null, date: input.date, golfControlBound:false };
  const proxy = await createNativePublicBrowserProxy({ signal, maxBytes: 24_000_000, maxConnections: 200 })
    .catch(error => { controller.abort(); queue.dispose(); throw error; });
  let browser: Browser | undefined;
  let phase = "LAUNCH", requestCount = 0, verifiedClient = false;
  let responseDiagnostic:ReturnType<typeof playbyPointOptionsDiagnostic>|undefined;
  const denied: Array<"GRAPHQL" | "DOCUMENT" | "ASSET" | "OTHER"> = [];
  const graphql: Array<ReturnType<typeof playbyPointReadDiagnostic> & { endpointMatches: boolean }> = [];
  try {
    browser = deps.launchBrowser ? await deps.launchBrowser(proxy.server) : await launchPublicReadBrowser({
      headless: process.platform !== "win32", ...(process.platform === "win32" ? { channel: "chrome" } : {}),
      proxy: { server: proxy.server, bypass: "<-loopback>" }, args: ["--disable-quic"], timeout: 30000,
    });
    const owned = browser;
    const abort = () => { void owned.close().catch(() => {}); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const context = await browser.newContext({ timezoneId: input.timeZone, locale: "en-US", serviceWorkers: "block", acceptDownloads: false });
      await context.routeWebSocket("**/*", socket => socket.close());
      const page = await context.newPage();
      await context.route("**/*", async route => {
        const request = route.request();
        let continued = false;
        try {
          signal.throwIfAborted();
          const headers = await request.allHeaders();
          const body = request.postData();
          if (request.method() === "POST" && /^\/v1\/[A-Za-z0-9-]{1,100}\/graphql$/u.test(new URL(request.url()).pathname)) {
            const widget = scope.widget && parsePlaybyPointWidget(scope.widget);
            graphql.push({ ...playbyPointReadDiagnostic(body, headers, scope.date),
              endpointMatches: Boolean(widget && request.url() === `https://app.playbypoint.com/v1/${widget.facilityUuid}/graphql`) });
            if (graphql.length > 3) graphql.shift();
          }
          if (++requestCount > 180 || !playbyPointRouteAllowed({ url: request.url(), method: request.method(),
            type: request.resourceType(), body, headers }, scope)) throw Error("PLAYBYPOINT_READ_REJECTED");
          const hostname = new URL(request.url()).hostname;
          await resolvePinnedPublicAddress(hostname); proxy.allowHostConnections(hostname);
          await queue.run(hostname.endsWith("playbypoint.com") ? "PLAYBYPOINT" : hostname, async () => {
            continued = true; await route.continue();
            const response = await request.response();
            const clientHash = playbyPointClientHash(request.url());
            if (clientHash && response?.status() === 200) {
              const bytes = await response.body();
              verifiedClient = bytes.length <= 2_000_000 && createHash("sha256").update(bytes).digest("hex") === clientHash;
            }
            if (response) await response.finished();
          }, undefined, request.method() === "GET" && ["script", "stylesheet"].includes(request.resourceType())
            ? new URL(request.url()).origin : undefined);
        } catch {
          denied.push(new URL(request.url()).pathname.endsWith("/graphql") ? "GRAPHQL"
            : request.resourceType() === "document" ? "DOCUMENT"
            : ["script", "stylesheet"].includes(request.resourceType()) ? "ASSET" : "OTHER");
          if (denied.length > 15) denied.shift();
          if (!continued) await route.abort().catch(() => {});
        }
      });
      phase = "IDENTITY";
      const landing = await page.goto(root, { waitUntil: "domcontentloaded", timeout: 30000 });
      if (landing?.status() !== 200 || page.url() !== root) fail("PLAYBYPOINT_IDENTITY_UNVERIFIED");
      // Public page-builder roots can leave h1 empty and put the venue in
      // h2. Accept one exact visible venue heading at either level; the full
      // street-address check below remains independently required.
      const heading = page.locator("h1:visible, h2:visible").filter({ hasText: new RegExp(`^\\s*${source.venueName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "u") });
      await heading.waitFor({ timeout: 15000 });
      const canonicalAddress = playbyPointStreetAddress(source.venueAddress!);
      const paragraphs = await page.locator("p").allTextContents();
      const addresses = paragraphs.map(value => playbyPointStreetAddress(value)).filter(Boolean);
      if (!canonicalAddress || !addresses.some(address => JSON.stringify(address) === JSON.stringify(canonicalAddress)) ||
        nameKey(await heading.innerText()) !== nameKey(source.venueName)) fail("PLAYBYPOINT_IDENTITY_UNVERIFIED");
      const entry = page.getByRole("link", { name: "Book Now", exact: true });
      const href = await entry.getAttribute("href");
      if (!href || !/^\/book\/[A-Za-z0-9_-]{1,100}$/u.test(href)) fail("PLAYBYPOINT_ENTRY_UNVERIFIED");
      await entry.click();
      const frameElement = page.locator('iframe[src^="https://greenfield.playbypoint.com/booking/select?"]');
      await frameElement.waitFor({ timeout: 15000 });
      scope.widget = await frameElement.getAttribute("src");
      const widget = scope.widget && parsePlaybyPointWidget(scope.widget);
      if (!widget) fail("PLAYBYPOINT_WIDGET_UNVERIFIED");
      // The frame navigation is withheld until its DOM URL is independently bound.
      const frameUrl = scope.widget!;
      await page.goto(frameUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
      const ui = page;
      const dateLabel = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" })
        .formatToParts(new Date(input.date + "T12:00:00Z"));
      const fields = Object.fromEntries(dateLabel.map(part => [part.type, part.value]));
      const dateButton = ui.getByRole("button", { name: `${fields.weekday} ${fields.day} ${fields.month}`.toUpperCase(), exact: true });
      const api = "https://app.playbypoint.com/v1/" + widget.facilityUuid + "/graphql";
      const responseFor = (predicate: (value: NonNullable<ReturnType<typeof playbyPointReadInput>>) => boolean) =>
        page.waitForResponse(response => response.url() === api && response.request().method() === "POST" &&
          response.request().frame() === page.mainFrame() && (() => { const value = playbyPointReadInput(response.request().postData(),scope.golfControlBound); return value !== null && predicate(value); })(),
        { timeout: 18000 });
      const readResponse = async (response: BrowserResponse): Promise<PlaybyPointOptions> => {
        if (!verifiedClient || response.status() !== 200 || !/application\/json/iu.test(response.headers()["content-type"] ?? "")) fail("PLAYBYPOINT_PUBLIC_READ_FAILED");
        const bytes = await response.body();
        if (bytes.length > 1_000_000) fail("PLAYBYPOINT_RESPONSE_LIMIT");
        let value:unknown;
        try { value=JSON.parse(bytes.toString("utf8")); }
        catch {responseDiagnostic=playbyPointOptionsDiagnostic(undefined);fail("PLAYBYPOINT_RESPONSE_JSON_UNVERIFIED");}
        responseDiagnostic=playbyPointOptionsDiagnostic(value);
        const parsed=playbyPointOptionsSchema.safeParse(value);
        if(!parsed.success)fail("PLAYBYPOINT_RESPONSE_SHAPE_UNVERIFIED");
        return parsed.data.data.whiteLabelFacility;
      };
      phase = "DATE_CONTROL";
      await dateButton.waitFor({ timeout: 20000 });
      phase = "DATE_CLICK";
      await dateButton.click();
      phase = "SIMULATOR_CONTROL";
      const sportControl=ui.getByRole("button", { name: /^(?:Simulator|Golf)$/u });
      await sportControl.waitFor({state:"visible",timeout:18000});
      if(!verifiedClient)fail("PLAYBYPOINT_CLIENT_UNVERIFIED");
      if(await sportControl.count()!==1 || !await sportControl.isVisible() || !await sportControl.isEnabled())
        fail("PLAYBYPOINT_SPORT_CONTROL_UNVERIFIED");
      const label=(await sportControl.innerText()).trim();
      if(label!=="Simulator" && label!=="Golf") fail("PLAYBYPOINT_SPORT_CONTROL_UNVERIFIED");
      // Private session state, set only from this exact visible enabled public
      // control after the fixed client digest and venue have been verified.
      scope.golfControlBound=label==="Golf";
      const publicOptions = responseFor(value => value.date === input.date &&
        (value.sport === "SIMULATOR" || scope.golfControlBound && value.sport === "GOLF") && value.hourStart === undefined);
      await sportControl.click();
      phase = "SIMULATOR_RESPONSE";
      const publicResponse=await publicOptions;
      const sport=playbyPointReadInput(publicResponse.request().postData(),scope.golfControlBound)?.sport;
      if(sport!=="SIMULATOR" && sport!=="GOLF") fail("PLAYBYPOINT_SPORT_CONTROL_UNVERIFIED");
      const options = await readResponse(publicResponse);
      const simulatorBayCount=roots.bayCount??undefined;
      const resources = playbyPointResourceSelection(options, { date: input.date, timeZone: source.timeZone,sport,simulatorBayCount });
      if (!resources.length) fail("PLAYBYPOINT_RESOURCES_UNVERIFIED");
      const metadata = playbyPointMetadataSchema.parse({ family: "PLAYBYPOINT", entryUrl: source.bookingUrl,
        warmTransport: "NATIVE_CHROME", requiredCapability: "LOCAL_CHROME",
        bookingRoot: root, widgetUrl: frameUrl, facilityUuid: widget.facilityUuid, facilityId: options.id, timeZone: options.bookingOptions.timeZone, resources });
      if (saved && JSON.stringify(metadata) !== JSON.stringify(saved)) fail("ADAPTER_CONFIGURATION_CHANGED");
      if (!deps.toInstant) return { metadata, slots: [] };
      const startSeconds = (clock: string) => { const [hours, minutes] = clock.split(":").map(Number); return hours * 3600 + minutes * 60; };
      const starts = options.bookingOptions.schedule.startOptions.filter(value => value.hourStart >= startSeconds(input.startTime) &&
        value.hourStart + 3600 <= startSeconds(input.endTime) && value.hourEnds.includes(value.hourStart + 3600));
      if (starts.length > 24) fail("PLAYBYPOINT_REQUEST_LIMIT");
      const slots = [];
      phase = "AVAILABILITY";
      for (const start of starts) {
        signal.throwIfAborted();
        const end = start.hourStart + 3600;
        const button = playbyPointHourLabel(start.hourStart,end),timeControl=ui.getByRole("button",{name:button,exact:true});
        if(await timeControl.count()!==1||!await timeControl.isVisible()||!await timeControl.isEnabled())fail("PLAYBYPOINT_TIME_LABEL_UNVERIFIED");
        const reply = responseFor(value => value.date === input.date && value.sport === sport &&
          value.hourStart === start.hourStart && value.hourEnd === end);
        await timeControl.click();
        const current = await readResponse(await reply);
        const available = playbyPointResourceSelection(current, { facilityId: metadata.facilityId, date: input.date,
          timeZone: input.timeZone, start: start.hourStart, end,sport,simulatorBayCount,boundResources:metadata.resources });
        for (const resource of available) {
          if (!metadata.resources.some(value => value.id === resource.id && value.name === resource.name)) fail("PLAYBYPOINT_RESOURCES_CHANGED");
          const bayControl=ui.getByRole("button",{name:resource.name,exact:true});
          if(await bayControl.count()!==1||!await bayControl.isVisible()||!await bayControl.isEnabled())fail("PLAYBYPOINT_SIMULATOR_BAYS_UNVERIFIED");
          const clock = (seconds: number) => String(Math.floor(seconds / 3600)).padStart(2,"0") + ":" + String(seconds % 3600 / 60).padStart(2,"0");
          const startsAt = deps.toInstant(`${input.date}T${clock(start.hourStart)}:00`, input).toISOString();
          const endsAt = deps.toInstant(`${input.date}T${clock(end)}:00`, input).toISOString();
          if (Date.parse(endsAt) - Date.parse(startsAt) !== 3600000) fail("PLAYBYPOINT_DURATION_UNVERIFIED");
          slots.push({ sourceId: `playbypoint-${metadata.facilityId}-${resource.id}-${startsAt}`, startsAt, endsAt,
            availableSpots: 1, capacity: null, bookingUrl: source.bookingUrl, resourceId: resource.id });
        }
        const resetControl=ui.getByRole("button",{name:button,exact:true});
        if(await resetControl.count()!==1||!await resetControl.isVisible()||!await resetControl.isEnabled())fail("PLAYBYPOINT_TIME_LABEL_UNVERIFIED");
        const cleared = responseFor(value => value.date === input.date && value.sport === sport && value.hourStart === undefined);
        await resetControl.click();
        const reset = await readResponse(await cleared);
        const resetResources=playbyPointResourceSelection(reset, { facilityId: metadata.facilityId, date: input.date, timeZone: input.timeZone,sport,simulatorBayCount });
        if(JSON.stringify(resetResources)!==JSON.stringify(metadata.resources))fail("PLAYBYPOINT_RESOURCES_CHANGED");
      }
      return { metadata, slots };
    } finally { signal.removeEventListener("abort", abort); }
  } catch (error) {
    const code = playbyPointFailureCode(error, phase);
    throw Object.assign(Error(code), { details: { phase, requestCount, denied, verifiedClient, graphql,
      ...(responseDiagnostic?{response:responseDiagnostic}:{}),
      errorKind: error instanceof Error ? error.name === "TimeoutError" ? "TIMEOUT" : "ERROR" : "UNKNOWN" } });
  } finally {
    controller.abort(); queue.dispose();
    await browser?.close().catch(() => {});
    await queue.waitForIdle();
    await proxy.close();
  }
}
