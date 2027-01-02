it("reads only available online times within The Meadows after a dated search",async()=>{
  const url="https://moorheadgolf.activityreg.com/teeTimes";
  const reader=runInNewContext(readFileSync("tools/local-chrome-reader/public-sheet-reader.js","utf8")+"\nTeeTimeSpotPublicSheetReader",{URL});
  const job={courseKey:"meadows",targetDate:"2026-12-23",players:2,bookingUrl:url,courseName:"The Meadows"};
  const el={getBoundingClientRect:()=>({width:20}),getAttribute:()=>null,classList:{contains:()=>false}};
  const card={innerText:"Time\n1:05 PM\nAvailability\n3/4\nSign Up",querySelectorAll:()=>[1]};
  const signup={...el,innerText:"Sign Up",parentElement:card};
  const area={innerText:"The Meadows\n"+card.innerText,querySelectorAll:()=>[signup]};
  const heading={...el,innerText:"The Meadows",parentElement:area};
  const results="Available Tee Times\nBack to find\n"+area.innerText+"\nVillage Green\nTime 4:00 PM";
  const body={innerText:results};
  const back={...el,innerText:"Back to find",click:()=>{body.innerText="Moorhead Golf Courses\nThe Meadows\nVillage Green\nDate\nDesired Time\nAll\nSearch"}};
  const search={...el,innerText:"Search",click:()=>{body.innerText=results}};
  const doc={body,querySelector:()=>({checked:true}),querySelectorAll:(s:string)=>s==="button"?[back,search]:
    s.startsWith("input")?[{...el,value:"12/23/2026"}]:s===".ui.header"?[heading]:
      [heading,{...el,innerText:"The Meadows",parentElement:heading} ]};
  expect(reader.readSnapshot(doc,url,job).status).toBe("PAGE_MISMATCH");
  expect(reader.failureSnapshot(job,url,"READER_ERROR")).toMatchObject({status:"READER_ERROR",slots:[],
    pageTitle:job.courseName,readerVersion:"public-sheet-v6"});
  expect(reader.failureSnapshot(job,url,"NO_AVAILABILITY")).toBeNull();
  expect(reader.failureSnapshot(job,url+"?other","READER_ERROR")).toBeNull();
  await reader.selectCalendarDate(doc,job,()=>url,Date.now()+1000,async()=>{throw Error("wait")});
  const result=reader.readSnapshot(doc,url,job);
  expect(result.slots).toMatchObject([{startsAtLocal:"2026-12-23T13:05:00",availableSpots:3,holes:[]}]);
  expect(localReaderResultSchema.parse({...result,jobId:"trial"}).slots).toHaveLength(1);
  job.players=4;
  expect(reader.readSnapshot(doc,url,job).status).toBe("NO_AVAILABILITY");
  signup.innerText="Call Course";
  expect(reader.readSnapshot(doc,url,job).status).toBe("READER_ERROR");
  area.innerText="The Meadows\nThere are no available tee times based on the selected filters.";
  expect(reader.readSnapshot(doc,url,job).status).toBe("NO_AVAILABILITY");
});

it.each(["ready","replaced picker","reset date","same input reset","persistent reset","wrong course","challenge","disabled day","wrong date"])(
  "recovers a remounted Meadows date picker without trusting the prior result (%s)",async scenario=>{
    const url="https://moorheadgolf.activityreg.com/teeTimes";
    const job={courseKey:"meadows",targetDate:"2026-12-29",players:2,bookingUrl:url,courseName:"The Meadows"};
    const el={getBoundingClientRect:()=>({width:24}),getAttribute:()=>null};
    const form="Moorhead Golf Courses\nThe Meadows\nVillage Green\nDate\nDesired Time\nAll\nSearch";
    const area={innerText:"The Meadows\nThere are no available tee times based on the selected filters."};
    const title={...el,innerText:"The Meadows",parentElement:area};
    const body={innerText:form+"\nAvailable Tee Times\n"+area.innerText};
    let now=10000,opened=false,opens=0,clicks=0,searches=0;
    let input={...el,value:"12/28/2026"};
    const picker={...el,click:()=>{
      opens++;
      if(scenario==="replaced picker" && opens===1) input={...input};
      else opened=true;
    }};
    const day={...el,disabled:scenario==="disabled day",
      getAttribute:(attr:string)=>attr!=="aria-label"?null:scenario==="wrong date"?
        "Choose Sunday, November 29th, 2026":"Choose Tuesday, December 29th, 2026",
      click:()=>{
        clicks++;
        opened=false;
        if(scenario==="same input reset" && clicks===1) return;
        if(scenario==="challenge") body.innerText+="\nVerify you are human";
        if(scenario==="persistent reset" || (scenario==="reset date" && clicks===1)) input={...input};
        else input.value="12/29/2026";
      }};
    const search={...el,innerText:"Search",click:()=>{
      searches++;
      expect(input.value).toBe("12/29/2026");
      title.parentElement={...area};
    }};
    const doc={body,querySelector:()=>({checked:scenario!=="wrong course"}),
      querySelectorAll:(q:string)=>q==="button"?[search]:q===".ui.header"?[title]:
        q.startsWith("input")?[input]:q.includes("datepicker")?[picker]:
        q.includes("gridcell") && opened?[day]:[]};
    class Clock extends Date {static now(){return now;}}
    const reader=runInNewContext(readFileSync("tools/local-chrome-reader/public-sheet-reader.js","utf8")+
      "\nTeeTimeSpotPublicSheetReader",{document:doc,Date:Clock,URL});
    const select=reader.selectCalendarDate(doc,job,()=>url,now+25000,async(ms:number)=>{now+=ms});
    if(["ready","replaced picker","reset date","same input reset"].includes(scenario)) {
      await select;
      expect(searches).toBe(1);
      expect(opens).toBe(scenario==="ready"?1:2);
      expect(reader.readSnapshot(doc,url,job).status).toBe("NO_AVAILABILITY");
    } else {
      await expect(select).rejects.toThrow();
      expect(searches).toBe(0);
      const failure=reader.failureSnapshot(job,url,"READER_ERROR");
      expect(failure).toMatchObject({status:"READER_ERROR",slots:[]});
      expect(localReaderResultSchema.parse({...failure,jobId:"test"}).renderFlags).toMatch(/^[01]01[01]{3}0$/);
      if(scenario==="persistent reset") expect(failure.renderFlags).toBe("0011110");
      if(scenario==="disabled day" || scenario==="wrong date") expect(clicks).toBe(0);
    }
    expect(opens).toBeLessThanOrEqual(2);
    expect(clicks).toBeLessThanOrEqual(2);
  });

it("stops on a public sheet access block before selecting a day",async()=>{
  const reader=runInNewContext(readFileSync("tools/local-chrome-reader/public-sheet-reader.js","utf8")+"\nTeeTimeSpotPublicSheetReader");
  const url="https://moorheadgolf.activityreg.com/teeTimes";
  const job={courseKey:"meadows",targetDate:"2026-12-29",players:2,bookingUrl:url,courseName:"The Meadows"};
  const doc={body:{innerText:"Sorry, you have been blocked. You are unable to access ActivityReg. This site uses a security service."}};
  expect(reader.isAccessChallenge(doc)).toBe(true);
  await expect(reader.selectCalendarDate(doc,job,()=>url,Date.now()+1000,async()=>{throw Error("wait")}))
    .rejects.toThrow("Public calendar unavailable");
  expect(reader.failureSnapshot(job,url,"ACCESS_CHALLENGE")).toMatchObject({status:"ACCESS_CHALLENGE",slots:[]});
  for(const innerText of ["Unable to access that tee time","Calendar blocked for an event","Security service contact","No times available."])
    expect(reader.isAccessChallenge({body:{innerText}})).toBe(false);
});

it("requires a refreshed Meadows result when desktop filters remain mounted",async()=>{
  const url="https://moorheadgolf.activityreg.com/teeTimes";
  const reader=runInNewContext(readFileSync("tools/local-chrome-reader/public-sheet-reader.js","utf8")+"\nTeeTimeSpotPublicSheetReader",{URL});
  const job={courseKey:"meadows",targetDate:"2026-12-24",players:2,bookingUrl:url,courseName:"The Meadows"};
  const el={getBoundingClientRect:()=>({width:20}),getAttribute:()=>null};
  const input={...el,value:"12/24/2026"};
  const area={innerText:"The Meadows\nThere are no available tee times based on the selected filters."};
  const title={...el,innerText:"The Meadows",parentElement:area};
  const search={...el,innerText:"Search",click:()=>{}};
  const doc={body:{innerText:"Moorhead Golf Courses\nThe Meadows\nVillage Green\nDate\nDesired Time\nAll\nSearch\nAvailable Tee Times\n"+area.innerText},
    querySelector:()=>({checked:true}),querySelectorAll:(q:string)=>q==="button"?[search]:q===".ui.header"?[title]:[input]};
  const select=()=>reader.selectCalendarDate(doc,job,()=>url,Date.now()+1000,async()=>{throw Error("no refresh")});
  await expect(select()).rejects.toThrow("no refresh");
  const entry={startTime:1,initiatorType:"fetch",responseStatus:200,responseEnd:3,name:"https://moorheadgolf.activityreg.com/teeTimes"};
  Object.assign(doc,{defaultView:{performance:{now:()=>2,getEntriesByType:()=>[entry]}}});
  await expect(select()).rejects.toThrow("no refresh");
  entry.startTime=2;
  entry.responseStatus=500;
  await expect(select()).rejects.toThrow("no refresh");
  entry.responseStatus=200;
  await select();
  expect(reader.readSnapshot(doc,url,job).status).toBe("NO_AVAILABILITY");
  search.click=()=>{title.parentElement={...area}};
  await select();
  expect(reader.readSnapshot(doc,url,job).status).toBe("NO_AVAILABILITY");
  input.value="12/23/2026";
  expect(reader.readSnapshot(doc,url,job).status).toBe("PAGE_MISMATCH");
});

function lakesideJanuary() {
  const targetDate="2027-01-01",url=getLocalReaderJobUrl("lakeside",targetDate,2);
  const job={courseKey:"lakeside" as const,targetDate,players:2,bookingUrl:url,courseName:"Lakeside Village Golf & Athltc",
    id:"january",requestedAt:"2026-12-31T12:00:00.000Z",expiresAt:"2026-12-31T12:05:00.000Z",cardTextIncludes:[],
    requiredCapability:{key:"PUBLIC_SHEET_RENDERED",parserVersion:1}};
  const name="Lakeside Village Golf & Athletic Club";
  const label="Showing Tee Times for: "+name+" on Fri, Jan 1";
  const headers=[label];
  const days=["Friday, January 1, 2027"];
  const scrollIntoView=vi.fn(),hidden=vi.fn(),scrollBy=vi.fn(),click=vi.fn();
  const card=(innerText:string,visible=true)=>({innerText:"3:12 PM",closest:()=>({innerText,click}),
    getClientRects:()=>visible?[{}]:[],scrollIntoView:visible?scrollIntoView:hidden});
  const cards=[...Array.from({length:22},()=>card("DAILY DEAL")),card("DAILY DEAL",false)];
  const doc={hidden:false,title:name+" Tee Times - Fayetteville, AR | GolfNow",
    body:{innerText:"200 Village Lake Dr, Fayetteville, Arkansas, 72703"},
    querySelector:(q:string)=>q==="h1"?{innerText:name}:{value:name},
    querySelectorAll:(q:string)=>q==="time"?cards:(q==="h2"?headers:days).map(innerText=>({innerText}))};
  const reader=runInNewContext(readFileSync("tools/local-chrome-reader/public-sheet-reader.js","utf8")+"\nTeeTimeSpotLakesideReader",{document:doc});
  const win={innerHeight:840,scrollBy,location:{href:url}};
  return {job,url,label,headers,days,card,cards,click,doc,reader,win,scrollIntoView,hidden,scrollBy};
}

it("reveals a dated Lakeside list once and requires real visible time cards after scrolling",async()=>{
  const f=lakesideJanuary();
  f.cards.length=0;
  f.cards.push(f.card("9 / 1-4 /",false));
  expect(f.reader.readSnapshot(f.doc,f.url,f.job)).toMatchObject({status:"READER_ERROR",renderFlags:"1000000"});
  f.win.innerHeight=1400;
  f.scrollBy.mockImplementation(()=>f.cards.push(f.card("9 / 1-4 /")));
  await f.reader.prepareRenderedResults(f.doc,f.win,f.job);
  expect(f.scrollBy).toHaveBeenCalledExactlyOnceWith({top:1000,behavior:"instant"});
  expect(f.hidden).not.toHaveBeenCalled();
  expect(f.click).not.toHaveBeenCalled();
  expect(f.reader.readSnapshot(f.doc,f.url,f.job)).toMatchObject({status:"AVAILABLE",
    slots:[{startsAtLocal:"2027-01-01T15:12:00",availableSpots:4,holes:[9]}]});
  f.days.length=0;
  expect(f.reader.readSnapshot(f.doc,f.url,f.job)).toMatchObject({status:"PAGE_MISMATCH",slots:[]});
});

it("leaves a blank calendar unconfirmed and keeps restricted or unselected pages still",async()=>{
  for(const state of ["empty","session","challenge","date","venue"]) {
    const f=lakesideJanuary();
    f.cards.length=0;
    if(state==="session")f.doc.body.innerText+=" Log out";
    if(state==="challenge")f.doc.body.innerText+=" Checking your browser";
    if(state==="date")f.days.length=0;
    if(state==="venue")f.headers[0]=f.label.replace("Lakeside","Elsewhere");
    await f.reader.prepareRenderedResults(f.doc,f.win,f.job);
    expect(f.scrollBy).toHaveBeenCalledTimes(state==="empty"?1:0);
    expect(f.click).not.toHaveBeenCalled();
    expect(f.reader.readSnapshot(f.doc,f.url,f.job)).toMatchObject({
      status:state==="empty"?"READER_ERROR":"PAGE_MISMATCH",slots:[]});
  }
});

it("distinguishes a Lakeside carousel without capacity from an unsettled page and waits for the public list",async()=>{
  const f=lakesideJanuary();
  const before=f.reader.readSnapshot(f.doc,f.url,f.job);
  expect(before).toMatchObject({status:"READER_ERROR",readerVersion:"public-sheet-v9",slots:[]});
  expect(before.renderFlags).toMatch(/^1[01]{6}$/);
  f.headers[0]=f.label+", 2026";
  const pending=f.reader.failureSnapshot(f.job,f.url,"READER_ERROR");
  expect(pending.renderFlags).toMatch(/^0[01]{6}$/);
  expect(localReaderResultSchema.parse({...pending,jobId:"date"}).slots).toEqual([]);
  f.headers[0]=f.label+", 2027";
  f.scrollBy.mockImplementation(()=>f.cards.push(f.card("9 / 1-4 /")));
  await f.reader.prepareRenderedResults(f.doc,f.win,f.job);
  expect(f.scrollIntoView).toHaveBeenCalledTimes(1);
  expect(f.hidden).not.toHaveBeenCalled();
  expect(f.scrollBy).toHaveBeenCalledTimes(1);
  expect(f.reader.readSnapshot(f.doc,f.url,f.job)).toMatchObject({status:"AVAILABLE",
    slots:[{startsAtLocal:"2027-01-01T15:12:00",availableSpots:4,holes:[9]}]});
  const signed=localReaderResultSchema.parse({...f.reader.readSnapshot(f.doc,f.url,f.job),jobId:f.job.id,
    observedAt:"2026-12-31T12:00:05.000Z"});
  expect(()=>validateLocalReaderResultForJob(f.job,signed)).not.toThrow();
  expect(()=>validateLocalReaderResultForJob(f.job,{...signed,readerVersion:"public-sheet-v5"})).not.toThrow();
  expect(()=>validateLocalReaderResultForJob(f.job,{...signed,readerVersion:"public-sheet-v8"})).not.toThrow();
  expect(()=>validateLocalReaderResultForJob(f.job,{...signed,readerVersion:"public-sheet-v7"})).toThrow();
  expect(f.click).not.toHaveBeenCalled();
});

it("reads only the selected Lakeside facility when the address collapses before the calendar summary",()=>{
  const f=lakesideJanuary();
  f.doc.body.innerText="";
  f.cards.push(f.card("9 / 1-4 /"));
  f.days.push("Friday, January 01, 2027");
  f.headers.push(f.label+", 2027",f.label.replace("Jan 1","Jan 01, 2027"),
    f.label.replace("Fri, Jan 1",f.days[1]));
  const read=()=>f.reader.readSnapshot(f.doc,f.url,f.job);
  expect(read()).toMatchObject({status:"AVAILABLE",slots:[{startsAtLocal:"2027-01-01T15:12:00",availableSpots:4}]});
  f.doc.body.innerText="200 Village Lake Dr, Fayetteville, AR 72703";
  expect(read().status).toBe("AVAILABLE");
  f.doc.body.innerText+=" 501 Other Road, Fayetteville, AR 72703";
  expect(read().status).toBe("PAGE_MISMATCH");
  f.doc.body.innerText="";
  f.doc.querySelector=q=>q==="h1"?{innerText:"Lakeside Village Golf & Athletic Club"}:{value:""};
  expect(read().status).toBe("PAGE_MISMATCH");
});

it("reports a fixed reason without returning the selected course, address or account text",()=>{
  const f=lakesideJanuary();
  const failure=()=>{
    const result=f.reader.failureSnapshot(f.job,f.url,"READER_ERROR");
    expect(result.slots).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("example-private");
    return parseInt(result.renderFlags.slice(1,5),2);
  };
  f.doc.body.innerText="Sign out example-private";
  expect(failure()).toBe(2);
  f.doc.body.innerText="Checking your browser";
  expect(f.reader.isAccessChallenge(f.doc)).toBe(true);
  expect(failure()).toBe(3);
  f.doc.body.innerText="";
  f.headers.push(f.label+", 2026");
  expect(failure()).toBe(5);
  f.headers.pop();
  f.days.length=0;
  expect(failure()).toBe(6);
  f.days.push("Friday, January 02, 2027");
  expect(failure()).toBe(7);
  f.doc.querySelector=q=>q==="h1"?{innerText:"Lakeside Village Golf & Athletic Club"}:{value:"example-private"};
  expect(failure()).toBe(4);
});

