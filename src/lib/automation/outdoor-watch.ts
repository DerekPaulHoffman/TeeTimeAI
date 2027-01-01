import { z } from "zod";
import { sampleWindow } from "./responder-progress";
import type { DirectoryDiagnostic } from "../local-reader/outdoor-directory";

export const outdoorWatchVersion = "outdoor-source-watch-v1";
// One in-progress and one final plan per scheduled window. A sweep may
// straddle the hour while processing several independent groups. Its final
// snapshot must not consume the following cycle's slot.
export function sourceWatchRunId(time: number, pending: boolean) {
  return outdoorWatchVersion + "-" + sampleWindow(time) + (pending ? "-running" : "-settled");
}

export const sourcePlanMaxAge = 16 * 60_000;
const maxDelay = 7 * 86_400_000;
const reason = z.enum([
  "CITY_BOOKING_PAUSED", "DIRECTORY_READ_DENIED", "DIRECTORY_SERVER_DENIED", "DIRECTORY_ACCESS_NOTICE",
  "COUNTY_BOOKING_404", "SIGN_IN_LINK", "PHONE",
  "VERIFY_REOPENED_COUNTY_PORTAL", "COUNTY_PAGE_DENIED",
  "WALK_IN", "RECHECK_REOPENING", "RESERVATIONS_PAUSED",
  "EMAIL_VERIFICATION_REQUIRED", "READER_ACCESS_CHALLENGE", "NOTEEFY_ACCESS_NOTICE", "PLACE_TEMPORARILY_CLOSED", "PLACE_WITHOUT_WEBSITE",
  "PRIVATE_CLUB_NOTICE", "RESIDENT_ASSOCIATION", "PRACTICE_FACILITY", "PACKAGE_DIRECTORY",
]);
const plan = z.object({
  courseId: z.string().min(1).max(64),
  incidentId: z.string().min(1).max(64),
  cycle: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  reason,
  checked: z.number().int().positive(),
  next: z.number().int().positive(),
}).strict();

export type WatchPlan = z.infer<typeof plan>;
export function isDirectoryBarrier(reason: string | undefined) {
  return reason === "DIRECTORY_ACCESS_NOTICE" || reason === "DIRECTORY_READ_DENIED" || reason === "DIRECTORY_SERVER_DENIED";
}
export type DisplayWatch = WatchPlan & { previousPauseAt?: number; readDiagnostic?: DirectoryDiagnostic;
  countyPortalMissing?: true;
  calendar?: {day:string;emptyDay?:string;status:"IDENTITY_UNCONFIRMED"|"UNCONFIRMED"|"NO_OPENINGS"|"OPENINGS"};
  seasonRetry?: "CAPACITY_BUSY" | "UNREAD";
  seasonal?: "COURSE_CLOSED" | "WINTER_SCHEDULE"; providerPause?:true; ratesDay?:number; springYear?:number };
const directoryDetails: Record<DirectoryDiagnostic,string> = {
  ACCESS_NOTICE: "The browser encountered a verification prompt.",
  STILL_LOADING: "The city page was still loading at the reader deadline.",
  ROUTE_CHANGED: "The browser left the approved city directory.",
  TAB_UNAVAILABLE: "The reader lost access to its browser tab.",
  NO_CALLBACK: "The city page loaded but returned no result to the reader.",
  MISSING_HEADING: "The page did not identify the city golf directory.",
  DIRECTORY_IDENTITY_UNCONFIRMED: "The reader could not verify the city golf directory from its heading or course listings.",
  EMPTY_DOCUMENT: "The city page did not display any text.",
  AMBIGUOUS_NOTICE: "The city reservation notice was unclear.",
  EMPTY_DIRECTORY: "The city directory showed no booking notice or named calendar.",
};
export const identityMessages = {
  DIRECTORY_ACCESS_NOTICE: "The browser encountered an access notice on the city directory. Online booking status is unverified.",
  DIRECTORY_READ_DENIED: "The city directory refused the background reader’s request (HTTP 403). Online booking status is unverified.",
  DIRECTORY_SERVER_DENIED: "The browser could not verify the city directory. The server received HTTP 403. Online booking status is unknown.",
  VERIFY_REOPENED_COUNTY_PORTAL: "The county portal responded. The calendar for this course still needs verification.",
  COUNTY_PAGE_DENIED: "The county site denied the server read (403). The current link is unverified.",
  EMAIL_VERIFICATION_REQUIRED: "The public tee sheet redirects to email verification.",
  READER_ACCESS_CHALLENGE: "The reader reported an access challenge on the official booking page. The calendar is still unverified.",
  PRIVATE_CLUB_NOTICE: "The club identifies itself as private. Recheck for public play.",
  RESIDENT_ASSOCIATION: "The owners association has no verified public tee sheet.",
  PRACTICE_FACILITY: "The site lists practice and putting facilities. A public golf course is unconfirmed.",
  PACKAGE_DIRECTORY: "The site offers packages across multiple courses. An individual course is unconfirmed.",
  PLACE_TEMPORARILY_CLOSED: "The matching place is temporarily closed. Recheck for reopening.",
  PLACE_WITHOUT_WEBSITE: "The matching place lists no website. Recheck for an official source.",
} as const;
export type SourceLookup = "openings" | "online" | "empty" | "offline" | "limited" | "listing";
export type SourceWatch = { message: string; checkedAt: Date; nextAt: Date; lookupGroup?: SourceLookup };

