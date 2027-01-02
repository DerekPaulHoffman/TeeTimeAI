import {isDeepStrictEqual} from "node:util";
import {z} from "zod";
import type {Prisma} from "@prisma/client";
import {fetchTeeItUpTeeSheet} from "../adapters/teeitup";
import {haveCompatibleTeeItUpCourseNames,resolveTeeItUpFacilityIdentity} from "../adapters/teeitup-facility-identity";
import {completeUSAddress} from "../course-discovery/teeitup-official-identity";
import {addIsoDateDays,getCourseLocalDate,getObservedInventoryReleaseForTargetDate,
  type CourseObservedInventoryHorizonFields} from "../courses/inventory-horizon";
import {getBookingWindowForTargetDate} from "../courses/booking-window";
import {directoryFor} from "../local-reader/outdoor-directory";
import {publicFacilities} from "./teeitup-public-directory";
import {cityNoMatch,type CityNoMatch,type CityCalendarObservation} from "./outdoor-city-evidence";
import type {Attempt} from "./outdoor-recovery";

// This is the municipal booking tenant. Never construct a hostname from a
// course, a search hit or a directory error. Resolve facility IDs afresh.
const alias="city-of-omaha";
const origin="https://city-of-omaha.book.teeitup.com";
export const cityFacilityPrefix=origin+"/?course=";
const zone="America/Chicago";
const id=z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const stamp=z.number().int().positive();
const ticket=z.object({id,incidentId:id,cycle:stamp,revision:z.number().int().nonnegative(),
  checked:stamp,next:stamp,job:id,priorJob:id,observed:stamp,readAt:stamp,day:z.iso.date(),emptyDay:z.iso.date().optional(),
  facility:z.number().int().positive(),providerCourse:z.string().regex(/^[a-f0-9]{24}$/)}).strict()
  .refine(t=>t.job!==t.priorJob && t.checked<t.next && t.checked<t.observed && t.observed<=t.readAt);
export type CityTicket=z.infer<typeof ticket>;

// Inventory can change between discovery and the independent verification.
// This channel only corrects the source note. It cannot launch a different
// date, identify a search, reset a retry or establish monitoring.
const recheck=z.object({type:z.literal("city-calendar-recheck"),ticket,
  result:z.enum(["PRIMARY_OPENINGS","OPENINGS","NO_OPENINGS"]),
  reason:cityNoMatch.optional(),firstReason:cityNoMatch.optional()}).strict()
  .refine(r=>(!r.reason || r.result==="NO_OPENINGS") &&
    (!r.firstReason || (!!r.ticket.emptyDay && r.result!=="PRIMARY_OPENINGS")));
export function cityCalendarRechecks() {
  const replies=new Map<CityTicket,z.infer<typeof recheck>|null>();
  return {
    receive(message:unknown,dispatched:CityTicket[],at:Date) {
      if(!message || typeof message!=="object" || !("type" in message) ||
          message.type!=="city-calendar-recheck")return false;
      const parsed=recheck.safeParse(message);
      if(!parsed.success)return true;
      const {ticket:review,result}=parsed.data;
      const original=dispatched.find(t=>isDeepStrictEqual(t,review));
      if(original && !deferredCityTickets([original],1,at).length &&
          (result!=="PRIMARY_OPENINGS" || original.emptyDay))
        replies.set(original,replies.has(original)?null:parsed.data);
      return true;
    },
    calendar(review:CityTicket):CityCalendarObservation {
      const reply=replies.get(review);
      const result=reply?.result;
      if(result==="PRIMARY_OPENINGS" && review.emptyDay)return {day:review.emptyDay,status:"OPENINGS" as const};
      if(result==="OPENINGS" || result==="NO_OPENINGS")
        return {day:review.day,status:result,...(review.emptyDay?{emptyDay:review.emptyDay}:{}),
          ...(reply?.reason?{reason:reply.reason}:{}),...(reply?.firstReason?{firstReason:reply.firstReason}:{})};
      return {day:review.day,status:"UNCONFIRMED" as const};
    }
  };
}

