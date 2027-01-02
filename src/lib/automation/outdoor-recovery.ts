import {getLocalReaderCourseKey,getLocalReaderJobUrl,isPublicSheet,nonMemberTitleMatches,nonMemberWebTrac,publicSheets} from "../local-reader/course-key";
import {identityMessages, isDirectoryBarrier, sourceWatchPlan} from "./outdoor-watch";
import { independentOutdoorChecks, type OutdoorProofProbe } from "./outdoor-monitoring-proof";

// A new date-selection strategy earns one new verification, scoped to its
// exact calendar. Repeated failures keep the regular per-course cooldown.
export function openingCheckFingerprint(c:{cycle:number;url:string;incidentStatus:string},calendarVersion:string) {
  return JSON.stringify(["openings",c.cycle,c.url,calendarVersion,
    ...(c.url===publicSheets.meadows.url?["activityreg-date-v2"]:[]),
    ...(c.url===publicSheets.papillion.url?["public-sheet-v10"]:[]),
    ...(c.url===publicSheets.lakeside.url?["public-sheet-v9"]:[]),
    ...(c.incidentStatus==="NEEDS_HUMAN"?["stalled"]:[])]);
}

// An explicit access barrier is a reason to wait for the next daily review.
// Reserve the hourly recheck for incomplete readings and transient failures.
export function openingCheckRetryDelay(outcome:string) {
  // An old source review may have intercepted a dated calendar before a
  // request was made. Wait for the next scheduler pass, never the same sweep.
  if(outcome==="SOURCE_UNAVAILABLE")return 5*60000;
  return (["READER_UNCONFIRMED", "incomplete", "WORKER_FAILED"].includes(outcome) ? 1 : 24) * 3600000;
}

export function openingReaderBarrier(c:{family:string;name:string;url:string}) {
  return c.family==="PUBLIC_SHEET" || (c.family==="GOLFNOW" &&
    c.name===publicSheets.lakeside.name && c.url===publicSheets.lakeside.url);
}

// Only a selected, due opening check may go straight to the verifier. The
// verifier still reloads current eligibility before any search is created.
export function partitionOutdoorChecks<T extends {id:string;fingerprint:string}>(
  picks:readonly T[],due:readonly {id:string;fingerprint:string}[],confirming:boolean,
) {
  const direct:T[]=[],research:T[]=[];
  for(const row of picks) {
    if(!confirming && due.some(item=>item.id===row.id && item.fingerprint===row.fingerprint))direct.push(row);
    else research.push(row);
  }
  return {direct,research};
}

export function movedCityPage(c:{website:string|null;name:string}) {
  if(!/^[A-Za-z ]+ Golf Course$/.test(c.name)) return null;
  const slug=c.name.replaceAll(" ","-");
  if(c.website!=="http://nashville.gov/Parks-and-Recreation/Golf-Courses/"+slug+".aspx") return null;
  return "https://www.nashville.gov/departments/parks/golf-courses/"+slug.toLowerCase();
}

export function citySheet(c:{website:string|null;name:string;address:string|null},page:{html:string;finalUrl:string}) {
  if(movedCityPage(c)!==page.finalUrl || !page.html.includes("<title>"+c.name+" | Nashville.gov</title>")) return null;
  const address=/^(\d+ [A-Za-z ]+) St, Nashville, TN (\d{5}), USA$/.exec(c.address??"");
  if(!address || !page.html.includes(address[1]+" Street,Nashville,TN,"+address[2])) return null;
  const links=[...page.html.matchAll(/<a href="(https:\/\/www\.chronogolf\.com\/club\/[a-z0-9-]+)"[^>]*>Available Tee Times<\/a>/gi)];
  return links.length===1 && links[0][1]==="https://www.chronogolf.com/club/"+c.name.toLowerCase().replaceAll(" ","-")
    ?links[0][1]:null;
}

