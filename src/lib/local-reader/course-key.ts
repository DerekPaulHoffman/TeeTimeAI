export const LOCAL_READER_COURSE_KEYS = [
  "frear-park",
  "simsbury-farms"
] as const;

export type StaticLocalReaderCourseKey = (typeof LOCAL_READER_COURSE_KEYS)[number];
export type DynamicCpsCourseKey = `cps:${string}.cps.golf`;
export type DynamicChronogolfCourseKey = `chronogolf:${string}`;
export type DynamicTenForeCourseKey = `tenfore:${string}`;
export type DynamicEzLinksCourseKey = `ezlinks:${string}.ezlinksgolf.com`;
export type DynamicWebTracCourseKey = `webtrac:${string}.myvscloud.com`;
export type DynamicMemberSportsCourseKey = `membersports:${string}:${string}`;
export type DynamicTeeItUpCourseKey = `teeitup:${string}:${string}`;
export type LocalReaderCourseKey =
  | StaticLocalReaderCourseKey
  | DynamicCpsCourseKey
  | DynamicChronogolfCourseKey
  | DynamicTenForeCourseKey
  | DynamicEzLinksCourseKey
  | DynamicWebTracCourseKey
  | DynamicMemberSportsCourseKey
  | DynamicTeeItUpCourseKey
  | keyof typeof publicSheets
  | `noteefy:${string}`;

