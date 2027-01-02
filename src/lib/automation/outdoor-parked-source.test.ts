import {expect,it,vi} from "vitest";
import {checkParkedSources,dueParkedSources,observeParkedSource,parkedCalendarLink,parkedProviderSignal,
  reserveParkedSourceSlot} from "./outdoor-parked-source";

vi.mock("./provider-request-lease",()=>({tryScheduledRevalidationRead:vi.fn(async()=>({acquired:false}))}));

const course={website:"https://toddybrookgolf.com/",name:"Toddy Brook Golf Course",booking:"https://foreupsoftware.com/index.php/booking/21389/7505#/teetimes"};
const next="https://www.chronogolf.com/club/toddy-brook-golf-course-maine";
const home='<h1>'+course.name+'</h1><a href="'+next+'">Book a Tee Time</a>';
const publicPage={status:200,accessBarrier:undefined};
const club={name:course.name,website:course.website,slug:"toddy-brook-golf-course-maine",
  active:true,state:"published",features:{onlineBookingEnabled:false}};
function page(value:unknown) {
  return '<script id="__NEXT_DATA__" type="application/json">'+JSON.stringify({props:{pageProps:{club:value}}})+
    '</script><p>Contact the course directly</p>';
}
it("discovers a changed provider on the named official website and distinguishes paused from reopened",async()=>{
  const read=vi.fn(async(url:string)=>({...publicPage,html:url===course.website?home:page(club),finalUrl:url}));
  expect(await observeParkedSource(course,read)).toEqual({url:next,signal:"PROVIDER_BOOKING_PAUSED"});
  expect(read.mock.calls.map(c=>c[0])).toEqual([course.website,next]);
  expect(parkedProviderSignal(course,next,page({...club,features:{onlineBookingEnabled:true}}))).toBe("PUBLIC_CALENDAR_FOR_REVIEW");
  for (const change of [{slug:"another-course"},{name:"Another Course"},{website:"https://invalid.test"},
      {features:{}},{features:{onlineBookingEnabled:"true"}}])
    expect(parkedProviderSignal(course,next,page({...club,...change}))).toBe("UNCONFIRMED");
  expect(parkedProviderSignal(course,next,page(club)+page(club))).toBe("UNCONFIRMED");
});
it("waits for the public club to reactivate even if an inactive listing retains its booking switch",async()=>{
  const enabled={...club,features:{onlineBookingEnabled:true}};
  const observe=(profile:unknown)=>observeParkedSource(course,async url=>({
    ...publicPage,html:url===course.website?home:page(profile),finalUrl:url,
  }));
  expect(await observe({...enabled,active:false})).toEqual({url:next,signal:"PROVIDER_BOOKING_PAUSED"});
  for(const partial of [{active:undefined},{active:"true"},{state:"draft"},{state:undefined}])
    expect(await observe({...enabled,...partial})).toEqual({url:next,signal:"UNCONFIRMED"});
  expect(await observe(enabled)).toEqual({url:next,signal:"PUBLIC_CALENDAR_FOR_REVIEW"});
});
it("won't pursue a competing, redirected or unauthenticated identity",async()=>{
  expect(parkedCalendarLink(course,home+'<a href="'+course.booking+'">Book Tee Times</a>',course.website)).toBeNull();
  expect(parkedCalendarLink(course,home.replace(course.name,"Other"),course.website)).toBeNull();
  expect(parkedCalendarLink(course,home,"https://another.example")).toBeNull();
  for(const bad of [next+"?sid=x",next+"/login",next.replace("www.","login@"),next.replace("https","http"),"https://127.0.0.1/"])
    expect(parkedCalendarLink(course,home.replace(next,bad),course.website)).toBeNull();
  expect(await observeParkedSource(course,async()=>{throw Error("timeout")})).toEqual({signal:"UNCONFIRMED",url:null});
  expect((await observeParkedSource(course,async(url)=>({...publicPage,html:url===course.website?home:page(club),
    finalUrl:url===course.website?url:next+"/redirect"}))).signal).toBe("UNCONFIRMED");
});
it("retains the exact facility pause without inferring a shared schedule",()=>{
  const facility="https://foreupsoftware.com/index.php/booking/22462/#/teetimes";
  const config={course_id:"22462",online_booking:"0",online_booking_protected:"0",
    online_booking_welcome_message:"<strong>Online Booking disabled for the year</strong> Please call the Golf Shop to schedule your tee time"};
  const html=(change:object)=>"COURSE = "+JSON.stringify({...config,...change})+";";
  expect(parkedProviderSignal(course,facility,html({}))).toBe("PROVIDER_BOOKING_PAUSED");
  for(const change of [{course_id:"123"},{online_booking:"1"},{online_booking_protected:"1"},{online_booking_welcome_message:""}])
    expect(parkedProviderSignal(course,facility,html(change))).toBe("UNCONFIRMED");
});