// Only the verifier spawned for this batch can identify its own search.
// Timestamps and the shared synthetic owner cannot distinguish overlapping runs.
export function scheduledOutdoorSearch(messages:readonly unknown[],exitCode:number|null) {
  if(exitCode!==0 || messages.length!==1) return null;
  const receipt=messages[0];
  if(!receipt || typeof receipt!=="object" || !("type" in receipt) ||
      receipt.type!=="outdoor-check-stopped" || !("searchId" in receipt)) return null;
  return typeof receipt.searchId==="string" && /^c[a-z0-9]{20,32}$/.test(receipt.searchId)
    ? receipt.searchId : null;
}

// Only called for the exact synthetic test we just created. A workflow can
// start before the API finishes attaching its run ID.
export function outdoorTestStarted(row:{
  status:string;checkStatus:string;scheduleVersion:number;workflowRunId:string|null;
  checkLeaseExpiresAt:Date|null;lastCheckedAt:Date|null;
}|null,now=Date.now()) {
  if(!row || row.status!=="ACTIVE" || row.scheduleVersion<1) return false;
  if(row.checkStatus==="CHECKING") return !!row.checkLeaseExpiresAt && +row.checkLeaseExpiresAt>now;
  if(row.checkStatus==="WAITING") return !!row.lastCheckedAt;
  return row.checkStatus==="QUEUED" && !!row.workflowRunId;
}

export function repeatOutdoorProof(observations:OutdoorProofProbe[],id:string) {
  const latest=observations.filter(p=>p.courseId===id)
    .sort((a,b)=>+b.observedAt-+a.observedAt).slice(0,2);
  return latest.length===2 && independentOutdoorChecks(latest[1],latest[0]);
}

export function reviewedSheet(c:{website:string|null;name:string;address?:string|null},urls:string[]) {
  if (!c.website || !URL.canParse(c.website)) return null;
  const host=new URL(c.website).hostname;
  for(const sheet of Object.values(publicSheets)) {
    // Papillion links to both Eagle Hills and Tara Hills. The city directory
    // /572/Book-a-Tee-Time identifies /363/Tee-Times as the Eagle Hills iframe.
    if(sheet===publicSheets.lakeside) {
      if(c.name===sheet.name && c.website==="https://www.greensatlakeside.apartments/custompage.aspx" &&
        c.address==="200 Village Lake Dr, Fayetteville, AR 72703, USA") return sheet.url;
      continue;
    }
    if(sheet===publicSheets.papillion) {
      if (c.name===sheet.name && c.website==="https://www.papillion.org/1088/Eagle-Tara-Golf-Courses" &&
          c.address==="501 Eagle Hills Dr, Papillion, NE 68133, USA") return sheet.url;
      continue;
    }
    if (sheet.site===host && sheet.name===c.name && urls.includes(sheet===publicSheets.trailhead?
      "https://www.libertylakewa.gov/502/Online-T-Times":sheet.url)) return sheet.url;
  }
  return null;
}

type Course = { family:string; detectedBookingUrl:string|null; name:string };

export function readerCandidate(c:Course) {
  const link = c.detectedBookingUrl ?? "";
  if (c.family==="WEBTRAC") return !!getLocalReaderCourseKey(link) &&
    nonMemberWebTrac(new URL(link)) && new URL(link).searchParams.size===3;
  if(c.family==="CHRONOGOLF") return link==="https://www.chronogolf.com/club/"+c.name.toLowerCase().replaceAll(" ","-") &&
    !!getLocalReaderCourseKey(link)?.startsWith("chronogolf:");
  if (c.family==="PUBLIC_SHEET") return Object.values(publicSheets).some(s=>s.url===link && s.name===c.name);
  if (c.family==="NOTEEFY") return getLocalReaderCourseKey(link)?.startsWith("noteefy:")===true;
  return (c.family==="TENFORE" && /^https:\/\/fox\.tenfore\.golf\/[a-z0-9][a-z0-9-]{0,127}$/.test(link)) ||
    (c.family === "MEMBERSPORTS" &&
    /^https:\/\/app\.membersports\.com\/tee-times\/[1-9]\d{0,9}\/[1-9]\d{0,9}\/0\/[18]\/0$/.test(link)) ||
    (c.family === "CPS" && /^https:\/\/[a-z0-9-]+\.cps\.golf\/$/.test(link));
}

