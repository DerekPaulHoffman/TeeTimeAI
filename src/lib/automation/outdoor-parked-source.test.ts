import {expect,it,vi} from "vitest";
import {observeParkedSource,parkedCalendarLink,parkedProviderSignal} from "./outdoor-parked-source";

const course={website:"https://toddybrookgolf.com/",name:"Toddy Brook Golf Course",booking:"https://foreupsoftware.com/index.php/booking/21389/7505#/teetimes"};
const next="https://www.chronogolf.com/club/toddy-brook-golf-course-maine";
const home='<h1>'+course.name+'</h1><a href="'+next+'">Book a Tee Time</a>';
const club={name:course.name,website:course.website,slug:"toddy-brook-golf-course-maine",features:{onlineBookingEnabled:false}};
function page(value:unknown) {
  return '<script id="__NEXT_DATA__" type="application/json">'+JSON.stringify({props:{pageProps:{club:value}}})+
    '</script><p>Contact the course directly</p>';
}
it("discovers a changed provider on the named official website and distinguishes paused from reopened",async()=>{
  const read=vi.fn(async(url:string)=>({html:url===course.website?home:page(club),finalUrl:url}));
  expect(await observeParkedSource(course,read)).toEqual({url:next,signal:"PROVIDER_BOOKING_PAUSED"});
  expect(read.mock.calls.map(c=>c[0])).toEqual([course.website,next]);
  expect(parkedProviderSignal(course,next,page({...club,features:{onlineBookingEnabled:true}}))).toBe("PUBLIC_CALENDAR_FOR_REVIEW");
  for (const change of [{slug:"another-course"},{name:"Another Course"},{website:"https://invalid.test"},
      {features:{}},{features:{onlineBookingEnabled:"true"}}])
    expect(parkedProviderSignal(course,next,page({...club,...change}))).toBe("UNCONFIRMED");
  expect(parkedProviderSignal(course,next,page(club)+page(club))).toBe("UNCONFIRMED");
});
it("won't pursue a competing, redirected or unauthenticated identity",async()=>{
  expect(parkedCalendarLink(course,home+'<a href="'+course.booking+'">Book Tee Times</a>',course.website)).toBeNull();
  expect(parkedCalendarLink(course,home.replace(course.name,"Other"),course.website)).toBeNull();
  expect(parkedCalendarLink(course,home,"https://another.example")).toBeNull();
  for(const bad of [next+"?sid=x",next+"/login",next.replace("www.","login@"),next.replace("https","http"),"https://127.0.0.1/"])
    expect(parkedCalendarLink(course,home.replace(next,bad),course.website)).toBeNull();
  expect(await observeParkedSource(course,async()=>{throw Error("timeout")})).toEqual({signal:"UNCONFIRMED",url:null});
  expect((await observeParkedSource(course,async(url)=>({html:url===course.website?home:page(club),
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
  const load=vi.fn(async(url:string)=>({finalUrl:url,html:url===course.website?page(course.booking):document()}));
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
