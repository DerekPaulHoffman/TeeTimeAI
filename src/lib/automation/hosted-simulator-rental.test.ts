import {it,expect} from "vitest";
import {hostedSource,rentalVenueMatches,hostedEvidence} from "./hosted-simulator-rental";

const url="https://18shotsgolf.com/";
const course={name:"18 Shots Golf at Birdie Bay Indoor Golf",address:"10706 NW Lakeshore Ave Ste 104, Vancouver, WA 98685, USA",
  timeZone:"America/Los_Angeles",website:url};
const booking="https://clients.uschedule.com/birdiebay/booking";
it("isolates the hosting venue from the instructor and unrelated locations",()=>{
  expect(hostedSource({course,bookingUrl:url})).toBe(true);
  for(const change of [{website:"https://example.com/"},{name:"18 Shots Golf"},{timeZone:"America/New_York"},
    {address:course.address.replace("104","140")}]){
    expect(hostedSource({course:{...course,...change},bookingUrl:url})).toBe(false);
  }
  expect(hostedSource({course,bookingUrl:booking})).toBe(false);
});
it("requires the exact physical venue, instructor link and rental destination on the official site",()=>{
  const page='<h1>Birdie Bay Indoor Golf</h1><p>10706 NW Lakeshore Ave, Suite 104, Vancouver, WA 98685</p>'+
    '<p>Coach Sean Lanyi</p><a href="'+booking+'">BOOK A BAY</a>';
  expect(rentalVenueMatches(page)).toBe(true);
  for(const change of [page.replace("104","401"),page.replace("Sean Lanyi","Lessons"),page.replace("A BAY","A LESSON"),
    page.replace("/birdiebay/","/18shotsgolf/"),page+'<a href="https://other.example.net/">Book a bay</a>']){
    expect(rentalVenueMatches(change)).toBe(false);
  }
});
it("rejects coaching, promotion or wrong tenant proofs",()=>{
  const proof={tenant:"birdiebay",serviceId:"47246",serviceName:"Hourly Simulator Rental",bookingUrl:booking,
    officialUrl:"https://www.birdiebayindoorgolf.com/"};
  expect(hostedEvidence.safeParse(proof).success).toBe(true);
  for(const change of [{tenant:"18shotsgolf"},{serviceName:"Afternoon Happy Hour Simulator Rental (Monday - Saturday)"},
    {serviceName:"Adult Private Coaching Sessions"},{bookingUrl:"https://clients.uschedule.com/18shotsgolf/booking"}]){
    expect(hostedEvidence.safeParse({...proof,...change}).success).toBe(false);
  }
});
