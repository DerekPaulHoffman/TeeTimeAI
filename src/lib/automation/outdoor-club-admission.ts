import { Prisma } from "@prisma/client";
import { z } from "zod";
import { clubIdentity, type ClubVenue } from "./outdoor-club-calendar";
import { inspectPage } from "./outdoor-calendar-verification";
import { noOutdoorBatch } from "./outdoor-parked-source";
import { OutdoorCapacityBusy, readScheduledSite } from "./outdoor-scheduled-site";
import { tryScheduledRevalidationRead } from "./provider-request-lease";
import { getKnownProviderFamilyForHostname } from "./provider-capabilities";
import { outdoorVerificationOwner, outdoorVerificationEmail } from "./outdoor-verification-owner";

// Only revisit a previously working public club after a failed read. An
// active, nonpublic simulator is harmless only when independently settled.
// Take the same snapshot again in the transaction that starts verification.
export function clubReview(scheduled:boolean) {
  if(!scheduled)return Prisma.sql`NULL::text`;
  return Prisma.sql`(SELECT jsonb_build_array(c."updatedAt",i.id,i.revision,i.cycle,m.revision,
      o.id,o."updatedAt",o."monitoringRevision",s.id,s."updatedAt",s."monitoringRevision")::text
    FROM "CourseOffering" o JOIN "CourseMonitoringStatus" m ON m."courseId"=o."courseId"
    LEFT JOIN "CourseOffering" s ON s."courseId"=o."courseId" AND s.active AND s.kind='SIMULATOR'
    WHERE o."courseId"=c.id AND o.id='outdoor-'||c.id AND o.kind='OUTDOOR' AND o.active
      AND o."publicAccessStatus"='PUBLIC' AND o."providerFamilyKey"='CHRONOGOLF'
      AND o."bookingUrl"=c."detectedBookingUrl" AND o."activeAccessRecipeId" IS NULL
      AND o."monitoringMode"='AUTOMATIC' AND o."automationEligibility"='ALLOWED'
      AND o."observationToken" IS NULL
      AND (s.id IS NULL OR (s."publicAccessStatus"='NOT_PUBLIC' AND s."monitoringState"='FINAL_IDENTITY'
        AND s."automationEligibility"='BLOCKED' AND s."providerFamilyKey" IS NULL AND s."activeAccessRecipeId" IS NULL
        AND s."bookingUrl" IS DISTINCT FROM o."bookingUrl" AND s."observationToken" IS NULL
        AND NOT EXISTS(SELECT FROM "SimulatorSupportIncident" si WHERE si."offeringId"=s.id AND si.status<>'RESOLVED')
        AND NOT EXISTS(SELECT FROM "SimulatorCalendar" sc WHERE sc."offeringId"=s.id)))
      AND NOT EXISTS(SELECT FROM "CourseOffering" sibling WHERE sibling."courseId"=c.id AND sibling.active
        AND sibling.id<>o.id AND sibling.id IS DISTINCT FROM s.id)
      AND c."isPublic" AND NOT c."isManual" AND c."monitoringMode"='AUTOMATIC'
      AND c."bookingMethod"='PUBLIC_ONLINE' AND c."bookingAccessMode"='PUBLIC_SIGNED_OUT'
      AND c."automationEligibility"='ALLOWED' AND c."automationReason"='NONE' AND c."activeAccessRecipeId" IS NULL
      AND c."providerFamilyKey"='CHRONOGOLF' AND c."detectedPlatform"='CHRONOGOLF'
      AND c.website LIKE 'https://%' AND c.address IS NOT NULL
      AND c."detectedBookingUrl"='https://www.chronogolf.com/club/'||replace(lower(c.name),' ','-')
      AND c."bookingMetadata"->>'bookingBaseUrl'=c."detectedBookingUrl"
      AND CASE WHEN jsonb_typeof(c."bookingMetadata"->'courseIds')='array'
        THEN jsonb_array_length(c."bookingMetadata"->'courseIds') BETWEEN 2 AND 8 ELSE false END
      AND i."providerFamilyKey"='CHRONOGOLF' AND i."bookingUrlSnapshot"=c."detectedBookingUrl" AND i."engineeringOnly"
      AND ((m.state='ENGINEERING_VERIFICATION_NEEDED' AND m."lastSuccessfulAt"<m."lastFailureAt"
        AND m."revalidationRequestedAt" IS NULL AND i.status='NEEDS_HUMAN'
        AND i."failureClass" IN ('AUTH','READER_PARSER_MISSING','HTTP_5XX','TIMEOUT')
        AND i."humanReviewReason"='AUTOMATION_STALLED')
        OR (m.state='AUTO_INVESTIGATING' AND i.status='AUTO_INVESTIGATING' AND i."humanReviewReason" IS NULL
          AND i."failureClass"='UNKNOWN' AND i."nextAttemptAt" IS NOT NULL AND i."escalatedAt" IS NULL
          AND m."lastFailureAt"<m."revalidationRequestedAt"
          AND EXISTS(SELECT FROM "CourseMonitoringEvent" e JOIN "CoursePreference" cp
              ON cp."courseId"=e."courseId" AND cp."offeringId"=o.id
            JOIN "TeeSearch" t ON t.id=cp."teeSearchId" JOIN "User" u ON u.id=t."userId"
            WHERE e."incidentId"=i.id AND e."courseId"=c.id AND e.source='COURSE_SUPPORT_RESPONDER'
              AND e."eventType"='AUTOMATION_ATTEMPTED' AND e."evidenceUrl"=c."detectedBookingUrl"
              AND e.audit->>'action'='verify_club_calendar' AND e.audit->>'cycle'=i.cycle::text
              AND e.audit->>'offeringId'=o.id AND e.audit->>'resumed'='false'
              AND e.audit->>'verificationStartedAt'=to_char(t."createdAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
              AND t."createdAt" BETWEEN m."revalidationRequestedAt" AND m."revalidationRequestedAt"+interval '10 minutes'
              AND e."occurredAt" BETWEEN t."createdAt" AND t."createdAt"+interval '1 minute'
              AND t."trafficClass"='TEST' AND t.mode='OUTDOOR' AND t."syntheticMultiCycle"
              AND t.status='CANCELLED' AND t."checkStatus"='STOPPED' AND t."nextCheckAt" IS NULL
              AND t."alertEmail"=${outdoorVerificationEmail} AND cardinality(t."additionalEmails")=0
              AND u.email=${outdoorVerificationEmail} AND u."clerkUserId"=${outdoorVerificationOwner}
              AND NOT EXISTS(SELECT FROM "SearchEmailDelivery" d WHERE d."teeSearchId"=t.id))
          AND NOT EXISTS(SELECT FROM "CourseMonitoringEvent" e WHERE e."incidentId"=i.id AND e."courseId"=c.id
            AND e.audit->>'action'='verify_club_calendar' AND e.audit->>'cycle'=i.cycle::text AND e.audit->>'resumed'='true')))
      AND i."activeRealSearchCount"=0 AND i."activeBatchId" IS NULL AND i."decisionActorId" IS NULL
      AND i."decisionAt" IS NULL AND i.resolution IS NULL AND i."resolvedAt" IS NULL AND i."ownerNotifiedAt" IS NULL
      AND (i."nextAttemptAt" IS NULL OR i."nextAttemptAt"<=(now() AT TIME ZONE 'UTC')) AND ${noOutdoorBatch}
      AND NOT EXISTS(SELECT FROM "CourseDiscoveryJob" d WHERE d."courseId"=c.id AND d.status IN ('QUEUED','RUNNING'))
      AND NOT EXISTS(SELECT FROM "CourseSupportVerificationRequest" r WHERE r."courseId"=c.id
        AND r.status IN ('QUEUED','CHECKING','RETRYABLE_FAILED'))
      AND NOT EXISTS(SELECT FROM "LocalReaderJob" j WHERE j."courseId"=c.id AND (j.status IN ('PENDING','LEASED')
        OR j."leaseExpiresAt">(now() AT TIME ZONE 'UTC')))
      AND NOT EXISTS(SELECT FROM "CoursePreference" p JOIN "TeeSearch" t ON t.id=p."teeSearchId"
        WHERE (p."courseId"=c.id OR p."offeringId" IN (s.id,o.id)) AND (t.status IN ('ACTIVE','PAUSED') OR
          (t."trafficClass"='TEST' AND t."createdAt">(now() AT TIME ZONE 'UTC')-interval '12 hours')))
      AND NOT EXISTS(SELECT FROM "AutomationRun" a WHERE a.status='RUNNING'
        AND a."promptVersion"='course-support-course-dispatch-v1'
        AND (a.audit->'target'->>'courseId'=c.id OR a.audit->'target'->>'offeringId' IN (s.id,o.id)))
    LIMIT 1)`;
}

