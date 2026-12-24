import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { readAcuityPublicConfiguration, fetchAcuitySimulatorAvailability } from "@/lib/simulators/providers/acuity";
import { inspectPage } from "./outdoor-calendar-verification";
import { readOfficialOutdoorPage } from "./search-monitoring-discovery";
import { getCourseLocalDate } from "@/lib/courses/inventory-horizon";
import { hasSimulatorSupportOwnership } from "./simulator-support-incidents";
import { isFiveIronSource } from "./five-iron-recovery";
import { checkDay } from "./simulator-background-check";

const hostPattern=/^https:\/\/[a-z][a-z0-9-]{1,60}\.as\.me\/$/;
const calendarPattern=/^https:\/\/[a-z][a-z0-9-]{1,60}\.as\.me\/schedule\/[a-zA-Z0-9]{4,40}$/;
export const rentalEvidence=z.object({
  bookingUrl:z.string().regex(calendarPattern), tenant:z.string().regex(/^[a-zA-Z0-9]{4,40}$/),
  serviceId:z.string().regex(/^[1-9]\d{0,11}$/), venueName:z.string().min(3).max(150),
  calendarId:z.string().regex(/^[1-9]\d{0,11}$/), businessId:z.string().regex(/^[1-9]\d{0,11}$/),
}).strict().refine(v=>v.bookingUrl.endsWith("/"+v.tenant));

// The original homepage is only a lead. Both readers independently verify the
// same venue and specific tenant before the scheduler may activate this pool.
export function poolSource(o:{bookingUrl:string|null;course:{name:string;website:string|null}}) {
  const slug=/^X-Golf ([a-z]{3,36})$/i.exec(o.course.name)?.[1].toLowerCase();
  if(!slug || o.bookingUrl!==o.course.website || !["https:","http:"].some(s=>o.bookingUrl===s+"//www.xgolf"+slug+".com/")) return;
  return {officialUrl:"https://playxgolf.com/locations/"+slug+"/",entryUrl:"https://indoorgolf"+slug+".as.me/"};
}
export const poolEvidence=z.object({...rentalEvidence.shape,calendarId:z.literal("any")}).strict()
  .refine(v=>v.bookingUrl.endsWith("/"+v.tenant));

export async function unverifiedRental(tx:Prisma.TransactionClient,id:string){
  const o=await tx.courseOffering.findFirst({where:{id,active:true,kind:"SIMULATOR",monitoringMode:"AUTOMATIC",
    monitoringState:"VERIFYING",publicAccessStatus:"UNVERIFIED",verifiedAt:null,monitoringVerifiedAt:null,evidenceUrl:null,
    providerFamilyKey:null,activeAccessRecipeId:null,automationEligibility:"UNKNOWN",observationToken:null,publicCalendar:null,
    supportedDurationsMinutes:{isEmpty:true},simulatorSupportIncident:{status:"AUTO_INVESTIGATING",resolvedAt:null,
      reason:"RENTAL_VERIFICATION_NEEDED",OR:[{retryAt:null},{retryAt:{lte:new Date()}}]},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
    discoveryJobs:{none:{activeTargetKey:{not:null}}}},
    include:{course:{select:{name:true,address:true,website:true,phone:true,timeZone:true,updatedAt:true}},simulatorSupportIncident:true}});
  if(!o?.bookingUrl || o.providerMetadata!==null || o.bookingUrl!==o.course.website ||
     o.simulatorSupportIncident?.evidenceUrl!==o.bookingUrl || (!/^https:\/\/[a-z0-9.-]+\/$/.test(o.bookingUrl) && !isFiveIronSource(o.bookingUrl) && !poolSource(o)) ||
     !o.course.address || await hasSimulatorSupportOwnership(tx,id)) return null;
  return {...o,bookingUrl:o.bookingUrl,incident:o.simulatorSupportIncident};
}

