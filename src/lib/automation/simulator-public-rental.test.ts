import { it,expect,vi } from "vitest";
import { officialRentalLink, resolveRentalLink, rentalEvidence, poolSource,poolEvidence } from "./simulator-public-rental";

const home="https://example.org/";
const name="Example Golf Club";
const address="223 NE Russell St, Portland, OR 97212, USA";
const url="https://example.as.me/";
const verified=url+"schedule/a926d51c";
const html='<h1>Example Golf Club</h1><p>223 NE Russell St. Portland, OR 97212 Indoor golf simulator</p>'+
  '<a href="https://example.as.me/">Book now</a>';
const inspect=(body:string)=>officialRentalLink({finalUrl:home,html:body},home,name,address);
it("requires one official link, an exact venue heading and full street address",()=>{
  expect(inspect(html)).toBe(url);
  for(const change of [html.replace("223","222"),html.replace("Example","Different"),html.replace("simulator","event"),
    html+'<a href="https://other.as.me/">Book now</a>',html.replace("as.me","as.me.invalid"),html.replace("as.me/","as.me/?secret=bad")]){
    expect(inspect(change)).toBeUndefined();
  }
});
it("accepts only the provider's same-tenant redirect to a public schedule",async()=>{
  const redirect=(location:string)=>new Response(null,{status:302,headers:{location}});
  const read=vi.fn().mockResolvedValueOnce(redirect("/schedule.php")).mockResolvedValueOnce(redirect("/schedule/a926d51c"));
  expect(await resolveRentalLink(url,read)).toBe(verified);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledWith(url,expect.objectContaining({credentials:"omit",redirect:"manual",method:"GET"}));
  for(const other of ["https://other.as.me/schedule/abcd","/login","/schedule/abcd?secret=bad","/schedule/abcd#new","/checkout","https://user:pass@example.as.me/schedule/abcd"]){
    const request=vi.fn().mockResolvedValue(redirect(other));
    expect(await resolveRentalLink(url,request)).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);
  }
  const refused=vi.fn();
  expect(await resolveRentalLink("https://localhost/",refused)).toBeUndefined();
  expect(refused).not.toHaveBeenCalled();
});
it("binds the official venue and the pooled calendar to the same exact brand slug",()=>{
  const venue={name:"X-Golf Example",website:"http://www.xgolfexample.com/"};
  const test=(website:string)=>poolSource({bookingUrl:website,course:{...venue,website}});
  expect(test(venue.website)).toEqual({officialUrl:"https://playxgolf.com/locations/example/",entryUrl:"https://indoorgolfexample.as.me/"});
  for(const bad of ["https://www.xgolfother.com/","https://www.xgolfexample.com.invalid/","https://www.xgolfexample.com/?a=1"])
    expect(test(bad)).toBeUndefined();
  const data={bookingUrl:verified,tenant:"a926d51c",serviceId:"101",venueName:name,calendarId:"any",businessId:"1234"};
  expect(poolEvidence.safeParse(data).success).toBe(true);
  expect(poolEvidence.safeParse({...data,tenant:"other"}).success).toBe(false);
  expect(poolEvidence.safeParse({...data,calendarId:"123"}).success).toBe(false);
});
it("rejects a response for a different tenant or pooled resource",()=>{
  const candidate={bookingUrl:verified,tenant:"a926d51c",serviceId:"101",venueName:name,calendarId:"234",businessId:"1234"};
  expect(rentalEvidence.safeParse(candidate).success).toBe(true);
  expect(rentalEvidence.safeParse({...candidate,tenant:"1234"}).success).toBe(false);
  expect(rentalEvidence.safeParse({...candidate,calendarId:"any"}).success).toBe(false);
});
