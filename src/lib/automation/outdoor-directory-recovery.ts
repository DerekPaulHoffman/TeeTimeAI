import {setTimeout as wait} from "node:timers/promises";
import type {Prisma} from "@prisma/client";
import {directories,directoryFor,directoryLink,directoryResult,type Directory} from "../local-reader/outdoor-directory";
import {readOfficialOutdoorPage} from "./search-monitoring-discovery";
import {inspectPage} from "./outdoor-calendar-verification";

type Venue={id:string;cycle:number;website:string|null;address:string|null;name:string;detectedBookingUrl:string|null};

async function readCity(db:Prisma.TransactionClient,city:Directory,c:Venue) {
  const key="directory:"+city;
  const recent=await db.localReaderJob.findFirst({where:{purpose:"OFFICIAL_SOURCE_DISCOVERY",courseKey:key,
    bookingUrl:directories[city],createdAt:{gt:new Date(Date.now()-3600000)},status:"COMPLETED",
    deviceId:{not:null}},orderBy:{createdAt:"desc"}});
  if(recent) return recent;
  if(city==="albuquerque") {
    const home="https://www.cabq.gov/parksandrecreation/recreation/golf";
    const page=await readOfficialOutdoorPage(home,home);
    if(!inspectPage(page.html,page.finalUrl,c.name).links.some(l=>l.url===directories[city] &&
        /^online tee times$/i.test(l.label))) return null;
  }
  const current=await db.course.findFirst({where:{id:c.id,name:c.name,address:c.address,website:c.website,
    isPublic:true,activeAccessRecipeId:null,detectedBookingUrl:null,
    supportIncident:{cycle:c.cycle,status:"NEEDS_HUMAN",activeBatchId:null,activeRealSearchCount:0,decisionAt:null,resolution:null},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
    offerings:{some:{active:true,kind:"OUTDOOR",publicAccessStatus:"PUBLIC"},none:{active:true,kind:{not:"OUTDOOR"}}}},
    select:{updatedAt:true}});
  if(!current) return null;
  const now=new Date();
  const verificationKey=key+":v2:"+Math.floor(+now/3600000);
  const job=await db.localReaderJob.upsert({where:{verificationKey},update:{},create:{
    courseId:c.id,courseKey:key,purpose:"OFFICIAL_SOURCE_DISCOVERY",verificationKey,
    bookingUrl:directories[city],targetDate:now.toISOString().slice(0,10),players:1,
    requiredCapabilityKey:"OFFICIAL_SOURCE_RENDERED",requiredParserVersion:3,
    sourceContext:{updatedAt:current.updatedAt.toISOString(),cycle:c.cycle},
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

export async function inspectDirectories(db:Prisma.TransactionClient,venues:Venue[]) {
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
    const job=await readCity(db,city,group[0]).catch(()=>null);
    const parsed=directoryResult.safeParse(job?.result);
    for(const c of group) {
      if(!job || !parsed.success || parsed.data.directory!==city || parsed.data.jobId!==job.id) {
        notes.set(c.id,"DIRECTORY_UNAVAILABLE");
        continue;
      }
      const url=directoryLink(c,parsed.data);
      if(!url) {
        notes.set(c.id,parsed.data.paused?"CITY_BOOKING_PAUSED":city==="omaha"?"CHECK_CITY_REOPENING":"NO_DIRECTORY_MATCH");
        continue;
      }
      await record(c,url,job.id);
    }
  }
  return notes;
}
