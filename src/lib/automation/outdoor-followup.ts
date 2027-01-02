import {parse,serialize,type DefaultTreeAdapterMap} from "parse5";
import {advertisesPublicPlay,calendarAccessNotice,competingCalendar,cpsTenantRoot,dailyRatesTeeTimes,driverSignIn,
  findNamedReader,inspectPage,inspectPublicCalendarPage,inspectTeeInstructions,publicMembershipOverview,
  publicRatesPage,readMembershipCalendar,teeQuestCalendar,teeTimeDestinations,teeTimeInstructions} from "./outdoor-calendar-verification";
import {associationHome,associationNotice,createAddressPinnedPublicFetch,OfficialSiteHttpError,
  readAssociationHome,readOfficialOutdoorPage} from "./search-monitoring-discovery";
import {followOutdoorSourceHints,outdoorBookingPaused,outdoorSourceFacts,outdoorSourceHints} from "./outdoor-source-report";
import {inspectSignInSite,signInNavigation} from "./outdoor-login-calendar";
import type {SourceEvidence} from "./outdoor-source-evidence";
import {countyCoursePage,countyPortalUrl as county} from "./outdoor-county-sites";
import {mentionsPublicPlay} from "./outdoor-access";
export {countyCoursePage};

type Venue={name:string;website:string|null;address:string|null;detectedBookingUrl?:string|null};
// These are source observations. They never revoke public access or
// close an incident. A booking link or a public-play statement wins.
export function identityNotice(course:Venue,text:string) {
  const body=text.replace(/\s+/gu," ").trim().toLowerCase();
  if (mentionsPublicPlay(body) || /\b(?:non[- ]?members?|semi[- ]?private|daily[- ]fee)\b/u.test(body)) return;
  const name=course.name.toLowerCase().replace(/ golf (?:course|club)$/u,"").trim();
  const street=course.address?.split(",")[0].toLowerCase().replace(/\./g,"");
  const parts=street?.match(/^(\d+) (?:[nswe]{1,2} )?([a-z ]+?) (?:rd|road|terrace|dr|drive|ave|avenue|st|street)$/u);
  if(!parts || name.length<4 || !/^[a-z0-9 '’-]+$/u.test(name) ||
      !new RegExp("\\b"+parts[1]+" (?:[nswe]{1,2} )?"+parts[2]+"\\b","u").test(body.replace(/\./g,""))) return;
  const named = new RegExp("\\b"+name+"(?: golf (?:course|club))? (?:we are|is) a private(?:, member-owned club\\b| (?:[0-9,]+ yard, )?(?:[0-9]+-hole, )?(?:par [0-9]+ )?(?:championship )?golf (?:course|club)\\b)","u");
  if(named.test(body))return "PRIVATE_CLUB_NOTICE";
}

export function packageDirectory(text:string){
  return /\bgolf packages\b/iu.test(text) && /\blodging\b/iu.test(text) &&
    /\b(?:[2-9]|[1-9]\d{1,2}) courses\b/iu.test(text) && /\b(?:stay and play|course guide)\b/iu.test(text);
}
const balloonFiestaOfficial="https://www.cabq.gov/parksandrecreation/recreation/golf/golf-center-at-balloon-fiesta-park";
export function balloonFiestaSource(c:Venue){
  return c.name==="Golf & Event Center at Balloon Fiesta Park"&&
    c.address==="9401 Balloon Museum Dr NE, Albuquerque, NM 87113, USA"&&
    ["http://www.cabq.gov/golf/golf-training-center",balloonFiestaOfficial,balloonFiestaOfficial+"/"].includes(c.website??"")
    ?balloonFiestaOfficial:null;
}
export function balloonFiestaSeasonClosed(c:Venue,text:string,now:Date){
  if(!balloonFiestaSource(c)||!Number.isFinite(now.getTime())||
    !/Fall\/Winter\s+2026[-–]2027\s*\|?\s*November\s+1\s+to\s+March\s+31\s+CLOSED\s+For our golf customers seeking alternatives/iu.test(text.replace(/\s+/gu," ")))
    return false;
  const parts=Object.fromEntries(new Intl.DateTimeFormat("en-US",{timeZone:"America/Denver",year:"numeric",month:"2-digit",day:"2-digit"})
    .formatToParts(now).map(part=>[part.type,part.value]));
  const day=`${parts.year}-${parts.month}-${parts.day}`;
  return day>="2026-11-01"&&day<="2027-03-31";
}

// The city also advertises other courses during this venue's winter closure.
// Neither those links nor a redirect to the general golf page is a new lead.
export function balloonFiestaReview(c:Venue,page:{html:string;finalUrl:string},now:Date) {
  const official=balloonFiestaSource(c);
  if(!official || c.detectedBookingUrl || !Number.isFinite(+now) ||
      ![official,official+"/"].includes(page.finalUrl))return null;
  // The reviewed city heading omits "& Event". This exception belongs
  // only to this page. The provider must still match the stored venue.
  const document=parse(page.html);
  const headings:string[]=[];
  // Keep the same visible page for the notice and all subsequent hints.
  // A hidden winter panel can contain both a closure and alternate courses.
  function visible(node:DefaultTreeAdapterMap["childNode"]) {
    return !("tagName" in node) || (!["head","script","style","template","noscript"].includes(node.tagName) &&
      !node.attrs.some(a=>a.name==="hidden" || a.name==="inert" ||
        (a.name==="aria-hidden" && a.value.trim().toLowerCase()==="true") ||
        (a.name==="class" && /(?:^|\s)(?:hidden|d-none|invisible|visually-hidden|sr-only|screen-reader-only|screen-reader-text|hide)(?:\s|$)/iu.test(a.value)) ||
        (a.name==="style" && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:\.0*)?\s*(?:!important\s*)?(?:;|$))/iu.test(a.value))));
  }
  function visit(node:DefaultTreeAdapterMap["node"]):string {
    if("value" in node)return node.value;
    if(!("childNodes" in node))return "";
    node.childNodes=node.childNodes.filter(visible);
    const text=node.childNodes.map(visit).join(" ").replace(/\s+/gu," ").trim();
    if("tagName" in node && node.tagName==="h1")headings.push(text);
    return text;
  }
  const text=visit(document);
  if(headings.length!==1 || ![c.name,"Golf Center at Balloon Fiesta Park"].includes(headings[0]))return null;
  if(balloonFiestaSeasonClosed(c,text,now) || outdoorSourceFacts({visibleText:text,observedUrls:[]}).paused)
    return {kind:"closed" as const};
  return {kind:"review" as const,facts:inspectPage(serialize(document),page.finalUrl,c.name)};
}
export function countyPortal(c:Venue) {
  return countyCoursePage(c)?county:null;
}