export function verifiedSheetIdentity(c:Course, url:string, value:unknown) {
  const result = value as Record<string,unknown>|null;
  if (!readerCandidate(c) || !result || !Array.isArray(result.slots)) return false;
  const openings=result.status==="AVAILABLE" && result.slots.length>0;
  if (c.family==="WEBTRAC") {
    const key=getLocalReaderCourseKey(c.detectedBookingUrl);
    if (!key || !c.detectedBookingUrl || !URL.canParse(url)) return false;
    const date=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(new URL(url).searchParams.get("begindate")??"");
    return !!date && getLocalReaderJobUrl(key,date[3]+"-"+date[1]+"-"+date[2],2,c.detectedBookingUrl)===url &&
      result.readerVersion==="webtrac-rendered-v2" && result.pageUrl===url &&
      nonMemberTitleMatches(new URL(url),result.pageTitle) &&
      (openings || (result.status==="NO_AVAILABILITY" && !result.slots.length));
  }
  if(c.family==="CHRONOGOLF") return openings && result.readerVersion==="chronogolf-rendered-v1" &&
    result.pageTitle==="Book "+c.name+" Tee Times in Nashville, Tennessee" &&
    url.split("?")[0]===c.detectedBookingUrl && /\?date=\d{4}-\d{2}-\d{2}&step=teetimes$/.test(url) &&
    (result.pageUrl===url || result.pageUrl===url.replace("&step=teetimes",""));
  if(c.family==="PUBLIC_SHEET" && c.detectedBookingUrl===publicSheets.lakeside.url)
    return openings && getLocalReaderCourseKey(url)==="lakeside" && url.includes("#date=") &&
      result.pageUrl===url && result.pageTitle===c.name &&
      (result.readerVersion==="public-sheet-v5" || result.readerVersion==="public-sheet-v8" || result.readerVersion==="public-sheet-v9");
  if (c.family==="PUBLIC_SHEET") return isPublicSheet(getLocalReaderCourseKey(url)??"") &&
    c.detectedBookingUrl===url && result.pageUrl===url && result.pageTitle===c.name &&
    result.readerVersion===(getLocalReaderCourseKey(url)==="falcon"?"public-sheet-v1":
      getLocalReaderCourseKey(url)==="trailhead"?"public-sheet-v7":
      getLocalReaderCourseKey(url)==="meadows"?"public-sheet-v6":
      getLocalReaderCourseKey(url)==="papillion"?"public-sheet-v10":"public-sheet-v2") &&
    (openings || (result.status==="NO_AVAILABILITY" && !result.slots.length));
  if (c.family==="NOTEEFY") return (openings || (result.status==="NO_AVAILABILITY" && !result.slots.length)) &&
    result.pageTitle===c.name &&
    result.readerVersion==="noteefy-rendered-v1" && typeof result.pageUrl==="string" &&
    getLocalReaderCourseKey(result.pageUrl)===getLocalReaderCourseKey(c.detectedBookingUrl) &&
    url.slice(0,-16)===c.detectedBookingUrl && /\?date=\d{4}-\d{2}-\d{2}$/.test(url) &&
    result.pageUrl.endsWith(url.slice(-16));
  if (c.family==="TENFORE") return result.pageUrl===url && result.readerVersion==="tenfore-rendered-v5" &&
    url.slice(0,-16)===c.detectedBookingUrl && /\?date=\d{4}-\d{2}-\d{2}$/.test(url) &&
    (openings || (result.status==="NO_AVAILABILITY" && !result.slots.length));
  if (c.family === "MEMBERSPORTS") {
    // This reader matches each card to the job's course, including shared sheets.
    return openings && result.pageUrl===url && result.readerVersion === "membersports-rendered-v1" &&
      url.slice(0,-11) === c.detectedBookingUrl && /\/\d{4}-\d{2}-\d{2}$/.test(url);
  }
  const normalize = (s:string) => s.toLowerCase().replace(/\s+golf(?: course| club)?$/,"").trim();
  const sameName=typeof result.pageTitle==="string" && normalize(result.pageTitle)===normalize(c.name);
  const par3=typeof result.pageTitle==="string" && / par 3 golf course$/i.test(c.name) &&
    c.detectedBookingUrl!.split(".")[0].endsWith("par3") &&
    normalize(result.pageTitle)===normalize(c.name).replace(/ par 3$/,"");
  return (openings || (result.status==="NO_AVAILABILITY" && !result.slots.length)) &&
    result.readerVersion === "cps-rendered-v2" &&
    url === c.detectedBookingUrl+"onlineresweb/search-teetime" &&
    (result.pageUrl===url || result.pageUrl===url+"?TeeOffTimeMin=0&TeeOffTimeMax=23" ||
      result.pageUrl===url+"?TeeOffTimeMin=0&TeeOffTimeMax=23.999722222222225") &&
    (sameName||par3);
}