// Describe the last qualified read only. A blocked reader cannot tell us
// what a golfer sees, and a dated empty result is not a seasonal closure.
function lookupGroup(row:DisplayWatch):SourceLookup {
  switch(row.reason) {
    case "DIRECTORY_ACCESS_NOTICE":
      if(row.calendar?.status==="OPENINGS")return "openings";
      if(row.calendar?.status==="NO_OPENINGS")return "empty";
      if(row.calendar?.status==="IDENTITY_UNCONFIRMED")return "listing";
      return "online";
    case "SIGN_IN_LINK": case "EMAIL_VERIFICATION_REQUIRED": case "NOTEEFY_ACCESS_NOTICE":
    case "COUNTY_PAGE_DENIED": case "COUNTY_BOOKING_404": case "VERIFY_REOPENED_COUNTY_PORTAL":
    case "DIRECTORY_READ_DENIED": case "DIRECTORY_SERVER_DENIED": case "READER_ACCESS_CHALLENGE":
      return "online";
    case "PHONE": case "WALK_IN":
      return "offline";
    case "CITY_BOOKING_PAUSED": case "RESERVATIONS_PAUSED": case "RECHECK_REOPENING":
    case "PRIVATE_CLUB_NOTICE": case "RESIDENT_ASSOCIATION":
      return "limited";
    case "PRACTICE_FACILITY": case "PACKAGE_DIRECTORY": case "PLACE_WITHOUT_WEBSITE":
    case "PLACE_TEMPORARILY_CLOSED":
      return "listing";
  }
}
const messages: Record<WatchPlan["reason"], string> = {
  ...identityMessages,
  NOTEEFY_ACCESS_NOTICE: "Chrome encountered an access check on the dated booking page. The responder will check the official link again.",
  CITY_BOOKING_PAUSED: "The city has paused online reservations.",
  COUNTY_BOOKING_404: "The county booking page returned a 404.",
  SIGN_IN_LINK: "The booking link opens a sign-in page. No public calendar was verified.",
  PHONE: "The course directs golfers to call for tee times.",
  WALK_IN: "The course describes walk-in play.",
  RECHECK_REOPENING: "The course reports a closure or reservation pause.",
  RESERVATIONS_PAUSED: "Online reservations are paused.",
};

export function sourceWatchPlan(candidate: unknown, now: number) {
  const result = plan.safeParse(candidate);
  if (!result.success) return null;
  const row = result.data;
  if (row.checked > now || row.next <= now || row.next - row.checked > maxDelay) return null;
  return row;
}

// A scheduled watch describes the next opportunity to inspect a source.
// It never changes incident state, technical eligibility or recovery counts.
export function readSourceWatches(report: { completedAt: Date | null; audit: unknown } | null, now: Date) {
  return checkedSourceWatches(report,now) ?? new Map<string, WatchPlan>();
}

// An empty plan is a valid scheduler signal. Missing or invalid evidence is
// not an empty plan and must interrupt unattended coverage.
export function checkedSourceWatches(report: { completedAt: Date | null; audit: unknown } | null, now: Date) {
  const watches = new Map<string, WatchPlan>();
  const stamp = report?.completedAt;
  if (!stamp || !(+stamp <= +now && +stamp > +now - sourcePlanMaxAge)) return null;
  const parsed = z.object({ rows: z.array(plan).max(100) }).strict().safeParse(report.audit);
  if (!parsed.success) return null;
  const seen = new Set<string>();
  for (const row of parsed.data.rows) {
    if (seen.has(row.courseId) || !sourceWatchPlan(row, +stamp)) return null;
    seen.add(row.courseId);
    if (row.next > +now) watches.set(row.courseId, row);
  }
  return watches;
}

