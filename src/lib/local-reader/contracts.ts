import { createHmac, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import {
  LOCAL_READER_COURSE_KEYS,
  getLocalReaderCourse,
  getLocalReaderCourseRules,
  getLocalReaderJobUrl,
  nonMemberTitleMatches,
  isAllowedLocalReaderUrl,
  type DynamicCpsCourseKey,
  type DynamicChronogolfCourseKey,
  type DynamicEzLinksCourseKey,
  type DynamicMemberSportsCourseKey,
  type DynamicTeeItUpCourseKey,
  isNoteefyKey,
  isPublicSheet,
  publicSheets,
  type DynamicTenForeCourseKey,
  type DynamicWebTracCourseKey
} from "./course-key";

export const LOCAL_READER_MAX_CLOCK_SKEW_MS = 60_000;

export { LOCAL_READER_COURSES, isAllowedLocalReaderUrl } from "./course-key";

const dynamicCpsCourseKeySchema = z.custom<DynamicCpsCourseKey>(
  (value) =>
    typeof value === "string" &&
    /^cps:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cps\.golf$/u.test(value),
  "Expected a safe CPS tenant key"
);

const dynamicTenForeCourseKeySchema = z.custom<DynamicTenForeCourseKey>(
  (value) => typeof value === "string" && /^tenfore:[a-z0-9][a-z0-9-]{0,127}$/u.test(value),
  "Expected a safe TenFore tenant key"
);

const dynamicChronogolfCourseKeySchema = z.custom<DynamicChronogolfCourseKey>(
  (value) => typeof value === "string" && /^chronogolf:[a-z0-9][a-z0-9-]{0,127}$/u.test(value),
  "Expected a safe Chronogolf club key"
);

const dynamicEzLinksCourseKeySchema = z.custom<DynamicEzLinksCourseKey>(
  (value) =>
    typeof value === "string" &&
    /^ezlinks:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ezlinksgolf\.com$/u.test(value),
  "Expected a safe EZLinks tenant key"
);

const dynamicWebTracCourseKeySchema = z.custom<DynamicWebTracCourseKey>(
  (value) =>
    typeof value === "string" &&
    /^webtrac:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myvscloud\.com$/u.test(value),
  "Expected a safe MyVSCloud WebTrac tenant key"
);

const dynamicMemberSportsCourseKeySchema = z.custom<DynamicMemberSportsCourseKey>(
  (value) =>
    typeof value === "string" &&
    /^membersports:[1-9]\d{0,9}:[1-9]\d{0,9}$/u.test(value) &&
    value
      .slice("membersports:".length)
      .split(":")
      .every((part) => Number(part) <= 2_147_483_647),
  "Expected a safe MemberSports course key"
);

const dynamicTeeItUpCourseKeySchema = z.custom<DynamicTeeItUpCourseKey>(
  (value) => {
    if (typeof value !== "string") return false;
    const match =
      /^teeitup:([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.book\.teeitup\.(?:com|golf)):(root|[1-9]\d{0,9})$/u.exec(
        value
      );
    return Boolean(match && (match[2] === "root" || Number(match[2]) <= 2_147_483_647));
  },
  "Expected a safe TeeItUp tenant key"
);

export const localReaderCourseKeySchema = z.union([
  z.enum(LOCAL_READER_COURSE_KEYS),
  dynamicCpsCourseKeySchema,
  dynamicChronogolfCourseKeySchema,
  dynamicTenForeCourseKeySchema,
  dynamicEzLinksCourseKeySchema,
  dynamicWebTracCourseKeySchema,
  dynamicMemberSportsCourseKeySchema,
  dynamicTeeItUpCourseKeySchema,
  z.custom<keyof typeof publicSheets>(key=>typeof key==="string" && isPublicSheet(key)),
  z.custom<`noteefy:${string}`>(key=>typeof key==="string" && isNoteefyKey(key))
]);

const localDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u, "Expected a YYYY-MM-DD local date");

export const localReaderJobSchema = z
  .object({
    id: z.string().min(1).max(128),
    courseKey: localReaderCourseKeySchema,
    targetDate: localDateSchema,
    players: z.number().int().min(1).max(4),
    requestedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    courseName: z.string().min(1).max(160),
    courseRules: z.custom<ReturnType<typeof getLocalReaderCourseRules>>().optional(),
    bookingUrl: z.string().url(),
    historyWindowCheck: z.literal(true).optional(),
    cardTextIncludes: z.array(z.string().min(1).max(80)).max(4),
    requiredCapability: z
      .object({
        key: z.string().min(1).max(80),
        parserVersion: z.number().int().min(1).max(1000)
      })
      .strict()
      .optional()
  })
  .strict()
  .superRefine((job, context) => {
    const course = getLocalReaderCourse(job.courseKey, job.courseName);
    if (!course) {
      context.addIssue({
        code: "custom",
        message: "The course is not available to the local reader",
        path: ["courseKey"]
      });
      return;
    }
    const rules = getLocalReaderCourseRules(job.courseKey);
    if (job.historyWindowCheck && (!job.courseKey.startsWith("chronogolf:") ||
        job.bookingUrl !== getLocalReaderJobUrl(job.courseKey, job.targetDate, job.players))) {
      context.addIssue({code:"custom", path:["historyWindowCheck"], message:"Expected a dated Chronogolf history job"});
    }
    if (job.courseRules !== undefined && !isDeepStrictEqual(job.courseRules, rules)) {
      context.addIssue({
        code: "custom",
        message: "Reader rules must match the server course configuration",
        path: ["courseRules"]
      });
    }
    if (!isAllowedLocalReaderUrl(job.courseKey, job.bookingUrl) ||
        (job.courseKey==="lakeside" && job.bookingUrl!==getLocalReaderJobUrl(job.courseKey,job.targetDate,job.players)) ||
        (rules?.kind === "prophet" && job.bookingUrl !== course.bookingUrl &&
          job.bookingUrl !== getLocalReaderJobUrl(job.courseKey, job.targetDate, job.players)) ||
        (job.courseKey.startsWith("membersports:") && /\/\d{4}-\d{2}-\d{2}$/.test(job.bookingUrl)
          && !job.bookingUrl.endsWith("/" + job.targetDate))) {
      context.addIssue({
        code: "custom",
        message: "The booking URL is not allowlisted for this course",
        path: ["bookingUrl"]
      });
    }
    if (job.courseName !== course.courseName) {
      context.addIssue({
        code: "custom",
        message: "The course name is not allowlisted for this course",
        path: ["courseName"]
      });
    }
    if (JSON.stringify(job.cardTextIncludes) !== JSON.stringify(course.cardTextIncludes)) {
      context.addIssue({
        code: "custom",
        message: "The card filter is not allowlisted for this course",
        path: ["cardTextIncludes"]
      });
    }
    if (Date.parse(job.expiresAt) <= Date.parse(job.requestedAt)) {
      context.addIssue({
        code: "custom",
        message: "The job must expire after it was requested",
        path: ["expiresAt"]
      });
    }
  })
  .transform((job) => {
    const courseRules = getLocalReaderCourseRules(job.courseKey);
    // The local mock starts with the registered base route. Always send the dated URL.
    const bookingUrl = courseRules?.kind === "prophet"
      ? getLocalReaderJobUrl(job.courseKey, job.targetDate, job.players)
      : job.bookingUrl;
    return { ...job, bookingUrl, courseRules };
  });

export const localReaderSlotSchema = z
  .object({
    startsAtLocal: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/u),
    timeLabel: z.string().min(1).max(20),
    holes: z
      .array(z.union([z.literal(9), z.literal(18)]))
      .max(2),
    minimumPlayers: z.number().int().min(1).max(4),
    availableSpots: z.number().int().min(1).max(4),
    priceCents: z.number().int().min(0).nullable(),
    cartIncluded: z.boolean()
  })
  .strict();