it("leaves unconfirmed promotional offers unresolved and never scrolls on a conflicting date or restricted page",async()=>{
  const f=lakesideJanuary();
  f.cards.push(f.card("9 / 1-4 /",false));
  expect(f.reader.countRenderedSlots(f.doc)).toBe(22);
  await f.reader.prepareRenderedResults(f.doc,f.win,f.job);
  expect(f.reader.readSnapshot(f.doc,f.url,f.job)).toMatchObject({status:"READER_ERROR",slots:[]});
  for(const change of ["heading","year","selector","signed in","challenge","other course","url"]){
    const g=lakesideJanuary();
    g.cards.push(g.card("9 / 1-4 /"));
    if(change==="heading")g.headers.push(g.label.replace("Fri, Jan 1","Thu, Dec 31"));
    if(change==="year")g.headers[0]=g.label+", 2026";
    if(change==="selector")g.days.push("Thursday, December 31, 2026");
    if(change==="signed in")g.doc.body.innerText+=" Log Out";
    if(change==="challenge")g.doc.body.innerText+=" Verify you are human";
    if(change==="other course")g.headers[0]=g.label.replace("Lakeside","Elsewhere");
    if(change==="url")g.win.location.href+="-other";
    await g.reader.prepareRenderedResults(g.doc,g.win,g.job);
    expect(g.reader.readSnapshot(g.doc,g.win.location.href,g.job).status,change).toBe("PAGE_MISMATCH");
    expect(g.scrollIntoView).not.toHaveBeenCalled();
    expect(g.scrollBy).not.toHaveBeenCalled();
    expect(g.click).not.toHaveBeenCalled();
  }
});

it("matches the exact Lakeside facility and dated nine-hole cards without counting promotions twice",()=>{
  const reader=runInNewContext(readFileSync("tools/local-chrome-reader/public-sheet-reader.js","utf8")+"\nTeeTimeSpotLakesideReader");
  const url=getLocalReaderJobUrl("lakeside","2026-12-24",2);
  expect(url).toBe("https://www.golfnow.com/tee-times/facility/15905-lakeside-village-golf-athletic-club/search#date=Dec+24+2026");
  const job={courseKey:"lakeside",targetDate:"2026-12-24",players:2,bookingUrl:url,courseName:"Lakeside Village Golf & Athltc"};
  const name="Lakeside Village Golf & Athletic Club";
  const cards=["9 / 1-4 /","DAILY DEAL","9 / 3-4 /"];
  const doc={body:{innerText:"200 Village Lake Dr, Fayetteville, Arkansas, 72703"},
    querySelector:()=>({innerText:name+" in Fayetteville, Arkansas"}),
    querySelectorAll:(q:string)=>q==="time"?cards.map(innerText=>({innerText:"3:12PM",getClientRects:()=>[{}],closest:()=>({innerText})})):
      [{innerText:q==="h2"?"Showing Tee Times for: "+name+" on Thu, Dec 24":"Thursday, December 24, 2026"}]};
  const result=reader.readSnapshot(doc,url,job);
  expect(localReaderResultSchema.parse({...result,jobId:"trial"}).slots).toMatchObject([
    {startsAtLocal:"2026-12-24T15:12:00",holes:[9],availableSpots:4}]);
  expect(reader.isAllowedPageUrl(job,url+"x")).toBe(false);
  const compact={...doc,title:name+" Tee Times - Fayetteville, AR | GolfNow",body:{innerText:""},
    querySelectorAll:(q:string)=>q==="h2"?[]:doc.querySelectorAll(q)};
  expect(reader.readSnapshot(compact,url,job).status).toBe("AVAILABLE");
  expect(reader.readSnapshot({...compact,title:"Other course"},url,job).status).toBe("PAGE_MISMATCH");
  const collapsed={...compact,querySelector:(q:string)=>q==="h1"?{innerText:""}:{value:name}};
  expect(reader.readSnapshot(collapsed,url,job).status).toBe("AVAILABLE");
  expect(reader.readSnapshot({...collapsed,querySelector:()=>({innerText:"",value:"Other"})},url,job).status).toBe("PAGE_MISMATCH");
  compact.body.innerText="501 Other Rd, Fayetteville, AR 72703";
  expect(reader.readSnapshot(compact,url,job).status).toBe("PAGE_MISMATCH");
  const collapsedCards={...doc,querySelectorAll:(q:string)=>q==="time"?
    [{innerText:"8:30AM",getClientRects:()=>[{}],closest:()=>({innerText:"9 Holes",textContent:"9 / 1-4 /"})}]:doc.querySelectorAll(q)};
  expect(reader.readSnapshot(collapsedCards,url,job).slots).toHaveLength(1);
  cards.splice(0,3,"DAILY DEAL");
  expect(reader.readSnapshot(doc,url,job).status).toBe("READER_ERROR");
  doc.body.innerText="";
  expect(reader.readSnapshot(doc,url,job).status).toBe("PAGE_MISMATCH");
});

it("requires a selectable GolfRev time with a visible capacity",()=>{
  const url="https://www.golfrev.com/go/tee_times/?htc=263&courseid=3811&r=1";
  const reader=runInNewContext(readFileSync("tools/local-chrome-reader/public-sheet-reader.js","utf8")+"\nTeeTimeSpotPublicSheetReader",{URL});
  const job={courseKey:"trailhead",targetDate:"2026-12-23",players:2,bookingUrl:url,courseName:"Trailhead Golf Course"};
  const el={getBoundingClientRect:()=>({width:20}),getAttribute:()=>null,classList:{contains:()=>false}};
  const field={...el,innerText:"3 Players"};
  const action={...el,getAttribute:(k:string)=>k==="onclick"?"showBooking()":null};
  const row={...el,innerText:"8:40 AM\n$21\n3 Players",children:[{children:[{children:[{children:[
    {children:[{}, {},field]}]}]}]}],querySelectorAll:()=>[action]};
  const area={innerText:row.innerText,firstElementChild:{children:[row]}};
  const doc={body:{innerText:"Wednesday, December 23, 2026\n"+area.innerText},
    querySelector:(s:string)=>s==="#tee_time_table_container"?area:s==="#date"?{value:"12/23/2026"}:
      {selectedOptions:[{textContent:s==="#player"?"All":job.courseName}]}};
  const result=reader.readSnapshot(doc,url,job);
  expect(result.slots).toMatchObject([{startsAtLocal:"2026-12-23T08:40:00",availableSpots:3}]);
  expect(localReaderResultSchema.parse({...result,jobId:"trial"}).slots).toHaveLength(1);
  job.players=4;
  expect(reader.readSnapshot(doc,url,job).status).toBe("NO_AVAILABILITY");
  field.innerText="unknown";
  expect(reader.readSnapshot(doc,url,job).status).toBe("READER_ERROR");
});

it("waits for the new GolfRev heading and explicit empty notice",async()=>{
  const url="https://www.golfrev.com/go/tee_times/?htc=263&courseid=3811&r=1";
  const job={courseKey:getLocalReaderCourseKey(url),courseName:"Trailhead Golf Course",targetDate:"2026-12-23",players:2,bookingUrl:url};
  const reader=runInNewContext(readFileSync("tools/local-chrome-reader/public-sheet-reader.js","utf8")+"\nTeeTimeSpotPublicSheetReader",{URL});
  const input={value:"12/22/2026"};
  const body={innerText:"Tuesday, December 22, 2026"};
  const next={getBoundingClientRect:()=>({width:32}),getAttribute:()=>null,click:()=>{
    input.value="12/23/2026";
    body.innerText="Wednesday, December 23, 2026\nNo times available on this date. Try another date.";
  }};
  const doc={body,querySelector:(s:string)=>s==="#tee_time_table_container"?{innerText:body.innerText.split("\n").at(-1)}:s==="#date"?input:s==="#nextday"?next:
    {selectedOptions:[{textContent:s==="#player"?"All":job.courseName}]}};
  expect(reader.readSnapshot(doc,url,job).status).toBe("PAGE_MISMATCH");
  await reader.selectCalendarDate(doc,job,()=>url,Date.now()+1000,async()=>{throw Error("unexpected wait")});
  expect(reader.readSnapshot(doc,url,job).status).toBe("NO_AVAILABILITY");
  expect(reader.readSnapshot(doc,url,job).readerVersion).toBe("public-sheet-v7");
  body.innerText="Wednesday, December 23, 2026\nNo times available.";
  expect(reader.readSnapshot(doc,url,job).status).toBe("NO_AVAILABILITY");
  body.innerText="Wednesday, December 23, 2026";
  expect(reader.readSnapshot(doc,url,job).status).toBe("READER_ERROR");
});

function yearEndGolfRev(){
  const url="https://www.golfrev.com/go/tee_times/?htc=73&courseid=2054&fromiframe=yes";
  const job={courseKey:"papillion" as const,courseName:"Eagle Hills Golf Course",targetDate:"2027-01-01",players:2,bookingUrl:url,
    id:"papillion-test",requestedAt:"2026-12-31T12:00:00.000Z",expiresAt:"2026-12-31T12:05:00.000Z",cardTextIncludes:[],
    requiredCapability:{key:"PUBLIC_SHEET_RENDERED",parserVersion:1} as const};
  const field={value:"12/31/2026"},body={innerText:"Thursday, December 31, 2026"};
  const board={innerText:"No times available.",firstElementChild:{}};
  const state={title:"Friday, January 1, 2027",field:"01/01/2027",replace:true,hide:false};
  const next={getBoundingClientRect:()=>({width:32}),getAttribute:()=>null,disabled:false,click:vi.fn(()=>{
    body.innerText=state.title+"\n"+board.innerText;
    field.value=state.field;
    if(state.replace)board.firstElementChild={};
    next.disabled=true;
  })};
  const doc={body,querySelector:(s:string)=>s==="#tee_time_table_container"?board:s==="#date"?field:
    s==="#nextday"?(state.hide&&next.disabled?null:next):s==="#player"||s==="#course"?
      {selectedOptions:[{textContent:s==="#player"?"All":job.courseName}]}:null};
  const reader=runInNewContext(readFileSync("tools/local-chrome-reader/public-sheet-reader.js","utf8")+"\nTeeTimeSpotPublicSheetReader",{URL,document:doc});
  const select=()=>reader.selectCalendarDate(doc,job,()=>url,Date.now()+1000,async()=>{throw Error("still waiting");});
  return {job,reader,doc,board,next,state,url,select};
}

it.each([true,false])("accepts a refreshed final GolfRev date after New Year when the next button is unavailable (hidden %s)",async hidden=>{
  const {job,reader,doc,board,next,state,url,select}=yearEndGolfRev();
  if(hidden)Object.assign(state,{hide:true,title:"Friday, January 01, 2027",field:"1/1/2027"});
  await select();
  expect(next.click).toHaveBeenCalledOnce();
  expect(reader.readSnapshot(doc,url,job)).toMatchObject({readerVersion:"public-sheet-v10",status:"NO_AVAILABILITY",slots:[]});
  const signed=localReaderResultSchema.parse({...reader.readSnapshot(doc,url,job),jobId:job.id,observedAt:"2026-12-31T12:00:05.000Z"});
  expect(()=>validateLocalReaderResultForJob(job,signed)).not.toThrow();
  expect(()=>validateLocalReaderResultForJob(job,{...signed,readerVersion:"public-sheet-v7"})).toThrow();
  board.innerText="Calendar unavailable";
  const failed=reader.readSnapshot(doc,url,job);
  expect(failed).toMatchObject({status:"READER_ERROR",slots:[],renderFlags:"1101101"});
  expect(localReaderResultSchema.parse({...failed,jobId:"trial"}).renderFlags).toBe("1101101");
  expect(()=>validateLocalReaderResultForJob(job,{...failed,jobId:job.id,observedAt:signed.observedAt})).not.toThrow();
  expect(localReaderResultSchema.safeParse({...failed,jobId:"trial",status:"NO_AVAILABILITY"}).success).toBe(false);
});
it("requires a refreshed table, the correct year and an enabled button at intermediate GolfRev dates",async()=>{
  for(const patch of [{replace:false},{title:"Friday, January 1, 2026"},{field:"01/01/2026"},{field:"01/02/2027"}]) {
    const {state,select}=yearEndGolfRev();
    Object.assign(state,patch);
    await expect(select()).rejects.toThrow("still waiting");
  }
  const {job,next,select}=yearEndGolfRev();
  job.targetDate="2027-01-02";
  await expect(select()).rejects.toThrow("still waiting");
  expect(next.click).toHaveBeenCalledOnce();
});

it("checks the Falcon layout, exact date and party before returning times",()=>{
  const url="https://valorclubs.com/A_master/ui/publicteetime/dashboard.aspx";
  const key=getLocalReaderCourseKey(url)!;
  expect(key).toBe("falcon");
  expect(isAllowedLocalReaderUrl(key,url+"?pay=1")).toBe(false);
  const reader=runInNewContext(readFileSync("tools/local-chrome-reader/public-sheet-reader.js","utf8")+"\nTeeTimeSpotPublicSheetReader",{URL});
  const job={courseKey:key,courseName:"Falcon Crest Golf Club",targetDate:"2026-12-23",players:2,bookingUrl:url};
  const visible={getBoundingClientRect:()=>({width:35}),getAttribute:(k:string)=>k==="aria-expanded"?"true":"false"};
  const area={innerText:"Falcon",querySelectorAll:()=>[{...visible,innerText:"9:10 AM\n18\n\n$70 Per Player"}]};
  const doc={body:{innerText:"SIGN IN\nResults for Wed, 12/23/2026\n2 Players\n9 or 18 Holes"},
    querySelectorAll:()=>[{...visible,innerText:"Falcon",parentElement:{parentElement:area}}]};
  expect(reader.readSnapshot(doc,url,job).slots[0].startsAtLocal).toBe("2026-12-23T09:10:00");
  for(const change of [{targetDate:"2026-12-24"},{players:4},{courseName:"Freedom"}])
    expect(reader.readSnapshot(doc,url,{...job,...change}).slots).toEqual([]);
  area.innerText+="\nFreedom";
  expect(reader.readSnapshot(doc,url,job).slots).toEqual([]);
});