export type Review = {id:string; reason:string; cycle:number; checked:string; version:number; urls:string[];
  evidenceKey?:string; changedAt?:string|null; sourceWebsite?:string|null};
type Item = Course & {id:string; cycle:number; website:string|null;ct?:boolean;lateRead?:boolean;priority?:number;strategyVersion?:string};
export type Attempt = { fingerprint:string; checked:number; outcome:string; unchangedAttempts?:number;
  pendingCps?:import("./outdoor-source-repair").CpsTimeout;
  sourceReview?:1; recheckAt?:number; reviewRetryAt?:number; awaitingDirectoryAt?:number; cityRetry?:1 };

const deferredSources = new Set([...Object.keys(identityMessages),"SIGN_IN_LINK","CITY_BOOKING_PAUSED","RESERVATIONS_PAUSED",
  "RECHECK_REOPENING","COUNTY_BOOKING_404","COUNTY_PORTAL_UNAVAILABLE","SOURCE_UNAVAILABLE",
  "PHONE","WALK_IN","NO_VERIFIED_CALENDAR","NO_CORROBORATED_VENUE","LISTING_MISMATCH","DIRECTORY_UNAVAILABLE",
  "NO_DIRECTORY_MATCH","CHECK_CITY_REOPENING","COURSE_WITHOUT_VERIFIED_CALENDAR","VERIFY_PUBLIC_ACCESS","VERIFY_PLAYABLE_COURSE"]);

export const noteefyRecheckDelayMs=12*3600000;
export function outdoorRetryDelay(previous:Attempt|undefined) {
  if(previous?.outcome==="NOTEEFY_ACCESS_NOTICE")return noteefyRecheckDelayMs;
  // No request was possible. Give the next tick a chance without spinning
  // inside the current sweep. Sustained contention backs off to an hour.
  if(previous?.outcome==="MUNICIPAL_CAPACITY_BUSY" || previous?.outcome==="CLUB_CAPACITY_BUSY")
    return Math.min(60,5*2**Math.min(4,Math.max(0,(previous.unchangedAttempts??1)-1)))*60000;
  if(previous && ["MUNICIPAL_SITE_UNAVAILABLE","CLUB_SITE_UNAVAILABLE","CLUB_PROFILE_UNAVAILABLE",
    "CLUB_JOB_UNAVAILABLE","CLUB_READER_TIMEOUT"].includes(previous.outcome))
    return Math.min(24,2**Math.min(5,Math.max(0,(previous.unchangedAttempts??1)-1)))*3600000;
  if(previous?.outcome==="WORKER_FAILED") return 3600000;
  // A dropped directory job says nothing about a venue. Back off per
  // directory read, without imposing the week-long course review interval.
  if(previous?.outcome==="DIRECTORY_UNAVAILABLE")
    return Math.min(6,2**Math.min(3,Math.max(0,(previous.unchangedAttempts??1)-1)))*3600000;
  const directoryDenied=isDirectoryBarrier(previous?.outcome) || previous?.outcome==="COUNTY_PAGE_DENIED";
  const base=directoryDenied || ["COUNTY_BOOKING_404","VERIFY_REOPENED_COUNTY_PORTAL","COUNTY_PORTAL_UNAVAILABLE","SOURCE_UNAVAILABLE","READER_UNCONFIRMED","READER_ACCESS_CHALLENGE"]
    .includes(previous?.outcome??"")?21600000:86400000;
  const delay=deferredSources.has(previous?.outcome??"")
    ? Math.min(directoryDenied?86400000:7*86400000,
      base*2**Math.min(5,Math.max(0,(previous?.unchangedAttempts??1)-1))) : base;
  return previous?.recheckAt!==undefined && Number.isSafeInteger(previous.recheckAt)
    ? Math.max(0,Math.min(delay,previous.recheckAt-previous.checked)) : delay;
}

