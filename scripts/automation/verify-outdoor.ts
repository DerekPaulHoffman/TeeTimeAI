import { prisma } from "@/lib/prisma";
import {alternateOpeningDay} from "@/lib/automation/outdoor-lakeside-proof";
import {cityCalendarSweep,cityContact,cityTickets,hasCityObservation,cityBatchAlternate,cityPrimaryDate,cityAlternateDate,
  readCityAlternate,cityFacilityPrefix,signedCityOpening,signedCityDayCurrent,signedCityBatchDate,type CityTicket} from "@/lib/automation/outdoor-city-calendar";
import {isTeeItUpMetadata} from "@/lib/adapters/teeitup";
import {currentCityReview} from "@/lib/automation/outdoor-directory-website";
import { reviewedCalendars, proveRound, bindRound } from "@/lib/automation/reviewed-outdoor-round";
import { municipalPreflight, municipalCalendarReview } from "@/lib/automation/outdoor-municipal-calendar";
import { detachedCpsReview, missingCpsReview } from "@/lib/automation/outdoor-cps-calendar";
import { signedCpsCalendar } from "@/lib/automation/outdoor-cps-proof";
import {lateCpsCalendar,readCpsTimeouts,type CpsTimeout} from "@/lib/automation/outdoor-source-repair";
import { confirmedCpsLink, cpsSearchRoot, discoveredCpsCalendar } from "@/lib/automation/outdoor-cps-link";
import { stopOutdoorVerification } from "@/lib/searches/email-actions";
import { loadCoverage } from "@/lib/operator/coverage";
import { setTimeout as wait } from "node:timers/promises";
import { isForeupMetadata } from "@/lib/adapters/foreup";
import {currentCityEntry,datedCalendarConfirmed,matchesScheduledCalendar,matchingCityClub,readCandidateCalendar} from "@/lib/automation/outdoor-public-calendar";
import {cityClubName} from "@/lib/local-reader/omaha-profile";
import { fetchQuick18TeeSheet, isQuick18Metadata } from "@/lib/adapters/quick18";
import { isGolfWithAccessMetadata } from "@/lib/adapters/golf-with-access";
import { isTeeQuestMetadata } from "@/lib/adapters/teequest";
import { readForeupPublicConfiguration, readForeupStandardPublicSchedule } from "@/lib/automation/foreup-public-configuration";
import { fetchCourseTeeSheet } from "@/lib/automation/course-provider-read";
import { buildBrowserDiscovery } from "@/lib/automation/browser-discovery";
import { Prisma } from "@prisma/client";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findLinkedClub, proveOutdoorCalendar, publicCatalogLink, namedPublicCalendar, findNamedReader } from "@/lib/automation/outdoor-calendar-verification";
import { getLocalReaderCourseVerification, queueLocalReaderCourseVerification } from "@/lib/local-reader/service";
import { recordAndApplyBrowserDiscoveryToCourse } from "@/lib/automation/db-service";
import { getLocalReaderCourseKey, getLocalReaderJobUrl } from "@/lib/local-reader/course-key";
import { readOfficialOutdoorPage } from "@/lib/automation/search-monitoring-discovery";
import { outdoorTestStarted, outdoorVerificationGroups, readerCandidate, repeatOutdoorProof, reviewedSheet, sameCalendarWrite, verifiedSheetIdentity, type Review } from "@/lib/automation/outdoor-recovery";
import {isPublicSheet} from "@/lib/local-reader/course-key";
import {citySheet,movedCityPage,openingReaderBarrier} from "@/lib/automation/outdoor-recovery";
import {balloonFiestaReview,balloonFiestaSource,countyCoursePage,outdoorReadTarget,publicPlayGuide} from "@/lib/automation/outdoor-followup";
import {currentOutdoorReviews,currentSourceKey,sourceReviewKey} from "@/lib/automation/outdoor-current-reviews";
import {readMembershipNoteefy,readPlayGuideReader} from "@/lib/automation/outdoor-play-guide-reader";
import {countyTeeQuestRead,currentCountyRead} from "@/lib/automation/outdoor-county-calendar";
import {activeScheduledCalendar,readerPageCalendar,type PublicReaderPage} from "@/lib/automation/outdoor-directory-authority";
import {dueOpeningChecks} from "@/lib/automation/outdoor-opening-check";
import {recordOpeningLaunch} from "@/lib/automation/outdoor-opening-proof";
import {availableRestartDate,restartBatchDate,restartHasOpenings} from "@/lib/automation/outdoor-calendar-restart";
import {challengeHandedOff,interruptedCheckHandedOff,interruptedOutdoorChecks,recordInterruptedCheck,sameInterruptedSource} from "@/lib/automation/outdoor-interrupted-checks";
import { outdoorProofFields } from "@/lib/automation/outdoor-monitoring-proof";
import { currentSignInRead,eligiblePublicDetails,readDetailsNoteefy,signInNavigation } from "@/lib/automation/outdoor-login-calendar";
import { namedTenForeOutdoorPage } from "@/lib/automation/outdoor-calendar-verification";
import { tenForeReopening, sameReopening, type Reopening } from "@/lib/automation/outdoor-tenfore-reopening";
import { clubReview, deferClub, inspectClub } from "@/lib/automation/outdoor-club-admission";
import { clubBinding,confirmedClubCalendar } from "@/lib/automation/outdoor-club-calendar";
import { validTenForeReading } from "@/lib/automation/outdoor-tenfore-proof";

import { buildProviderFailureFingerprint } from "@/lib/automation/provider-capabilities";
import { inspectPage,officialNoteefyCalendar } from "@/lib/automation/outdoor-calendar-verification";
import {noteefyRechecks, readerResultTime, validDetachedNoteefy, validNoteefyRecheck, type NoteefyReview} from "@/lib/automation/outdoor-noteefy-recheck";
import {
  outdoorVerificationOwner as owner,
  outdoorVerificationWindow,
  outdoorVerificationEmail as email,
} from "@/lib/automation/outdoor-verification-owner";
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const responder = args.includes("--responder");
const rotation = responder && args.includes("--rotation");
const selected = rotation ? (process.env.OUTDOOR_RECOVERY_IDS ?? "").split(",") : [];
function readReports():Review[] {
  try {
    const rows:Review[] = JSON.parse(
      readFileSync(
        join(
          process.env.USERPROFILE!,
          ".codex",
          "automations",
          "tee-time-spot-course-support-responder",
          "outdoor-sources.json",
        ),
        "utf8",
      ),
    );
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}
const reports=responder?readReports():[];
const {leads,sheets:sheetReports}=currentOutdoorReviews(rotation ? reports.filter(r=>selected.includes(r?.id)) : []);
function linkedCandidates(clubs = false): string[] {
  return [...currentOutdoorReviews(reports).sheets]
      .filter(([,urls]) => urls.some(
            (u) => clubs ? /^https?:\/\/app\.membersports\.com\/book-linked-clubs-tee-time\//.test(u) :
              /^https:\/\/(?:golfwithaccess\.com|bookateetime\.teequest\.com)\/course\//.test(
                u,
              ) ||
              (URL.canParse(u) &&
                /^\/book-tee-times\/?$/.test(new URL(u).pathname)),
          ),
      )
      .slice(0, 10)
      .map(([key]) => key);
}
const linked = rotation ? [] : linkedCandidates();
const clubs = responder ? linkedCandidates(true) : [];
const names = args.filter((a) => !a.startsWith("--"));
const test = {
  trafficClass: "TEST",
  syntheticMultiCycle: true,
  mode: "OUTDOOR",
  alertEmail: email,
  user: { clerkUserId: owner, email },
} as const;