export const publicSheets = {
  lakeside:{name:"Lakeside Village Golf & Athltc",url:"https://www.golfnow.com/tee-times/facility/15905-lakeside-village-golf-athletic-club/search",site:"www.greensatlakeside.apartments"},
  "papillion":{name:"Eagle Hills Golf Course",url:"https://www.golfrev.com/go/tee_times/?htc=73&courseid=2054&fromiframe=yes",site:"www.papillion.org"},
  "falcon":{name:"Falcon Crest Golf Club",url:"https://valorclubs.com/A_master/ui/publicteetime/dashboard.aspx",site:"www.falconcrestgolf.com"},
  "trailhead":{name:"Trailhead Golf Course",url:"https://www.golfrev.com/go/tee_times/?htc=263&courseid=3811&r=1",site:"www.libertylakewa.gov"},
  "meadows":{name:"The Meadows",url:"https://moorheadgolf.activityreg.com/teeTimes",site:"www.cityofmoorhead.com"},
} as const;
function lakesideUrl(value:string) {
  return value===publicSheets.lakeside.url || (value.startsWith(publicSheets.lakeside.url+"#date=") &&
    /^#date=[A-Z][a-z]{2}\+\d{1,2}\+\d{4}$/.test(value.slice(publicSheets.lakeside.url.length)));
}
export function isPublicSheet(key:string):key is keyof typeof publicSheets {
  return Object.hasOwn(publicSheets,key);
}

export function isNoteefyKey(key:string):key is `noteefy:${string}` {
  return /^noteefy:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(key);
}

function noteefyId(value:string) {
  return /^https:\/\/booking\.noteefy\.app\/e\/(?:[a-z0-9-]{1,90}-)?([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?:\?date=\d{4}-\d{2}-\d{2})?$/.exec(value)?.[1];
}

export type LocalReaderCourse = {
  courseName: string;
  bookingUrl: string;
  cardTextIncludes: readonly string[];
  provider:
    | "CPS"
    | "CHRONOGOLF"
    | "TENFORE"
    | "EZLINKS"
    | "WEBTRAC"
    | "MEMBERSPORTS"
    | "TEEITUP"
    | "NOTEEFY"
    | "PUBLIC_SHEET"
    | "PROPHET";
  prophetCourseIds?: string;
  prophetRules?: {
    allowTenantRoot: boolean;
    allowTableDate: boolean;
    requireEmptyNotice: boolean;
  };
};

const CPS_TENANT_HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cps\.golf$/u;
const CPS_SEARCH_PATH = /^\/onlineresweb\/search-teetime\/?$/u;
const CPS_DISCOVERY_PATH = /^\/(?:onlineresweb(?:\/search-teetime)?\/?)?$/u;
const TENFORE_TENANT_PATH = /^\/([a-z0-9][a-z0-9-]{0,127})\/?$/u;
const EZLINKS_TENANT_HOSTNAME =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ezlinksgolf\.com$/u;
const WEBTRAC_TENANT_HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myvscloud\.com$/u;
const WEBTRAC_SEARCH_PATH = /^\/webtrac\/web\/search\.html\/?$/u;
const MEMBERSPORTS_TEE_TIME_PATH =
  /^\/tee-times\/([1-9]\d{0,9})\/([1-9]\d{0,9})\/(0|[1-9]\d{0,9})(?:\/(0|[1-9]\d{0,9})\/(0|[1-9]\d{0,9}))?\/?$/u;
const TEEITUP_TENANT_HOSTNAME =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.book\.teeitup\.(?:com|golf)$/u;
const EZLINKS_BLOCKED_TENANT_LABELS = new Set([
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
]);

export const LOCAL_READER_COURSES = {
  "frear-park": {
    courseName: "Frear Park Municipal Golf Course",
    bookingUrl: "https://secure.east.prophetservices.com/FrearParkV3/Home/NIndex",
    cardTextIncludes: [],
    provider: "PROPHET",
    prophetCourseIds: "1,2",
    prophetRules: { allowTenantRoot: false, allowTableDate: false, requireEmptyNotice: false }
  },
  "simsbury-farms": {
    courseName: "Simsbury Farms Golf Course",
    bookingUrl: "https://secure.east.prophetservices.com/SimsburyFarmsV3/Home/NIndex",
    cardTextIncludes: [],
    provider: "PROPHET",
    prophetCourseIds: "1",
    prophetRules: { allowTenantRoot: true, allowTableDate: true, requireEmptyNotice: true }
  }
} as const satisfies Record<StaticLocalReaderCourseKey, LocalReaderCourse>;

// Send data only. The extension owns the allowed hosts, page shapes and read-only actions.
export function getLocalReaderCourseRules(courseKey: LocalReaderCourseKey) {
  if (isDynamicMemberSportsCourseKey(courseKey)) {
    return {
      version: 1,
      kind: "membersports",
      courseKey,
      roundHoles: courseKey === "membersports:3713:4781" ? [9] : [9, 18]
    } as const;
  }
  if (!Object.hasOwn(LOCAL_READER_COURSES, courseKey)) return undefined;
  const course = LOCAL_READER_COURSES[courseKey as StaticLocalReaderCourseKey];
  return {
    version: 1,
    kind: "prophet",
    courseKey,
    courseName: course.courseName,
    tenant: new URL(course.bookingUrl).pathname.split("/")[1],
    courseIds: course.prophetCourseIds,
    ...course.prophetRules
  } as const;
}

export function getLocalReaderCourseKey(
  bookingUrl: string | null | undefined
): LocalReaderCourseKey | null {
  try {
    const url = new URL(bookingUrl || "");
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
      return null;
    }
    const hostname = url.hostname.toLowerCase();
    if (CPS_TENANT_HOSTNAME.test(hostname) && CPS_DISCOVERY_PATH.test(url.pathname)) {
      return `cps:${hostname}` as DynamicCpsCourseKey;
    }
    if (isSafeEzLinksTenantHostname(hostname) && isEzLinksSearchLanding(url)) {
      return `ezlinks:${hostname}` as DynamicEzLinksCourseKey;
    }
    if (WEBTRAC_TENANT_HOSTNAME.test(hostname) && isWebTracSearchLanding(url)) {
      return `webtrac:${hostname}` as DynamicWebTracCourseKey;
    }
    const memberSportsScope = getMemberSportsScope(url);
    if (memberSportsScope) {
      return `membersports:${memberSportsScope.clubId}:${memberSportsScope.courseId}`;
    }
    if (bookingUrl && lakesideUrl(bookingUrl)) return "lakeside";
    const id=noteefyId(bookingUrl ?? "");
    for (const key of Object.keys(publicSheets)) {
      if (isPublicSheet(key) && publicSheets[key].url===bookingUrl) return key;
    }
    if (id) return `noteefy:${id}`;
    const teeItUpScope = getTeeItUpScope(url);
    if (teeItUpScope) {
      return `teeitup:${teeItUpScope.hostname}:${teeItUpScope.courseId ?? "root"}`;
    }
    const tenForeTenant = getTenForeTenant(url);
    if (tenForeTenant) {
      return `tenfore:${tenForeTenant}` as DynamicTenForeCourseKey;
    }
    const chronogolfSlug = getChronogolfSlug(url);
    if (chronogolfSlug) {
      return `chronogolf:${chronogolfSlug}` as DynamicChronogolfCourseKey;
    }
    const staticCourseKey =
      LOCAL_READER_COURSE_KEYS.find((courseKey) => {
        const course = LOCAL_READER_COURSES[courseKey];
        const expected = new URL(course.bookingUrl);
        return (
          url.hostname === expected.hostname &&
          isAllowedLocalReaderUrl(courseKey, url.toString())
        );
      }) ?? null;
    return staticCourseKey;
  } catch {
    return null;
  }
}

export function isLocalReaderCandidateUrl(bookingUrl: string | null | undefined) {
  try {
    const url = new URL(bookingUrl || "");
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
      return false;
    }
    return (
      (url.hostname === "secure.east.prophetservices.com" &&
        url.pathname.startsWith("/FrearParkV3")) ||
      (url.hostname === "www.simsburyfarms.com" && url.pathname === "/book-a-tee-time") ||
      (WEBTRAC_TENANT_HOSTNAME.test(url.hostname) &&
        WEBTRAC_SEARCH_PATH.test(url.pathname) &&
        isWebTracSearchLanding(url)) ||
      getTeeItUpScope(url) !== null
    );
  } catch {
    return false;
  }
}

