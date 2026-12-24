// @vitest-environment node
import {it,expect,vi} from "vitest";
import {outdoorSeasonNotice} from "./outdoor-season-notice";

const date=new Date("2026-12-24T15:00Z");
const home="https://example.test/";
const club={name:"Butter Brook Golf Club",website:home.replace("https:","http:"),address:"157 Carlisle Rd, Westford, MA 01886, USA",timeZone:"America/New_York",booking:"https://butterbrook.cps.golf/"};
const html='<title>Butter Brook Golf Club - Westford</title><h1>Butter Brook Golf Club</h1><p>157 Carlisle Road, Westford, MA 01886</p><a href="https://butterbrook.cps.golf/">Book Tee Time</a><p>The Golf Course and All Practice Facilites Are Now Closed</p><p>Thank you For a Great 2026 Season We Look Forward to Seeing you In the Spring</p>';
const give=(text:string)=>async(finalUrl:string)=>({html:text,finalUrl});
it("finds the current course closure despite a working booking link and does not guess next season",async()=>{
  const read=vi.fn(give(html));
  expect(await outdoorSeasonNotice(club,date,read)).toEqual({year:2026,url:home,signal:"COURSE_CLOSED"});
  expect(await outdoorSeasonNotice(club,new Date("2027-01-05"),read)).toBeTruthy();
  expect(await outdoorSeasonNotice(club,new Date("2027-10-17"),read)).toBeNull();
  expect(await outdoorSeasonNotice(club,new Date("2027-05-17"),read)).toBeNull();
  expect(read.mock.calls.map(x=>x[0])).toEqual([home,home,home]);
});
it.each(["Golf Course and All Practice Facilites","Book Tee Time","157 Carlisle","01886","2026 Season","butterbrook.cps.golf"])("rejects an uncorroborated notice without %s", async token=>{
  expect(await outdoorSeasonNotice(club,date,give(html.replace(token,"Other")))).toBeNull();
});
it("gives a reopening priority and ignores hidden script text",async()=>{
  expect(await outdoorSeasonNotice(club,date,give(html+"<p>Now open for play</p>"))).toBeNull();
  expect(await outdoorSeasonNotice(club,date,give(html.replace("<p>The Golf","<script>The Golf")+"</script>"))).toBeNull();
});
const fargo={name:"Rose Creek Golf Course",website:home+"rose-creek/",address:"1500 East Rose Creek Pkwy S, Fargo, ND 58104, USA",timeZone:"America/Chicago",booking:"https://foreupsoftware.com/index.php/booking/19957/3064#/teetimes"};
const main='<title>Rose Creek Golf Course - Fargo</title><p>1500 East Rose Creek Parkway S., Fargo N.D. 58104</p><a href="/news/">News &amp; Updates</a><a href="https://foreupsoftware.com/index.php/booking/a/19956/18#/teetimes">Book Tee Time</a>';
const index='<a href="/winter/">2026 Golf Course Closures</a>';
const content='<title>2026 Golf Course Closures - District</title>Closing Public Courses to prepare for the winter season. October 20 Prairiewood Public Course: Course: Closed October 18 Rose Creek Public Golf Course: Course: Closing Closing November 1 Driving Range: Closing October 1';
const pages=(article=content,news=index)=>vi.fn(async(finalUrl:string)=>({finalUrl,html:finalUrl===fargo.website?main:finalUrl===home+"news/"?news:article}));
it("uses the specific course and local day, distinguishes a proposed date, and never follows a shared calendar",async()=>{
  const read=pages();
  expect(await outdoorSeasonNotice(fargo,date,read)).toEqual({year:2026,url:home+"winter/",signal:"WINTER_SCHEDULE"});
  expect(read.mock.calls.map(x=>x[0])).toEqual([fargo.website,home+"news/",home+"winter/"]);
  expect(await outdoorSeasonNotice(fargo,new Date("2026-11-02T01:00Z"),pages())).toBeNull();
  expect(await outdoorSeasonNotice(fargo,date,pages(content.replace("Closing Closing","Closed")))).toMatchObject({signal:"COURSE_CLOSED"});
});
it.each(["South Rose Creek","Prairiewood","Rose Creek West"])("does not attribute %s to Rose Creek",async other=>{
  expect(await outdoorSeasonNotice(fargo,date,pages(content.replace("Rose Creek",other)))).toBeNull();
});
it("leaves conflicting or revised notices for the normal planner",async()=>{
  expect(await outdoorSeasonNotice(fargo,date,pages(content+" October 18 Rose Creek Public Golf Course: Course: Closed November 8"))).toBeNull();
  expect(await outdoorSeasonNotice(fargo,date,pages(content,index+'<a href="/opening/">2027 Facility Openings</a>'))).toBeNull();
  const foreign=pages(content,index.replace("/winter/","https://elsewhere.test/"));
  await expect(outdoorSeasonNotice(fargo,date,foreign)).rejects.toThrow("Outside official");
  expect(foreign).toHaveBeenCalledTimes(2);
});