export function currentSourceWatch(
  row: DisplayWatch | undefined,
  course: { id: string; isPublic: boolean | null; monitoringStatus: {state: string} | null;
    supportIncident: {id: string; status: string; cycle: number; revision: number; activeRealSearchCount: number;
      decisionAt: Date | null; resolvedAt: Date | null; resolution: string | null; activeBatchId: string | null;
      failureClass: string | null; humanReviewReason: string | null; nextAttemptAt: Date | null} | null },
  activeAlerts: number,
): SourceWatch | undefined {
  const i = course.supportIncident;
  if (row?.seasonal) {
    if (row.reason !== "RECHECK_REOPENING" || course.id !== row.courseId || course.isPublic === false ||
        activeAlerts !== 0 || !i || i.id !== row.incidentId || i.cycle !== row.cycle || i.revision !== row.revision ||
        i.activeRealSearchCount !== 0 || i.decisionAt !== null || i.resolution !== null || i.resolvedAt !== null ||
        i.activeBatchId !== null || !(
          (i.status === "AUTO_INVESTIGATING" && course.monitoringStatus?.state === "AUTO_INVESTIGATING") ||
          (i.status === "NEEDS_HUMAN" && i.humanReviewReason === "AUTOMATION_STALLED" &&
            course.monitoringStatus?.state === "ENGINEERING_VERIFICATION_NEEDED")
        )) return;
    return { checkedAt:new Date(row.checked), nextAt:new Date(row.next), lookupGroup:lookupGroup(row),
      message:row.seasonal === "COURSE_CLOSED" ? "The official course site reports a seasonal closure." :
        row.ratesDay ? "The course lists December "+row.ratesDay+" as its usual closing date. Current availability is unconfirmed." :
        "The official course site reports a winter schedule." };
  }
  if (!row || course.id !== row.courseId || !course.isPublic || activeAlerts !== 0 ||
      course.monitoringStatus?.state !== "ENGINEERING_VERIFICATION_NEEDED" ||
      !i || i.status !== "NEEDS_HUMAN" || i.id !== row.incidentId || i.cycle !== row.cycle ||
      i.revision !== row.revision || i.activeRealSearchCount !== 0 || i.decisionAt !== null ||
      i.resolution !== null || i.resolvedAt !== null || i.activeBatchId !== null ||
      (i.nextAttemptAt && +i.nextAttemptAt > row.next) ||
      (row.providerPause
        ? row.reason!=="RESERVATIONS_PAUSED" || i.humanReviewReason!=="AUTOMATION_STALLED"
        : row.reason==="NOTEEFY_ACCESS_NOTICE"
        ? i.failureClass!=="CHALLENGE" || i.humanReviewReason!=="AUTOMATION_STALLED"
        : !["MISSING_SOURCE","MISSING_METADATA"].includes(i.failureClass ?? "")) ||
      !["AUTOMATION_STALLED", "SOURCE_UNVERIFIED"].includes(i.humanReviewReason ?? "") &&
      !(i.humanReviewReason==="OTHER_TECHNICAL_LIMITATION" &&
        ["EMAIL_VERIFICATION_REQUIRED","READER_ACCESS_CHALLENGE","PLACE_TEMPORARILY_CLOSED","PLACE_WITHOUT_WEBSITE"].includes(row.reason))) return;
  let message = messages[row.reason];
  if(row.reason==="COUNTY_PAGE_DENIED" && row.countyPortalMissing)
    message="The county site denied the course page request (403). The shared booking page returned 404. Tee times remain unverified.";
  if(row.reason==="DIRECTORY_ACCESS_NOTICE" && row.calendar) {
    const {day,status,emptyDay}=row.calendar;
    const emptyDates=emptyDay ? emptyDay+" or "+day : day;
    message="The city directory requested verification. "+({
      IDENTITY_UNCONFIRMED:"The provider listing could not be matched to this course.",
      UNCONFIRMED:"The provider could not confirm a calendar for "+day+".",
      NO_OPENINGS:"No two-player openings from 6 a.m. to 5 p.m. local time on "+emptyDates+".",
      OPENINGS:(emptyDay?"No matching times on "+emptyDay+". ":"")+"The provider listed openings for "+day+". Monitoring still needs verification.",
    })[status];
  }
  if(row.providerPause && row.springYear)
    message="Closed for the season. The booking page says the course expects to reopen in spring "+row.springYear+".";
  else if(row.providerPause && row.ratesDay)message+=" The course lists December "+row.ratesDay+" as its usual closing date.";
  if(row.providerPause && row.seasonRetry)message+=row.seasonRetry==="CAPACITY_BUSY"
    ? " The seasonal check is waiting for a free reader." : " The seasonal notice could not be refreshed.";
  if (row.reason === "DIRECTORY_SERVER_DENIED" && row.readDiagnostic)
    message = directoryDetails[row.readDiagnostic] + " The server received HTTP 403. Online booking status is unknown.";
  if (isDirectoryBarrier(row.reason) &&
      row.previousPauseAt && row.previousPauseAt > 0 && row.previousPauseAt < row.checked) {
    const date = new Date(row.previousPauseAt).toLocaleDateString("en-US", {
      month:"short", day:"numeric", year:"numeric", timeZone:"America/Chicago",
    });
    message += ` On ${date}, the city reported a pause in online reservations.`;
  }
  return { message, checkedAt: new Date(row.checked), nextAt: new Date(row.next), lookupGroup:lookupGroup(row) };
}