type WindowFields={bookingWindowDaysAhead:number|null;bookingReleaseTimeLocal:string|null};
type CityWindows=WindowFields & CourseObservedInventoryHorizonFields & {offerings:(WindowFields & {kind:string})[]};

const cityTomorrow=(at:Date)=>addIsoDateDays(getCourseLocalDate(at,zone),1);

// The ordinary rotation can mix cities. Leave any expired or incompatible
// municipal ticket due for a new observation and let the other checks run.
export function deferredCityTickets(tickets:CityTicket[],batchSize:number,at:Date) {
  if(!tickets.length)return [];
  const tomorrow=cityTomorrow(at);
  const ordinary=addIsoDateDays(at.toISOString().slice(0,10),1);
  return tickets.filter(t=>t.readAt>+at || +at-t.readAt>300000 ||
    cityTomorrow(new Date(t.readAt))!==tomorrow ||
    (tickets.length!==batchSize && (t.emptyDay || t.day!==ordinary)) ||
    (t.emptyDay ? t.emptyDay!==tomorrow || t.day!==addIsoDateDays(tomorrow,1) : t.day!==tomorrow))
    .map(t=>t.id);
}

// A single scheduled date applies to the entire detached search. Do not
// retarget other checks, cross midnight, or extend the receipt's lifetime.
export function cityBatchAlternate(rows:ReadonlyMap<string,CityTicket>,selected:string[],at:Date) {
  const second=[...rows.values()].find(r=>r.emptyDay);
  // Mixed primary reads must use the default date. The verifier checks
  // each receipt independently, even if UTC midnight passed in transit.
  if(!rows.size || (!second && rows.size!==selected.length))return null;
  const tickets=[...rows.values()];
  if(rows.size!==selected.length || new Set(selected).size!==selected.length ||
      selected.some(id=>rows.get(id)?.id!==id) || tickets.some(t=>t.emptyDay!==second?.emptyDay) ||
      deferredCityTickets(tickets,selected.length,at).length)
    throw Error("Alternate municipal calendar selection changed");
  return new Date(tickets[0].day+"T00:00:00Z");
}

export function cityPrimaryDate(at:Date,contact:CityWindows) {
  return releasedOutdoorDate(cityTomorrow(at),at,contact,zone);
}

export function cityAlternateDate(emptyDay:string,at:Date,contact:CityWindows) {
  return emptyDay===cityTomorrow(at) ? releasedOutdoorDate(addIsoDateDays(emptyDay,1),at,contact,zone) : null;
}

function outdoorReleaseAt(day:string,contact:CityWindows,timeZone:string) {
  if(contact.offerings.length!==1 || contact.offerings[0].kind!=="OUTDOOR")return null;
  const observed=getObservedInventoryReleaseForTargetDate(day,{...contact,timeZone});
  let opens=observed ? +observed.opensAt : 0;
  for(const limits of [contact,contact.offerings[0]]) {
    if(limits.bookingWindowDaysAhead===null && limits.bookingReleaseTimeLocal===null)continue;
    const window=getBookingWindowForTargetDate(day,{...limits,timeZone});
    if(!window || (limits.bookingReleaseTimeLocal!==null && !window.exactTime))return null;
    opens=Math.max(opens,+window.opensAt);
  }
  return opens;
}

export function releasedOutdoorDate(day:string,at:Date,contact:CityWindows,timeZone:string) {
  const opens=outdoorReleaseAt(day,contact,timeZone);
  return opens!==null && opens<=+at ? new Date(day+"T00:00:00Z") : null;
}

// Keep only a wake-up time. Both dates, the venue and the booking limits
// must be established again on the next sweep, including across UTC midnight.
export function cityReleaseToday(at:Date,contact:CityWindows,emptyDay?:string) {
  const tomorrow=cityTomorrow(at);
  if(emptyDay!==undefined && (emptyDay!==tomorrow || !cityPrimaryDate(at,contact)))return;
  const opens=outdoorReleaseAt(emptyDay===undefined ? tomorrow : addIsoDateDays(tomorrow,1),contact,zone);
  if(opens!==null && opens>+at && cityTomorrow(new Date(opens))===tomorrow)return opens;
}