export function isAllowedLocalReaderUrl(courseKey: LocalReaderCourseKey, value: string) {
  if (isNoteefyKey(courseKey)) return noteefyId(value)===courseKey.slice(8);
  if (courseKey==="lakeside") return lakesideUrl(value);
  if (isPublicSheet(courseKey)) return value===publicSheets[courseKey].url;
  try {
    if (isDynamicCpsCourseKey(courseKey)) {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.hostname === courseKey.slice("cps:".length) &&
        CPS_TENANT_HOSTNAME.test(url.hostname) &&
        CPS_SEARCH_PATH.test(url.pathname) &&
        url.username === "" &&
        url.password === ""
      );
    }
    if (isDynamicTenForeCourseKey(courseKey)) {
      const url = new URL(value);
      const date = url.searchParams.get("date");
      return (
        url.protocol === "https:" &&
        url.hostname === "fox.tenfore.golf" &&
        getTenForeTenant(url) === courseKey.slice("tenfore:".length) &&
        url.username === "" &&
        url.password === "" &&
        url.hash === "" &&
        Array.from(url.searchParams.keys()).every((key) => key === "date") &&
        (!date || /^\d{4}-\d{2}-\d{2}$/u.test(date))
      );
    }
    if (isDynamicChronogolfCourseKey(courseKey)) {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.hostname === "www.chronogolf.com" &&
        getChronogolfSlug(url) === courseKey.slice("chronogolf:".length) &&
        url.username === "" &&
        url.password === ""
      );
    }
    if (isDynamicEzLinksCourseKey(courseKey)) {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.hostname === courseKey.slice("ezlinks:".length) &&
        isSafeEzLinksTenantHostname(url.hostname) &&
        isEzLinksSearchLanding(url) &&
        url.username === "" &&
        url.password === ""
      );
    }
    if (isDynamicWebTracCourseKey(courseKey)) {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.hostname === courseKey.slice("webtrac:".length) &&
        WEBTRAC_TENANT_HOSTNAME.test(url.hostname) &&
        WEBTRAC_SEARCH_PATH.test(url.pathname) &&
        isWebTracSearchLanding(url) &&
        url.username === "" &&
        url.password === "" &&
        url.hash === ""
      );
    }
    if (isDynamicMemberSportsCourseKey(courseKey)) {
      const url = new URL(value);
      const scope = getMemberSportsScope(url, true);
      return Boolean(
        scope && courseKey === `membersports:${scope.clubId}:${scope.courseId}`
      );
    }
    if (isDynamicTeeItUpCourseKey(courseKey)) {
      const url = new URL(value);
      const scope = getTeeItUpScope(url);
      if (!scope) return false;
      const [, hostname, expectedCourse] = courseKey.split(":");
      return (
        scope.hostname === hostname &&
        (expectedCourse === "root" || scope.courseId === expectedCourse)
      );
    }
    const course = LOCAL_READER_COURSES[courseKey];
    const expected = new URL(course.bookingUrl);
    const url = new URL(value);
    const commonSafeUrl =
      url.protocol === "https:" &&
      url.host === expected.host &&
      url.username === "" &&
      url.password === "";
    if (!commonSafeUrl) return false;
    const tenantRoot = expected.pathname.replace(/\/Home\/NIndex\/?$/iu, "");
    const safePath =
      url.pathname === expected.pathname ||
      url.pathname === tenantRoot ||
      url.pathname === `${tenantRoot}/`;
    const allowedKeys = new Set(["CourseId", "Date", "Time", "Player", "Hole"]);
    const date = url.searchParams.get("Date");
    const player = url.searchParams.get("Player");
    const hasNoQuery = url.searchParams.size === 0;
    const hasExactJobQuery =
      url.searchParams.size === allowedKeys.size &&
      Array.from(allowedKeys).every((key) => url.searchParams.has(key));
    return (
      course.provider === "PROPHET" &&
      safePath &&
      Array.from(url.searchParams.keys()).every((key) => allowedKeys.has(key)) &&
      (hasNoQuery ||
        (hasExactJobQuery &&
          /^\d{4}-\d{2}-\d{2}$/u.test(date || "") &&
          /^[1-4]$/u.test(player || "") &&
          url.searchParams.get("CourseId") === course.prophetCourseIds &&
          url.searchParams.get("Time") === "AnyTime" &&
          url.searchParams.get("Hole") === "18")) &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}

