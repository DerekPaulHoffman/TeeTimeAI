import {isTeeItUpMetadata} from "../adapters/teeitup";
import {inspectPage} from "./outdoor-calendar-verification";
import {readOfficialOutdoorPage} from "./search-monitoring-discovery";
import {publicFacilityIdentity} from "./teeitup-public-directory";
import {directories,directoryFor,directoryResult,omahaDirectoryHint} from "../local-reader/outdoor-directory";
import type {Prisma} from "@prisma/client";

type Venue={name:string;address:string|null;website:string|null;detectedBookingUrl:string|null;family:string};

// Reviewed signed-out links from the resort's daily rates page and the
// single-course Quick18 selector. These only authorize a fresh dated read.
export function reviewedPublicCalendar(c:Venue) {
  if(c.family==="mountsnow.quick18.com" && c.name==="Mount Snow Golf Club" &&
      c.address==="95 Country Club Rd, West Dover, VT 05356, USA" &&
      c.website==="https://www.mountsnow.com/explore-the-resort/activities-and-events/summer-activities/golf.aspx" &&
      c.detectedBookingUrl==="https://mountsnow.quick18.com/teetimes/searchmatrix") {
    return {family:"QUICK18" as const,platform:"CUSTOM" as const,metadata:{
      provider:"QUICK18",courseName:c.name,providerCourseId:"1202",bookingBaseUrl:c.detectedBookingUrl}};
  }
  if(c.family==="SOURCE_MISSING" && c.name==="Stratton Mountain Golf Course" &&
      c.address==="251 Stratton Mountain Rd, Stratton Mountain, VT 05155, USA" &&
      c.website==="https://www.stratton.com/things-to-do/activities/stratton-golf" && !c.detectedBookingUrl)
    return teeItUp("https://stratton-mountain-resort-golf-club.book.teeitup.com/?course=8522");
  return null;
}

function teeItUp(bookingBaseUrl:string) {
  const m=/^https:\/\/([a-z0-9-]+)\.book\.teeitup\.(?:com|golf)\/\?course=([1-9]\d{0,8})$/.exec(bookingBaseUrl);
  if(!m) return null;
  const metadata={bookingBaseUrl,aliases:[m[1]],facilityIds:[Number(m[2])]};
  return isTeeItUpMetadata(metadata)?{family:"TEEITUP" as const,platform:"TEEITUP" as const,metadata}:null;
}

// A city directory can point several courses at the same provider. Only
// accept the latest signed entry for this exact venue, never a saved hint
// from the review queue. Read the same receipt again at the write boundary.
export async function currentCityEntry(db:Prisma.TransactionClient,c:Venue & {updatedAt:Date},now:Date) {
  if(c.family!=="SOURCE_MISSING" || c.detectedBookingUrl || directoryFor(c)!=="omaha") return null;
  const since=new Date(+now-3600000);
  const job=await db.localReaderJob.findFirst({
    where:{purpose:"OFFICIAL_SOURCE_DISCOVERY",courseKey:"directory:omaha",bookingUrl:directories.omaha,
      teeSearchId:null,createdAt:{gt:since,lte:now}},
    orderBy:[{createdAt:"desc"},{id:"desc"}],
    select:{id:true,status:true,deviceId:true,claimedAt:true,completedAt:true,result:true},
  });
  if(job?.status!=="COMPLETED" || !job.deviceId || !job.claimedAt || !job.completedAt ||
      job.claimedAt<=since || job.claimedAt<=c.updatedAt || job.completedAt<job.claimedAt || job.completedAt>now) return null;
  const parsed=directoryResult.safeParse(job.result);
  if(!parsed.success || parsed.data.jobId!==job.id || parsed.data.paused ||
     Date.parse(parsed.data.observedAt)!==+job.claimedAt) return null;
  const url=omahaDirectoryHint(c,parsed.data);
  return url ? {url,jobId:job.id,observedAt:job.claimedAt} : null;
}

export async function cityPublicCalendar(c:Venue & {timeZone:string},url:string,fetchImpl:typeof fetch=fetch) {
  if(!c.address || c.family!=="SOURCE_MISSING" || c.detectedBookingUrl || directoryFor(c)!=="omaha") return null;
  const sheet=teeItUp(url);
  if(!sheet) return null;
  const match=await publicFacilityIdentity({...c,address:c.address},new URL(url).origin,fetchImpl);
  return match?.status==="MATCHED" && match.facility.id===sheet.metadata.facilityIds[0]?sheet:null;
}

// A scheduled review can reach the queue before the verification worker.
// It is still the same repair only when the live review names this exact
// calendar in this incident cycle and no other actor has superseded it.
export async function matchesScheduledCalendar(db:Prisma.TransactionClient,
  c:{id:string;incidentId:string;cycle:number},url:string,stateChangedAt:Date) {
  const event=await db.courseMonitoringEvent.findUnique({
    where:{idempotencyKey:"outdoor-review-"+c.incidentId+"-"+c.cycle},
    select:{courseId:true,incidentId:true,source:true,eventType:true,toState:true,occurredAt:true,evidenceUrl:true,audit:true},
  });
  const audit=event?.audit;
  return !!event && event.courseId===c.id && event.incidentId===c.incidentId &&
    event.eventType==="REVALIDATION_REQUESTED" && event.source==="COURSE_SUPPORT_RESPONDER" &&
    event.toState==="AUTO_INVESTIGATING" && +event.occurredAt===+stateChangedAt && event.evidenceUrl===url &&
    !!audit && typeof audit==="object" && !Array.isArray(audit) && audit.action==="outdoor_scheduled_review_v1" &&
    audit.cycle===c.cycle && ["AUTOMATION_STALLED","SOURCE_UNVERIFIED"].includes(String(audit.priorReason));
}

// Follow one unambiguous rates page on the same official site. No
// account, checkout or arbitrary third-party links are fetched.
export async function findPublicCalendar(c:Venue,read:(url:string,home:string)=>Promise<{html:string;finalUrl:string}>=readOfficialOutdoorPage) {
  const known=reviewedPublicCalendar(c);
  if(known) return known;
  if(!c.website || c.family!=="SOURCE_MISSING" || c.detectedBookingUrl) return null;
  const home=new URL(c.website);
  home.protocol="https:";
  let page=home.href;
  for(let depth=0;depth<2;depth++) {
    const result=await read(page,home.href);
    if(new URL(result.finalUrl).origin!==home.origin) return null;
    const facts=inspectPage(result.html,result.finalUrl,c.name);
    if(!facts.headings.length) return null;
    const urls=[...new Set(facts.links.filter(l=>/^(?:(?:book|reserve|view|online) )?(?:(?:your|a) )?tee times?$|^daily rates (?:and|&) (?:online )?tee times$/i.test(l.label)).map(l=>l.url))];
    if(urls.length!==1) return null;
    const target=teeItUp(urls[0]);
    if(target) {
      const slug=c.name.toLowerCase().replace(/ golf (course|club)$/,"").replace(/[^a-z0-9]+/g,"-");
      return slug.length>=5 && target.metadata.aliases[0]===slug?target:null;
    }
    const next=new URL(urls[0]);
    if(next.origin!==home.origin || next.search || next.hash || next.username || next.password ||
        !/\/(?:daily-rates-and-)?tee-times\/?$/.test(next.pathname) || next.href===result.finalUrl) return null;
    page=next.href;
  }
  return null;
}
