// Selection only. A worker must rediscover the link on the official site
// before it can propose a binding, and still needs independent proof.
import { outdoorSourceHints,validOutdoorSemanticKey } from "./outdoor-source-report";
import { cityWidgetId } from "../local-reader/omaha-profile";
// Match only the two spellings of the tee-times tab on the identical
// numbered sheet. Keep observed links for requests and durable evidence.
export const numberedTabPattern="^https://foreupsoftware[.]com/index[.]php/booking/[1-9][0-9]{0,8}/[1-9][0-9]{0,8}/?#/?teetimes$";
const numberedTab=new RegExp(numberedTabPattern);
export function alternateCalendarTab(url:string) {
  if (!numberedTab.test(url)) return undefined;
  return url.endsWith("#teetimes") ? url.replace("#teetimes","#/teetimes") : url.replace("#/teetimes","#teetimes");
}
export function calendarKey(url:string) {
  return numberedTab.test(url) ? url.replace("#/teetimes","#teetimes") : url;
}

export function outdoorEvidenceKey(report: {reason:string; urls:string[]}) {
  return JSON.stringify([report.reason, [...new Set(report.urls)].sort()]);
}

export function outdoorEvidenceObservation(
  report:{reason:string; urls:string[]},
  prior:{reason:string; urls:string[]; changedAt?:string|null}|undefined,
  checked:string,
) {
  const evidenceKey = outdoorEvidenceKey(report);
  const comparison=(row:typeof report)=>outdoorEvidenceKey({reason:row.reason,urls:row.urls.map(calendarKey)});
  return {evidenceKey, changedAt:prior && comparison(prior)!==comparison(report)
    ? checked : prior?.changedAt ?? null};
}

// Reports retain URLs without button text. WebTimes facility codes require
// the singular label used by its official button in the source parser.
export function validOutdoorReviewUrl(url:string,sourceWebsite?:string) {
  // The widget is an identity reference only. A database read of the current
  // signed city listing is required again before scheduling this lead.
  if(cityWidgetId(url)!==null) {
    if(!sourceWebsite || !URL.canParse(sourceWebsite))return false;
    const site=new URL(sourceWebsite);
    return ["http:","https:"].includes(site.protocol) && !site.port && !site.username && !site.password &&
      ["parks.omaha.gov","parks.cityofomaha.org"].includes(site.hostname);
  }
  const label = url.startsWith("https://book.cgsteetimes.com/asp/default.asp?") ? "Book a Tee Time" : "Book Tee Times";
  return outdoorSourceHints({observedUrls:[],linkCandidates:[{url,label}]}).urls.includes(url);
}

export function outdoorReviewLeads(input: unknown, now = Date.now()) {
  if (!Array.isArray(input) || input.length > 100) return [];
  const leads = [];
  const seen = new Set<string>();
  for (const r of input) {
    const checked = Date.parse(r?.checked);
    if (r?.version !== 4 || r.reason !== "CHECK_COURSE_IDENTITY" ||
        !Number.isFinite(checked) || checked > now || now - checked > 86400000 ||
        !/^c[a-z0-9]{20,32}$/.test(r.id) || seen.has(r.id) ||
        !Number.isSafeInteger(r.cycle) || typeof r.name !== "string" ||
        !Array.isArray(r.urls)) continue;
    const currentSource = r.navigationVersion===2 && typeof r.sourceWebsite==="string" &&
      URL.canParse(r.sourceWebsite) && r.evidenceKey===outdoorEvidenceKey(r);
    const urls = r.urls.filter((u:unknown) => typeof u === "string" &&
      ((currentSource && u.startsWith("https://") && validOutdoorReviewUrl(u,r.sourceWebsite)) ||
      /^https:\/\/(?:booking\.noteefy\.app\/e\/[0-9a-f-]{36}|[a-z0-9-]+\.cps\.golf\/|fox\.tenfore\.golf\/[a-z0-9-]+\/?|bookateetime\.teequest\.com\/course\/[1-9]\d{0,8}\/?|foreupsoftware\.com\/index\.php\/booking\/\d+(?:\/\d+)?(?:#teetimes)?|[a-z0-9-]+\.myvscloud\.com\/webtrac\/web\/search\.html\?module=(?:gr|GR)&secondarycode=\d{1,9}(?:&numberofholes=(?:9|18))?|golfwithaccess\.com\/course\/[a-z0-9-]+\/reserve-tee-time\?filterFacilities=[a-z0-9-]+(?:&filterFacilities=[a-z0-9-]+)*|app\.membersports\.com\/tee-times\/[1-9]\d{0,9}\/[1-9]\d{0,9}\/0\/[18]\/0)$/.test(u)));
    if (new Set(urls).size !== 1 || new Set(r.urls).size !== 1) continue;
    const url = urls[0];
    seen.add(r.id);
    const evidenceKey = outdoorEvidenceKey(r);
    const changed = Date.parse(r.changedAt);
    const observation = r.evidenceKey === evidenceKey
      ? {evidenceKey, changedAt:Number.isFinite(changed) && changed<=checked ? r.changedAt as string : null}
      : {};
    leads.push({id:String(r.id), name:String(r.name), cycle:Number(r.cycle), url:String(url), ...observation,
      ...(validOutdoorSemanticKey(r.semanticKey)?{semanticKey:r.semanticKey}:{}),
      ...(currentSource?{sourceWebsite:r.sourceWebsite as string}:{})});
  }
  return leads;
}