it("isolates named Noteefy layouts, requested day, party size and official tenant",()=>{
  const id="9fbb9fe9-28e1-45f1-9a13-3b4df8bf6326";
  const base="https://booking.noteefy.app/e/";
  const key=getLocalReaderCourseKey(base+id)!;
  const targetDate="2026-12-23";
  const job={courseKey:key,targetDate,players:2,courseName:"Heron Lakes Golf Course",
    bookingUrl:getLocalReaderJobUrl(key,targetDate,2,base+id)};
  const page=base+"parks-"+id+"?date="+targetDate;
  expect(isAllowedLocalReaderUrl(key,page)).toBe(true);
  expect(isAllowedLocalReaderUrl(key,page+"&checkout=true")).toBe(false);
  const reader=runInNewContext(readFileSync("tools/local-chrome-reader/noteefy-reader.js","utf8")+"\nTeeTimeSpotNoteefyReader");
  const card=(name:string,day="Wed. December 23, 2026")=>{
    const group={innerText:day+"\nMore"};
    const body={innerText:"7:45 AM\n1 to 3 players\n9 holes",querySelectorAll:()=>[1],
      parentElement:{parentElement:group}};
    return {parentElement:{parentElement:{parentElement:body}},
      getAttribute:(k:string)=>k==="aria-label"?"Book 7:45 AM, "+name+", $25":null};
  };
  const doc={body:{innerText:"Log in\nHERON LAKES\nSelect all\nGreat Blue\n1 tee time\nCOLWOOD\nSelect all\nColwood\n2 tee times\nGroup Size"},
    querySelectorAll:()=>[card("Great Blue"),card("Colwood"),card("Great Blue","Thu. December 24, 2026")]};
  const result=reader.readSnapshot(doc,page,job);
  expect(result.slots).toHaveLength(1);
  expect(result.slots[0]).toMatchObject({startsAtLocal:"2026-12-23T07:45:00",holes:[9],availableSpots:3});
  expect(reader.readSnapshot(doc,page,{...job,players:4}).status).toBe("NO_AVAILABILITY");
  expect(reader.readSnapshot(doc,page,{...job,courseName:"Other Golf Course"}).status).toBe("READER_ERROR");
  const empty={body:{innerText:"Log in\nShoreline Golf Course\nWed. December 23, 2026\nNo tee times on this date\nNext open days\nMon, Dec 28\n24 tee times"},querySelectorAll:()=>[]};
  const single={...job,courseName:"Shoreline Golf Course"};
  expect(reader.readSnapshot(empty,page,single).status).toBe("NO_AVAILABILITY");
  empty.body.innerText=empty.body.innerText.replace("Log in\n","Log in\nBook Tee Times\n");
  expect(reader.readSnapshot(empty,page,single).status).toBe("NO_AVAILABILITY");
  expect(reader.readSnapshot(empty,page,job).status).toBe("READER_ERROR");
  empty.body.innerText=empty.body.innerText.replace("23","28");
  expect(reader.readSnapshot(empty,page,single).status).toBe("READER_ERROR");
  expect(reader.readSnapshot(doc,page.replace(id,id.slice(0,-1)+"0"),job).status).toBe("PAGE_MISMATCH");
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { webcrypto } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  LOCAL_READER_COURSES,
  isAllowedLocalReaderUrl,
  localReaderJobSchema,
  localReaderResultSchema,
  signLocalReaderPayload,
  validateLocalReaderResultForJob,
  verifyLocalReaderSignature,
  type LocalReaderJob
} from "./contracts";
import {
  getLocalReaderJobUrl,
  getLocalReaderCourseRules,
  getLocalReaderCourse,
  getLocalReaderCourseKey,
  isLocalReaderCandidateUrl,
  LOCAL_READER_COURSE_KEYS
} from "./course-key";

type Reader = {
  isAllowedPageUrl: (job: LocalReaderJob, pageUrl: string) => boolean;
  SKIP_DATE_SELECTION?: boolean;
  SKIP_PLAYER_SELECTION?: boolean;
  isExpectedChallengePage?: (job: LocalReaderJob, pageUrl: string) => boolean;
  waitForPassiveChallengeClearance?: (
    documentRoot: Document,
    windowRoot: { setTimeout: (callback: () => void, delay: number) => unknown },
    maxWaitMilliseconds?: number
  ) => Promise<boolean>;
  readSnapshot: (
    documentRoot: Document,
    pageUrl: string,
    job: LocalReaderJob
  ) => {
    status: string;
    slots: Array<Record<string, unknown>>;
  };
};

function jobFor(courseKey: keyof typeof LOCAL_READER_COURSES = "frear-park"): LocalReaderJob {
  const course = LOCAL_READER_COURSES[courseKey];
  return {
    id: "job-1",
    courseKey,
    courseRules: getLocalReaderCourseRules(courseKey),
    targetDate: "2026-07-25",
    players: 2,
    requestedAt: "2026-07-24T12:00:00.000Z",
    expiresAt: "2026-07-24T12:05:00.000Z",
    courseName: course.courseName,
    bookingUrl: course.bookingUrl,
    cardTextIncludes: [...course.cardTextIncludes]
  };
}

function dynamicChronogolfJob(
  slug = "future-public-golf-course",
  courseName = "Future Public Golf Course"
): LocalReaderJob {
  return {
    id: "job-chronogolf",
    courseKey: `chronogolf:${slug}`,
    targetDate: "2026-07-25",
    players: 2,
    requestedAt: "2026-07-24T12:00:00.000Z",
    expiresAt: "2026-07-24T12:05:00.000Z",
    courseName,
    bookingUrl: `https://www.chronogolf.com/club/${slug}`,
    cardTextIncludes: []
  };
}

function dynamicCpsJob(hostname: `${string}.cps.golf` = "future-public.cps.golf"): LocalReaderJob {
  return {
    id: "job-future",
    courseKey: `cps:${hostname}`,
    targetDate: "2026-07-25",
    players: 2,
    requestedAt: "2026-07-24T12:00:00.000Z",
    expiresAt: "2026-07-24T12:05:00.000Z",
    courseName: "Future Public Golf Course",
    bookingUrl: `https://${hostname}/onlineresweb/search-teetime`,
    cardTextIncludes: []
  };
}

function dynamicTenForeJob(tenant = "gainfieldfarms"): LocalReaderJob {
  return {
    id: "job-tenfore",
    courseKey: `tenfore:${tenant}`,
    targetDate: "2026-07-29",
    players: 3,
    requestedAt: "2026-07-28T12:00:00.000Z",
    expiresAt: "2026-07-28T12:05:00.000Z",
    courseName: "Gainfield Farms Golf Course",
    bookingUrl: `https://fox.tenfore.golf/${tenant}?date=2026-07-29`,
    cardTextIncludes: []
  };
}

function dynamicEzLinksJob(hostname: `${string}.ezlinksgolf.com` = "ballysapi.ezlinksgolf.com"): LocalReaderJob {
  return {
    id: "job-ezlinks",
    courseKey: `ezlinks:${hostname}`,
    targetDate: "2026-07-31",
    players: 3,
    requestedAt: "2026-07-31T12:00:00.000Z",
    expiresAt: "2026-07-31T12:05:00.000Z",
    courseName: "Bally's Golf Links at Ferry Point",
    bookingUrl: `https://${hostname}/index.html#!/search`,
    cardTextIncludes: []
  };
}

function dynamicWebTracJob(hostname: `${string}.myvscloud.com` = "ctguilfordweb.myvscloud.com"): LocalReaderJob {
  return {
    id: "job-webtrac",
    courseKey: `webtrac:${hostname}`,
    targetDate: "2026-07-31",
    players: 2,
    requestedAt: "2026-07-31T12:00:00.000Z",
    expiresAt: "2026-07-31T12:05:00.000Z",
    courseName: "Guilford Lakes Golf Course",
    bookingUrl: getLocalReaderJobUrl(`webtrac:${hostname}`, "2026-07-31", 2),
    cardTextIncludes: []
  };
}

function dynamicMemberSportsJob(
  courseName = "Arthur B. Sim Golf Course"
): LocalReaderJob {
  return {
    id: "job-membersports",
    courseKey: "membersports:7128:8903",
    courseRules: getLocalReaderCourseRules("membersports:7128:8903"),
    targetDate: "2026-08-28",
    players: 2,
    requestedAt: "2026-08-28T12:00:00.000Z",
    expiresAt: "2026-08-28T12:05:00.000Z",
    courseName,
    bookingUrl: "https://app.membersports.com/tee-times/7128/8903/0/8/0",
    cardTextIncludes: []
  };
}

function dynamicTeeItUpJob(
  courseKey = "teeitup:crumpin-fox-club.book.teeitup.com:5165",
  courseName = "Crumpin-Fox Club : 18 Hole Golf Course Bernardston, MA"
): LocalReaderJob {
  return {
    id: "job-teeitup",
    courseKey: courseKey as LocalReaderJob["courseKey"],
    targetDate: "2026-10-08",
    players: 4,
    requestedAt: "2026-09-29T12:00:00.000Z",
    expiresAt: "2026-09-29T12:05:00.000Z",
    courseName,
    bookingUrl: getLocalReaderJobUrl(
      courseKey as LocalReaderJob["courseKey"],
      "2026-10-08",
      4
    ),
    cardTextIncludes: []
  };
}

function loadReader() {
  const source = readFileSync(
    resolve(process.cwd(), "tools", "local-chrome-reader", "cps-reader.js"),
    "utf8"
  );
  const context: Record<string, unknown> = { URL };
  context.globalThis = context;
  runInNewContext(source, context);
  return context.TeeTimeSpotCpsReader as Reader;
}

function loadChronogolfReader() {
  const source = readFileSync(
    resolve(process.cwd(), "tools", "local-chrome-reader", "chronogolf-reader.js"),
    "utf8"
  );
  const context: Record<string, unknown> = { URL };
  context.globalThis = context;
  runInNewContext(source, context);
  return context.TeeTimeSpotChronogolfReader as Reader;
}

it("requires one successful full-day TenFore refresh before reusing an empty heading",()=>{
  const reader=runInNewContext(readFileSync("tools/local-chrome-reader/tenfore-reader.js","utf8")+"\nTeeTimeSpotTenForeReader",{URL});
  const date="2026-12-24";
  const name="https://swan.tenfore.golf/api/TeeTimes/Search?golfCourseIds=1&dateFrom="+date+"T00%3A00%3A00&dateTo="+date+"T23:59:59";
  const entry={name,initiatorType:"fetch",responseStatus:200,startTime:4,responseEnd:7};
  expect(reader.datedSearch([entry],3,date)).toBe(true);
  for(const change of [{responseStatus:0},{responseStatus:403},{startTime:2},{responseEnd:0},
    {name:name.replace("24T","23T")},{name:name+"&golfCourseIds=2"},{name:name.replace("swan","other")}])
    expect(reader.datedSearch([{...entry,...change}],3,date)).toBe(false);
  expect(reader.datedSearch([entry,entry],3,date)).toBe(false);
  const initial={...entry,startTime:1,responseEnd:2,name:name.replaceAll("12-24","12-23")};
  expect(reader.datedSearch([initial,entry],3,date)).toBe(true);
  expect(reader.datedSearch([{...initial,name:initial.name.replace("Ids=1","Ids=2")},entry],3,date)).toBe(false);
});

it("confirms a dated search when the picker and empty heading remain mounted",async()=>{
  const reader=runInNewContext(readFileSync("tools/local-chrome-reader/tenfore-reader.js","utf8")+"\nTeeTimeSpotTenForeReader",{URL});
  const targetDate="2026-12-24",courseName="Whispering Woods Golf Club";
  const url="https://fox.tenfore.golf/whisperingwoods?date="+targetDate;
  const job={targetDate,courseName,courseKey:"tenfore:whisperingwoods",bookingUrl:url};
  const entry={initiatorType:"fetch",responseStatus:200,startTime:1,responseEnd:2,
    name:"https://swan.tenfore.golf/api/TeeTimes/Search?golfCourseIds=1&dateFrom=2026-12-23T11:00:00&dateTo=2026-12-23T23:59:59"};
  const entries=[entry];
  const el={closest:()=>null,isConnected:true,matches:()=>false};
  let open=false;
  const date={...el,textContent:"Dec 23, 2026",parentElement:{click:()=>{open=true}}};
  const cell={...el,textContent:"24",click:()=>{
    date.textContent="Dec 24, 2026";
    entries.push({...entry,name:entry.name.replaceAll("12-23","12-24").replace("11:","00:"),startTime:5,responseEnd:6});
  }};
  const doc={body:{innerText:"NO TEE TIMES FOUND"},defaultView:{performance:{now:()=>4,getEntriesByType:()=>entries}},
    querySelectorAll:(s:string)=>s.includes("date-button")?[date]:s==="h3"?[{...el,textContent:"NO TEE TIMES FOUND"}]:
      s.includes("breadcrumb")?[{...el,textContent:courseName}]:open && s.includes("gridcell")?
        [{...el,id:targetDate,querySelector:()=>cell}]:[]};
  let polls=0;
  await reader.selectCalendarDate(doc,job,()=>url,Date.now()+20000,async()=>{if(++polls>3)throw Error("stale");});
  expect(date.textContent).toBe("Dec 24, 2026");
  expect(entries).toHaveLength(2);
});

function loadTenForeReader() {
  const source = readFileSync(
    resolve(process.cwd(), "tools", "local-chrome-reader", "tenfore-reader.js"),
    "utf8"
  );
  const context: Record<string, unknown> = { URL };
  context.globalThis = context;
  runInNewContext(source, context);
  return context.TeeTimeSpotTenForeReader as Reader;
}

function loadEzLinksReader() {
  const source = readFileSync(
    resolve(process.cwd(), "tools", "local-chrome-reader", "ezlinks-reader.js"),
    "utf8"
  );
  const context: Record<string, unknown> = { URL };
  context.globalThis = context;
  runInNewContext(source, context);
  return context.TeeTimeSpotEzLinksReader as Reader;
}

function loadWebTracReader() {
  const source = readFileSync(
    resolve(process.cwd(), "tools", "local-chrome-reader", "webtrac-reader.js"),
    "utf8"
  );
  const context: Record<string, unknown> = { URL };
  context.globalThis = context;
  runInNewContext(source, context);
  return context.TeeTimeSpotWebTracReader as Reader;
}

function loadMemberSportsReader() {
  const source = readFileSync(
    resolve(process.cwd(), "tools", "local-chrome-reader", "membersports-reader.js"),
    "utf8"
  );
  const context: Record<string, unknown> = { URL };
  context.globalThis = context;
  runInNewContext(source, context);
  return context.TeeTimeSpotMemberSportsReader as Reader;
}

function loadTeeItUpReader() {
  const source = readFileSync(
    resolve(process.cwd(), "tools", "local-chrome-reader", "teeitup-reader.js"),
    "utf8"
  );
  const context: Record<string, unknown> = { URL };
  context.globalThis = context;
  runInNewContext(source, context);
  return context.TeeTimeSpotTeeItUpReader as Reader;
}

function loadProphetReader() {
  const source = readFileSync(
    resolve(process.cwd(), "tools", "local-chrome-reader", "prophet-reader.js"),
    "utf8"
  );
  const context: Record<string, unknown> = { URL };
  context.globalThis = context;
  runInNewContext(source, context);
  return context.TeeTimeSpotProphetReader as Reader;
}

function loadBackgroundHarness(initialPendingJobs: Record<string, unknown> = {}) {
  const source = readFileSync(
    resolve(process.cwd(), "tools", "local-chrome-reader", "background.js"),
    "utf8"
  );
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const storage: Record<string, unknown> = {
    enabled: true,
    backendOrigin: "https://teetimespot.com",
    deviceId: "chrome-test",
    deviceToken: "test-device-secret-1234",
    pendingJobs: clone(initialPendingJobs)
  };
  const submittedJobIds: string[] = [];
  const submittedResults: Record<string, unknown>[] = [];
  const claims: string[] = [];
  const addListener = () => undefined;
  const context: Record<string, unknown> = {
    importScripts(...scripts: string[]) {
      for (const script of scripts) {
        runInNewContext(readFileSync(resolve("tools/local-chrome-reader", script), "utf8"), context);
      }
    },
    URL,
    AbortController,
    AbortSignal,
    TextEncoder,
    clearTimeout,
    console,
    crypto: webcrypto,
    setTimeout,
    fetch: async (_url: string, init?: { body?: string }) => {
      if (!init?.body) claims.push(_url);
      if (init?.body) {
        submittedResults.push(JSON.parse(init.body));
        submittedJobIds.push(
          (JSON.parse(init.body) as { jobId: string }).jobId
        );
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ job: null })
      };
    },
    chrome: {
      windows: { getAll: async () => [{id:1,type:"normal",incognito:false}] },
      alarms: {
        create: async () => undefined,
        onAlarm: { addListener }
      },
      runtime: {
        getManifest: () => ({ version: "test" }),
        onInstalled: { addListener },
        onMessage: { addListener },
        onStartup: { addListener },
        openOptionsPage: async () => undefined
      },
      storage: {
        local: {
          get: async (keys: string | string[]) => {
            const selectedKeys = Array.isArray(keys) ? keys : [keys];
            return Object.fromEntries(
              selectedKeys.map((key) => [key, clone(storage[key])])
            );
          },
          set: async (values: Record<string, unknown>) => {
            Object.assign(storage, clone(values));
          }
        }
      },
      tabs: {
        create: async () => ({ id: 1 }),
        get: async () => ({ id: 1 }),
        onUpdated: { addListener },
        query: async () => [],
        remove: async () => undefined,
        sendMessage: async () => undefined
      }
    }
  };
  context.globalThis = context;
  runInNewContext(source, context);
  return {
    context,
    getPendingJobs: () => clone(storage.pendingJobs),
    getLastStatus: () => ({status: storage.lastStatus, detail: storage.lastDetail}),
    claims,
    submittedResults,
    submittedJobIds
  };
}

describe("claimed reads without a current Chrome window", () => {
  function windowHarness() {
    const h = loadBackgroundHarness();
    const now = Date.now();
    const base = dynamicChronogolfJob("crestbrook-park-golf-course","Crestbrook Golf Course");
    const job = { ...base, bookingUrl: base.bookingUrl+"?date="+base.targetDate+"&step=teetimes",
      leaseToken:"test-lease", expiresAt:new Date(now+300000).toISOString(),
      leaseExpiresAt:new Date(now+65000).toISOString(), requestedAt:new Date(now).toISOString(),
      requiredCapability:{key:"CHRONOGOLF_RENDERED",parserVersion:1} };
    const queue = [job, {...job,id:"second",leaseToken:"second-lease"}];
    const normal = {id:90,type:"normal",incognito:false,focused:false};
    const tab = {id:42,windowId:90,incognito:false};
    const getAll = vi.fn().mockResolvedValue([normal]).mockResolvedValueOnce([]);
    const createWindow = vi.fn().mockResolvedValue({...normal,tabs:[tab]});
    const createTab = vi.fn().mockResolvedValue({...tab,id:43});
    const removeTab = vi.fn(), removeWindow = vi.fn();
    const api = h.context.chrome as {windows:object; tabs:object; storage:{local:{set:(a:object)=>Promise<void>}}};
    api.windows = { getAll, create:createWindow, remove:removeWindow };
    Object.assign(api.tabs,{ create:createTab, remove:removeTab });
    const submit = h.context.fetch as (url:string,init?:{body?:string})=>Promise<unknown>;
    h.context.fetch = async (url:string,init?:{body?:string}) => init?.body ? submit(url,init)
      : {ok:true,status:200,json:async()=>({job:queue.shift()??null})};
    return {...h,api,job,queue,normal,tab,getAll,createWindow,createTab,removeTab,removeWindow,
      poll:h.context.poll as ()=>Promise<void>,
      finish:h.context.finishJob as (id:number,result:object)=>Promise<void>};
  }

  it("does not claim work or create a window when Chrome is closed",async()=>{
    const h=windowHarness();
    await h.poll();
    expect(h.queue).toHaveLength(2);
    expect(h.createWindow).not.toHaveBeenCalled();
    expect(h.createTab).not.toHaveBeenCalled();
    expect(h.getPendingJobs()).toEqual({});
  });

  it("sends only public work to the companion and posts results through the paired worker",async()=>{
    const h=windowHarness();
    const observations:Record<string,unknown>[]=[];
    const context=h.context;
    const sign=context.hmacHex as (key:string,data:string)=>Promise<string>;
    const key="a".repeat(64);
    const fetchJob=context.fetch as (url:string,init?:{body:string})=>Promise<unknown>;
    const runtime=(context.chrome as {runtime:object}).runtime;
    Object.assign(runtime,{getURL:(file:string)=>file});
    context.fetch=async(url:string,init?:{body:string})=>{
      if (url==="update-request.json") return {json:async()=>({})};
      if (url==="background-reader.json") return {json:async()=>({key})};
      if (url!=="http://127.0.0.1:4318/read") return fetchJob(url,init);
      const packet=JSON.parse(init!.body);
      expect(packet.signature).toEqual(await sign(key,"request\n"+packet.body));
      const request=JSON.parse(packet.body);
      if(request.job) observations.push(request.job);
      const body=JSON.stringify(request.ready ? {version:"test"} :
        {id:request.job.id,result:{jobId:request.job.id,status:"NO_AVAILABILITY",slots:[]}});
      const signature=await sign(key,"response\n"+request.nonce+"\n"+body);
      return {ok:true,json:async()=>({body,signature})};
    };
    await h.poll();
    await vi.waitFor(()=>expect(h.submittedJobIds.sort()).toEqual([h.job.id,"second"].sort()));
    expect(observations).toHaveLength(2);
    expect(observations[0]).toMatchObject({courseKey:h.job.courseKey,bookingUrl:h.job.bookingUrl});
    for(const job of observations) {
      expect(job).not.toHaveProperty("leaseToken");
      expect(job).not.toHaveProperty("deviceToken");
      expect([h.job.id,"second"]).not.toContain(job.id);
    }
    expect(h.getPendingJobs()).toEqual({});
    expect(h.createWindow).not.toHaveBeenCalled();
    expect(h.createTab).not.toHaveBeenCalled();
    expect(h.removeTab).not.toHaveBeenCalled();
  });

  it("never opens a window when the companion is offline",async()=>{
    const h=windowHarness();
    Object.assign((h.context.chrome as {runtime:object}).runtime,{getURL:(file:string)=>file});
    h.context.fetch=async(url:string)=>{
      if(url==="background-reader.json")return {json:async()=>({key:"a".repeat(64)})};
      throw Error("offline");
    };
    await h.poll();
    expect(h.queue).toHaveLength(2);
    expect(h.createWindow).not.toHaveBeenCalled();
    expect(h.createTab).not.toHaveBeenCalled();
  });

  it("keeps normal tabs inactive and never opens a window if the chosen window closes",async()=>{
    const h=windowHarness();
    h.getAll.mockReset().mockResolvedValue([{...h.normal,incognito:true,id:2,focused:true},h.normal]);
    h.createTab.mockRejectedValueOnce(new Error("window closed"));
    await h.poll();
    expect(h.createTab).toHaveBeenCalledExactlyOnceWith({url:h.job.bookingUrl,active:false,windowId:90});
    expect(h.createWindow).not.toHaveBeenCalled();
  });

  it.each(["incognito","missing","unsafe"])("does not open a tab for %s",async reason=>{
    const h=windowHarness();
    h.getAll.mockReset().mockResolvedValue(reason==="missing"?undefined:[{...h.normal,incognito:reason==="incognito"}]);
    if(reason==="unsafe") h.job.bookingUrl="https://invalid.example.org/";
    await h.poll();
    expect(h.createWindow).not.toHaveBeenCalled();
    expect(h.createTab).not.toHaveBeenCalled();
    expect(h.getPendingJobs()).toEqual({});
  });

  it("closes its one new tab on a storage error without ever closing the window",async()=>{
    const h=windowHarness();
    h.getAll.mockReset().mockResolvedValue([h.normal]);
    const set=h.api.storage.local.set;
    h.api.storage.local.set=async data=>{
      if ("pendingJobs" in data) throw new Error("test storage failure");
      await set(data);
    };
    await h.poll();
    expect(h.removeTab).toHaveBeenCalledExactlyOnceWith(43);
    expect(h.removeWindow).not.toHaveBeenCalled();
    expect(h.getPendingJobs()).toEqual({});
  });
});

