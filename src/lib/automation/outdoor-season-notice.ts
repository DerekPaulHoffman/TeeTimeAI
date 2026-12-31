import {inspectPage,inspectSignInPage} from "./outdoor-calendar-verification";
import {readOfficialOutdoorPage} from "./search-monitoring-discovery";
import {tryBackgroundProviderRead} from "./provider-request-lease";
import {linkedMunicipalRates,municipalRatesCandidate,municipalWinter} from "./outdoor-season-rates";

type Course = {name:string;address:string;website:string;booking:string;timeZone:string};
type Read = (url:string)=>Promise<{html:string;finalUrl:string}>;
type Notice = {url:string;signal:"COURSE_CLOSED"|"WINTER_SCHEDULE";year:number;ratesDay?:number};
const safeSite=(url:URL)=>url.protocol==="https:" && !url.port && !url.username && !url.password &&
  !url.search && !url.hash && /^\/[a-zA-Z0-9/-]*$/.test(url.pathname);
const open=/\b(?:course (?:has )?(?:is )?(?:now )?(?:re)?open(?:ed)?|now open for (?:play|golf)|winter tee times available|extended (?:the )?season)\b/i;

type Page=ReturnType<typeof inspectPage>;
async function municipalWinterSchedule(c:Course,home:URL,html:string,raw:Page,load:Read,
  now:Date,year:number):Promise<Notice|null> {
  // The annual schedule has no exact reopening day. Stop relying on it
  // before spring, and never treat the proposed last day as already closed.
  if(!municipalWinter(c,now,year,1))return null;
  const address=/^(\d+ [a-zA-Z ]+), ([a-zA-Z ]+), ([A-Z]{2} \d{5})(?:, USA)?$/.exec(c.address);
  if(!address)return null;
  const words=(s:string)=>s.toLowerCase().replace(/[.,]/g,"").replace(/\broad\b/g,"rd")
    .replace(/\beast\b/g,"e").replace(/\bwest\b/g,"w").replace(/\s+/g," ").trim();
  const located="address: "+words(address.slice(1).join(" "))+" ";
  const sheet=(s:string)=>s.replace(/#\/teetimes$/,"#teetimes");
  const conflicting=/\b(?:reopen(?:ed|ing|s)?|(?:stay(?:ing)?|remain(?:ing|s)?|are|is) open|open (?:for|through|daily|year[- ]round|all winter)|winter (?:play|golf)|tee times? (?:(?:are|now) )?available|20\d\d (?:golf )?(?:rates|season)|(?:rates|season) (?:for )?20\d\d)\b/i;
  function matches(page:ReturnType<typeof inspectSignInPage>,all:Page) {
    const buttons=(p:Page)=>p.links.filter(l=>/\btee[- ]?times?\b|^book now$/i.test(l.label) ||
      l.url.startsWith("https://foreupsoftware.com/"));
    return !page.ambiguous && !open.test(all.text) && !conflicting.test(all.text) &&
      (words(page.text)+" ").includes(located) &&
      buttons(page).some(l=>/^tee times$/i.test(l.label) && sheet(l.url)===sheet(c.booking)) &&
      buttons(all).every(l=>sheet(l.url)===sheet(c.booking));
  }
  const main=inspectSignInPage(html,home.href,c.name);
  if(main.headings.length!==1 || main.headings[0]!==c.name || !matches(main,raw) ||
     !main.links.some(l=>/^book a tee time$/i.test(l.label) && sheet(l.url)===sheet(c.booking)))return null;
  const rates=(p:Page)=>[...new Set(p.links.filter(l=>/^rates$/i.test(l.label)).map(l=>l.url))];
  const links=rates(main);
  if(links.length!==1 || rates(raw).length!==1)return null;
  const target=new URL(links[0]);
  if(!linkedMunicipalRates(c,links[0]))return null;
  const detail=await load(target.href);
  if(detail.finalUrl!==target.href)throw Error("Changed rates page");
  const page=inspectSignInPage(detail.html,target.href,c.name);
  if(!matches(page,inspectPage(detail.html,target.href,c.name)) ||
    !page.titles.some(t=>words(t)==="city of "+words(address[2])+" municipal golf courses") ||
    page.titles.some(t=>/ golf (?:club|course)$/i.test(t) && t!==c.name))return null;
  // Expiration of a season pass alone says nothing about the course.
  const notice=/\bseason passes are valid from the course opening date to december ([1-9]|[12]\d|3[01])(?:st|nd|rd|th)\.\s+both golf courses will close for the season on december \1(?:st|nd|rd|th)\./i.exec(page.text);
  if(!notice || (page.text.match(/\bclos(?:e|es|ing|ed)\b/gi)??[]).length!==1 ||
    !municipalWinter(c,now,year,Number(notice[1])))return null;
  return {url:target.href,year,signal:"WINTER_SCHEDULE",ratesDay:Number(notice[1])};
}

function namedHome(c:Course,text:string){
  const parts=c.address.match(/^(\d+) ([^,]+), ([^,]+), ([A-Z]{2} \d{5})(?:, USA)?$/);
  if (!parts || !/^[a-zA-Z0-9 '-]{4,70} Golf (?:Course|Club)$/.test(c.name) ||
    !text.toLowerCase().startsWith(c.name.toLowerCase()+" ")) return false;
  const normalize=(s:string)=>s.toLowerCase().replace(/[.,]/g,"").replace(/\bdrive\b/g,"dr")
    .replace(/\bparkway\b/g,"pkwy").replace(/\broad\b/g,"rd").replace(/\bsouth\b/g,"s");
  const normalized=" "+normalize(text)+" ";
  return normalized.includes(" "+normalize(parts.slice(1).join(" "))+" ");
}

async function read(url:string) {
  const result=await tryBackgroundProviderRead(new URL(url).hostname.replace(/^www\./,""),
    ()=>readOfficialOutdoorPage(url,url));
  if (!result.acquired) throw Error("Source busy");
  return result.value;
}

// Advisory only. Never infer course closure from a pro shop, range, empty dates,
// a missing calendar, a sibling course, or an old season's newsletter.
export async function outdoorSeasonNotice(c:Course,now:Date,load:Read=read):Promise<Notice|null> {
  const home=new URL(c.website);
  if (home.protocol==="http:" && !home.port) home.protocol="https:";
  if (!safeSite(home)) return null;
  const local=new Intl.DateTimeFormat("en-US",{timeZone:c.timeZone,year:"numeric",month:"numeric",day:"numeric"})
    .formatToParts(now);
  const date=Object.fromEntries(local.map(p=>[p.type,Number(p.value)]));
  if (date.month>3 && date.month<10) return null;
  const year=date.month<=3?date.year-1:date.year;
  const getHtml=async(url:string)=>{
    const target=new URL(url);
    if(!safeSite(target) || target.href.length>512 || /\b(?:login|account|checkout|password|admin|auth|signup|sign-in|token)\b/i.test(target.pathname) || target.origin!==home.origin) throw Error("Outside official site");
    const response=await load(url);
    if(response.finalUrl!==url) throw Error("Changed source");
    return response.html;
  };
  const get=async(url:string)=>inspectPage(await getHtml(url),url,c.name);
  const html=await getHtml(home.href);
  const page=inspectPage(html,home.href,c.name);
  if(municipalRatesCandidate(c)) {
    const schedule=await municipalWinterSchedule(c,home,html,page,load,now,year);
    if(schedule)return schedule;
  }
  if(!namedHome(c,page.text)||open.test(page.text))return null;
  const booking=[...new Set(page.links.filter(l=>/^book (?:a )?tee times?$/i.test(l.label)).map(l=>l.url))];
  if(booking.length!==1) return null;
  if(booking[0]===c.booking && page.headings.length===1 &&
    new RegExp("the golf course(?: and all practice facilit(?:ies|es))? (?:is|are) now closed thank you for a great "+year+" season we look forward to seeing you in the spring\\b","i").test(page.text))
    return {url:home.href,signal:"COURSE_CLOSED",year};

  // A citywide calendar isn't a venue binding. Follow at most one linked news
  // index and its current closure bulletin. Only a past, named date qualifies.
  if(!/^https:\/\/foreupsoftware\.com\/index\.php\/booking\/a\/\d+\/\d+#\/teetimes$/.test(booking[0])||
     !/^https:\/\/foreupsoftware\.com\/index\.php\/booking\/\d+\/\d+#\/teetimes$/.test(c.booking))return null;
  const news=[...new Set(page.links.filter(l=>/^(?:get )?news & updates(?: from .+)?$/i.test(l.label)).map(l=>l.url))];
  if(news.length!==1)return null;
  const index=await get(news[0]);
  const title=year+" Golf Course Closures";
  const bulletins=[...new Set(index.links.filter(l=>l.label===title).map(l=>l.url))];
  if (bulletins.length!==1 || index.links.some(l=>l.label.startsWith(String(year+1)) && /open/i.test(l.label))) return null;
  const article=await get(bulletins[0]);
  if (!article.text.startsWith(title+" ") || !/closing public courses to prepare for the winter season/i.test(article.text) ||
      open.test(article.text)) return null;
  const venue=c.name.replace(/ Golf Course$/,"");
  if (!/Golf Course$/.test(c.name)) return null;
  const lines=[...article.text.matchAll(new RegExp("(?:October|November|December) \\d{1,2} "+venue+" Public (?:Golf )?Course: Course: (Closed|Closing(?: Closing)?) (October|November|December) (\\d{1,2})\\b","gi"))];
  if(lines.length!==1 || lines[0][3]==="0")return null;
  const [,verb,month,day]=lines[0];
  const closing=Date.UTC(year,["october","november","december"].indexOf(month.toLowerCase())+9,Number(day));
  if(new Date(closing).getUTCDate()!==Number(day) || Date.UTC(date.year,date.month-1,date.day)<=closing)return null;
  return {url:bulletins[0],year,signal:/^closed$/i.test(verb)?"COURSE_CLOSED":"WINTER_SCHEDULE"};
}