// Changes between two inaccessible pages are still not calendar proof.
// A city removing its pause, however, warrants a new investigation.
const reopeningSignals=new Set(["VERIFY_REOPENED_COUNTY_PORTAL","CHECK_CITY_REOPENING"]);
export function unchangedOutdoorSource(previous:Attempt|undefined, observation:string|undefined, currentFingerprint?:string) {
  if(previous?.outcome==="READER_ACCESS_CHALLENGE" || previous?.outcome==="EMAIL_VERIFICATION_REQUIRED") return false;
  if (!previous || !deferredSources.has(previous.outcome)) return false;
  // An idle sweep can notice a reopening but cannot run the verifier. Only
  // consume its handoff after a fresh read confirms the same change.
  if (observation && reopeningSignals.has(observation) && (previous.outcome!==observation ||
      (currentFingerprint && previous.fingerprint==="source-changed:"+currentFingerprint))) return false;
  return deferredSources.has(observation??"");
}

export function preferredSourceFinding(directory:string|undefined, site:string) {
  if (!directory) return site;
  if (directory==="DIRECTORY_UNAVAILABLE" || directory==="NO_DIRECTORY_MATCH") {
    return ["SOURCE_UNAVAILABLE","NO_VERIFIED_CALENDAR","READER_UNCONFIRMED"].includes(site) ? directory : site;
  }
  return directory;
}

export function changedOutdoorSource(previous:Attempt|undefined, report:Review|undefined) {
  if (!previous || !report) return false;
  if (Date.parse(report.changedAt??"")>previous.checked && Date.parse(report.changedAt!)<=Date.parse(report.checked)) return true;
  if (report.reason!=="CHECK_COURSE_IDENTITY") return false;
  try {
    const old=JSON.parse(reopeningSignals.has(previous.outcome)
      ?previous.fingerprint.replace(/^source-changed:/,""):previous.fingerprint);
    return old[4]!==report.reason || JSON.stringify([...new Set(old[5] as string[])].sort())!==
      JSON.stringify([...new Set(report.urls)].sort());
  } catch { return true; }
}

export function recordOutdoorAttempt(previous:Attempt|undefined, fingerprint:string, outcome:string, checked:number) {
  return {fingerprint,outcome,checked,unchangedAttempts:previous?.fingerprint===fingerprint && previous.outcome===outcome
    ? Math.min(32,(previous.unchangedAttempts??1)+1) : 1};
}

// Progress is sampled before source checks. During idle sweeps renew signed
// observations before the deadline, leaving time for several five-course groups.
// Browser barriers need a real dated Chrome check in the ordinary verifier.
export function sourceReviewDue(previous:Attempt,next:number,now:number) {
  if(previous.outcome==="EMAIL_VERIFICATION_REQUIRED" || previous.outcome==="READER_ACCESS_CHALLENGE" || (previous.reviewRetryAt??0)>now ||
      next<=now || previous.checked>now) return false;
  return previous.sourceReview!==1 || (next-now<=45*60000 && now-previous.checked>=3600000);
}

// Keep the original deadline and backoff on first confirmation of legacy
// watches. A subsequent successful observation can renew an expiring watch.
export function recordSourceReview(previous:Attempt|undefined, fingerprint:string, outcome:string, checked:number,
  confirming:boolean, reopenAt?:number):Attempt {
  const result:Attempt={...recordOutdoorAttempt(previous,fingerprint,outcome,checked)};
  if(confirming && previous?.fingerprint===fingerprint && previous.outcome===outcome && previous.sourceReview!==1) {
    result.unchangedAttempts=previous.unchangedAttempts??1;
    result.recheckAt=previous.checked+outdoorRetryDelay(previous);
  }
  if(confirming && (!reopeningSignals.has(outcome) || previous?.outcome!==outcome) &&
    ["CHECK_NEW_BOOKING_LINK","VERIFY_REOPENED_COUNTY_PORTAL","CHECK_CITY_REOPENING",
    "DIRECTORY_LINK_PENDING_VERIFICATION","MATCHING_OFFICIAL_WEBSITE"].includes(outcome)) {
    result.fingerprint="source-changed:"+fingerprint;
  }
  if(reopenAt && reopenAt>checked)result.recheckAt=Math.min(reopenAt,result.recheckAt??Infinity);
  return result;
}

