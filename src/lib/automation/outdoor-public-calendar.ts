import {isTeeItUpMetadata} from "../adapters/teeitup";
import {haveCompatibleOfficialPageCourseNames} from "../places/course-identity";
import {advertisesPublicPlay,calendarAccessNotice,competingCalendar,readMembershipCalendar,driverSignIn,inspectPage,inspectPublicCalendarPage,inspectTeeInstructions,publicCalendarButton,publicRatesPage,teeItUpFacilityUrl,teeTimeDestinations,teeTimeInstructions,withoutInstructionTab} from "./outdoor-calendar-verification";
import {outdoorBookingPaused,outdoorSourceHints} from "./outdoor-source-report";
import {readOfficialOutdoorPage} from "./search-monitoring-discovery";
import {publicFacilityIdentity} from "./teeitup-public-directory";
import {cityWidgetVenueName,directories,directoryFor,latestOmahaDirectoryRead,omahaDirectoryHint} from "../local-reader/outdoor-directory";
import {cityClubName,cityWidgetId} from "../local-reader/omaha-profile";
import {cityFacilityPrefix,signedCitySheet} from "./outdoor-city-calendar";
import {activeScheduledCalendar,type CalendarReplacement} from "./outdoor-directory-authority";
import {balloonFiestaReview,balloonFiestaSource,outdoorReadTarget,readPublicPlayStart} from "./outdoor-followup";
import {inspectSignInSite} from "./outdoor-login-calendar";
import {completeUSAddress,deriveTeeItUpOfficialIdentityProof,matchesOfficialFacility} from "../course-discovery/teeitup-official-identity";
import {parse,type DefaultTreeAdapterMap} from "parse5";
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
  const m=teeItUpFacilityUrl.exec(bookingBaseUrl);
  if(!m) return null;
  const metadata={bookingBaseUrl,aliases:[m[1]],facilityIds:[Number(m[2])]};
  return isTeeItUpMetadata(metadata)?{family:"TEEITUP" as const,platform:"TEEITUP" as const,metadata}:null;
}

function enabledTeeLink(html:string,page:string,url:string) {
  let found=false;
  function visit(node:DefaultTreeAdapterMap["node"],blocked=false):string {
    if("value" in node)return blocked?"":node.value;
    if(!("childNodes" in node))return "";
    if("tagName" in node) {
      const attr=(name:string)=>node.attrs.find(value=>value.name===name)?.value;
      blocked ||= ["head","script","style","template","noscript","iframe","form"].includes(node.tagName) ||
        ["hidden","disabled","inert"].some(name=>attr(name)!==undefined) ||
        attr("aria-hidden")==="true" || attr("aria-disabled")==="true" ||
        /display\s*:\s*none|visibility\s*:\s*hidden|(?:^|;)\s*opacity\s*:\s*0(?:\.0*)?\s*(?:!important\s*)?(?:;|$)/iu.test(attr("style")??"") ||
        /(?:^|\s)(?:hidden|d-none|invisible|visually-hidden|sr-only|screen-reader-only|screen-reader-text|hide)(?:\s|$)/iu.test(attr("class")??"");
    }
    const label=node.childNodes.map(child=>visit(child,blocked)).join(" ").replace(/\s+/gu," ").trim();
    if("tagName" in node && node.tagName==="a" && !blocked) {
      const href=node.attrs.find(value=>value.name==="href")?.value;
      if(href && URL.canParse(href,page) && new URL(href,page).href===url &&
          publicCalendarButton({url,label}))found=true;
    }
    return label;
  }
  const text=visit(parse(html));
  return {enabled:found,text};
}