// If the old observation expires before a later release, a new signed
// directory response must still be at least an hour after this one.
export function cityReleaseDeadline(opens:number,observed:number,now:number) {
  if(!(observed<=now && observed<opens && Number.isSafeInteger(opens) && opens<=now+25*3600000))return;
  const tomorrow=cityTomorrow(new Date(now));
  if(cityTomorrow(new Date(opens))!==tomorrow)return;
  const deadline=Math.max(opens,observed+3600000);
  if(cityTomorrow(new Date(deadline))===tomorrow)return deadline;
}

// A child can finish without accepting a particular course (even if it
// produced a search for a sibling). Allow one new read on the next tick.
// Preserve the old watch's check time and deadline, never extend them.
export function retryCityHandoff(previous:Attempt|undefined,proof:Pick<CityTicket,"checked"|"next">|undefined,
    probeCount:number,state:string|undefined,now:number,opens?:number):Attempt|undefined {
  if(!proof || probeCount || state!=="ENGINEERING_VERIFICATION_NEEDED" ||
      previous?.sourceReview!==1 || previous.outcome!=="DIRECTORY_ACCESS_NOTICE" ||
      previous.checked!==proof.checked || previous.cityRetry || !(proof.checked<=now && proof.checked<proof.next))return;
  // Preserve the ordinary next-tick retry for an imminent release. A later
  // release beyond the signed expiry needs a fresh observation instead.
  if(opens!==undefined && (!Number.isSafeInteger(opens) || opens<=proof.checked || opens>now+25*3600000 ||
      cityTomorrow(new Date(opens))!==cityTomorrow(new Date(now)) ||
      (opens>proof.next && opens>now+600000)))return;
  return {...previous,cityRetry:1,reviewRetryAt:Math.min(proof.next,opens??now+300000)};
}

const observationVersion="outdoor-city-calendar-v1";
// A fresh inventory read can share the hour's signed directory after a
// crash. Replaying a ticket must never refresh its five-minute deadline.
const receiptId=(t:CityTicket)=>observationVersion+"-"+t.id+"-"+t.job+"-"+t.readAt;
const evidence=(t:CityTicket,updatedAt:Date)=>({review:t,updatedAt:updatedAt.toISOString(),origin,
  source:"MATCHING_CITY_PLACE",outcome:"DATED_PUBLIC_OPENINGS"});

// Keep only a bounded discovery receipt. A handoff can select evidence but
// cannot attest to an observed directory, venue or inventory on its own.
export async function saveCityObservation(db:Pick<Prisma.TransactionClient,"automationRun">,review:CityTicket,
    updatedAt:Date,runtime:string,at:Date) {
  const t=ticket.parse(review);
  if(!/^[a-f0-9]{40}$/.test(runtime) || +updatedAt>t.checked || t.readAt>+at ||
      +at-t.readAt>300000 || +at-t.observed>3600000)return false;
  await db.automationRun.createMany({skipDuplicates:true,data:[{id:receiptId(t),promptVersion:observationVersion,
    status:"COMPLETED",outcome:"public_openings",runtimeVersion:runtime,startedAt:at,completedAt:at,audit:evidence(t,updatedAt)}]});
  return hasCityObservation(db,t,updatedAt,runtime,at);
}

export async function hasCityObservation(db:Pick<Prisma.TransactionClient,"automationRun">,review:CityTicket,
    updatedAt:Date,runtime:string|undefined,at:Date) {
  if(!runtime || !/^[a-f0-9]{40}$/.test(runtime) || review.readAt>+at || +at-review.readAt>300000)return false;
  return !!await db.automationRun.findFirst({where:{id:receiptId(review),promptVersion:observationVersion,
    status:"COMPLETED",outcome:"public_openings",runtimeVersion:runtime,
    completedAt:{gte:new Date(review.readAt),lte:at},
    audit:{equals:evidence(review,updatedAt)}},select:{id:true}});
}