export function getLocalReaderJobUrl(
  courseKey: LocalReaderCourseKey,
  targetDate: string,
  players = 1,
  sourceBookingUrl?: string
) {
  if (isDynamicCpsCourseKey(courseKey)) {
    return `https://${courseKey.slice("cps:".length)}/onlineresweb/search-teetime`;
  }
  if (isDynamicTenForeCourseKey(courseKey)) {
    const url = new URL(`https://fox.tenfore.golf/${courseKey.slice("tenfore:".length)}`);
    if (targetDate) url.searchParams.set("date", targetDate);
    return url.toString();
  }
  if (isDynamicChronogolfCourseKey(courseKey)) {
    const url = new URL(`https://www.chronogolf.com/club/${courseKey.slice("chronogolf:".length)}`);
    url.searchParams.set("date", targetDate);
    url.searchParams.set("step", "teetimes");
    return url.toString();
  }
  if (isDynamicEzLinksCourseKey(courseKey)) {
    return `https://${courseKey.slice("ezlinks:".length)}/index.html#!/search`;
  }
  if (isDynamicWebTracCourseKey(courseKey)) {
    const [year, month, day] = targetDate.split("-");
    const url = new URL(`https://${courseKey.slice("webtrac:".length)}/webtrac/web/search.html`);
    url.searchParams.set("Action", "Start");
    url.searchParams.set("begindate", `${month}/${day}/${year}`);
    url.searchParams.set("begintime", "12:00 am");
    url.searchParams.set("display", "Detail");
    url.searchParams.set("grwebsearch_buttonsearch", "yes");
    url.searchParams.set("module", "GR");
    url.searchParams.set("numberofplayers", String(Math.max(1, Math.min(4, players))));
    url.searchParams.set("page", "1");
    url.searchParams.set("search", "yes");
    if (sourceBookingUrl) {
      const source = new URL(sourceBookingUrl);
      if ([...source.searchParams.keys()].some(k => /^(interfaceparameter|webscreendesign)$/i.test(k))) {
        if (!isAllowedLocalReaderUrl(courseKey, sourceBookingUrl) || !nonMemberWebTrac(source))
          throw new Error("Invalid WebTrac non-member source");
        url.searchParams.set("interfaceparameter", "WebTrac_2");
        url.searchParams.set("webscreendesign", "webtrac golf design 2");
      } else if (source.searchParams.has("secondarycode")) {
        if (!isAllowedLocalReaderUrl(courseKey, sourceBookingUrl))
          throw new Error("Invalid scoped WebTrac source");
        url.searchParams.set("secondarycode", source.searchParams.get("secondarycode")!);
        url.searchParams.set("numberofholes", source.searchParams.get("numberofholes")!);
      }
    }
    return url.toString();
  }
  if (isDynamicMemberSportsCourseKey(courseKey)) {
    const [, clubId, courseId] = courseKey.split(":");
    const base = `https://app.membersports.com/tee-times/${clubId}/${courseId}`;
    if ((sourceBookingUrl === base + "/0/1/0" || sourceBookingUrl === base + "/0/8/0") &&
        /^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
      return sourceBookingUrl + "/" + targetDate;
    }
    return base + "/0/8/0";
  }
  if (isNoteefyKey(courseKey)) {
    if (sourceBookingUrl && !isAllowedLocalReaderUrl(courseKey,sourceBookingUrl)) throw Error("Wrong Noteefy calendar");
    return "https://booking.noteefy.app/e/"+courseKey.slice(8)+(targetDate?"?date="+targetDate:"");
  }
  if (isPublicSheet(courseKey)) {
    if (sourceBookingUrl && !isAllowedLocalReaderUrl(courseKey,sourceBookingUrl)) throw Error("Wrong public calendar");
    if(courseKey==="lakeside" && targetDate) return publicSheets.lakeside.url+"#date="+
      new Date(targetDate+"T12:00Z").toLocaleDateString("en-US",{timeZone:"UTC",month:"short",day:"numeric",year:"numeric"})
        .replace(",","").replaceAll(" ","+");
    return publicSheets[courseKey].url;
  }
  if (isDynamicTeeItUpCourseKey(courseKey)) {
    const [, hostname, courseId] = courseKey.split(":");
    const url = new URL(`https://${hostname}/`);
    if (sourceBookingUrl) {
      const source = new URL(sourceBookingUrl);
      if (getLocalReaderCourseKey(sourceBookingUrl) !== courseKey) {
        throw new Error("TeeItUp source does not match the reader job");
      }
      url.pathname = source.pathname;
    }
    if (courseId !== "root") url.searchParams.set("course", courseId);
    if (targetDate) url.searchParams.set("date", targetDate);
    url.searchParams.set("max", "999999");
    return url.toString();
  }
  const course = LOCAL_READER_COURSES[courseKey];
  return `${course.bookingUrl}?CourseId=${course.prophetCourseIds}&Date=${targetDate}&Time=AnyTime&Player=${players}&Hole=18`;
}