// A city directory can point several courses at the same provider. Only
// accept the latest signed entry for this exact venue, never a saved hint
// from the review queue. Read the same receipt again at the write boundary.
export async function currentCityEntry(db:Prisma.TransactionClient,c:Venue & {updatedAt:Date},now:Date) {
  if(c.family!=="SOURCE_MISSING" || c.detectedBookingUrl || directoryFor(c)!=="omaha") return null;
  const read=await latestOmahaDirectoryRead(db,now);
  if(!read || read.reading.paused || read.reading.readFailure || !(read.proof.observed>+c.updatedAt)) return null;
  const url=omahaDirectoryHint(c,read.reading);
  if(!url)return null;
  const widgetName=cityWidgetVenueName(c,read.reading,url);
  if(cityWidgetId(url)!==null && !widgetName)return null;
  return {url,jobId:read.proof.job,observedAt:new Date(read.proof.observed),...(widgetName?{widgetName}:{})};
}

// The signed city button and the public profile are different evidence.
// A numeric reference must resolve to the very same club and printed name.
export function matchingCityClub(city:{url:string;widgetName?:string},profileUrl:string,clubId:number) {
  const profile=cityClubName(profileUrl);
  if(!profile)return false;
  if(!city.widgetName)return city.url===profileUrl;
  return cityWidgetId(city.url)===clubId && profile===city.widgetName.toLowerCase();
}

export async function cityPublicCalendar(c:Venue & {timeZone:string},url:string,fetchImpl:typeof fetch=fetch) {
  if(directoryFor(c)!=="omaha")return null;
  return confirmedFacility(c,url,fetchImpl);
}

// Only invoked for a fresh, signed, unambiguous city listing. Recheck the
// public profile independently, including address, official site and active
// booking status. A public profile alone never establishes availability.
async function cityClubCalendar(c:Venue & {timeZone:string},city:NonNullable<Awaited<ReturnType<typeof currentCityEntry>>>,venueName:string) {
  if(!c.address || c.timeZone!=="America/Chicago")return null;
  const {inspectChronogolf}=await import("../course-discovery/chronogolf-executor");
  const info=await inspectChronogolf({officialUrl:directories.omaha,bookingUrl:city.url,venueName,
    venueAddress:c.address,timeZone:c.timeZone},{deadlineAt:new Date(Date.now()+15_000)}).catch(()=>null);
  if(!info || !matchingCityClub(city,info.profileUrl,info.clubId) ||
      info.widgetSourceUrl!==(city.widgetName ? city.url : undefined) ||
      info.timeZone!==c.timeZone || info.courses.length!==1)return null;
  const [course]=info.courses;
  const layout=/\b(9|18)[ -]hole\b/i.exec(c.name)?.[1];
  const root=(s:string)=>s.trim().toLowerCase().replace(/ golf (course|club)$/,"").replace(/^the /,"");
  if(root(course.name)!==root(venueName) || (layout && course.layoutHoles!==Number(layout)))return null;
  return {family:"CHRONOGOLF" as const,platform:"CHRONOGOLF" as const,metadata:{
    clubId:info.clubId,courseIds:[course.uuid],bookingBaseUrl:info.profileUrl,requireCourseIdentity:true as const}};
}

export function datedCalendarConfirmed(family:string,courseId:string,date:Date,
  result:{targetDateStatus?:string;slots:{courseId:string;startsAt:string;availableSpots:number}[]}|null) {
  return result?.targetDateStatus==="OPEN" && (family!=="CHRONOGOLF" ||
    result.slots.some(slot=>slot.courseId===courseId && slot.availableSpots>=2 &&
      slot.startsAt.startsWith(date.toISOString().slice(0,10)+"T")));
}

async function confirmedFacility(c:Venue & {timeZone:string},url:string,fetchImpl:typeof fetch) {
  if(!c.address || c.family!=="SOURCE_MISSING" || c.detectedBookingUrl)return null;
  return matchFacility({...c,address:c.address},url,fetchImpl);
}

async function matchFacility(c:Venue & {timeZone:string;address:string},url:string,fetchImpl:typeof fetch,strict=false) {
  const sheet=teeItUp(url);
  if(!sheet) return null;
  const match=await publicFacilityIdentity({...c,address:c.address},new URL(url).origin,fetchImpl);
  return match?.status==="MATCHED" && match.facility.id===sheet.metadata.facilityIds[0] &&
    (!strict || haveCompatibleOfficialPageCourseNames(c.name,match.facility.name)) ? sheet : null;
}