type Page={html:string;finalUrl:string};
const root=(url:string)=>{
  const u=new URL(url);
  return /^https?:$/.test(u.protocol) && !u.port && !u.username && !u.password && !u.search && !u.hash &&
    u.pathname==="/" ? u.hostname.replace(/^www\./,"") : null;
};
export function officialWidget(c:ClubVenue,home:Page) {
  const club=clubIdentity(c);
  if(!club || !home.finalUrl.startsWith("https://") || root(home.finalUrl)!==root(club.site))return false;
  const page=inspectPage(home.html,home.finalUrl,c.name);
  const settings=[...home.html.matchAll(/window\.chronogolfSettings\s*=\s*(\{[^{}]+\})\s*;/g)];
  if(settings.length!==1 || (home.html.match(/window\.chronogolfSettings\s*=/g)??[]).length!==1 ||
      !page.text.includes(c.name) || !page.text.includes(c.address!.replace(/, USA$/,"").replace(", "," ")) ||
      !page.links.some(l=>/^book (?:a )?tee times?$/i.test(l.label) && l.url===home.finalUrl+"#") ||
      !home.html.includes("https://cdn2.chronogolf.com/widgets/v2"))return false;
  try {
    const value=JSON.parse(settings[0][1]);
    return value.clubId===club.clubId && Object.keys(value).every(k=>["clubId","locale"].includes(k)) &&
      (settings[0][1].match(/"clubId"/g)??[]).length===1;
  }catch{return false;}
}
export function publicClubProfile(c:ClubVenue,page:Page) {
  const club=clubIdentity(c);
  const tags=[...page.html.matchAll(/<script id="__NEXT_DATA__" type="application\/json">([^<]+)<\/script>/g)];
  if(!club || club.url!==page.finalUrl || tags.length!==1)return false;
  try {
    const profile=JSON.parse(tags[0][1])?.props?.pageProps?.club;
    const street=(s:string)=>s.replace(/\s+\([A-Za-z /]+\)$/,"").replace(/ Road$/," Rd");
    return profile.id===club.clubId && profile.slug===club.slug && profile.active===true &&
      profile.features?.onlineBookingEnabled===true && profile.name.trim()===c.name &&
      profile.timezone===c.timeZone && root(profile.website)===root(club.site) &&
      profile.country==="United States" && profile.city===club.city && profile.province===club.province &&
      profile.postcode===club.postcode && street(profile.address)===street(club.street) &&
      Array.isArray(profile.courses) && profile.courses.length===club.ids.length &&
      profile.courses.every((row:{holes:number;name:string;uuid:string})=>[9,18].includes(row.holes) &&
        typeof row.name==="string" && !!row.name.trim() && !/\b(?:simulators?|indoor|bays?|practice|range)\b/i.test(row.name) &&
        typeof row.uuid==="string") && profile.courses.map((row:{uuid:string})=>row.uuid).sort().join(",")===club.ids.join(",");
  }catch{return false;}
}
const clubDeferral = z.object({
  type:z.literal("club-calendar-deferred"), courseId:z.string(), incidentId:z.string(),
  cycle:z.number().int(), revision:z.number().int(), updated:z.number().int(),
  reason:z.enum(["CLUB_CAPACITY_BUSY","CLUB_SITE_UNAVAILABLE","CLUB_PROFILE_UNAVAILABLE",
    "CLUB_BINDING_CHANGED","CLUB_WIDGET_CHANGED","CLUB_PROFILE_CHANGED","CLUB_JOB_UNAVAILABLE",
    "CLUB_READER_TIMEOUT","CLUB_READER_STOPPED","CLUB_NO_OPENINGS"]),
}).strict();
type Binding = {id:string; incidentId:string; revision:number; cycle:number; updatedAt:Date};
type Reason = z.infer<typeof clubDeferral>["reason"];