export function pendingCpsAttempt(fingerprint:string, checked:number,
    pendingCps:NonNullable<Attempt["pendingCps"]>, refresh?:Attempt):Attempt {
  if(refresh?.sourceReview===1 && refresh.fingerprint===fingerprint && refresh.checked<pendingCps.since &&
      (refresh.outcome==="READER_ACCESS_CHALLENGE" || refresh.outcome==="EMAIL_VERIFICATION_REQUIRED")) {
    const deadline=refresh.checked+outdoorRetryDelay(refresh);
    if(checked<deadline)return {...refresh,reviewRetryAt:deadline,pendingCps};
  }
  // This marker permits a lookup of the original job only. It cannot
  // create a watch or advance the previous observation's expiry.
  return {fingerprint,checked,outcome:"READER_UNCONFIRMED",pendingCps};
}

export function sourceReviewResult(attempt:Attempt,saved:boolean,refresh?:Attempt):Attempt {
  // Preserve a still-valid receipt only through its original deadline on a
  // transient failure. Never mask a changed source or postpone a new lead.
  if(!saved && refresh?.sourceReview===1 && refresh.fingerprint===attempt.fingerprint &&
      (attempt.outcome===refresh.outcome || ["SOURCE_UNAVAILABLE","COUNTY_PORTAL_UNAVAILABLE","DIRECTORY_UNAVAILABLE"].includes(attempt.outcome)) &&
      attempt.checked<refresh.checked+outdoorRetryDelay(refresh)) {
    // A signed browser barrier gets one early attempt. Never keep opening
    // the same blocked page on every idle sweep if recording the read fails.
    if (refresh.outcome==="READER_ACCESS_CHALLENGE" || refresh.outcome==="EMAIL_VERIFICATION_REQUIRED")
      return {...refresh,reviewRetryAt:refresh.checked+outdoorRetryDelay(refresh)};
    return {...refresh,reviewRetryAt:attempt.checked+600000,
      ...(attempt.outcome==="DIRECTORY_UNAVAILABLE" ? {awaitingDirectoryAt:attempt.checked} : {})};
  }
  // Do not burn the entire source cooldown on a failed observation write.
  // The ordinary verifier always retains its own (possibly earlier) deadline.
  return saved ? {...attempt,sourceReview:1} : {...attempt,reviewRetryAt:attempt.checked+3600000};
}

// A newly supported official link is a reason to investigate sooner. Never
// use this hint as the booking URL or as proof that a course is monitored.
export function calendarLead(report:Review,now=Date.now()) {
  if (report.version!==4 || report.reason!=="CHECK_COURSE_IDENTITY" ||
      !Array.isArray(report.urls) || report.urls.length!==1 || !(Date.parse(report.checked)<=now &&
      Date.parse(report.checked)>now-86400000)) return null;
  // A second destination, even one without a shortcut, requires fresh
  // discovery on the official site before the verifier can choose a reader.
  const [url]=report.urls;
  if(typeof url!=="string")return null;
  return getLocalReaderCourseKey(url)?.startsWith("noteefy:") ||
    /^https:\/\/golfwithaccess\.com\/course\/[a-z0-9-]+\/reserve-tee-time\?filterFacilities=[a-z0-9-]+(?:&filterFacilities=[a-z0-9-]+)*$/.test(url)
    ? url : null;
}