export async function sameScheduledFacility(c:Venue & {timeZone:string},metadata:unknown,fetchImpl:typeof fetch) {
  if(!c.address || !c.detectedBookingUrl || !isTeeItUpMetadata(metadata) || metadata.publicDirectory ||
      c.detectedBookingUrl!==metadata.bookingBaseUrl || metadata.facilityIds?.length!==1 || metadata.aliases.length!==1)
    return false;
  const sheet=await matchFacility({...c,address:c.address},c.detectedBookingUrl,fetchImpl,true);
  return !!sheet && sheet.metadata.aliases[0]===metadata.aliases[0] &&
    sheet.metadata.facilityIds[0]===metadata.facilityIds[0];
}

// A scheduled review can reach the queue before the verification worker.
// It is still the same repair only when the live review names this exact
// calendar in this incident cycle and no other actor has superseded it.
export async function matchesScheduledCalendar(db:Prisma.TransactionClient,
  c:{id:string;incidentId:string;cycle:number;revision:number;updatedAt?:Date},url:string,stateChangedAt:Date,
  replacement?:CalendarReplacement) {
  // Repeat the complete read gate in the binding transaction. A matching
  // event alone cannot override changed metadata, a reservation or live demand.
  if(!c.updatedAt || !Number.isFinite(+c.updatedAt))return false;
  const current=await activeScheduledCalendar(db,{...c,updatedAt:c.updatedAt},replacement);
  return current?.url===url && +current.stateChangedAt===+stateChangedAt;
}

type Read=(url:string,home:string)=>Promise<{html:string;finalUrl:string}>;
type Candidate=Venue & {id:string;incidentId:string;cycle:number;revision:number;updatedAt:Date;timeZone:string;
  incidentStatus:"NEEDS_HUMAN"|"AUTO_INVESTIGATING";loginReview?:boolean};

