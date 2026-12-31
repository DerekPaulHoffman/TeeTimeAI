import {createHash} from "node:crypto";
import {isIP} from "node:net";
import {parse,type DefaultTreeAdapterMap} from "parse5";
import {z} from "zod";
import {getGooglePlacesApiKey,filterPublicGolfCoursePlaces} from "@/lib/places/google";
import {completeUSAddress} from "@/lib/course-discovery/teeitup-official-identity";
import {createAddressPinnedPublicFetchTransport} from "./address-pinned-public-fetch";

export type OutdoorPlaceIdentity={name:string;address:string|null;googlePlaceId:string|null;latitude:number;longitude:number};
export type OutdoorPlaceIdentityResult={kind:"NO_CORROBORATED_VENUE"|"PLACE_WITHOUT_WEBSITE"|"SOURCE_UNAVAILABLE"|"PLACE_IDENTITY_CHANGED"|"PLACE_TEMPORARILY_CLOSED"}|
  {kind:"MATCHING_OFFICIAL_WEBSITE";website:string};
export type OutdoorPlaceIdentityDependencies={googleFetch?:typeof fetch;publicFetch?:typeof fetch;signal?:AbortSignal;deadlineAt?:Date;
  independentOmahaSite?:boolean; onCityWebsite?:()=>void};

const placeId=(value:string|null)=>value?.trim().replace(/^places\//u,"")??null;

// No website means the link report alone cannot distinguish two different
// places. Bind only this lookup to its inputs, without storing another copy
// of the address, coordinates or provider ID in the retry file.
export function placeLookupStrategy(course:OutdoorPlaceIdentity & {updatedAt:Date}, version:string,
    prior:{checked:number;fingerprint:string}|undefined) {
  // Legacy lookups have no digest. Honor their original delay only while the
  // saved course predates that check. Never downgrade an already bound key.
  if(prior && +course.updatedAt<=prior.checked) {
    try {
      const fields=JSON.parse(prior.fingerprint);
      if(Array.isArray(fields) && fields[6]===version)return version;
    } catch { /* A malformed attempt cannot defer fresh research. */ }
  }
  const inputs=[placeId(course.googlePlaceId),course.name,course.address,course.latitude,course.longitude];
  return version+"-"+createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
}
const key=(value:string)=>value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
const locationKey=(value:string)=>key(value.replace(/\b(?:drive|road|street|avenue|boulevard|lane|court|parkway|highway|circle|trail|terrace)\b/giu,
  word=>({drive:"dr",road:"rd",street:"st",avenue:"ave",boulevard:"blvd",lane:"ln",court:"ct",parkway:"pkwy",highway:"hwy",circle:"cir",trail:"trl",terrace:"ter"})[word.toLowerCase()]!));
const literalAddress=(value:string)=>{
  const normalized=value.normalize("NFKC").replace(/\s+/gu," ").trim();
  return /^[^,\u0000-\u001f]{3,135}, [A-Za-z .'-]{2,80}, [A-Z]{2} \d{5}(?:-\d{4})?(?:, (?:US|USA|United States(?: of America)?))?$/u.test(normalized)?normalized:null;
};
const placeSchema=z.object({id:z.string().min(10).max(200),displayName:z.object({text:z.string().min(2).max(200)}),
  formattedAddress:z.string().min(10).max(1024),location:z.object({latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180)}),
  primaryType:z.string().max(100),types:z.array(z.string().max(100)).max(50),
  businessStatus:z.enum(["OPERATIONAL","CLOSED_TEMPORARILY","CLOSED_PERMANENTLY"]),
  websiteUri:z.string().max(2048).optional(),googleMapsTypeLabel:z.object({text:z.string().max(100)}).optional()});
const identitySchema=z.object({name:z.string().min(2).max(200),address:z.string().min(10).max(1024),googlePlaceId:z.string().max(207),
  latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180)});

