import {setTimeout as wait} from "node:timers/promises";
import type {LocalReaderJob,Prisma} from "@prisma/client";
import {directories,directoryFor,directoryLink,directoryResult,omahaDirectoryHint,type Directory} from "../local-reader/outdoor-directory";
import {createAddressPinnedPublicFetch,readOfficialOutdoorPage} from "./search-monitoring-discovery";
import {outdoorReviewLeads,outdoorEvidenceKey} from "./outdoor-review-leads";
import {inspectPage} from "./outdoor-calendar-verification";
import type {SourceEvidence} from "./outdoor-source-evidence";
import {activeScheduledCalendar} from "./outdoor-directory-authority";

type Venue={id:string;cycle:number;website:string|null;address:string|null;name:string;detectedBookingUrl:string|null;
  incidentStatus?:string;incidentId?:string;revision?:number;updatedAt?:Date;
  directoryEligible?:boolean;incidentUpdatedAt?:Date};

type CityNotice=Extract<SourceEvidence,{kind:"directory"|"directoryDenied"|"directoryProbe"}>;
const cityHour=3600000;

// The result can arrive after the caller's 48s wait. Only the latest job
// may supply an observation, even when a newer attempt failed. The one-hour
// reuse window is for research only, never for availability.
function latestCityJob(db:Prisma.TransactionClient,city:Directory,now:Date) {
  return db.localReaderJob.findFirst({where:{purpose:"OFFICIAL_SOURCE_DISCOVERY",courseKey:"directory:"+city,
    bookingUrl:directories[city],teeSearchId:null,createdAt:{gt:new Date(+now-cityHour)}},
    orderBy:[{createdAt:"desc"},{id:"desc"}]});
}

function signedCityRead(job:LocalReaderJob|null,now:Date) {
  if (!job || job.status!=="COMPLETED" || !job.deviceId || job.teeSearchId!==null ||
      job.purpose!=="OFFICIAL_SOURCE_DISCOVERY" || job.courseKey!=="directory:omaha" ||
      job.bookingUrl!==directories.omaha || job.requiredCapabilityKey!=="OFFICIAL_SOURCE_RENDERED" ||
      job.requiredParserVersion!==3 || job.readerVersion!=="directory-v1" || job.players!==1 ||
      job.verificationKey!=="directory:omaha:v2:"+Math.floor(+job.createdAt/cityHour) ||
      !job.claimedAt || !job.completedAt || !job.resultExpiresAt ||
      !(+job.createdAt>+now-cityHour && job.createdAt<=job.claimedAt && job.claimedAt<=job.completedAt &&
        job.completedAt<=now && job.completedAt<job.jobExpiresAt && +job.resultExpiresAt===+job.jobExpiresAt &&
        +job.jobExpiresAt-+job.createdAt<=300000)) return;
  const parsed=directoryResult.safeParse(job.result);
  if(!parsed.success || parsed.data.directory!=="omaha" || parsed.data.jobId!==job.id ||
      Date.parse(parsed.data.observedAt)!==+job.claimedAt || parsed.data.bookingLinks?.length) return;
  const proof={url:"https://parks.omaha.gov/golf-course/",job:job.id,observed:+job.claimedAt} as const;
  return {proof,reading:parsed.data};
}

export function signedCityNotice(job:LocalReaderJob|null,now:Date):CityNotice|undefined {
  const read=signedCityRead(job,now);
  if(read?.reading.readFailure==="HTTP_403")
    return {...read.proof,kind:"directoryDenied",reason:"DIRECTORY_READ_DENIED",httpStatus:403};
  if(read?.reading.paused) return {...read.proof,kind:"directory",reason:"CITY_BOOKING_PAUSED"};
}

function appliesToVenue(c:Venue,notice:{observed:number}) {
  return c.directoryEligible===true && c.incidentStatus==="NEEDS_HUMAN" && !c.detectedBookingUrl &&
    directoryFor(c)==="omaha" && c.updatedAt && +c.updatedAt<=notice.observed &&
    c.incidentUpdatedAt && +c.incidentUpdatedAt<=notice.observed;
}

// An unanswered browser read cannot establish a pause, an access refusal
// or a reopening. Check the exact public endpoint once for the group.
// An explicit 403 attests only to server access. Never follow a redirect,
// read a challenge body or use this result as a course disposition.
async function checkDirectoryResponse(job:LocalReaderJob,now:Date,venues:Venue[],
    request:typeof fetch):Promise<CityNotice|undefined> {
  const read=signedCityRead(job,now);
  if(read?.reading.readFailure!=="NO_RESULT" || !venues.some(c=>appliesToVenue(c,read.proof))) return;
  const response=await request(directories.omaha,{redirect:"manual",credentials:"omit",signal:AbortSignal.timeout(7500)});
  await response.body?.cancel();
  if(response.status===403 && response.url===directories.omaha && !response.redirected)
    return {...read.proof,kind:"directoryProbe",reason:"DIRECTORY_SERVER_DENIED",httpStatus:403,readerResult:"NO_RESULT"};
}