export function cityTickets(value:string|undefined,selected:string[]) {
  if(!value)return new Map<string,CityTicket>();
  if(value.length>6000)throw Error("Invalid city review");
  const rows=z.array(ticket).max(5).parse(JSON.parse(value));
  if(rows.some(row=>!selected.includes(row.id)) || new Set(rows.map(r=>r.id)).size!==rows.length)
    throw Error("City review selection changed");
  return new Map(rows.map(row=>[row.id,row]));
}

type Venue={id:string;name:string;website:string|null;address:string|null;
  latitude?:number;longitude?:number;phone?:string|null};
export async function cityContact(db:Pick<Prisma.TransactionClient,"course">,c:{id:string;updatedAt:Date}) {
  return db.course.findFirst({where:{id:c.id,updatedAt:c.updatedAt,timeZone:zone},
    select:{latitude:true,longitude:true,phone:true,bookingWindowDaysAhead:true,bookingReleaseTimeLocal:true,
      observedInventoryHorizonDaysAhead:true,observedInventoryHorizonConfidence:true,observedInventoryHorizonSampleCount:true,
      offerings:{where:{active:true},take:2,select:{kind:true,bookingWindowDaysAhead:true,bookingReleaseTimeLocal:true}}}});
}

type Sweep=ReturnType<typeof cityCalendarSweep>;
type SignedVenue=Venue & {timeZone:string;updatedAt:Date};
type SignedDay={day:string;emptyDay?:string};

// A signed directory link is a lead, not a reopening. Use the same local
// dates, facility and two-player criteria as a municipal outage review.
export async function signedCityOpening(db:Pick<Prisma.TransactionClient,"course">,c:SignedVenue,
    url:string,providerCourse:string,at:Date,sweep:Sweep):Promise<SignedDay|null> {
  if(c.timeZone!==zone || !url.startsWith(cityFacilityPrefix))return null;
  const contact=await cityContact(db,c);
  if(!contact)return null;
  const day=cityPrimaryDate(at,contact);
  if(!day)return null;
  const place={...c,...contact};
  const primary=await sweep(place,day);
  if((primary.status!=="OPENINGS" && primary.status!=="NO_OPENINGS") ||
      cityFacilityPrefix+primary.facility!==url || primary.providerCourse!==providerCourse)return null;
  if(primary.status==="OPENINGS")return {day:primary.day};
  const second=await readCityAlternate(sweep,place,contact,primary,at);
  return second?.status==="OPENINGS" && second.facility===primary.facility && second.providerCourse===providerCourse
    ? {day:second.day,emptyDay:primary.day} : null;
}

export async function signedCityDayCurrent(db:Pick<Prisma.TransactionClient,"course">,c:SignedVenue,
    read:SignedDay,started:Date,at:Date) {
  if(c.timeZone!==zone || +at<+started || +at-+started>300000)return false;
  const contact=await cityContact(db,c);
  if(!contact)return false;
  const primary=cityPrimaryDate(at,contact)?.toISOString().slice(0,10);
  if(!primary || primary!==(read.emptyDay??read.day))return false;
  return !read.emptyDay || cityAlternateDate(primary,at,contact)?.toISOString().slice(0,10)===read.day;
}

// A detached check has only one date. A sibling using another provider
// keeps its normal date. A signed city group prefers local tomorrow.
export function signedCityBatchDate(reads:(SignedDay|undefined)[]) {
  if(!reads.length || reads.some(r=>!r))return null;
  const first=reads.find(r=>!r?.emptyDay)??reads[0];
  return first ? new Date(first.day+"T00:00:00Z") : null;
}

// A date conflict can only schedule one fresh read. Never carry the link,
// availability, or permission to change a course into the next rotation.
const conflict=z.object({type:z.literal("signed-city-date-conflict"),id,incidentId:id,cycle:stamp,
  revision:z.number().int().nonnegative(),updatedAt:stamp,sibling:id,at:stamp,
  day:z.iso.date(),batchDay:z.iso.date()}).strict();
type CityCandidate=Venue & {incidentId:string;cycle:number;revision:number;updatedAt:Date};
const retryReason="SIGNED_CITY_DATE_CONFLICT";

