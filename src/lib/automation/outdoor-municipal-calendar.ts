import { Prisma } from "@prisma/client";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { getLocalReaderCourseKey, nonMemberWebTrac } from "@/lib/local-reader/course-key";
import { inspectPage, inspectTeeInstructions } from "./outdoor-calendar-verification";
import { noOutdoorBatch } from "./outdoor-parked-source";
import { tryBackgroundProviderRead } from "./provider-request-lease";
import { readOfficialOutdoorPage } from "./search-monitoring-discovery";

// A retained town link can predate support for separate member and public
// calendars. Admission is independent of the historic recovery roster. Both
// rotation and the serializable handoff must see the same detached state.
export function municipalCalendarReview(scheduled: boolean) {
  return Prisma.sql`(${scheduled} AND c."providerFamilyKey"='WEBTRAC'
    AND c."detectedBookingUrl" LIKE 'https://%web.myvscloud.com/webtrac/web/search.html?%'
    AND c."detectedBookingUrl" LIKE '%webscreendesign=%'
    AND c.website LIKE 'https://%' AND c.address IS NOT NULL AND c."isPublic"
    AND c."activeAccessRecipeId" IS NULL AND c."monitoringMode"='AUTOMATIC'
    AND c."bookingMethod"='UNKNOWN' AND c."bookingAccessMode"='UNKNOWN'
    AND c."automationEligibility"='NEEDS_REVIEW' AND c."automationReason"='OTHER'
    AND c."bookingMetadata" IS NULL AND c."bookingWindowDaysAhead" IS NULL
    AND c."bookingWindowEvidenceUrl" IS NULL AND c."bookingReleaseTimeLocal" IS NULL
    AND c."observedInventoryHorizonDaysAhead" IS NULL
    AND i."providerFamilyKey"='WEBTRAC' AND i."bookingUrlSnapshot"=c."detectedBookingUrl"
    AND i.status='NEEDS_HUMAN' AND i."humanReviewReason"='AUTOMATION_STALLED'
    AND i."engineeringOnly" AND i."failureClass"='MISSING_SOURCE' AND i."decisionActorId" IS NULL
    AND i."decisionAt" IS NULL AND i.resolution IS NULL AND i."resolvedAt" IS NULL
    AND i."activeRealSearchCount"=0 AND i."activeBatchId" IS NULL
    AND (i."nextAttemptAt" IS NULL OR i."nextAttemptAt" <= now() AT TIME ZONE 'utc')
    AND EXISTS (SELECT FROM "CourseMonitoringStatus" m WHERE m."courseId"=c.id
      AND m.state='ENGINEERING_VERIFICATION_NEEDED' AND m."revalidationRequestedAt" IS NULL)
    AND EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind='OUTDOOR'
      AND o."publicAccessStatus"='PUBLIC' AND o."activeAccessRecipeId" IS NULL
      AND o."providerFamilyKey"='SOURCE_MISSING' AND o."bookingUrl" IS NULL)
    AND NOT EXISTS (SELECT FROM "CourseOffering" o WHERE o."courseId"=c.id AND o.active AND o.kind!='OUTDOOR')
    AND ${noOutdoorBatch}
    AND NOT EXISTS (SELECT FROM "AutomationRun" a WHERE a.status='RUNNING'
      AND a."promptVersion"='course-support-course-dispatch-v1' AND a.audit->'target'->>'courseId'=c.id)
    AND NOT EXISTS (SELECT FROM "CoursePreference" p JOIN "TeeSearch" t ON t.id=p."teeSearchId"
      WHERE p."courseId"=c.id AND (t.status IN ('ACTIVE','PAUSED') OR
        (t."trafficClass"='TEST' AND t."createdAt" > (now() AT TIME ZONE 'utc') - interval '12 hours'))))`;
}

type MunicipalCourse = { name: string; address: string | null; website: string | null; detectedBookingUrl: string | null };
type Page = { html: string; finalUrl: string };
type Read = (url: string) => Promise<Page>;
class MunicipalCapacityBusy extends Error {}

// Wait outside the transaction. Only a lost slot can retry here. Once a
// worker has made the request, never repeat it on an error or a denial.
type Claim = (family: string, run: () => Promise<Page>) => Promise<{acquired:true; value:Page} | {acquired:false}>;
export async function readMunicipalSite(url: string, claim: Claim = tryBackgroundProviderRead,
  pause: (ms: number) => Promise<void> = wait) {
  const family = new URL(url).hostname.replace(/^www\./, "");
  for (const delay of [0, 500, 1000, 2000, 3000]) {
    if (delay) await pause(delay);
    const result = await claim(family, () => readOfficialOutdoorPage(url, url));
    if (result.acquired) return result.value;
  }
  throw new MunicipalCapacityBusy();
}