describe("complete rendered card evidence", () => {
  function card(options: { time?: string; holes?: string; capacity?: string; fallback?: boolean } = {}) {
    const { time = "1:20 PM", holes = "18", capacity = "1-4", fallback = false } = options;
    return `<section${fallback ? "" : ' class="bg-white text-xl font-medium leading-none"'}>
      <span${fallback ? "" : ' class="text-2xl font-bold"'}>${time}</span>
      <span>${holes}</span><span>${capacity}</span><span>Online Booking</span>
    </section>`;
  }

  function read(cards: string, players = 3) {
    document.body.innerHTML = `<div class="filter-section" data-filter-key="selectedDate"><span class="filter-value">Jul 29, 2026</span></div>${cards}`;
    const job = { ...dynamicTenForeJob("offline-fixture"), courseName: "Offline fixture", players };
    return loadTenForeReader().readSnapshot(document, job.bookingUrl, job);
  }

  it.each([
    { time: "" }, { time: "0:20 PM" }, { time: "13:20 PM" }, { time: "1:60 PM" },
    { holes: "" }, { holes: "12" }, { capacity: "" }, { capacity: "4-1" }
  ])("does not drop a malformed card before player filtering: %j", (malformed) => {
    expect(read(card({ capacity: "1-2" }) + card({ time: "2:10 PM", ...malformed }))).toMatchObject({ status: "READER_ERROR", slots: [] });
  });

  it("includes fallback cards even when a preferred time element exists", () => {
    expect(read(card() + card({ time: "2:10 PM", fallback: true })).slots).toHaveLength(2);
    expect(read(card() + card({ time: "2:10 PM", capacity: "", fallback: true }))).toMatchObject({ status: "READER_ERROR", slots: [] });
  });

  it("does not turn unrelated page clocks into booking-card ancestors", () => {
    const page = `<div><header><span>8:00 AM</span></header><div><span>9:00 AM</span></div>${card()}</div>`;
    expect(read(page)).toMatchObject({ status: "AVAILABLE", slots: [{ startsAtLocal: "2026-07-29T13:20:00" }] });
  });

  it.each([
    (body: string) => `<div hidden>${body}</div>`,
    (body: string) => `<div style="display:none">${body}</div>`,
    (body: string) => `<div style="visibility:hidden">${body}</div>`,
    (body: string) => `<style>.hidden-card{display:none}</style><div class="hidden-card">${body}</div>`,
    (body: string) => `<template>${body}</template>`
  ])("ignores explicitly hidden card clones", (hide) => {
    expect(read(card() + hide(card({ time: "2:10 PM", capacity: "" })))).toMatchObject({ status: "AVAILABLE", slots: [{ startsAtLocal: "2026-07-29T13:20:00" }] });
  });

  it("does not treat aria-hidden or absent layout geometry as proof a visible card is hidden", () => {
    expect(read(card() + `<div aria-hidden="true">${card({ capacity: "" })}</div>`)).toMatchObject({ status: "READER_ERROR", slots: [] });
  });

  it("keeps valid duplicate times, player filtering, and AM/PM conversion", () => {
    const snapshot = read(card({ time: "12:00 AM" }) + card({ time: "12:00 PM" }) + card({ time: "12:00 PM" }) + card({ time: "2:10 PM", capacity: "1-2" }));
    expect(snapshot.status).toBe("AVAILABLE");
    expect(snapshot.slots.map((slot) => slot.startsAtLocal)).toEqual(["2026-07-29T00:00:00", "2026-07-29T12:00:00"]);
    expect(read(card({ capacity: "1-2" }))).toMatchObject({ status: "NO_AVAILABILITY", slots: [] });
  });

  it("keeps nested clock text but rejects two different times in one card", () => {
    expect(read(card({ time: "<span>1:20</span><span>PM</span>" }))).toMatchObject({ status: "AVAILABLE", slots: [{ startsAtLocal: "2026-07-29T13:20:00" }] });
    expect(read(card({ time: "1:20 PM<span>2:10 PM</span>" }))).toMatchObject({ status: "READER_ERROR", slots: [] });
  });
});