// Dispatch may have already advanced a fresh lead into investigation. The
// event merely scopes the work. Rediscover its exact URL independently before
// consulting the public provider and keep the signed receipt for write time.
export async function readCandidateCalendar(db:Prisma.TransactionClient,c:Candidate,now:Date,
  read:Read=readOfficialOutdoorPage,fetchImpl:typeof fetch=fetch,onExclusiveReview?:()=>void) {
  const scheduled=c.incidentStatus==="AUTO_INVESTIGATING";
  const retained=c.family==="www.driverpos.io";
  if(retained && (!c.loginReview || !c.detectedBookingUrl || !driverSignIn.test(c.detectedBookingUrl)))return null;
  const authority=scheduled ? await activeScheduledCalendar(db,c,
    retained?{login:c.detectedBookingUrl!,at:now}:undefined) : null;
  if(scheduled && (!authority || authority.website!==c.website || authority.address!==c.address))return null;
  if(directoryFor(c)==="omaha"){
    const city=await currentCityEntry(db,c,now);
    if(!city || (authority && city.url!==authority.url))return null;
    const club=city.widgetName??cityClubName(city.url);
    const municipal=city.url.startsWith(cityFacilityPrefix);
    if(club || municipal)onExclusiveReview?.();
    const sheet=club ? await cityClubCalendar(c,city,club) :
      municipal ? await signedCitySheet(db,c,city.url,fetchImpl) :
      await cityPublicCalendar(c,city.url,fetchImpl);
    return sheet ? {sheet,city} : null;
  }
  const target=outdoorReadTarget(c);
  const reviewed=authority ? null : reviewedPublicCalendar(target);
  if(reviewed)return {sheet:reviewed,city:null};
  if(c.loginReview && c.website && c.address && target.website===c.website &&
      (retained || (c.family==="SOURCE_MISSING" && !c.detectedBookingUrl))) {
    const home=new URL(c.website);
    home.protocol="https:";
    if(home.href===home.origin+"/") {
      const page=await read(home.href,home.href);
      const facts=inspectPage(page.html,page.finalUrl,c.name);
      const result=await inspectSignInSite(c,page,facts,read,onExclusiveReview);
      if(result || retained) {
        if(result?.kind!=="calendar" || (authority && authority.url!==result.url))return null;
        if(authority && !retained && !await matchesScheduledCalendar(db,c,result.url,
            authority.stateChangedAt,{login:null,at:now}))return null;
        const sheet=await matchFacility({...c,address:c.address},result.url,fetchImpl,true);
        return sheet ? {sheet,city:null,signInReviewAt:now} : null;
      }
      // Ordinary missing-source verification can reuse this same public read.
      const request=read;
      read=(url,site)=>url===home.href ? Promise.resolve(page) : request(url,site);
    }
  }
  if(retained)return null;
  let verifiedAlternate:string|undefined;
  const sheet=await livePublicCalendar(target,read,now,async(page,facts,url)=>{
    if(!c.address || !target.website || facts.frames.length || !advertisesPublicPlay(facts.text) ||
        authority && authority.url!==url)return false;
    const official=new URL(target.website),current=new URL(page.finalUrl);
    official.protocol="https:";
    if([official,current].some(u=>u.protocol!=="https:" || u.port || u.username || u.password || u.search || u.hash))return false;
    const source={officialUrl:official.href,bookingUrl:url,venueName:c.name,venueAddress:c.address,timeZone:c.timeZone};
    let proof:ReturnType<typeof deriveTeeItUpOfficialIdentityProof>;
    try{proof=deriveTeeItUpOfficialIdentityProof(source,{url:page.finalUrl,html:page.html});}
    catch{return false;}
    const visible=enabledTeeLink(page.html,page.finalUrl,url);
    if(JSON.stringify(proof.alternateAddress)!==JSON.stringify(completeUSAddress(c.address)) ||
        !visible.enabled || !advertisesPublicPlay(visible.text))return false;
    const match=await publicFacilityIdentity({...c,address:c.address},new URL(url).origin,fetchImpl).catch(()=>null);
    if(match?.status!=="MATCHED" || match.facility.id!==teeItUp(url)?.metadata.facilityIds[0] ||
        !matchesOfficialFacility(proof,source,match.facility))return false;
    verifiedAlternate=url;
    return true;
  });
  if(!sheet)return null;
  if((authority && sheet.metadata.bookingBaseUrl!==authority.url) ||
      (verifiedAlternate!==sheet.metadata.bookingBaseUrl && !await confirmedFacility(c,sheet.metadata.bookingBaseUrl,fetchImpl)))return null;
  return {sheet,city:null};
}

// Follow one unambiguous rates page on the same official site. No
// account, checkout or arbitrary third-party links are fetched.
export async function findPublicCalendar(c:Venue,read:Read=readOfficialOutdoorPage) {
  const known=reviewedPublicCalendar(c);
  if(known) return known;
  return livePublicCalendar(outdoorReadTarget(c),read,new Date());
}

// A matching tenant name does not disambiguate a page with two calendars.
// Inspect the same links and embedded providers as discovery, even when
// their controls have generic labels. Never fetch the competing destination.
function safeCalendarPage(facts:ReturnType<typeof inspectPage>,page:{html:string;finalUrl:string}) {
  if(outdoorBookingPaused(facts.text) || calendarAccessNotice(facts.text))return false;
  const links=withoutInstructionTab(facts.links,page.finalUrl);
  const targets=new Set(teeTimeDestinations(links));
  for(const url of facts.frames)if(teeItUpFacilityUrl.test(url))targets.add(url);
  const hints=outdoorSourceHints({linkCandidates:links,observedUrls:facts.frames});
  return targets.size<=1 && hints.urls.every(url=>targets.has(url)) &&
    !competingCalendar(inspectPage(page.html,page.finalUrl,""),[...targets][0]);
}