// Deferrals only select a retry interval. They never certify a calendar or
// authorize a write to an offering, incident or customer search.
export function deferClub(c:Binding,reason:Reason) {
  return {type:"club-calendar-deferred" as const,courseId:c.id,incidentId:c.incidentId,
    cycle:c.cycle,revision:c.revision,updated:+c.updatedAt,reason};
}
export function clubDeferralReason(message:unknown,venue:Binding & {family:string;club:string|null}) {
  const parsed=clubDeferral.safeParse(message);
  if(!parsed.success || venue.family!=="CHRONOGOLF" || !venue.club)return null;
  const m=parsed.data;
  return m.courseId===venue.id && m.incidentId===venue.incidentId && m.cycle===venue.cycle &&
    m.revision===venue.revision && m.updated===+venue.updatedAt ? m.reason : null;
}
export function readClubSite(url:string,claim:Parameters<typeof readScheduledSite>[1]=tryScheduledRevalidationRead,
  pause?:Parameters<typeof readScheduledSite>[2]) {
  return readScheduledSite(url,(host,run)=>claim(getKnownProviderFamilyForHostname(host)??host,run),pause);
}
export async function inspectClub(c:ClubVenue,read:(url:string)=>Promise<Page>=readClubSite):Promise<Reason|null> {
  const club=clubIdentity(c);
  if(!club)return "CLUB_BINDING_CHANGED";
  let stage:Reason="CLUB_SITE_UNAVAILABLE";
  try {
    if(!officialWidget(c,await read(club.site)))return "CLUB_WIDGET_CHANGED";
    stage="CLUB_PROFILE_UNAVAILABLE";
    return publicClubProfile(c,await read(club.url)) ? null : "CLUB_PROFILE_CHANGED";
  } catch(error) {
    return error instanceof OutdoorCapacityBusy ? "CLUB_CAPACITY_BUSY" : stage;
  }
}