// Recheck only independently readable calendars. A catalog is selection
// evidence, never a repair. Only the deployed workflow can restore monitoring.
export async function reviewCandidates(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  savedCalendars:string[]=[],
  rechecks:ReadonlyMap<string,NoteefyReview>=new Map(),
) {
  const eligible=[...rechecks.keys()].filter(id=>selected.includes(id));
  const updates=eligible.filter(id=>rechecks.get(id)?.upgrade);
  // Only the scheduled rotation may inspect a retained sign-in. Apply this
  // predicate again in the serializable write, together with the ordinary
  // course, incident, assignment, demand and recent-test exclusions below.
  const loginReview=Prisma.sql`(${rotation && process.env.SCHEDULED_VERIFICATION==="1"}
    AND c.id=ANY(${selected}::text[]) AND c."monitoringMode"='AUTOMATIC'
    AND c.website IS NOT NULL AND c.address IS NOT NULL AND c."bookingMetadata" IS NULL
    AND c."bookingWindowDaysAhead" IS NULL AND c."bookingWindowEvidenceUrl" IS NULL
    AND c."bookingReleaseTimeLocal" IS NULL AND c."observedInventoryHorizonDaysAhead" IS NULL
    AND i."decisionActorId" IS NULL AND i."failureClass"='MISSING_SOURCE'
    AND i."bookingUrlSnapshot"=c.website
    AND ((c."providerFamilyKey"='SOURCE_MISSING' AND c."detectedBookingUrl" IS NULL
      AND c."bookingMethod"='UNKNOWN' AND c."bookingAccessMode"='UNKNOWN'
      AND c."automationReason"='NONE' AND c."automationEligibility"='UNKNOWN')
      OR (c."providerFamilyKey"='www.driverpos.io' AND i."providerFamilyKey"=c."providerFamilyKey"
        AND c."detectedBookingUrl" ~ '^https://www[.]driverpos[.]io/[a-zA-Z0-9]+/sign-in$'
        AND c."detectedPlatform"='CUSTOM' AND c."bookingMethod"='PUBLIC_ONLINE'
        AND c."bookingAccessMode"='ACCOUNT_REQUIRED' AND c."automationReason"='ACCOUNT_REQUIRED'
        AND c."automationEligibility"='NEEDS_REVIEW')))`;
  return db.$queryRaw<
    (Reopening & {
      club: string | null;
      id: string;
      name: string;
      timeZone: string;
      bookingMetadata: unknown;
      website: string | null;
      address: string | null;
      updatedAt: Date;
      detectedBookingUrl: string | null;
      bookingMethod: string;
      automationEligibility: string;
      loginReview: boolean;
      humanReviewReason: string | null;
      cpsReview: boolean;
      missingCps: boolean;
      incidentId: string;
      cycle: number;
      revision: number;
      family: string;
      incidentStatus: "AUTO_INVESTIGATING" | "NEEDS_HUMAN";
    })[]
  >`
    SELECT c.id,c.name,c."timeZone",c."bookingMetadata",c.website,c.address,c."updatedAt",c."detectedBookingUrl",
      c."bookingMethod",c."automationEligibility",i.id "incidentId",i.cycle,i.revision,c."providerFamilyKey" as family,i.status as "incidentStatus",
      scope."loginReview", i."humanReviewReason", scope."cpsReview", scope.club,
      coalesce(${missingCpsReview(rotation && process.env.SCHEDULED_VERIFICATION==="1")},false) AS "missingCps",
      reopening.outdoor, reopening.binding, reopening.previous, reopening.latest
    FROM "Course" c JOIN "CourseSupportIncident" i ON i."courseId"=c.id
    ${tenForeReopening(rotation && process.env.SCHEDULED_VERIFICATION==="1")}
    CROSS JOIN LATERAL (SELECT coalesce(${loginReview},false) AS "loginReview",
      ${clubReview(rotation && apply && process.env.SCHEDULED_VERIFICATION==="1")} AS club,
      coalesce(${detachedCpsReview(rotation && process.env.SCHEDULED_VERIFICATION==="1")},false) AS "cpsReview",
      ${municipalCalendarReview(rotation && process.env.SCHEDULED_VERIFICATION==="1")} AS municipal) scope
    WHERE c."isPublic" AND (scope.municipal OR scope."cpsReview" OR reopening.outdoor IS NOT NULL OR scope."loginReview" OR (c."monitoringMode"='AUTOMATIC'
      AND (c."automationReason"='NONE' OR (c.id=ANY(${selected}::text[]) AND c."providerFamilyKey"='mountsnow.quick18.com'
        AND c."automationReason"='OTHER' AND c."bookingAccessMode"='UNKNOWN')
        OR (c.id=ANY(${selected}::text[]) AND c."providerFamilyKey"='TENFORE'
        AND c."automationReason"='CAPTCHA_OR_QUEUE' AND c."bookingAccessMode"='CAPTCHA_OR_QUEUE')))
        OR (c.id=ANY(${selected}::text[]) AND c."monitoringMode"='LOCAL_READER_ONLY'
          AND c."providerFamilyKey"='NOTEEFY' AND c."automationReason"='OTHER'
          AND i.status='NEEDS_HUMAN' AND i."humanReviewReason"='AUTOMATION_STALLED'
          AND c."bookingAccessMode"='PUBLIC_SIGNED_OUT' AND (c.id=ANY(${eligible}::text[]) OR
            (i."failureClass"<>'CHALLENGE' AND EXISTS (
            SELECT FROM "CourseMonitoringEvent" e WHERE e."incidentId"=i.id AND e."courseId"=c.id
              AND e."evidenceUrl"=c."detectedBookingUrl" AND e.source='COURSE_SUPPORT_RESPONDER'
              AND e.audit->>'action'='verify_dated_outdoor_sheet' AND e.audit->>'cycle'=i.cycle::text)))))
      AND (NOT ${rotation} OR (c.id=ANY(${selected}::text[]) AND c."activeAccessRecipeId" IS NULL))
      AND (scope.club IS NOT NULL OR scope.municipal OR scope."cpsReview" OR scope."loginReview" OR (c.id=ANY(${selected}::text[]) AND c."providerFamilyKey"='mountsnow.quick18.com'
          AND c."bookingMetadata" IS NULL AND c."bookingMethod"='UNKNOWN' AND c."automationEligibility"='NEEDS_REVIEW'
          AND i."humanReviewReason"='SOURCE_UNVERIFIED' AND i.status='NEEDS_HUMAN')
        OR (c.id=ANY(${selected}::text[]) AND c.website IS NOT NULL AND c."providerFamilyKey" IN ('TENFORE','NOTEEFY')
          AND c."bookingMethod"='PUBLIC_ONLINE' AND c."automationEligibility"='NEEDS_REVIEW'
          AND c."bookingMetadata" IS NULL AND c."detectedBookingUrl" IS NOT NULL)
        OR (c.id=ANY(${selected}::text[]) AND c.website IS NOT NULL
          AND c."bookingMethod"='UNKNOWN' AND c."automationEligibility"='UNKNOWN'
          AND c."bookingMetadata" IS NULL AND c."providerFamilyKey" IN ('MEMBERSPORTS','CPS')
          AND c."detectedBookingUrl" IS NOT NULL)
        OR (i."engineeringOnly" AND c."automationEligibility"='UNKNOWN' AND c."bookingMethod"='UNKNOWN'
        AND c."providerFamilyKey"='FOREUP' AND c."bookingMetadata" IS NULL AND c.website IS NOT NULL
        AND c."detectedBookingUrl" IS NOT NULL AND i."humanReviewReason" IS NULL
        AND EXISTS (SELECT FROM "CourseAutomationDiscovery" d WHERE d."courseId"=c.id
          AND d."bookingUrl"=c."detectedBookingUrl" AND d."detectedPlatform"='FOREUP'
          AND d.status='INSPECTED' AND d.evidence->>'learnedFrom'='foreup-url-without-schedule'))
        OR (i."engineeringOnly" AND c."automationEligibility"='ALLOWED' AND c."bookingMethod"='PUBLIC_ONLINE'
          AND c."providerFamilyKey"='QUICK18' AND c."bookingAccessMode"='PUBLIC_SIGNED_OUT'
          AND i."humanReviewReason" IS NULL AND c."bookingMetadata"->>'providerCourseId' IS NOT NULL
          AND c."bookingMetadata"->>'bookingBaseUrl'=c."detectedBookingUrl"
          AND c."bookingMetadata"->>'courseName'=c.name)
        OR ((i."engineeringOnly" OR c.id=ANY(${selected}::text[])) AND c."automationEligibility"='ALLOWED' AND c."bookingMethod"='PUBLIC_ONLINE'
        AND c."providerFamilyKey"='FOREUP' AND c."detectedPlatform"='FOREUP'
        AND c."bookingMetadata"->>'scheduleId' IS NOT NULL)
        OR (${currentSourceKey}=ANY(${clubs}::text[]) AND c.website IS NOT NULL AND c.address IS NOT NULL
          AND c."bookingMetadata" IS NULL AND c."bookingMethod"='UNKNOWN' AND c."automationEligibility"='UNKNOWN'
          AND i."humanReviewReason" IS NULL AND
          ((c."providerFamilyKey"='SOURCE_MISSING' AND c."detectedBookingUrl" IS NULL)
           OR (c."providerFamilyKey"='MEMBERSPORTS' AND c."detectedBookingUrl" IS NOT NULL)))
        OR ((c.id=ANY(${selected}::text[]) OR ${currentSourceKey}=ANY(${linked}::text[])) AND c.website IS NOT NULL AND
          ((c."bookingMethod"='UNKNOWN' AND c."automationEligibility"='UNKNOWN' AND (i."failureClass"='MISSING_SOURCE'
            OR (c.id=ANY(${selected}::text[]) AND c."providerFamilyKey"='SOURCE_MISSING' AND i."failureClass"='MISSING_METADATA'))
            AND c."bookingMetadata" IS NULL AND c."providerFamilyKey" IN ('SOURCE_MISSING','GOLF_WITH_ACCESS'))
          OR ((c."providerFamilyKey" IN ('GOLF_WITH_ACCESS','TEEQUEST','CLUB_CADDIE')
            OR (c.id=ANY(${selected}::text[]) AND c."providerFamilyKey"='FOREUP')) AND c."bookingMethod"='PUBLIC_ONLINE'
            AND c."automationEligibility"='ALLOWED'))))
      AND ((i.status='AUTO_INVESTIGATING' AND i."nextAttemptAt" <= (now() AT TIME ZONE 'UTC'))
        OR (c.id=ANY(${selected}::text[]) AND i.status='NEEDS_HUMAN'
          AND (i."humanReviewReason" IN ('AUTOMATION_STALLED','SOURCE_UNVERIFIED')
            OR (i."humanReviewReason"='OTHER_TECHNICAL_LIMITATION' AND c."providerFamilyKey"='CPS'
              AND i."failureClass"='MISSING_METADATA' AND c."detectedBookingUrl" IS NOT NULL AND c.website IS NOT NULL))
          AND (i."nextAttemptAt" IS NULL OR i."nextAttemptAt" <= (now() AT TIME ZONE 'UTC')
            OR (${currentSourceKey}=ANY(${[...leads.keys()]}::text[])
              AND i."humanReviewReason"='AUTOMATION_STALLED' AND i."failureClass" IN ('MISSING_SOURCE','MISSING_METADATA')
              AND (c."providerFamilyKey"='SOURCE_MISSING' OR
                (c."providerFamilyKey"='GOLF_WITH_ACCESS' AND c.id=ANY(${savedCalendars}::text[])))))
          AND (scope.club IS NOT NULL OR scope.municipal OR scope."loginReview" OR c."providerFamilyKey" IN ('mountsnow.quick18.com','NOTEEFY','TENFORE','MEMBERSPORTS','CPS','SOURCE_MISSING','GOLF_WITH_ACCESS','TEEQUEST','FOREUP','CLUB_CADDIE'))))
      AND i."activeBatchId" IS NULL AND i."activeRealSearchCount"=0
      AND i.resolution IS NULL AND i."decisionAt" IS NULL AND i."resolvedAt" IS NULL
      AND EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active
        AND o.kind='OUTDOOR' AND o."publicAccessStatus"='PUBLIC')
      AND (reopening.outdoor IS NOT NULL OR scope.club IS NOT NULL OR NOT EXISTS
        (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind!='OUTDOOR'))
      AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" t ON t.id=p."teeSearchId"
        WHERE p."courseId"=c.id AND (t.status IN ('ACTIVE','PAUSED') OR
          (t."trafficClass"='TEST' AND t."createdAt" > (now() AT TIME ZONE 'UTC') - interval '12 hours'
           -- A signed parser change can revisit only its own stopped
           -- challenge test and the exact unsigned expiry it replaced.
           AND NOT (c.id=ANY(${updates}::text[]) AND i."firstAffectedSearchId" IS NOT NULL
             AND t."syntheticMultiCycle" AND t.mode='OUTDOOR' AND t.status='CANCELLED'
             AND t."checkStatus"='STOPPED' AND t."nextCheckAt" IS NULL AND t.players=2
             AND t."alertEmail" IS NOT NULL AND t."alertEmail"=${email} AND cardinality(t."additionalEmails")=0
             AND EXISTS (SELECT FROM "User" u WHERE u.id=t."userId" AND u."clerkUserId"=${owner} AND u.email=${email})
             AND NOT EXISTS (SELECT FROM "SearchEmailDelivery" d WHERE d."teeSearchId"=t.id)
             AND (t.id=i."firstAffectedSearchId" OR EXISTS (
               SELECT FROM "AutomationRun" a JOIN "LocalReaderJob" j ON j.id=a.audit->>'expiredJob'
               WHERE a."promptVersion"='outdoor-interrupted-check-v1' AND a.status='COMPLETED'
                 AND a.outcome='test_prepared' AND a.audit->>'courseId'=c.id AND a.audit->>'incident'=i.id
                 AND a.audit->>'search'=i."firstAffectedSearchId" AND a.audit->>'cycle'=(i.cycle-1)::text
                 AND j."courseId"=c.id AND j."teeSearchId"=t.id AND j.status='EXPIRED' AND j.result IS NULL)))
           AND NOT (((${currentSourceKey}=ANY(${clubs}::text[]) AND c."providerFamilyKey"='MEMBERSPORTS')
             OR (c.id=ANY(${selected}::text[]) AND c."providerFamilyKey"='NOTEEFY'
               AND EXISTS (SELECT FROM "User" u WHERE u.id=t."userId" AND u."clerkUserId"=${owner})))
             AND t."syntheticMultiCycle" AND t.status='CANCELLED' AND t."checkStatus"='STOPPED'
             AND t."alertEmail"=${email} AND EXISTS (SELECT FROM "CourseProbe" b
               WHERE b."teeSearchId"=t.id AND b."courseId"=c.id AND b.outcome='NEEDS_ADAPTER')
             AND NOT EXISTS (SELECT FROM "CourseProbe" b
               WHERE b."teeSearchId"=t.id AND b."courseId"=c.id AND b.outcome<>'NEEDS_ADAPTER')))))
      AND NOT EXISTS (SELECT FROM "AutomationRun" a WHERE a.status='RUNNING'
        AND a."promptVersion"='course-support-course-dispatch-v1' AND a.audit->'target'->>'courseId'=c.id)
    ORDER BY (c."stateCode"='CT') DESC NULLS LAST, i."updatedAt", c.id LIMIT 20`;
}

type CalendarCandidate=Awaited<ReturnType<typeof reviewCandidates>>[number];

async function readerPageAuthorized(c:CalendarCandidate,reader:PublicReaderPage,at:Date,url?:string) {
  if(!eligiblePublicDetails(c) || (reader==="instructions" && c.detectedBookingUrl!==null))return false;
  if(c.incidentStatus!=="AUTO_INVESTIGATING")return true;
  const current=await activeScheduledCalendar(prisma,c,{login:c.detectedBookingUrl,reader,at});
  return !!current && current.website===c.website && current.address===c.address && (!url || current.url===url);
}

