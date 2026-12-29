"use strict";

const DEFAULT_BACKEND_ORIGIN = "https://teetimespot.com";
const POLL_ALARM = "tee-time-spot-local-reader-poll";
const POLL_PERIOD_MINUTES = 0.5;
const MAX_CONCURRENT_JOBS = 2;
const BACKEND_FETCH_TIMEOUT_MS = 10_000;
const READER_CAPABILITIES = Object.freeze([
  ["OFFICIAL_SOURCE_RENDERED", 3],
  ["CPS_RENDERED", 2],
  ["CHRONOGOLF_RENDERED", 1],
  ["TENFORE_RENDERED", 2],
  ["EZLINKS_RENDERED", 1],
  ["WEBTRAC_RENDERED", 1],
  ["MEMBERSPORTS_RENDERED", 1],
  ["TEEITUP_RENDERED", 2],
  ["NOTEEFY_RENDERED", 1],
  ["PUBLIC_SHEET_RENDERED", 1],
  ["PROPHET_FREAR_RENDERED", 4]
]);
// Use the same packaged validators before opening a tab and when reading it.
importScripts("prophet-reader.js", "membersports-reader.js");
let pollInProgress = false;
let reloading = false;
let refillRequested = false;
let pendingJobsOperation = Promise.resolve();
const pendingResultSubmissions = new Map();

