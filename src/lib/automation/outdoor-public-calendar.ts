import {isTeeItUpMetadata} from "../adapters/teeitup";
import {inspectPage} from "./outdoor-calendar-verification";
import {readOfficialOutdoorPage} from "./search-monitoring-discovery";

type Venue={name:string;address:string|null;website:string|null;detectedBookingUrl:string|null;family:string};

// Reviewed signed-out links from the resort's daily rates page and the
// single-course Quick18 selector. These only authorize a fresh dated read.
export function reviewedPublicCalendar(c:Venue) {
  if(c.family==="mountsnow.quick18.com" && c.name==="Mount Snow Golf Club" &&
      c.address==="95 Country Club Rd, West Dover, VT 05356, USA" &&
      c.website==="https://www.mountsnow.com/explore-the-resort/activities-and-events/summer-activities/golf.aspx" &&
      c.detectedBookingUrl==="https://mountsnow.quick18.com/teetimes/searchmatrix") {
    return {family:"QUICK18" as const,platform:"CUSTOM" as const,metadata:{
      provider:"QUICK18",courseName:c.name,providerCourseId:"1202",bookingBaseUrl:c.detectedBookingUrl}};
  }
  if(c.family==="SOURCE_MISSING" && c.name==="Stratton Mountain Golf Course" &&
      c.address==="251 Stratton Mountain Rd, Stratton Mountain, VT 05155, USA" &&
      c.website==="https://www.stratton.com/things-to-do/activities/stratton-golf" && !c.detectedBookingUrl)
    return teeItUp("https://stratton-mountain-resort-golf-club.book.teeitup.com/?course=8522");
  return null;
}

function teeItUp(bookingBaseUrl:string) {
  const m=/^https:\/\/([a-z0-9-]+)\.book\.teeitup\.com\/\?course=([1-9]\d{0,8})$/.exec(bookingBaseUrl);
  if(!m) return null;
  const metadata={bookingBaseUrl,aliases:[m[1]],facilityIds:[Number(m[2])]};
  return isTeeItUpMetadata(metadata)?{family:"TEEITUP" as const,platform:"TEEITUP" as const,metadata}:null;
}

// Follow one unambiguous rates page on the same official site. No
// account, checkout or arbitrary third-party links are fetched.
export async function findPublicCalendar(c:Venue,read:(url:string,home:string)=>Promise<{html:string;finalUrl:string}>=readOfficialOutdoorPage) {
  const known=reviewedPublicCalendar(c);
  if(known) return known;
  if(!c.website || c.family!=="SOURCE_MISSING" || c.detectedBookingUrl) return null;
  const home=new URL(c.website);
  home.protocol="https:";
  let page=home.href;
  for(let depth=0;depth<2;depth++) {
    const result=await read(page,home.href);
    if(new URL(result.finalUrl).origin!==home.origin) return null;
    const facts=inspectPage(result.html,result.finalUrl,c.name);
    if(!facts.headings.length) return null;
    const urls=[...new Set(facts.links.filter(l=>/^(?:(?:book|reserve|view|online) )?(?:(?:your|a) )?tee times?$|^daily rates (?:and|&) (?:online )?tee times$/i.test(l.label)).map(l=>l.url))];
    if(urls.length!==1) return null;
    const target=teeItUp(urls[0]);
    if(target) {
      const slug=c.name.toLowerCase().replace(/ golf (course|club)$/,"").replace(/[^a-z0-9]+/g,"-");
      return slug.length>=5 && target.metadata.aliases[0]===slug?target:null;
    }
    const next=new URL(urls[0]);
    if(next.origin!==home.origin || next.search || next.hash || next.username || next.password ||
        !/\/(?:daily-rates-and-)?tee-times\/?$/.test(next.pathname) || next.href===result.finalUrl) return null;
    page=next.href;
  }
  return null;
}
