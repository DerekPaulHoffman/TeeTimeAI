import { describe,expect,it } from "vitest";
import { chooseOutdoorWork,verifiedSheetIdentity } from "./outdoor-recovery";
import { publicCatalogLink } from "./outdoor-calendar-verification";

const now=Date.parse("2026-12-22T12:00Z");
const course={id:"a",cycle:4,name:"Course",family:"MEMBERSPORTS",website:"https://site.test/",
  detectedBookingUrl:"https://app.membersports.com/tee-times/42/123/0/8/0"};
const rows=[course,...["b","c","d"].map(id=>({...course,id,family:"SOURCE_MISSING",detectedBookingUrl:null}))];
const reports=rows.map(({id,cycle},i)=>({id,cycle,version:4,urls:[],checked:new Date(now).toISOString(),
  reason:["NEEDS_RENDERED_REVIEW","CHECK_PHONE","CHECK_COURSE_IDENTITY","NEEDS_RENDERED_REVIEW"][i]}));
describe("outdoor recovery",()=>{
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