// Only a new, independently verified public source can reopen a stalled review.
// The monitoring workflow owns every success or failure that follows.
export async function requestCalendarCheck(tx: Prisma.TransactionClient, candidate:Pick<CalendarCandidate,"id"|"incidentId"|"revision"|"cycle"|"incidentStatus"> & Partial<Pick<CalendarCandidate,"updatedAt"|"cpsReview"|"missingCps"|"detectedBookingUrl"|"club">>,
  createdAt:Date, source:{family:"TEEITUP"|"TEEQUEST"|"QUICK18"|"NOTEEFY"|"GOLF_WITH_ACCESS"|"CPS"|"TENFORE"|"PUBLIC_SHEET"|"CHRONOGOLF"|"WEBTRAC";url:string; observedAt:Date;jobId:string|null;repair?:boolean;municipal?:boolean;cityReview?:CityTicket;cityWidget?:{url:string;widgetName:string;clubId:number};cpsUrl?:string;signIn?:{prior:string|null};noteefy?:NoteefyReview;reader?:PublicReaderPage}) {
  if(source.reader && (!source.jobId || source.cpsUrl || source.signIn || source.noteefy ||
      source.family!==(source.reader==="details"?"NOTEEFY":"CPS") ||
      !readerPageCalendar(source.reader,source.url) || (source.reader==="instructions" && candidate.detectedBookingUrl!==null)))return false;
  if(source.cityReview && (source.family!=="TEEITUP" || !source.municipal ||
      candidate.incidentStatus!=="NEEDS_HUMAN" || !candidate.updatedAt ||
      source.url!=="https://city-of-omaha.book.teeitup.com/?course="+source.cityReview.facility ||
      candidate.id!==source.cityReview.id || candidate.incidentId!==source.cityReview.incidentId ||
      candidate.cycle!==source.cityReview.cycle || candidate.revision!==source.cityReview.revision ||
      !await hasCityObservation(tx,source.cityReview,candidate.updatedAt,process.env.OUTDOOR_OPENING_RELEASE,createdAt)))return false;
  if(source.cityReview) {
    if(!candidate.updatedAt)return false;
    const contact=await cityContact(tx,{id:candidate.id,updatedAt:candidate.updatedAt});
    const primary=contact && cityPrimaryDate(createdAt,contact);
    if(!primary || primary.toISOString().slice(0,10)!==(source.cityReview.emptyDay??source.cityReview.day) ||
        (source.cityReview.emptyDay && cityAlternateDate(source.cityReview.emptyDay,createdAt,contact)?.toISOString().slice(0,10)!==source.cityReview.day))return false;
  }
  if(source.cpsUrl!==undefined && (!candidate.missingCps || candidate.incidentStatus!=="AUTO_INVESTIGATING" ||
    source.family!=="CPS" || !source.jobId || cpsSearchRoot(source.cpsUrl)!==source.url))return false;
  const repair=source.repair && (candidate.incidentStatus==="AUTO_INVESTIGATING" || candidate.incidentStatus==="NEEDS_HUMAN") && source.family==="PUBLIC_SHEET" && !!source.jobId;
  const cityClub=source.family==="CHRONOGOLF" && !!source.municipal && !candidate.club;
  if(source.cityWidget && (!cityClub || !source.cityWidget.widgetName ||
      !matchingCityClub(source.cityWidget,source.url,source.cityWidget.clubId)))return false;
  if(cityClub && (!source.jobId || !cityClubName(source.url) || candidate.detectedBookingUrl ||
      !candidate.updatedAt || !(source.observedAt>candidate.updatedAt && source.observedAt<=createdAt) ||
      +createdAt-+source.observedAt>=3600000 ||
      !["NEEDS_HUMAN","AUTO_INVESTIGATING"].includes(candidate.incidentStatus)))return false;
  const scheduled=(source.family==="TEEITUP" || source.family==="TEEQUEST" || cityClub || !!source.cpsUrl || !!source.reader) &&
    candidate.incidentStatus==="AUTO_INVESTIGATING";
  const resumeClub=!!candidate.club && candidate.incidentStatus==="AUTO_INVESTIGATING";
  if (candidate.incidentStatus!=="NEEDS_HUMAN" && !repair && !scheduled && !resumeClub) return true;
  const state=await tx.courseMonitoringStatus.findUnique({where:{courseId:candidate.id}});
  const incident=await tx.courseSupportIncident.findUnique({where:{id:candidate.incidentId}});
  const prior=source.noteefy;
  if(cityClub && (!incident || incident.courseId!==candidate.id || incident.status!==candidate.incidentStatus ||
      incident.decisionActorId || incident.decisionAt || incident.resolvedAt ||
      incident.activeBatchId || incident.activeRealSearchCount!==0 || incident.resolution ||
      incident.cycle!==candidate.cycle || incident.revision!==candidate.revision ||
      !["MISSING_SOURCE","MISSING_METADATA"].includes(incident.failureClass) || (candidate.incidentStatus==="NEEDS_HUMAN" &&
        (!state || state.stateChangedAt>=source.observedAt))))return false;
  // One delayed follow-up for our own cancelled test. Keep the cycle and
  // escalation budget. The original receipt cannot be used for this test.
  if(resumeClub) {
    if(!state || !incident || !source.jobId || source.family!=="CHRONOGOLF" ||
      source.url!==candidate.detectedBookingUrl || incident.bookingUrlSnapshot!==source.url ||
      incident.status!=="AUTO_INVESTIGATING" || state.state!=="AUTO_INVESTIGATING" ||
      !state.revalidationRequestedAt || state.revalidationRequestedAt>=source.observedAt ||
      incident.courseId!==candidate.id || !incident.engineeringOnly || incident.failureClass!=="UNKNOWN" ||
      incident.humanReviewReason || incident.decisionActorId || incident.ownerNotifiedAt || incident.escalatedAt ||
      !incident.nextAttemptAt || incident.nextAttemptAt>source.observedAt)return false;
    await tx.courseSupportIncident.update({where:{id:incident.id,revision:candidate.revision,
      cycle:candidate.cycle,activeBatchId:null,activeRealSearchCount:0,decisionAt:null,resolution:null},
      data:{nextAttemptAt:new Date(+createdAt+1200000),revision:{increment:1}}});
    await tx.courseMonitoringStatus.update({where:{courseId:candidate.id,revision:state.revision},
      data:{revalidationRequestedAt:source.observedAt,nextAutomaticAttemptAt:createdAt,revision:{increment:1}}});
    return true;
  }
  if(candidate.club && (source.family!=="CHRONOGOLF" || !source.jobId || !state || state.stateChangedAt>=source.observedAt ||
      source.url!==candidate.detectedBookingUrl || incident?.courseId!==candidate.id ||
      !incident.engineeringOnly || incident.status!=="NEEDS_HUMAN" || incident.decisionActorId ||
      incident.ownerNotifiedAt || incident.bookingUrlSnapshot!==source.url ||
      !["AUTH","READER_PARSER_MISSING","HTTP_5XX","TIMEOUT"].includes(incident.failureClass)))return false;
  if(prior && (source.family!=="NOTEEFY" || !source.jobId || prior.url!==source.url ||
      candidate.id!==prior.id || candidate.cycle!==prior.cycle || candidate.revision!==prior.revision ||
      incident?.id!==prior.incident || incident.status!=="NEEDS_HUMAN" || incident.failureClass!=="CHALLENGE" ||
      !incident.engineeringOnly || incident.decisionActorId || !state || state.stateChangedAt>=source.observedAt))return false;
  if(candidate.cpsReview && (source.family!=="CPS" || !source.jobId ||
      source.url!==candidate.detectedBookingUrl || !state || state.stateChangedAt>source.observedAt ||
      incident?.courseId!==candidate.id || incident.bookingUrlSnapshot!==source.url+"onlineresweb/search-teetime" ||
      incident.status!=="NEEDS_HUMAN" || incident.humanReviewReason!=="SOURCE_UNVERIFIED" ||
      incident.failureClass!=="MISSING_SOURCE" || incident.decisionActorId || incident.ownerNotifiedAt ||
      (incident.nextAttemptAt && incident.nextAttemptAt>source.observedAt)))return false;
  if (source.family==="WEBTRAC" && (!state || state.stateChangedAt>source.observedAt ||
      !source.jobId || incident?.courseId!==candidate.id || incident.bookingUrlSnapshot!==source.url ||
      !incident.engineeringOnly || incident.status!=="NEEDS_HUMAN" || incident.decisionActorId)) return false;
  if(source.family==="TEEQUEST" && (!source.municipal || incident?.courseId!==candidate.id ||
      incident.decisionActorId || incident.status!==candidate.incidentStatus || incident.failureClass!=="MISSING_SOURCE" ||
      !state || state.stateChangedAt>source.observedAt || incident.resolvedAt || incident.decisionAt ||
      (incident.nextAttemptAt && incident.nextAttemptAt>source.observedAt)))return false;
  if((source.signIn || source.reader) && (!state || state.stateChangedAt>source.observedAt ||
      (source.signIn && source.family!=="TEEITUP") ||
      incident?.courseId!==candidate.id || incident.status!==candidate.incidentStatus ||
      incident.failureClass!=="MISSING_SOURCE" || incident.decisionActorId))return false;
  if (!state || !incident || (scheduled ?
      state.state!=="AUTO_INVESTIGATING" || incident.status!=="AUTO_INVESTIGATING" ||
        incident.humanReviewReason!==null ||
        !await matchesScheduledCalendar(tx,candidate,source.cityWidget?.url??source.cpsUrl??source.url,state.stateChangedAt,
          source.cpsUrl ? {login:null,at:source.observedAt,cpsUrl:source.cpsUrl} :
          source.reader ? {login:candidate.detectedBookingUrl??null,at:source.observedAt,reader:source.reader} :
          source.family==="TEEQUEST" ? {login:null,at:source.observedAt,countyUrl:source.url} :
          source.signIn ? {login:source.signIn.prior,at:source.observedAt} : undefined) :
      repair ?
      !incident.engineeringOnly || incident.failureClass!=="READER_PARSER_MISSING" ||
        incident.status!==candidate.incidentStatus || (incident.status==="NEEDS_HUMAN" ?
          state.state!=="ENGINEERING_VERIFICATION_NEEDED" || incident.humanReviewReason!=="AUTOMATION_STALLED" ||
          (!["trailhead","meadows"].includes(getLocalReaderCourseKey(source.url)??"") &&
            !(getLocalReaderCourseKey(source.url)==="papillion" && incident.bookingUrlSnapshot===source.url) &&
            !(incident.providerFamilyKey==="GOLFNOW" && getLocalReaderCourseKey(source.url)==="lakeside" &&
              incident.bookingUrlSnapshot===source.url)) :
          !["AUTO_INVESTIGATING","DEGRADED_RETRYING"].includes(state.state)) :
      state.state!=="ENGINEERING_VERIFICATION_NEEDED" ||
        (incident.humanReviewReason!=="AUTOMATION_STALLED" &&
          !((source.family==="QUICK18" || source.signIn || (source.reader==="details" && candidate.detectedBookingUrl) ||
            candidate.cpsReview || source.cityReview || (source.municipal && incident.failureClass==="MISSING_SOURCE")) &&
            incident.humanReviewReason==="SOURCE_UNVERIFIED") &&
          !(source.family==="CPS" && source.jobId && incident.humanReviewReason==="OTHER_TECHNICAL_LIMITATION" &&
            incident.failureClass==="MISSING_METADATA" && incident.status==="NEEDS_HUMAN" &&
            (!incident.nextAttemptAt || incident.nextAttemptAt<=source.observedAt))) ||
        (!prior && !candidate.club && !["MISSING_SOURCE","MISSING_METADATA"].includes(incident.failureClass))) ||
      !source.url || (state.lastFailureAt && state.lastFailureAt>=source.observedAt)) {
    return false;
  }
  const family=repair && incident.providerFamilyKey==="GOLFNOW" && getLocalReaderCourseKey(source.url)==="lakeside"
    ? "GOLFNOW" : source.family;
  const failureFingerprint=buildProviderFailureFingerprint({
    providerFamilyKey:family,failureClass:"UNKNOWN",operation:"AVAILABILITY"});
  await tx.courseSupportIncident.update({where:{id:incident.id,revision:candidate.revision,
    cycle:candidate.cycle,activeBatchId:null,activeRealSearchCount:0,decisionAt:null,resolution:null},
    data:{status:"AUTO_INVESTIGATING",providerFamilyKey:family,platformSnapshot:family==="GOLFNOW"?"GOLFNOW":source.family==="TEEITUP"?"TEEITUP":source.family==="CHRONOGOLF"?"CHRONOGOLF":"CUSTOM",
      bookingUrlSnapshot:source.url,kind:"BLOCKED_TOOLING",failureFingerprint,
      failureClass:"UNKNOWN",cycle:{increment:1},revision:{increment:1},engineeringOnly:true,
      attemptCount:0,escalatedAt:null,humanReviewReason:null,nextReminderAt:null,
      nextAttemptAt:new Date(+createdAt+1200000),escalationDeadlineAt:new Date(+createdAt+3600000),
      latestMessage:"We verified the named calendar. Monitoring checks are pending.",
      nextAction:"Check this course through the normal monitoring workflow."}});
  await tx.courseMonitoringStatus.update({where:{courseId:candidate.id,revision:state.revision},
    data:{state:"AUTO_INVESTIGATING",stateChangedAt:createdAt,nextAutomaticAttemptAt:createdAt,
      revalidationRequestedAt:source.observedAt,failureFingerprint,revision:{increment:1}}});
  await tx.courseMonitoringEvent.create({data:{courseId:candidate.id,incidentId:incident.id,occurredAt:createdAt,
    eventType:"REVALIDATION_REQUESTED",source:"COURSE_SUPPORT_RESPONDER",fromState:state.state,
    toState:"AUTO_INVESTIGATING",evidenceUrl:source.url,
    message:source.signIn?"The official site and public provider confirmed the same calendar. Monitoring proof is pending.":
      repair || prior || source.family==="WEBTRAC"?"The updated reader confirmed the calendar. Monitoring proof is pending.":
      "A fresh public calendar replaced the missing source. Monitoring proof is pending.",
    audit:{...(source.family==="QUICK18" || source.family==="TEEITUP" || cityClub?
        {action:"verified_public_calendar",cycle:incident.cycle+1}:{}),priorCycle:incident.cycle,priorEngineeringOnly:incident.engineeringOnly,jobId:source.jobId,
      ...(source.signIn?{priorBookingUrl:source.signIn.prior,officialReadAt:source.observedAt.toISOString()}:{}),
      ...(source.reader?{officialPage:source.reader,priorBookingUrl:candidate.detectedBookingUrl??null,
        officialReadAt:source.observedAt.toISOString()}:{}),
      ...(source.cityReview?{cityDirectoryJob:source.cityReview.job,providerDay:source.cityReview.day}:{}),
      ...(source.cityWidget?{cityWidgetUrl:source.cityWidget.url,cityClubId:source.cityWidget.clubId}:{}),
      monitoringProofRecorded:false}}});
  return true;
}