export async function lateDirectoryNotices(db:Prisma.TransactionClient,venues:Venue[],
  prior:Record<string,{checked:number;outcome:string}>,now:Date,request?:typeof fetch) {
  const pending=venues.filter(c=>c.directoryEligible && directoryFor(c)==="omaha" &&
    prior[c.id]?.outcome==="DIRECTORY_UNAVAILABLE");
  const result=new Map<string,CityNotice>();
  if(!pending.length) return result;
  const job=await latestCityJob(db,"omaha",now);
  if(!job?.completedAt) return result;
  const completed=+job.completedAt;
  const missed=pending.filter(c=>completed>prior[c.id].checked && prior[c.id].checked<=+now);
  if(!missed.length) return result;
  let notice=signedCityNotice(job,now);
  // Allow a follow-up transport probe only during the first scheduled
  // interval after a late timeout. Never contact the site on a dry run.
  if(!notice && request && +now-completed<15*60000)
    notice=await checkDirectoryResponse(job,now,missed,request).catch(()=>undefined);
  if(notice) for(const c of missed) if(appliesToVenue(c,notice)) result.set(c.id,notice);
  return result;
}

// A signed city result supplies an investigation lead only. The ordinary
// admission transaction still checks current incident ownership and demand.
export async function cityReviewLeads(db:Prisma.TransactionClient, roster: unknown, now = new Date()) {
  if(!Array.isArray(roster) || roster.length>100) return [];
  const since = new Date(+now-3600000);
  const job = await db.localReaderJob.findFirst({
    where:{purpose:"OFFICIAL_SOURCE_DISCOVERY", courseKey:"directory:omaha", teeSearchId:null,
      bookingUrl:directories.omaha,status:"COMPLETED",deviceId:{not:null},createdAt:{gt:since,lte:now}},
    select:{id:true,result:true,claimedAt:true},orderBy:[{createdAt:"desc"},{id:"desc"}],
  });
  const parsed=directoryResult.safeParse(job?.result);
  if(!job?.claimedAt || !parsed.success || parsed.data.jobId!==job.id || parsed.data.directory!=="omaha" ||
     !parsed.data.bookingLinks?.length || Date.parse(parsed.data.observedAt)!==+job.claimedAt ||
     job.claimedAt<=since || job.claimedAt>now) return [];
  const directory=parsed.data;
  const ids=roster.flatMap(r=>typeof r?.id==="string" && /^c[a-z0-9]{20,32}$/.test(r.id)?[r.id]:[]);
  const courses=await db.course.findMany({where:{id:{in:ids},isPublic:true,detectedBookingUrl:null,
    activeAccessRecipeId:null,providerFamilyKey:"SOURCE_MISSING",supportIncident:{status:"NEEDS_HUMAN",
      decisionAt:null,resolution:null,activeBatchId:null,activeRealSearchCount:0}},
    select:{id:true,name:true,address:true,website:true,supportIncident:{select:{cycle:true}}}});
  return outdoorReviewLeads(courses.flatMap(c=>{
    const url=omahaDirectoryHint(c,directory);
    if(!url || !c.supportIncident || !roster.some(r=>r?.id===c.id && r.cycle===c.supportIncident?.cycle &&
      r.sourceWebsite===c.website && r.name===c.name)) return [];
    const hints={reason:"CHECK_COURSE_IDENTITY",urls:[url]};
    return [{...hints,id:c.id,name:c.name,cycle:c.supportIncident.cycle,sourceWebsite:c.website,
      version:4,navigationVersion:2,evidenceKey:outdoorEvidenceKey(hints),
      checked:directory.observedAt,changedAt:directory.observedAt}];
  }),+now);
}

async function directoryContext(db:Prisma.TransactionClient,city:Directory,c:Venue) {
  if(c.incidentStatus==="AUTO_INVESTIGATING"){
    if(city!=="omaha" || !c.incidentId || c.revision===undefined || !c.updatedAt)return null;
    const review={incidentId:c.incidentId,revision:c.revision};
    const current=await activeScheduledCalendar(db,{id:c.id,cycle:c.cycle,updatedAt:c.updatedAt,...review});
    if(!current || current.website!==c.website || current.address!==c.address)return null;
    return {updatedAt:c.updatedAt.toISOString(),cycle:c.cycle,review:{...review,url:current.url}};
  }
  const current=await db.course.findFirst({where:{id:c.id,name:c.name,address:c.address,website:c.website,
    isPublic:true,activeAccessRecipeId:null,detectedBookingUrl:null,
    supportIncident:{cycle:c.cycle,status:"NEEDS_HUMAN",activeBatchId:null,activeRealSearchCount:0,decisionAt:null,resolution:null},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
    offerings:{some:{active:true,kind:"OUTDOOR",publicAccessStatus:"PUBLIC"},none:{active:true,kind:{not:"OUTDOOR"}}}},
    select:{updatedAt:true}});
  return current ? {updatedAt:current.updatedAt.toISOString(),cycle:c.cycle} : null;
}