export function isDynamicCpsCourseKey(value: string): value is DynamicCpsCourseKey {
  return value.startsWith("cps:") && CPS_TENANT_HOSTNAME.test(value.slice("cps:".length));
}

export function isDynamicTenForeCourseKey(value: string): value is DynamicTenForeCourseKey {
  return (
    value.startsWith("tenfore:") &&
    /^[a-z0-9][a-z0-9-]{0,127}$/u.test(value.slice("tenfore:".length))
  );
}

export function isDynamicChronogolfCourseKey(value: string): value is DynamicChronogolfCourseKey {
  return (
    value.startsWith("chronogolf:") &&
    /^[a-z0-9][a-z0-9-]{0,127}$/u.test(value.slice("chronogolf:".length))
  );
}

export function isDynamicEzLinksCourseKey(value: string): value is DynamicEzLinksCourseKey {
  return (
    value.startsWith("ezlinks:") &&
    isSafeEzLinksTenantHostname(value.slice("ezlinks:".length))
  );
}

export function isDynamicWebTracCourseKey(value: string): value is DynamicWebTracCourseKey {
  return (
    value.startsWith("webtrac:") && WEBTRAC_TENANT_HOSTNAME.test(value.slice("webtrac:".length))
  );
}

export function isDynamicMemberSportsCourseKey(
  value: string
): value is DynamicMemberSportsCourseKey {
  return /^membersports:[1-9]\d{0,9}:[1-9]\d{0,9}$/u.test(value);
}