function isAllowlistedCpsJob(job) {
  try {
    if (
      !/^cps:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cps\.golf$/u.test(
        job?.courseKey || ""
      ) ||
      typeof job.courseName !== "string" ||
      job.courseName.trim().length === 0 ||
      job.courseName.length > 160 ||
      !Array.isArray(job.cardTextIncludes) ||
      job.cardTextIncludes.length !== 0
    ) {
      return false;
    }
    const hostname = job.courseKey.slice("cps:".length);
    const url = new URL(job.bookingUrl);
    return (
      url.protocol === "https:" &&
      url.hostname === hostname &&
      /^\/onlineresweb\/search-teetime\/?$/u.test(url.pathname) &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

function isAllowlistedTenForeJob(job) {
  try {
    if (
      !/^tenfore:[a-z0-9][a-z0-9-]{0,127}$/u.test(job?.courseKey || "") ||
      typeof job.courseName !== "string" ||
      job.courseName.trim().length === 0 ||
      job.courseName.length > 160 ||
      !Array.isArray(job.cardTextIncludes) ||
      job.cardTextIncludes.length !== 0 ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(job.targetDate || "")
    ) {
      return false;
    }
    const tenant = job.courseKey.slice("tenfore:".length);
    const url = new URL(job.bookingUrl);
    return (
      url.protocol === "https:" &&
      url.hostname === "fox.tenfore.golf" &&
      url.pathname === `/${tenant}` &&
      url.searchParams.get("date") === job.targetDate &&
      Array.from(url.searchParams.keys()).every((key) => key === "date") &&
      url.username === "" &&
      url.password === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}

function isAllowlistedChronogolfJob(job) {
  try {
    if (
      !/^chronogolf:[a-z0-9][a-z0-9-]{0,127}$/u.test(job?.courseKey || "") ||
      typeof job.courseName !== "string" ||
      job.courseName.trim().length === 0 ||
      job.courseName.length > 160 ||
      !Array.isArray(job.cardTextIncludes) ||
      job.cardTextIncludes.length !== 0 ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(job.targetDate || "")
    ) {
      return false;
    }
    const slug = job.courseKey.slice("chronogolf:".length);
    const url = new URL(job.bookingUrl);
    return (
      url.protocol === "https:" &&
      url.hostname === "www.chronogolf.com" &&
      url.pathname === `/club/${slug}` &&
      url.searchParams.get("date") === job.targetDate &&
      url.searchParams.get("step") === "teetimes" &&
      Array.from(url.searchParams.keys()).every((key) =>
        ["date", "step"].includes(key)
      ) &&
      url.username === "" &&
      url.password === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}

function isSafeEzLinksHostname(hostname) {
  if (
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ezlinksgolf\.com$/u.test(hostname)
  ) {
    return false;
  }
  const tenant = hostname.slice(0, -".ezlinksgolf.com".length);
  return !new Set([
    "admin",
    "api",
    "auth",
    "blog",
    "careers",
    "config",
    "contact",
    "corporate",
    "dev",
    "help",
    "marketing",
    "shop",
    "store",
    "support"
  ]).has(tenant);
}

function isAllowlistedEzLinksJob(job) {
  try {
    if (
      !/^ezlinks:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ezlinksgolf\.com$/u.test(
        job?.courseKey || ""
      ) ||
      typeof job.courseName !== "string" ||
      job.courseName.trim().length === 0 ||
      job.courseName.length > 160 ||
      !Array.isArray(job.cardTextIncludes) ||
      job.cardTextIncludes.length !== 0 ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(job.targetDate || "")
    ) {
      return false;
    }
    const hostname = job.courseKey.slice("ezlinks:".length);
    const url = new URL(job.bookingUrl);
    return (
      isSafeEzLinksHostname(hostname) &&
      url.protocol === "https:" &&
      url.hostname === hostname &&
      url.pathname === "/index.html" &&
      url.search === "" &&
      url.hash === "#!/search" &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

function isAllowlistedWebTracJob(job) {
  try {
    if (
      !/^webtrac:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myvscloud\.com$/u.test(
        job?.courseKey || ""
      ) ||
      typeof job.courseName !== "string" ||
      job.courseName.trim().length === 0 ||
      job.courseName.length > 160 ||
      !Array.isArray(job.cardTextIncludes) ||
      job.cardTextIncludes.length !== 0 ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(job.targetDate || "") ||
      !Number.isInteger(job.players) ||
      job.players < 1 ||
      job.players > 4
    ) {
      return false;
    }
    const hostname = job.courseKey.slice("webtrac:".length);
    const url = new URL(job.bookingUrl);
    const allowedKeys = new Set([
      "Action",
      "begindate",
      "begintime",
      "display",
      "grwebsearch_buttonsearch",
      "module",
      "numberofplayers",
      "page",
      "search"
    ]);
    if (url.port) return false;
    if (url.searchParams.has("secondarycode")) {
      if (!/^[1-9]\d{0,8}$/.test(url.searchParams.get("secondarycode")) ||
          !/^(9|18)$/.test(url.searchParams.get("numberofholes"))) return false;
      allowedKeys.add("secondarycode");
      allowedKeys.add("numberofholes");
    }
    const [year, month, day] = job.targetDate.split("-");
    return (
      url.protocol === "https:" &&
      url.hostname === hostname &&
      url.pathname === "/webtrac/web/search.html" &&
      url.searchParams.size === allowedKeys.size &&
      Array.from(allowedKeys).every((key) => url.searchParams.has(key)) &&
      Array.from(url.searchParams.keys()).every((key) =>
        allowedKeys.has(key)
      ) &&
      url.searchParams.get("Action") === "Start" &&
      url.searchParams.get("begindate") === `${month}/${day}/${year}` &&
      url.searchParams.get("begintime") === "12:00 am" &&
      url.searchParams.get("display") === "Detail" &&
      url.searchParams.get("grwebsearch_buttonsearch") === "yes" &&
      url.searchParams.get("module") === "GR" &&
      url.searchParams.get("numberofplayers") === String(job.players) &&
      url.searchParams.get("page") === "1" &&
      url.searchParams.get("search") === "yes" &&
      url.username === "" &&
      url.password === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}

function isAllowlistedProphetJob(job) {
  return globalThis.TeeTimeSpotProphetReader.isAllowedPageUrl(job, job?.bookingUrl);
}

function isAllowlistedMemberSportsJob(job) {
  return globalThis.TeeTimeSpotMemberSportsReader.isAllowedPageUrl(job, job?.bookingUrl);
}

function isPublicSheetJob(job) {
  return Array.isArray(job?.cardTextIncludes) && !job.cardTextIncludes.length &&
    /^\d{4}-\d{2}-\d{2}$/.test(job.targetDate) && (
    (job.courseKey==="falcon" && job.courseName==="Falcon Crest Golf Club" && job.bookingUrl==="https://valorclubs.com/A_master/ui/publicteetime/dashboard.aspx") ||
    (job.courseKey==="lakeside" && job.courseName==="Lakeside Village Golf & Athltc" &&
      job.bookingUrl==="https://www.golfnow.com/tee-times/facility/15905-lakeside-village-golf-athletic-club/search#date="+new Date(job.targetDate+"T12:00Z")
        .toLocaleDateString("en-US",{timeZone:"UTC",month:"short",day:"numeric",year:"numeric"}).replace(",","").replaceAll(" ","+")) ||
    (job.courseKey==="papillion" && job.courseName==="Eagle Hills Golf Course" && job.bookingUrl==="https://www.golfrev.com/go/tee_times/?htc=73&courseid=2054&fromiframe=yes") ||
    (job.courseKey==="trailhead" && job.courseName==="Trailhead Golf Course" && job.bookingUrl==="https://www.golfrev.com/go/tee_times/?htc=263&courseid=3811&r=1") ||
    (job.courseKey==="meadows" && job.courseName==="The Meadows" && job.bookingUrl==="https://moorheadgolf.activityreg.com/teeTimes"));
}
function isAllowlistedNoteefyJob(job) {
  return /^noteefy:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(job?.courseKey) &&
    typeof job.courseName==="string" && job.courseName.trim() && job.courseName.length<=160 &&
    Array.isArray(job.cardTextIncludes) && job.cardTextIncludes.length===0 &&
    /^\d{4}-\d{2}-\d{2}$/.test(job.targetDate) &&
    job.bookingUrl==="https://booking.noteefy.app/e/"+job.courseKey.slice(8)+"?date="+job.targetDate;
}

function isAllowlistedTeeItUpJob(job) {
  try {
    const match =
      /^teeitup:([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.book\.teeitup\.(?:com|golf)):(root|[1-9]\d{0,9})$/u.exec(
        job?.courseKey || ""
      );
    if (
      !match ||
      (match[2] !== "root" && Number(match[2]) > 2_147_483_647) ||
      typeof job.courseName !== "string" ||
      job.courseName.trim().length === 0 ||
      job.courseName.length > 160 ||
      !Array.isArray(job.cardTextIncludes) ||
      job.cardTextIncludes.length !== 0 ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(job.targetDate || "")
    ) {
      return false;
    }
    const url = new URL(job.bookingUrl);
    const allowedKeys = new Set(["course", "date", "max"]);
    const entries = [...url.searchParams.entries()];
    const keys = new Set(entries.map(([key]) => key));
    return (
      url.protocol === "https:" &&
      url.hostname === match[1] &&
      ["/", "/teetimes"].includes(url.pathname) &&
      url.searchParams.get("date") === job.targetDate &&
      url.searchParams.get("max") === "999999" &&
      (match[2] === "root" || url.searchParams.get("course") === match[2]) &&
      keys.size === entries.length &&
      entries.every(([key]) => allowedKeys.has(key)) &&
      url.username === "" &&
      url.password === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}

function isSafeOfficialSourceUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === "https://parks.cityofomaha.org" && !url.username && !url.password &&
      !url.search && !url.hash && /^\/[a-z0-9/-]*$/u.test(url.pathname) &&
      !/(?:login|signin|account|checkout|reserve|payment|captcha|challenge)/iu.test(url.pathname);
  } catch { return false; }
}

function isAllowlistedOfficialSourceJob(job) {
  try {
    const retained = new URL(job.course.website);
    if (retained.protocol === "http:") retained.protocol = "https:";
    return job.purpose === "OFFICIAL_SOURCE_DISCOVERY" &&
      job.courseKey === "official-source:parks.cityofomaha.org" &&
      /^[a-f0-9]{64}$/u.test(job.contextKey) && isSafeOfficialSourceUrl(job.sourceUrl) &&
      job.bookingUrl === job.sourceUrl && retained.href === job.sourceUrl &&
      ["id", "name", "address", "city", "stateCode", "timeZone"].every(key =>
        typeof job.course[key] === "string" && job.course[key].trim().length > 0 && job.course[key].length <= 500) &&
      Date.parse(job.expiresAt) > Date.now() &&
      Date.parse(job.requestedAt) <= Date.now() && Date.parse(job.expiresAt) > Date.parse(job.requestedAt) &&
      Date.parse(job.expiresAt) - Date.parse(job.requestedAt) <= 300_000;
  } catch { return false; }
}

function isAllowlistedJob(job) {
  try {
    const required = job?.requiredCapability;
    if (
      !required ||
      typeof required.key !== "string" ||
      !Number.isInteger(required.parserVersion) ||
      !READER_CAPABILITIES.some(
        ([key, parserVersion]) =>
          key === required.key && parserVersion >= required.parserVersion
      )
    ) {
      return false;
    }
    const expectedCapability = [
      [j => j.purpose==="OUTDOOR_DIRECTORY" && j.courseKey==="directory:"+j.directory &&
        ((j.directory==="albuquerque" && j.bookingUrl==="https://nmalbuquerqueweb.myvscloud.com/webtrac/web/splash.html?ccode=PRDgolf") ||
         (j.directory==="omaha" && j.bookingUrl==="https://parks.omaha.gov/golf-course/")) &&
        Date.parse(j.expiresAt)>Date.now() && Date.parse(j.requestedAt)<=Date.now() &&
        Date.parse(j.expiresAt)-Date.parse(j.requestedAt)<=300000,"OFFICIAL_SOURCE_RENDERED",3],
      [isAllowlistedOfficialSourceJob, "OFFICIAL_SOURCE_RENDERED", 1, 2],
      [isAllowlistedCpsJob, "CPS_RENDERED", 1, 2],
      [isAllowlistedChronogolfJob, "CHRONOGOLF_RENDERED", 1],
      // Parser v2 can safely finish v1 jobs during an extension-first rollout.
      [isAllowlistedTenForeJob, "TENFORE_RENDERED", 1, 2],
      [isAllowlistedEzLinksJob, "EZLINKS_RENDERED", 1],
      [isAllowlistedWebTracJob, "WEBTRAC_RENDERED", 1],
      [isAllowlistedMemberSportsJob, "MEMBERSPORTS_RENDERED", 1],
      [isAllowlistedTeeItUpJob, "TEEITUP_RENDERED", 2],
      [isAllowlistedNoteefyJob, "NOTEEFY_RENDERED", 1],
      [isPublicSheetJob, "PUBLIC_SHEET_RENDERED", 1],
      [isAllowlistedProphetJob, "PROPHET_FREAR_RENDERED", 4]
    ].find(([isAllowlisted]) => isAllowlisted(job));
    return Boolean(
      expectedCapability &&
        required.key === expectedCapability[1] &&
        required.parserVersion >= expectedCapability[2] &&
        required.parserVersion <= (expectedCapability[3] ?? expectedCapability[2])
    );
  } catch {
    return false;
  }
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    ""
  );
}

async function hmacHex(secret, value) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return bytesToHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value))
    )
  );
}

async function getSettings() {
  const settings = await chrome.storage.local.get([
    "enabled",
    "backendOrigin",
    "deviceId",
    "deviceToken"
  ]);
  return {
    enabled: settings.enabled === true,
    backendOrigin: settings.backendOrigin || DEFAULT_BACKEND_ORIGIN,
    deviceId: settings.deviceId || "",
    deviceToken: (settings.deviceToken || "").replace(/^\uFEFF/u, "").trim()
  };
}

async function signedFetch(path, options = {}) {
  const settings = await getSettings();
  const method = options.method || "GET";
  const body = options.body || "";
  const timestamp = String(Date.now());
  const signature = await hmacHex(
    settings.deviceToken,
    `${method}\n${path}\n${timestamp}\n${body}`
  );
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort("Local reader backend request timed out."),
    BACKEND_FETCH_TIMEOUT_MS
  );
  try {
    const response = await fetch(`${settings.backendOrigin}${path}`, {
      method,
      body: body || undefined,
      headers: {
        "content-type": "application/json",
        "x-local-reader-timestamp": timestamp,
        "x-local-reader-signature": signature,
        ...(options.leaseToken
          ? { "x-local-reader-lease": options.leaseToken }
          : {})
      },
      cache: "no-store",
      signal: controller.signal
    });
    if (options.expectJson === true) {
      return {
        response,
        payload: response.ok ? await response.json() : null
      };
    }
    return response;
  } finally {
    clearTimeout(timeoutId);
  }
}

// finishJob immediately polls for more work. Keep the last directory result
// visible through an empty refill without hiding a new job or poll failure.
let directoryStatusUntil = 0;
async function setLastStatus(status, detail, directory = false) {
  if (status === "IDLE" && Date.now() < directoryStatusUntil) return;
  directoryStatusUntil = directory ? Date.now() + 60_000 : 0;
  await chrome.storage.local.set({
    lastStatus: status,
    lastDetail: detail,
    lastStatusAt: new Date().toISOString()
  });
}

async function pendingJobs() {
  const stored = await chrome.storage.local.get("pendingJobs");
  return stored.pendingJobs || {};
}

async function savePendingJobs(jobs) {
  await chrome.storage.local.set({ pendingJobs: jobs });
}

function withPendingJobsLock(operation) {
  const current = pendingJobsOperation.then(operation);
  pendingJobsOperation = current.then(
    () => undefined,
    () => undefined
  );
  return current;
}

async function readPendingJobsSnapshot() {
  return withPendingJobsLock(() => pendingJobs());
}

async function mutatePendingJobs(mutator) {
  return withPendingJobsLock(async () => {
    const jobs = await pendingJobs();
    const mutation = await mutator(jobs);
    if (mutation.changed) await savePendingJobs(jobs);
    return mutation.value;
  });
}

// CPS sometimes redirects a signed-out calendar to an email prompt. Never
// inject a script there. Only report the route for our own still-leased tab,
// without reading the form, its contents or returning any query parameters.
function cpsEmailGate(job, url) {
  if (!isAllowlistedCpsJob(job) || !isAllowlistedJob(job)) return null;
  try {
    const page = new URL(url);
    if (page.origin !== new URL(job.bookingUrl).origin || page.username || page.password ||
        page.pathname !== "/onlineresweb/auth/verify-email" ||
        page.searchParams.get("returnUrl") !== "/search-teetime") return null;
    return {
      courseKey: job.courseKey, status: "PAGE_MISMATCH", observedAt: new Date().toISOString(),
      pageUrl: page.origin + page.pathname, pageTitle: "Email verification required",
      slots: [], readerVersion: "cps-access-v1"
    };
  } catch { return null; }
}

async function wakePendingTab(tabId) {
  const jobs = await readPendingJobsSnapshot();
  const pending = jobs[String(tabId)];
  if (!pending || pending.result) return;
  try {
    if (pending.closeTabOnFinish === true && isAllowlistedCpsJob(pending.job)) {
      const tab = await chrome.tabs.get(tabId);
      const gate = cpsEmailGate(pending.job, tab.url);
      if (gate) return await finishJob(tabId, gate, pending.job);
    }
    await chrome.tabs.sendMessage(tabId, { type: "LOCAL_READER_WAKE" });
  } catch {
    // The content script also retries while the tab-to-job mapping settles.
  }
}

function isReusableEzLinksTab(job, tab) {
  try {
    if (!isAllowlistedEzLinksJob(job) || !tab?.id || !tab.url) return false;
    const hostname = job.courseKey.slice("ezlinks:".length);
    const url = new URL(tab.url);
    return (
      url.protocol === "https:" &&
      url.hostname === hostname &&
      url.pathname === "/index.html" &&
      url.hash === "#!/search" &&
      url.username === "" &&
      url.password === "" &&
      [...url.searchParams.keys()].every((key) => key.startsWith("__cf_chl_"))
    );
  } catch {
    return false;
  }
}

async function findReusableEzLinksTab(job) {
  if (!isAllowlistedEzLinksJob(job)) return null;
  const hostname = job.courseKey.slice("ezlinks:".length);
  const tabs = await chrome.tabs.query({ url: `https://${hostname}/*` });
  return (
    tabs
      .filter((tab) => isReusableEzLinksTab(job, tab))
      .sort(
        (left, right) => (right.lastAccessed || 0) - (left.lastAccessed || 0)
      )[0] || null
  );
}

// Never create a desktop window, even briefly. Pin fallback tabs to a known
// normal window so closing it between the claim and tab creation fails closed.
async function readerDestination() {
  if (chrome.runtime.getURL) {
    const file = chrome.runtime.getURL("background-reader.json");
    const config = await fetch(file, { cache: "no-store" }).then(r => r.json()).catch(() => null);
    if (config) {
      if (!/^[a-f0-9]{64}$/.test(config.key)) throw Error("Invalid background reader configuration.");
      const ready = await backgroundRequest(config.key, { ready: true });
      if (ready.version !== chrome.runtime.getManifest().version) throw Error("Background reader updating.");
      return { key: config.key };
    }
  }
  const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  const normal = windows.filter(w => w?.type === "normal" && w.incognito === false &&
    Number.isInteger(w.id) && w.id > 0);
  const window = normal.find(w => w.focused) || normal[0];
  return window ? { windowId: window.id } : null;
}

async function backgroundRequest(key, payload) {
  const nonce = crypto.randomUUID();
  const body = JSON.stringify({ ...payload, nonce });
  const signature = await hmacHex(key, "request\n" + body);
  const response = await fetch("http://127.0.0.1:4318/read", {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(18000), body: JSON.stringify({ body, signature })
  });
  if (!response.ok) throw Error("Background browser unavailable.");
  const reply = await response.json();
  if (typeof reply.body !== "string" || reply.body.length > 262144 ||
      reply.signature !== await hmacHex(key, "response\n" + nonce + "\n" + reply.body)) {
    throw Error("Unexpected background reply.");
  }
  return JSON.parse(reply.body);
}

function omahaJob(job) {
  return job?.purpose==="OUTDOOR_DIRECTORY" && job.directory==="omaha" &&
    job.courseKey==="directory:omaha" && job.bookingUrl==="https://parks.omaha.gov/golf-course/";
}

// Only classify the disposable tab opened by this worker. No navigation
// target, title or page content may leave Chrome in a failure report.
async function unfinishedDirectory(tabId, job) {
  const tab=await chrome.tabs.get(tabId).catch(()=>null);
  const readDiagnostic=!tab || tab.id!==tabId ? "TAB_UNAVAILABLE" :
    tab.status==="loading" ? "STILL_LOADING" :
    tab.url!==job.bookingUrl ? "ROUTE_CHANGED" : "NO_CALLBACK";
  const current=(await readPendingJobsSnapshot())[tabId];
  if(!current?.isolated || current.job.id!==job.id ||
      !(Math.min(Date.parse(job.leaseExpiresAt),Date.parse(job.expiresAt))>Date.now()))
    throw Error("Directory assignment changed.");
  return current.result ?? {purpose:"OUTDOOR_DIRECTORY",directory:"omaha",jobId:job.id,
    readerVersion:"directory-v1",observedAt:new Date().toISOString(),paused:false,entries:[],
    readFailure:"NO_RESULT",readDiagnostic};
}

// This entry point is called only inside a fresh unpaired, headless browser.
// Content scripts and the allowlist are the same as the installed reader.
globalThis.readIsolatedCourse = async function readIsolatedCourse(job) {
  const settings = await getSettings();
  if (settings.enabled || settings.deviceToken || job.leaseToken || !isAllowlistedJob(job) ||
      !(Date.parse(job.leaseExpiresAt) > Date.now()) || !(Date.parse(job.expiresAt) > Date.now())) {
    throw Error("Invalid isolated read.");
  }
  // Leave time to report a diagnostic before the helper's 32-second cutoff.
  const diagnoseAt=omahaJob(job) ? Date.now()+30_500 : Infinity;
  const tab = await chrome.tabs.create({ url: job.bookingUrl, active: false });
  await mutatePendingJobs(jobs => {
    jobs[tab.id] = { job, isolated: true, openedAt: new Date().toISOString(), closeTabOnFinish: true };
    return { changed: true };
  });
  await wakePendingTab(tab.id);
  while (Date.now() < Math.min(Date.parse(job.leaseExpiresAt), Date.parse(job.expiresAt))) {
    const pending = (await readPendingJobsSnapshot())[tab.id];
    if (pending?.result) return pending.result;
    if(Date.now()>=diagnoseAt)return unfinishedDirectory(tab.id,job);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw Error("Isolated read expired.");
};

const runningBackgroundReads = new Set();
async function readInBackground(slot, pending, key) {
  const { job, backgroundId } = pending;
  if (runningBackgroundReads.has(backgroundId)) return;
  runningBackgroundReads.add(backgroundId);
  try {
    // Keep the real job ID, lease, credentials and all recipient data here.
    const observation = { id: backgroundId };
    for (const field of ["purpose", "directory", "courseKey", "bookingUrl", "courseName",
      "targetDate", "players", "requestedAt", "expiresAt", "leaseExpiresAt",
      "historyWindowCheck", "courseRules", "cardTextIncludes", "requiredCapability",
      "sourceUrl", "contextKey", "course"]) {
      if (job[field] !== undefined) observation[field] = job[field];
    }
    const deadline = Math.min(Date.parse(job.leaseExpiresAt), Date.parse(job.expiresAt));
    while (Date.now() < deadline) {
      const reply = await backgroundRequest(key, { job: observation });
      if (reply.pending === true) continue;
      if (reply.id !== backgroundId || !reply.result || Date.now() >= deadline) {
        throw Error("Background read unavailable.");
      }
      const result = { ...reply.result };
      if(omahaJob(job) && (result.jobId!==backgroundId || result.purpose!==job.purpose ||
          result.directory!==job.directory))throw Error("Directory reply mismatch.");
      if ("jobId" in result) result.jobId = job.id;
      await finishJob(slot, result, job);
      return;
    }
  } catch {
    await setLastStatus("RETRYING", "Waiting for the background browser.");
  } finally {
    runningBackgroundReads.delete(backgroundId);
  }
}

async function cleanStalePendingJobs() {
  return mutatePendingJobs(async (jobs) => {
    const now = Date.now();
    let changed = false;
    let removedCount = 0;
    for (const [tabId, pending] of Object.entries(jobs)) {
      const openedAt = Date.parse(pending.openedAt || "");
      const expiresAt = Date.parse(pending.job?.expiresAt || "");
      const leaseExpiresAt = Date.parse(pending.job?.leaseExpiresAt || "");
      let tabExists = true;
      try {
        if (!pending.backgroundId) await chrome.tabs.get(Number(tabId));
      } catch {
        tabExists = false;
      }
      if (
        (!tabExists && !pending.result) ||
        (Number.isFinite(leaseExpiresAt) && leaseExpiresAt <= now) ||
        (!Number.isFinite(leaseExpiresAt) &&
          Number.isFinite(openedAt) &&
          openedAt + 170_000 <= now) ||
        (Number.isFinite(expiresAt) && expiresAt <= now)
      ) {
        delete jobs[tabId];
        changed = true;
        removedCount += 1;
        if (tabExists && pending.closeTabOnFinish !== false) {
          await closePendingTab(Number(tabId));
        }
      }
    }
    return { changed, value: removedCount };
  });
}

async function closePendingTab(tabId) {
  try {
    await chrome.tabs.remove(tabId);
  } catch {
    // The operator may already have closed the worker-created tab.
  }
}

async function submitPendingResult(tabId, pending) {
  const result = pending.result;
  if (!result) return false;
  const jobId = pending.job.id;
  const activeSubmission = pendingResultSubmissions.get(jobId);
  if (activeSubmission) return activeSubmission;

  const submission = (async () => {
    const body = JSON.stringify({ ...result, jobId });
    const path = `/api/local-reader/jobs/${encodeURIComponent(jobId)}/result`;
    const response = await signedFetch(path, {
      method: "POST",
      body,
      leaseToken: pending.job.leaseToken
    });
    const invalid = response.status === 422 &&
      (await response.json().catch(() => null))?.code === "INVALID_READER_RESULT";
    if (!response.ok && !invalid) {
      throw new Error(`Result API returned ${response.status}`);
    }
    await mutatePendingJobs((jobs) => {
      const current = jobs[String(tabId)]?.job;
      if (current?.id !== jobId || current.leaseToken !== pending.job.leaseToken) {
        return { changed: false, value: false };
      }
      delete jobs[String(tabId)];
      return { changed: true, value: true };
    });
    if (invalid) {
      await setLastStatus("RESULT_REJECTED", "Invalid calendar evidence. No times were recorded.");
      return true;
    }
    if (result.purpose === "OUTDOOR_DIRECTORY") {
      const detail = result.readFailure === "HTTP_403" ? "The city directory refused the browser request (HTTP 403)." :
        result.readFailure ? "The reader could not verify the city directory." :
        result.paused ? "The city reported a pause in online reservations." :
        "Directory observation submitted. Availability still needs verification.";
      await setLastStatus(result.readFailure || "COMPLETED", detail, true);
      return true;
    }
    const sourceResult = result.purpose === "OFFICIAL_SOURCE_DISCOVERY";
    const resultDetail = sourceResult ? "Official course source observation submitted." :
      result.status === "AVAILABLE" || result.status === "NO_AVAILABILITY"
        ? `${pending.job.courseKey} ${pending.job.targetDate}: ${result.slots.length} slots`
        : `${pending.job.courseKey} ${pending.job.targetDate}: ${result.pageTitle}`;
    await setLastStatus(
      sourceResult || result.status === "AVAILABLE" || result.status === "NO_AVAILABILITY"
        ? "COMPLETED"
        : pending.job.historyWindowCheck && result.readerVersion === "chronogolf-history-window-v1"
        ? "NOT_OPEN"
        : result.status,
      resultDetail
    );
    return true;
  })();
  pendingResultSubmissions.set(jobId, submission);
  try {
    return await submission;
  } finally {
    if (pendingResultSubmissions.get(jobId) === submission) {
      pendingResultSubmissions.delete(jobId);
    }
  }
}

async function finishJob(tabId, result, expectedJob, sender) {
  const pending = await mutatePendingJobs((jobs) => {
    const current = jobs[String(tabId)];
    if (!current) return { changed: false, value: null };
    if(!expectedJob && (omahaJob(current.job) || result?.directory==="omaha") &&
        (!omahaJob(current.job) || !chrome.runtime.id || sender?.id!==chrome.runtime.id ||
         sender?.frameId!==0 || sender?.url!==current.job.bookingUrl || sender?.tab?.id!==tabId ||
         result?.jobId!==current.job.id || result?.directory!=="omaha" || result?.purpose!==current.job.purpose ||
         !(Math.min(Date.parse(current.job.leaseExpiresAt),Date.parse(current.job.expiresAt))>Date.now())))
      return {changed:false,value:null};
    if (expectedJob && (current.result || current.job.id !== expectedJob.id ||
        current.job.leaseToken !== expectedJob.leaseToken ||
        !(Date.parse(current.job.leaseExpiresAt || current.job.expiresAt) > Date.now()))) {
      return { changed: false, value: null };
    }
    if (current.result) return { changed: false, value: current };
    jobs[String(tabId)] = { ...current, result };
    return { changed: true, value: jobs[String(tabId)] };
  });
  if (!pending || pending.isolated) return;

  try {
    if (!await submitPendingResult(tabId, pending)) return;
  } catch (error) {
    await setLastStatus(
      "RESULT_FAILED",
      error instanceof Error ? error.message : String(error)
    );
    return;
  } finally {
    if (pending.closeTabOnFinish !== false) await closePendingTab(tabId);
  }
  // A signed submission released capacity. Pick up waiting courses without
  // waiting for the next alarm, even if another tab finished concurrently.
  if (pollInProgress) refillRequested = true;
  else void poll();
}

async function observeOfficialSourcePage(tabId, senderUrl, message) {
  let observedUrl = senderUrl;
  if (message.page?.status === "ACCESS_RESTRICTED" && !isSafeOfficialSourceUrl(senderUrl)) {
    try {
      const denied = new URL(senderUrl);
      if (denied.searchParams.getAll("bm-verify").length === 1 &&
        [...denied.searchParams.keys()].every(key => key === "bm-verify")) {
        denied.search = "";
        observedUrl = denied.href;
      }
    } catch { return; }
  }
  const action = await mutatePendingJobs(jobs => {
    const pending = jobs[String(tabId)];
    if (!pending || pending.result || pending.job.id !== message.jobId ||
      !isAllowlistedOfficialSourceJob(pending.job) || !isSafeOfficialSourceUrl(observedUrl) ||
      message.page?.pageUrl !== observedUrl) return { changed: false, value: null };
    const key = value => value.replace(/\/$/u, "");
    const traversal = pending.sourceTraversal || { pages: [], queue: [], depth: 0, requestedUrl: pending.job.sourceUrl };
    // A retained root may redirect within this origin; later navigation may
    // only canonicalize a trailing slash on the course-specific chosen link.
    if ((traversal.pages.length && key(traversal.requestedUrl) !== key(observedUrl)) ||
      traversal.pages.some(page => key(page.pageUrl) === key(observedUrl)) || traversal.pages.length >= 12) {
      return { changed: false, value: null };
    }
    const page = message.page;
    if (page.status === "ACCESS_RESTRICTED" && (page.courseName || page.street || page.city || page.stateCode ||
      page.bookingLinks?.length || page.nextUrls?.length)) return { changed: false, value: null };
    if (!Array.isArray(page.nextUrls) || page.nextUrls.length > 12 ||
      !page.nextUrls.every(isSafeOfficialSourceUrl) || !Array.isArray(page.bookingLinks)) {
      return { changed: false, value: null };
    }
    traversal.pages.push(page);
    if (page.status !== "ACCESS_RESTRICTED" && traversal.depth < 2) {
      for (const url of page.nextUrls) {
        if (!traversal.pages.some(seen => key(seen.pageUrl) === key(url)) &&
          !traversal.queue.some(queued => key(queued.url) === key(url))) {
          traversal.queue.push({ url, depth: traversal.depth + 1 });
        }
      }
    }
    const next = page.status !== "ACCESS_RESTRICTED" && page.bookingLinks.length === 0 &&
      traversal.pages.length < 12 ? traversal.queue.shift() : null;
    if (next) {
      traversal.depth = next.depth; traversal.requestedUrl = next.url;
      pending.sourceTraversal = traversal;
      return { changed: true, value: { url: next.url } };
    }
    pending.sourceTraversal = traversal;
    return { changed: true, value: { result: { purpose: "OFFICIAL_SOURCE_DISCOVERY",
      jobId: pending.job.id, contextKey: pending.job.contextKey, readerVersion: "official-source-v1",
      observedAt: new Date().toISOString(), pages: traversal.pages } } };
  });
  if (action?.url) await chrome.tabs.update(tabId, { url: action.url });
  else if (action?.result) await finishJob(tabId, action.result);
}

// The local installer publishes a short-lived request in the unpacked
// directory. Never send reader settings, job data or credentials to it.
async function updateWhenIdle(jobs) {
  if (!chrome.runtime.getURL) return false;
  try {
    const read = async file => (await fetch(chrome.runtime.getURL(file), {
      cache: "no-store", signal: AbortSignal.timeout(2000)
    })).json();
    const { version, nonce, until } = await read("update-request.json");
    const current = chrome.runtime.getManifest().version;
    if (!/^\d+\.\d+\.\d+$/.test(version) ||
        version.localeCompare(current, "en", { numeric: true }) <= 0 ||
        !/^[a-f0-9]{48}$/.test(nonce) || !Number.isSafeInteger(until) ||
        until > Date.now() + 300000) return false;
    const installed = (await read("manifest.json")).version;
    if (installed !== version && until <= Date.now()) return false;
    // Stop refilling both slots. Poll still cleans up expired tabs and
    // retries queued submissions before entering this function.
    if (Object.keys(jobs).length || pendingResultSubmissions.size) return true;
    if (installed !== version) {
      await fetch("http://127.0.0.1:4317/reader-idle", {
        method: "POST", body: nonce, credentials: "omit", redirect: "error",
        signal: AbortSignal.timeout(5000)
      }).catch(() => undefined);
      // The installer may have committed the files before the reply was lost.
      // Check the local version below before accepting any more work.
    }
    if ((await read("manifest.json")).version !== version) return false;
    if (Object.keys(await readPendingJobsSnapshot()).length || pendingResultSubmissions.size) return true;
    reloading = true;
    chrome.runtime.reload();
    return true;
  } catch {
    reloading = false;
    return false;
  }
}

async function poll() {
  if (pollInProgress || reloading) return;
  pollInProgress = true;
  try {
    const settings = await getSettings();
    if (
      !settings.enabled ||
      !settings.deviceId ||
      settings.deviceToken.length < 16
    ) {
      return;
    }
    const removedStaleJobs = await cleanStalePendingJobs();
    if (removedStaleJobs > 0) {
      await setLastStatus(
        "RETRYING",
        `${removedStaleJobs} expired reader job${removedStaleJobs === 1 ? "" : "s"} cleared; requesting fresh signed work.`
      );
    }
    let jobs = await readPendingJobsSnapshot();
    const pendingSubmissions = Object.entries(jobs).filter(
      ([, pending]) => pending.result
    );
    const submissionResults = await Promise.allSettled(
      pendingSubmissions.map(([tabId, pending]) =>
        submitPendingResult(Number(tabId), pending)
      )
    );
    if (pendingSubmissions.length > 0) {
      for (let index = 0; index < pendingSubmissions.length; index += 1) {
        const result = submissionResults[index];
        if (result?.status === "fulfilled") continue;
        await setLastStatus(
          "RESULT_RETRY_PENDING",
          result?.reason instanceof Error
            ? result.reason.message
            : String(result?.reason)
        );
      }
    }
    jobs = await readPendingJobsSnapshot();
    if (await updateWhenIdle(jobs)) return;
    const destination = await readerDestination();
    if (!destination) {
      await setLastStatus("WAITING", "No background browser or open Chrome window.");
      return;
    }
    // A submission can finish while the companion answers the readiness check.
    jobs = await readPendingJobsSnapshot();
    if (destination.key) {
      for (const [slot, pending] of Object.entries(jobs)) {
        if (pending.backgroundId && !pending.result) {
          void readInBackground(Number(slot), pending, destination.key);
        }
      }
    }
    const readerVersion = chrome.runtime.getManifest().version;
    const capabilities = READER_CAPABILITIES.map(
      ([key, parserVersion]) => `${key}:${parserVersion}`
    ).join(",");
    let claimedAny = false;
    while (Object.keys(jobs).length < MAX_CONCURRENT_JOBS) {
      const path =
        `/api/local-reader/jobs/next?deviceId=${encodeURIComponent(settings.deviceId)}` +
        `&readerVersion=${encodeURIComponent(readerVersion)}` +
        `&buildId=${encodeURIComponent(`chrome-extension-${readerVersion}`)}` +
        `&capabilities=${encodeURIComponent(capabilities)}`;
      const { response, payload } = await signedFetch(path, {
        expectJson: true
      });
      if (!response.ok) {
        throw new Error(`Job API returned ${response.status}`);
      }
      if (!payload.job) break;
      if (!isAllowlistedJob(payload.job)) {
        throw new Error("The backend returned a non-allowlisted reader job.");
      }
      if (destination.key) {
        const job = payload.job;
        if (!job.leaseToken || !(Date.parse(job.leaseExpiresAt) > Date.now()) ||
            !(Date.parse(job.expiresAt) > Date.now())) throw Error("Expired reader job.");
        // Chrome tab IDs are positive. Reserve negative IDs for local reads,
        // including while retrying an unacknowledged submission.
        const pending = { job, backgroundId: crypto.randomUUID(),
          openedAt: new Date().toISOString(), closeTabOnFinish: false };
        const slot = await mutatePendingJobs(current => {
          const free = current[-1] ? -2 : -1;
          if (current[free]) throw Error("No free reader slot.");
          current[free] = pending;
          return { changed: true, value: free };
        });
        jobs = await readPendingJobsSnapshot();
        claimedAny = true;
        void readInBackground(slot, pending, destination.key);
        continue;
      }
      const reusableTab = await findReusableEzLinksTab(payload.job);
      const tab = reusableTab || await chrome.tabs.create({
        url: payload.job.bookingUrl, active: false, windowId: destination.windowId
      });
      if (!tab?.id) throw new Error("Chrome did not create a worker tab.");
      try {
        await mutatePendingJobs((currentJobs) => {
          if (currentJobs[String(tab.id)]) {
            throw new Error("The selected worker tab already has a reader job.");
          }
          currentJobs[String(tab.id)] = {
            job: payload.job,
            openedAt: new Date().toISOString(),
            closeTabOnFinish: reusableTab === null
          };
          return { changed: true, value: true };
        });
      } catch (error) {
        if (reusableTab === null) await closePendingTab(tab.id);
        throw error;
      }
      jobs = await readPendingJobsSnapshot();
      claimedAny = true;
      await setLastStatus(
        "READING",
        `${payload.job.courseKey} ${payload.job.targetDate}`
      );
      await wakePendingTab(tab.id);
    }
    if (!claimedAny && Object.keys(jobs).length === 0) {
      await setLastStatus("IDLE", "No reader job is waiting.");
    }
  } catch (error) {
    await setLastStatus(
      "POLL_FAILED",
      error instanceof Error ? error.message : String(error)
    );
  } finally {
    pollInProgress = false;
    if (refillRequested) {
      refillRequested = false;
      void poll();
    }
  }
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const settings = await chrome.storage.local.get([
    "backendOrigin",
    "deviceId",
    "enabled"
  ]);
  await chrome.storage.local.set({
    backendOrigin: settings.backendOrigin || DEFAULT_BACKEND_ORIGIN,
    deviceId: settings.deviceId || `chrome-${crypto.randomUUID()}`,
    enabled: settings.enabled === true
  });
  await chrome.alarms.create(POLL_ALARM, {
    delayInMinutes: 0.1,
    periodInMinutes: POLL_PERIOD_MINUTES
  });
  if (reason === "install") await chrome.runtime.openOptionsPage();
  else await poll();
});

chrome.runtime.onStartup.addListener(async () => {
  await chrome.alarms.create(POLL_ALARM, {
    delayInMinutes: 0.1,
    periodInMinutes: POLL_PERIOD_MINUTES
  });
  await poll();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM) void poll();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "complete") void wakePendingTab(tabId);
  else if (/^https:\/\/[a-z0-9-]+\.cps\.golf\/onlineresweb\/auth\/verify-email\?/u.test(changeInfo.url || "")) {
    void wakePendingTab(tabId);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "LOCAL_READER_IDENTIFY_TAB") {
    const tabId=sender.tab?.id;
    const reply={tabId:Number.isInteger(tabId) && tabId>0 ? tabId : null};
    // Respond synchronously, including on Chrome builds where listener
    // promises cannot carry a reply to the content script.
    if(typeof sendResponse==="function") {sendResponse(reply);return;}
    return Promise.resolve(reply);
  }
  if (message?.type === "LOCAL_READER_RESULT" && sender.tab?.id) {
    return finishJob(sender.tab.id, message.result, undefined, sender);
  }
  if (message?.type === "LOCAL_READER_SOURCE_PAGE" && sender.tab?.id && sender.url) {
    return observeOfficialSourcePage(sender.tab.id, sender.url, message);
  }
  if (message?.type === "LOCAL_READER_POLL_NOW") {
    void poll();
  }
});
