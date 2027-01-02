import {z} from "zod";
import type {LocalReaderJob,Prisma} from "@prisma/client";
import {activeScheduledCalendar} from "../automation/outdoor-directory-authority";
import {cityClubName,cityWidgetId,omahaDirectorySite} from "./omaha-profile";

export const directories={
  albuquerque:"https://nmalbuquerqueweb.myvscloud.com/webtrac/web/splash.html?ccode=PRDgolf",
  omaha:"https://parks.omaha.gov/golf-course/"
};
export type Directory=keyof typeof directories;
export function directoryFor(c:{website:string|null;address:string|null}) {
  if(!c.address || !c.website || !URL.canParse(c.website)) return null;
  if(/, Albuquerque, NM 87\d{3}, USA$/.test(c.address)) return "albuquerque" as const;
  if(omahaDirectorySite(c)) return "omaha" as const;
  return null;
}

const diagnostic=z.enum(["TAB_UNAVAILABLE","STILL_LOADING","ROUTE_CHANGED","NO_CALLBACK",
  "ACCESS_NOTICE","MISSING_HEADING","DIRECTORY_IDENTITY_UNCONFIRMED","EMPTY_DOCUMENT","AMBIGUOUS_NOTICE","EMPTY_DIRECTORY"]);
export type DirectoryDiagnostic=z.infer<typeof diagnostic>;
export const directoryResult=z.object({
  purpose:z.literal("OUTDOOR_DIRECTORY"),jobId:z.string().min(1).max(128),
  observedAt:z.string().datetime(),readerVersion:z.literal("directory-v1"),
  directory:z.enum(["albuquerque","omaha"]),paused:z.boolean(),
  readFailure:z.enum(["HTTP_403","NO_RESULT"]).optional(),
  readDiagnostic:diagnostic.optional(),
  bookingLinks:z.array(z.object({
    name:z.string().regex(/^[a-zA-Z0-9 .&'/-]{4,100}$/),
    url:z.string().max(250).refine(url=>!!cityClubName(url) || cityWidgetId(url)!==null ||
      /^https:\/\/(?:[a-z0-9-]+\.cps\.golf\/|[a-z0-9-]+\.book\.teeitup\.(?:golf|com)\/(?:\?course=[1-9]\d{0,8})?|foreupsoftware\.com\/index\.php\/booking\/\d+(?:\/\d+)?(?:#teetimes)?|app\.membersports\.com\/tee-times\/[1-9]\d{0,9}\/[1-9]\d{0,9}\/0\/[18]\/0|bookateetime\.teequest\.com\/course\/[1-9]\d{0,8}\/?|booking\.noteefy\.app\/e\/[0-9a-f-]{36})$/.test(url)),
  }).strict()).max(40).optional(),
  entries:z.array(z.object({
    name:z.string().regex(/^[a-zA-Z0-9 .&'/-]{2,100}$/),
    code:z.string().regex(/^[1-9]\d{0,8}$/),holes:z.union([z.literal(9),z.literal(18)])
  }).strict()).max(60)
}).strict().refine(r=>!r.readDiagnostic || r.readFailure==="NO_RESULT").refine(r=>r.readFailure
  ? r.directory==="omaha" && !r.paused && !r.bookingLinks && r.entries.length===0
  : r.directory==="omaha"?r.entries.length===0:!r.bookingLinks && !r.paused && r.entries.length>0);
export type DirectoryResult=z.infer<typeof directoryResult>;

const cityHour=3600000;
export function omahaDirectoryKeys(at:Date) {
  const key="directory:omaha:v2:"+Math.floor(+at/cityHour);
  return [key,key+":retry"] as const;
}
const omahaJobFields={
  id:true,courseKey:true,purpose:true,bookingUrl:true,teeSearchId:true,deviceId:true,status:true,
  verificationKey:true,requiredCapabilityKey:true,requiredParserVersion:true,readerVersion:true,players:true,
  createdAt:true,claimedAt:true,completedAt:true,jobExpiresAt:true,resultExpiresAt:true,result:true,
} as const;
type OmahaJob=Pick<LocalReaderJob,keyof typeof omahaJobFields>;

// The reader must have submitted while the four-minute job was valid.
// A signed location or notice can guide research for one hour from creation.
// It never proves current availability, even if the site is no longer paused.
export function signedOmahaDirectory(job:OmahaJob|null,now:Date) {
  if (!job || job.status!=="COMPLETED" || !job.deviceId || job.teeSearchId!==null ||
      job.purpose!=="OFFICIAL_SOURCE_DISCOVERY" || job.courseKey!=="directory:omaha" ||
      job.bookingUrl!==directories.omaha || job.requiredCapabilityKey!=="OFFICIAL_SOURCE_RENDERED" ||
      job.requiredParserVersion!==3 || job.readerVersion!=="directory-v1" || job.players!==1 ||
      !job.createdAt || !job.claimedAt || !job.completedAt || !job.jobExpiresAt || !job.resultExpiresAt ||
      !job.verificationKey || !omahaDirectoryKeys(job.createdAt).includes(job.verificationKey) ||
      !(+job.createdAt>+now-cityHour && job.createdAt<=job.claimedAt && job.claimedAt<=job.completedAt &&
        job.completedAt<=now && job.completedAt<job.jobExpiresAt && +job.resultExpiresAt===+job.jobExpiresAt &&
        +job.jobExpiresAt-+job.createdAt<=300000)) return;
  const parsed=directoryResult.safeParse(job.result);
  if(!parsed.success || parsed.data.directory!=="omaha" || parsed.data.jobId!==job.id ||
      Date.parse(parsed.data.observedAt)!==+job.claimedAt) return;
  const proof={url:"https://parks.omaha.gov/golf-course/",job:job.id,observed:+job.claimedAt} as const;
  return {proof,reading:parsed.data};
}

// Filter by assignment, not outcome. A newer pending or failed attempt
// supersedes an earlier useful result at dispatch and again at verification.
export async function latestOmahaDirectoryRead(db:Prisma.TransactionClient,now:Date) {
  const job=await db.localReaderJob.findFirst({
    where:{purpose:"OFFICIAL_SOURCE_DISCOVERY",courseKey:"directory:omaha",bookingUrl:directories.omaha,
      teeSearchId:null,createdAt:{gt:new Date(+now-cityHour)}},
    orderBy:[{createdAt:"desc"},{id:"desc"}],select:omahaJobFields,
  });
  return signedOmahaDirectory(job,now);
}

function recentOmahaKeys(now:Date) {
  return Array.from({length:169},(_,i)=>omahaDirectoryKeys(new Date(+now-i*cityHour))).flat();
}

// A prior pause can distinguish a reopening from another look at the same
// URL. It is never a current notice. Only the latest unambiguous signed
// pause in the past week, completed before the fresh read, can qualify.
export async function priorOmahaPause(db:Prisma.TransactionClient,observed:number) {
  const before=new Date(observed);
  const row=await db.localReaderJob.findFirst({
    where:{verificationKey:{in:recentOmahaKeys(before)},createdAt:{gt:new Date(observed-7*24*cityHour),lt:before},
      result:{path:["paused"],equals:true}},
    orderBy:[{createdAt:"desc"},{id:"desc"}],select:omahaJobFields,
  });
  if(!row?.completedAt || row.completedAt>=before)return;
  const pause=signedOmahaDirectory(row,row.completedAt);
  if(pause?.reading.paused && !pause.reading.bookingLinks?.length)return pause.proof.observed;
}

// Display history only. The unique hourly assignment keys keep this bounded
// even on a fleet-wide page. Never give an old notice to the scheduler.
export async function omahaReaderHistory(db:Pick<Prisma.TransactionClient,"localReaderJob">,now:Date) {
  const cutoff=new Date(+now-7*24*cityHour);
  const rows=await db.localReaderJob.findMany({
    where:{verificationKey:{in:recentOmahaKeys(now)},
      status:"COMPLETED",createdAt:{gt:cutoff},completedAt:{lte:now}},
    orderBy:[{createdAt:"desc"},{id:"desc"}],select:omahaJobFields,
  });
  const failures=new Map<string,{observed:number;diagnostic:DirectoryDiagnostic}>();
  for(const row of rows) {
    if(!row.completedAt || row.completedAt>now || row.createdAt<=cutoff)break;
    const record=signedOmahaDirectory(row,row.completedAt);
    if(!record)break;
    if(record.reading.readFailure) {
      if(record.reading.readDiagnostic)failures.set(record.proof.job,
        {observed:record.proof.observed,diagnostic:record.reading.readDiagnostic});
      continue;
    }
    // A later readable directory supersedes every earlier notice.
    return {failures,previous:record.reading.paused ? record.proof.observed : undefined};
  }
  return {failures,previous:undefined};
}

// Research only. Never a WebTrac binding or a successful availability read.
export function omahaDirectoryHint(c:{name:string;address:string|null;website:string|null},r:DirectoryResult) {
  if(directoryFor(c)!=="omaha" || r.directory!=="omaha" || r.readFailure || !r.bookingLinks?.length ||
      !directoryResult.safeParse(r).success) return null;
  const normalize=(value:string)=>value.trim().toLowerCase().replace(/ golf (?:club|course)$/,"").trim();
  const name=normalize(c.name);
  if(name.length<4) return null;
  // The city omits the roster's layout or Championship suffix, and may
  // name the surrounding park. Only investigate these shorter names on an
  // explicit facility link. Provider identity still uses the full roster.
  const short=/^(.{4,}) (championship|(?:9|18)[ -]hole)$/.exec(name);
  const labels=new Set([name]);
  if(short && !r.paused) {
    labels.add(short[1]);
    if(short[2]!=="championship")labels.add(short[1]+" park");
  }
  // An abbreviated label such as "Spring Lake GC" is a facility lead.
  // Keep its original label for the URL and conflicting-name checks below.
  const hits=r.bookingLinks.filter(link=>{
    const label=link.name.trim().toLowerCase();
    if((cityClubName(link.url) || cityWidgetId(link.url)) && !r.paused && ((short && normalize(label)===short[1]+" park") ||
      normalize(label)==="the "+name))return true;
    return labels.has(normalize(label)) || (!r.paused && label.endsWith(" gc") && labels.has(label.slice(0,-3)));
  });
  const first=hits[0];
  if(!first || hits.some(link=>link.url!==first.url))return null;
  const label=normalize(first.name);
  const widget=cityWidgetId(first.url);
  if(widget!==null) {
    if(r.paused || hits.length!==1 || r.bookingLinks.filter(link=>cityWidgetId(link.url)===widget).length!==1 ||
        /\b(?:members?|private|account|login|sign[ -]?in|session|checkout|password|payment|redirect)\b/i.test(first.name))return null;
    return first.url;
  }
  const club=cityClubName(first.url);
  if(club) {
    // A public directory label and the observed profile must name the
    // same course. A pause cannot authorize a provider transition.
    if(r.paused)return null;
    const profile=normalize(club);
    // Expand GC only when the profile matches a roster label and every
    // reference to this exact URL uses the same abbreviation.
    if(profile!==label && (!labels.has(profile) || r.bookingLinks.some(link=>
      link.url===first.url && link.name.trim().toLowerCase()!==profile+" gc")))return null;
  } else if(label!==name && !/^https:\/\/[a-z0-9-]+\.book\.teeitup\.(?:com|golf)\/\?course=[1-9]\d{0,8}$/.test(first.url))return null;
  return r.bookingLinks.some(link=>link.url===first.url && normalize(link.name)!==label)?null:first.url;
}

export function cityWidgetVenueName(c:{name:string;address:string|null;website:string|null},r:DirectoryResult,url:string):string|null {
  if(cityWidgetId(url)===null || omahaDirectoryHint(c,r)!==url)return null;
  const label=r.bookingLinks?.find(link=>link.url===url)?.name.trim();
  if(!label)return null;
  return / golf (course|club)$/i.test(label)?label:label.replace(/ gc$/i,"")+" Golf Course";
}

export function directoryLink(c:{name:string;address:string|null;website:string|null},r:DirectoryResult) {
  if(directoryFor(c)!==r.directory || r.directory!=="albuquerque" || r.paused) return null;
  const name=c.name.replace(/ golf (course|club)( and learning center)?$/i,"").trim().toLowerCase();
  const hits=r.entries.filter(e=>e.name.toLowerCase()===name);
  if(hits.length!==1 || r.entries.filter(e=>e.code===hits[0].code).length!==1) return null;
  return new URL("/webtrac/web/search.html?module=GR&secondarycode="+hits[0].code+"&numberofholes="+hits[0].holes,directories.albuquerque).href;
}

const scheduledContext=z.object({
  cycle:z.number().int().positive(),updatedAt:z.string().datetime(),
  review:z.object({incidentId:z.string().min(1),revision:z.number().int().nonnegative(),url:z.string()}).strict(),
}).strict();

async function directoryOwner(tx:Prisma.TransactionClient,row:LocalReaderJob) {
  const snapshot=row.sourceContext as Prisma.JsonObject|null;
  if(snapshot?.review!==undefined){
    const parsed=scheduledContext.safeParse(snapshot);
    if(!parsed.success || row.courseKey!=="directory:omaha")return null;
    const {review,cycle,updatedAt}=parsed.data;
    const current=await activeScheduledCalendar(tx,{id:row.courseId,incidentId:review.incidentId,
      revision:review.revision,cycle,updatedAt:new Date(updatedAt)});
    return current && current.url===review.url && directoryFor(current)==="omaha" ? "omaha" : null;
  }
  const c=await tx.course.findFirst({where:{id:row.courseId,isPublic:true,activeAccessRecipeId:null,detectedBookingUrl:null,
    offerings:{some:{active:true,kind:"OUTDOOR",publicAccessStatus:"PUBLIC"},none:{active:true,kind:{not:"OUTDOOR"}}},
    preferences:{none:{teeSearch:{status:{in:["ACTIVE","PAUSED"]}}}},
    supportIncident:{status:"NEEDS_HUMAN",activeBatchId:null,activeRealSearchCount:0,decisionAt:null,resolution:null}},
    select:{website:true,address:true,updatedAt:true,supportIncident:{select:{cycle:true}}}});
  return c && snapshot?.cycle===c.supportIncident?.cycle && snapshot?.updatedAt===c.updatedAt.toISOString()
    ? directoryFor(c) : null;
}

export async function assertDirectory(tx:Prisma.TransactionClient,row:LocalReaderJob) {
  const directory=await directoryOwner(tx,row);
  const [{now}]=await tx.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() AS now`;
  if(!directory ||
     row.courseKey!=="directory:"+directory || row.purpose!=="OFFICIAL_SOURCE_DISCOVERY" ||
     row.bookingUrl!==directories[directory] || row.teeSearchId || row.jobExpiresAt<=now ||
     +row.jobExpiresAt-+row.createdAt>300000 || row.requiredParserVersion!==3)
    throw Error("Directory assignment changed");
  return {now,directory};
}