async function livePublicCalendar(c:Venue,read:Read,now:Date,
  verifyAlternate?:(page:{html:string;finalUrl:string},facts:ReturnType<typeof inspectPage>,url:string)=>Promise<boolean>) {
  if(!c.website || c.family!=="SOURCE_MISSING" || c.detectedBookingUrl) return null;
  const home=new URL(c.website);
  home.protocol="https:";
  const start=await readPublicPlayStart(c,read);
  if(start && "reason" in start)return null;
  const initial=start?.page;
  let page=initial?.finalUrl??home.href;
  for(let depth=0;depth<2;depth++) {
    const result=depth===0 && initial?initial:await read(page,home.href);
    const landing=new URL(result.finalUrl);
    // A public homepage may canonicalize www. Keep the selected child
    // address exact and verify its heading and facility independently.
    if(depth===0 && home.origin!==landing.origin &&
        [home,landing].every(u=>u.protocol==="https:" && u.pathname==="/" && !u.port && !u.username &&
          !u.password && !u.search && !u.hash) &&
        home.hostname.replace(/^www\./,"")===landing.hostname.replace(/^www\./,""))
      home.hostname=landing.hostname;
    if(landing.origin!==home.origin || landing.username || landing.password ||
        ((depth>0 || teeTimeInstructions(new URL(page))) && result.finalUrl!==page)) return null;
    const seasonal=depth===0 && balloonFiestaSource(c);
    const review=seasonal ? balloonFiestaReview(c,result,now) : null;
    if(seasonal && review?.kind!=="review")return null;
    const instructions=teeTimeInstructions(landing)?inspectTeeInstructions(result.html,result.finalUrl,c.name):null;
    if(instructions && (instructions.ambiguous || !instructions.headings.length))return null;
    let facts=review?.kind==="review"?review.facts:instructions??
      inspectPublicCalendarPage(result.html,result.finalUrl,c.name,{linkedFrom:depth===1?home:undefined});
    if(!facts || !safeCalendarPage(facts,result))return null;
    // The seasonal page and play guide check their own headings. A linked
    // page must still establish its own identity.
    if(!facts.headings.length && !seasonal && !(depth===0 && result===initial)) return null;
    const overview=depth===0 && !instructions && !teeTimeDestinations(facts.links).length
      ? await readMembershipCalendar(landing,facts,c.name,read) : null;
    if(overview) {
      facts=inspectPublicCalendarPage(overview.html,overview.finalUrl,c.name);
      if(!facts || !safeCalendarPage(facts,overview))return null;
    }
    // Phone and DriverPOS sign-in buttons cannot be public calendars. Keep
    // every other booking destination in the ambiguity check, even unknown ones.
    const urls=teeTimeDestinations(withoutInstructionTab(facts.links,overview?.finalUrl??result.finalUrl));
    // A framed calendar is never opened by discovery. Require one exact
    // facility, matching page identity and public play before independent
    // confirmation by the provider's directory.
    const frames=facts.frames.filter(url=>teeItUpFacilityUrl.test(url));
    if(frames.length) {
      if(facts.frames.length!==1 || urls.length || !advertisesPublicPlay(facts.text))return null;
    } else if(urls.length!==1 || !facts.links.some(l=>l.url===urls[0] && publicCalendarButton(l))) return null;
    const target=teeItUp(frames[0]??urls[0]);
    if(target) {
      if(seasonal && !enabledTeeLink(result.html,result.finalUrl,target.metadata.bookingBaseUrl).enabled)return null;
      const slug=c.name.toLowerCase().replace(/ golf (course|club)$/,"").replace(/[^a-z0-9]+/g,"-");
      if(slug.length>=5 && target.metadata.aliases[0]===slug)return target;
      // Hints retain their conservative name rule. Only the independently
      // verified caller may reconcile a shared tenant with an exact facility.
      if(!verifyAlternate || result.finalUrl!==page)return null;
      return await verifyAlternate(overview??result,facts,target.metadata.bookingBaseUrl)?target:null;
    }
    if(overview || frames.length)return null;
    const next=new URL(urls[0]);
    if(next.origin!==home.origin || (!publicRatesPage(next,landing) && !teeTimeInstructions(next)) ||
        next.href===result.finalUrl) return null;
    page=next.href;
  }
  return null;
}
