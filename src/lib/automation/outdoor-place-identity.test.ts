import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {inspectOutdoorPlaceIdentity} from "./outdoor-place-identity";

const identity={name:"Five-Hole Golf Course",address:"100 Main St, Example, CT 06066, USA",googlePlaceId:"ChIJ"+"a".repeat(24),latitude:41.2,longitude:-73.1};
const place=()=>({id:identity.googlePlaceId,displayName:{text:identity.name},formattedAddress:identity.address,
  location:{latitude:identity.latitude,longitude:identity.longitude},primaryType:"golf_course",types:["golf_course","establishment"],
  businessStatus:"OPERATIONAL",websiteUri:"https://course.example/"});
const html=()=>`<html><head><title>${identity.name} | Official Site</title></head><body><h1>${identity.name}</h1>
  <p>A public golf course, open to the public.</p><address>100 Main Street, Example, CT 06066</address></body></html>`;
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json"}});
const page=(value=html(),status=200)=>new Response(value,{status,headers:{"content-type":"text/html"}});
beforeEach(()=>vi.stubEnv("GOOGLE_PLACES_API_KEY"," \uFEFFfixture-key "));
afterEach(()=>vi.unstubAllEnvs());
function readers(value:unknown=place(),official=html()){
  return {googleFetch:vi.fn(async()=>json(value)),publicFetch:vi.fn(async()=>page(official))};
}
describe("bounded exact outdoor place identity inspection",()=>{
  it("corroborates explicit public tee times with the exact place, course and street",async()=>{
    const check=(claim:string)=>inspectOutdoorPlaceIdentity(identity,readers(place(),
      html().replace("A public golf course, open to the public.",claim)));
    for(const claim of ["Public tee times available.","Daily-fee golf. Public welcome.","Private lessons available. Public tee times."])
      expect(await check(claim)).toEqual({kind:"MATCHING_OFFICIAL_WEBSITE",website:place().websiteUri});
    for(const claim of ["Private, member-owned Club. Open to the public.","Public tee times unavailable.",
        "Daily fee for carts.","Public welcome. Residents only.","No public tee times.","Open to the public. Members-only."])
      expect(await check(claim)).toEqual({kind:"NO_CORROBORATED_VENUE"});
  });
  it("recognizes only a matching operating city listing and never loads the city site again",async()=>{
    const c={...identity,name:"Steve Hogan Golf Course",address:"6315 N 30th St, Omaha, NE 68111, USA"};
    const row={...place(),displayName:{text:c.name},formattedAddress:c.address,
      websiteUri:"https://parks.omaha.gov/golf-course/"};
    const check=vi.fn();
    for(const item of [row,{...row,businessStatus:"CLOSED_TEMPORARILY"},{...row,id:"another-place"},
        {...row,formattedAddress:identity.address},{...row,websiteUri:"https://parks.omaha.gov/golf?token=no"}]){
      const deps=readers(item);
      await inspectOutdoorPlaceIdentity(c,{...deps,independentOmahaSite:true,onCityWebsite:check});
      expect(deps.publicFetch).not.toHaveBeenCalled();
    }
    expect(check).toHaveBeenCalledTimes(1);
  });
  it("accepts a neutral home title or welcome heading only with an exact venue title or H1",async()=>{
    const welcome=html().replace("<h1>","<h1>Welcome to ");
    const home=welcome.replace(/<title>.*?<\/title>/u,"<title>Home</title>");
    for(const body of [welcome,home]) {
      expect(await inspectOutdoorPlaceIdentity(identity,readers(place(),body))).toEqual({kind:"MATCHING_OFFICIAL_WEBSITE",website:place().websiteUri});
    }
    for(const body of [home.replaceAll("h1>","h2>"),home.replace("Welcome to","Welcome to Other"),
      home.replace("Home","City golf directory"),home.replace("Home","Sign in")]) {
      expect(await inspectOutdoorPlaceIdentity(identity,readers(place(),body))).toEqual({kind:"NO_CORROBORATED_VENUE"});
    }
  });
  it("recognizes a newly listed course site with a spaced title and a separate member link",async()=>{
    const body=html().replace(" | Official Site"," - Official Site").replace(/<h1>.*?<\/h1>/u,
      '<nav><a href="/members/login">Member login</a></nav>');
    const deps=readers(place(),body);
    expect(await inspectOutdoorPlaceIdentity(identity,deps)).toEqual({kind:"MATCHING_OFFICIAL_WEBSITE",website:place().websiteUri});
    expect(deps.publicFetch).toHaveBeenCalledOnce();
  });
  it.each(["<h1>Golf course directory</h1>","<h2>Other Golf Club</h2>","<p>This golf course is not open to the public.</p>",
    "<p>Members-only golf course</p>","<p>Private club</p>","<p>Closed to the public</p>",
    "<input type=password>","<meta http-equiv=refresh content='0;url=/account'>",
    "<iframe src='/captcha'></iframe>","<p>Sign in to proceed</p>","<p>Verify you are human</p>"])(
    "does not recover a first site from contradictory or gated evidence (%s)",async markup=>{
      const body=html().replace("</body>",markup+"</body>");
      expect(await inspectOutdoorPlaceIdentity(identity,readers(place(),body))).toEqual({kind:"NO_CORROBORATED_VENUE"});
    });
  it("does not use a directory card, a hidden heading or hidden public status to prove a first site",async()=>{
    for(const body of [
      html().replace(/<title>.*?<\/title>/u,"<title>Golf directory</title>").replaceAll("h1>","h2>"),
      html().replace(/<title>.*?<\/title>/u,"").replace("<h1>",'<h1 class="d-none">'),
      html().replace("<p>",'<p style="opacity: 0">'),
      html().replace("<address>",'<address class="visually-hidden">'),
    ]) expect(await inspectOutdoorPlaceIdentity(identity,readers(place(),body))).toEqual({kind:"NO_CORROBORATED_VENUE"});
  });
  it.each(["https://course.example/login.php","https://course.example/sso/start","https://course.example/checkout.html",
    "https://course.example/challenge","https://course.example/reservations/new","https://www.chronogolf.com/club/demo",
    "https://town.cps.golf/","https://www.golfnow.com/courses/demo"])("never requests a restricted or provider page as a first site (%s)",async websiteUri=>{
      const deps=readers({...place(),websiteUri});
      expect(await inspectOutdoorPlaceIdentity(identity,deps)).toEqual({kind:"NO_CORROBORATED_VENUE"});
      expect(deps.publicFetch).not.toHaveBeenCalled();
    });
  it.each(["title","h1"])("accepts a spaced title separator on an independent venue %s",async tag=>{
    const h=html().replace(/<title>.+?<\/title>/,"").replace(/<h1>.+?<\/h1>/,
      "<"+tag+">Five-Hole Golf Course - Official Site</"+tag+">");
    const check=(body:string)=>inspectOutdoorPlaceIdentity(identity,{...readers(place(),body),independentOmahaSite:true});
    expect(await check(h)).toEqual({kind:"MATCHING_OFFICIAL_WEBSITE",website:"https://course.example/"});
    for(const other of [h.replace("100 Main","200 Main"),h.replace("Official Site","Other Golf Club"),
      h.replace("Official Site","Sign in"),h.replace("Five-Hole","Five-Other")]){
      expect(await check(other)).toEqual({kind:"NO_CORROBORATED_VENUE"});
    }
  });
  it.each(["https://parks.omaha.gov/golf-course/","http://parks.cityofomaha.org/venues/","https://www.parks.omaha.gov/",
    "https://course.example/login.php","https://course.example/challenge/start","https://town.cps.golf/"])(
    "never requests a city, booking or gated page during independent site recovery (%s)",async websiteUri=>{
      const deps=readers({...place(),websiteUri});
      expect(await inspectOutdoorPlaceIdentity(identity,{...deps,independentOmahaSite:true})).toEqual({kind:"NO_CORROBORATED_VENUE"});
      expect(deps.googleFetch).toHaveBeenCalledTimes(1);
      expect(deps.publicFetch).not.toHaveBeenCalled();
    });
  it.each(["<h2>Other Golf Course</h2>","<h1>Omaha directory</h1>","<form><input type=password></form>",
    "<p>Sign in to proceed</p>","<p>Verify you are human</p>","<iframe src='/captcha'></iframe>",
    "<meta http-equiv='refresh' content='0;url=/login'>"])("rejects competing or gated site evidence (%s)",async markup=>{
    const deps=readers(place(),html().replace("</body>",markup+"</body>"));
    expect(await inspectOutdoorPlaceIdentity(identity,{...deps,independentOmahaSite:true})).toEqual({kind:"NO_CORROBORATED_VENUE"});
  });
  it("stops a public venue redirect back to the city before a second request",async()=>{
    const deps=readers();
    deps.publicFetch.mockResolvedValueOnce(new Response(null,{status:302,headers:{location:"https://parks.omaha.gov/golf-course/"}}));
    expect(await inspectOutdoorPlaceIdentity(identity,{...deps,independentOmahaSite:true})).toEqual({kind:"SOURCE_UNAVAILABLE"});
    expect(deps.publicFetch).toHaveBeenCalledTimes(1);
  });
  it("returns only an independently corroborated website through two fixed signed-out GETs",async()=>{
    const deps=readers();expect(await inspectOutdoorPlaceIdentity(identity,deps)).toEqual({kind:"MATCHING_OFFICIAL_WEBSITE",website:"https://course.example/"});
    expect(deps.googleFetch).toHaveBeenCalledExactlyOnceWith(`https://places.googleapis.com/v1/places/${identity.googlePlaceId}`,expect.objectContaining({
      method:"GET",redirect:"error",credentials:"omit",cache:"no-store",headers:expect.objectContaining({"X-Goog-FieldMask":expect.stringContaining("formattedAddress")})}));
    expect(deps.publicFetch).toHaveBeenCalledExactlyOnceWith("https://course.example/",expect.objectContaining({method:"GET",redirect:"manual",credentials:"omit"}));
  });
  it.each(["OPERATIONAL","CLOSED_TEMPORARILY","CLOSED_PERMANENTLY"])("keeps exact %s without a website distinct",async businessStatus=>{
    const value=place();delete (value as Partial<typeof value>).websiteUri;value.businessStatus=businessStatus;
    const deps=readers(value);expect(await inspectOutdoorPlaceIdentity(identity,deps)).toEqual({kind:businessStatus==="OPERATIONAL"?
      "PLACE_WITHOUT_WEBSITE":businessStatus==="CLOSED_TEMPORARILY"?"PLACE_TEMPORARILY_CLOSED":"NO_CORROBORATED_VENUE"});
    expect(deps.publicFetch).not.toHaveBeenCalled();
  });
  it("recognizes an exact operational non-street map address without using it to attach a website",async()=>{
    const address="John E. Kirkpatrick, Oklahoma City, OK 73107, USA",source={...identity,address};
    const value={...place(),formattedAddress:address};delete (value as Partial<typeof value>).websiteUri;
    const deps=readers(value);
    expect(await inspectOutdoorPlaceIdentity(source,deps)).toEqual({kind:"PLACE_WITHOUT_WEBSITE"});
    expect(deps.publicFetch).not.toHaveBeenCalled();
    const changed=readers({...value,formattedAddress:address.replace("73107","73108")});
    expect(await inspectOutdoorPlaceIdentity(source,changed)).toEqual({kind:"PLACE_IDENTITY_CHANGED"});
    const website=readers({...value,websiteUri:"https://course.example/"});
    expect(await inspectOutdoorPlaceIdentity(source,website)).toEqual({kind:"NO_CORROBORATED_VENUE"});
    expect(website.publicFetch).not.toHaveBeenCalled();
  });
  it.each(["id","name","address","location"])("refuses changed provider %s, including temporarily closed records",async mode=>{
    const value=place();value.businessStatus="CLOSED_TEMPORARILY";
    if(mode==="id")value.id="ChIJ"+"b".repeat(24);
    if(mode==="name")value.displayName.text="Another Golf Course";
    if(mode==="address")value.formattedAddress="101 Main St, Example, CT 06066, USA";
    if(mode==="location")value.location.latitude+=0.01;
    const deps=readers(value);expect(await inspectOutdoorPlaceIdentity(identity,deps)).toEqual({kind:"PLACE_IDENTITY_CHANGED"});
    expect(deps.publicFetch).not.toHaveBeenCalled();
  });
  it.each(["store","missing-golf-type","private","simulator","closed"])("does not promote invalid public-golf shape %s",async mode=>{
    const value=place();
    if(mode==="store")value.primaryType="store";
    if(mode==="missing-golf-type")value.types=["establishment"];
    if(mode==="private")Object.assign(value,{googleMapsTypeLabel:{text:"Private Golf Course"}});
    if(mode==="simulator")value.primaryType="indoor_golf_course";
    if(mode==="closed")value.businessStatus="CLOSED_PERMANENTLY";
    const deps=readers(value);expect(await inspectOutdoorPlaceIdentity(identity,deps)).toEqual({kind:"NO_CORROBORATED_VENUE"});
    expect(deps.publicFetch).not.toHaveBeenCalled();
  });
  it.each(["https://127.0.0.1/","https://localhost/","https://course.internal/","https://user:private@course.example/",
    "https://course.example/?token=private","https://course.example/login","https://course.example/checkout",
    "https://course.example/%63heckout","javascript:alert(1)"])("never requests unsafe provider website %s",async websiteUri=>{
    const deps=readers({...place(),websiteUri});expect(await inspectOutdoorPlaceIdentity(identity,deps)).toEqual({kind:"NO_CORROBORATED_VENUE"});
    expect(deps.publicFetch).not.toHaveBeenCalled();
  });
  it.each(["name","address","public","hidden","truncated","contradiction"])("requires independent official %s evidence",async mode=>{
    let official=html();
    if(mode==="name")official=official.replaceAll(identity.name,"Other Course");
    if(mode==="address")official=official.replace("100 Main Street","101 Main Street");
    if(mode==="public")official=official.replace("A public golf course, open to the public.","Golf lessons available.");
    if(mode==="hidden")official=official.replace("<address>","<address hidden>");
    if(mode==="truncated")official=official.replace("</html>","");
    if(mode==="contradiction")official=official.replace("</body>","<p>Members only private golf club.</p></body>");
    expect(await inspectOutdoorPlaceIdentity(identity,readers(place(),official))).toEqual({kind:"NO_CORROBORATED_VENUE"});
  });
  it("permits bounded same-origin public redirects but not login or origin changes",async()=>{
    for(const target of ["/course/","/login","https://other.example/"]){
      const deps=readers();deps.publicFetch.mockResolvedValueOnce(new Response(null,{status:302,headers:{location:target}}));
      expect(await inspectOutdoorPlaceIdentity(identity,deps)).toEqual(target==="/course/"?
        {kind:"MATCHING_OFFICIAL_WEBSITE",website:"https://course.example/course/"}:{kind:"SOURCE_UNAVAILABLE"});
      expect(deps.publicFetch).toHaveBeenCalledTimes(target==="/course/"?2:1);
    }
  });
  it("bounds failures, malformed bodies and redirects without returning provider errors",async()=>{
    const missing=readers();missing.googleFetch.mockResolvedValueOnce(json({},404));
    expect(await inspectOutdoorPlaceIdentity(identity,missing)).toEqual({kind:"NO_CORROBORATED_VENUE"});
    const malformed=readers({private:"PRIVATE_PROVIDER_DATA"});expect(await inspectOutdoorPlaceIdentity(identity,malformed)).toEqual({kind:"SOURCE_UNAVAILABLE"});
    const huge=readers();huge.googleFetch.mockResolvedValueOnce(new Response("x".repeat(64001),{headers:{"content-type":"application/json"}}));
    expect(await inspectOutdoorPlaceIdentity(identity,huge)).toEqual({kind:"SOURCE_UNAVAILABLE"});
    const loop=readers();loop.publicFetch.mockImplementation(async()=>new Response(null,{status:302,headers:{location:"/course/"}}));
    expect(await inspectOutdoorPlaceIdentity(identity,loop)).toEqual({kind:"SOURCE_UNAVAILABLE"});expect(loop.publicFetch).toHaveBeenCalledTimes(3);
  });
  it("does no work without configuration or valid identity, and respects an aborted deadline",async()=>{
    const deps=readers();vi.stubEnv("GOOGLE_PLACES_API_KEY","");
    expect(await inspectOutdoorPlaceIdentity(identity,deps)).toEqual({kind:"SOURCE_UNAVAILABLE"});expect(deps.googleFetch).not.toHaveBeenCalled();
    vi.stubEnv("GOOGLE_PLACES_API_KEY","fixture-key");
    expect(await inspectOutdoorPlaceIdentity({...identity,googlePlaceId:"../private"},deps)).toEqual({kind:"NO_CORROBORATED_VENUE"});
    expect(await inspectOutdoorPlaceIdentity(identity,{...deps,signal:AbortSignal.abort()})).toEqual({kind:"SOURCE_UNAVAILABLE"});
    expect(deps.publicFetch).not.toHaveBeenCalled();
  });
  it("bounds an unresponsive provider operation and suppresses every independent follow-up",async()=>{
    const controller=new AbortController(),publicFetch=vi.fn(async()=>page());
    const googleFetch=vi.fn(async()=>new Promise<Response>(()=>{}));
    const pending=inspectOutdoorPlaceIdentity(identity,{googleFetch,publicFetch,signal:controller.signal});
    controller.abort();expect(await pending).toEqual({kind:"SOURCE_UNAVAILABLE"});
    expect(publicFetch).not.toHaveBeenCalled();
  });
});