// A club observation describes the full outdoor catalog, never which layout
// offered an individual slot. Keep the signed set canonical and duplicate-free.
const chronogolfClubSchema = z.object({
  clubId: z.number().int().min(1).max(2_147_483_647),
  courseIds: z.array(z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u))
    .min(2).max(8).refine(ids => ids.every((id, i) => i === 0 || ids[i - 1] < id)),
}).strict();

function unfilteredChronogolfDate(key: string, value: string) {
  if (!key.startsWith("chronogolf:") || !URL.canParse(value) ||
      !value.startsWith("https://www.chronogolf.com/club/" + key.slice("chronogolf:".length) + "?") ||
      value.includes("#")) return null;
  const params = new URL(value).searchParams;
  const date = params.get("date");
  if (!date || !localDateSchema.safeParse(date).success || params.get("step") !== "teetimes") return null;
  const day = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(+day) || day.toISOString().slice(0, 10) !== date) return null;
  const defaults = new Map([["date", date], ["step", "teetimes"], ["deals", "false"],
    ["coursesIds", ""], ["holes", ""], ["groupSize", "0"]]);
  return Array.from(params).every(([name, filter]) =>
    defaults.get(name) === filter && params.getAll(name).length === 1) ? date : null;
}

export const localReaderResultSchema = z
  .object({
    jobId: z.string().min(1).max(128),
    courseKey: localReaderCourseKeySchema,
    status: z.enum([
      "AVAILABLE",
      "NO_AVAILABILITY",
      "BOOKING_PAUSED",
      "ACCESS_CHALLENGE",
      "PAGE_MISMATCH",
      "READER_ERROR"
    ]),
    evidenceAnchor: z.literal("SERVER_CLAIM").optional(),
    observedAt: z.string().datetime(),
    pageUrl: z.string().url(),
    pageTitle: z.string().min(1).max(200),
    renderFlags: z.string().regex(/^[01]{7}$/).optional(),
    chronogolfClub: chronogolfClubSchema.optional(),
    historyWindowDaysAhead: z.number().int().min(0).max(30).optional(),
    slots: z.array(localReaderSlotSchema).max(200),
    readerVersion: z.string().min(1).max(64)
  })
  .strict()
  .superRefine((result, context) => {
    if (result.chronogolfClub) {
      const date = unfilteredChronogolfDate(result.courseKey, result.pageUrl);
      if (!date || result.readerVersion !== "chronogolf-rendered-v1" ||
          !["AVAILABLE", "NO_AVAILABILITY"].includes(result.status) ||
          result.slots.some(slot => !slot.startsAtLocal.startsWith(date + "T") ||
            slot.priceCents !== null || slot.cartIncluded || slot.minimumPlayers > slot.availableSpots)) {
        context.addIssue({code:"custom", path:["chronogolfClub"], message:"Expected a complete dated public club calendar"});
      }
    }
    const historyWindow = result.readerVersion === "chronogolf-history-window-v1";
    if (historyWindow !== (result.historyWindowDaysAhead !== undefined) ||
        (historyWindow && (result.status !== "READER_ERROR" || !result.courseKey.startsWith("chronogolf:")))) {
      context.addIssue({code:"custom", path:["historyWindowDaysAhead"], message:"Unexpected history window diagnostic"});
    }
    if (result.renderFlags!==undefined && (!["lakeside","trailhead","meadows","papillion"].includes(result.courseKey) ||
        (result.courseKey==="papillion" && result.readerVersion!=="public-sheet-v10") ||
        !["ACCESS_CHALLENGE","READER_ERROR","PAGE_MISMATCH"].includes(result.status)))
      context.addIssue({code:"custom",path:["renderFlags"],message:"Unexpected calendar diagnostics"});
    if (result.courseKey!=="trailhead" && result.courseKey!=="papillion" && result.courseKey!=="meadows" &&
        result.slots.some(slot=>!slot.holes.length)) {
      context.addIssue({code:"custom",path:["slots"],message:"Missing round length"});
    }
    // An authenticated failure receipt can identify a provider redirect.
    // It must never turn an auth page into an allowed job or a calendar.
    const emailGate = result.readerVersion === "cps-access-v1";
    if (emailGate ? !(result.courseKey.startsWith("cps:") && result.status === "PAGE_MISMATCH" &&
        result.pageTitle === "Email verification required" &&
        result.pageUrl === "https://" + result.courseKey.slice(4) + "/onlineresweb/auth/verify-email")
      : !isAllowedLocalReaderUrl(result.courseKey, result.pageUrl)) {
      context.addIssue({
        code: "custom",
        message: "The result URL is not allowlisted for this course",
        path: ["pageUrl"]
      });
    }
    if (result.status === "BOOKING_PAUSED" &&
        (!result.courseKey.startsWith("tenfore:") || result.readerVersion !== "tenfore-rendered-v5")) {
      context.addIssue({
        code: "custom",
        message: "A booking pause requires a verified TenFore notice reader",
        path: ["status"]
      });
    }
    if (result.status === "AVAILABLE" && result.slots.length === 0) {
      context.addIssue({
        code: "custom",
        message: "An AVAILABLE result must contain at least one slot",
        path: ["slots"]
      });
    }
    if (result.status !== "AVAILABLE" && result.slots.length > 0) {
      context.addIssue({
        code: "custom",
        message: "Only an AVAILABLE result may contain slots",
        path: ["slots"]
      });
    }
  });