it("recognizes both tee time tabs for the same numbered sheet without combining competing courses",async()=>{
  const otherTab=course.booking.replace("#/teetimes","#teetimes");
  const page=(second:string)=>'<h1>'+course.name+'</h1><a href="'+otherTab+'">Book a Tee Time</a>'+
    '<a href="'+second+'">Book Tee Times</a>';
  expect(parkedCalendarLink(course,page(course.booking),course.website)).toBe(course.booking);
  for(const other of [course.booking.replace("7505","7506"),course.booking.replace("21389","21390"),
    course.booking.replace("#/teetimes","#/login"),course.booking.split("#")[0],next])
    expect(parkedCalendarLink(course,page(other),course.website)).toBeNull();
  const disabled={name:course.name,course_id:"21389",online_booking:"0",online_booking_protected:"0"};
  const document=(patch={},id="21389",schedules:unknown=false)=>[
    "<title>"+course.name+" - Online Booking</title>","COURSE_ID = "+id+";",
    "COURSE = "+JSON.stringify({...disabled,...patch})+";","DEFAULT_FILTER = false;",
    "SCHEDULES = "+JSON.stringify(schedules)+";",
  ].join("\n");
  const load=vi.fn(async(url:string)=>({...publicPage,finalUrl:url,html:url===course.website?page(course.booking):document()}));
  expect(await observeParkedSource(course,load)).toEqual({url:course.booking,signal:"PROVIDER_BOOKING_PAUSED"});
  expect(load.mock.calls.map(([url])=>url)).toEqual([course.website,course.booking]);
  for(const invalid of [document({online_booking_protected:"1"}),document({name:"Another Course"}),
    document({},"21390"),document()+"\nSCHEDULES = [];",document({online_booking:"1"})])
    expect(parkedProviderSignal(course,course.booking,invalid)).toBe("UNCONFIRMED");
  const sheet={course_id:"21389",title:course.name,teesheet_id:"7505",
    booking_classes:[{teesheet_id:"7505",booking_class_id:"17",active:"1",hidden:"0",name:"Public"}]};
  const enabled=document({online_booking:"1"},"21389",[sheet]);
  expect(parkedProviderSignal(course,course.booking,enabled)).toBe("PUBLIC_CALENDAR_FOR_REVIEW");
  expect(parkedProviderSignal(course,course.booking.replace("7505","7506"),enabled)).toBe("UNCONFIRMED");
});

it("reports the upcoming spring only from the retained course's explicit disabled calendar",async()=>{
  const target={...course,timeZone:"America/New_York"};
  const at=new Date("2026-12-31T15:00Z");
  const notice="<span>&#65279;"+course.name+" is closed for the season and online booking is disabled.</span>"+
    "<span>We look forward to welcoming golfers again in the spring of 2027.</span>";
  const read=async(message:string,now=at,url=target.booking,patch={})=>observeParkedSource(target,async link=>({
    finalUrl:link,html:link===course.website?"<h1>"+course.name+"</h1><a href='"+url+"'>Book A Tee Time</a>":[
      "<title>"+course.name+" - Online Booking</title>","COURSE_ID = 21389;",
      "COURSE = "+JSON.stringify({name:course.name,course_id:"21389",online_booking:"0",online_booking_protected:"0",
        online_booking_welcome_message:message,...patch})+";","DEFAULT_FILTER = false;","SCHEDULES = false;",
    ].join("\n"),
  }),now);
  const plain={url:course.booking,signal:"PROVIDER_BOOKING_PAUSED"};
  expect(await read(notice)).toEqual({...plain,springYear:2027});
  expect(await read(notice,new Date("2027-03-01T04:59Z"))).toEqual({...plain,springYear:2027});
  expect(await read(notice,new Date("2027-03-01T05:00Z"))).toEqual(plain);
  for(const text of [notice.replace("2027","2026"),notice.replace(course.name,"South Course"),
    notice+" Open again today.","<script>"+notice+"</script>","Closed for the season."])
    expect(await read(text)).toEqual(plain);
  const replacement=course.booking.replace("7505","7506");
  expect(await read(notice,at,replacement)).toEqual({...plain,url:replacement});
  expect(await read(notice,at,course.booking,{online_booking_protected:"1"})).toEqual({url:course.booking,signal:"UNCONFIRMED"});
});

