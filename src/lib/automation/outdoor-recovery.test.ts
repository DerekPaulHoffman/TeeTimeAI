import { describe,expect,it } from "vitest";
import { chooseOutdoorWork,verifiedSheetIdentity } from "./outdoor-recovery";
import { publicCatalogLink, publicBookingRedirect, namedPublicCalendar } from "./outdoor-calendar-verification";
import { publicClubCaddieHeading } from "@/lib/adapters/clubcaddie";

const now=Date.parse("2026-12-22T12:00Z");
const course={id:"a",cycle:4,name:"Course",family:"MEMBERSPORTS",website:"https://site.test/",
  detectedBookingUrl:"https://app.membersports.com/tee-times/42/123/0/8/0"};
const rows=[course,...["b","c","d"].map(id=>({...course,id,family:"SOURCE_MISSING",detectedBookingUrl:null}))];
const reports=rows.map(({id,cycle},i)=>({id,cycle,version:4,urls:[],checked:new Date(now).toISOString(),
  reason:["NEEDS_RENDERED_REVIEW","CHECK_PHONE","CHECK_COURSE_IDENTITY","NEEDS_RENDERED_REVIEW"][i]}));
describe("outdoor recovery",()=>{
  it("requires a named official calendar and a matching public tenant before accepting a confirmed empty day",()=>{
    const c={...course,name:"Theodore Wirth Par 3 Golf Course",family:"CPS",detectedBookingUrl:"https://minneapolistwpar3.cps.golf/"};
    const url=c.detectedBookingUrl+"onlineresweb/search-teetime";
    const html='<h1>Theodore Wirth Par 3 Golf Club</h1><a href="'+c.detectedBookingUrl+'">Book a Tee Time</a>';
    expect(namedPublicCalendar(html,course.website,c.name,c.detectedBookingUrl)).toBe(true);
    expect(namedPublicCalendar(html.replace("Par 3","18"),course.website,c.name,c.detectedBookingUrl)).toBe(false);
    const result={readerVersion:"cps-rendered-v2",status:"NO_AVAILABILITY",slots:[],pageTitle:"Theodore Wirth Golf",pageUrl:url};
    expect(verifiedSheetIdentity(c,url,result)).toBe(true);
    expect(verifiedSheetIdentity(c,url,{...result,pageTitle:"Other Golf"})).toBe(false);
    expect(verifiedSheetIdentity(c,url,{...result,status:"READER_ERROR"})).toBe(false);
  });
  it("only follows the official tee-time route and requires an unambiguous name",()=>{
    const html='<a href="/resources/book-tee-time">Book a Tee Time</a>';
    expect(publicBookingRedirect(html,course.website)).toBe(course.website+"resources/book-tee-time");
    expect(publicBookingRedirect(html.replace("/resources","https://other.test/resources"),course.website)).toBeUndefined();
    expect(publicBookingRedirect(html.replace("Tee Time","Hitting Bay"),course.website)).toBeUndefined();
    const generic='<h1>Find your next round</h1>';
    const name='<div class="h4">Sailfish Sands Golf Course</div>';
    expect(publicClubCaddieHeading(generic+name)).toBe("Sailfish Sands Golf Course");
    expect(publicClubCaddieHeading(generic+name+'<div class="h4">Other</div>')).toBeNull();
    expect(publicClubCaddieHeading(generic)).toBeNull();
  });
  it("prioritizes dated reads and browser or calendar work and advances past unchanged failures",()=>{
    const first=chooseOutdoorWork(rows,reports,{},"25",now);
    expect(first.map(c=>c.id)).toEqual(["a","c","d","b"]);
    const prior={a:{checked:now,fingerprint:first[0].fingerprint,outcome:"no proof"}};
    expect(chooseOutdoorWork(rows,reports,prior,"25",now)[0].id).toBe("c");
    expect(chooseOutdoorWork(rows,reports,prior,"26",now)[0].id).toBe("a");
    expect(chooseOutdoorWork(rows,reports,prior,"26",now+86400000)).toEqual([]);
    expect(chooseOutdoorWork(rows,reports.map(r=>({...r,cycle:3})),{},"25",now)).toEqual([]);
  });
  it("requires the correct dated sheet, signed parser and openings",()=>{
    const url=course.detectedBookingUrl+"/2026-12-23";
    const result={status:"AVAILABLE",pageUrl:url,readerVersion:"membersports-rendered-v1",slots:[{}]};
    expect(verifiedSheetIdentity(course,url,result)).toBe(true);
    for(const change of [{pageUrl:url+"2"},{readerVersion:"other"},{slots:[]},{status:"READER_ERROR"}])
      expect(verifiedSheetIdentity(course,url,{...result,...change})).toBe(false);
    expect(verifiedSheetIdentity({...course,detectedBookingUrl:null},url,result)).toBe(false);
  });
  it("finds an official booking button, rejecting private links and multiple catalogs",()=>{
    const link='https://foreupsoftware.com/index.php/booking/19899#/login';
    const html='<a href="'+link+'">Book Online</a>';
    expect(publicCatalogLink(html,course.website)).toBe(link);
    expect(publicCatalogLink(html.replace("Book Online","Member Login"),course.website)).toBeUndefined();
    expect(publicCatalogLink(html+html.replace("19899","18299"),course.website)).toBeUndefined();
  });
});