// The reviewed guide is a fallback, never a replacement for current home
// navigation. These exact facts authorize a public read, not an access rule.
export function publicPlayGuide(c:Venue) {
  return c.website==="https://www.pierceparkgreens.com/" && c.name==="Pierce Park Greens" &&
    c.address==="5812 N Pierce Park Ln, Boise, ID 83714, USA" && !c.detectedBookingUrl
    ? "https://www.pierceparkgreens.com/play-a-round" : null;
}

// Use the reviewed host for reads only. Keep the stored website and revision
// intact for ownership checks and never follow a generic cross-site redirect.
export function outdoorReadTarget<T extends Venue>(course:T) {
  const seasonal=course.detectedBookingUrl?null:balloonFiestaSource(course);
  return {...course,website:countyCoursePage(course)??seasonal??course.website};
}

export const publicPlayGuideStrategy="public-play-home-v3";

export function namedPublicPlayPage(c:Venue,page:{html:string;finalUrl:string},facts=inspectPage(page.html,page.finalUrl,c.name)) {
  if(facts.headings.length)return true;
  if(!publicPlayGuide(c))return false;
  // The reviewed site's visible headings include punctuation or a play-guide
  // prefix. Require the exact brand in its document title and the complete
  // visible physical address before accepting this narrower identity fallback.
  const title=/<title\b[^>]*>([^<>]*)<\/title>/iu.exec(page.html)?.[1];
  const heading=facts.titles[0];
  const location=(value:string)=>value.normalize("NFKC").toLowerCase().replace(/\bidaho\b/gu,"id")
    .replace(/[^\p{L}\p{N}]+/gu," ").trim();
  return !!title?.split("|").some(part=>part.trim()===c.name) &&
    [c.name+":","Play a Round at "+c.name].includes(heading) &&
    (" "+location(facts.text)+" ").includes(" "+location(c.address!.replace(/, USA$/u,""))+" ");
}