const runtime="a".repeat(40);
const parked={...course,id:"parked",incident:"incident",cycle:3,revision:7,event:"event",updated:new Date("2026-12-02T17:00:00Z")};
function mockStore() {
  const query=vi.fn(async(_sql:TemplateStringsArray,...bindings:unknown[])=>{
    const excluded=bindings.find(Array.isArray)??[];
    return [parked,{...parked,id:"other",event:"event2"}].filter(row=>!excluded.includes(row.id));
  });
  const createMany=vi.fn();
  const db={$queryRaw:query,automationRun:{createMany}} as unknown as Parameters<typeof dueParkedSources>[0];
  return {db,query,createMany};
}

it("shares a full research pass only with a distinct due course and checks eligibility again after the pass",async()=>{
  const {db,query,createMany}=mockStore();
  const selected=["one","two","three","four","five"].map(id=>({id,ct:false,lateRead:false,incidentStatus:"NEEDS_HUMAN"}));
  for(const guarded of [{ct:true},{lateRead:true},{incidentStatus:"AUTO_INVESTIGATING"}]) {
    expect(await reserveParkedSourceSlot(db,selected,[{...selected[4],...guarded}])).toBe(false);
  }
  for(const group of [selected.slice(0,4),[...selected,...selected.slice(0,3)]])
    expect(await reserveParkedSourceSlot(db,group,selected)).toBe(false);
  expect(await reserveParkedSourceSlot(db,selected,[])).toBe(false);
  expect(query).not.toHaveBeenCalled();
  const overlap=[parked,{id:"other"},...selected.slice(2)];
  expect(await reserveParkedSourceSlot(db,overlap,selected)).toBe(false);
  expect(await reserveParkedSourceSlot(db,selected,selected)).toBe(true);
  query.mockResolvedValueOnce([]); // New demand or an assignment took the slot.
  await checkParkedSources(db,runtime,()=>true,selected.map(c=>c.id));
  expect(createMany).not.toHaveBeenCalled();
});

it("uses one remaining slot on a busy pass, two when idle and none when disabled",async()=>{
  const {db,query,createMany}=mockStore();
  await checkParkedSources(db,runtime,()=>false);
  expect(query).not.toHaveBeenCalled();
  await checkParkedSources(db,runtime,()=>true,["parked"]);
  expect(createMany).toHaveBeenCalledTimes(1);
  expect(createMany.mock.calls[0][0].data[0]).toMatchObject({outcome:"CAPACITY_BUSY",audit:{courseId:"other"}});
  await checkParkedSources(db,runtime,()=>true);
  expect(createMany).toHaveBeenCalledTimes(3);
});

it("deduplicates a tick only for the same stopped event, incident revision and course update",async()=>{
  const {db,query,createMany}=mockStore();
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-03T17:00:00Z"));
    for(const row of [parked,parked,{...parked,revision:8},{...parked,updated:new Date(+parked.updated+1)}]) {
      query.mockResolvedValueOnce([row]);
      await checkParkedSources(db,runtime,()=>true);
    }
    const keys=createMany.mock.calls.map(([write])=>write.data[0].id);
    expect(keys[0]).toBe(keys[1]);
    expect(new Set(keys).size).toBe(3);
    const sql=query.mock.calls[0][0].join("?");
    expect(sql).toContain("a.audit->>'revision'=i.revision::text");
    expect(sql).toContain("when a.outcome='CAPACITY_BUSY' then interval '20 minutes'");
    expect(sql).toContain(`a.audit->>'updated'=to_char(c."updatedAt"`);
    expect(sql).toContain(`a."startedAt">=greatest(e."occurredAt",c."updatedAt")`);
  } finally {vi.useRealTimers();}
});