type Snapshot={cycle:number;revision:number;incidentId:string;updatedAt:Date};
export function sameCalendarWrite(before:Snapshot & {url:string},after:Snapshot & {
  family:string;detectedBookingUrl:string|null;incidentStatus:string
}) {
  return after.family==="GOLF_WITH_ACCESS" && after.detectedBookingUrl===before.url &&
    after.incidentId===before.incidentId && +after.updatedAt===+before.updatedAt &&
    ((after.cycle===before.cycle && after.revision===before.revision) ||
      (after.incidentStatus==="AUTO_INVESTIGATING" && after.cycle===before.cycle+1 &&
       after.revision===before.revision+1));
}

function sourceFingerprint(c:Item,r:Review,build:string,signed:boolean) {
  return JSON.stringify([c.cycle,c.website,c.detectedBookingUrl,c.family,r.reason,[...new Set(r.urls)].sort(),
    c.strategyVersion??build,...(r.evidenceKey?[r.evidenceKey,r.changedAt??null]:[]),
    ...(signed?[c.family==="SOURCE_MISSING"?"signed-available-pair":"signed"]:[])]);
}

// The daily link scan and the dated source observation have separate clocks.
// A late scan is not evidence of a changed source. Compare its exact previous
// fingerprint only. Never return expired links, extend a watch or skip the
// independent database check of the observation and the incident revision.
export function watchDuringSourceRefresh(c:Item & {reason:string;incidentId:string;revision:number;
    incidentStatus:string;outdoor:string|null},report:Review|undefined,old:Attempt|undefined,build:string,now:number) {
  if(c.reason!=="RESEARCH_REQUIRED" || c.incidentStatus!=="NEEDS_HUMAN" || c.outdoor || c.lateRead ||
      old?.sourceReview!==1 || !report || report.id!==c.id || report.version!==4 || report.cycle!==c.cycle ||
      report.sourceWebsite!==c.website || !Array.isArray(report.urls))return null;
  const age=now-Date.parse(report.checked);
  // At most six scheduled refresh opportunities after the 24-hour cutoff.
  if(!(age>=24*3600000 && age<25*3600000) || old.fingerprint!==sourceFingerprint(c,report,build,false))return null;
  return sourceWatchPlan({courseId:c.id,incidentId:c.incidentId,revision:c.revision,cycle:c.cycle,
    checked:old.checked,reason:old.outcome,next:old.checked+outdoorRetryDelay(old)},now);
}

export function chooseOutdoorWork<T extends Item>(courses:T[], reports:Review[], prior:Record<string,Attempt>,
  build:string, now=Date.now(),
  onCooldown?:(id:string,attempt:Attempt,next:number)=>void) {
  return courses.flatMap(c=>{
    const r=reports.find(x=>x.id===c.id && x.cycle===c.cycle && x.version===4);
    if (!r || !Array.isArray(r.urls) || !(Date.parse(r.checked)<=now &&
        Date.parse(r.checked)>now-86400000)) return [];
    // Late signed reads only change priority. Fresh proof is still required.
    const lateRead=c.lateRead && (readerCandidate(c) ||
      (c.family==="SOURCE_MISSING" && !c.detectedBookingUrl && !!reviewedSheet(c,r.urls)));
    const fingerprint=sourceFingerprint(c,r,build,!!lateRead);
    const old=prior[c.id];
    const previousSigned=sourceFingerprint(c,r,build,true);
    const retry=outdoorRetryDelay(old);
    if ((old?.fingerprint===fingerprint || old?.fingerprint===previousSigned) &&
        old.checked<=now && now-old.checked<retry) {
      onCooldown?.(c.id,old,old.checked+retry);
      return [];
    }
    // Shared-site leads affect order only. Each course must independently
    // prove the official link and the dated page before it can be used.
    const calendar=c.website && courses.some(other=>other.website===c.website &&
      reports.some(report=>report.id===other.id && report.cycle===other.cycle &&
        report.urls?.some(u=>/^https:\/\/booking\.noteefy\.app\/e\//.test(u) ||
          (/\/tee-times\/?$/.test(u) && URL.canParse(u) && URL.canParse(c.website!) &&
           new URL(u).hostname===new URL(c.website!).hostname))));
    const rank=c.family==="SOURCE_MISSING" && !c.detectedBookingUrl && (movedCityPage(c) ||
      c.website==="https://www.papillion.org/1088/Eagle-Tara-Golf-Courses" && c.name===publicSheets.papillion.name)?-3:
      ((c.family==="SOURCE_MISSING" && !c.detectedBookingUrl) ||
      c.family==="GOLF_WITH_ACCESS") && calendarLead(r,now)?-2:
      c.family==="SOURCE_MISSING" && !c.detectedBookingUrl && r.reason==="CHECK_COURSE_IDENTITY" &&
        reviewedSheet(c,r.urls)?-1.5:
      calendar || lateRead || c.family==="NOTEEFY" || (c.family==="FOREUP" && c.detectedBookingUrl)?-1:
      readerCandidate(c)?0:["NEEDS_RENDERED_REVIEW","CHECK_COURSE_IDENTITY"].includes(r.reason)?1:2;
    return [{...c,rank:lateRead && c.family==="SOURCE_MISSING"?-9:c.priority??rank,fingerprint,last:old?.checked??0,reason:r.reason}];
  }).sort((a,b)=>Number(!!b.ct)-Number(!!a.ct)||a.rank-b.rank||a.last-b.last||a.id.localeCompare(b.id));
}