const municipalDeferral = z.object({
  type: z.literal("municipal-calendar-deferred"),
  courseId: z.string(), incidentId: z.string(), cycle: z.number().int(), revision: z.number().int(),
  updated: z.number().int(),
  reason: z.enum(["MUNICIPAL_CAPACITY_BUSY","MUNICIPAL_SITE_UNAVAILABLE","MUNICIPAL_LINK_UNCONFIRMED"]),
}).strict();
type Binding = {id:string; incidentId:string; cycle:number; revision:number; updatedAt:Date; family:string};

// This only explains a deferral to the scheduling process. It can never
// certify a source or authorize a monitoring or incident update.
export function municipalDeferralReason(message: unknown, venue: Binding) {
  const result = municipalDeferral.safeParse(message);
  if (!result.success || venue.family !== "WEBTRAC") return null;
  const m = result.data;
  return m.courseId === venue.id && m.incidentId === venue.incidentId && m.cycle === venue.cycle &&
    m.revision === venue.revision && m.updated === +venue.updatedAt ? m.reason : null;
}

export async function municipalPreflight(c: MunicipalCourse & Binding, read: Read = readMunicipalSite) {
  let reason: z.infer<typeof municipalDeferral>["reason"];
  try {
    if (await confirmMunicipalCalendar(c, read)) return null;
    reason = "MUNICIPAL_LINK_UNCONFIRMED";
  } catch (error) {
    reason = error instanceof MunicipalCapacityBusy ? "MUNICIPAL_CAPACITY_BUSY" : "MUNICIPAL_SITE_UNAVAILABLE";
  }
  return {type:"municipal-calendar-deferred" as const, courseId:c.id, incidentId:c.incidentId,
    cycle:c.cycle, revision:c.revision, updated:+c.updatedAt, reason};
}
const words = (s: string) => s.toLowerCase().replace(/\bstreet\b/g,"st").replace(/[^a-z0-9]+/g," ").trim();

// Only the town's official instructions can associate a city-wide tenant
// without a course selector with one physical golf course. Never substitute
// a member URL or generate a destination from the town name.
export async function confirmMunicipalCalendar(c: MunicipalCourse, read: Read = readMunicipalSite) {
  const target = c.detectedBookingUrl;
  if (!target || !c.website || !c.address || !getLocalReaderCourseKey(target) || !URL.canParse(c.website)) return false;
  const provider = new URL(target), root = new URL(c.website);
  const address = /^(\d+ [^,]+), ([A-Za-z ]+), ([A-Z]{2}) (\d{5})(?:, USA)?$/.exec(c.address);
  if (!address || !nonMemberWebTrac(provider) || provider.searchParams.size !== 3 ||
      provider.hostname !== (address[3]+address[2].replaceAll(" ","")).toLowerCase()+"web.myvscloud.com" ||
      root.protocol !== "https:" || root.port || root.username || root.password || root.search || root.hash ||
      !/\bgolf course$/i.test(c.name)) return false;
  const matches = (page: Page, expected: string) => {
    if (page.finalUrl !== expected) return null;
    const facts = inspectTeeInstructions(page.html, expected, c.name);
    const raw = inspectPage(page.html, expected, c.name);
    const town = words(address[2]+" "+address[3]);
    if (facts.ambiguous || !(" "+words(raw.text)+" ").includes(" "+words(c.name)+" in "+town+" ") ||
        !(" "+words(facts.text)+" ").includes(" "+words(address[1])+" "+town+" "+address[4]+" ")) return null;
    return { facts, raw };
  };
  const home = matches(await read(root.href), root.href);
  if (!home) return false;
  const links = home.facts.links.filter(l => /^reserve a tee time(?: learn more)?$/i.test(l.label));
  const primary = links.filter(l => /learn more$/i.test(l.label));
  const targets = new Set((primary.length ? primary : links).map(l => l.url));
  if (targets.size !== 1) return false;
  const page = new URL([...targets][0]);
  if (page.origin !== root.origin || page.username || page.password || page.hash || page.search ||
      !/^\/(?:\d+\/)?reserve-a-tee-time\/?$/i.test(page.pathname)) return false;
  const instructions = matches(await read(page.href), page.href);
  if (!instructions || !instructions.facts.titles.some(t => /^reserve a tee time$/i.test(t))) return false;
  const publicLink = (l: {label: string; url: string}) => /^non[- ]members?$/i.test(l.label) && l.url === target;
  const routes = instructions.raw.links.filter(l => /^non[- ]members?$/i.test(l.label) ||
    (/\.myvscloud\.com$/i.test(new URL(l.url).hostname) && !/^members?$/i.test(l.label)));
  return routes.length > 0 && routes.every(publicLink) && instructions.facts.links.some(publicLink) &&
    !instructions.raw.links.some(l => l.url === target && !publicLink(l));
}
