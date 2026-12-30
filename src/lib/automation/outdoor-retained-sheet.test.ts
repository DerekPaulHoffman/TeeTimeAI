// @vitest-environment node
import {expect,it,vi} from "vitest";
import {observeParkedSource} from "./outdoor-parked-source";

const website="https://course.example/",booking="https://foreupsoftware.com/index.php/booking/21432/7182#teetimes";
const c={name:"South Golf Course",website,booking};
const notice=["<title>"+c.name+" - Online Booking</title>","COURSE_ID = 21432;",
  "COURSE = "+JSON.stringify({name:c.name,course_id:"21432",online_booking:"0",online_booking_protected:"0"})+";",
  "DEFAULT_FILTER = false;","SCHEDULES = false;"].join("\n");
const heading="<h2>South Golf Course</h2>";
const button=(url:string,text:string)=>'<a href="'+url+'">'+text+"</a>";
const direct=button(booking,"Book a Tee Time");
const card=(name:string,url=booking)=>"<section><h1>"+name+" Tee Times</h1><div></div>"+button(url,"BOOK NOW")+"</section>";
const local=website+"teetime";
const nav=button("/teetime","Tee Times")+button(booking,"Tee Times");
const pages=(home:string,child=direct,source=notice)=>vi.fn(async(url:string)=>({
  html:url===website?home:url===local?child:source,finalUrl:url,
}));

it("only upgrades a legacy root on the same host and never saves the upgrade as a changed calendar",async()=>{
  const read=pages(heading+direct);
  expect(await observeParkedSource({...c,website:"http://course.example/"},read))
    .toEqual({url:booking,signal:"PROVIDER_BOOKING_PAUSED"});
  expect(read.mock.calls.map(([url])=>url)).toEqual([website,booking]);
  for(const url of ["http://course.example:8080/","http://user@course.example/","http://course.example/login","http://course.example/?redirect=1"]) {
    const load=pages(heading+direct);
    expect((await observeParkedSource({...c,website:url},load)).signal).toBe("UNCONFIRMED");
    expect(load).not.toHaveBeenCalled();
  }
});
it("rechecks the same numbered sheet when the direct tee times link and the local landing agree",async()=>{
  const read=pages(heading+nav,nav+direct);
  expect(await observeParkedSource(c,read)).toEqual({url:booking,signal:"PROVIDER_BOOKING_PAUSED"});
  expect(read.mock.calls.map(([url])=>url)).toEqual([website,local,booking]);
  for(const child of [nav,direct.replace("7182","7183"),direct+button(website+"login","Tee Times"),
    "<div hidden>"+direct+"</div>",direct.replace("<a ","<a onclick='redirect()' ")]) {
    const load=pages(heading+nav,child);
    expect((await observeParkedSource(c,load)).signal).toBe("UNCONFIRMED");
    expect(load).toHaveBeenCalledTimes(2);
  }
});
it("ties a municipal Book Now card to the retained sheet, heading and live provider identity",async()=>{
  const other=booking.replace("7182","7183");
  const home=heading+card("North",other)+card("South");
  const read=pages(home);
  expect(await observeParkedSource(c,read)).toEqual({url:booking,signal:"PROVIDER_BOOKING_PAUSED"});
  expect(read.mock.calls.map(([url])=>url)).toEqual([website,booking]);
  for(const controls of [card("North"),card("South",other),card("South")+card("South",other),
    card("South").replace("<a ","<a hidden "),card("South").replace("<a ","<a aria-label='Indoor' "),
    card("South").replace("</h1>","</h1><p>Member Only</p>"),card("South")+button(other,"Tee Times")]) {
    const load=pages(heading+controls);
    expect((await observeParkedSource(c,load)).signal).toBe("UNCONFIRMED");
    expect(load).toHaveBeenCalledTimes(1);
  }
  expect((await observeParkedSource(c,pages(home,direct,notice.replaceAll("South","North")))).signal).toBe("UNCONFIRMED");
});
