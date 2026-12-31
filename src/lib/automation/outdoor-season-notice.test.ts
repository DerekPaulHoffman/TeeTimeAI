// @vitest-environment node
import {it,expect,vi} from "vitest";
import {outdoorSeasonNotice} from "./outdoor-season-notice";
import {readScheduledRevalidationSite} from "./outdoor-scheduled-site";
import {checkOutdoorSeasons,currentOutdoorSeasonReviews,deferredOutdoorImplementations} from "./outdoor-season-review";

const date=new Date("2026-12-24T15:00Z");
const city={name:"Little Spring Golf Course",website:"https://municipal.example/little-spring/",
  address:"17 E Main Rd, Rock Creek, CT 06701, USA",timeZone:"America/New_York",
  booking:"https://foreupsoftware.com/index.php/booking/23456/1234#/teetimes"};
const street="<p>Address: 17 East Main Road Rock Creek, CT 06701</p>";
const menu='<a href="'+city.booking+'">Tee Times</a><a href="spring-rates/">Rates</a>';
const landing=menu+"<h1>"+city.name+'</h1><a href="'+city.booking.replace("#/","#")+'">Book a Tee Time</a>'+street;
const rates=menu+"<h2>City of Rock Creek Municipal Golf Courses</h2><p>Season passes are valid from the course opening date to December 15th.</p>"+
  "<p>Both golf courses will close for the season on December 15th.</p>"+street;
const rateUrl=city.website+"spring-rates/";
const municipal=(detail=rates,first=landing)=>vi.fn(async(finalUrl:string)=>{
  if(![city.website,rateUrl].includes(finalUrl))throw Error("unexpected read");
  return {finalUrl,html:finalUrl===city.website?first:detail};
});
it("reclaims a missed slot independently for the main page and the rates page",async()=>{
  const pause=vi.fn(async()=>{});
  const claim=vi.fn().mockResolvedValueOnce({acquired:false})
    .mockResolvedValueOnce({acquired:true,value:{html:landing,finalUrl:city.website}})
    .mockResolvedValueOnce({acquired:false})
    .mockResolvedValueOnce({acquired:true,value:{html:rates,finalUrl:rateUrl}});
  const result=await outdoorSeasonNotice(city,date,url=>readScheduledRevalidationSite(url,claim,pause));
  expect(result).toEqual({signal:"WINTER_SCHEDULE",year:2026,url:rateUrl,ratesDay:15});
  expect(pause.mock.calls).toEqual([[500],[500]]);
  expect(claim.mock.calls.map(([key])=>key)).toEqual(Array(4).fill("municipal.example"));
});

it("keeps capacity separate from failed requests and lets the next venue and tick proceed",async()=>{
  vi.useFakeTimers();
  vi.setSystemTime(date);
  try{
    const runtime="a".repeat(40);
    const row={...city,incident:"i",cycle:2,revision:4,updated:new Date(+date-30000),runtime};
    const courses=[{...row,id:"first"},{...row,id:"second",incident:"j",website:"https://other.example/"}];
    const createMany=vi.fn().mockResolvedValue({count:1});
    const db={$queryRaw:async()=>courses.map(v=>{
      const record=createMany.mock.calls.map(([write])=>write.data[0]).reverse().find(x=>x.audit.courseId===v.id);
      return record?{...v,audit:record.audit,outcome:record.outcome,prior:record.completedAt}:v;
    }),automationRun:{createMany}} as unknown as Parameters<typeof checkOutdoorSeasons>[0];
    const pause=vi.fn(async()=>{});
    const blocked=vi.fn().mockResolvedValue({acquired:false});
    const denied=vi.fn().mockRejectedValue(Error("Official page unavailable"));
    const inspect=vi.fn((c:typeof city,at:Date)=>outdoorSeasonNotice(c,at,url=>
      readScheduledRevalidationSite(url,c.website===city.website?blocked:denied,pause)));
    const run=()=>checkOutdoorSeasons(db,runtime,()=>true,inspect);
    await run();
    expect(blocked).toHaveBeenCalledTimes(5);
    expect(pause.mock.calls).toEqual([[500],[1000],[2000],[3000]]);
    expect(denied).toHaveBeenCalledTimes(1);
    const rows=createMany.mock.calls.map(([write])=>write.data[0]);
    expect(rows).toMatchObject([
      {outcome:"CAPACITY_BUSY",audit:{courseId:"first",signal:"CAPACITY_BUSY",next:+date+300000,url:null}},
      {outcome:"UNREAD",audit:{courseId:"second",signal:"UNREAD",next:+date+1200000,url:null}},
    ]);
    expect(await currentOutdoorSeasonReviews(db,["first","second"],date)).toEqual(new Map());
    expect(await deferredOutdoorImplementations(db,["first","second"],date)).toEqual(new Set());
    await run();
    expect(inspect).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date(+date+600000));
    blocked.mockResolvedValueOnce({acquired:true,value:{html:landing,finalUrl:city.website}})
      .mockResolvedValueOnce({acquired:true,value:{html:rates,finalUrl:rateUrl}});
    await run();
    expect(inspect).toHaveBeenCalledTimes(3);
    expect(denied).toHaveBeenCalledTimes(1);
    const watches=await currentOutdoorSeasonReviews(db,["first","second"],new Date());
    expect([...watches.keys()]).toEqual(["first"]);
    expect(watches.get("first")?.signal).toBe("WINTER_SCHEDULE");
    expect(await deferredOutdoorImplementations(db,["first"],new Date())).toEqual(new Set());
  }finally{vi.useRealTimers()}
});

