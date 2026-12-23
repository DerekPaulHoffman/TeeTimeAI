import {expect,it} from "vitest";
import {findPublicCalendar,reviewedPublicCalendar} from "./outdoor-public-calendar";

const venue={family:"SOURCE_MISSING",address:null,website:"https://example.org/",name:"Green Valley Golf Club",detectedBookingUrl:null};
it("follows official tee time links only to a single matching facility",async()=>{
  const target="https://green-valley.book.teeitup.com/?course=41";
  const read=(url:string,extra="")=>async(finalUrl:string)=>({finalUrl,html:
    "<h1>Green Valley Golf Club</h1>"+(finalUrl===venue.website?
      '<a href="/tee-times/">Daily Rates and Tee Times</a>':
      '<a href="'+url+'">Book Your Tee Time</a>'+extra)});
  expect((await findPublicCalendar(venue,read(target)))?.metadata).toMatchObject({facilityIds:[41]});
  for(const wrong of [target.replace("green-valley","green"),target+"&course=2",target.replace("https","http")])
    expect(await findPublicCalendar(venue,read(wrong))).toBeNull();
  expect(await findPublicCalendar(venue,read(target,'<a href="/other">Tee times</a>'))).toBeNull();
  expect(await findPublicCalendar({...venue,name:"Different Club"},read(target))).toBeNull();
});
it("requires exact venue and prior source before checking a moved calendar",()=>{
  const snow={name:"Mount Snow Golf Club",address:"95 Country Club Rd, West Dover, VT 05356, USA",
    family:"mountsnow.quick18.com",website:"https://www.mountsnow.com/explore-the-resort/activities-and-events/summer-activities/golf.aspx",
    detectedBookingUrl:"https://mountsnow.quick18.com/teetimes/searchmatrix"};
  expect(reviewedPublicCalendar(snow)?.metadata).toMatchObject({providerCourseId:"1202"});
  for(const key of Object.keys(snow)) expect(reviewedPublicCalendar({...snow,[key]:"changed"})).toBeNull();
});