export function signedCityConflicts() {
  const received=new Map<string,boolean>();
  return {
    receive(message:unknown,batch:readonly {id:string}[],venues:CityCandidate[],now:Date) {
      if(!message || typeof message!=="object" || !("type" in message) ||
          message.type!=="signed-city-date-conflict")return false;
      const parsed=conflict.safeParse(message);
      if(!parsed.success)return true;
      const row=parsed.data;
      const c=venues.find(v=>v.id===row.id);
      const tomorrow=cityTomorrow(now);
      const following=addIsoDateDays(tomorrow,1);
      if(c && directoryFor(c)==="omaha" && row.incidentId===c.incidentId && row.cycle===c.cycle &&
          row.revision===c.revision && row.updatedAt===+c.updatedAt && row.sibling!==row.id &&
          batch.some(b=>b.id===row.id) && batch.some(b=>b.id===row.sibling) &&
          row.at<=+now && +now-row.at<=300000 && cityTomorrow(new Date(row.at))===tomorrow &&
          row.day!==row.batchDay && [tomorrow,following].includes(row.day) &&
          (row.batchDay===tomorrow || row.batchDay===addIsoDateDays(new Date(row.at).toISOString().slice(0,10),1)))
        received.set(c.id,!received.has(c.id));
      return true;
    },
    retry(course:{id:string;fingerprint:string},previous:Attempt|undefined,now:number):Attempt|undefined {
      if(!received.get(course.id) || previous?.outcome===retryReason)return;
      return {fingerprint:course.fingerprint,outcome:retryReason,checked:now,recheckAt:now+300000};
    }
  };
}

export function isolateSignedCityRetry<T extends {id:string}>(group:T[],prior:Record<string,Attempt>) {
  const retry=(c:T)=>prior[c.id]?.outcome===retryReason;
  return group.length && retry(group[0]) ? group.slice(0,1) : group.filter(c=>!retry(c));
}

export async function readCityAlternate(sweep:Sweep,venue:Venue,contact:CityWindows,
    primary:Awaited<ReturnType<Sweep>>,at:Date,signal?:AbortSignal) {
  if(primary.status!=="NO_OPENINGS")return;
  const date=cityAlternateDate(primary.day,at,contact);
  if(date && !signal?.aborted)return sweep(venue,date,signal);
}

export type CityAlternateReview={
  id:string; emptyDay:string; contact:CityWindows;
  read:(signal:AbortSignal)=>Promise<Awaited<ReturnType<Sweep>>["status"]|void>;
};

// A search has one date. Keep a sibling's original deadline when tomorrow
// already has a batch, so the next rotation can check it afresh. A failed
// ticket write by itself does not occupy that batch. Never carry a ticket,
// a provider response, or permission to read across rotations.
export async function reviewCityAlternates(reviews:CityAlternateReview[],primaryScheduled:boolean,
    enabled:()=>boolean,onIncomplete?:(id:string,opens?:number)=>void) {
  const pending:string[]=[];
  if(!reviews.length)return pending;
  const deadline=AbortSignal.timeout(20000);
  for(const review of reviews) {
    const now=new Date();
    if(!cityAlternateDate(review.emptyDay,now,review.contact)) {
      const opens=cityReleaseToday(now,review.contact,review.emptyDay);
      if(opens!==undefined)onIncomplete?.(review.id,opens);
      continue;
    }
    if(primaryScheduled || deadline.aborted || !enabled()) {
      pending.push(review.id);
      continue;
    }
    // Eight courses can share the directory. Give each one a turn.
    const signal=AbortSignal.any([deadline,AbortSignal.timeout(2300)]);
    try {
      const status=await review.read(signal);
      if(status==="UNCONFIRMED" || (!status && signal.aborted))onIncomplete?.(review.id);
    } catch {
      onIncomplete?.(review.id);
      console.warn("Second municipal date unconfirmed.");
    }
  }
  return pending;
}

function telephone(value:unknown) {
  if(typeof value!=="string" || !/^\+?[\d ().-]{10,28}$/.test(value))return;
  const digits=value.replace(/\D/g,"").replace(/^1(?=\d{10}$)/,"");
  if(/^[2-9]\d{2}[2-9]\d{6}$/.test(digits))return digits;
}