export async function verifyOutdoor() {
  if (
    !process.env.DATABASE_URL ||
    names.length > 5 ||
    new Set(names).size !== names.length ||
    (responder && apply && !names.length) ||
    (rotation && (selected.length !== names.length || selected.some(id => !/^c[a-z0-9]{20,32}$/.test(id)))) ||
    args.some(
      (a) => a.startsWith("--") && a !== "--apply" && a !== "--responder" && !(rotation && a === "--rotation"),
    )
  )
    throw Error("Check database and arguments");
  const now = new Date();
  if (responder && await prisma.teeSearch.count({where:{user:{clerkUserId:owner},
      mode:"OUTDOOR",trafficClass:"TEST",status:"ACTIVE"}})) {
    console.log({apply,courses:[],deferred:"Outdoor verification in progress"});
    return;
  }
  const approved = new Set<string>();
  const pageReads=new Map<string,{candidate:CalendarCandidate;url:string;at:Date;reader:PublicReaderPage}>();
  const reviews=cityTickets(apply && rotation && responder && process.send && process.env.SCHEDULED_VERIFICATION==="1"
    ? process.env.OUTDOOR_CITY_REVIEWS : undefined,selected);
  const cityDateOverride=cityBatchAlternate(reviews,selected,now);
  const timedOut=readCpsTimeouts(apply && rotation && responder && process.send && process.env.SCHEDULED_VERIFICATION==="1" &&
    !process.env.OUTDOOR_INTERRUPTED_RELEASE && /^[a-f0-9]{40}$/.test(process.env.OUTDOOR_OPENING_RELEASE??"")
    ? process.env.OUTDOOR_CPS_TIMEOUTS : undefined,selected);
  const citySweep=cityCalendarSweep();
  const publicReads=new Map<string,{candidate:CalendarCandidate;
    sheet:NonNullable<Awaited<ReturnType<typeof readCandidateCalendar>>>["sheet"]|NonNullable<ReturnType<typeof countyTeeQuestRead>>;
    city:Awaited<ReturnType<typeof currentCityEntry>>;day:string;signInReviewAt?:Date;cityReview?:CityTicket;
    signedDay?:NonNullable<Awaited<ReturnType<typeof signedCityOpening>>>}>();
  const needsReceipt=(c:{incidentStatus:string;url:string})=>c.incidentStatus!=="RESOLVED" ||
    ["trailhead","meadows"].includes(getLocalReaderCourseKey(c.url)??"");
  const interruptedRelease=process.env.OUTDOOR_INTERRUPTED_RELEASE;
  if(interruptedRelease && (!rotation || !apply || !process.send || process.env.SCHEDULED_VERIFICATION!=="1" ||
      !/^[a-f0-9]{40}$/.test(interruptedRelease) || selected.length>3))throw Error("Scheduled recheck required");
  const interrupted=interruptedRelease?await interruptedOutdoorChecks(prisma,selected):[];
  const noteefyIds=rotation && !interruptedRelease && process.env.SCHEDULED_VERIFICATION==="1"
    ? selected.filter(id=>(process.env.OUTDOOR_NOTEEFY_RECHECK??"").split(",").includes(id)):[];
  const noteefy=await noteefyRechecks(prisma,noteefyIds,now);
  if(interruptedRelease) {
    for(const c of interrupted)if(names.includes(c.name))approved.add(c.id);
    if(!approved.size)return;
  }
  const restartIds=rotation && responder && apply && process.send && process.env.SCHEDULED_VERIFICATION==="1" &&
    /^[a-f0-9]{40}$/.test(process.env.OUTDOOR_OPENING_RELEASE??"")?selected:[];
  const openingChecks=interruptedRelease?[]:await dueOpeningChecks(prisma,selected,restartIds);
  const restartDate=restartBatchDate(openingChecks,selected,now);
  const restarted=new Map<string,string>();
  const alternateSignal=process.env.OUTDOOR_ALTERNATE_OPENING;
  if(cityDateOverride && (openingChecks.length || noteefyIds.length || interruptedRelease || alternateSignal))
    throw Error("Alternate municipal checks must run alone");
  const only=openingChecks.length===1 ? openingChecks[0] : null;
  const alternate=alternateSignal && only && rotation && responder && apply && process.send &&
    process.env.SCHEDULED_VERIFICATION==="1" && /^[a-f0-9]{40}$/.test(process.env.OUTDOOR_OPENING_RELEASE??"") &&
    selected.length===1 && selected[0]===only.id && names.length===1 && names[0]===only.name
    ? await alternateOpeningDay(prisma,only,now) : null;
  if(alternate==="defer" || (alternateSignal && alternate?.observedAt!==alternateSignal))
    throw Error("The scheduled alternate calendar check is no longer current");
  for(const c of openingChecks) if(names.includes(c.name)) approved.add(c.id);
  const dated = new Map<string, { id:string; url:string; since:Date; revision:number; updatedAt:Date; cycle:number; incidentId:string; cpsReview?:boolean; timeout?:CpsTimeout }>();
  const since = new Date(+now - 7 * 86400000);
  const rounds = new Map<string, Awaited<ReturnType<typeof reviewedCalendars>>[number]>();
  const proofs = new Map<string, Awaited<ReturnType<typeof proveRound>>>();
  const calendarWrites=new Set<string>();
  const cpsReaders=new Set<string>();
  const cityPages=new Map<string,{url:string;website:string}>();
  const namedPages=new Map<string,{url:string;family:"TENFORE"|"CPS";cpsUrl?:string;instructions?:string}>();
  const reopened=new Map<string,CalendarCandidate>();
  const sharedClubs=new Map<string,string>();
  const calendars=new Map<string,{url:string;updatedAt:Date;cycle:number;revision:number;incidentId:string}>();
  const updates = new Map<string, () => Promise<unknown>>();
  const verifiedReaders = new Map<string, { url: string; jobId: string; incidentId: string; cycle: number }>();
  if (responder && !interruptedRelease) {
    const date = new Date(now.toISOString().slice(0, 10) + "T00:00:00Z");
    date.setUTCDate(date.getUTCDate() + 1);
    for(const c of openingChecks) {
      if(c.restart) {
        updates.set(c.id,async()=>{
          if(!restartDate || !await restartHasOpenings(prisma,c,restartDate,new Date(),citySweep))throw Error("No confirmed public openings");
          restarted.set(c.id,restartDate.toISOString());
        });
        continue;
      }
      if(!needsReceipt(c)) continue;
      updates.set(c.id,async()=>{
        const since=new Date();
        const req={courseId:c.id,targetDate:alternate?.day??date.toISOString().slice(0,10),players:2,bookingUrl:c.url,notBefore:since,
          ...(alternate?{evidenceRenewal:{historicalVerificationKey:alternate.priorKey}}:{})};
        const job=await queueLocalReaderCourseVerification(req);
        const key=getLocalReaderCourseKey(c.url);
        if(!job || !key || job.bookingUrl!==getLocalReaderJobUrl(key,req.targetDate,2,c.url)) throw Error("Calendar changed");
        if(alternate && (job.id===alternate.priorId || job.createdAt<since || job.targetDate!==alternate.day))
          throw Error("Alternate check already started");
        // The alternate job is isolated and cannot be replaced. Keep the
        // same handle through its five-minute lifetime, with slower polls
        // after the normal 90-second wait. Other checks keep their budget.
        const deadline=alternate?Math.min(+job.jobExpiresAt,+since+300000):0;
        for(let n=0;n<36 || (n<79 && Date.now()<deadline);n++) {
          await wait(n<36?2500:Math.max(0,Math.min(5000,deadline-Date.now())));
          const read=await getLocalReaderCourseVerification(req);
          if(!read || read.status==="PENDING") continue;
          if(read.status==="TERMINAL" && read.resultStatus==="ACCESS_CHALLENGE" &&
              openingReaderBarrier(c) && rotation && process.send)
            process.send({type:"public-sheet-blocked",courseId:c.id});
          if(read.status!=="COMPLETED") break;
          dated.set(c.id,{...c,id:job.id,url:job.bookingUrl,since,updatedAt:since});
          return;
        }
        throw Error("Updated reader did not confirm calendar");
      });
    }
    for (const a of await reviewedCalendars(prisma, names, since)) {
      if(openingChecks.some(check=>check.id===a.id))continue;
      if (rotation && !selected.includes(a.id)) continue;
      if (rounds.size >= 3) break;
      // A new operator review may address a prior parser mismatch. Never
      // supersede work in flight or repeat an attempt for the same review.
      const last = await prisma.localReaderJob.findFirst({
        where: {courseId:a.id, purpose:"COURSE_VERIFICATION"},
        orderBy: {updatedAt:"desc"},
        select: {status:true, updatedAt:true, jobExpiresAt:true},
      });
      if (last && ((["PENDING","LEASED"].includes(last.status) && last.jobExpiresAt > now) ||
          (last.updatedAt >= a.reviewedAt && +last.updatedAt > +now - 6 * 3600000))) continue;
      rounds.set(a.id, a);
      approved.add(a.id);
    }
    for (const c of await reviewCandidates(prisma,[],noteefy)) {
      if (approved.size >= 5) break;
      if(openingChecks.some(check=>check.id===c.id))continue;
      if (names.length && !names.includes(c.name)) continue;
      const ticket=reviews.get(c.id);
      if(ticket) {
        // A city outage is never permission to attach a saved booking URL.
        // Re-read both the public facility and dated openings independently.
        if(c.incidentId===ticket.incidentId && c.cycle===ticket.cycle && c.revision===ticket.revision &&
            ticket.day===(cityDateOverride??date).toISOString().slice(0,10) && c.timeZone==="America/Chicago" &&
            await hasCityObservation(prisma,ticket,c.updatedAt,process.env.OUTDOOR_OPENING_RELEASE,now).catch(()=>false) &&
            await currentCityReview(prisma,c,ticket).catch(()=>false)) {
          const contact=await cityContact(prisma,c);
          if(!contact)continue;
          const place={...c,...contact};
          const primaryDay=cityPrimaryDate(now,contact);
          if(!primaryDay || primaryDay.toISOString().slice(0,10)!==(ticket.emptyDay??ticket.day))continue;
          const primary=await citySweep(place,primaryDay);
          const found=ticket.emptyDay ? await readCityAlternate(citySweep,place,contact,primary,new Date()) : primary;
          // Never change a sibling's date. Return the current inventory to
          // the source review even when this course drops out of the search.
          const latest=found??primary;
          if((latest.status==="OPENINGS" || latest.status==="NO_OPENINGS") &&
              latest.facility===ticket.facility && latest.providerCourse===ticket.providerCourse) {
            if(latest.day===ticket.day)
              process.send?.({type:"city-calendar-recheck",ticket,result:latest.status,
                ...(latest.status==="NO_OPENINGS"?{reason:latest.reason}:{}),
                ...(ticket.emptyDay && primary.status==="NO_OPENINGS"?{firstReason:primary.reason}:{})});
            else if(latest.day===ticket.emptyDay && latest.status==="OPENINGS")
              process.send?.({type:"city-calendar-recheck",ticket,result:"PRIMARY_OPENINGS"});
          }
          if(found?.status==="OPENINGS" && found.day===ticket.day &&
              found.facility===ticket.facility && found.providerCourse===ticket.providerCourse) {
            publicReads.set(c.id,{candidate:c,sheet:found.sheet,city:null,cityReview:ticket,day:(cityDateOverride??date).toISOString()});
            approved.add(c.id);
          }
        }
        continue;
      }
      const m = c.bookingMetadata;
      const readTarget=outdoorReadTarget(c);
      const officialSite=readTarget.website;
      // All provider detectors in this single preflight should see the same
      // page (or denial). Never share it with a sibling, a write-time check,
      // a provider availability request or the next verification.
      const observedAt=new Date();
      const pages=new Map<string,ReturnType<typeof readOfficialOutdoorPage>>();
      const readPage:typeof readOfficialOutdoorPage=(url,site)=>{
        const key=JSON.stringify([url,site]);
        const request=pages.get(key)??readOfficialOutdoorPage(url,site);
        pages.set(key,request);
        return request;
      };
      // A failed or closed seasonal page must stop all detector fallbacks
      // for this course. The calendar detector reuses this exact page.
      const seasonal=rotation && !c.detectedBookingUrl && balloonFiestaSource(c);
      if(seasonal) {
        const page=await readPage(seasonal,seasonal).catch(()=>null);
        if(!page || balloonFiestaReview(c,page,observedAt)?.kind!=="review")continue;
      }
      let detailsReader:Awaited<ReturnType<typeof readDetailsNoteefy>>=null;
      if(rotation && !m && (c.loginReview || (c.bookingMethod==="UNKNOWN" &&
          (c.family==="SOURCE_MISSING" || c.family==="mountsnow.quick18.com")))) {
        let exclusiveReview=false;
        const calendar=await readCandidateCalendar(prisma,c,observedAt,readPage,undefined,
          ()=>{exclusiveReview=true;}).catch(()=>null);
        if(calendar) {
          const {city,sheet}=calendar;
          if(city?.url.startsWith(cityFacilityPrefix)) {
            const metadata:unknown=sheet.metadata;
            if(sheet.family!=="TEEITUP" || !isTeeItUpMetadata(metadata) ||
                metadata.publicDirectory?.alias!=="city-of-omaha" || metadata.bookingBaseUrl!==city.url)continue;
            const signedDay=await signedCityOpening(prisma,c,city.url,metadata.publicDirectory.courseId,
              observedAt,citySweep).catch(()=>null);
            if(signedDay) {
              publicReads.set(c.id,{candidate:c,sheet,city,day:signedDay.day+"T00:00:00.000Z",signedDay});
              approved.add(c.id);
            }
            continue;
          }
          const result=await fetchCourseTeeSheet({...c,detectedBookingUrl:sheet.metadata.bookingBaseUrl,
            detectedPlatform:sheet.platform,providerFamilyKey:sheet.family,bookingWindowEvidenceUrl:null,
            bookingMetadata:sheet.metadata},date,2,false).catch(()=>null);
          if(datedCalendarConfirmed(sheet.family,c.id,date,result)) {
            publicReads.set(c.id,{candidate:c,sheet,city,day:date.toISOString(),signInReviewAt:calendar.signInReviewAt});
            approved.add(c.id);
          }
          continue;
        }
        // An exclusive review may proceed only on the same two public
        // pages. Never release a failed review into generic discovery.
        if(!exclusiveReview && c.incidentStatus==="AUTO_INVESTIGATING" && c.loginReview)
          exclusiveReview=await readerPageAuthorized(c,"details",observedAt).catch(()=>false);
        if(c.family==="www.driverpos.io" && !exclusiveReview)continue;
        if(exclusiveReview) {
          detailsReader=await readDetailsNoteefy(c,readPage).catch(()=>null);
          if(!detailsReader)continue;
        } else if(c.loginReview && c.incidentStatus==="AUTO_INVESTIGATING" && officialSite===c.website && officialSite) {
          // A stale or mismatched scheduled event can reject the request
          // before the exclusive callback. Never downgrade that review to
          // a single homepage button, even when a lead was already cached.
          const home=new URL(officialSite);
          home.protocol="https:";
          const page=await readPage(home.href,home.href).catch(()=>null);
          if(!page || signInNavigation(inspectPage(page.html,page.finalUrl,c.name).links,
              new URL(page.finalUrl).origin))continue;
        }
      }
      const reviewKey=sourceReviewKey(c);
      const lead=c.family==="SOURCE_MISSING" || detailsReader ? leads.get(reviewKey) : undefined;
      if (lead && !detailsReader && (c.detectedBookingUrl || c.bookingMethod!=="UNKNOWN")) continue;
      const exact=c.family==="SOURCE_MISSING" && !c.detectedBookingUrl?
        reviewedSheet(c,sheetReports.get(reviewKey)??[]):null;
      const website=rotation && c.family==="SOURCE_MISSING" && !c.detectedBookingUrl && !lead ? movedCityPage(c):null;
      if(website) {
        const url=await readOfficialOutdoorPage(website,website).then(page=>citySheet(c,page)).catch(()=>null);
        if(!url) continue;
        cityPages.set(c.id,{url,website});
      }
      // A report can suggest a destination, but the official guide must
      // independently select it twice, including immediately before dispatch.
      const guide=rotation && c.family==="SOURCE_MISSING" && publicPlayGuide(c);
      const guideReader=guide ? await readPlayGuideReader(c,readPage).catch(()=>null) : null;
      if(detailsReader) {
        if(guide || exact || website || (lead && lead!==detailsReader.url))continue;
      } else if(guide) {
        if(!guideReader || exact || website || (lead && lead!==guideReader.url))continue;
        if(guideReader.family!=="NOTEEFY")
          namedPages.set(c.id,{family:guideReader.family,url:guideReader.url});
      } else if(rotation && officialSite && !lead && !exact && !website && c.family==="SOURCE_MISSING" && !c.detectedBookingUrl) {
        try {
          const home=new URL(officialSite);
          home.protocol="https:";
          const page=await readPage(home.href,officialSite);
          const named=(c.missingCps && discoveredCpsCalendar(c,page)) || await findNamedReader(page.html,page.finalUrl,c.name,readPage);
          if(named && "instructions" in named && page.finalUrl!==home.href)continue;
          if(named) namedPages.set(c.id,named);
        } catch { /* Other supported calendars have separate proof paths. */ }
      }
      const known=detailsReader?.url??guideReader?.url??cityPages.get(c.id)?.url??namedPages.get(c.id)?.url??exact;
      const checkNoteefy=rotation && !known && officialSite &&
        ((c.family==="SOURCE_MISSING" && !c.detectedBookingUrl) || c.family==="NOTEEFY");
      const direct=checkNoteefy ? await officialNoteefyCalendar(officialSite,c.name,readPage).catch(()=>null) : null;
      const membership=checkNoteefy && !direct && officialSite===c.website &&
        (!lead || lead.startsWith("https://booking.noteefy.app/")) ? await readMembershipNoteefy(c,readPage) : null;
      const discovered=known??direct??membership?.url;
      if (c.family==="NOTEEFY" && (!discovered || discovered!==c.detectedBookingUrl)) continue;
      if (lead && (discovered || lead.startsWith("https://booking.noteefy.app/")) && discovered!==lead) continue;
      if (rotation && (discovered || readerCandidate(c))) {
        const bookingUrl = discovered ?? c.detectedBookingUrl!;
        const key = getLocalReaderCourseKey(bookingUrl);
        if (!key) continue;
        const targetDate = date.toISOString().slice(0,10);
        const url = getLocalReaderJobUrl(key,targetDate,2,bookingUrl);
        if(key.startsWith("cps:")) cpsReaders.add(c.id);
        updates.set(c.id, async () => {
          if(c.club) {
            const reason=discovered ? "CLUB_BINDING_CHANGED" : await inspectClub(c);
            if(reason) {
              process.send?.(deferClub(c,reason));
              throw Error("Club review deferred");
            }
            sharedClubs.set(c.id,c.club);
          }
          if (c.family==="WEBTRAC") {
            const deferred = await municipalPreflight(c);
            if (deferred) {
              process.send?.(deferred);
              throw Error("Unconfirmed public calendar");
            }
          }
          if(detailsReader) {
            const at=new Date();
            const fresh=await readDetailsNoteefy(c,readOfficialOutdoorPage,detailsReader.source);
            if(fresh?.url!==bookingUrl || !await readerPageAuthorized(c,"details",at,bookingUrl))
              throw Error("Public course details changed");
            pageReads.set(c.id,{candidate:c,url:bookingUrl,at,reader:"details"});
          } else if(membership) {
            if(!await readMembershipNoteefy(c,readOfficialOutdoorPage,membership))
              throw Error("Public membership calendar changed");
          } else if(guideReader) {
            const fresh=await readPlayGuideReader(c,readOfficialOutdoorPage);
            if(!fresh || fresh.source!==guideReader.source || fresh.family!==guideReader.family ||
                fresh.url!==bookingUrl)throw Error("Official play guide changed");
          } else if (c.family === "CPS" || c.family==="TENFORE" || namedPages.has(c.id)) {
            const at=new Date();
            const home=new URL(officialSite!);
            home.protocol="https:";
            const page = await readOfficialOutdoorPage(home.href, officialSite!);
            if(seasonal && balloonFiestaReview(c,page,new Date())?.kind!=="review")throw Error("Seasonal source changed");
            const cpsUrl=namedPages.get(c.id)?.cpsUrl;
            if (cpsUrl) {
              const current=await activeScheduledCalendar(prisma,c,{login:null,at:observedAt,cpsUrl});
              if(!c.missingCps || current?.url!==cpsUrl || current.website!==c.website || current.address!==c.address ||
                  discoveredCpsCalendar(c,page)?.cpsUrl!==cpsUrl)throw Error("Public calendar changed");
            } else if(namedPages.has(c.id)) {
              const fresh=await findNamedReader(page.html,page.finalUrl,c.name);
              const instructions=namedPages.get(c.id)?.instructions;
              if(fresh?.url!==bookingUrl || ("instructions" in fresh ? fresh.instructions : undefined)!==instructions)
                throw Error("Official navigation changed");
              if(instructions) {
                if(page.finalUrl!==home.href || !await readerPageAuthorized(c,"instructions",at,bookingUrl))
                  throw Error("Public instructions changed");
                pageReads.set(c.id,{candidate:c,url:bookingUrl,at,reader:"instructions"});
              }
            } else if (c.cpsReview ? bookingUrl!==c.detectedBookingUrl || !confirmedCpsLink(c,page) :
                c.outdoor ? !namedTenForeOutdoorPage(c,page) :
                !namedPublicCalendar(page.html,page.finalUrl,c.name,bookingUrl,()=>
                  c.family==="CPS" && c.detectedBookingUrl===bookingUrl && confirmedCpsLink(c,page,bookingUrl)))
              throw Error("Missing official link");
          }
          const since = new Date();
          // A signed result can arrive between rotations. Preserve that evidence instead
          // of resetting the verification row. Recheck it in the write transaction.
          const timeout=timedOut.get(c.id);
          if(timeout) {
            const late=c.family==="CPS" && bookingUrl===c.detectedBookingUrl && !namedPages.has(c.id) &&
              await lateCpsCalendar(prisma,c,timeout,targetDate,since);
            if(!late || late.bookingUrl!==url)throw Error("Late calendar changed");
            dated.set(c.id,{id:late.id,url,since:new Date(timeout.since),revision:c.revision,
              updatedAt:c.updatedAt,cycle:c.cycle,incidentId:c.incidentId,cpsReview:c.cpsReview,timeout});
            return;
          }
          if(exact===bookingUrl && isPublicSheet(key)) {
            const receipt=await prisma.localReaderJob.findFirst({where:{
              courseId:c.id,courseKey:key,purpose:"COURSE_VERIFICATION",bookingUrl:url,targetDate,
              players:2,status:"COMPLETED",teeSearchId:null,deviceId:{not:null},createdAt:{gt:c.updatedAt},
              claimedAt:{gt:c.updatedAt},resultExpiresAt:{gt:since}
            },orderBy:{completedAt:"desc"}});
            if(receipt?.claimedAt && verifiedSheetIdentity({family:"PUBLIC_SHEET",name:c.name,
              detectedBookingUrl:bookingUrl},url,receipt.result)) {
              dated.set(c.id,{id:receipt.id,url,since:receipt.claimedAt,revision:c.revision,
                updatedAt:c.updatedAt,cycle:c.cycle,incidentId:c.incidentId});
              return;
            }
          }
          if(c.outdoor) {
            if(!c.previous || !c.binding || !c.latest) throw Error("Unconfirmed outdoor source");
            reopened.set(c.id,c);
            const late=await prisma.localReaderJob.findFirst({where:{
              id:c.latest,courseId:c.id,purpose:"COURSE_VERIFICATION",teeSearchId:null,bookingUrl:url,
              targetDate,players:2,createdAt:{gt:c.updatedAt},resultExpiresAt:{gt:since}
            }});
            if(late && validTenForeReading(late,bookingUrl,2)) {
              dated.set(c.id,{id:late.id,url,since:late.createdAt,revision:c.revision,
                updatedAt:c.updatedAt,cycle:c.cycle,incidentId:c.incidentId});
              return;
            }
          }
          const req = { courseId:c.id, targetDate, players:2, bookingUrl, notBefore:since,
            ...(c.outdoor && c.previous ? {evidenceRenewal:{historicalVerificationKey:c.previous}} : {}) };
          const job = await queueLocalReaderCourseVerification(req).catch(error=>{
            if(c.club)process.send?.(deferClub(c,"CLUB_JOB_UNAVAILABLE"));
            throw error;
          });
          if(c.club && (!job || job.bookingUrl!==url))process.send?.(deferClub(c,"CLUB_JOB_UNAVAILABLE"));
          if (!job || job.bookingUrl !== url || (c.outdoor && (job.createdAt<since ||
              job.purpose!=="COURSE_VERIFICATION" || job.teeSearchId || job.sourceContext!==null))) throw Error("Calendar changed");
          for (let n=0;n<36;n++) {
            await wait(2500);
            const read = await getLocalReaderCourseVerification(req);
            if (n===35 && read?.status==="PENDING" && rotation && c.family==="CPS" &&
                c.detectedBookingUrl===bookingUrl && job.createdAt>=since) {
              process.send?.({type:"cps-access-timeout",courseId:c.id,jobId:job.id,
                targetDate,created:+job.createdAt,since:+since,incidentId:c.incidentId,
                cycle:c.cycle,revision:c.revision,updated:+c.updatedAt});
            }
            if (!read || read.status === "PENDING") continue;
            if (rotation && c.detectedBookingUrl===bookingUrl && read.status==="TERMINAL" &&
                ((c.family==="CPS" && ["ACCESS_CHALLENGE","PAGE_MISMATCH"].includes(read.resultStatus)) ||
                 (c.family==="WEBTRAC" && read.resultStatus==="ACCESS_CHALLENGE"))) {
              process.send?.({type:c.family==="WEBTRAC"?"municipal-access-observation":"cps-access-observation",
                courseId:c.id,jobId:job.id,
                targetDate,observed:+read.observedAt,since:+since,incidentId:c.incidentId,
                cycle:c.cycle,revision:c.revision,updated:+c.updatedAt});
            }
            if (c.club && (read.status!=="COMPLETED" || !read.slots.length)) {
              process.send?.(deferClub(c,read.status==="COMPLETED"?"CLUB_NO_OPENINGS":"CLUB_READER_STOPPED"));
              throw Error("Club reader did not confirm openings");
            }
            if (read.status !== "COMPLETED" || (!read.slots.length && (c.family==="MEMBERSPORTS" || c.outdoor))) break;
            dated.set(c.id, { id:job.id, url, since, revision:c.revision, updatedAt:c.updatedAt,
              cycle:c.cycle, incidentId:c.incidentId, cpsReview:c.cpsReview });
            return;
          }
          if(c.club)process.send?.(deferClub(c,"CLUB_READER_TIMEOUT"));
          throw Error("No named public tee times");
        });
        approved.add(c.id);
        continue;
      }
      if (!lead && clubs.includes(reviewKey) && officialSite && !m) {
        try {
          const club = await findLinkedClub({ ...c, website: officialSite });
          if (!club || (c.detectedBookingUrl && c.detectedBookingUrl !== club.bookingUrl)) continue;
          const website = officialSite;
          updates.set(c.id, async () => {
            const request = { courseId: c.id, bookingUrl: club.bookingUrl, players: 2,
              targetDate: date.toISOString().slice(0,10), notBefore: new Date() };
            const job = await queueLocalReaderCourseVerification(request);
            if (!job || job.bookingUrl !== club.bookingUrl + "/" + request.targetDate)
              throw Error("Missing dated reader");
            for (let attempt = 0; attempt < 20; attempt++) {
              await wait(2000);
              const read = await getLocalReaderCourseVerification(request);
              if (read?.status === "PENDING") continue;
              if (read?.status !== "COMPLETED" || !read.slots.length) break;
              const fresh = (await reviewCandidates(prisma)).find(row => row.id === c.id);
              if (!fresh || fresh.revision !== c.revision || fresh.cycle !== c.cycle ||
                  fresh.incidentId !== c.incidentId || +fresh.updatedAt !== +c.updatedAt) break;
              const accept = () => verifiedReaders.set(c.id, {
                url: club.bookingUrl, jobId: job.id, incidentId: c.incidentId, cycle: c.cycle,
              });
              if (c.detectedBookingUrl === club.bookingUrl) return accept();
              const saved = await recordAndApplyBrowserDiscoveryToCourse({
                courseId: c.id, status: "INSPECTED", detectedPlatform: "CUSTOM", confidence: 0.95,
                sourceUrl: club.sourceUrl, bookingUrl: club.bookingUrl,
                evidence: { learnedFrom: "official-course-non-runnable-booking-link",
                  observedUrls: [...club.links, club.bookingUrl, job.bookingUrl], bookingCallToAction: true,
                  finalUrl: job.bookingUrl, courseIdentityCorroboration: {
                    kind: "OFFICIAL_COURSE_NON_RUNNABLE_BOOKING_LINK", courseName: c.name,
                    officialWebsiteUrl: website, officialPageUrl: club.sourceUrl, providerUrl: club.bookingUrl,
                  } },
              }, c, { id: c.incidentId, status: "AUTO_INVESTIGATING", cycle: c.cycle, revision: c.revision },
              { recordIfNotApplied: false });
              if (saved?.applied) return accept();
              break;
            }
            throw Error("Unconfirmed calendar or changed assignment");
          });
          approved.add(c.id);
        } catch {
          console.warn("Unable to verify linked club", c.name);
        }
        continue;
      }
      if (isQuick18Metadata(m)) {
        try {
          await fetchQuick18TeeSheet({ courseId: c.id, date, players: 2, metadata: m });
          approved.add(c.id);
        } catch {
          // A redirect alone, closure or ambiguous empty page is not proof.
        }
        continue;
      }
      let catalog:string|undefined;
      if (!lead && rotation && officialSite && !c.detectedBookingUrl && c.family==="SOURCE_MISSING") {
        try {
          const home=new URL(officialSite);
          home.protocol="https:";
          const page=await readPage(home.href,officialSite);
          catalog=publicCatalogLink(page.html,page.finalUrl);
        } catch { /* The independent calendar check below can still succeed. */ }
      }
      const source=c.detectedBookingUrl??catalog;
      if (officialSite && c.bookingMethod === "UNKNOWN" &&
          source?.startsWith("https://foreupsoftware.com/index.php/booking/")) {
        try {
          const config = await readForeupPublicConfiguration({
            bookingUrl: source, courseName: c.name, date,
          });
          if (!config) continue;
          if (catalog) {
            const facility=config.detectedFacility;
            if (!facility || facility.courses.length!==1 || facility.courses[0].name!==c.name ||
                facility.courses[0].publicAccess!=="PUBLIC" || facility.courses[0].url!==config.bookingBaseUrl ||
                config.calendarOnly || config.pairedCalendar) continue;
          } else if (!config.groupedPublic) continue;
          const calendar=c.detectedBookingUrl??config.bookingBaseUrl;
          const result = await fetchCourseTeeSheet({
            ...c, detectedBookingUrl:calendar, detectedPlatform: "FOREUP", providerFamilyKey: "FOREUP",
            bookingWindowEvidenceUrl: null, bookingMetadata: config,
          }, date, 2, false);
          const api = result.slots.find(s => s.sourceId?.startsWith("foreup-" + config.scheduleId + "-"))?.evidenceUrl;
          if (!api) continue;
          const proof = buildBrowserDiscovery({
            courseId: c.id, courseName: c.name, sourceUrl: officialSite, officialCourseWebsite: officialSite,
            finalUrl: calendar, observedUrls: [config.sourceBookingUrl,calendar, api],
          });
          if (proof.status !== "LEARNED" || proof.bookingUrl !== calendar ||
              !isForeupMetadata(proof.apiMetadata) || proof.apiMetadata.scheduleId !== config.scheduleId ||
              proof.apiMetadata.bookingClassId !== config.bookingClassId) continue;
          updates.set(c.id, async () => {
            const fresh = (await reviewCandidates(prisma)).find(row => row.id === c.id);
            if (!fresh || fresh.revision !== c.revision || fresh.incidentId !== c.incidentId ||
                fresh.cycle !== c.cycle || +fresh.updatedAt!==+c.updatedAt || fresh.detectedBookingUrl !== c.detectedBookingUrl)
              throw Error("Outdoor assignment changed");
            const saved = await recordAndApplyBrowserDiscoveryToCourse(proof, c, {
              id: c.incidentId, cycle: c.cycle, status:c.incidentStatus, revision: c.revision,
            }, { recordIfNotApplied: false });
            if (!saved?.applied) throw Error("Course evidence changed before verification");
          });
          approved.add(c.id);
        } catch {
          // Incomplete or ambiguous tee sheets never qualify for automatic repair.
          continue;
        }
        continue;
      }
      if ((selected.includes(c.id) || linked.includes(reviewKey)) && officialSite && !isForeupMetadata(m)) {
        try {
          const proof = await proveOutdoorCalendar(
            { ...c, website: officialSite },
            date,
            readPage,
          );
          if (!proof) continue;
          if (lead) {
            if (!isGolfWithAccessMetadata(proof.apiMetadata) || !proof.bookingUrl) continue;
            const verified=new URL(proof.bookingUrl);
            for (const k of [...verified.searchParams.keys()]) if (k.startsWith("utm_")) verified.searchParams.delete(k);
            if (verified.href!==lead) continue;
          }
          // Keep a newly verified county facility in memory until the same
          // transaction can reopen its incident and start verification.
          if(rotation && countyCoursePage(c) && isTeeQuestMetadata(proof.apiMetadata) && c.bookingMethod==="UNKNOWN") {
            if(process.env.SCHEDULED_VERIFICATION!=="1")continue;
            const sheet=countyTeeQuestRead(c,proof,observedAt);
            if(!sheet)continue;
            if(c.incidentStatus==="AUTO_INVESTIGATING") {
              const authority=await activeScheduledCalendar(prisma,c,
                {login:null,at:observedAt,countyUrl:sheet.metadata.bookingBaseUrl});
              if(!authority || authority.website!==c.website || authority.address!==c.address)continue;
            }
            publicReads.set(c.id,{candidate:c,sheet,city:null,day:date.toISOString()});
            approved.add(c.id);
            continue;
          }
          if (c.bookingMethod === "UNKNOWN") {
            if (isGolfWithAccessMetadata(proof.apiMetadata)) calendarWrites.add(c.id);
            updates.set(c.id, async () => {
              const fresh = (await reviewCandidates(prisma)).find(
                (item) => item.id === c.id,
              );
              if (
                !fresh ||
                fresh.revision !== c.revision ||
                fresh.cycle !== c.cycle ||
                fresh.incidentId !== c.incidentId
              )
                throw Error("Outdoor assignment changed");
              const result = await recordAndApplyBrowserDiscoveryToCourse(
                proof,
                c,
                {
                  id: c.incidentId,
                  status: c.incidentStatus,
                  cycle: c.cycle,
                  revision: c.revision,
                },
                { recordIfNotApplied: false },
              );
              if (!result?.applied)
                throw Error("Course evidence changed before verification");
              if (rotation && isGolfWithAccessMetadata(proof.apiMetadata) && proof.bookingUrl)
                calendars.set(c.id,{url:proof.bookingUrl,updatedAt:result.applied.updatedAt,
                  cycle:c.cycle,revision:c.revision,incidentId:c.incidentId});
            });
          } else if (isTeeQuestMetadata(m)) {
            if (
              !isTeeQuestMetadata(proof.apiMetadata) ||
              m.sheet !== proof.apiMetadata.sheet ||
              m.label !== proof.apiMetadata.label ||
              m.holes !== proof.apiMetadata.holes
            )
              continue;
          } else if (
            !isGolfWithAccessMetadata(m) ||
            !isGolfWithAccessMetadata(proof.apiMetadata) ||
            m.bookingBaseUrl !== proof.apiMetadata.bookingBaseUrl ||
            m.courseIds.length !== proof.apiMetadata.courseIds.length ||
            proof.apiMetadata.courseIds.some(id=>!m.courseIds.includes(id))
          )
            continue;
          approved.add(c.id);
        } catch {
          continue;
        }
        continue;
      }
      if (!isForeupMetadata(m)) continue;
      try {
        const schedule = await readForeupStandardPublicSchedule({
          bookingUrl: m.bookingBaseUrl,
          courseName: c.name,
          timeZone: c.timeZone,
          scheduleId: m.scheduleId,
          bookingClassId: m.bookingClassId,
          date,
        });
        if (schedule) approved.add(c.id);
      } catch {
        // A disabled calendar or maintenance page cannot prove a provider read.
        continue;
      }
      if (approved.size >= 5) break;
    }
    if (!approved.size && (!names.length || rotation)) {
      console.log({ apply, courses: [] });
      return;
    }
  }
  const { rows } = await loadCoverage(now);
  const eligible = new Set(
    (
      await prisma.courseOffering.findMany({
        where: {
          kind: "OUTDOOR",
          active: true,
          publicAccessStatus: "PUBLIC",
          course: {
            isPublic: true,
            OR: [
              { supportIncident: null },
              { supportIncident: { activeBatchId: null } },
            ],
          },
        },
        select: { courseId: true },
      })
    ).map((o) => o.courseId),
  );
  const available = rows.filter(
    (r) =>
      (!rotation || selected.includes(r.id)) &&
      eligible.has(r.id) &&
      (!responder || approved.has(r.id)) &&
      r.mode === "OUTDOOR" &&
      r.access === "PUBLIC" &&
      r.active === 0,
  );
  const oldest = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
    (a.testing?.getTime() ?? 0) - (b.testing?.getTime() ?? 0);
  const picks = names.length
    ? available.filter((r) => names.includes(r.name))
    : responder
      ? available
      : [
          ...available
            .filter((r) => r.demand > 0)
            .sort(oldest)
            .slice(0, 3),
          ...available
            .filter((r) => !r.demand)
            .sort(oldest)
            .slice(0, 2),
        ];
  if (
    !picks.length ||
    picks.length > 5 ||
    (names.length &&
      ((!responder && picks.length !== names.length) ||
        new Set(picks.map((p) => p.name)).size !== picks.length))
  )
    throw Error(
      "Supply up to five unique public outdoor offerings without active demand",
    );
  const offerings = await prisma.courseOffering.findMany({
    where: {
      courseId: { in: picks.map((r) => r.id) },
      kind: "OUTDOOR",
      active: true,
      publicAccessStatus: "PUBLIC",
      course: {
        isPublic: true,
        OR: [
          { supportIncident: null },
          { supportIncident: { activeBatchId: null } },
        ],
      },
    },
    select: { id: true, courseId: true },
  });
  const confirmed = picks.filter(
    (r) => offerings.filter((o) => o.courseId === r.id).length === 1,
  );
  if (!confirmed.length || (!responder && confirmed.length !== picks.length))
    throw Error("Private, inactive or owned course. Refresh selection");
  for (const name of names) {
    if (!confirmed.some((r) => r.name === name))
      console.warn("Skipped unavailable responder course", name);
  }
  console.log({ apply, courses: confirmed.map((r) => r.name) });
  if (!apply) return;
  const key = process.env.AUTOMATION_API_KEY?.trim();
  if (!key) throw Error("Missing automation key");
  const courses: typeof offerings = [];
  // A slow or unconfirmed calendar cannot keep other courses out of the test.
  await Promise.all(offerings.map(async o => {
    const round = rounds.get(o.courseId);
    if (!round || !confirmed.some(r=>r.id===o.courseId)) return;
    try {
      proofs.set(round.id, await proveRound(round, new Date(+now + 86400000).toISOString().slice(0,10)));
    } catch {
      console.warn("Reader verification unavailable", round.c.name);
    }
  }));
  async function verifyOffering(c:typeof offerings[number]) {
    if (!confirmed.some((r) => r.id === c.courseId)) return;
    if (rounds.has(c.courseId) && !proofs.get(c.courseId)) {
      console.warn("Municipal calendar still unverified", rounds.get(c.courseId)?.c.name);
      return;
    }
    try {
      await updates.get(c.courseId)?.();
      courses.push(c);
    } catch {
      console.warn(
        "Skipped changed or unconfirmed course",
        picks.find((p) => p.id === c.courseId)?.name,
      );
      if (!rotation) process.exitCode = 1;
    }
  }
  if (rotation) {
    // Saving a newly discovered provider makes its incident immediately due.
    // Finish browser work before that write so dispatch cannot race a slow tab.
    for (const phase of [false,true]) {
      const batch=offerings.filter(o=>calendarWrites.has(o.courseId)===phase);
      for (const group of outdoorVerificationGroups(batch,cpsReaders))
        await Promise.all(group.map(verifyOffering));
    }
  } else for (const offering of offerings) await verifyOffering(offering);
  if (!courses.length && rotation) return;
  if (!courses.length) throw Error("No confirmed courses remain");
  if(interruptedRelease) {
    const release=await fetch("https://teetimespot.com/api/local-reader/release",
      {redirect:"error",signal:AbortSignal.timeout(12000)});
    if(!release.ok || (await release.json()).commit!==interruptedRelease)throw Error("Release moved before recheck");
  }
  const run = await prisma.$transaction(
    async (tx) => {
      const [{ createdAt }] = await tx.$queryRaw<Array<{createdAt:Date}>>`SELECT clock_timestamp() AS "createdAt"`;
      const changes:{id:string;incidentId:string;cycle:number;revision:number;url:string}[]=[];
      const date = new Date(createdAt.toISOString().slice(0,10)+"T00:00:00Z");
      date.setUTCDate(date.getUTCDate()+1);
      if(!restartDate && !cityDateOverride && !alternate && !interruptedRelease) {
        const signedDate=signedCityBatchDate(courses.map(c=>publicReads.get(c.courseId)?.signedDay));
        if(signedDate)date.setTime(+signedDate);
      }
      if(restartDate) {
        const current=restartBatchDate(openingChecks,selected,createdAt);
        if(!current || +current!==+restartDate || courses.some(c=>!restarted.has(c.courseId)))
          throw Error("Calendar retry date changed");
        date.setTime(+current);
      }
      if(cityDateOverride) {
        const checked=cityBatchAlternate(reviews,selected,createdAt);
        if(!checked || +checked!==+cityDateOverride ||
            courses.some(c=>!publicReads.get(c.courseId)?.cityReview))
          throw Error("Municipal calendar date changed");
        date.setTime(+checked);
      }
      if(alternate) {
        const receipt=only && dated.get(only.id);
        if(!only || courses.length!==1 || courses[0].courseId!==only.id || !receipt ||
            createdAt.toISOString().slice(0,10)!==now.toISOString().slice(0,10))
          throw Error("Alternate check requires one current course");
        const confirmed=await alternateOpeningDay(tx,only,createdAt,{plan:alternate,id:receipt.id,since:receipt.since});
        if(!confirmed || confirmed==="defer")throw Error("Unconfirmed alternate calendar");
        date.setUTCDate(date.getUTCDate()+1);
        if(date.toISOString().slice(0,10)!==confirmed.day)throw Error("Alternate day changed");
      }
      if(interruptedRelease) {
        const fresh=await interruptedOutdoorChecks(tx,selected);
        for(let i=courses.length-1;i>=0;i--) {
          const c=interrupted.find(r=>r.id===courses[i].courseId && r.offering===courses[i].id);
          if(!c || !fresh.some(r=>sameInterruptedSource(c,r)))courses.splice(i,1);
        }
        if(!courses.length)throw Error("Interrupted verification was superseded");
      } else if (responder) {
        const renewed=await noteefyRechecks(tx,[...noteefy.keys()],new Date(),dated);
        const ready = new Map((await reviewCandidates(tx,[...calendars.keys()],renewed)).map((c) => [c.id, c]));
        const dateSibling=courses.find(o=>!publicReads.get(o.courseId)?.signedDay ||
          publicReads.get(o.courseId)?.day===date.toISOString());
        const fresh=await dueOpeningChecks(tx,openingChecks.map(c=>c.id),openingChecks.filter(c=>c.restart).map(c=>c.id));
        for (let i = courses.length - 1; i >= 0; i--) {
          const check=openingChecks.find(c=>c.id===courses[i].courseId);
          if(check) {
            if(!fresh.some(c=>c.id===check.id && c.cycle===check.cycle && c.url===check.url &&
                c.revision===check.revision && c.incidentId===check.incidentId && c.incidentStatus===check.incidentStatus)) {
              courses.splice(i,1);
              continue;
            }
            if(check.restart) {
              const previous=check.restart;
              const current=fresh.find(c=>c.id===check.id)?.restart;
              if(!current || previous.audit.searchId!==current.audit.searchId || previous.audit.source!==current.audit.source ||
                  +previous.updatedAt!==+current.updatedAt || previous.timeZone!==current.timeZone ||
                  courses[i].id!==previous.audit.offeringId || restarted.get(check.id)!==date.toISOString() ||
                  +createdAt-+now>300000 || !await availableRestartDate(tx,check,date,createdAt))courses.splice(i,1);
              continue;
            }
            if(needsReceipt(check)) {
              const receipt=dated.get(check.id);
              const job=receipt && await tx.localReaderJob.findFirst({where:{
                id:receipt.id,courseId:check.id,bookingUrl:receipt.url,purpose:"COURSE_VERIFICATION",
                status:"COMPLETED",deviceId:{not:null},teeSearchId:null,players:2,
                claimedAt:{gte:receipt.since},resultExpiresAt:{gt:new Date()},targetDate:date.toISOString().slice(0,10)}});
              if(!receipt || !job ||
                (check.family==="GOLFNOW" && (job.readerVersion!=="public-sheet-v9" ||
                  (job.result as {readerVersion?:string}|null)?.readerVersion!==job.readerVersion)) ||
                !verifiedSheetIdentity({family:"PUBLIC_SHEET",name:check.name,
                detectedBookingUrl:check.url},receipt.url,job.result) ||
                (check.incidentStatus!=="RESOLVED" && !await requestCalendarCheck(tx,{...check,incidentStatus:check.incidentStatus},createdAt,
                  {family:"PUBLIC_SHEET",url:check.url,jobId:job.id,observedAt:receipt.since,repair:true}))) courses.splice(i,1);
            }
            continue;
          }
          const round = rounds.get(courses[i].courseId);
          if (round) {
            const verified = proofs.get(round.id);
            if (!verified || courses[i].id !== round.c.offerings[0].id ||
                !await bindRound(tx, round, verified, since)) courses.splice(i,1);
            continue;
          }
          const candidate = ready.get(courses[i].courseId);
          const read=publicReads.get(courses[i].courseId);
          if(read) {
            const {candidate:original,sheet,city,signInReviewAt,cityReview}=read;
            const url=sheet.metadata.bookingBaseUrl;
            const freshCity=candidate && city ? await currentCityEntry(tx,candidate,createdAt) : null;
            const cityClub=sheet.family==="CHRONOGOLF" && !!city && matchingCityClub(city,url,sheet.metadata.clubId);
            const municipal=cityClub || (!!candidate && (sheet.family==="TEEITUP" || sheet.family==="TEEQUEST") &&
              (!!countyCoursePage(candidate) || !!city || !!cityReview));
            if(!candidate || +candidate.updatedAt!==+original.updatedAt || candidate.incidentId!==original.incidentId ||
                candidate.cycle!==original.cycle || candidate.revision!==original.revision ||
                candidate.incidentStatus!==original.incidentStatus ||
                !currentSignInRead(original,candidate,signInReviewAt,createdAt) ||
                (sheet.family==="TEEQUEST" && !currentCountyRead(original,candidate,sheet.observedAt,createdAt)) ||
                (sheet.family==="CHRONOGOLF" && !cityClub) ||
                (candidate.incidentStatus!=="NEEDS_HUMAN" && !cityClub && sheet.family!=="TEEITUP" && sheet.family!=="TEEQUEST") ||
                (city && (!freshCity || freshCity.jobId!==city.jobId || freshCity.url!==city.url ||
                  freshCity.widgetName!==city.widgetName || (!cityClub && city.url!==url) || +freshCity.observedAt!==+city.observedAt)) ||
                (read.signedDay && (!city || sheet.family!=="TEEITUP" ||
                  !await signedCityDayCurrent(tx,candidate,read.signedDay,now,createdAt))) ||
                (cityReview && (sheet.family!=="TEEITUP" || +createdAt-+now>300000 ||
                  !await currentCityReview(tx,candidate,cityReview)))) {
              courses.splice(i,1);
              continue;
            }
            if(date.toISOString()!==read.day) {
              if(read.signedDay && dateSibling && rotation && process.env.SCHEDULED_VERIFICATION==="1")
                process.send?.({type:"signed-city-date-conflict",id:candidate.id,incidentId:candidate.incidentId,
                  cycle:candidate.cycle,revision:candidate.revision,updatedAt:+candidate.updatedAt,
                  sibling:dateSibling.courseId,at:+createdAt,day:read.signedDay.day,batchDay:date.toISOString().slice(0,10)});
              courses.splice(i,1);
              continue;
            }
            if(!await requestCalendarCheck(tx,candidate,createdAt,{family:sheet.family,url,
                  observedAt:sheet.family==="TEEQUEST"?sheet.observedAt:city?.observedAt??signInReviewAt??now,
                  jobId:city?.jobId??null,municipal,cityReview,
                  cityWidget:city?.widgetName && sheet.family==="CHRONOGOLF"
                    ? {url:city.url,widgetName:city.widgetName,clubId:sheet.metadata.clubId} : undefined,
                  signIn:signInReviewAt?{prior:original.detectedBookingUrl}:undefined})) {
              courses.splice(i,1);
              continue;
            }
            await tx.course.update({where:{id:candidate.id,updatedAt:candidate.updatedAt},
              data:{detectedPlatform:sheet.platform,providerFamilyKey:sheet.family,detectedBookingUrl:url,
                bookingMetadata:sheet.metadata,bookingMethod:"PUBLIC_ONLINE",bookingAccessMode:"PUBLIC_SIGNED_OUT",
                automationReason:"NONE",automationEligibility:"ALLOWED",intelligenceVerifiedAt:null,
                intelligenceReviewAt:null,intelligenceConfidence:null}});
            if(["TEEITUP","QUICK18","CHRONOGOLF"].includes(sheet.family))
              changes.push({id:candidate.id,incidentId:candidate.incidentId,cycle:candidate.cycle,revision:candidate.revision,url});
            continue;
          }
          const calendar=calendars.get(courses[i].courseId);
          if (calendar) {
            if (!candidate || !sameCalendarWrite(calendar,candidate) ||
                !await requestCalendarCheck(tx,candidate,createdAt,{family:"GOLF_WITH_ACCESS",
                  url:calendar.url,observedAt:now,jobId:null,municipal:!!countyCoursePage(candidate)})) courses.splice(i,1);
            continue;
          }
          const receipt = dated.get(courses[i].courseId);
          if (receipt) {
            const key=getLocalReaderCourseKey(receipt.url)??"";
            const city=candidate && cityPages.get(candidate.id);
            if(city && (city.website!==movedCityPage(candidate!) || !key.startsWith("chronogolf:"))) {
              courses.splice(i,1);
              continue;
            }
            const named=namedPages.get(courses[i].courseId);
            const pageRead=pageReads.get(courses[i].courseId);
            const learned=pageRead?.reader==="details" ? pageRead.url :
              candidate?.family==="SOURCE_MISSING" && !candidate.detectedBookingUrl ?
              city?.url??named?.url??(key.startsWith("noteefy:") ? receipt.url.slice(0,-16):isPublicSheet(key)?
                reviewedSheet(candidate,sheetReports.get(sourceReviewKey(candidate))??[]):null):null;
            if (!candidate || (!learned && !readerCandidate(candidate)) || candidate.revision !== receipt.revision ||
                !!candidate.cpsReview!==!!receipt.cpsReview ||
                candidate.incidentId !== receipt.incidentId || candidate.cycle !== receipt.cycle ||
                +candidate.updatedAt !== +receipt.updatedAt) {
              courses.splice(i,1);
              continue;
            }
            const job = receipt.timeout
              ? await lateCpsCalendar(tx,candidate,receipt.timeout,date.toISOString().slice(0,10),createdAt)
              : await tx.localReaderJob.findFirst({where:{
              id:receipt.id, courseId:candidate.id, bookingUrl:receipt.url, purpose:"COURSE_VERIFICATION",
              status:"COMPLETED", deviceId:{not:null}, teeSearchId:null, players:2,
              claimedAt:{gte:receipt.since},resultExpiresAt:{gt:new Date()},targetDate:date.toISOString().slice(0,10)
            }});
            const sheet=learned?{...candidate, family:named?.family??(city?"CHRONOGOLF":isPublicSheet(key)?"PUBLIC_SHEET":"NOTEEFY"),detectedBookingUrl:learned}:candidate;
            if(pageRead && (!job || !eligiblePublicDetails(candidate) ||
                !currentSignInRead(pageRead.candidate,candidate,pageRead.at,createdAt) ||
                pageRead.candidate.incidentStatus!==candidate.incidentStatus ||
                pageRead.candidate.humanReviewReason!==candidate.humanReviewReason ||
                learned!==pageRead.url || job.createdAt<=candidate.updatedAt || job.createdAt<pageRead.at ||
                (pageRead.reader==="details" && !validDetachedNoteefy({id:candidate.id,name:candidate.name,url:pageRead.url},job,
                  date.toISOString().slice(0,10),receipt.since,createdAt)))) {
              courses.splice(i,1);
              continue;
            }
            const original=reopened.get(candidate.id);
            const recheck=renewed.get(candidate.id);
            const club=sharedClubs.get(candidate.id);
            if (!job || (club || candidate.club ?
                !club || club!==candidate.club || candidate.family!=="CHRONOGOLF" ||
                courses[i].id!=="outdoor-"+candidate.id ||
                !confirmedClubCalendar(candidate,job,date.toISOString().slice(0,10),receipt.since,createdAt) :
                !verifiedSheetIdentity(sheet, receipt.url, job.result)) ||
                (noteefy.has(candidate.id) && (!recheck || recheck.device!==noteefy.get(candidate.id)?.device ||
                  !validNoteefyRecheck(recheck,job,date.toISOString().slice(0,10),receipt.since,await readerResultTime(tx)))) ||
                ((candidate.cpsReview || named?.cpsUrl || named?.instructions) &&
                  !signedCpsCalendar(sheet,job,date.toISOString().slice(0,10),receipt.since,createdAt)) ||
                (sheet.family==="WEBTRAC" && (!key || !candidate.detectedBookingUrl ||
                  job.createdAt<receipt.since || job.createdAt<=candidate.updatedAt ||
                  job.courseKey!==key || job.requiredCapabilityKey!=="WEBTRAC_RENDERED" ||
                  job.requiredParserVersion!==2 || job.sourceContext!==null ||
                  job.bookingUrl!==getLocalReaderJobUrl(key,job.targetDate,2,candidate.detectedBookingUrl))) ||
                ((candidate.outdoor || original) && (!original || !candidate.detectedBookingUrl ||
                  !sameReopening(original,candidate,courses[i].id,job) || job.createdAt<=candidate.updatedAt ||
                  !validTenForeReading(job,candidate.detectedBookingUrl,2)))) {
              courses.splice(i,1);
              continue;
            }
            if ((sheet.family==="WEBTRAC" || sheet.family==="CHRONOGOLF" || sheet.family==="PUBLIC_SHEET" || sheet.family==="NOTEEFY" || sheet.family==="CPS" || sheet.family==="TENFORE") &&
                !await requestCalendarCheck(tx,candidate,createdAt,{
              family:sheet.family,url:sheet.detectedBookingUrl!,cpsUrl:named?.cpsUrl,reader:pageRead?.reader,
              observedAt:pageRead?.at??job.createdAt,jobId:job.id,
              noteefy:recheck,municipal:!!countyCoursePage(candidate)})) {
              courses.splice(i,1);
              continue;
            }
            // A reopened calendar already has its correct browser-only binding.
            // Updating Course here would invalidate the sibling's verification.
            const cpsFollowup=candidate.cpsReview && candidate.incidentStatus==="AUTO_INVESTIGATING";
            if(!original && !club && !cpsFollowup) await tx.course.update({where:{id:candidate.id,updatedAt:candidate.updatedAt},
              data:{monitoringMode:"LOCAL_READER_ONLY",automationEligibility:"NEEDS_REVIEW",
                ...(city?{website:city.website,detectedBookingUrl:city.url,detectedPlatform:"CHRONOGOLF" as const,
                  providerFamilyKey:"CHRONOGOLF",bookingAccessMode:"PUBLIC_SIGNED_OUT" as const,bookingMethod:"PUBLIC_ONLINE" as const}:{}),
                ...(named||sheet.family==="NOTEEFY"||sheet.family==="PUBLIC_SHEET"?{detectedBookingUrl:sheet.detectedBookingUrl,detectedPlatform:"CUSTOM" as const,bookingMethod:"PUBLIC_ONLINE" as const,
                  providerFamilyKey:sheet.family,bookingAccessMode:"PUBLIC_SIGNED_OUT" as const}:{}),
                ...(candidate.family==="WEBTRAC"?{bookingMetadata:{provider:"WEBTRAC",bookingBaseUrl:candidate.detectedBookingUrl!}}:{}),
                ...(candidate.family==="WEBTRAC" || candidate.family==="TENFORE" || candidate.family==="CPS"?
                  {bookingAccessMode:"PUBLIC_SIGNED_OUT" as const,bookingMethod:"PUBLIC_ONLINE" as const}:{}),
                automationReason:"OTHER",intelligenceVerifiedAt:null,intelligenceReviewAt:null,intelligenceConfidence:null}});
            await tx.courseMonitoringEvent.create({data:{courseId:candidate.id, incidentId:candidate.incidentId,
              source:"COURSE_SUPPORT_RESPONDER", eventType:"AUTOMATION_ATTEMPTED", evidenceUrl:sheet.detectedBookingUrl,
              message:"Chrome verified the named public calendar for the requested date. Checking normal monitoring.",
              audit:{action:club?"verify_club_calendar":original?"verify_reopened_tenant":"verify_dated_outdoor_sheet",
                ...(club?{clubBinding:clubBinding(candidate),checkedSourceAt:candidate.updatedAt.toISOString(),
                  resumed:candidate.incidentStatus==="AUTO_INVESTIGATING"}:{}),
                ...(candidate.cpsReview || named?.cpsUrl?{detachedCps:cpsFollowup?"followup":"initial",website:candidate.website,address:candidate.address}:{}),
                ...(named?.cpsUrl?{sourceUrl:named.cpsUrl}:{}),
                ...(original||club?{verificationStartedAt:createdAt.toISOString(),offeringId:courses[i].id}:{}),cycle:candidate.cycle+
                (pageRead || named?.cpsUrl || (candidate.incidentStatus==="NEEDS_HUMAN" && (club || candidate.cpsReview || sheet.family==="TENFORE" ||
                  sheet.family==="WEBTRAC" || sheet.family==="NOTEEFY"))?1:0),jobId:receipt.id}}});
            continue;
          }
          const proof = verifiedReaders.get(courses[i].courseId);
          if (candidate && !proof) continue;
          // Only change the read path after a fresh signed, dated match.
          // The normal search workflow still owns the recovery decision.
          if (candidate && proof && candidate.detectedBookingUrl === proof.url &&
              candidate.incidentId === proof.incidentId && candidate.cycle === proof.cycle) {
            const changed = await tx.course.updateMany({
              where: { id: candidate.id, updatedAt: candidate.updatedAt, providerFamilyKey: "MEMBERSPORTS",
                monitoringMode: "AUTOMATIC", detectedBookingUrl: proof.url, name: candidate.name,
                supportIncident: { id: proof.incidentId, revision: candidate.revision, activeBatchId: null } },
              data: { monitoringMode: "LOCAL_READER_ONLY", automationEligibility: "NEEDS_REVIEW",
                automationReason: "OTHER", intelligenceVerifiedAt: null, intelligenceReviewAt: null,
                intelligenceConfidence: null },
            });
            if (changed.count === 1) {
              await tx.courseMonitoringEvent.create({ data: {
                courseId: candidate.id, incidentId: proof.incidentId, source: "COURSE_SUPPORT_RESPONDER",
                eventType: "AUTOMATION_ATTEMPTED", evidenceUrl: proof.url,
                message: "Selected the local reader after a signed public calendar check.",
                audit: { action: "select_verified_reader", jobId: proof.jobId, cycle: proof.cycle },
              }});
              continue;
            }
          }
          console.warn(
            "Responder ownership or demand changed",
            picks.find((p) => p.id === courses[i].courseId)?.name,
          );
          courses.splice(i, 1);
          // A rotation may still own other courses. A nonzero exit would
          // discard their stopped search receipt in the parent.
          if (!rotation) process.exitCode = 1;
        }
        if (!courses.length)
          throw Error("No eligible responder courses remain");
      }
      const user = await tx.user.upsert({
        where: { clerkUserId: owner },
        update: {},
        create: { clerkUserId: owner, email },
      });
      if (
        user.email !== email ||
        (await tx.teeSearch.count({
          where: { userId: user.id, status: "ACTIVE" },
        }))
      )
        throw Error("Test owner unavailable");
      const created=await tx.teeSearch.create({
        data: {
          createdAt,
          userId: user.id,
          date,
          startTime: "06:00",
          endTime: "17:00",
          players: 2,
          mode: "OUTDOOR",
          trafficClass: "TEST",
          syntheticMultiCycle: true,
          alertEmail: email,
          additionalEmails: [],
          syntheticTestWindow: outdoorVerificationWindow(createdAt),
          preferences: {
            create: courses.map((o, i) => ({
              courseId: o.courseId,
              offeringId: o.id,
              rank: i + 1,
            })),
          },
        },
        select: { id: true, createdAt: true },
      });
      if(interruptedRelease) {
        for(const c of interrupted)if(courses.some(o=>o.courseId===c.id))
          await recordInterruptedCheck(tx,c,created,interruptedRelease);
      } else if(rotation && process.send && process.env.SCHEDULED_VERIFICATION==="1" && process.env.OUTDOOR_OPENING_RELEASE) {
        await recordOpeningLaunch(tx,created,process.env.OUTDOOR_OPENING_RELEASE,courses,openingChecks,changes);
      }
      return created;
    },
    { isolationLevel: "Serializable", timeout: 20000 },
  );
  let launched = false;
  try {
    await wait(1500);
    const response = await fetch(
      "https://teetimespot.com/api/automation/start-test-check",
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(30000),
        headers: {
          "Content-Type": "application/json",
          "x-automation-key": key,
        },
        body: JSON.stringify({ searchId: run.id }),
      },
    ).catch(()=>null);
    if (response?.status !== 202) {
      if(response && response.status!==409 && response.status<500)
        throw Error("Test launch status "+response.status);
      // Do not launch a duplicate or cancel an in-flight provider read.
      for (let attempt=0;attempt<6;attempt++) {
        const row=await prisma.teeSearch.findFirst({
          where:{...test,id:run.id,createdAt:run.createdAt,additionalEmails:{isEmpty:true}},
          select:{status:true,checkStatus:true,scheduleVersion:true,workflowRunId:true,
            checkLeaseExpiresAt:true,lastCheckedAt:true}
        });
        if(outdoorTestStarted(row)) {
          launched=true;
          console.log("Confirmed existing test workflow after launch conflict");
          break;
        }
        if(!row || row.status!=="ACTIVE") break;
        await wait(1000);
      }
      if(!launched) throw Error("Test launch unconfirmed "+(response?.status??"timeout"));
    }
    launched = true;
    let previous = 0;
    // A two-minute reader retry can precede the five-minute confirmation.
    // Allow both checks and cleanup within the 15-minute synthetic lifetime.
    while (Date.now() - run.createdAt.getTime() < 9 * 60_000) {
      await wait(6000);
      const probes = await prisma.courseProbe.findMany({
        where: { teeSearchId: run.id },
        orderBy: { observedAt: "asc" },
        select: {
          ...outdoorProofFields,
          courseId: true,
          observedAt: true,
          outcome: true,
          runtimeVersion: true,
          message: true,
        },
      });
      if (probes.length !== previous) {
        console.log(
          probes
            .slice(previous)
            .map((p) => [
              picks.find((r) => r.id === p.courseId)?.name,
              p.outcome,
              Math.round((+p.observedAt - +run.createdAt) / 1000),
              p.message?.startsWith("Booking for ") ? "release pending" : "",
            ]),
        );
        previous = probes.length;
      }
      let finished=true;
      for(const {courseId} of courses) {
        if(repeatOutdoorProof(probes,courseId))continue;
        const source=interrupted.find(c=>c.id===courseId);
        if(interruptedRelease && source && (interruptedCheckHandedOff(probes,courseId,run,interruptedRelease) ||
          await challengeHandedOff(prisma,source,run,probes,interruptedRelease).catch(()=>false)))continue;
        finished=false;
        break;
      }
      if(finished)break;
    }
  } finally {
    // The last course may have written a probe while a sibling is still
    // reconciling its observation. Give that check a chance to finish.
    for(let n=0;n<30;n++) {
      const active=await prisma.teeSearch.findFirst({where:{...test,id:run.id,status:"ACTIVE",
        checkStatus:"CHECKING",checkLeaseExpiresAt:{gt:new Date()}},select:{id:true}});
      if(!active) break;
      await wait(2000);
    }
    const current = await stopOutdoorVerification(run);
    if (!current) throw Error("Outdoor verification no longer matches the original test");
    const result = await prisma.teeSearch.findFirstOrThrow({
      where: { ...test, id: run.id },
      select: {
        status: true,
        checkStatus: true,
        emailDeliveries: { select: { status: true } },
        probes: {
          select: {
            courseId: true,
            outcome: true,
            observedAt: true,
            message: true,
            runtimeVersion: true,
            ...outdoorProofFields,
          },
        },
      },
    });
    console.log(
      result.status,
      result.checkStatus,
      "Notices",
      result.emailDeliveries.map((d) => d.status),
    );
    if (responder) {
      for (const pick of picks) {
        const observations = result.probes.filter(
          (p) => p.courseId === pick.id,
        );
        console.log(
          pick.name,
          observations.length,
          observations.some(
            (p) =>
              (p.rawSummary as { reservationsPaused?: boolean } | null)
                ?.reservationsPaused,
          )
            ? "reservations paused"
            : "check results above",
        );
      }
    }
    if (
      result.status === "ACTIVE" ||
      result.checkStatus !== "STOPPED" ||
      result.emailDeliveries.length !== 0
    )
      throw Error("Check cleanup and delivery evidence");
    if (rotation && launched && result.status === "CANCELLED" && process.send) {
      process.send({type:"outdoor-check-stopped",searchId:current.id});
    }
    if (
      launched &&
      !courses.every(
        (o) => repeatOutdoorProof(result.probes,o.courseId),
      )
    )
      {
        // Rotation records each course independently after confirmed cleanup.
        if (!rotation) throw Error("Incomplete or unsuccessful observations");
        console.warn("Incomplete observations remain open");
      }
  }
}
if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) verifyOutdoor()
  .catch((e) => {
    console.error(
      e instanceof Error ? e.message.split("\n").at(-1) : "Verification failed",
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
