(function(root){
  const sheets={
    falcon:["Falcon Crest Golf Club","https://valorclubs.com/A_master/ui/publicteetime/dashboard.aspx"],
    trailhead:["Trailhead Golf Course","https://www.golfrev.com/go/tee_times/?htc=263&courseid=3811&r=1"],
    meadows:["The Meadows","https://moorheadgolf.activityreg.com/teeTimes"],
  };
  const allowed=(job,url)=>!!job && Object.hasOwn(sheets,job.courseKey) &&
    sheets[job.courseKey][0]===job.courseName && sheets[job.courseKey][1]===url && job.bookingUrl===url;
  const visible=e=>e && e.getBoundingClientRect().width>0 && !e.disabled && e.getAttribute("aria-disabled")!=="true";
  const button=(doc,label)=>[...doc.querySelectorAll("button")].find(b=>visible(b) && b.innerText.trim()===label);
  const dateText=(date,options)=>new Date(date+"T12:00Z").toLocaleDateString("en-US",{timeZone:"UTC",...options});
  const numeric=date=>dateText(date,{month:"2-digit",day:"2-digit",year:"numeric"});
  const full=date=>dateText(date,{weekday:"long",month:"long",day:"numeric",year:"numeric"});
  const emptyTrail="No times available on this date. Try another date.";
  const emptyMeadows="The Meadows\nThere are no available tee times based on the selected filters.";
  const searched=new WeakMap();
  function dated(doc,url,date,job) {
    if (!allowed(job,url) || date!==job.targetDate) return false;
    const body=doc.body.innerText;
    if (/captcha|verify you are human|sign out|log out|loading\.\.\./i.test(body)) return false;
    if(job.courseKey==="falcon") return body.includes("SIGN IN") &&
      body.replace(/\s+/g," ").includes("Results for "+dateText(date,{weekday:"short"})+", "+numeric(date)+" "+job.players+" Player"+(job.players===1?"":"s")+" 9 or 18 Holes") &&
      button(doc,"Falcon")?.getAttribute("aria-expanded")==="true";
    if(job.courseKey==="trailhead") return doc.querySelector("#date")?.value===numeric(date) &&
      doc.querySelector("#course")?.selectedOptions[0]?.textContent.trim()===job.courseName &&
      doc.querySelector("#player")?.selectedOptions[0]?.textContent.trim()==="All" &&
      body.split("\n").includes(full(date));
    return searched.get(job)===date && !!button(doc,"Back to find") && body.includes("\nThe Meadows\n");
  }
  function cards(doc) {
    return [...(button(doc,"Falcon")?.parentElement?.parentElement?.querySelectorAll('div[role="button"]')??[])].filter(visible);
  }
  async function selectCalendarDate(doc,job,url,deadline,delay) {
    const date=job.targetDate;
    async function wait(fn) {
      while(Date.now()<deadline && allowed(job,url())) {
        const found=fn();
        if(found) return found;
        await delay(180);
      }
      throw Error("Public date not confirmed");
    }
    if(job.courseKey==="falcon") {
      const player=await wait(()=>button(doc,String(job.players)));
      if(player.getAttribute("aria-pressed")==="false") {
        player.click();
        (await wait(()=>button(doc,"UPDATE SEARCH"))).click();
      }
      const label=dateText(date,{weekday:"short",month:"short",day:"numeric"}).toUpperCase();
      const tab=await wait(()=>[...doc.querySelectorAll('button[role="tab"]')].find(e=>visible(e)&&e.innerText===label));
      if(tab.getAttribute("aria-selected")==="false") tab.click();
    } else if(job.courseKey==="trailhead") {
      const input=await wait(()=>doc.querySelector("#date")?.value && !doc.body.innerText.includes("Loading...") && doc.querySelector("#date"));
      // GolfRev's day cells can clear the field without refreshing results.
      const parts=/^(\d\d)\/(\d\d)\/(\d{4})$/.exec(input.value);
      if(!parts) throw Error("Missing GolfRev date");
      const start=Date.UTC(+parts[3],+parts[1]-1,+parts[2]);
      const days=(Date.parse(date+"T00:00Z")-start)/86400000;
      if(!Number.isInteger(days)||days<0||days>14) throw Error("Outside visible search window");
      for(let i=1;i<=days;i++) {
        const next=await wait(()=>visible(doc.querySelector("#nextday"))&&doc.querySelector("#nextday"));
        next.click();
        const expected=new Date(start+86400000*i).toISOString().slice(0,10);
        await wait(()=>input.value===numeric(expected) && doc.body.innerText.includes(full(expected)) &&
          !doc.body.innerText.includes("Loading...") && visible(doc.querySelector("#nextday")));
      }
    } else {
      (await wait(()=>doc.body.innerText.includes("\nThe Meadows\n") && button(doc,"Back to find"))).click();
      const input=await wait(()=>[...doc.querySelectorAll('input[type=text]')].find(e=>visible(e)&&/^\d\d\/\d\d\/\d{4}$/.test(e.value)));
      if(input.value!==numeric(date)) {
        const picker=await wait(()=>[...doc.querySelectorAll(".react-datepicker__input-container button")].find(visible));
        picker.click();
        const day=await wait(()=>[...doc.querySelectorAll('[role=gridcell][aria-label^="Choose "]')].find(e=>visible(e)&&
          e.getAttribute("aria-label").slice(7).replace(/(\d)(st|nd|rd|th),/,"$1,")===full(date)));
        day.click();
      }
      await wait(()=>input.value===numeric(date) && visible(input) && doc.querySelector("#checked0")?.checked &&
        doc.body.innerText.includes("Moorhead Golf Courses\nThe Meadows\nVillage Green") &&
        doc.body.innerText.includes("Desired Time\nAll\nSearch"));
      (await wait(()=>button(doc,"Search"))).click();
      searched.set(job,date);
    }
    await wait(()=>dated(doc,url(),date,job));
  }
  function readSnapshot(doc,pageUrl,job) {
    const slots=[];
    const result=status=>({courseKey:job.courseKey,status,pageUrl,pageTitle:job.courseName,
      readerVersion:"public-sheet-v1",observedAt:new Date().toISOString(),slots:status==="AVAILABLE"?slots:[]});
    if(!dated(doc,pageUrl,job.targetDate,job)) return result("PAGE_MISMATCH");
    const body=doc.body.innerText;
    if(job.courseKey!=="falcon") {
      // A positive sheet needs a verified card shape before reporting capacity.
      const empty=job.courseKey==="trailhead"?body.includes(emptyTrail):body.includes(emptyMeadows);
      return result(empty&&!/\d+:\d\d\s*[AP]M/i.test(body)?"NO_AVAILABILITY":"READER_ERROR");
    }
    const area=button(doc,"Falcon").parentElement.parentElement;
    if(/^(Freedom|Cadet)$/m.test(area.innerText)) return result("PAGE_MISMATCH");
    for(const card of cards(doc)) {
      const match=/^((1[0-2]|0?[1-9]):([0-5]\d) (AM|PM))\s+(9|18)\s+\$[\d.,]+ Per Player$/i.exec(card.innerText.trim());
      if(!match || card.getAttribute("aria-pressed")!=="false") return result("READER_ERROR");
      const hour=Number(match[2])%12+(match[4].toUpperCase()==="PM"?12:0);
      slots.push({startsAtLocal:job.targetDate+"T"+String(hour).padStart(2,"0")+":"+match[3]+":00",
        timeLabel:match[1],holes:[Number(match[5])],minimumPlayers:job.players,availableSpots:job.players,
        priceCents:null,cartIncluded:false});
    }
    return result(slots.length && slots.length<=200?"AVAILABLE":"READER_ERROR");
  }
  root.TeeTimeSpotPublicSheetReader={SKIP_DATE_SELECTION:true,SKIP_PLAYER_SELECTION:true,WAIT_FOR_EXPLICIT_EMPTY_STATE:true,
    selectCalendarDate,readSnapshot,isAllowedPageUrl:allowed,isTargetDateVisible:dated,
    hasEmptyNotice:doc=>doc.body.innerText.includes(emptyTrail)||doc.body.innerText.includes(emptyMeadows),
    countRenderedSlots:(doc,date,job)=>job.courseKey==="falcon"?cards(doc).length:0};
})(globalThis);