export function isDynamicTeeItUpCourseKey(value: string): value is DynamicTeeItUpCourseKey {
  const match = /^teeitup:([^:]+):(root|[1-9]\d{0,9})$/u.exec(value);
  return Boolean(
    match &&
      TEEITUP_TENANT_HOSTNAME.test(match[1]) &&
      (match[2] === "root" || Number(match[2]) <= 2_147_483_647)
  );
}

// Some official tenant names use "Venue at Resort City" where the course
// record says "Venue Golf Course at Resort". Require the entire tenant name
// to equal the saved venue plus its address city, and an exact facility ID.
function teeItUpCalendarName(key: DynamicTeeItUpCourseKey, name: string, address?: string | null) {
  const match = /^teeitup:([a-z0-9-]+)\.book\.teeitup\.(?:com|golf):[1-9]\d*$/u.exec(key);
  const city = address?.match(/,\s*([A-Za-z .'-]+),\s*[A-Z]{2}\s+\d{5}(?:-\d{4})?(?:,\s*USA)?$/u)?.[1]?.trim();
  if (!match || !city || !/\bgolf course at\b/iu.test(name)) return name;
  const scoped = name.replace(/\bgolf course at\b/iu, "at") + " " + city;
  return scoped.length <= 160 && scoped.toLowerCase().replace(/[^a-z0-9]+/gu, "-") === match[1] ? scoped : name;
}

export function getLocalReaderCourse(
  courseKey: LocalReaderCourseKey,
  courseName?: string,
  address?: string | null
): LocalReaderCourse | null {
  if (isPublicSheet(courseKey)) {
    const sheet=publicSheets[courseKey];
    if (courseName && courseName!==sheet.name) return null;
    return {courseName:sheet.name,bookingUrl:sheet.url,cardTextIncludes:[],provider:"PUBLIC_SHEET"};
  }
  if (
    isDynamicCpsCourseKey(courseKey) ||
    isDynamicChronogolfCourseKey(courseKey) ||
    isDynamicTenForeCourseKey(courseKey) ||
    isDynamicEzLinksCourseKey(courseKey) ||
    isDynamicWebTracCourseKey(courseKey) ||
    isDynamicMemberSportsCourseKey(courseKey) ||
    isNoteefyKey(courseKey) || isDynamicTeeItUpCourseKey(courseKey)
  ) {
    const normalizedCourseName = courseName?.trim();
    if (!normalizedCourseName) return null;
    return {
      courseName: isDynamicTeeItUpCourseKey(courseKey)
        ? teeItUpCalendarName(courseKey, normalizedCourseName, address)
        : courseKey === "membersports:3713:4781" && normalizedCourseName === "Harvard Gulch Golf Course"
          ? "Harvard Gulch Par 3"
          : courseKey === "membersports:3755:4827" && normalizedCourseName === "Overland Golf Course"
            ? "Overland Park"
            : normalizedCourseName,
      bookingUrl: isDynamicWebTracCourseKey(courseKey)
        ? `https://${courseKey.slice("webtrac:".length)}/webtrac/web/search.html?module=GR`
        : getLocalReaderJobUrl(courseKey, ""),
      cardTextIncludes: [],
      provider: isDynamicCpsCourseKey(courseKey)
        ? "CPS"
        : isDynamicChronogolfCourseKey(courseKey)
          ? "CHRONOGOLF"
          : isDynamicTenForeCourseKey(courseKey)
            ? "TENFORE"
            : isDynamicEzLinksCourseKey(courseKey)
              ? "EZLINKS"
              : isDynamicWebTracCourseKey(courseKey)
                ? "WEBTRAC"
                : isDynamicMemberSportsCourseKey(courseKey)
                  ? "MEMBERSPORTS"
                  : isNoteefyKey(courseKey) ? "NOTEEFY" : "TEEITUP"
    };
  }
  return LOCAL_READER_COURSES[courseKey];
}

function getTenForeTenant(url: URL) {
  if (
    url.hostname !== "fox.tenfore.golf" ||
    url.hash !== "" ||
    !Array.from(url.searchParams.keys()).every((key) => key === "date")
  ) {
    return null;
  }
  const date = url.searchParams.get("date");
  if (date && !/^\d{4}-\d{2}-\d{2}$/u.test(date)) return null;
  return TENFORE_TENANT_PATH.exec(url.pathname)?.[1] ?? null;
}

function getChronogolfSlug(url: URL) {
  const allowedSearchParams = new Set([
    "coursesIds",
    "date",
    "deals",
    "groupSize",
    "holes",
    "step"
  ]);
  if (
    url.hostname !== "www.chronogolf.com" ||
    url.hash !== "" ||
    !Array.from(url.searchParams.keys()).every((key) => allowedSearchParams.has(key))
  ) {
    return null;
  }
  const date = url.searchParams.get("date");
  const step = url.searchParams.get("step");
  const groupSize = url.searchParams.get("groupSize");
  const deals = url.searchParams.get("deals");
  if (date && !/^\d{4}-\d{2}-\d{2}$/u.test(date)) return null;
  if (step && step !== "teetimes") return null;
  if (groupSize && !/^[0-4]$/u.test(groupSize)) return null;
  if (deals && deals !== "false") return null;
  return /^\/club\/([a-z0-9][a-z0-9-]{0,127})\/?$/u.exec(url.pathname)?.[1] ?? null;
}

function getMemberSportsScope(url: URL, allowDated = false) {
  if (
    url.protocol !== "https:" ||
    url.host !== "app.membersports.com" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return null;
  }
  const dated = allowDated && /^(\/tee-times\/\d+\/\d+\/0\/[18]\/0)\/(\d{4}-\d{2}-\d{2})$/.exec(url.pathname);
  if (dated && (!Number.isFinite(Date.parse(dated[2])) ||
    new Date(dated[2]).toISOString().slice(0,10) !== dated[2])) return null;
  const match = MEMBERSPORTS_TEE_TIME_PATH.exec(dated ? dated[1] : url.pathname);
  if (!match) return null;
  const values = match.slice(1).filter((value): value is string => value !== undefined);
  if (values.some((value) => Number(value) > 2_147_483_647)) return null;
  return { clubId: match[1], courseId: match[2] };
}

function getTeeItUpScope(url: URL) {
  if (
    url.protocol !== "https:" ||
    !TEEITUP_TENANT_HOSTNAME.test(url.hostname) ||
    !["/", "/teetimes"].includes(url.pathname) ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== ""
  ) {
    return null;
  }
  const allowedKeys = new Set(["course", "date", "max"]);
  const entries = [...url.searchParams.entries()];
  const keys = new Set(entries.map(([key]) => key));
  if (
    keys.size !== entries.length ||
    entries.some(([key]) => !allowedKeys.has(key))
  ) {
    return null;
  }
  const courseId = url.searchParams.get("course");
  const date = url.searchParams.get("date");
  const max = url.searchParams.get("max");
  if (
    (courseId && (!/^[1-9]\d{0,9}$/u.test(courseId) || Number(courseId) > 2_147_483_647)) ||
    (date && !/^\d{4}-\d{2}-\d{2}$/u.test(date)) ||
    (max && max !== "999999")
  ) {
    return null;
  }
  return { hostname: url.hostname, courseId };
}

function isSafeEzLinksTenantHostname(hostname: string) {
  if (!EZLINKS_TENANT_HOSTNAME.test(hostname)) return false;
  const tenant = hostname.slice(0, -".ezlinksgolf.com".length);
  return !EZLINKS_BLOCKED_TENANT_LABELS.has(tenant);
}

function isEzLinksSearchLanding(url: URL) {
  if (url.search !== "") return false;
  if (url.pathname === "/") return url.hash === "";
  return (
    url.pathname === "/index.html" &&
    (url.hash === "" || url.hash === "#/search" || url.hash === "#!/search")
  );
}

// A town may publish separate member and non-member interfaces at the
// same path. Keep the two public selectors together on every dated read.
export function nonMemberWebTrac(url: URL) {
  return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash &&
    /^[a-z]{3,60}web\.myvscloud\.com$/.test(url.hostname) &&
    url.pathname === "/webtrac/web/search.html" && url.searchParams.get("module") === "GR" &&
    url.searchParams.get("interfaceparameter") === "WebTrac_2" &&
    url.searchParams.get("webscreendesign") === "webtrac golf design 2" &&
    !url.searchParams.has("secondarycode") && !url.searchParams.has("numberofholes");
}

export function nonMemberTitleMatches(url: URL, title: unknown) {
  if (typeof title !== "string" || !nonMemberWebTrac(url)) return false;
  const match = /^Non-Member Tee Time Search - ([A-Za-z]+(?: [A-Za-z]+)*), ([A-Z]{2})$/.exec(title);
  return !!match && url.hostname === (match[2]+match[1].replaceAll(" ","")).toLowerCase()+ "web.myvscloud.com";
}

function isWebTracSearchLanding(url: URL) {
  if (!WEBTRAC_SEARCH_PATH.test(url.pathname) || url.hash !== "" || url.port) return false;
  if (url.searchParams.size === 0) return true;

  const normalizedEntries = [...url.searchParams.entries()].map(
    ([key, value]) => [key.toLowerCase(), value] as const
  );
  const keys = new Set(normalizedEntries.map(([key]) => key));
  if (keys.size !== normalizedEntries.length) return false;
  if (keys.has("webscreendesign") || keys.has("interfaceparameter")) {
    if (!nonMemberWebTrac(url) || keys.has("secondarycode") || keys.has("numberofholes")) return false;
    keys.delete("interfaceparameter");
    keys.delete("webscreendesign");
  } else if (keys.has("secondarycode") || keys.has("numberofholes")) {
    if (!/^[1-9]\d{0,8}$/u.test(url.searchParams.get("secondarycode") ?? "") ||
        !/^(9|18)$/u.test(url.searchParams.get("numberofholes") ?? "") ||
        url.searchParams.get("module") !== "GR") return false;
    keys.delete("secondarycode");
    keys.delete("numberofholes");
  }
  if (keys.size === 1) {
    return keys.has("module") && url.searchParams.get("module")?.toUpperCase() === "GR";
  }

  const requiredKeys = new Set([
    "action",
    "begindate",
    "begintime",
    "display",
    "grwebsearch_buttonsearch",
    "module",
    "numberofplayers",
    "page",
    "search"
  ]);
  if (keys.size !== requiredKeys.size || ![...requiredKeys].every((key) => keys.has(key))) {
    return false;
  }
  const values = new Map(normalizedEntries);
  return (
    values.get("action")?.toLowerCase() === "start" &&
    /^\d{2}\/\d{2}\/\d{4}$/u.test(values.get("begindate") || "") &&
    /^\d{1,2}:\d{2}\s*(?:am|pm)$/iu.test(values.get("begintime") || "") &&
    values.get("display")?.toLowerCase() === "detail" &&
    values.get("grwebsearch_buttonsearch")?.toLowerCase() === "yes" &&
    values.get("module")?.toUpperCase() === "GR" &&
    /^[1-4]$/u.test(values.get("numberofplayers") || "") &&
    values.get("page") === "1" &&
    values.get("search")?.toLowerCase() === "yes"
  );
}