// Reuse the selected page in each caller. Never fall back past an unknown,
// competing or login tee-time button and accidentally renew an old notice.
export async function readPublicPlayStart(c:Venue,read:NonNullable<SourceReaders["read"]>):Promise<
  {page:{html:string;finalUrl:string}}|{reason:"SOURCE_UNAVAILABLE"|"NO_CORROBORATED_VENUE"}|null> {
  const guide=publicPlayGuide(c);
  if(!guide)return null;
  const home=await read(c.website!,c.website!);
  if(home.finalUrl!==c.website)return {reason:"SOURCE_UNAVAILABLE" as const};
  const facts=inspectPage(home.html,home.finalUrl,c.name);
  if(!namedPublicPlayPage(c,home,facts))return {reason:"NO_CORROBORATED_VENUE" as const};
  const hints=outdoorSourceHints({linkCandidates:facts.links,observedUrls:facts.frames,
    visibleText:facts.text,finalUrl:home.finalUrl});
  const booking=teeTimeDestinations(facts.links).length || hints.urls.length ||
    facts.links.some(l=>!l.url.startsWith("tel:") && /^(?:(?:book|reserve|find|view|online) )?(?:a |your |online )?tee times?$/iu.test(l.label));
  if(booking)return {page:home};
  if(calendarAccessNotice(facts.text) || outdoorBookingPaused(facts.text) || competingCalendar(facts))
    return {reason:"SOURCE_UNAVAILABLE"};
  const detail=await read(guide,home.finalUrl);
  if(detail.finalUrl!==guide)return {reason:"SOURCE_UNAVAILABLE" as const};
  if(!namedPublicPlayPage(c,detail))
    return {reason:"NO_CORROBORATED_VENUE" as const};
  return {page:detail};
}

