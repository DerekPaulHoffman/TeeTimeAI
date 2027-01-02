import { calendarAccessNotice, competingCalendar, courseRatesTab, dailyRatesTeeTimes, driverSignIn, inspectPage, inspectSignInPage, noteefyCalendarLink, publicNoteefyCalendar, teeItUpFacilityUrl, teeTimeDestinations } from "./outdoor-calendar-verification";
import { outdoorSourceHints, type SourceEvidence } from "./outdoor-source-report";
import { membersOnlyTeeTimeLabel } from "./browser-discovery";
import { readOfficialOutdoorPage } from "./search-monitoring-discovery";

type Site = { name:string; address:string|null; website:string|null; detectedBookingUrl?:string|null };
type Facts = ReturnType<typeof inspectPage>;
function calendarIdentity(link:Facts["links"][number]) {
  // Only the source parser can discard tracking parameters. Check each
  // button separately so a clean sibling cannot validate an unsafe query.
  if(link.url.startsWith("https://foreupsoftware.com/index.php/booking/") && link.url.includes("?")) {
    const [target]=outdoorSourceHints({observedUrls:[],linkCandidates:[link]}).urls;
    if(target && /^https:\/\/foreupsoftware\.com\/index\.php\/booking\/[1-9]\d{0,8}(?:\/[1-9]\d{0,8})?\/?(?:#\/?teetimes)?$/.test(target))
      return target;
  }
  return publicNoteefyCalendar(link.url)??link.url;
}
// Normalize only comparisons. Keep every original control, including any
// hidden competing calendar, and leave the source evidence untouched.
function calendarIdentities<T extends Facts>(page:T) {
  return {...page,links:page.links.map(link=>({...link,url:calendarIdentity(link)}))};
}
type Read = (url:string, home:string)=>Promise<{html:string; finalUrl:string}>;

type Candidate = Site & { family:string; timeZone:string; updatedAt:Date; loginReview:boolean };

// The rotation queries the current source again inside its write transaction.
// Never carry a successful read over a changed page, an old day or a new login.
export function currentSignInRead(original:Candidate, current:Candidate, at:Date|undefined, now:Date) {
  if(!at)return original.family!=="www.driverpos.io" && current.family!=="www.driverpos.io";
  return original.loginReview && current.loginReview && original.family===current.family &&
    original.detectedBookingUrl===current.detectedBookingUrl && original.website===current.website &&
    original.address===current.address && original.name===current.name && original.timeZone===current.timeZone &&
    +original.updatedAt===+current.updatedAt && at>=current.updatedAt && at<=now && +now-+at<=300000 &&
    (original.family==="SOURCE_MISSING" ? original.detectedBookingUrl===null :
      original.family==="www.driverpos.io" && driverSignIn.test(original.detectedBookingUrl??""));
}

function words(value:string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
}
function addressWords(value:string) {
  return words(value).replace(/\b(road|street|avenue|east|west|north|south)\b/g,
    part=>({road:"rd",street:"st",avenue:"ave",east:"e",west:"w",north:"n",south:"s"})[part]!);
}

// Some municipal sites put the course name in a smaller heading or omit
// initials. Only accept that heading with the same numbered street and city.
// The public provider must still independently match the full course record.
function namedPage(c:Site, facts:Facts, detail:boolean) {
  const [street,city]=c.address?.split(",").map(addressWords)??[];
  if(!street || !/^\d+ [a-z0-9 ]{4,}$/.test(street) || !city || city.length<3)return false;
  const full=words(c.name);
  const short=words(c.name.replace(/^(?:[A-Z]\.\s*){2,}/u,""));
  const stem=short.replace(/ golf (course|club)$/,"");
  if(stem.length<5 || stem===short)return false;
  const titles=facts.titles.map(text=>words(text).replace(/^welcome to (?:to )?(?:the )?/,""));
  const matches=(title:string)=>title===full || title===short || (detail && title===stem+" course details");
  if(!titles.some(matches) || titles.some(title=>/ golf (course|club)$/.test(title) && !matches(title) &&
    !title.endsWith("miniature golf course") && ![full,short].some(name=>title.endsWith("outing at "+name))))return false;
  if((" "+addressWords(facts.text)+" ").includes(" "+street+" "+city+" "))return "located";
  // Missing location differs from a contradictory numbered address. Only a
  // linked, independently located details page may complete this identity.
  // A layout can be the only number on the home page. Never use it as
  // location evidence, or discard a separate conflicting street number.
  const withoutLayout=facts.text.replace(/\b(?:9|18) hole (?:public )?golf course\b/gi," ");
  if(!detail && !/\b\d+ [a-z]/i.test(withoutLayout))
    return !c.detectedBookingUrl && facts.headings.length ? "hint" : "unlocated";
  return false;
}

const button=/^(?:(?:book|reserve|find|view|online) )?(?:a |your |public |online )?tee times?$|^check openings$|^golf reservations$/i;
const review={kind:"review"} as const;
// Only an exact same-site rates tab can use this shorter label. It is
// navigation, never sufficient evidence for a provider button.
const shortRatesTab=/^rates (?:and|&) (?:online )?tee times$/i;
function ratesTabUrl(url:string,origin:string) {
  if(url===origin+courseRatesTab)return true;
  const u=new URL(url);
  return url===origin+u.pathname && /^\/(?:daily-rates-and-)?tee-times\/?$/.test(u.pathname);
}

function ratesNavigation(links:Facts["links"],url:string) {
  const controls=links.filter(l=>l.url===url);
  return controls.length>0 && controls.every(l=>button.test(l.label) ||
    dailyRatesTeeTimes.test(l.label) || shortRatesTab.test(l.label) || /^(?:daily )?rates$/i.test(l.label));
}

// The initial parse also includes screen-reader notes and hidden navigation.
// Use that only to select the stricter review, never as booking evidence.
export function signInNavigation(links:Facts["links"],origin:string) {
  // A malformed Course Details tab alongside a public Noteefy button
  // must not fall through to the less restrictive single-page check.
  if(links.some(l=>/^course details$/i.test(l.label)) && noteefyCalendarLink(links))return true;
  return links.some(l=>(driverSignIn.test(l.url) && (button.test(l.label) || /\btee times?\b/i.test(l.label))) ||
    (l.url===origin+"/course-details/" && /\bcourse details\b/i.test(l.label)));
}

// Never request the sign-in destination. Inspect at most one details page
// from the course home and one public rates page linked by either page.
// A different login or competing calendar on any page vetoes replacement.
export async function inspectSignInSite(c:Site, page:{html:string;finalUrl:string}, scope:Facts, read:Read,
  onReview?:()=>void, observe?:(page:SourceEvidence)=>void) {
  const landing=page.finalUrl;
  if(!c.website || !c.address || !URL.canParse(c.website) || !URL.canParse(landing) ||
      (c.detectedBookingUrl && !driverSignIn.test(c.detectedBookingUrl)))return null;
  const site=new URL(c.website), root=new URL(landing);
  if(!c.detectedBookingUrl && !signInNavigation(scope.links,root.origin))return null;
  onReview?.();
  const home=inspectSignInPage(page.html,landing,c.name);
  const detailLinks=new Set(home.links.filter(l=>/^course details$/i.test(l.label)).map(l=>l.url));
  const details=detailLinks.size===1 && detailLinks.has(root.origin+"/course-details/");
  const driver=driverSignIn.test(c.detectedBookingUrl??"") || home.links.some(l=>driverSignIn.test(l.url) && button.test(l.label));
  if(detailLinks.size && !details)return review;
  const identity=namedPage(c,home,false);
  if(!["https:","http:"].includes(site.protocol) || root.protocol!=="https:" ||
      [site,root].some(url=>url.port || url.username || url.password || url.search || url.hash || url.pathname!=="/") ||
      site.hostname.replace(/^www\./,"")!==root.hostname.replace(/^www\./,"") || !identity)return review;
  if(identity==="unlocated" && !(details && driver))return review;

  const accounts=new Set<string>(c.detectedBookingUrl?[c.detectedBookingUrl]:[]);
  const candidates=new Set<string>();
  let loginButton=false;
  let rates:string|undefined;
  let requireRatesConfirmation=false;
  function inspect(original:ReturnType<typeof inspectSignInPage>, current:string) {
    if(original.ambiguous)return false;
    const evidence={visibleText:original.text,linkCandidates:original.links,observedUrls:original.frames};
    observe?.(evidence);
    const page=calendarIdentities(original);
    const hints=outdoorSourceHints(evidence);
    const providers=hints.urls.filter(url=>!ratesTabUrl(url,root.origin));
    if(hints.reason==="RESERVATIONS_PAUSED" || calendarAccessNotice(page.text) ||
        providers.length>1 || competingCalendar(page,providers[0]))return false;
    const targets=new Set([...teeTimeDestinations(page.links), ...hints.urls]);
    for(const link of page.links) {
      // Some municipal sites publish their rates on a tab of the named
      // details page. Never synthesize a tab or follow arbitrary queries.
      if(link.url===root.origin+courseRatesTab) {
        if(!details || !/^rates$/i.test(link.label))return false;
        targets.add(link.url);
      }
      if(shortRatesTab.test(link.label)) {
        if(!ratesTabUrl(link.url,root.origin))return false;
        targets.add(link.url);
      }
      if(teeItUpFacilityUrl.test(link.url) && (membersOnlyTeeTimeLabel(link.label) ||
          /\b(?:members? only|indoor|simulator|lessons?|outings?|tournaments?|cancel|waitlist|leagues?|gift cards?)\b/i.test(link.label)))return false;
      if(driverSignIn.test(link.url)) {
        accounts.add(link.url);
        if(button.test(link.label))loginButton=true;
      } else if(!link.url.startsWith("tel:") &&
         (button.test(link.label) || /^(?:book online|reserve online|book now)$/i.test(link.label))) targets.add(link.url);
    }
    // A rates page can repeat its own navigation beside the booking button.
    // Never follow a second rates URL or accept a frame as navigation.
    if(current===rates && ratesNavigation(page.links,current))targets.delete(current);
    if(accounts.size>1 || targets.size>2)return false;
    // A public button may appear next to a link to the course's own
    // rates page. That page must independently repeat the same button.
    if(current===rates && requireRatesConfirmation && targets.size!==1)return false;
    for(const url of targets) {
      const u=new URL(url);
      if(ratesTabUrl(url,root.origin)) {
        if((rates && url!==rates) || !ratesNavigation(page.links,url))return false;
        rates=url;
        if(targets.size===2)requireRatesConfirmation=true;
        continue;
      }
      if(u.protocol!=="https:" || u.origin===root.origin || !hints.urls.includes(url) ||
          !page.links.some(l=>l.url===url && (button.test(l.label) ||
            teeItUpFacilityUrl.test(url) && /^available tee times?$/i.test(l.label))))return false;
      candidates.add(url);
      if(candidates.size>1)return false;
    }
    return true;
  }
  async function inspectChild(url:string) {
    const child=await read(url,root.href);
    if(child.finalUrl!==url)return false;
    const facts=inspectSignInPage(child.html,child.finalUrl,c.name);
    return namedPage(c,facts,true)==="located" && inspect(facts,url);
  }
  if(!inspect(home,landing))return review;
  if(details && !await inspectChild(root.origin+"/course-details/"))return review;
  if(rates && !await inspectChild(rates))return review;
  const located=identity==="located" || (details && driver);
  if(candidates.size===1){
    const [url]=candidates;
    return located && teeItUpFacilityUrl.test(url) ? {kind:"calendar" as const,url} : {kind:"lead" as const,url};
  }
  if(candidates.size===0 && loginButton && located)return {kind:"login" as const};
  return review;
}

type DetailsCourse=Candidate & {incidentStatus:string;humanReviewReason:string|null};
export function eligiblePublicDetails(c:DetailsCourse) {
  const retained=c.family==="www.driverpos.io" && driverSignIn.test(c.detectedBookingUrl??"");
  return c.loginReview && (retained || (c.family==="SOURCE_MISSING" && c.detectedBookingUrl===null)) &&
    ((c.incidentStatus==="AUTO_INVESTIGATING" && c.humanReviewReason===null) ||
      (c.incidentStatus==="NEEDS_HUMAN" && (c.humanReviewReason==="AUTOMATION_STALLED" ||
        (retained && c.humanReviewReason==="SOURCE_UNVERIFIED"))));
}

// A Course Details tab alone can trigger the sign-in review. Only hand off
// a public calendar when both named, located pages independently
// advertise the same Noteefy link. Never follow the saved login. Even a
// hidden login in the current markup prevents replacing it.
export async function readDetailsNoteefy(c:DetailsCourse,read:Read,expectedSource?:string) {
  if(!eligiblePublicDetails(c) || !c.website || !URL.canParse(c.website))return null;
  const root=new URL(c.website);
  if(!["http:","https:"].includes(root.protocol) || root.href!==root.origin+"/")return null;
  root.protocol="https:";
  let source=root.href;
  const calendars:string[]=[];
  // Replay the original inspection against the caller's read cache or a
  // fresh pair before dispatch. Its exact lead is required in both cases.
  const report=await signInSourceReport(c,()=>{},async(url,site)=>{
    const child=calendars.length>0;
    const route=[source,source+"course-details/",new URL(source).origin+courseRatesTab][calendars.length];
    if(!route || site!==source || url!==route)
      throw Error("Unexpected details route");
    const page=await read(url,site);
    // The official homepage can normalize www. Both reads must then
    // agree on the same exact HTTPS root and its one details page.
    if(!child) {
      const bare=root.hostname.replace(/^www\./,"");
      if(!["https://"+bare+"/","https://www."+bare+"/"].includes(page.finalUrl) ||
          (expectedSource && page.finalUrl!==expectedSource))throw Error("Changed official root");
      source=page.finalUrl;
    } else if(page.finalUrl!==url)throw Error("Changed details route");
    const raw=calendarIdentities(inspectPage(page.html,page.finalUrl,c.name));
    const visible=calendarIdentities(inspectSignInPage(page.html,page.finalUrl,c.name));
    const target=noteefyCalendarLink(visible.links);
    if(!target || visible.ambiguous || namedPage(c,visible,child)!=="located" ||
        raw.frames.length || calendarAccessNotice(visible.text) || competingCalendar(raw,target) ||
        !visible.links.some(l=>l.url===target && /^book (?:a )?tee times?$/iu.test(l.label)) ||
        raw.links.some(l=>/\b(?:log|sign)[ -]?in\b/iu.test(l.label) ||
          /(?:^|[\/#])(?:sign[-_]?in|log[-_]?in|account)(?:[\/?#]|$)/iu.test(l.url) ||
          (l.url!==target && l.url.startsWith("https://booking.noteefy.app/"))) ||
        teeTimeDestinations(raw.links).some(value=>value!==target))throw Error("Unconfirmed public details");
    calendars.push(target);
    return page;
  }).catch(()=>null);
  return report?.reason==="CHECK_COURSE_IDENTITY" && report.urls.length===1 && calendars.length>=2 &&
    calendars.every(url=>url===report.urls[0]) ? {url:report.urls[0],source} : null;
}

// Use the same public navigation for the scheduled handoff as for verification.
// The report grants no write authority. A worker must rediscover the link.
export async function signInSourceReport(c:Site, observe:(page:SourceEvidence)=>void, read:Read=readOfficialOutdoorPage) {
  if(!c.website || !URL.canParse(c.website))return null;
  const url=new URL(c.website);
  if(!["https:","http:"].includes(url.protocol) || url.href!==url.origin+"/")return null;
  url.protocol="https:";
  const page=await read(url.href,url.href);
  const facts=inspectPage(page.html,page.finalUrl,c.name);
  const result=await inspectSignInSite(c,page,facts,read,undefined,observe);
  if(!result)return null;
  if(result.kind==="calendar" || result.kind==="lead")return {reason:"CHECK_COURSE_IDENTITY",urls:[result.url]};
  return {reason:result.kind==="login"?"SIGN_IN_LINK":"NEEDS_RENDERED_REVIEW",urls:[]};
}
