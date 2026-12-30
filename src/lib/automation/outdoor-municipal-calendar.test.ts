// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { getLocalReaderCourseKey, getLocalReaderJobUrl } from "@/lib/local-reader/course-key";
import { getRequiredLocalReaderCapability, readerSupportsCapability } from "@/lib/local-reader/capabilities";
import { validateLocalReaderResultForJob } from "@/lib/local-reader/contracts";
import { confirmMunicipalCalendar, municipalDeferralReason, municipalPreflight, readMunicipalSite } from "./outdoor-municipal-calendar";
import { chooseOutdoorWork, outdoorRetryDelay, readerCandidate, recordSourceReview, verifiedSheetIdentity } from "./outdoor-recovery";

const website = "https://www.example.org/";
const instructions = website+"227/Reserve-a-Tee-Time";
const tenant = "ctgreenwichweb.myvscloud.com";
const landing = "https://"+tenant+"/webtrac/web/search.html?module=GR&interfaceparameter=WebTrac_2&webscreendesign=";
const source = landing+"webtrac%20golf%20design%202&";
const member = landing+"vsi%20webtrac%20golf%20design&";
const course = { family:"WEBTRAC", name:"Griffith E Harris Golf Course", website,
  address:"1323 King St, Greenwich, CT 06831, USA", detectedBookingUrl:source };
const title = "Griffith E. Harris Golf Course in Greenwich, CT";
const footer = "<footer>1323 King Street Greenwich, CT 06831</footer>";
const home = "<title>"+title+" | Official Website</title><a href='/227/Reserve-a-Tee-Time'>Reserve a Tee Time Learn More</a>"+
  "<a href='/161/Reserve-a-Tee-Time'>Reserve a Tee Time</a>"+footer;
const page = "<title>Reserve a Tee Time | "+title+"</title><h1>Reserve a Tee Time</h1><a href='"+member+"'>Members</a>"+
  "<a href='"+source+"'>Non-Members</a>"+footer;
const read = (html = page, start = home, finalUrl = instructions) => vi.fn(async (url:string) =>
  url === website ? {html:start, finalUrl:url} : {html, finalUrl});