// The provider sometimes prints a six-digit US postal code. A real five-
// digit conflict is never tolerated. Verify the separate, unique public
// phone and point within the same 175 m limit as the exact place lookup.
// Neither address is edited or persisted here.
function corroboratedStreet(c:Venue,directory:unknown[]) {
  const expected=c.address && completeUSAddress(c.address),number=telephone(c.phone);
  const {latitude,longitude}=c;
  if(!expected || !number || typeof latitude!=="number" || typeof longitude!=="number" ||
      Math.abs(latitude)>90 || Math.abs(longitude)>180)return;
  const rows=z.array(z.object({id:z.number(),name:z.string(),address:z.string(),phone:z.unknown(),
    location:z.unknown(),timeZone:z.string()})).safeParse(directory);
  if(!rows.success)return;
  const names=rows.data.filter(r=>haveCompatibleTeeItUpCourseNames(c.name,r.name));
  const row=names[0];
  if(names.length!==1 || !row || row.name!==c.name || row.timeZone!==zone || telephone(row.phone)!==number ||
      rows.data.filter(r=>telephone(r.phone)===number).length!==1)return;
  const zip=/, Omaha, NE (68\d{4}), US$/.exec(row.address)?.[1];
  if(!zip || ![...zip].some((_,i)=>zip.slice(0,i)+zip.slice(i+1)===expected.postalCode))return;
  const address=completeUSAddress(row.address.replace("NE "+zip+", US","NE "+expected.postalCode+", US"));
  if(!address || address.street!==expected.street || address.locality!==expected.locality || address.region!==expected.region)return;
  const coordinates=z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90)]).safeParse(row.location);
  if(!coordinates.success)return;
  const [lng,lat]=coordinates.data;
  const radians=Math.PI/180;
  const a=Math.sin((lat-latitude)*radians/2)**2+
    Math.cos(lat*radians)*Math.cos(latitude*radians)*Math.sin((lng-longitude)*radians/2)**2;
  return 12742000*Math.asin(Math.sqrt(a))<=175 ? row : undefined;
}
type Facility={id:number;name:string;address:string;timeZone:string;courseId:string};
function identify(c:Venue,raw:unknown):Facility|undefined {
  if(!c.address || directoryFor(c)!=="omaha" || !Array.isArray(raw) || raw.length>100)return;
  // The municipal park and championship names refer to a single venue.
  // Require the full street, city, website path and a unique facility even
  // when the operator's alternate name appears in the provider directory.
  const names=[c.name];
  if(c.name==="Benson Championship Golf Course" && c.address==="5333 N 72nd St, Omaha, NE 68134, USA" &&
      c.website==="https://parks.cityofomaha.org/golf/18-hole-golf-courses/benson")names.push("Benson Park Golf Course");
  let found:{id:number}|undefined;
  for(const name of names) {
    const result=resolveTeeItUpFacilityIdentity({name,address:c.address,timeZone:zone},raw);
    if(result.status!=="MATCHED") {
      if(result.reason!=="NO_MATCH")return;
      continue;
    }
    if(found)return;
    found=result.facility;
  }
  const match=found??corroboratedStreet(c,raw);
  if(!match)return;
  const row=raw.find(x=>x.id===match.id);
  if(row?.isSimulator!==false || row.locality!=="Omaha" || row.region!=="NE" || row.country!=="US" ||
      typeof row.courseId!=="string" || !/^[a-f0-9]{24}$/.test(row.courseId) ||
      raw.filter(x=>x.courseId===row.courseId).length!==1)return;
  return {id:row.id,courseId:row.courseId,name:row.name,address:row.address,timeZone:row.timeZone};
}

function cityMetadata(facility:Facility) {
  return {aliases:[alias],facilityIds:[facility.id],bookingBaseUrl:cityFacilityPrefix+facility.id,
    publicDirectory:{alias,courseId:facility.courseId}};
}