const normalize=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
export function officialRentalLink(page:{finalUrl:string;html:string},source:string,name:string,address:string){
  if(page.finalUrl!==source) return;
  const facts=inspectPage(page.html,source,name);
  const full=normalize(address.replace(/, USA$/,""));
  if(!facts.headings.length || !/^\d+ .+ [a-z]{2} \d{5}$/.test(full) ||
    !(" "+normalize(facts.text)+" ").includes(" "+full+" ") || !/\bgolf simulator\b/i.test(facts.text)) return;
  const links=new Set(facts.links.filter(l=>/^(book now|book a (bay|simulator)|reserve a bay)$/i.test(l.label)).map(l=>l.url));
  const [first]=links;
  return links.size===1 && (hostPattern.test(first) || calendarPattern.test(first)) ? first : undefined;
}

// No open redirects, caller-supplied destination, sign-in or appointment actions.
export async function resolveRentalLink(url:string,read:typeof fetch=fetch) {
  if(calendarPattern.test(url)) return url;
  if(!hostPattern.test(url)) return;
  let current=url;
  for(let n=0;n<2;n++) {
    const response=await read(current,{method:"GET",credentials:"omit",redirect:"manual",cache:"no-store",signal:AbortSignal.timeout(8000)});
    await response.body?.cancel();
    const location=response.headers.get("location");
    if(![301,302,307,308].includes(response.status) || !location) return;
    const next=new URL(location,current);
    if(next.origin!==new URL(url).origin || next.username || next.password || next.search || next.hash) return;
    if(calendarPattern.test(next.href)) return next.href;
    if(n!==0 || next.href!==url+"schedule.php") return;
    current=next.href;
  }
}

export async function inspectPublicRental(o:NonNullable<Awaited<ReturnType<typeof unverifiedRental>>>, runtime:string){
  const {timeZone,name,address}=o.course;
  const pool=poolSource(o);
  const link=pool?.entryUrl ?? officialRentalLink(await readOfficialOutdoorPage(o.bookingUrl,o.bookingUrl),o.bookingUrl,name,address??"");
  const bookingUrl=link && await resolveRentalLink(link);
  if(!bookingUrl) return;
  const info=await readAcuityPublicConfiguration({bookingUrl});
  const cfg=info?.configuration;
  if(!cfg || info?.venueName!==name || cfg.rentalScope || cfg.timeZone!==timeZone ||
    cfg.rentals.length!==1 || cfg.resources.length!==1 || cfg.rentals[0].durationMinutes!==60 ||
    (pool ? cfg.rentals[0].calendarKind!=="OPAQUE_POOLED" || cfg.resources[0].id!=="any" || cfg.maxPartySize!==null :
      !!cfg.rentals[0].calendarKind) || cfg.rentals[0].calendarIds.length!==1 ||
    cfg.rentals[0].calendarIds[0]!==cfg.resources[0].id) return;
  const metadata=(pool?poolEvidence:rentalEvidence).parse({tenant:cfg.ownerKey,businessId:cfg.businessId,serviceId:cfg.rentals[0].id,
    calendarId:cfg.resources[0].id,bookingUrl,venueName:name});
  const date=checkDay(timeZone);
  const result=await fetchAcuitySimulatorAvailability({offering:{...o,bookingUrl,providerFamilyKey:"ACUITY",
    providerMetadata:{ownerKey:metadata.tenant,rentalProductIds:[metadata.serviceId]},supportedDurationsMinutes:[60]},
    timeZone,date,durationMinutes:60,partySize:1});
  if(!result.complete || !result.slots.length || result.slots.some(s=>s.offeringId!==o.id ||
    s.productId!==metadata.serviceId || s.resourceId!==(pool?"ANY":metadata.calendarId) || s.bookingUrl!==bookingUrl ||
    +s.endsAt-+s.startsAt!==3600000 || getCourseLocalDate(s.startsAt,timeZone)!==date)) return;
  return {metadata,proof:{observedAt:result.observedAt.toISOString(),date,offeringId:o.id,runtime,
    revision:o.monitoringRevision,source:JSON.stringify(metadata),starts:result.slots.length}};
}