describe("A town with separate public and member searches", () => {
  const venue = {...course, id:"course", incidentId:"town", cycle:8, revision:261, updatedAt:new Date(100)};
  it("waits for the shared slot independently on each page and never repeats a failed request", async () => {
    const pause = vi.fn(async () => {});
    const claim = vi.fn().mockResolvedValueOnce({acquired:false})
      .mockResolvedValueOnce({acquired:true,value:{html:home,finalUrl:website}})
      .mockResolvedValueOnce({acquired:false})
      .mockResolvedValueOnce({acquired:true,value:{html:page,finalUrl:instructions}});
    expect(await municipalPreflight(venue,url=>readMunicipalSite(url,claim,pause))).toBeNull();
    expect(claim.mock.calls.map(([family])=>family)).toEqual(Array(4).fill("example.org"));
    expect(pause.mock.calls).toEqual([[500],[500]]);
    const denied=vi.fn().mockRejectedValue(new Error("Unavailable"));
    const unavailable=await municipalPreflight(venue,url=>readMunicipalSite(url,denied,pause));
    expect(municipalDeferralReason(unavailable,venue)).toBe("MUNICIPAL_SITE_UNAVAILABLE");
    expect(denied).toHaveBeenCalledTimes(1);
    const changed=await municipalPreflight(venue,read(page.replace(source,member)));
    expect(municipalDeferralReason(changed,venue)).toBe("MUNICIPAL_LINK_UNCONFIRMED");
  });

  it("revisits lost capacity on a later tick without reporting a changed link or trusting stale messages", async () => {
    const claim=vi.fn().mockResolvedValue({acquired:false});
    const pause=vi.fn(async () => {});
    const busy=await municipalPreflight(venue,url=>readMunicipalSite(url,claim,pause));
    expect(claim).toHaveBeenCalledTimes(5);
    expect(pause.mock.calls).toEqual([[500],[1000],[2000],[3000]]);
    expect(municipalDeferralReason(busy,venue)).toBe("MUNICIPAL_CAPACITY_BUSY");
    for(const change of [{courseId:"unrelated"},{incidentId:"old"},{cycle:7},{revision:260},{updated:99},
      {reason:"verified"},{type:"outdoor-check-stopped"},{searchId:"other"}])
      expect(municipalDeferralReason({...busy,...change},venue)).toBeNull();
    expect(municipalDeferralReason(busy,{...venue,family:"CPS"})).toBeNull();
    const reports=[{id:venue.id,cycle:8,checked:new Date(1000).toISOString(),reason:"NEEDS_RENDERED_REVIEW",version:4,urls:[source]}];
    const first=chooseOutdoorWork([venue],reports,{},"town",1000)[0];
    const attempt=recordSourceReview(undefined,first.fingerprint,busy!.reason,1000,false);
    const pick=(elapsed:number)=>chooseOutdoorWork([venue],reports,{course:attempt},"town",1000+elapsed);
    expect(pick(230000)).toHaveLength(0);
    expect(pick(600000)).toHaveLength(1);
    expect(outdoorRetryDelay({...attempt,unchangedAttempts:31})).toBe(3600000);
    expect(outdoorRetryDelay({...attempt,outcome:"MUNICIPAL_SITE_UNAVAILABLE"})).toBe(3600000);
    expect(outdoorRetryDelay({...attempt,outcome:"MUNICIPAL_LINK_UNCONFIRMED"})).toBeGreaterThanOrEqual(86400000);
  });

  it("requires the public link on the identified course's official instructions", async () => {
    const load = read();
    expect(await confirmMunicipalCalendar(course, load)).toBe(true);
    expect(load.mock.calls).toEqual([[website],[instructions]]);
    expect(await confirmMunicipalCalendar({...course, name:"Other Golf Course"}, read())).toBe(false);
    expect(await confirmMunicipalCalendar({...course, address:course.address.replace("1323","1333")}, read())).toBe(false);
    expect(await confirmMunicipalCalendar({...course, address:course.address.replace("Greenwich","Windsor")}, read())).toBe(false);
    expect(await confirmMunicipalCalendar(course, read(page, home, website))).toBe(false);
    expect(await confirmMunicipalCalendar(course, read(page, home.replace("/227/", "https://other.example/227/")))).toBe(false);
    expect(await confirmMunicipalCalendar(course, read(page, home+home.replaceAll("227","225")))).toBe(false);
    for (const changed of [page.replace(source,member),page.replace(member,source),page.replace("Non-Members","Members"),
      page.replace("<a href='"+source,"<a hidden href='"+source), page.replace("1323","1333"),
      page+"<a href='https://elsewhere.example/'>Non-Members</a>",page.replace("Non-Members","Book a Lesson")])
      expect(await confirmMunicipalCalendar(course,read(changed))).toBe(false);
  });

  it("retains both interface selectors through the server, signed job and receipt", () => {
    const key="webtrac:ctgreenwichweb.myvscloud.com";
    expect(readerCandidate(course)).toBe(true);
    expect(getLocalReaderCourseKey(source)).toBe(key);
    const bookingUrl=getLocalReaderJobUrl(key,"2026-12-31",2,source);
    const requiredCapability = getRequiredLocalReaderCapability(key,course.name,source);
    expect(requiredCapability).toEqual({key:"WEBTRAC_RENDERED",parserVersion:2});
    expect(getRequiredLocalReaderCapability(key,course.name,bookingUrl)).toEqual(requiredCapability);
    expect(readerSupportsCapability([{...requiredCapability,parserVersion:1}],requiredCapability.key,2)).toBe(false);
    expect(getLocalReaderCourseKey(bookingUrl)).toBe(key);
    expect(new URL(bookingUrl).searchParams.get("webscreendesign")).toBe("webtrac golf design 2");
    expect(getLocalReaderJobUrl(key,"2026-12-31",2,bookingUrl)).toBe(bookingUrl);
    expect(readerCandidate({...course,detectedBookingUrl:bookingUrl})).toBe(false);
    const job={id:"town-reader",courseName:course.name,courseKey:key,targetDate:"2026-12-31",players:2,
      bookingUrl,cardTextIncludes:[],requiredCapability,requestedAt:"2026-12-30T00:00:00.000Z",
      expiresAt:"2026-12-30T00:04:00.000Z"} as const;
    const input={...job,cardTextIncludes:[]};
    const result={jobId:job.id,courseKey:key as typeof key,observedAt:"2026-12-30T00:01:00.000Z",
      pageUrl:bookingUrl,pageTitle:"Non-Member Tee Time Search - Greenwich, CT",
      readerVersion:"webtrac-rendered-v2",slots:[],status:"NO_AVAILABILITY" as const};
    expect(()=>validateLocalReaderResultForJob(input,result)).not.toThrow();
    expect(verifiedSheetIdentity(course,bookingUrl,result)).toBe(true);
    expect(()=>validateLocalReaderResultForJob({...input,players:3},result)).toThrow();
    expect(()=>validateLocalReaderResultForJob({...input,requiredCapability:{...requiredCapability,parserVersion:1}},result)).toThrow();
    for (const changed of [{pageTitle:"Member Tee Time Search - Greenwich, CT"},
      {pageTitle:"Non-Member Tee Time Search - Windsor, CT"},{readerVersion:"webtrac-rendered-v1"},
      {pageUrl:getLocalReaderJobUrl(key,job.targetDate,2)}]) {
      expect(()=>validateLocalReaderResultForJob(input,{...result,...changed})).toThrow();
      expect(verifiedSheetIdentity(course,bookingUrl,{...result,...changed})).toBe(false);
    }
    for (const invalid of [member, source+"secondarycode=3&numberofholes=18",source+"interfaceparameter=WebTrac_2",
      source+"session=no",source.replace("GR","FR"),source.replace("WebTrac_2","WebTrac_1"),source.split("&webscreendesign")[0]]) {
      expect(getLocalReaderCourseKey(invalid)).toBeNull();
      expect(()=>getLocalReaderJobUrl(key,"2026-12-31",2,invalid)).toThrow();
    }
  });
});