it("uses linked municipal rates only as a winter schedule after the local closing date",async()=>{
  const load=municipal();
  const expected={signal:"WINTER_SCHEDULE",year:2026,url:rateUrl,ratesDay:15};
  expect(await outdoorSeasonNotice(city,date,load)).toEqual(expected);
  expect(load.mock.calls.map(call=>call[0])).toEqual([city.website,rateUrl]);
  expect(await outdoorSeasonNotice(city,new Date("2026-12-16T04:59Z"),municipal())).toBeNull();
  expect(await outdoorSeasonNotice(city,new Date("2026-12-16T05:00Z"),municipal())).toEqual(expected);
  expect(await outdoorSeasonNotice(city,new Date("2027-01-04"),municipal())).toEqual(expected);
  expect(await outdoorSeasonNotice(city,new Date("2027-03-03"),municipal())).toBeNull();
});
it("does not read a sibling, hidden, conflicting or foreign rates link",async()=>{
  for(const html of [landing.replace("spring-rates/","../another/rates/"),
    landing.replace("spring-rates/","https://other.example/rates/"),
    landing.replace('href="spring-rates/', 'hidden href="spring-rates/'),
    landing+'<a href="rates/">Rates</a>',landing.replace("1234#","9876#"),
    landing.replace("17 East","18 East"),landing.replace(city.name,"Other Golf Course"),
    landing+"<p>Now open for golf</p>"]){
    const load=municipal(rates,html);
    expect(await outdoorSeasonNotice(city,date,load)).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  }
});
it("requires a current matching schedule, street and public calendar on the rates page",async()=>{
  for(const html of [rates.replace("Both golf courses","The golf shop"),rates.replace("Both golf courses","Season passes"),
    rates.replace("to December 15th","to December 31st"),rates.replace("on December 15th","on December 15th, 2024"),
    rates.replace("City of Rock Creek","City of Another Town"),rates.replace("17 East","19 East"),
    rates.replace("<p>Both","<p hidden>Both"),rates.replace("1234#","2222#"),
    rates+"<p>Course reopens this week</p>",rates+"<p>Winter tee times available</p>",
    rates+"<p>Both courses will close December 22nd.</p>",rates+"<h3>2025 Season</h3>"]){
    expect(await outdoorSeasonNotice(city,date,municipal(html))).toBeNull();
  }
});
it.each(["Both courses are open for play","Open daily","Tee times are available","Rates for 2024"])(
  "rejects the annual notice when either page says %s",async text=>{
    const extra="<p>"+text+"</p>";
    expect(await outdoorSeasonNotice(city,date,municipal(rates+extra))).toBeNull();
    expect(await outdoorSeasonNotice(city,date,municipal(rates,landing+extra))).toBeNull();
  });
it("checks a new rates source once, preserving unread backoff, watch expiry and incident ownership",async()=>{
  vi.useFakeTimers();
  vi.setSystemTime(date);
  try{
    const prior=new Date(+date-60000);
    const venue={...city,id:"course",incident:"incident",cycle:1,revision:2,updated:new Date(+prior-600000),
      prior,outcome:"UNCONFIRMED",runtime:"a".repeat(40)};
    const audit={courseId:venue.id,incident:venue.incident,cycle:1,revision:2,updated:venue.updated.toISOString(),
      checked:+prior,next:+prior+6*3600000,signal:"UNCONFIRMED",year:null,url:null};
    const rows=[{...venue,audit},
      {...venue,id:"busy",outcome:"UNREAD",audit:{...audit,courseId:"busy",signal:"UNREAD",next:+prior+1200000}},
      {...venue,id:"other",website:"https://other.example/",audit:{...audit,courseId:"other"}}];
    const createMany=vi.fn().mockResolvedValue({count:1});
    const db={$queryRaw:async()=>rows,automationRun:{createMany}} as unknown as Parameters<typeof checkOutdoorSeasons>[0];
    const inspect=vi.fn(async()=>outdoorSeasonNotice(city,date,municipal()));
    const run=()=>checkOutdoorSeasons(db,venue.runtime,()=>true,inspect);
    await run();
    expect(inspect).toHaveBeenCalledTimes(1);
    const [record]=createMany.mock.calls[0][0].data;
    expect(record).toMatchObject({outcome:"WINTER_SCHEDULE",audit:{courseId:"course",municipalRates:true,next:+date+4*3600000}});
    rows[0]={...venue,audit:record.audit,prior:record.completedAt,outcome:record.outcome};
    await run();
    expect(inspect).toHaveBeenCalledTimes(1);
    const watch=(at=date)=>currentOutdoorSeasonReviews(db,["course"],at);
    expect((await watch()).get("course")?.signal).toBe("WINTER_SCHEDULE");
    expect(await deferredOutdoorImplementations(db,["course"],date)).toEqual(new Set());
    expect((await watch(new Date(+date+4*3600000))).size).toBe(0);
    rows[0].revision++;
    expect((await watch()).size).toBe(0);
    const end=new Date("2027-03-01T04:00Z");
    const saved={...record.audit,checked:+end,next:+end+4*3600000};
    rows[0]={...venue,audit:saved,prior:end,outcome:record.outcome};
    expect((await watch(end)).size).toBe(1);
    expect((await watch(new Date("2027-03-01T05:00Z"))).size).toBe(0);
    for(const changes of [{ratesDay:undefined},{year:2025},{url:city.website+"../sibling/rates/"}]){
      rows[0].audit={...saved,...changes};
      expect((await watch(end)).size).toBe(0);
    }
    rows[0]={...venue,audit:{...audit,...{municipalRates:true}}};
    await run();
    expect(inspect).toHaveBeenCalledTimes(1);
  }finally{vi.useRealTimers()}
});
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