async function readCity(db:Prisma.TransactionClient,city:Directory,group:Venue[]) {
  const key="directory:"+city;
  const recent=await latestCityJob(db,city,new Date());
  if(recent?.status==="COMPLETED" && recent.deviceId) return recent;
  // A sibling or the previous hour already requested this page. Do not
  // wait again or enqueue a duplicate while the original lease is live.
  if(recent && recent.jobExpiresAt>new Date() && ["PENDING","LEASED"].includes(recent.status)) return null;
  if(city==="albuquerque") {
    const home="https://www.cabq.gov/parksandrecreation/recreation/golf";
    const page=await readOfficialOutdoorPage(home,home);
    if(!inspectPage(page.html,page.finalUrl,group[0].name).links.some(l=>l.url===directories[city] &&
        /^online tee times$/i.test(l.label))) return null;
  }
  // One signed directory read can cover several courses. A stale review
  // on the first course must not prevent a sibling's authorized refresh.
  let owner:{id:string;sourceContext:Prisma.InputJsonObject}|undefined;
  for(const c of group) {
    const sourceContext=await directoryContext(db,city,c);
    if(sourceContext){owner={id:c.id,sourceContext};break;}
  }
  if(!owner) return null;
  const now=new Date();
  const verificationKey=key+":v2:"+Math.floor(+now/3600000);
  const job=await db.localReaderJob.upsert({where:{verificationKey},update:{},create:{
    courseId:owner.id,courseKey:key,purpose:"OFFICIAL_SOURCE_DISCOVERY",verificationKey,
    bookingUrl:directories[city],targetDate:now.toISOString().slice(0,10),players:1,
    requiredCapabilityKey:"OFFICIAL_SOURCE_RENDERED",requiredParserVersion:3,
    sourceContext:owner.sourceContext,
    createdAt:now,jobExpiresAt:new Date(+now+240000)}});
  for(let n=0;n<24;n++) {
    const row=await db.localReaderJob.findUnique({where:{id:job.id}});
    if(!row || row.jobExpiresAt<=new Date() || row.status==="EXPIRED") return null;
    if(row.status==="COMPLETED" && row.deviceId) return row;
    await wait(2000);
  }
  return null;
}

// Only inspect harmless same-site navigation. A third-party link is
// evidence, never a fetch target. Rebuild the public search from scratch.
export async function linkedRound(c:Venue,read:(url:string,home:string)=>Promise<{html:string;finalUrl:string}>=readOfficialOutdoorPage) {
  if(!c.website || !c.address || c.detectedBookingUrl || !URL.canParse(c.website)) return null;
  const home=new URL(c.website);
  home.protocol="https:";
  const pages=[home.href];
  const matches=new Set<string>();
  for(let i=0;i<pages.length && i<3;i++) {
    const page=await read(pages[i],home.href);
    const origin=new URL(page.finalUrl);
    if(origin.protocol!=="https:" || origin.hostname.replace(/^www\./,"")!==home.hostname.replace(/^www\./,"")) continue;
    const facts=inspectPage(page.html,page.finalUrl,c.name);
    for(const link of facts.links) {
      const u=new URL(link.url);
      if(u.protocol!=="https:" || u.username || u.password || u.port || u.hash) continue;
      if(i===0 && u.origin===origin.origin && !u.search && !pages.includes(link.url) && pages.length<3 &&
          /^(?:golf course locations|tee times?|book (?:a )?tee times?|daily rates|online reservations|golf courses|rates|play golf)$/i.test(link.label) &&
          !/cart|account|login|checkout|purchase|cancel|payment|sign[-_]?in|logout/i.test(u.pathname)) pages.push(link.url);
      if(!/^[a-z0-9-]+\.myvscloud\.com$/.test(u.hostname) || u.pathname!=="/webtrac/web/search.html" ||
         u.searchParams.get("module")!=="GR" || ["module","secondarycode","numberofholes"].some(k=>u.searchParams.getAll(k).length!==1)) continue;
      const name=c.name.toLowerCase().replace(/ golf (course|club)$/,"");
      const label=link.label.toLowerCase().replace(/^(book|reserve) /,"").replace(/ tee times?$/,"").replace(/ golf (course|club)$/,"");
      if(name.length<4 || !(label===name || (facts.headings.length && /^(?:book |reserve |online )?(?:a )?tee times?$/i.test(link.label)))) continue;
      const code=u.searchParams.get("secondarycode")??"";
      const holes=u.searchParams.get("numberofholes")??"";
      if(/^[1-9]\d{0,8}$/.test(code) && /^(9|18)$/.test(holes))
        matches.add(u.origin+u.pathname+"?module=GR&secondarycode="+code+"&numberofholes="+holes);
    }
  }
  return matches.size===1?[...matches][0]:null;
}