export function nextEvidence(text:string,booking:boolean) {
  if(booking) return "CHECK_NEW_BOOKING_LINK";
  if(outdoorBookingPaused(text)) return "RECHECK_REOPENING";
  if(/no (?:need for )?tee times? (?:needed|required)|no need for tee times|(?:don't|do not|does not) (?:take|accept) tee times|first come,? first served|walk[- ]ins only/i.test(text)) return "WALK_IN";
  if(/call.{0,40}tee times?|contact us for tee times/i.test(text)) return "PHONE";
  if(/members only|private golf club|owner\/residents/i.test(text)) return "VERIFY_PUBLIC_ACCESS";
  if(/learning center|youth development/i.test(text)) return "VERIFY_PLAYABLE_COURSE";
  if(/(?:9|18)[- ]hole/i.test(text)) return "COURSE_WITHOUT_VERIFIED_CALENDAR";
  return "NO_VERIFIED_CALENDAR";
}

type SourceReaders={read?:(url:string,site:string)=>Promise<{html:string;finalUrl:string}>;publicFetch?:typeof fetch;now?:()=>Date;
  countyRead?:ReturnType<typeof countyPortalSweep>;
  unavailable?:(stage:"county-identity"|"county-page"|"county-destination"|"county-portal")=>void;
  observe?:(source:SourceEvidence)=>void};

// A replacement is a research signal only. Reject competing buttons even
// when one is unrecognized by the provider parser or appears on a child page.
async function alternateSource(site:string,name:string,finalUrl:string,facts:ReturnType<typeof inspectPage>,
  read:NonNullable<SourceReaders["read"]>) {
  const initial={linkCandidates:facts.links,visibleText:facts.text,observedUrls:facts.frames,finalUrl};
  const ambiguous=(page:Parameters<typeof outdoorSourceHints>[0])=>
    teeTimeDestinations(page.linkCandidates??[]).length>1 || outdoorSourceHints(page).urls.length>1;
  if(ambiguous(initial))return "NEEDS_RENDERED_REVIEW";
  let competing=false;
  const hints=await followOutdoorSourceHints(site,name,initial,read,page=>{
    if(page!==initial && ambiguous(page))competing=true;
  });
  if(competing)return "NEEDS_RENDERED_REVIEW";
  if(hints.reason==="CHECK_COURSE_IDENTITY" && hints.urls.length===1){
    const candidate=new URL(hints.urls[0]);
    if(candidate.href===county)return "COUNTY_PORTAL";
    if(candidate.protocol==="https:" && candidate.origin!==new URL(finalUrl).origin)return "CHECK_NEW_BOOKING_LINK";
    return "NEEDS_RENDERED_REVIEW";
  }
  return hints.reason;
}

// A new public rates page can coexist with unchanged membership, practice
// or package information. A directory's generic booking form is insufficient.
function ratesReview(c:Venue,landing:URL,facts:ReturnType<typeof inspectPage>,read:NonNullable<SourceReaders["read"]>) {
  const rates=facts.links.filter(l=>dailyRatesTeeTimes.test(l.label.trim()) ||
    (/^(?:book |reserve |view |online )?(?:your |a )?tee times?$/iu.test(l.label.trim()) &&
      URL.canParse(l.url) && new URL(l.url).origin===landing.origin &&
      /\/(?:daily-rates-and-)?tee-times\/?$/iu.test(new URL(l.url).pathname)));
  if(!rates.length)return;
  if(rates.some(({url})=>!URL.canParse(url) || !publicRatesPage(new URL(url),landing)))return "NEEDS_RENDERED_REVIEW";
  return alternateSource(landing.href,c.name,landing.href,facts,read);
}

// The shared portal sometimes returns an error document with HTTP 200.
// Inspect only this response, within the pinned transport's existing limit.
// Plain text can signal reachability, but cannot contain an active control.
async function readableCountyPortal(response:Response) {
  const limit=1_500_000;
  const type=response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if(response.redirected || (response.url && response.url!==county) ||
      response.headers.get("cf-mitigated")?.toLowerCase()==="challenge" ||
      /^(?:challenge|captcha)$/i.test(response.headers.get("x-amzn-waf-action")??"") ||
      (type && !["text/html","application/xhtml+xml","text/plain"].includes(type)) ||
      Number(response.headers.get("content-length"))>limit || !response.body) {
    await response.body?.cancel();
    return false;
  }
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let html="",bytes=0;
  try {
    for(;;) {
      const {value,done}=await reader.read();
      if(done)break;
      bytes+=value.byteLength;
      if(bytes>limit) {
        await reader.cancel();
        return false;
      }
      html+=decoder.decode(value,{stream:true});
    }
    html+=decoder.decode();
  } finally {
    reader.releaseLock();
  }
  if(/\/cdn-cgi\/challenge-platform\/|\bcf-chl-|id=["']challenge-form["']/iu.test(html))return false;
  const {text,links,frames}=inspectPage(html,county,"");
  const challenge=/\b(?:just a moment|access denied|request blocked|checking your browser|verify (?:that )?you(?:'re| are) (?:human|not a robot)|human verification|security (?:check|verification)|waiting room)\b/iu;
  const error=/\b(?:not found|404 error|error \d{3}|bad gateway|internal server error|service (?:temporarily )?unavailable|something went wrong|this (?:site|page) (?:is )?(?:missing|unavailable))\b/iu;
  if(!text.trim() || challenge.test(text) || error.test(text))return false;
  const markup=type==="text/html" || type==="application/xhtml+xml";
  return {html:markup?html:undefined,possibleCalendar:markup &&
    (frames.some(url=>teeQuestCalendar.test(url)) || links.some(link=>teeQuestCalendar.test(link.url)))};
}

export async function readCountyLanding(request?:typeof fetch) {
  const response=await (request??createAddressPinnedPublicFetch())(county,
    {redirect:"manual",credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(7500)});
  if(response.status!==200) {
    await response.body?.cancel();
    return {status:response.status,html:undefined,possibleCalendar:false};
  }
  const page=await readableCountyPortal(response);
  return page?{status:200,...page}:{status:null,html:undefined,possibleCalendar:false};
}

// A rotation may contain several venues on the same county portal. Share
// only its short-lived status and a change hint, never HTML, identity or a URL.
export function countyPortalSweep(request?:typeof fetch,clock=Date.now) {
  const load=async()=>{
    const {status,possibleCalendar}=await readCountyLanding(request);
    return {status,possibleCalendar};
  };
  let pending:ReturnType<typeof load>|undefined;
  let started=0;
  return async (namedPage=false)=>{
    const now=clock();
    if(!pending || now<started || now-started>=30_000) {
      started=now;
      pending=load();
    }
    const {status,possibleCalendar}=await pending;
    // A new control on an already reachable page merits an independent read.
    return namedPage && possibleCalendar?"CHECK_NEW_BOOKING_LINK" as const:status;
  };
}

// A phone number or practice amenities may stay on the named home page
// when public tee times move to a membership overview. Only read pages
// on the official site. The verifier must rediscover and prove the lead.
async function publicOverviewLead(c:Venue,page:{html:string;finalUrl:string},
  facts:ReturnType<typeof inspectPage>,read:NonNullable<SourceReaders["read"]>) {
  const landing=new URL(page.finalUrl);
  if(landing.pathname!=="/" || facts.frames.length || outdoorBookingPaused(facts.text))return;
  const overview=publicMembershipOverview(landing,facts.links);
  if(!overview)return;
  const visible=inspectTeeInstructions(page.html,page.finalUrl,c.name,"membership");
  if(visible.ambiguous || teeTimeDestinations(facts.links).length)return "NEEDS_RENDERED_REVIEW";
  if(publicMembershipOverview(landing,visible.links)!==overview)return;
  let conflict=false;
  const child=await readMembershipCalendar(landing,visible,c.name,read,()=>{conflict=true;})
    .catch(()=> "SOURCE_UNAVAILABLE" as const);
  if(child==="SOURCE_UNAVAILABLE")return child;
  if(conflict)return "NEEDS_RENDERED_REVIEW";
  if(!child)return;
  const info=inspectTeeInstructions(child.html,child.finalUrl,c.name,"membership");
  const hints=outdoorSourceHints({linkCandidates:info.links,visibleText:info.text,observedUrls:info.frames});
  return hints.reason==="CHECK_COURSE_IDENTITY" && hints.urls.length===1 &&
    hints.urls[0].startsWith("https://") && new URL(hints.urls[0]).origin!==landing.origin
    ? "CHECK_NEW_BOOKING_LINK" : "NEEDS_RENDERED_REVIEW";
}

export async function checkOutdoorSource(c:Venue,lookup:()=>Promise<boolean>,readers:SourceReaders={}) {
  const read=readers.read??readOfficialOutdoorPage;
  const portal=countyPortal(c);
  if(portal) {
    // A shared portal's status only describes this course when the current
    // named page still advertises it as the sole booking destination.
    const coursePage=countyCoursePage(c)!;
    const home=new URL(coursePage);
    let denied=false;
    try{
      const page=await read(home.href,home.href),facts=inspectPublicCalendarPage(page.html,page.finalUrl,c.name);
      if(!facts)return "NEEDS_RENDERED_REVIEW";
      if(![home.href,home.href+"/"].includes(page.finalUrl) || !facts.headings.length){
        readers.unavailable?.("county-identity");
        return "SOURCE_UNAVAILABLE";
      }
      const reason=await alternateSource(home.href,c.name,page.finalUrl,facts,read);
      if(reason==="CHECK_NEW_BOOKING_LINK")return reason;
      const stillLinked=facts.links.some(link=>link.url===portal&&/^(?:book |reserve |find |view )?(?:a |your |online )?tee times?$/iu.test(link.label));
      if(!stillLinked || reason!=="COUNTY_PORTAL"){
        if(reason==="SIGN_IN_LINK")return "SIGN_IN_LINK";
        if(reason==="RESERVATIONS_PAUSED")return "RECHECK_REOPENING";
        if(teeTimeDestinations(facts.links).length)return "NEEDS_RENDERED_REVIEW";
        return nextEvidence(facts.text,false);
      }
    }catch(error){
      // The legacy portal is independently reviewable. An official page
      // refusing the read cannot attest that it still links that portal.
      if(!(error instanceof OfficialSiteHttpError) || error.status!==403 || error.finalUrl!==home.href){
        readers.unavailable?.(error instanceof OfficialSiteHttpError && error.finalUrl!==home.href
          ?"county-destination":"county-page");
        return "SOURCE_UNAVAILABLE";
      }
      denied=true;
    }
    let status:number|null;
    try {
      const result=await (readers.countyRead??countyPortalSweep(readers.publicFetch))(!denied);
      if(result==="CHECK_NEW_BOOKING_LINK")return result;
      status=result;
      if(status===null) {
        // A soft error cannot renew the prior pair of HTTP responses.
        readers.unavailable?.("county-portal");
        return denied?"COUNTY_PAGE_DENIED":"COUNTY_PORTAL_UNAVAILABLE";
      }
    } catch {
      readers.unavailable?.("county-portal");
      return "COUNTY_PORTAL_UNAVAILABLE";
    }
    if(denied && (status===404 || status===200)) {
      if(status===404)readers.observe?.({kind:"countyProbe",url:portal,httpStatus:404,page:coursePage,
        pageStatus:403,reason:"COUNTY_PAGE_DENIED"});
      return "COUNTY_PAGE_DENIED";
    }
    if(status===404)readers.observe?.({kind:"portal",url:portal,httpStatus:404,reason:"COUNTY_BOOKING_404"});
    // The county shares one portal. A successful HTTP request is a change in
    // reachability only. It cannot identify either course or prove availability.
    if(status===200)readers.observe?.({kind:"reachablePortal",url:portal,httpStatus:200,reason:"VERIFY_REOPENED_COUNTY_PORTAL"});
    return status===404?"COUNTY_BOOKING_404":status===200?"VERIFY_REOPENED_COUNTY_PORTAL":"COUNTY_PORTAL_UNAVAILABLE";
  }
  if(!c.website) return await lookup()?"CHECK_MATCHING_VENUE":"NO_CORROBORATED_VENUE";
  const seasonalSource=balloonFiestaSource(c);
  const guide=publicPlayGuide(c);
  let url=new URL(seasonalSource??c.website);
  url.protocol="https:";
  let homePage:Awaited<ReturnType<NonNullable<SourceReaders["read"]>>>|undefined;
  if(c.website===associationHome && c.name==="Tucson Estates Golf Course" &&
      c.address==="2500 S Western Way Cir, Tucson, AZ 85713, USA") {
    const home=await (readers.read?read(associationHome,associationHome):readAssociationHome());
    if(home.finalUrl===associationNotice) {
      const info=inspectPublicCalendarPage(home.html,home.finalUrl,c.name);
      if(!info || !/\btucson estates\b/iu.test(info.text) || mentionsPublicPlay(info.text) ||
          teeTimeDestinations(info.links).length || info.frames.length ||
          !/\bproperty owners association\b/iu.test(info.text) || !/\bowner\/residents\b/iu.test(info.text))
        return "NEEDS_RENDERED_REVIEW";
      readers.observe?.({kind:"official",reason:"RESIDENT_ASSOCIATION",url:associationNotice});
      return "RESIDENT_ASSOCIATION";
    }
    if(home.finalUrl!==associationHome)return "SOURCE_UNAVAILABLE";
    homePage=home;
  }
  if(c.website==="https://firstteegreatercharlotte.org/" && c.address==="Pineville, NC 28134, USA") {
    const home=await read(url.href,url.href);
    if(home.finalUrl!==url.href)return "SOURCE_UNAVAILABLE";
    const info=inspectPublicCalendarPage(home.html,home.finalUrl,c.name);
    if(!info)return "NEEDS_RENDERED_REVIEW";
    const review=ratesReview(c,url,info,read);
    if(review)return review;
    if(teeTimeDestinations(info.links).length)
      return alternateSource(url.href,c.name,home.finalUrl,info,read);
    const calendar=await publicOverviewLead(c,home,info,read);
    if(calendar)return calendar;
    url=new URL("about-the-pine/",url);
  }
  const start=guide?await readPublicPlayStart(c,read):null;
  if(start && "reason" in start)return start.reason;
  const page=homePage??start?.page??await read(url.href,url.href);
  const seasonal=seasonalSource ? balloonFiestaReview(c,page,readers.now?.()??new Date()) : null;
  if(seasonalSource && !seasonal)
    return [seasonalSource,seasonalSource+"/"].includes(page.finalUrl)?"NO_CORROBORATED_VENUE":"SOURCE_UNAVAILABLE";
  if(seasonal?.kind==="closed") {
    readers.observe?.({kind:"official",reason:"RECHECK_REOPENING",url:page.finalUrl});
    return "RECHECK_REOPENING";
  }
  const landing=new URL(page.finalUrl);
  const instructions=teeTimeInstructions(landing)?inspectTeeInstructions(page.html,page.finalUrl,c.name):null;
  const scope=seasonal?.facts??instructions??inspectPage(page.html,page.finalUrl,c.name);
  const sameSite=landing.protocol==="https:" && !landing.port && !landing.username && !landing.password &&
    landing.hostname.replace(/^www\./,"")===url.hostname.replace(/^www\./,"");
  const named=c.name.toLowerCase().replace(/ golf (?:course|club)$/u,"").trim();
  const matches=named.length>=4 && scope.text.toLowerCase().includes(named);
  if(guide && !matches) return "NO_CORROBORATED_VENUE";
  const official=(reason:Extract<SourceEvidence,{kind:"official"}>["reason"],evidence=page.finalUrl,identity=matches)=>{
    if (sameSite && identity && new URL(evidence).origin===landing.origin)
      readers.observe?.({kind:"official",reason,url:evidence});
    return reason;
  };
  if(instructions) {
    if(!sameSite || !instructions.headings.length)return "NO_CORROBORATED_VENUE";
    if(instructions.ambiguous)return "NEEDS_RENDERED_REVIEW";
    if(outdoorSourceFacts({observedUrls:[],visibleText:instructions.text}).paused)return official("RECHECK_REOPENING");
  }
  if(sameSite && (driverSignIn.test(c.detectedBookingUrl??"") || signInNavigation(scope.links,landing.origin))) {
    const site=await inspectSignInSite(c,page,scope,read);
    if(site?.kind==="calendar" || site?.kind==="lead")return "CHECK_NEW_BOOKING_LINK";
    if(site?.kind==="login")return official("SIGN_IN_LINK",page.finalUrl,true);
    if(site?.kind==="review")return "NEEDS_RENDERED_REVIEW";
  }
  const facts=seasonal?.facts??instructions??inspectPublicCalendarPage(page.html,page.finalUrl,c.name,{raw:scope});
  if(!facts)return "NEEDS_RENDERED_REVIEW";
  const targets=facts.links.filter(l=>/^(?:book |reserve |find |view )?(?:a |your |online )?tee times?$/i.test(l.label));
  const login=targets.filter(l=>driverSignIn.test(l.url));
  if(login.length || driverSignIn.test(c.detectedBookingUrl??"")){
    // A rates page may expose a signed-out calendar beside an unchanged
    // login button. Inspect only the same-site public navigation and never
    // replace a saved booking URL or record the link as availability.
    const short=c.name.replace(/^(?:[A-Z]\.\s*){2,}/u,"").trim().toLowerCase();
    const known=login.length>0 && short!==c.name.toLowerCase() && short.length>=8 && facts.text.toLowerCase().includes(short) &&
      login.every(l=>l.url===c.detectedBookingUrl);
    if(!sameSite || (!facts.headings.length && !known && !matches))return "NO_CORROBORATED_VENUE";
    const destinations=teeTimeDestinations(facts.links);
    const initial={linkCandidates:facts.links,visibleText:facts.text,observedUrls:facts.frames,finalUrl:page.finalUrl};
    const direct=outdoorSourceHints(initial);
    if(destinations.length || direct.urls.length){
      if(!facts.headings.length && !known)return "NO_CORROBORATED_VENUE";
      const reason=await alternateSource(url.href,c.name,page.finalUrl,facts,read);
      return reason==="CHECK_NEW_BOOKING_LINK"?reason:"NEEDS_RENDERED_REVIEW";
    }
    if(login.length && login.length===targets.length)return official("SIGN_IN_LINK",page.finalUrl,matches || known);
  }
  // A second public provider can appear next to a phone button or a login.
  // Surface it to the normal identity verifier before renewing an old reason.
  if(sameSite) {
    const review=ratesReview(c,landing,facts,read);
    if(review)return review;
  }
  const links=outdoorSourceHints({linkCandidates:facts.links,visibleText:facts.text,observedUrls:facts.frames,finalUrl:page.finalUrl});
  // A skipped reader check can fall back to this page. Seeing the same
  // button again neither confirms access nor identifies a new destination.
  const saved=c.detectedBookingUrl;
  if(sameSite && saved && cpsTenantRoot.test(saved) && targets.some(l=>l.url===saved) &&
      links.urls.every(url=>url===saved) && teeTimeDestinations(facts.links).every(url=>url===saved) &&
      !competingCalendar(facts,saved))return "READER_UNCONFIRMED";
  if(sameSite && links.urls.some(link=>new URL(link).origin!==landing.origin))
    return alternateSource(url.href,c.name,page.finalUrl,facts,read);
  if(packageDirectory(facts.text)) {
    // A package site can add a named course page. A package booking or a
    // directory redirect is never a course calendar. Only follow one exact
    // same-site navigation tab, with a matching public course on both pages.
    const path=teeTimeDestinations(facts.links);
    const next=path.length===1 ? new URL(path[0]) : null;
    if(sameSite && next?.origin===landing.origin && next.href!==page.finalUrl &&
        !next.search && !next.hash && !next.username && !next.password &&
        /^\/(?:book-tee-times|golf-reservations)\/?$/iu.test(next.pathname) &&
        /\bgolf (?:course|club)$/iu.test(c.name) && facts.headings.length && advertisesPublicPlay(facts.text)) {
      const found=await findNamedReader(page.html,page.finalUrl,c.name,async(target,site)=>{
        if(target!==next.href || site!==page.finalUrl)throw Error("Unexpected course page");
        const child=await read(target,site);
        const visible=inspectTeeInstructions(child.html,child.finalUrl,c.name,"membership");
        if(child.finalUrl!==target || visible.ambiguous || !visible.headings.length ||
            packageDirectory(visible.text) || !advertisesPublicPlay(visible.text))
          throw Error("Unconfirmed course page");
        return child;
      }).catch(()=>null);
      return found?.family==="CPS"?"CHECK_NEW_BOOKING_LINK":"NEEDS_RENDERED_REVIEW";
    }
    return official("PACKAGE_DIRECTORY",page.finalUrl,true);
  }
  const online=targets.filter(l=>!l.url.startsWith("tel:"));
  if(targets.length && !online.length) {
    const calendar=sameSite && await publicOverviewLead(c,page,facts,read);
    if(calendar)return calendar;
    return official("PHONE");
  }
  if(sameSite && online.length===1 && new URL(online[0].url).origin===landing.origin &&
      teeTimeInstructions(new URL(online[0].url))) {
    const detail=await read(online[0].url,page.finalUrl);
    if(detail.finalUrl!==online[0].url)return "SOURCE_UNAVAILABLE";
    const info=inspectTeeInstructions(detail.html,detail.finalUrl,c.name);
    if(!facts.headings.length || !info.headings.length)return "NO_CORROBORATED_VENUE";
    if(info.ambiguous)return "NEEDS_RENDERED_REVIEW";
    const destinations=teeTimeDestinations(info.links);
    const hints=outdoorSourceHints({linkCandidates:info.links,visibleText:info.text,observedUrls:info.frames,finalUrl:detail.finalUrl});
    if(hints.reason==="RESERVATIONS_PAUSED")return official("RECHECK_REOPENING",detail.finalUrl,true);
    if(destinations.length || hints.urls.length) {
      const next=hints.urls.length===1 ? new URL(hints.urls[0]) : null;
      return next && next.origin!==landing.origin && next.protocol==="https:" &&
        destinations.length===1 && destinations[0]===next.href ? "CHECK_NEW_BOOKING_LINK" : "NEEDS_RENDERED_REVIEW";
    }
    if(hints.reason==="SIGN_IN_LINK")return "NEEDS_RENDERED_REVIEW";
    if(/please call .{0,30}to reserve/i.test(info.text)) return official("PHONE",detail.finalUrl);
  }
  const booking=facts.links.some(l=>/^(book|reserve|find|view)?\s*(a |your |online )?tee times?$/i.test(l.label) &&
    l.url.startsWith("https://") && l.url!==page.finalUrl);
  if(!booking && new URL(page.finalUrl).origin===url.origin) {
    const notice=identityNotice(c,facts.text);
    if(notice)return official(notice,page.finalUrl,true);
    if(/\b(?:putting course|putting green)\b/iu.test(facts.text) &&
        /\b(?:learning center|practice facility)\b/iu.test(facts.text) &&
        /\bdriving range\b/iu.test(facts.text)) {
      const calendar=await publicOverviewLead(c,page,facts,read);
      if(calendar)return calendar;
      const physical=/\b(?:9|18)[- ]hole\s+(?:(?:public|regulation|championship)\s+)?(?:golf\s+)?course\b/iu.test(facts.text);
      const publicPlay=/\b(?:open to (?:the )?public|public (?:play|golf course)|public welcome|daily[- ]fee|visitors? welcome)\b/iu.test(facts.text) ||
        /\bpublic\s+(?:9|18)[- ]hole\s+(?:golf\s+)?course\b/iu.test(facts.text);
      // Ranges and learning facilities can coexist with a playable course.
      // Contrary public-course evidence needs identity review, not a renewed
      // practice-only notice or an automatic public-access classification.
      if(physical && publicPlay)return "NEEDS_RENDERED_REVIEW";
      return official("PRACTICE_FACILITY",page.finalUrl,
        matches || (url.href==="https://firstteegreatercharlotte.org/about-the-pine/" && c.address==="Pineville, NC 28134, USA" && /pineville/iu.test(facts.text)));
    }
    if(/\bproperty owners association\b/iu.test(facts.text) &&
        /\bowner\/residents\b/iu.test(facts.text) && !mentionsPublicPlay(facts.text))return official("RESIDENT_ASSOCIATION");
    // Read, at most, the official site's single public membership overview.
    // Ignore member portals, application forms and third-party providers.
    const overview=publicMembershipOverview(landing,facts.links);
    if(overview) {
      const detail=await read(overview,page.finalUrl).catch(()=>null);
      if(detail && detail.finalUrl===overview) {
        const membership=inspectPublicCalendarPage(detail.html,detail.finalUrl,c.name);
        if(!membership)return "NEEDS_RENDERED_REVIEW";
        const hints=outdoorSourceHints({linkCandidates:membership.links,observedUrls:membership.frames,
          visibleText:membership.text,finalUrl:detail.finalUrl});
        if(membership.links.some(l=>/tee times?/iu.test(l.label)) || hints.urls.length) {
          // The membership overview already spent one official follow-up.
          // Permit at most one more public intermediate page, never a provider
          // or member portal. The ordinary verifier must rediscover any lead.
          let remaining=1;
          const reason=await alternateSource(url.href,c.name,detail.finalUrl,membership,(target,site)=>
            remaining-- > 0 ? read(target,site) : Promise.reject(Error("Membership navigation budget")));
          return reason==="CHECK_NEW_BOOKING_LINK"?reason:"NEEDS_RENDERED_REVIEW";
        }
        if(!membership.links.some(l=>/tee times?/iu.test(l.label)) &&
            identityNotice(c,membership.text) && identityNotice(c,membership.text+" "+facts.text))
          return official("PRIVATE_CLUB_NOTICE",detail.finalUrl,true);
      }
    }
  }
  const result=nextEvidence(facts.text,booking);
  if (result==="PHONE" || result==="WALK_IN" || result==="RECHECK_REOPENING") return official(result);
  return result;
}
