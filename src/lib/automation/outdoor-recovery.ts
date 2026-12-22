type Course = { family:string; detectedBookingUrl:string|null; name:string };

export function readerCandidate(c:Course) {
  const link = c.detectedBookingUrl ?? "";
  return (c.family === "MEMBERSPORTS" &&
    /^https:\/\/app\.membersports\.com\/tee-times\/[1-9]\d{0,9}\/[1-9]\d{0,9}\/0\/[18]\/0$/.test(link)) ||
    (c.family === "CPS" && /^https:\/\/[a-z0-9-]+\.cps\.golf\/$/.test(link));
}

export function verifiedSheetIdentity(c:Course, url:string, value:unknown) {
  const result = value as Record<string,unknown>|null;
  if (!readerCandidate(c) || !result || result.status !== "AVAILABLE" ||
      result.pageUrl !== url || !Array.isArray(result.slots) || !result.slots.length) return false;
  if (c.family === "MEMBERSPORTS") {
    // This reader matches each card to the job's course, including shared sheets.
    return result.readerVersion === "membersports-rendered-v1" &&
      url.slice(0,-11) === c.detectedBookingUrl && /\/\d{4}-\d{2}-\d{2}$/.test(url);
  }
  const normalize = (s:string) => s.toLowerCase().replace(/\s+golf(?: course| club)?$/,"").trim();
  return result.readerVersion === "cps-rendered-v2" &&
    url === c.detectedBookingUrl+"onlineresweb/search-teetime" &&
    typeof result.pageTitle === "string" && normalize(result.pageTitle) === normalize(c.name);
}

export type Review = {id:string; reason:string; cycle:number; checked:string; version:number; urls:string[]};
type Item = Course & {id:string; cycle:number; website:string|null};
export type Attempt = { fingerprint:string; checked:number; outcome:string };

export function chooseOutdoorWork(courses:Item[], reports:Review[], prior:Record<string,Attempt>,
  build:string, now=Date.now()) {
  return courses.flatMap(c=>{
    const r=reports.find(x=>x.id===c.id && x.cycle===c.cycle && x.version===4);
    if (!r || !Array.isArray(r.urls) || !(Date.parse(r.checked)<=now &&
        Date.parse(r.checked)>now-86400000)) return [];
    const fingerprint=JSON.stringify([c.cycle,c.website,c.detectedBookingUrl,c.family,r.reason,r.urls,build]);
    const old=prior[c.id];
    if (old?.fingerprint===fingerprint && now-old.checked<86400000) return [];
    const rank=readerCandidate(c)?0:["NEEDS_RENDERED_REVIEW","CHECK_COURSE_IDENTITY"].includes(r.reason)?1:2;
    return [{...c,rank,fingerprint,last:old?.checked??0,reason:r.reason}];
  }).sort((a,b)=>a.rank-b.rank||a.last-b.last||a.id.localeCompare(b.id));
}