export async function inspectDirectories(db:Prisma.TransactionClient,venues:Venue[],evidence?:Map<string,SourceEvidence>,
    request?:typeof fetch) {
  const notes=new Map<string,string>();
  async function record(c:Venue,url:string,directoryJob?:string) {
    const incident=await db.courseSupportIncident.findFirst({where:{courseId:c.id,cycle:c.cycle,status:"NEEDS_HUMAN",
      humanReviewReason:"AUTOMATION_STALLED",resolution:null,decisionAt:null,activeBatchId:null,activeRealSearchCount:0,
      course:{website:c.website,address:c.address,name:c.name,providerFamilyKey:"SOURCE_MISSING",detectedBookingUrl:null,
        activeAccessRecipeId:null,isPublic:true,preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
        monitoringStatus:{state:"ENGINEERING_VERIFICATION_NEEDED"},
        offerings:{some:{active:true,kind:"OUTDOOR",publicAccessStatus:"PUBLIC"},none:{active:true,kind:{not:"OUTDOOR"}}}}}});
    if(!incident) return;
    if(!await db.courseMonitoringEvent.count({where:{courseId:c.id,incidentId:incident.id,evidenceUrl:url,
      source:"COURSE_SUPPORT_RESPONDER",occurredAt:{gt:new Date(Date.now()-120000)},
      audit:{path:["cycle"],equals:c.cycle}}}))
    await db.courseMonitoringEvent.create({data:{courseId:c.id,incidentId:incident.id,eventType:"REVALIDATION_REQUESTED",
      source:"COURSE_SUPPORT_RESPONDER",evidenceUrl:url,fromState:"ENGINEERING_VERIFICATION_NEEDED",
      toState:"ENGINEERING_VERIFICATION_NEEDED",message:"Public booking link found. Verify the named course and date.",
      audit:{...(directoryJob?{action:"directory_outdoor_calendar",directoryJob}:{action:"linked_outdoor_calendar"}),cycle:c.cycle,name:c.name,website:c.website,address:c.address}}});
    notes.set(c.id,"DIRECTORY_LINK_PENDING_VERIFICATION");
  }
  const other=venues.filter(c=>!directoryFor(c) && !c.detectedBookingUrl && c.website && c.address);
  for(let k=0;k<other.length;k+=2) await Promise.all(other.slice(k,k+2).map(async c=>{
    const url=await linkedRound(c).catch(()=>null);
    if(!url) return;
    await record(c,url);
  }));
  for(const city of Object.keys(directories) as Directory[]) {
    const group=venues.filter(c=>!c.detectedBookingUrl && directoryFor(c)===city);
    if(!group.length) continue;
    const job=await readCity(db,city,group).catch(()=>null);
    const parsed=directoryResult.safeParse(job?.result);
    const clock=city==="omaha" && job && parsed.success && (parsed.data.paused || parsed.data.readFailure)
      ? (await db.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() AS "now"`.catch(()=>[]))[0] : null;
    let notice=clock?.now && job ? signedCityNotice(job,clock.now) : undefined;
    if(clock?.now && job && parsed.success && parsed.data.readFailure==="NO_RESULT" && evidence)
      notice=await checkDirectoryResponse(job,clock.now,group,request??createAddressPinnedPublicFetch()).catch(()=>undefined);
    for(const c of group) {
      if(!job || !parsed.success || parsed.data.directory!==city || parsed.data.jobId!==job.id) {
        notes.set(c.id,"DIRECTORY_UNAVAILABLE");
        continue;
      }
      const url=directoryLink(c,parsed.data);
      if(!url) {
        if(omahaDirectoryHint(c,parsed.data)) {
          notes.set(c.id,"CHECK_NEW_BOOKING_LINK");
          continue;
        }
        if(notice && appliesToVenue(c,notice)) {
          evidence?.set(c.id,notice);
          notes.set(c.id,notice.reason);
        } else if(parsed.data.readFailure || parsed.data.paused) notes.set(c.id,"DIRECTORY_UNAVAILABLE");
        else notes.set(c.id,city==="omaha"?"CHECK_CITY_REOPENING":"NO_DIRECTORY_MATCH");
        continue;
      }
      await record(c,url,job.id);
    }
  }
  return notes;
}