function safeWebsite(value:string,independentSite=false){
  const url=new URL(value);
  if(!["https:","http:"].includes(url.protocol)||url.username||url.password||url.port||url.search||url.hash||isIP(url.hostname)||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/iu.test(url.hostname)||/(?:^|\.)(?:localhost|local|internal|invalid|test)$/iu.test(url.hostname)||
    /(?:^|\.)(?:(?:googleapis|google|facebook|instagram|mindbodyonline|foreupsoftware|myvscloud|golfnow|membersports|chronogolf)\.com|noteefy\.app|book\.teeitup\.(?:com|golf)|cps\.golf)$/iu.test(url.hostname)||
    /%|(?:^|[./_-])(?:auth|sso|captcha|challenge|sign[-_]?in|log[-_]?in|account|checkout|cart|pay|payment|purchase|book|bookings?|reserve|reservations?|confirm|verify|logout)(?:[./_-]|$)/iu.test(url.pathname))
    throw Error("Unsafe website");
  if(independentSite && /(?:^|\.)(?:cityofomaha\.org|omaha\.gov)$/iu.test(url.hostname))
    throw Error("Not an independent venue website");
  url.protocol="https:";return url;
}
export function validOutdoorWebsite(value:string) {
  try{return safeWebsite(value).href===value;}catch{return false;}
}
async function bounded<T>(work:Promise<T>,signal:AbortSignal):Promise<T>{
  signal.throwIfAborted();let abort:(()=>void)|undefined;
  try{return await Promise.race([work,new Promise<never>((_,reject)=>{abort=()=>reject(Error("Source deadline"));signal.addEventListener("abort",abort,{once:true});})]);}
  finally{if(abort)signal.removeEventListener("abort",abort);}
}
async function readBody(response:Response,limit:number,signal:AbortSignal){
  const declared=response.headers.get("content-length");
  if(declared!==null&&(!/^\d+$/u.test(declared)||Number(declared)>limit))throw Error("Source size");
  if(!response.body)throw Error("Missing body");
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{for(;;){const row=await bounded(reader.read(),signal);if(row.done)break;size+=row.value.byteLength;
    if(size>limit)throw Error("Source size");chunks.push(row.value);}
    return Buffer.concat(chunks).toString("utf8");
  }finally{void reader.cancel().catch(()=>{});try{reader.releaseLock();}catch{/* Cancellation owns pending reads. */}}
}
function distance(a:OutdoorPlaceIdentity,b:{latitude:number;longitude:number}){
  const rad=(n:number)=>n*Math.PI/180,delta=Math.sin(rad(b.latitude-a.latitude)/2)**2+
    Math.cos(rad(a.latitude))*Math.cos(rad(b.latitude))*Math.sin(rad(b.longitude-a.longitude)/2)**2;
  return 6371000*2*Math.atan2(Math.sqrt(delta),Math.sqrt(Math.max(0,1-delta)));
}
function officialMatches(html:string,identity:OutdoorPlaceIdentity){
  const headings:string[]=[];let count=0;
  const titles:string[]=[];
  let gated=false;
  const text=(node:DefaultTreeAdapterMap["node"]):string=>{
    if(++count>30000)throw Error("Source nodes");
    if("tagName" in node){const attr=(name:string)=>node.attrs.find(row=>row.name===name)?.value;
      if(["script","style","template","noscript","svg"].includes(node.tagName)||attr("hidden")!==undefined||attr("inert")!==undefined||
        attr("aria-hidden")?.toLowerCase()==="true"||/display\s*:\s*none|visibility\s*:\s*hidden|(?:^|;)\s*opacity\s*:\s*0(?:\.0*)?\s*(?:!important\s*)?(?:;|$)/iu.test(attr("style")??"")||
        /(?:^|\s)(?:hidden|d-none|invisible|visually-hidden|sr-only|screen-reader-only|screen-reader-text|hide)(?:\s|$)/iu.test(attr("class")??""))return "";
      if((node.tagName==="input" && attr("type")?.toLowerCase()==="password") ||
          (node.tagName==="meta" && attr("http-equiv")?.toLowerCase()==="refresh") ||
          (node.tagName==="iframe" && /captcha|turnstile|challenge/iu.test(attr("src")??"")))gated=true;}
    if("value" in node)return node.value;
    const value="childNodes" in node?node.childNodes.map(text).join(" ").replace(/\s+/gu," ").trim():"";
    if("tagName" in node&&["title","h1","h2"].includes(node.tagName))headings.push(value);
    if("tagName" in node && ["h1","title"].includes(node.tagName)) titles.push(value);
    // A separate member navigation link is neither a gate nor public evidence.
    // Do not include the page title in the visible street or access proof.
    if("tagName" in node && (node.tagName==="head" ||
      node.tagName==="a" && /^members? (?:sign[ -]?in|log[ -]?in)$/iu.test(value))) return "";
    return value;
  };
  if(!/<\/body\s*>/iu.test(html)||!/<\/html\s*>/iu.test(html))return false;
  const visible=text(parse(html)),address=completeUSAddress(identity.address!);
  // A replacement must identify this venue on its own. A directory card,
  // sign-in wall or browser verification page is not an alternative site.
  const separator=/\s+(?:\||[•–—-])\s+/u;
  const namesVenue=(heading:string)=>heading.split(separator).some(part=>
    key(part)===key(identity.name) || key(part.replace(/^welcome to\s+/iu,""))===key(identity.name));
  if(gated || !titles.some(namesVenue) ||
      titles.some(title=>!namesVenue(title) && !/^(?:home|welcome)$/iu.test(title)) ||
      headings.some(heading=>heading.split(separator).some(part=>
        /\bgolf (?:club|course|center|links|resort)s?\b/iu.test(part) && !namesVenue(part))) ||
      /\b(?:sign[ -]?in|log[ -]?in|captcha|recaptcha|turnstile|checking your browser|verify (?:that )?you(?: are|'re) human|access denied|security (?:verification|check)|waiting room|just a moment)\b/iu.test([visible,...titles].join(" ")))return false;
  if(!address)return false;
  const expected=locationKey(`${address.street} ${address.locality} ${address.region} ${address.postalCode}`);
  return (` ${locationKey(visible)} `).includes(` ${expected} `)&&
    /\b(?:public|municipal) golf (?:course|club)\b|\bopen to (?:the )?public\b/iu.test(visible)&&
    /\bgolf (?:course|club)\b/iu.test(visible)&&
    !/\b(?:members?[ -]only|private (?:golf )?(?:course|club)|(?:not open|closed) to (?:the )?public|no public (?:golf|access|play))\b/iu.test([visible,...titles].join(" "));
}

/** Research only: exact provider identity and an independently corroborated
 * public website. Never renames, enrolls, activates or changes access facts. */
export async function inspectOutdoorPlaceIdentity(input:OutdoorPlaceIdentity,deps:OutdoorPlaceIdentityDependencies={}):Promise<OutdoorPlaceIdentityResult>{
  const supplied=identitySchema.safeParse(input);if(!supplied.success)return {kind:"NO_CORROBORATED_VENUE"};
  const identity=supplied.data;
  const id=placeId(identity.googlePlaceId),address=identity.address&&completeUSAddress(identity.address);
  if(!id||!/^[A-Za-z0-9_-]{10,200}$/u.test(id)||!address&&!literalAddress(identity.address)||identity.name.length<2||identity.name.length>200||
    !Number.isFinite(identity.latitude)||Math.abs(identity.latitude)>90||!Number.isFinite(identity.longitude)||Math.abs(identity.longitude)>180)
    return {kind:"NO_CORROBORATED_VENUE"};
  const apiKey=getGooglePlacesApiKey();if(!apiKey)return {kind:"SOURCE_UNAVAILABLE"};
  const remaining=Math.min(20000,(deps.deadlineAt?.getTime()??Infinity)-Date.now());
  if(!Number.isFinite(remaining)||remaining<=0)return {kind:"SOURCE_UNAVAILABLE"};
  const signal=AbortSignal.any([AbortSignal.timeout(Math.max(1,Math.ceil(remaining))),...(deps.signal?[deps.signal]:[])]);
  try{
    signal.throwIfAborted();
    const response=await bounded((deps.googleFetch??fetch)(`https://places.googleapis.com/v1/places/${encodeURIComponent(id)}`,{
      method:"GET",cache:"no-store",credentials:"omit",redirect:"error",signal,headers:{"X-Goog-Api-Key":apiKey,
        "X-Goog-FieldMask":"id,displayName,formattedAddress,location,types,primaryType,businessStatus,websiteUri,googleMapsTypeLabel"}}),signal);
    if(response.status===404){void response.body?.cancel().catch(()=>{});return {kind:"NO_CORROBORATED_VENUE"};}
    if(!response.ok||!/^application\/json(?:;|$)/iu.test(response.headers.get("content-type")??"")){
      void response.body?.cancel().catch(()=>{});throw Error("Place unavailable");}
    const place=placeSchema.parse(JSON.parse(await readBody(response,64000,signal)));
    const providerAddress=completeUSAddress(place.formattedAddress);
    const addressMatches=address?JSON.stringify(providerAddress)===JSON.stringify(address):
      !providerAddress&&literalAddress(identity.address)!==null&&literalAddress(identity.address)===literalAddress(place.formattedAddress);
    if(place.id!==id||key(place.displayName.text)!==key(identity.name)||!addressMatches||distance(identity,place.location)>175)
      return {kind:"PLACE_IDENTITY_CHANGED"};
    if(place.businessStatus==="CLOSED_PERMANENTLY"||filterPublicGolfCoursePlaces([{...place,businessStatus:"OPERATIONAL"}]).length!==1)
      return {kind:"NO_CORROBORATED_VENUE"};
    if(place.businessStatus==="CLOSED_TEMPORARILY")return {kind:"PLACE_TEMPORARILY_CLOSED"};
    if(!place.websiteUri)return {kind:"PLACE_WITHOUT_WEBSITE"};
    // A city website is not a replacement. A confirmed, operating public
    // venue can still be checked in the independent municipal tee sheet.
    if(deps.independentOmahaSite && address && place.businessStatus==="OPERATIONAL" &&
        /, Omaha, NE 68\d{3}, USA$/.test(identity.address??"") &&
        /^https?:\/\/parks\.(?:omaha\.gov|cityofomaha\.org)\/[a-z0-9/_-]*$/iu.test(place.websiteUri)) {
      deps.onCityWebsite?.();
      return {kind:"NO_CORROBORATED_VENUE"};
    }
    // A literal map-area address can establish an exact no-site observation.
    // It never supplies the independent physical-street proof for a website.
    if(!address)return {kind:"NO_CORROBORATED_VENUE"};
    const checkSite=(value:string)=>safeWebsite(value,deps.independentOmahaSite);
    let website:URL;try{website=checkSite(place.websiteUri);}catch{return {kind:"NO_CORROBORATED_VENUE"};}
    const root=website.origin;
    const publicFetch=deps.publicFetch??createAddressPinnedPublicFetchTransport({parseUrl:value=>{
      const url=checkSite(value);if(url.origin!==root)throw Error("Source left origin");return url;
    },maxResponseBytes:1000000,timeoutMs:8000,redirectLimit:0});
    for(let redirects=0;redirects<=2;redirects++){
      const page=await bounded(publicFetch(website.href,{method:"GET",cache:"no-store",credentials:"omit",redirect:"manual",signal,
        headers:{Accept:"text/html"}}),signal);
      if(page.status>=300&&page.status<400){const location=page.headers.get("location");void page.body?.cancel().catch(()=>{});
        if(!location||redirects===2)throw Error("Source redirect");const next=checkSite(new URL(location,website).href);
        if(next.origin!==root)throw Error("Source left origin");website=next;continue;}
      if(page.status!==200||!/^text\/html(?:;|$)/iu.test(page.headers.get("content-type")??"")||page.url&&page.url!==website.href){
        void page.body?.cancel().catch(()=>{});throw Error("Source unavailable");}
      return officialMatches(await readBody(page,1000000,signal),identity)?{kind:"MATCHING_OFFICIAL_WEBSITE",website:website.href}:{kind:"NO_CORROBORATED_VENUE"};
    }
    return {kind:"SOURCE_UNAVAILABLE"};
  }catch{return {kind:"SOURCE_UNAVAILABLE"};}
}