function cityTransport(request:typeof fetch):typeof fetch {
  return (url,init)=>request(url,{...init,credentials:"omit",redirect:"error",cache:"no-store"});
}

// A signed link identifies a facility to investigate. Independently bind it
// to the same public course as the city sweep before requesting dated times.
export async function signedCitySheet(db:Pick<Prisma.TransactionClient,"course">,
    c:Venue & {timeZone:string;updatedAt:Date},url:string,request:typeof fetch) {
  if(!url.startsWith(cityFacilityPrefix) || !/^[1-9]\d{0,8}$/.test(url.slice(cityFacilityPrefix.length)) ||
      c.timeZone!==zone || directoryFor(c)!=="omaha" ||
      !/^https?:\/\/parks\.(?:cityofomaha\.org|omaha\.gov)\/[a-z0-9/_-]*$/iu.test(c.website??""))return null;
  const contact=await cityContact(db,c);
  if(!contact)return null;
  const facility=identify({...c,...contact},await publicFacilities(origin,cityTransport(request)));
  if(!facility || cityFacilityPrefix+facility.id!==url)return null;
  return {family:"TEEITUP" as const,platform:"TEEITUP" as const,metadata:cityMetadata(facility)};
}

// Share only the directory request within a single sweep. Each venue gets
// its own provider inventory, and the verifier starts a new sweep. A prior
// pause plus an empty sheet is not evidence that booking has resumed.
export function cityCalendarSweep(request:typeof fetch=fetch) {
  let directory:Promise<unknown>|undefined;
  const read=cityTransport(request);
  return async (c:Venue,date:Date,signal?:AbortSignal)=>{
    const day=date.toISOString().slice(0,10);
    const fail=<T extends "IDENTITY_UNCONFIRMED"|"UNCONFIRMED">(status:T)=>({status,day});
    if(directoryFor(c)!=="omaha")return fail("IDENTITY_UNCONFIRMED");
    try {
      const raw=await (directory??=publicFacilities(origin,read));
      const facility=identify(c,raw);
      if(!facility)return fail("IDENTITY_UNCONFIRMED");
      const metadata=cityMetadata(facility);
      const result=await fetchTeeItUpTeeSheet({courseId:c.id,date,timeZone:zone,players:2,metadata},
        async (url,init)=>{
          const target=new URL(String(url));
          if(target.origin!=="https://phx-api-be-east-1b.kenna.io")throw Error("Unexpected provider");
          if(target.pathname==="/alias/"+alias+"/facilities")return Response.json(raw);
          if(target.pathname!=="/v2/tee-times" || target.searchParams.get("facilityIds")!==String(facility.id) ||
              target.searchParams.get("date")!==day)throw Error("Unexpected facility or date");
          if(!signal)return read(url,init);
          signal.throwIfAborted();
          return read(url,{...init,signal:init?.signal?AbortSignal.any([signal,init.signal]):signal});
        },alias);
      if(result.targetDateStatus!=="OPEN")return fail("UNCONFIRMED");
      if(!result.slots.some(slot=>slot.courseId===c.id && slot.availableSpots>=2 && slot.startsAt.startsWith(day+"T") &&
          slot.startsAt.slice(11,16)>="06:00" && slot.startsAt.slice(11,16)<"17:00")) {
        const reason:CityNoMatch|undefined=result.slots.length ? "OUTSIDE_HOURS" :
          result.municipalTimesListed===false ? "NO_TIMES" : result.municipalTimesListed ? "OTHER_PARTIES" : undefined;
        return {day,status:"NO_OPENINGS" as const,facility:facility.id,providerCourse:facility.courseId,reason};
      }
      return {status:"OPENINGS" as const,day,facility:facility.id,providerCourse:facility.courseId,
        sheet:{family:"TEEITUP" as const,platform:"TEEITUP" as const,metadata}};
    } catch(error) {
      // A timed-out provider request is different from a denied request,
      // a closed sheet or an ambiguous identity. Never retry in this sweep.
      if(error instanceof Error && error.name==="TimeoutError")
        return {...fail("UNCONFIRMED"),timedOut:true as const};
      return fail("UNCONFIRMED");
    }
  };
}