export type LocalReaderJob = z.input<typeof localReaderJobSchema>;
export type LocalReaderResult = z.infer<typeof localReaderResultSchema>;

export function validateLocalReaderResultForJob(
  jobValue: LocalReaderJob,
  resultValue: LocalReaderResult
) {
  const job = localReaderJobSchema.parse(jobValue);
  const result = localReaderResultSchema.parse(resultValue);
  if (result.chronogolfClub && (job.historyWindowCheck ||
      job.bookingUrl !== getLocalReaderJobUrl(job.courseKey, job.targetDate, job.players) ||
      unfilteredChronogolfDate(result.courseKey, result.pageUrl) !== job.targetDate)) {
    throw new Error("The Chronogolf club calendar does not belong to the requested date and job");
  }
  if (result.historyWindowDaysAhead !== undefined && (!job.historyWindowCheck || result.pageUrl !== job.bookingUrl)) {
    throw new Error("The history window does not belong to the dated history job");
  }
  if (isPublicSheet(job.courseKey) && (result.pageUrl!==job.bookingUrl ||
      (job.courseKey==="lakeside" && (!["public-sheet-v2","public-sheet-v4","public-sheet-v5","public-sheet-v8","public-sheet-v9"].includes(result.readerVersion) ||
        result.slots.some(s=>s.holes.length!==1 || s.holes[0]!==9 || s.minimumPlayers>job.players || s.availableSpots<job.players))) ||
      !(result.readerVersion==="public-sheet-v1" || (job.courseKey==="lakeside" && ["public-sheet-v4","public-sheet-v5","public-sheet-v8","public-sheet-v9"].includes(result.readerVersion)) ||
        (job.courseKey!=="falcon" && result.readerVersion==="public-sheet-v2") ||
        (job.courseKey==="papillion" && result.readerVersion==="public-sheet-v10") ||
        (job.courseKey==="trailhead" && result.readerVersion==="public-sheet-v7") ||
        (["trailhead","meadows"].includes(job.courseKey) && result.readerVersion==="public-sheet-v6") ||
        (job.courseKey==="meadows" && result.readerVersion==="public-sheet-v3")) ||
      result.pageTitle!==publicSheets[job.courseKey].name ||
      job.courseName!==result.pageTitle)) throw Error("Wrong public sheet");
  if (isNoteefyKey(job.courseKey) && (!result.pageUrl.endsWith("?date="+job.targetDate) ||
      result.readerVersion!=="noteefy-rendered-v1" || result.pageTitle!==job.courseName)) {
    throw Error("Wrong dated Noteefy calendar");
  }
  if (job.courseKey.startsWith("webtrac:")) {
    const scope = new URL(job.bookingUrl).searchParams;
    if (scope.has("interfaceparameter") &&
        (job.requiredCapability?.key !== "WEBTRAC_RENDERED" || job.requiredCapability.parserVersion !== 2 ||
         job.bookingUrl !== getLocalReaderJobUrl(job.courseKey, job.targetDate, job.players, job.bookingUrl) ||
         (["AVAILABLE","NO_AVAILABILITY"].includes(result.status) &&
           (result.readerVersion !== "webtrac-rendered-v2" ||
            !nonMemberTitleMatches(new URL(job.bookingUrl), result.pageTitle))))) {
      throw new Error("Wrong public WebTrac search");
    }
    if (result.pageUrl !== job.bookingUrl ||
        (scope.has("secondarycode") && (job.bookingUrl !==
          getLocalReaderJobUrl(job.courseKey, job.targetDate, job.players, job.bookingUrl) ||
          result.slots.some(slot => slot.holes.length !== 1 ||
            slot.holes[0] !== Number(scope.get("numberofholes")))))) {
      throw new Error("WebTrac result does not match the requested course, date, players and holes");
    }
  }
  if (job.courseRules?.kind === "prophet" && result.pageUrl !== job.bookingUrl) {
    throw new Error("Prophet calendar does not match the requested course, date and players");
  }
  if (job.courseKey.startsWith("membersports:") &&
      (/\/\d{4}-\d{2}-\d{2}$/.test(result.pageUrl) || job.bookingUrl.endsWith("/" + job.targetDate)) &&
      !result.pageUrl.endsWith("/" + job.targetDate)) {
    throw new Error("MemberSports calendar date mismatch");
  }
  if (result.jobId !== job.id || result.courseKey !== job.courseKey) {
    throw new Error("The result does not belong to the leased job");
  }
  if (result.status === "BOOKING_PAUSED" &&
      new URL(result.pageUrl).searchParams.get("date") !== job.targetDate) {
    throw new Error("The booking pause is outside the requested local date");
  }
  const observedAt = Date.parse(result.observedAt);
  if (observedAt < Date.parse(job.requestedAt) || observedAt > Date.parse(job.expiresAt)) {
    throw new Error("The result observation is outside the job lifetime");
  }
  for (const slot of result.slots) {
    if (job.courseRules?.kind === "membersports" &&
        !isDeepStrictEqual(slot.holes, job.courseRules.roundHoles)) {
      throw new Error("The round length does not match this course");
    }
    if (!slot.startsAtLocal.startsWith(`${job.targetDate}T`)) {
      throw new Error("A returned slot is outside the requested local date");
    }
    if (job.players < slot.minimumPlayers || job.players > slot.availableSpots) {
      throw new Error("A returned slot cannot accommodate the requested players");
    }
  }
  return { job, result };
}

export function serializeSignedPayload(payload: unknown) {
  return JSON.stringify(payload);
}

export function signLocalReaderPayload(secret: string, serializedPayload: string) {
  if (secret.length < 16) {
    throw new Error("Local reader secrets must contain at least 16 characters");
  }
  return createHmac("sha256", secret).update(serializedPayload).digest("hex");
}

export function verifyLocalReaderSignature(
  secret: string,
  serializedPayload: string,
  signature: string
) {
  if (!/^[a-f0-9]{64}$/u.test(signature)) return false;
  const expected = Buffer.from(signLocalReaderPayload(secret, serializedPayload), "hex");
  const received = Buffer.from(signature, "hex");
  return expected.length === received.length && timingSafeEqual(expected, received);
}