// These are observations for the operator, never technical dispositions.
// A changed source can still trigger an independent automatic review.
export function outdoorFinding(outcome:string) {
  if(outcome==="PLACE_IDENTITY_CHANGED")return {
    latestMessage:"The current place listing no longer matches the saved course.",
    nextAction:"The responder will recheck the course identity before using a new website or calendar.",
  };
  const notes: Record<string,string> = {
    ...identityMessages,
    CITY_BOOKING_PAUSED: "The city has paused online reservations.",
    COUNTY_BOOKING_404: "The county booking portal returned a missing page.",
    SIGN_IN_LINK: "The booking link leads to sign-in. No public calendar was verified.",
    PHONE: "The course directs golfers to call for tee times.",
    WALK_IN: "The course describes walk-in play.",
    RECHECK_REOPENING: "The course reports a closure or reservation pause.",
    LISTING_MISMATCH: "The listing does not identify an individual golf calendar.",
    VERIFY_PUBLIC_ACCESS: "Public access still needs confirmation.",
    VERIFY_PLAYABLE_COURSE: "The site does not confirm an individual playable golf course.",
    CHECK_COURSE_IDENTITY: "A possible calendar still needs an exact course match.",
    NEEDS_RENDERED_REVIEW: "The public site needs a browser check for a dated calendar.",
    NO_CORROBORATED_VENUE: "The course identity could not be verified.",
    COURSE_WITHOUT_VERIFIED_CALENDAR: "The course was found without a verified public calendar.",
    NO_DIRECTORY_MATCH: "The public directory did not show a matching course calendar.",
    READER_UNCONFIRMED: "The browser did not return a verified public schedule.",
    NO_VERIFIED_CALENDAR: "No public calendar was verified.",
    CHECK_NEW_BOOKING_LINK: "The site advertises a booking link that needs verification.",
  };
  if (!Object.hasOwn(notes,outcome)) return;
  return {latestMessage:notes[outcome], nextAction:
    "The responder will check the official source again and verify any new public calendar before resuming monitoring."};
}

// Never repeatedly pair a failed item with its original batch. While its
// cooldown runs the next independent candidates retain the usual capacity.
export function isolateOutdoorFailures<T extends {id:string}>(items:T[], prior:Record<string,Attempt>) {
  const failed=(c:T)=>prior[c.id]?.outcome==="WORKER_FAILED";
  return items.length && failed(items[0]) ? items.slice(0,1) : items.filter(c=>!failed(c));
}

// Chrome leases one CPS calendar at a time. Preserve the two-worker limit
// without spending a second CPS course's polling window behind the first.
export function outdoorVerificationGroups<T extends {courseId:string}>(items:T[],cps:ReadonlySet<string>) {
  const queue=[...items], groups:T[][]=[];
  while(queue.length) {
    const first=queue.shift()!;
    const index=queue.findIndex(item=>!cps.has(first.courseId) || !cps.has(item.courseId));
    groups.push(index<0 ? [first] : [first,...queue.splice(index,1)]);
  }
  return groups;
}