describe("local Chrome reader contract", () => {
  it("accepts every exact allowlisted reader route and rejects other routes", () => {
    for (const courseKey of LOCAL_READER_COURSE_KEYS) {
      const course = LOCAL_READER_COURSES[courseKey];
      const suffix = `?CourseId=${course.prophetCourseIds}&Date=2026-07-25&Time=AnyTime&Player=2&Hole=18`;
      expect(isAllowedLocalReaderUrl(courseKey, `${course.bookingUrl}${suffix}`)).toBe(true);
    }
    expect(
      isAllowedLocalReaderUrl(
        "cps:grassyhill.cps.golf",
        "https://grassyhill.cps.golf/onlineresweb/search-teetime/checkout"
      )
    ).toBe(false);
    expect(
      isAllowedLocalReaderUrl(
        "cps:grassyhill.cps.golf",
        "https://fenwick.cps.golf/onlineresweb/search-teetime"
      )
    ).toBe(false);
  });

  it("keeps the extension permissions and job allowlist synchronized", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(process.cwd(), "tools", "local-chrome-reader", "manifest.json"), "utf8")
    ) as {
      version: string;
      host_permissions: string[];
      content_scripts: Array<{ matches: string[] }>;
    };
    const backgroundSource = readFileSync(
      resolve(process.cwd(), "tools", "local-chrome-reader", "background.js"),
      "utf8"
    );
    const contentSource = readFileSync(
      resolve(process.cwd(), "tools", "local-chrome-reader", "content.js"),
      "utf8"
    );
    const contentMatches = manifest.content_scripts.flatMap((entry) => entry.matches);

    expect(manifest.version).toBe("1.13.72");
    expect(contentMatches).toContain("https://www.golfnow.com/tee-times/facility/15905-lakeside-village-golf-athletic-club/search");
    expect(contentMatches).toContain("https://parks.omaha.gov/golf-course/");
    expect(contentMatches).toContain("https://booking.noteefy.app/e/*");
    expect(contentMatches).toContain("https://secure.east.prophetservices.com/*V3/*");
    expect(backgroundSource).toContain("const POLL_PERIOD_MINUTES = 0.5;");
    expect(manifest.host_permissions).toContain("https://parks.cityofomaha.org/*");
    expect(contentMatches).toContain("https://parks.cityofomaha.org/*");
    expect(manifest.host_permissions).toContain("https://*.cps.golf/*");
    expect(contentMatches).toContain("https://*.cps.golf/onlineresweb/search-teetime*");
    expect(manifest.host_permissions).toContain("https://www.chronogolf.com/*");
    expect(contentMatches).toContain("https://www.chronogolf.com/club/*");
    expect(manifest.host_permissions).toContain("https://fox.tenfore.golf/*");
    expect(contentMatches).toContain("https://fox.tenfore.golf/*");
    expect(manifest.host_permissions).toContain("https://*.ezlinksgolf.com/*");
    expect(contentMatches).toContain("https://*.ezlinksgolf.com/*");
    expect(manifest.host_permissions).toContain("https://*.myvscloud.com/*");
    expect(contentMatches).toContain("https://*.myvscloud.com/webtrac/web/search.html*");
    expect(manifest.host_permissions).toContain("https://app.membersports.com/*");
    expect(contentMatches).toContain("https://app.membersports.com/tee-times/*");
    expect(manifest.host_permissions).toContain("https://*.book.teeitup.com/*");
    expect(manifest.host_permissions).toContain("https://*.book.teeitup.golf/*");
    expect(contentMatches).toContain("https://*.book.teeitup.com/*");
    expect(contentMatches).toContain("https://*.book.teeitup.golf/*");
    expect(backgroundSource).toContain("function isAllowlistedCpsJob(job)");
    expect(backgroundSource).toContain("function isAllowlistedTenForeJob(job)");
    expect(backgroundSource).toContain("function isAllowlistedEzLinksJob(job)");
    expect(backgroundSource).toContain("function isAllowlistedWebTracJob(job)");
    expect(backgroundSource).toContain("function isAllowlistedMemberSportsJob(job)");
    expect(backgroundSource).toContain("function isAllowlistedTeeItUpJob(job)");
    expect(backgroundSource).toContain('["EZLINKS_RENDERED", 1]');
    expect(backgroundSource).toContain('["WEBTRAC_RENDERED", 2]');
    expect(backgroundSource).toContain('["MEMBERSPORTS_RENDERED", 1]');
    expect(backgroundSource).toContain('["TEEITUP_RENDERED", 2]');
    expect(backgroundSource).toContain("async function submitPendingResult(tabId, pending)");
    expect(backgroundSource).toContain("function withPendingJobsLock(operation)");
    expect(backgroundSource).toContain("expectJson: true");
    expect(backgroundSource).toContain(
      "jobs[String(tabId)] = { ...current, result }"
    );
    expect(backgroundSource).toContain('"RESULT_RETRY_PENDING"');
    expect(contentSource).toContain(
      "const pending = tabId ? stored.pendingJobs?.[tabId] : null;"
    );
    expect(contentSource).not.toContain("entries.length === 1");
    expect(contentSource).toContain("globalThis.TeeTimeSpotWebTracReader");
    expect(contentSource).toContain("globalThis.TeeTimeSpotMemberSportsReader");
    expect(contentSource).toContain("globalThis.TeeTimeSpotTeeItUpReader");
    expect(contentSource).toContain("waitForPassiveChallengeClearance");
    expect(contentSource).toContain("if (pending.result) return;");
    expect(contentSource).toContain("finally {");
    expect(contentSource).toContain("running = false;");
    expect(contentSource).toContain(
      "The public page did not return to the allowlisted search route."
    );
    expect(backgroundSource).toContain("pending.job?.leaseExpiresAt");
    expect(backgroundSource).toContain("findReusableEzLinksTab(payload.job)");
    expect(backgroundSource).toContain("return finishJob(sender.tab.id, message.result, undefined, sender)");
    expect(backgroundSource).toContain("pending.closeTabOnFinish !== false");
    expect(backgroundSource).toContain("expired reader job");
    expect(backgroundSource).toContain("requesting fresh signed work");
    expect(backgroundSource).toContain(
      "/^cps:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.cps\\.golf$/u"
    );

    for (const courseKey of LOCAL_READER_COURSE_KEYS) {
      const course = LOCAL_READER_COURSES[courseKey];
      const hostname = new URL(course.bookingUrl).hostname;
      expect(manifest.host_permissions).toContain(`https://${hostname}/*`);
      expect(contentMatches).toContain(`https://${hostname}/*V3/*`);
      const parser = readFileSync(resolve("tools/local-chrome-reader/prophet-reader.js"), "utf8");
      expect(parser).toContain(`"${hostname}"`);
      for (const source of [backgroundSource, parser]) {
        expect(source).not.toContain(courseKey);
        expect(source).not.toContain(course.courseName);
        expect(source).not.toContain(new URL(course.bookingUrl).pathname.split("/")[1]);
      }
    }
    expect(backgroundSource).not.toContain("ALLOWED_COURSES");
    expect(backgroundSource).not.toContain("grassy-hill");
    expect(backgroundSource).not.toContain("crestbrook");
  });

  it("applies new tenant settings with the same installed scripts and rejects unrelated routes", () => {
    const { context } = loadBackgroundHarness();
    const accepts = context.isAllowlistedJob as (job: unknown) => boolean;
    const base = localReaderJobSchema.parse({
      ...jobFor("simsbury-farms"),
      bookingUrl: getLocalReaderJobUrl("simsbury-farms", "2026-07-25", 2),
      requiredCapability: { key: "PROPHET_FREAR_RENDERED", parserVersion: 4 }
    });
    expect(accepts(base)).toBe(true);
    expect(localReaderJobSchema.parse(jobFor("simsbury-farms")).bookingUrl).toBe(base.bookingUrl);
    const courseKey = "fixture-links";
    const courseName = "Fixture Links";
    const rules = { ...base.courseRules, courseKey, courseName, tenant: "FixtureV3" };
    const bookingUrl = base.bookingUrl.replace("SimsburyFarmsV3", "FixtureV3");
    const job = { ...base, courseKey, courseName, courseRules: rules, bookingUrl };
    expect(accepts(job)).toBe(true);
    document.body.innerHTML = `
      <table><tr><td>Saturday July 25</td></tr></table>
      <div>No tee times available</div>
    `;
    const reader = loadProphetReader();
    const read = (value: unknown) => reader.readSnapshot(document, bookingUrl, value as LocalReaderJob).status;
    expect(read(job)).toBe("NO_AVAILABILITY");
    expect(read({ ...job, courseRules: { ...rules, allowTableDate: false } })).toBe("PAGE_MISMATCH");
    for (const courseRules of [undefined, base.courseRules, { ...rules, version: 2 },
      { ...rules, tenant: "../FixtureV3" }, { ...rules, courseIds: "2" },
      { ...rules, allowTableDate: "false" }, { ...rules, script: "untrusted" }]) {
      expect(accepts({ ...job, courseRules })).toBe(false);
      expect(read({ ...job, courseRules })).toBe("PAGE_MISMATCH");
    }
    for (const wrong of [bookingUrl.replace("/Home/NIndex", "/Checkout"), bookingUrl + "&Hole=9",
      bookingUrl.replace(".com/", ".com:444/"), bookingUrl.replace("Player=2", "Player=3"),
      bookingUrl.replace("07-25", "07-26"), bookingUrl.replace(".com/", ".com.example/")]) {
      expect(accepts({ ...job, bookingUrl: wrong })).toBe(false);
    }
    expect(localReaderJobSchema.safeParse({ ...base, courseRules: rules }).success).toBe(false);
    expect(localReaderJobSchema.safeParse({ ...base, players: 3 }).success).toBe(false);
  });

  it("requires the exact provider capability and parser contract", () => {
    const { context } = loadBackgroundHarness();
    const isAllowlistedJob = context.isAllowlistedJob as (
      job: LocalReaderJob
    ) => boolean;
    const job = dynamicCpsJob();

    expect(
      isAllowlistedJob({
        ...job,
        requiredCapability: { key: "CPS_RENDERED", parserVersion: 1 }
      })
    ).toBe(true);
    expect(
      isAllowlistedJob({
        ...job,
        requiredCapability: { key: "TENFORE_RENDERED", parserVersion: 1 }
      })
    ).toBe(false);
    expect(
      isAllowlistedJob({
        ...job,
        requiredCapability: { key: "CPS_RENDERED", parserVersion: 0 }
      })
    ).toBe(false);
  });

  it("frees a redirected CPS worker with a signed failure, without transmitting email-page data", async () => {
    const now = Date.now();
    const job = { ...dynamicCpsJob(), requestedAt: new Date(now - 1000).toISOString(),
      expiresAt: new Date(now + 120000).toISOString(),
      requiredCapability: { key: "CPS_RENDERED", parserVersion: 2 } };
    const harness = loadBackgroundHarness({ "1": {job:{...job,leaseToken:"worker-lease"}, closeTabOnFinish:true} });
    const gate = "https://future-public.cps.golf/onlineresweb/auth/verify-email";
    const prompt = gate + "?returnUrl=%2Fsearch-teetime&tracking=never-transmit";
    const evaluate = harness.context.cpsEmailGate as (job:unknown, url:string)=>unknown;
    for (const url of [prompt.replace("future-public","other"),prompt.replace("https:", "http:"),
      prompt.replace("search-teetime", "checkout"),prompt.replace("verify-email","sign-in"),job.bookingUrl]) {
      expect(evaluate(job,url)).toBeNull();
    }
    const tabs = (harness.context.chrome as {tabs: {get:()=>Promise<unknown>}}).tabs;
    tabs.get = async()=>({id:1,url:prompt});
    const wake = harness.context.wakePendingTab as (tab:number)=>Promise<void>;
    await Promise.all([wake(1),wake(1)]);
    expect(harness.submittedJobIds).toEqual([job.id]);
    expect(harness.getPendingJobs()).toEqual({});
    const result = localReaderResultSchema.parse(harness.submittedResults[0]);
    expect(result).toMatchObject({readerVersion:"cps-access-v1",status:"PAGE_MISMATCH",pageUrl:gate,slots:[]});
    expect(JSON.stringify(result)).not.toContain("never-transmit");
    expect(()=>validateLocalReaderResultForJob(job,result)).not.toThrow();
    for (const change of [{pageUrl:prompt},{status:"NO_AVAILABILITY"},{pageUrl:job.bookingUrl},
      {courseKey:"cps:other.cps.golf"},{readerVersion:"cps-rendered-v2"}]) {
      expect(localReaderResultSchema.safeParse({...result,...change}).success).toBe(false);
    }
    expect(localReaderJobSchema.safeParse({...job,bookingUrl:gate}).success).toBe(false);
  });

  it("persists two simultaneous tab results without losing or resurrecting either job", async () => {
    const pendingJob = (id: string, courseKey: string) => ({
      job: {
        id,
        courseKey,
        targetDate: "2026-07-25",
        leaseToken: `lease-${id}`
      },
      openedAt: "2026-07-24T12:00:00.000Z",
      closeTabOnFinish: false
    });
    const harness = loadBackgroundHarness({
      "1": pendingJob("job-1", "cps:one.cps.golf"),
      "2": pendingJob("job-2", "cps:two.cps.golf")
    });
    const finishJob = harness.context.finishJob as (
      tabId: number,
      result: Record<string, unknown>
    ) => Promise<void>;
    const result = (courseKey: string) => ({
      courseKey,
      status: "NO_AVAILABILITY",
      pageTitle: "Tee Times",
      slots: []
    });

    await Promise.all([
      finishJob(1, result("cps:one.cps.golf")),
      finishJob(2, result("cps:two.cps.golf"))
    ]);

    expect(harness.getPendingJobs()).toEqual({});
    expect(harness.submittedJobIds.sort()).toEqual(["job-1", "job-2"]);
    await vi.waitFor(() => expect(harness.claims[0]).toContain("/api/local-reader/jobs/next?"));
  });

  it("accepts future signed CPS jobs while rejecting unsafe hosts and routes", () => {
    const job = dynamicCpsJob();

    expect(getLocalReaderCourseKey(job.bookingUrl)).toBe("cps:future-public.cps.golf");
    expect(localReaderJobSchema.parse(job)).toMatchObject({
      courseKey: "cps:future-public.cps.golf",
      courseName: "Future Public Golf Course"
    });
    expect(loadReader().isAllowedPageUrl(job, `${job.bookingUrl}?TeeOffTimeMin=0`)).toBe(true);
    expect(() =>
      localReaderJobSchema.parse({
        ...job,
        bookingUrl: "https://evil.example/onlineresweb/search-teetime"
      })
    ).toThrow(/not allowlisted/u);
    expect(() =>
      localReaderJobSchema.parse({
        ...job,
        bookingUrl: `${job.bookingUrl}/checkout`
      })
    ).toThrow(/not allowlisted/u);
    expect(
      getLocalReaderCourseKey("https://nested.future.cps.golf/onlineresweb/search-teetime")
    ).toBeNull();
  });

  it("accepts exact TenFore tenant jobs and rejects unsafe paths and query data", () => {
    const job = dynamicTenForeJob();

    expect(getLocalReaderCourseKey("https://fox.tenfore.golf/gainfieldfarms")).toBe(
      "tenfore:gainfieldfarms"
    );
    expect(localReaderJobSchema.parse(job)).toMatchObject({
      courseKey: "tenfore:gainfieldfarms",
      courseName: "Gainfield Farms Golf Course"
    });
    expect(loadTenForeReader().isAllowedPageUrl(job, job.bookingUrl)).toBe(true);
    expect(loadTenForeReader()).toMatchObject({
      SKIP_DATE_SELECTION: true,
      SKIP_PLAYER_SELECTION: true
    });
    expect(() =>
      localReaderJobSchema.parse({
        ...job,
        bookingUrl: "https://fox.tenfore.golf/gainfieldfarms/checkout?date=2026-07-29"
      })
    ).toThrow(/not allowlisted/u);
    expect(() =>
      localReaderJobSchema.parse({
        ...job,
        bookingUrl: "https://fox.tenfore.golf/other-course?date=2026-07-29"
      })
    ).toThrow(/not allowlisted/u);
    expect(
      getLocalReaderCourseKey("https://fox.tenfore.golf/gainfieldfarms?token=secret")
    ).toBeNull();
  });

  it("lets the corrected reader finish existing jobs before the backend version gate advances", () => {
    const { context } = loadBackgroundHarness();
    const isAllowlistedJob = context.isAllowlistedJob as (job: LocalReaderJob) => boolean;
    const job = dynamicTenForeJob("future-public-course");
    for (const parserVersion of [1, 2]) {
      expect(isAllowlistedJob({ ...job, requiredCapability: { key: "TENFORE_RENDERED", parserVersion } })).toBe(true);
    }
    for (const parserVersion of [0, -1, 1.5, 3]) {
      expect(isAllowlistedJob({ ...job, requiredCapability: { key: "TENFORE_RENDERED", parserVersion } })).toBe(false);
    }
    expect(isAllowlistedJob({ ...job, requiredCapability: { key: "CPS_RENDERED", parserVersion: 1 } })).toBe(false);
  });

  it("rejects missing, invalid or swapped MemberSports round settings before opening a tab", () => {
    const { context } = loadBackgroundHarness();
    const accepts = context.isAllowlistedJob as (job: unknown) => boolean;
    const job = { ...dynamicMemberSportsJob(), requiredCapability: { key: "MEMBERSPORTS_RENDERED", parserVersion: 1 } };
    expect(accepts(job)).toBe(true);
    for (const courseRules of [undefined, getLocalReaderCourseRules("membersports:3713:4781"),
      { ...job.courseRules, roundHoles: [7] }, { ...job.courseRules, url: "unexpected" }]) {
      expect(accepts({ ...job, courseRules })).toBe(false);
    }
    expect(localReaderJobSchema.safeParse({
      ...job, courseRules: { ...job.courseRules, roundHoles: [9] }
    }).success).toBe(false);
  });

  it("accepts exact MemberSports course routes and rejects sibling or transaction paths", () => {
    const job = dynamicMemberSportsJob();
    expect(getLocalReaderCourseKey(job.bookingUrl)).toBe("membersports:7128:8903");
    expect(localReaderJobSchema.parse(job)).toMatchObject({
      courseKey: "membersports:7128:8903"
    });
    expect(loadMemberSportsReader().isAllowedPageUrl(job, job.bookingUrl)).toBe(true);
    expect(
      isAllowedLocalReaderUrl(
        "membersports:7128:8903",
        "https://app.membersports.com/tee-times/7128/9999/0/8/0"
      )
    ).toBe(false);
    expect(
      getLocalReaderCourseKey("https://app.membersports.com/checkout/7128/8903")
    ).toBeNull();
    expect(
      getLocalReaderCourseKey(
        "https://app.membersports.com/tee-times/7128/8903/0?token=secret"
      )
    ).toBeNull();
  });

  it.each([
    ["7128:8903", "MacDonald Golf Course", "MacDonald"],
    ["7128:8903", "Tex Consolver Golf Course", "Tex Consolver"],
    ["3831:4928", "Wellshire Golf Course", "Wellshire"],
    ["3713:4781", "Harvard Gulch Golf Course", "Harvard Gulch Par 3"],
    ["3755:4827", "Overland Golf Course", "Overland Park"],
    ["3833:4932", "Willis Case Golf Course", "Willis Case"]
  ] as const)("reads only the named course on a dated shared calendar %s", (ids, name, label) => {
    const courseKey = `membersports:${ids}` as const;
    const base = "https://app.membersports.com/tee-times/" + ids.replace(":", "/") +
      (ids === "7128:8903" ? "/0/8/0" : "/0/1/0");
    const bookingUrl = getLocalReaderJobUrl(courseKey, "2026-08-28", 2, base);
    expect(bookingUrl).toBe(base + "/2026-08-28");
    const job = localReaderJobSchema.parse({...dynamicMemberSportsJob(), courseKey, bookingUrl,
      courseRules: undefined,
      courseName: getLocalReaderCourse(courseKey, name)?.courseName});
    const reader = loadMemberSportsReader();
    const card = (text:string) => `<div class="teeTimeCard" role="button">
      <div class="name">${text}</div><div class="iconCell first"><span>2-4</span></div>
      <div class="amount">$40.00</div></div>`;
    document.body.innerHTML = `<div class="dateFormat">Fri, Aug 28, 2026</div>
      <div class="teeTime"><div class="timeCol">10:20 AM</div>${card(label+" Back Nine")}${card("Sibling")}</div>`;
    if (ids === "7128:8903") document.querySelector(".dateFormat")!.textContent="FRI, AUG 28, 2026";
    expect(reader.readSnapshot(document,bookingUrl,job).status).toBe("READER_ERROR");
    document.querySelector(".teeTime")!.insertAdjacentHTML("beforeend",card(label));
    expect(reader.readSnapshot(document,bookingUrl,job)).toMatchObject({
      status:"AVAILABLE",slots:[{startsAtLocal:"2026-08-28T10:20:00",holes:ids.startsWith("3713:")?[9]:[9,18]}]
    });
    const result = localReaderResultSchema.parse({
      ...reader.readSnapshot(document, bookingUrl, job), jobId: job.id, observedAt: "2026-08-28T12:01:00.000Z"
    });
    expect(() => validateLocalReaderResultForJob(job, result)).not.toThrow();
    expect(() => validateLocalReaderResultForJob(job, {
      ...result, slots: [{ ...result.slots[0], holes: [18] }]
    })).toThrow(/round length/);
    for(const wrong of [base+"/2026-08-29",bookingUrl+"/checkout",bookingUrl+"?token=x",base+"/2026-02-30"]){
      expect(reader.isAllowedPageUrl(job,wrong)).toBe(false);
      expect(localReaderJobSchema.safeParse({...job,bookingUrl:wrong}).success).toBe(false);
    }
    document.querySelector(".dateFormat")!.textContent="Sat, Aug 29, 2026";
    expect(reader.readSnapshot(document,bookingUrl,job).status).toBe("PAGE_MISMATCH");
  });

  it.each([
    [{readFailure:"HTTP_403",paused:false}, "HTTP_403", /refused.+403/],
    [{readFailure:"NO_RESULT",paused:false}, "NO_RESULT", /could not verify/],
    [{paused:true}, "COMPLETED", /pause in online reservations/],
    [{paused:false}, "COMPLETED", /still needs verification/],
  ] as const)("distinguishes submitted directory results through the immediate idle refill (%j)", async (reading, status, detail) => {
    const job = {id:"directory-test",leaseToken:"lease"};
    const result = {jobId:job.id, purpose:"OUTDOOR_DIRECTORY",directory:"omaha",readerVersion:"directory-v1",
      observedAt:new Date().toISOString(), entries:[], ...reading};
    const pending = {job,result};
    const h = loadBackgroundHarness({1:pending});
    const submit = h.context.submitPendingResult as (id:number,entry:typeof pending)=>Promise<boolean>;
    const poll = h.context.poll as ()=>Promise<void>;
    const setStatus = h.context.setLastStatus as (status:string,detail:string)=>Promise<void>;
    await expect(submit(1,pending)).resolves.toBe(true);
    expect(h.submittedResults).toEqual([result]);
    expect(h.getPendingJobs()).toEqual({});
    await poll();
    expect(h.claims).toHaveLength(1);
    expect(h.getLastStatus()).toEqual({status,detail:expect.stringMatching(detail)});
    await setStatus("READING","Another course");
    expect(h.getLastStatus()).toEqual({status:"READING",detail:"Another course"});
  });

  it.each([422, 503])("drops only permanently rejected results (%s)", async status => {
    const pending = { job: { id: "bad-job", leaseToken: "lease" }, result: { status: "PAGE_MISMATCH" } };
    const sibling = { job: { id: "other-job", leaseToken: "other" } };
    const harness = loadBackgroundHarness({ 1: pending, 2: sibling });
    harness.context.fetch = async () => ({
      ok: false, status, json: async () => ({ code: "INVALID_READER_RESULT" })
    });
    const submit = harness.context.submitPendingResult as (id: number, entry: typeof pending) => Promise<boolean>;
    if (status === 422) {
      await expect(submit(1, pending)).resolves.toBe(true);
      expect(harness.getPendingJobs()).toEqual({ 2: sibling });
    } else {
      await expect(submit(1, pending)).rejects.toThrow("503");
      expect(harness.getPendingJobs()).toEqual({ 1: pending, 2: sibling });
    }
  });

  it("parses signed-out MemberSports cards for the exact course and player count", () => {
    document.title = "MemberSports";
    document.body.innerHTML = `
      <div class="dateFormat">Fri, Aug 28, 2026</div>
      <div class="teeTime">
        <div class="timeCol">10:10 AM</div>
        <div class="teeTimeCard" role="button">
          <div class="name">Arthur B. Sim Golf Course</div>
          <div class="iconCell first"><span>1-2</span></div>
          <div class="amount">$49.00</div>
        </div>
        <div class="teeTimeCard" role="button">
          <div class="name">Tex Consolver</div>
          <div class="iconCell first"><span>1-1</span></div>
          <div class="amount">$49.00</div>
        </div>
      </div>
    `;
    const job = dynamicMemberSportsJob();
    expect(loadMemberSportsReader().readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "AVAILABLE",
      slots: [
        {
          startsAtLocal: "2026-08-28T10:10:00",
          minimumPlayers: 1,
          availableSpots: 2,
          priceCents: 4900
        }
      ]
    });
  });

  it("fails MemberSports closed on challenge, wrong date, or changed matching cards", () => {
    const reader = loadMemberSportsReader();
    const job = dynamicMemberSportsJob();
    document.body.innerHTML = "<main>Verify you are human</main>";
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "ACCESS_CHALLENGE"
    });
    document.body.innerHTML = '<div class="dateFormat">Sat, Aug 29, 2026</div>';
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "PAGE_MISMATCH"
    });
    document.body.innerHTML = `
      <div class="dateFormat">Fri, Aug 28, 2026</div>
      <div class="teeTime"><div class="timeCol">10:10 AM</div>
        <div class="teeTimeCard" role="button"><div class="name">Arthur B. Sim</div></div>
      </div>
    `;
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "READER_ERROR",
      slots: []
    });
  });

  it("accepts exact TeeItUp tenant jobs and rejects transaction or cross-tenant URLs", () => {
    const job = dynamicTeeItUpJob();
    expect(
      getLocalReaderCourseKey(
        "https://crumpin-fox-club.book.teeitup.com/?course=5165&date=2026-10-08&max=999999"
      )
    ).toBe("teeitup:crumpin-fox-club.book.teeitup.com:5165");
    expect(localReaderJobSchema.parse(job)).toMatchObject({ courseKey: job.courseKey });
    expect(loadTeeItUpReader()).toMatchObject({
      SKIP_DATE_SELECTION: true,
      SKIP_PLAYER_SELECTION: true
    });
    expect(loadTeeItUpReader().isAllowedPageUrl(job, job.bookingUrl)).toBe(true);
    expect(
      getLocalReaderCourseKey("https://crumpin-fox-club.book.teeitup.com/checkout")
    ).toBeNull();
    expect(
      isAllowedLocalReaderUrl(
        job.courseKey,
        "https://other-course.book.teeitup.com/?course=5165&date=2026-10-08&max=999999"
      )
    ).toBe(false);
  });

  it("preserves the verified newer public TeeItUp calendar route while binding its tenant, facility and date", () => {
    const source = "https://desert-mirage-at-golf-ranch-glendale.book.teeitup.com/teetimes?course=4245";
    const key = getLocalReaderCourseKey(source)!;
    const url = getLocalReaderJobUrl(key, "2026-11-21", 2, source);
    expect(url).toBe(source + "&date=2026-11-21&max=999999");
    const job = { ...dynamicTeeItUpJob(key, "Desert Mirage at Golf Ranch Glendale"),
      targetDate: "2026-11-21", players: 2, bookingUrl: url };
    expect(localReaderJobSchema.parse(job).bookingUrl).toBe(url);
    expect(loadTeeItUpReader().isAllowedPageUrl(job, url)).toBe(true);
    expect(loadTeeItUpReader().isAllowedPageUrl(job, url.replace("4245", "26"))).toBe(false);
    expect(loadTeeItUpReader().isAllowedPageUrl(job, url.replace("2026-11-21", "2026-11-22"))).toBe(false);
    expect(() => getLocalReaderJobUrl(key, "2026-11-21", 2, source.replace("4245", "26"))).toThrow("does not match");
    for (const path of ["/checkout", "/teetimes/checkout", "/login", "/course/info"]) {
      expect(getLocalReaderCourseKey(source.replace("/teetimes", path))).toBeNull();
    }
    document.body.innerHTML = `<div role="group">
      <div data-testid="teetimes-tile-time">8:00 AM</div>
      <div data-testid="teetimes-tile-available-players">1 - 4</div>
      <div data-testid="teetimes-tile-hole-verbiage">9</div>
      <div data-testid="teetimes-tile-course-name">Desert Mirage at Golf Ranch Glendale</div>
      <button data-testid="teetimes_choose_rate_button" aria-label="minimum price - $39.49 - maximum price - $43.49"></button>
      </div>`;
    expect(loadTeeItUpReader().readSnapshot(document, url, job)).toMatchObject({
      status: "AVAILABLE", slots: [{ startsAtLocal: "2026-11-21T08:00:00", availableSpots: 4, holes: [9], priceCents: 3949 }]
    });
    expect(loadTeeItUpReader().readSnapshot(document, url, { ...job, courseName: "Another Course" }).status).toBe("READER_ERROR");
  });

  it("uses a venue's full city label only when its address and facility-specific host agree", () => {
    const key = getLocalReaderCourseKey("https://desert-mirage-at-golf-ranch-glendale.book.teeitup.com/?course=4245")!;
    const name = "Desert Mirage Golf Course at Golf Ranch";
    const address = "8710 W Maryland Ave, Glendale, AZ 85305, USA";
    expect(getLocalReaderCourse(key, name, address)?.courseName).toBe("Desert Mirage at Golf Ranch Glendale");
    expect(getLocalReaderCourse(key, name, address.replace("Glendale", "Phoenix"))?.courseName).toBe(name);
    expect(getLocalReaderCourse(key, name + " West", address)?.courseName).toBe(name + " West");
    const unscoped = getLocalReaderCourseKey("https://desert-mirage-at-golf-ranch-glendale.book.teeitup.com/")!;
    expect(getLocalReaderCourse(unscoped, name, address)?.courseName).toBe(name);
  });

  it("reads a single rate on Choose Rate without losing the other public times", () => {
    const url = "https://coldwater-golf-park.book.teeitup.com/?course=26&date=2026-12-17&max=999999";
    const job = { ...dynamicTeeItUpJob(getLocalReaderCourseKey(url)!, "Coldwater Golf Park"),
      bookingUrl: url, targetDate: "2026-12-17", players: 2 };
    const card = (time: string, players: string, price: string) => [
      '<div role="group"><div data-testid="teetimes-tile-time">', time, ' AM</div>',
      '<div data-testid="teetimes-tile-available-players">', players, '</div>',
      '<div data-testid="teetimes-tile-hole-verbiage">9 - 18</div>',
      '<div data-testid="teetimes-tile-course-name">Coldwater Golf Park</div>',
      '<button data-testid="teetimes_choose_rate_button" aria-label="Choose Rate, Opens teetime selector below for ',
      'Coldwater Golf Park - December 17th 2026, ', time, ':00 am - ', players,
      ' players available - 9 - 18 holes available - ', price, '"></button></div>',
    ].join("");
    const publicCards = card("9:16", "1 or 2", "Price range - minimum price - $52.49 - maximum price - $67.49") +
      card("10:12", "1", "price $52.49") + card("10:28", "1 - 4", "price $52.49");
    const reader = loadTeeItUpReader();
    const read = (markup: string) => {
      document.body.innerHTML = markup;
      return reader.readSnapshot(document, url, job);
    };
    expect(read(publicCards)).toMatchObject({ status: "AVAILABLE", slots: [
      { startsAtLocal: "2026-12-17T09:16:00", availableSpots: 2, priceCents: 5249 },
      { startsAtLocal: "2026-12-17T10:28:00", availableSpots: 4, priceCents: 5249 },
    ] });
    expect(read(publicCards.replaceAll("17th", "18th")).status).toBe("READER_ERROR");
    expect(read(publicCards.replace("10:28:00", "10:38:00")).status).toBe("READER_ERROR");
    expect(read(publicCards.replaceAll("for Coldwater", "for Other")).status).toBe("READER_ERROR");
    expect(read(publicCards.replaceAll("price $52.49", "price unavailable")).status).toBe("READER_ERROR");
  });

  it("reads both fixed-price mornings and rate ranges without selecting a tee time", () => {
    const url = "https://westchester-county.book.teeitup.com/?course=3252&date=2026-12-16&max=999999";
    const name = "Hudson Hills Golf Course";
    const job = { ...dynamicTeeItUpJob(getLocalReaderCourseKey(url)!, name),
      bookingUrl: url, targetDate: "2026-12-16", players: 2 };
    const card = (time: string, control: string, label: string) => [
      '<div role="group"><div data-testid="teetimes-tile-time">', time, '</div>',
      '<div data-testid="teetimes-tile-available-players">2 - 4</div>',
      '<div data-testid="teetimes-tile-hole-verbiage">18</div>',
      '<div data-testid="teetimes-tile-course-name">', name, '</div>',
      '<button data-testid="teetimes_', control, '_button" aria-label="', label, '"></button></div>'
    ].join("");
    const morning = "Book Now, Opens teetime selector below for Hudson Hills Golf Course - December 16th 2026, 8:27:00 am - 2 - 4 players available - 18 holes available - price $69.49";
    const afternoon = card("1:06 PM", "choose_rate", "minimum price - $42.49 - maximum price - $61.49");
    const reader = loadTeeItUpReader();
    const click = vi.fn();
    const read = (label: string) => {
      document.body.innerHTML = card("8:27 AM", "book_now", label) + afternoon;
      for (const button of document.querySelectorAll("button")) button.addEventListener("click", click);
      return reader.readSnapshot(document, url, job);
    };
    expect(read(morning)).toMatchObject({ status: "AVAILABLE", slots: [
      { startsAtLocal: "2026-12-16T08:27:00", priceCents: 6949 },
      { startsAtLocal: "2026-12-16T13:06:00", priceCents: 4249 }
    ] });
    for (const bad of ["16th", "8:27", "Hudson Hills", "$69.49"]) {
      expect(read(morning.replace(bad, "unknown")).status).toBe("READER_ERROR");
    }
    expect(click).not.toHaveBeenCalled();
  });

  it("parses rendered TeeItUp cards for the exact course and requested group", () => {
    document.title = "GolfNow Booking Engine";
    document.body.innerHTML = `
      <div role="group">
        <div data-testid="teetimes-tile-time">8:21 AM</div>
        <div data-testid="teetimes-tile-available-players">1 - 4 Players</div>
        <div data-testid="teetimes-tile-hole-verbiage">18 Holes</div>
        <div data-testid="teetimes-tile-course-name">Crumpin-Fox Club</div>
        <button data-testid="teetimes_choose_rate_button" aria-label="minimum price - $138.00 - maximum price - $153.00"></button>
      </div>
      <div role="group">
        <div data-testid="teetimes-tile-time">8:03 AM</div>
        <div data-testid="teetimes-tile-available-players">1 or 2 Players</div>
        <div data-testid="teetimes-tile-hole-verbiage">18 Holes</div>
        <div data-testid="teetimes-tile-course-name">Crumpin-Fox Club</div>
        <button data-testid="teetimes_choose_rate_button" aria-label="minimum price - $138.00 - maximum price - $153.00"></button>
      </div>
    `;
    const job = dynamicTeeItUpJob();
    expect(loadTeeItUpReader().readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "AVAILABLE",
      slots: [
        {
          startsAtLocal: "2026-10-08T08:21:00",
          minimumPlayers: 1,
          availableSpots: 4,
          priceCents: 13800
        }
      ]
    });
  });

  it("fails TeeItUp closed for empty evidence, a wrong date, or changed cards", () => {
    const reader = loadTeeItUpReader();
    const job = dynamicTeeItUpJob();
    document.body.innerHTML = "<main>No tee times available. No Results.</main>";
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "NO_AVAILABILITY",
      slots: []
    });
    expect(
      reader.readSnapshot(document, job.bookingUrl.replace("2026-10-08", "2026-10-09"), job)
    ).toMatchObject({ status: "PAGE_MISMATCH" });
    document.body.innerHTML = `
      <div role="group">
        <div data-testid="teetimes-tile-time">8:21 AM</div>
        <div data-testid="teetimes-tile-available-players">1 - 4 Players</div>
        <div data-testid="teetimes-tile-hole-verbiage">18 Holes</div>
        <div data-testid="teetimes-tile-course-name">Another Golf Club</div>
        <button data-testid="teetimes_choose_rate_button" aria-label="minimum price - $138.00"></button>
      </div>
    `;
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "READER_ERROR",
      slots: []
    });
  });

  it("accepts signed EZLinks tenant jobs while rejecting infrastructure and transaction paths", () => {
    const job = dynamicEzLinksJob();

    expect(getLocalReaderCourseKey("https://ballysapi.ezlinksgolf.com/")).toBe(
      "ezlinks:ballysapi.ezlinksgolf.com"
    );
    expect(localReaderJobSchema.parse(job)).toMatchObject({
      courseKey: "ezlinks:ballysapi.ezlinksgolf.com",
      courseName: "Bally's Golf Links at Ferry Point"
    });
    expect(loadEzLinksReader().isAllowedPageUrl(job, job.bookingUrl)).toBe(true);
    expect(
      getLocalReaderCourseKey("https://api.ezlinksgolf.com/index.html#!/search")
    ).toBeNull();
    expect(
      getLocalReaderCourseKey("https://nested.ballysapi.ezlinksgolf.com/index.html#!/search")
    ).toBeNull();
    expect(
      getLocalReaderCourseKey("https://ballysapi.ezlinksgolf.com/checkout")
    ).toBeNull();
    expect(
      getLocalReaderCourseKey("https://ballysapi.ezlinksgolf.com/index.htm#!/search")
    ).toBeNull();
    expect(
      getLocalReaderCourseKey("https://ballysapi.ezlinksgolf.com/index.html#/search")
    ).toBe("ezlinks:ballysapi.ezlinksgolf.com");
    expect(() =>
      localReaderJobSchema.parse({
        ...job,
        bookingUrl: "https://ballysapi.ezlinksgolf.com/index.html#!/checkout"
      })
    ).toThrow(/not allowlisted/u);
  });

  it("accepts signed MyVSCloud WebTrac jobs while rejecting unsafe hosts and routes", () => {
    const job = dynamicWebTracJob();

    expect(
      getLocalReaderCourseKey(
        "https://ctguilfordweb.myvscloud.com/webtrac/web/search.html?module=GR"
      )
    ).toBe("webtrac:ctguilfordweb.myvscloud.com");
    expect(localReaderJobSchema.parse(job)).toMatchObject({
      courseKey: "webtrac:ctguilfordweb.myvscloud.com",
      courseName: "Guilford Lakes Golf Course"
    });
    expect(loadWebTracReader()).toMatchObject({
      SKIP_DATE_SELECTION: true,
      SKIP_PLAYER_SELECTION: true
    });
    expect(loadWebTracReader().isAllowedPageUrl(job, job.bookingUrl)).toBe(true);
    expect(
      getLocalReaderCourseKey(
        "https://nested.ctguilfordweb.myvscloud.com/webtrac/web/search.html?module=GR"
      )
    ).toBeNull();
    expect(
      getLocalReaderCourseKey("https://ctguilfordweb.myvscloud.com/webtrac/web/cart.html?module=GR")
    ).toBeNull();
    expect(() =>
      localReaderJobSchema.parse({
        ...job,
        bookingUrl: job.bookingUrl.replace("/search.html?", "/cart.html?")
      })
    ).toThrow(/not allowlisted/u);
  });

  it("recognizes only the exact reader-candidate public booking surfaces", () => {
    expect(
      isLocalReaderCandidateUrl("https://secure.east.prophetservices.com/FrearParkV3/Home/NIndex")
    ).toBe(true);
    expect(isLocalReaderCandidateUrl("https://www.simsburyfarms.com/book-a-tee-time")).toBe(true);
    expect(
      isLocalReaderCandidateUrl("https://ctguilfordweb.myvscloud.com/webtrac/web/search.html")
    ).toBe(true);
    expect(
      isLocalReaderCandidateUrl("https://crumpin-fox-club.book.teeitup.com/")
    ).toBe(true);
    expect(
      isLocalReaderCandidateUrl("https://secure.east.prophetservices.com/OtherCourse/Home/NIndex")
    ).toBe(false);
    expect(isLocalReaderCandidateUrl("https://example.com/book-a-tee-time")).toBe(false);
  });

  it("shows the installed manifest version on the extension options page", () => {
    const optionsHtml = readFileSync(
      resolve(process.cwd(), "tools", "local-chrome-reader", "options.html"),
      "utf8"
    );
    const optionsSource = readFileSync(
      resolve(process.cwd(), "tools", "local-chrome-reader", "options.js"),
      "utf8"
    );

    expect(optionsHtml).toContain('id="readerVersion"');
    expect(optionsSource).toContain("chrome.runtime.getManifest()");
    expect(optionsSource).toContain("Reader version ${manifest.version}");
  });

  it("parses the current rendered CPS card layout", () => {
    document.title = "Grassy Hill Country Club";
    document.body.innerHTML = `
      <button class="btn-teesheet">
        <time role="timer" datetime="2026-07-25T11:02:00">11:02</time>
        <div>CART INCLUDED</div>
        <div>9 or 18 HOLES | 2 - 4 GOLFERS</div>
        <div>$70.00</div>
      </button>
      <button class="btn-teesheet">
        <time role="timer" datetime="2026-07-25T15:50:00">3:50</time>
        <div>CART RATE $17.00</div>
        <div>9 HOLES | 2 - 4 GOLFERS</div>
        <div>$43.00</div>
      </button>
      <button class="btn-teesheet">
        <time role="timer" datetime="2026-07-25T16:10:00">4:10</time>
        <div>18 HOLES | 1 GOLFERS</div>
        <div>$55.00</div>
      </button>
    `;

    const job = dynamicCpsJob("grassyhill.cps.golf");
    const snapshot = loadReader().readSnapshot(document, `${job.bookingUrl}?TeeOffTimeMin=0`, job);

    expect(snapshot).toMatchObject({
      status: "AVAILABLE",
      slots: [
        {
          startsAtLocal: "2026-07-25T11:02:00",
          timeLabel: "11:02 AM",
          holes: [9, 18],
          minimumPlayers: 2,
          availableSpots: 4,
          priceCents: 7000,
          cartIncluded: true
        },
        {
          startsAtLocal: "2026-07-25T15:50:00",
          timeLabel: "3:50 PM",
          holes: [9],
          minimumPlayers: 2,
          availableSpots: 4,
          priceCents: 4300,
          cartIncluded: false
        }
      ]
    });
  });

  it("reads Boise reserve columns without confusing courses or accepting singles", () => {
    const job = dynamicWebTracJob("idboiseweb.myvscloud.com");
    job.courseName = "Quail Hollow Golf Course";
    const base = "https://idboiseweb.myvscloud.com/webtrac/web/search.html?module=GR&secondarycode=1&numberofholes=18";
    job.bookingUrl = getLocalReaderJobUrl(job.courseKey, job.targetDate, 2, base);
    document.body.innerHTML = '<button id="begindate_vm_1_button">07/31/2026</button>' +
      '<input id="begintime_vm_1_input" value="12:00 am"><button id="numberofplayers_vm_1_button">2</button>' +
      '<button id="numberofholes_vm_1_button">18 Holes</button><select name="secondarycode"><option value="1">Quail Hollow Golf Club</option></select>' +
      '<button id="secondarycode_vm_1_button">Quail Hollow Golf Club</button>' +
      '<table><tr><th>Click to Reserve</th><th>Time</th><th>Date</th><th>Holes</th><th>Course</th><th>Open Slots</th></tr>' +
      '<tr><td>Add To Cart</td><td>9:00 am</td><td>07/31/2026</td><td>18 (Front)</td><td>Quail Hollow Golf Club</td><td>4</td></tr></table>';
    const reader = loadWebTracReader();
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({status:"AVAILABLE",slots:[{minimumPlayers:2}]});
    job.courseName = "Warm Springs Golf Course";
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({status:"PAGE_MISMATCH"});
  });

  it("keeps a municipal course and round bound through a dated reader job", () => {
    const job = dynamicWebTracJob("nmalbuquerqueweb.myvscloud.com");
    job.courseName = "Puerto del Sol Golf Course and Learning Center";
    const base = "https://nmalbuquerqueweb.myvscloud.com/webtrac/web/search.html?module=GR&secondarycode=45040&numberofholes=9";
    expect(getLocalReaderCourseKey(base)).toBe(job.courseKey);
    expect(getLocalReaderCourseKey(base + "&secondarycode=2")).toBeNull();
    job.bookingUrl = getLocalReaderJobUrl(job.courseKey, job.targetDate, 2, base);
    const reader = loadWebTracReader();
    expect(reader.isAllowedPageUrl(job, job.bookingUrl.replace("45040", "2"))).toBe(false);
    document.body.innerHTML = '<button id="begindate_vm_1_button">07/31/2026</button>' +
      '<input id="begintime_vm_1_input" value="12:00 am"><button id="numberofplayers_vm_1_button">2</button>' +
      '<button id="numberofholes_vm_1_button">9 Holes</button>' +
      '<table><tr><th>Item Action</th><th>Time</th><th>Date</th><th>Holes</th><th>Course</th><th>Open Slots</th></tr>' +
      '<tr><td>Add To Cart</td><td>8:20 am</td><td>07/31/2026</td><td>9 (Front)</td><td>Puerto Del Sol</td><td>4</td></tr></table>';
    const snapshot = () => reader.readSnapshot(document, job.bookingUrl, job);
    expect(snapshot()).toMatchObject({ status: "AVAILABLE", slots: [{ availableSpots: 4 }] });
    document.body.innerHTML = document.body.innerHTML.replace("Puerto Del Sol", "Another Course");
    expect(snapshot()).toMatchObject({ status: "PAGE_MISMATCH" });
    document.querySelector("table")?.remove();
    document.body.innerHTML += '<div id="grwebsearch_nextgenfilterresultsgroup">Your search did not return any matching results.</div>';
    expect(snapshot()).toMatchObject({ status: "PAGE_MISMATCH" });
    job.courseName = "Warnimont Golf Course";
    job.courseKey = "webtrac:wimilwaukeectyweb.myvscloud.com";
    job.bookingUrl = job.bookingUrl.replace("nmalbuquerqueweb", "wimilwaukeectyweb").replace("45040", "10");
    document.body.innerHTML += '<select name="secondarycode"><option value="10">Warnimont Golf Course</option></select>' +
      '<button id="secondarycode_vm_1_button">Warnimont Golf Course</button>';
    expect(snapshot()).toMatchObject({ status: "NO_AVAILABILITY" });
    document.querySelector("option")!.value = "7";
    expect(snapshot()).toMatchObject({ status: "PAGE_MISMATCH" });
  });

  it("parses Guilford's signed-out WebTrac result rows without entering cart", () => {
    document.title = "Guilford Lakes Golf Course";
    document.body.innerHTML = `
      <h1>Guilford Lakes Golf Course</h1>
      <button>Date 07/31/2026</button>
      <table>
        <tr>
          <td data-title="Item Action"><button>Add To Cart</button></td>
          <td data-title="Time">4:20 pm</td>
          <td data-title="Date">07/31/2026</td>
          <td data-title="Holes">9 (Front)</td>
          <td data-title="Course">Guilford Lakes Golf Course</td>
          <td data-title="Open Slots">4</td>
        </tr>
        <tr>
          <td data-title="Item Action"><button>Add To Cart</button></td>
          <td data-title="Time">4:30 pm</td>
          <td data-title="Date">07/31/2026</td>
          <td data-title="Holes">9 (Front)</td>
          <td data-title="Course">Guilford Lakes Golf Course</td>
          <td data-title="Open Slots">1</td>
        </tr>
      </table>
    `;
    const job = dynamicWebTracJob();
    const snapshot = loadWebTracReader().readSnapshot(document, job.bookingUrl, job);

    expect(snapshot).toMatchObject({
      status: "AVAILABLE",
      readerVersion: "webtrac-rendered-v2",
      slots: [
        {
          startsAtLocal: "2026-07-31T16:20:00",
          timeLabel: "4:20 PM",
          holes: [9],
          minimumPlayers: 1,
          availableSpots: 4,
          priceCents: null,
          cartIncluded: false
        }
      ]
    });
  });

  it("confirms collapsed WebTrac filters only for the exact completed empty search", () => {
    const reader = loadWebTracReader();
    const job = dynamicWebTracJob();
    const markup = `
      <div hidden>
        <button id="numberofplayers_vm_1_button">2</button>
        <button id="begindate_vm_3_button">07/31/2026</button>
        <input id="begintime_vm_4_input" value="12:00 am">
      </div>
      <div id="grwebsearch_nextgenfilterresultsgroup">Your search did not return any matching results.</div>`;
    const check = (html: string) => {
      document.body.innerHTML = html;
      // Only the results notice is visible with search criteria collapsed.
      Object.defineProperty(document.body, "innerText", { configurable: true,
        value: document.querySelector("#grwebsearch_nextgenfilterresultsgroup")?.textContent ?? "" });
      try {
        return reader.readSnapshot(document, job.bookingUrl, job).status;
      } finally {
        Reflect.deleteProperty(document.body, "innerText");
      }
    };
    expect(check(markup)).toBe("NO_AVAILABILITY");
    for (const invalid of [
      markup.replace("07/31", "07/30"), markup.replace(">2<", ">4<"),
      markup.replace("12:00 am", "12:00 pm"), markup.replace("begindate", "otherdate"),
      markup.replace("Your search did not return any matching results.", "Loading…"),
      markup + '<button id="begindate_vm_9_button">07/31/2026</button>',
      markup + '<table><tr><td data-title="Date">08/01/2026</td></tr></table>'
    ]) expect(check(invalid)).toBe("PAGE_MISMATCH");
  });

  it("fails WebTrac closed on a challenge, unsafe route, or changed row shape", () => {
    const reader = loadWebTracReader();
    const job = dynamicWebTracJob();

    document.body.innerHTML = "<main>Checking your browser before accessing this site</main>";
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "ACCESS_CHALLENGE",
      slots: []
    });

    document.body.innerHTML = `
      <div>07/31/2026</div>
      <table><tr><td data-title="Time">Loading</td><td data-title="Date">07/31/2026</td></tr></table>
    `;
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "READER_ERROR",
      slots: []
    });
    expect(
      reader.readSnapshot(document, job.bookingUrl.replace("/search.html?", "/cart.html?"), job)
    ).toMatchObject({ status: "PAGE_MISMATCH", slots: [] });
  });

  it("requires the signed day in the URL and date selector before trusting Chronogolf cards", () => {
    const reader = loadChronogolfReader() as Reader & {
      WAIT_FOR_EXPLICIT_EMPTY_STATE: boolean;
      isTargetDateVisible: (page: unknown, url: string, day: string) => boolean;
    };
    const page = { querySelectorAll: (s: string) => s.startsWith("input") ? [{ value: "Wed, December 16" }] : [] };
    const url = "https://www.chronogolf.com/club/test-course?date=2026-12-16";
    expect(reader.WAIT_FOR_EXPLICIT_EMPTY_STATE).toBe(true);
    expect(reader.isTargetDateVisible(page, url, "2026-12-16")).toBe(true);
    expect(reader.isTargetDateVisible(page, url, "2026-12-17")).toBe(false);
    expect(reader.isTargetDateVisible(page, url.replace("12-16", "12-17"), "2026-12-17")).toBe(false);
    const desktop = { querySelectorAll: (s: string) => s.startsWith("input") ? [] :
      [{ getAttribute: () => "Choose Wednesday, December 16th, 2026" }] };
    expect(reader.isTargetDateVisible(desktop, url, "2026-12-16")).toBe(true);
    expect(reader.isTargetDateVisible(desktop, url + "&date=2026-12-17", "2026-12-16")).toBe(false);
  });

  it("recognizes only the visible paired release notice as an empty sheet", () => {
    const reader = loadChronogolfReader() as Reader & { hasEmptyNotice: (page: unknown) => boolean };
    const notice = (copy: string, visible = true) => ({ querySelectorAll: () => [{
      innerText: "New tee times coming soon", getClientRects: () => visible ? [{}] : [],
      parentElement: { innerText: copy },
    }] });
    const message = "New tee times will be released for booking shortly. Come back later and check again!";
    expect(reader.hasEmptyNotice(notice(message))).toBe(true);
    expect(reader.hasEmptyNotice(notice(message, false))).toBe(false);
    expect(reader.hasEmptyNotice(notice("Loading..."))).toBe(false);
  });

  it("waits for and reads native Chronogolf buttons without clicking or counting unavailable controls", () => {
    const reader = loadChronogolfReader() as Reader & { countRenderedSlots(doc: Document): number };
    const job = dynamicChronogolfJob("fixture-course", "Fixture Course");
    const card = (attrs: string, hour: string) => `<button type="button" data-testid="teeTimeCard" ${attrs}>
      <span>${hour} am</span> from <span>$44</span>
      <span title="Green">Green</span><span title="# of players available">2 - 4</span>
      <span title="Hole count">Hole count: 9, 18</span>
    </button>`;
    document.body.innerHTML = card("", "9:04") + card("disabled", "9:12") +
      card('aria-disabled="true"', "9:20") + card("hidden", "9:28") +
      '<button type="button">9:36 am</button>';
    expect(reader.countRenderedSlots(document)).toBe(1);
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "AVAILABLE",
      slots: [{ startsAtLocal: job.targetDate + "T09:04:00", holes: [9, 18],
        minimumPlayers: 2, availableSpots: 4, priceCents: 4400 }]
    });
    document.body.firstElementChild?.remove();
    expect(reader.countRenderedSlots(document)).toBe(0);
    expect(reader.readSnapshot(document, job.bookingUrl, job).status).toBe("READER_ERROR");
  });

  it("parses current signed-out Chronogolf tee-time cards", () => {
    document.title = "Book Crestbrook Park Golf Course Tee Times";
    document.body.innerHTML = `
      <div role="dialog">
        <div data-testid="teeTimeCard" role="button" tabindex="0">
          <span>8:40 AM</span>
          <span>from</span>
          <span>$50</span>
          <span title="1 player available">1</span>
          <span title="Hole count">9, 18</span>
        </div>
        <div data-testid="teeTimeCard" role="button" tabindex="0">
          <span>12:20 PM</span>
          <span>from</span>
          <span>$50</span>
          <span title="# of players available">2 - 4</span>
          <span title="Hole count">9, 18</span>
        </div>
      </div>
    `;
    const job = dynamicChronogolfJob(
      "crestbrook-park-golf-course",
      "Crestbrook Golf Course"
    );
    const datedJob = {
      ...job,
      targetDate: "2026-07-26",
      bookingUrl: `${job.bookingUrl}?date=2026-07-26&step=teetimes`
    };

    expect(
      loadChronogolfReader().readSnapshot(document, `${datedJob.bookingUrl}&groupSize=2`, datedJob)
    ).toMatchObject({
      status: "AVAILABLE",
      slots: [
        {
          startsAtLocal: "2026-07-26T12:20:00",
          timeLabel: "12:20 PM",
          holes: [9, 18],
          minimumPlayers: 2,
          availableSpots: 4,
          priceCents: 5000
        }
      ]
    });
  });

  it("fails closed on malformed Chronogolf cards and unsafe paths", () => {
    document.title = "Book Crystal Lake Golf Club Tee Times";
    document.body.innerHTML = `
      <div data-testid="teeTimeCard" role="button">
        <span>Loading tee-time details</span>
      </div>
    `;
    const job = dynamicChronogolfJob(
      "crystal-lake-golf-club-rhode-island-mapleville",
      "Crystal Lake Golf Club"
    );

    expect(loadChronogolfReader().readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "READER_ERROR",
      slots: [],
      readerVersion: "chronogolf-rendered-v1"
    });
    expect(
      loadChronogolfReader().readSnapshot(document, `${job.bookingUrl}/checkout`, job)
    ).toMatchObject({
      status: "PAGE_MISMATCH",
      slots: []
    });
  });

  it("accepts a database-supplied Chronogolf profile without a course allowlist", () => {
    const job = dynamicChronogolfJob("new-public-golf-course", "New Public Golf Course");

    expect(job).toMatchObject({
      courseName: "New Public Golf Course",
      bookingUrl: "https://www.chronogolf.com/club/new-public-golf-course"
    });
    expect(
      isAllowedLocalReaderUrl(
        "chronogolf:new-public-golf-course",
        `${job.bookingUrl}`
      )
    ).toBe(true);
    expect(
      loadChronogolfReader().isAllowedPageUrl(
        job,
        `${job.bookingUrl}?date=2026-07-27&step=teetimes`
      )
    ).toBe(true);
    expect(
      loadChronogolfReader().isAllowedPageUrl(
        { ...job, courseKey: "chronogolf:different-course" },
        `${job.bookingUrl}?date=2026-07-27&step=teetimes`
      )
    ).toBe(false);
  });

  it("accepts the window diagnostic only for the exact dated history claim without availability", () => {
    const base = dynamicChronogolfJob();
    const job = { ...base, historyWindowCheck: true as const, bookingUrl: base.bookingUrl + "?date=" + base.targetDate + "&step=teetimes" };
    const result = { jobId: job.id, courseKey: job.courseKey, status: "READER_ERROR" as const,
      observedAt: job.requestedAt, pageUrl: job.bookingUrl, pageTitle: "Outside public booking window",
      slots: [], readerVersion: "chronogolf-history-window-v1", historyWindowDaysAhead: 2 };
    expect(() => validateLocalReaderResultForJob(job, result)).not.toThrow();
    expect(() => validateLocalReaderResultForJob({ ...job, historyWindowCheck: undefined }, result)).toThrow();
    for (const change of [{readerVersion:"chronogolf-rendered-v1"}, {status:"NO_AVAILABILITY" as const},
      {pageUrl:base.bookingUrl}, ...[undefined, 1.5, -1, 31].map(historyWindowDaysAhead => ({ historyWindowDaysAhead }))]) {
      expect(() => validateLocalReaderResultForJob(job, {...result, ...change})).toThrow();
    }
  });

  it("recognizes the official Hyde Park Chronogolf profile", () => {
    const job = dynamicChronogolfJob("hyde-park-golf-club", "Hyde Park Golf Club");

    expect(job).toMatchObject({
      courseName: "Hyde Park Golf Club",
      bookingUrl: "https://www.chronogolf.com/club/hyde-park-golf-club"
    });
    expect(getLocalReaderCourseKey(job.bookingUrl)).toBe("chronogolf:hyde-park-golf-club");
    expect(
      loadChronogolfReader().isAllowedPageUrl(
        job,
        `${job.bookingUrl}?date=2026-07-29&step=teetimes`
      )
    ).toBe(true);
  });

  it("parses Frear Park's public rendered Prophet tee-time cards", () => {
    document.title = "Frear Park";
    document.body.innerHTML = `
      <input id="txtFromDateLarge" value="07/30/2026" />
      <div class="teeSheet">
        <a class="teetime">
          9:30 AM $62.00 Cart Price Included
          Frear Park Front/Frear Park Back 2-4 Golfers 18 Holes Select
        </a>
        <a class="teetime">
          12:15 PM $44.00
          Frear Park Front/Frear Park Back 1 to 1 Players 18
        </a>
      </div>
    `;
    const baseJob = jobFor("frear-park");
    const job = {
      ...baseJob,
      targetDate: "2026-07-30",
      bookingUrl: getLocalReaderJobUrl("frear-park", "2026-07-30", 2)
    };
    const pageUrl =
      "https://secure.east.prophetservices.com/FrearParkV3/(S(publicsession))/Home/NIndex/Home/nIndex?CourseId=1,2&Date=2026-7-30&Time=AnyTime&Player=2&Hole=18";

    expect(getLocalReaderCourseKey(baseJob.bookingUrl)).toBe("frear-park");
    expect(loadProphetReader().readSnapshot(document, pageUrl, job)).toMatchObject({
      status: "AVAILABLE",
      readerVersion: "legacy-prophet-rendered-v4",
      pageUrl: job.bookingUrl,
      slots: [
        {
          startsAtLocal: "2026-07-30T09:30:00",
          timeLabel: "9:30 AM",
          holes: [18],
          minimumPlayers: 2,
          availableSpots: 4,
          priceCents: 6200,
          cartIncluded: true
        }
      ]
    });
  });

  it("parses Simsbury Farms with its exact public Prophet tenant and course id", () => {
    document.title = "Simsbury Farms";
    document.body.innerHTML = `
      <input id="txtFromDateLarge" value="07/30/2026" />
      <div class="teeSheet">
        <a class="teetime">
          10:20 AM $54.00 Cart Price Included
          Simsbury Farms Golf Course 1 / 4 Players 18 $54.00
        </a>
      </div>
    `;
    const baseJob = jobFor("simsbury-farms");
    const job = {
      ...baseJob,
      targetDate: "2026-07-30",
      bookingUrl: getLocalReaderJobUrl("simsbury-farms", "2026-07-30", 2)
    };
    expect(job.bookingUrl).toBe(
      "https://secure.east.prophetservices.com/SimsburyFarmsV3/Home/NIndex?CourseId=1&Date=2026-07-30&Time=AnyTime&Player=2&Hole=18"
    );
    const pageUrl =
      "https://secure.east.prophetservices.com/SimsburyFarmsV3/(S(publicsession))/Home/NIndex/Home/nIndex?CourseId=1&Date=2026-7-30&Time=AnyTime&Player=2&Hole=18";

    expect(getLocalReaderCourseKey(baseJob.bookingUrl)).toBe("simsbury-farms");
    expect(loadProphetReader().readSnapshot(document, pageUrl, job)).toMatchObject({
      status: "AVAILABLE",
      readerVersion: "legacy-prophet-rendered-v4",
      pageUrl: job.bookingUrl,
      slots: [
        {
          startsAtLocal: "2026-07-30T10:20:00",
          availableSpots: 4,
          holes: [18],
          priceCents: 5400
        }
      ]
    });
  });

  it("requires Simsbury's selected day when its public empty sheet omits the date input", () => {
    document.title = "Simsbury Farms Golf Course";
    document.body.innerHTML = `
      <table><tr><td aria-selected="true">Thursday July 30</td><td>Friday July 31</td></tr></table>
      <div>No tee times available, please try different criteria.</div>
    `;
    const baseJob = jobFor("simsbury-farms");
    const job = {
      ...baseJob,
      targetDate: "2026-07-30",
      bookingUrl: getLocalReaderJobUrl("simsbury-farms", "2026-07-30", 2)
    };
    const pageUrl =
      "https://secure.east.prophetservices.com/SimsburyFarmsV3/(S(publicsession))/Home/NIndex/Home/nIndex?CourseId=1&Date=2026-7-30&Time=AnyTime&Player=2&Hole=18";

    expect(loadProphetReader().readSnapshot(document, pageUrl, job)).toMatchObject({
      status: "NO_AVAILABILITY",
      slots: []
    });

    document.querySelector("td")!.removeAttribute("aria-selected");
    expect(loadProphetReader().readSnapshot(document, pageUrl, job).status).toBe("PAGE_MISMATCH");
    document.body.innerHTML = `
      <table><tr><td>Friday July 31</td></tr></table>
      <div>No tee times available, please try different criteria.</div>
    `;
    expect(loadProphetReader().readSnapshot(document, pageUrl, job)).toMatchObject({
      status: "PAGE_MISMATCH",
      slots: []
    });
  });

  it("fails Frear Park closed on a changed date, route, or card shape", () => {
    const baseJob = jobFor("frear-park");
    const job = {
      ...baseJob,
      targetDate: "2026-07-30",
      bookingUrl: getLocalReaderJobUrl("frear-park", "2026-07-30", 2)
    };
    const reader = loadProphetReader();
    const pageUrl =
      "https://secure.east.prophetservices.com/FrearParkV3/(S(publicsession))/Home/NIndex/Home/nIndex?CourseId=1,2&Date=2026-07-30&Time=AnyTime&Player=2&Hole=18";

    document.body.innerHTML = `
      <input id="txtFromDateLarge" value="07/31/2026" />
      <div class="teeSheet"><a class="teetime">Loading</a></div>
    `;
    expect(reader.readSnapshot(document, pageUrl, job)).toMatchObject({
      status: "PAGE_MISMATCH",
      slots: []
    });

    document.body.innerHTML = `
      <input id="txtFromDateLarge" value="07/30/2026" />
      <div class="teeSheet"><a class="teetime">Loading</a></div>
    `;
    expect(reader.readSnapshot(document, pageUrl, job)).toMatchObject({
      status: "READER_ERROR",
      slots: []
    });
    expect(
      reader.readSnapshot(
        document,
        pageUrl.replace("/Home/NIndex/Home/nIndex", "/Home/Checkout"),
        job
      )
    ).toMatchObject({ status: "PAGE_MISMATCH", slots: [] });
    expect(reader.readSnapshot(document, `${pageUrl}&Date=2026-07-31`, job)).toMatchObject({
      status: "PAGE_MISMATCH",
      slots: []
    });
    expect(
      isAllowedLocalReaderUrl(
        "frear-park",
        "https://secure.east.prophetservices.com/FrearParkV3/Home/NIndex?Date=2026-07-30"
      )
    ).toBe(false);
  });

  it("parses the legacy CPS material-card layout", () => {
    document.title = "Overpeck Golf Course";
    document.body.innerHTML = `
      <mat-card class="mat-card">
        <time datetime="2026-07-25T08:20:00">8:20 AM</time>
        <div>18 HOLES | 1 - 4 GOLFERS</div>
        <div>$52</div>
      </mat-card>
    `;
    const job = dynamicCpsJob("overpeckgc.cps.golf");

    expect(loadReader().readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "AVAILABLE",
      slots: [
        {
          startsAtLocal: "2026-07-25T08:20:00",
          holes: [18],
          minimumPlayers: 1,
          availableSpots: 4,
          priceCents: 5200
        }
      ]
    });
  });

  it("keeps Candia Woods isolated from The Oaks tenant", () => {
    document.title = "Candia Woods Golf Links";
    document.body.innerHTML = `
      <button class="btn-teesheet">
        <time datetime="2026-07-25T09:10:00">9:10 AM</time>
        <div>18 HOLES | 2 - 4 GOLFERS</div>
      </button>
    `;
    const job = dynamicCpsJob("candiawoods.cps.golf");

    expect(loadReader().readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "AVAILABLE",
      slots: [{ startsAtLocal: "2026-07-25T09:10:00" }]
    });
    expect(job.bookingUrl).toContain("candiawoods.cps.golf");
    expect(
      isAllowedLocalReaderUrl(
        "cps:candiawoods.cps.golf",
        "https://oaksgolflinks.cps.golf/onlineresweb/search-teetime"
      )
    ).toBe(false);
  });

  it("reports challenge and page mismatch states without returning slots", () => {
    document.title = "Just a moment";
    document.body.innerHTML = "<main>Checking your browser before accessing this site</main>";
    const reader = loadReader();
    const job = dynamicCpsJob("grassyhill.cps.golf");

    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "ACCESS_CHALLENGE",
      slots: []
    });
    expect(reader.readSnapshot(document, `${job.bookingUrl}/checkout`, job)).toMatchObject({
      status: "PAGE_MISMATCH",
      slots: []
    });
  });

  it("recognizes the CPS visitor security check without treating ordinary security copy as a challenge", () => {
    const reader = loadReader();
    const job = dynamicCpsJob();
    document.title = "Club Prophet";
    document.body.innerHTML = "<main>Club Prophet Security check · Verifying One quick check before you continue. To keep automated traffic away from tee sheets, point of sale, and member data, we sometimes confirm a visitor is human. Security by Cloudflare</main>";
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({ status: "ACCESS_CHALLENGE", slots: [] });
    document.body.innerHTML = `<main>Security information: we sometimes confirm a visitor is human.</main> <button class="btn-teesheet"><time datetime="2026-07-25T09:10:00">9:10 AM</time> <div>18 HOLES | 1 - 4 GOLFERS</div></button>`;
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({ status: "AVAILABLE" });
  });

  it("parses rendered TenFore cards without reading challenge-protected requests", () => {
    document.title = "TenFore | Golf Software";
    document.body.innerHTML = `
      <div class="filter-section" data-filter-key="selectedDate">
        <div class="filter-value">Jul 29, 2026</div>
      </div>
      <div class="bg-white text-xl font-medium leading-none rounded-t-lg p-4 pb-2">
        <div><div class="text-2xl font-bold">1:20 PM</div></div>
        <div><span>18</span><span>1-4</span></div>
        <div><span>$42.00</span><span>Online Booking</span></div>
      </div>
      <div class="bg-white text-xl font-medium leading-none rounded-t-lg p-4 pb-2">
        <div><div class="text-2xl font-bold">2:10 PM</div></div>
        <div><span>9</span><span>1-2</span></div>
        <div><span>$25.00</span><span>Online Booking</span></div>
      </div>
    `;
    const job = dynamicTenForeJob();
    const reader = loadTenForeReader() as Reader & {
      countRenderedSlots: (documentRoot: Document) => number;
    };

    expect(document.querySelectorAll(".text-2xl.font-bold")).toHaveLength(2);
    expect(reader.countRenderedSlots(document)).toBe(2);
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "AVAILABLE",
      readerVersion: "tenfore-rendered-v5",
      slots: [
        {
          startsAtLocal: "2026-07-29T13:20:00",
          holes: [18],
          minimumPlayers: 1,
          availableSpots: 4,
          priceCents: 4200
        }
      ]
    });
  });

  it("accepts only a dated TenFore call notice without inventory or conflicting evidence", () => {
    const job = dynamicTenForeJob();
    const reader = loadTenForeReader();
    const date = '<div class="filter-section" data-filter-key="selectedDate"><div class="filter-value">Jul 29, 2026</div></div>';
    const notice = '<div><h2>Call For Tee Time Availability</h2> <p>No online bookings available for this date. Call the pro shop for more information.</p></div>';
    const read = (html: string) => {
      document.body.innerHTML = html;
      return reader.readSnapshot(document, job.bookingUrl, job);
    };
    const snapshot = read(date + notice);
    expect(snapshot).toMatchObject({ status: "BOOKING_PAUSED", slots: [] });
    const result = localReaderResultSchema.parse({
      ...snapshot, jobId: job.id, observedAt: "2026-07-28T12:01:00.000Z"
    });
    expect(() => validateLocalReaderResultForJob(job, result)).not.toThrow();
    expect(() => validateLocalReaderResultForJob(job, {
      ...result, pageUrl: result.pageUrl.replace("07-29", "07-30")
    })).toThrow();
    expect(localReaderResultSchema.safeParse({ ...result, readerVersion: "tenfore-rendered-v4" }).success).toBe(false);
    expect(read(date.replace("29", "30") + notice).status).toBe("PAGE_MISMATCH");
    expect(read(date + notice + "Verify you are human").status).toBe("ACCESS_CHALLENGE");
    for (const html of [
      '<div style="display:none">' + notice + '</div>', notice + notice,
      notice.replace("for this date", "right now"), notice + "No tee times found",
      notice + "Loading tee times", notice + '<div class="results-grid"><div class="tee-time-card"></div></div>'
    ]) {
      expect(read(date + html).status).toBe("READER_ERROR");
    }
  });

  it("fails TenFore closed on a challenge, wrong date, or changed card shape", () => {
    const reader = loadTenForeReader();
    const job = dynamicTenForeJob();

    document.body.innerHTML = "<main>Verify you are human</main>";
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "ACCESS_CHALLENGE",
      slots: []
    });

    document.body.innerHTML = `
      <div class="filter-section" data-filter-key="selectedDate">
        <div class="filter-value">Jul 30, 2026</div>
      </div>
    `;
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "PAGE_MISMATCH",
      slots: []
    });

    document.body.innerHTML = `
      <div class="filter-section" data-filter-key="selectedDate">
        <div class="filter-value">Jul 29, 2026</div>
      </div>
      <div><div class="text-2xl font-bold">1:20 PM</div>Online Booking</div>
    `;
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "READER_ERROR",
      slots: []
    });
  });

  it("parses the current signed-out EZLinks result cards", () => {
    document.title = "Find Tee Times - Bally's (App)";
    document.body.innerHTML = `
      <input id="pickerDate" value="07/31/2026" />
      <div class="search-result-data">
        <strong>07/31/2026 / 3 players</strong>
        <strong>3 tee times</strong>
        <span>Course: Bally's Golf Links at Ferry Point</span>
      </div>
      <ul class="tee-time-block">
        <li>
          <span class="time">11:40 AM</span>
          <div class="price"><strong>$283.00</strong></div>
          <div title="18 holes"><img alt="Tee Time feature: 18 holes" /></div>
          <div title="Walking"><img alt="Tee Time feature: Walking" /></div>
          <span class="players">2–4 Players</span>
        </li>
        <li>
          <span class="time">2:30 PM</span>
          <div class="price"><strong>$225.00</strong></div>
          <div title="18 holes"><img alt="Tee Time feature: 18 holes" /></div>
          <span class="players">2 Players</span>
        </li>
        <li>
          <span class="time">4:10 PM</span>
          <div class="price"><strong>$199</strong></div>
          <div title="9 holes"><img alt="Tee Time feature: 9 holes" /></div>
          <div title="Include Cart"><img alt="Tee Time feature: Include Cart" /></div>
          <span class="players">3 Players</span>
        </li>
      </ul>
    `;
    const job = dynamicEzLinksJob();

    expect(loadEzLinksReader().readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "AVAILABLE",
      slots: [
        {
          startsAtLocal: "2026-07-31T11:40:00",
          timeLabel: "11:40 AM",
          holes: [18],
          minimumPlayers: 2,
          availableSpots: 4,
          priceCents: 28300,
          cartIncluded: false
        },
        {
          startsAtLocal: "2026-07-31T16:10:00",
          timeLabel: "4:10 PM",
          holes: [9],
          minimumPlayers: 3,
          availableSpots: 3,
          priceCents: 19900,
          cartIncluded: true
        }
      ]
    });
  });

  it("accepts an EZLinks facility name followed by its provider course suffix", () => {
    const reader = loadEzLinksReader();
    const job = {
      ...dynamicEzLinksJob("lakeofislesbest.ezlinksgolf.com"),
      targetDate: "2026-08-02",
      courseName: "Lake of Isles"
    };
    document.title = "Find Tee Times - Lake of Isles Best Available";
    document.body.innerHTML = `
      <input id="pickerDate" value="08/02/2026" />
      <div class="search-result-data">
        <strong>08/02/2026 / 2 players</strong>
        <strong>0 tee times</strong>
        <span>Course: Lake of Isles - North Course (Resort)</span>
      </div>
    `;

    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "NO_AVAILABILITY",
      slots: []
    });

    document.querySelector(".search-result-data span")!.textContent =
      "Course: Lake of Isles Resort";
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "PAGE_MISMATCH",
      slots: []
    });
  });

  it("fails EZLinks closed on the wrong course, wrong date, challenge, or changed cards", () => {
    const reader = loadEzLinksReader();
    const job = dynamicEzLinksJob();
    document.title = "Find Tee Times";
    document.body.innerHTML = `
      <input id="pickerDate" value="08/01/2026" />
      <div class="search-result-data">0 tee times Course: Bally's Golf Links at Ferry Point</div>
    `;
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "PAGE_MISMATCH"
    });

    document.body.innerHTML = `
      <input id="pickerDate" value="07/31/2026" />
      <div class="search-result-data">0 tee times Course: Other Golf Course</div>
    `;
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "PAGE_MISMATCH"
    });

    document.body.innerHTML = "<main>Just a moment... verify you are human</main>";
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "ACCESS_CHALLENGE"
    });

    document.body.innerHTML = "<main>Performing security verification</main>";
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "ACCESS_CHALLENGE"
    });

    document.body.innerHTML = `
      <input id="pickerDate" value="07/31/2026" />
      <div class="search-result-data">1 tee time Course: Bally's Golf Links at Ferry Point</div>
      <ul class="tee-time-block"><li><span>Changed result</span></li></ul>
    `;
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "READER_ERROR"
    });

    document.body.innerHTML = `
      <input id="pickerDate" value="07/31/2026" />
      <div class="search-result-data">2 tee times Course: Bally's Golf Links at Ferry Point</div>
      <ul class="tee-time-block">
        <li>
          <span class="time">11:40 AM</span>
          <div title="18 holes"></div>
          <span class="players">2-4 Players</span>
        </li>
      </ul>
    `;
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "READER_ERROR",
      slots: []
    });

    document.body.innerHTML = `
      <input id="pickerDate" value="07/31/2026" />
      <div class="search-result-data">0 tee times Course: Bally's Golf Links at Ferry Point</div>
      <div>Please Wait...</div>
    `;
    expect(reader.readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "READER_ERROR",
      slots: []
    });
    expect(
      reader.readSnapshot(document, "https://ballysapi.ezlinksgolf.com/checkout", job)
    ).toMatchObject({ status: "PAGE_MISMATCH" });
  });

  it("waits passively for an exact EZLinks Cloudflare challenge to clear", async () => {
    const reader = loadEzLinksReader();
    const job = dynamicEzLinksJob("lakeofislesbest.ezlinksgolf.com");
    const challengeUrl =
      "https://lakeofislesbest.ezlinksgolf.com/index.html?__cf_chl_rt_tk=temporary#!/search";
    expect(reader.isExpectedChallengePage?.(job, challengeUrl)).toBe(true);
    expect(
      reader.isExpectedChallengePage?.(
        job,
        "https://lakeofislesbest.ezlinksgolf.com/index.html?redirect=checkout#!/search"
      )
    ).toBe(false);

    document.body.innerHTML = "<main>Performing security verification</main>";
    let waits = 0;
    const passiveWindow = {
      setTimeout(callback: () => void) {
        waits += 1;
        if (waits === 2) {
          document.body.innerHTML = '<input id="pickerDate" value="07/31/2026" />';
        }
        callback();
        return waits;
      }
    };
    await expect(
      reader.waitForPassiveChallengeClearance?.(document, passiveWindow, 1_000)
    ).resolves.toBe(true);
    expect(waits).toBe(2);

    document.body.innerHTML = "<main>Performing security verification</main>";
    await expect(
      reader.waitForPassiveChallengeClearance?.(document, passiveWindow, 0)
    ).resolves.toBe(false);
  });

  it("fails closed when tee cards are visible but cannot be parsed", () => {
    document.title = "Grassy Hill Country Club";
    document.body.innerHTML = `
      <button class="btn-teesheet">
        <div>Loading tee-time details</div>
      </button>
    `;
    const job = dynamicCpsJob("grassyhill.cps.golf");

    expect(loadReader().readSnapshot(document, job.bookingUrl, job)).toMatchObject({
      status: "READER_ERROR",
      slots: [],
      readerVersion: "cps-rendered-v2"
    });
  });

  it("validates jobs and results and rejects malformed availability", () => {
    expect(localReaderJobSchema.parse(dynamicCpsJob("grassyhill.cps.golf"))).toMatchObject({
      courseKey: "cps:grassyhill.cps.golf",
      players: 2
    });

    expect(() =>
      localReaderResultSchema.parse({
        jobId: "job-1",
        courseKey: "cps:grassyhill.cps.golf",
        status: "AVAILABLE",
        observedAt: "2026-07-24T12:00:00.000Z",
        pageUrl: "https://grassyhill.cps.golf/onlineresweb/search-teetime",
        pageTitle: "Grassy Hill Country Club",
        slots: [],
        readerVersion: "test"
      })
    ).toThrow(/at least one slot/u);
  });

  it("signs job traffic and rejects a changed payload", () => {
    const secret = "test-device-secret-1234";
    const payload = '{"jobId":"job-1"}';
    const signature = signLocalReaderPayload(secret, payload);

    expect(verifyLocalReaderSignature(secret, payload, signature)).toBe(true);
    expect(verifyLocalReaderSignature(secret, '{"jobId":"job-2"}', signature)).toBe(false);
  });

  it("normalizes copied device tokens before saving and signing", () => {
    const backgroundSource = readFileSync(
      resolve(process.cwd(), "tools", "local-chrome-reader", "background.js"),
      "utf8"
    );
    const optionsSource = readFileSync(
      resolve(process.cwd(), "tools", "local-chrome-reader", "options.js"),
      "utf8"
    );

    expect(backgroundSource).toContain(
      'deviceToken: (settings.deviceToken || "").replace(/^\\uFEFF/u, "").trim()'
    );
    expect(optionsSource).toContain('.value.replace(/^\\uFEFF/u, "")');
    expect(optionsSource).toContain(".trim();");
  });

  it("selects courses and local dates without using page locale globals", () => {
    const contentSource = readFileSync(
      resolve(process.cwd(), "tools", "local-chrome-reader", "content.js"),
      "utf8"
    );

    expect(contentSource).not.toContain("Intl.DateTimeFormat");
    expect(contentSource).toContain("MONTH_NAMES[targetMonth - 1]");
    expect(contentSource).toContain("MONTH_SHORT_INDEX");
    expect(contentSource).toContain("async function chooseCourse(job)");
    expect(contentSource).toContain("async function choosePlayers(players)");
    expect(contentSource).toContain("reader.SKIP_PLAYER_SELECTION !== true");
    expect(contentSource).toContain("reader.SKIP_DATE_SELECTION !== true");
    expect(contentSource).toContain("const deadline = Date.now() + 10_000");
    expect(contentSource).toContain("await delay(100)");
    expect(contentSource).toContain(
      "const [targetYear, targetMonth, targetDayNumber] = targetDate"
    );
    expect(contentSource).toContain("const selectionDeadline = Date.now() + 10_000");
    expect(contentSource).toContain('button.getAttribute("aria-disabled") !== "true"');
    expect(contentSource).toContain(
      'if (dayNumbers.length > 0) return (visible?.textContent || "").trim()'
    );
  });

  it("surfaces reader setup errors without exposing private browser state", () => {
    const contentSource = readFileSync(
      resolve(process.cwd(), "tools", "local-chrome-reader", "content.js"),
      "utf8"
    );
    const backgroundSource = readFileSync(
      resolve(process.cwd(), "tools", "local-chrome-reader", "background.js"),
      "utf8"
    );

    expect(contentSource).toContain("`Reader error: ${detail}`.slice(0, 200)");
    expect(backgroundSource).toContain(": result.status,");
    expect(backgroundSource).not.toContain("document.cookie");
    expect(backgroundSource).not.toContain("localStorage");
  });

  it("retries fast page loads after the tab-to-job mapping settles", () => {
    const contentSource = readFileSync(
      resolve(process.cwd(), "tools", "local-chrome-reader", "content.js"),
      "utf8"
    );
    const backgroundSource = readFileSync(
      resolve(process.cwd(), "tools", "local-chrome-reader", "background.js"),
      "utf8"
    );

    expect(contentSource).toContain("PENDING_JOB_LOOKUP_LIMIT = 20");
    expect(contentSource).toContain("setTimeout(() => void readPendingJob(), 250)");
    expect(backgroundSource).toContain(
      'if (changeInfo.status === "complete") void wakePendingTab(tabId)'
    );
    expect(backgroundSource).toContain("await wakePendingTab(tab.id)");
  });

  it("rejects slots for the wrong date or an unsupported player count", () => {
    const job = localReaderJobSchema.parse(dynamicCpsJob("grassyhill.cps.golf"));
    const result = localReaderResultSchema.parse({
      jobId: job.id,
      courseKey: "cps:grassyhill.cps.golf",
      status: "AVAILABLE",
      observedAt: "2026-07-24T12:01:00.000Z",
      pageUrl: "https://grassyhill.cps.golf/onlineresweb/search-teetime",
      pageTitle: "Grassy Hill Country Club",
      slots: [
        {
          startsAtLocal: "2026-07-24T11:02:00",
          timeLabel: "11:02 AM",
          holes: [9, 18],
          minimumPlayers: 2,
          availableSpots: 4,
          priceCents: 7000,
          cartIncluded: true
        }
      ],
      readerVersion: "test"
    });

    expect(() => validateLocalReaderResultForJob(job, result)).toThrow(/requested local date/u);
    expect(() =>
      validateLocalReaderResultForJob({ ...job, targetDate: "2026-07-24", players: 1 }, result)
    ).toThrow(/requested players/u);
  });
});
