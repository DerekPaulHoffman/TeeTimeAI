(function(root){
  const sheets={
    papillion:["Eagle Hills Golf Course","https://www.golfrev.com/go/tee_times/?htc=73&courseid=2054&fromiframe=yes"],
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
  const golfRev=key=>key==="trailhead"||key==="papillion";
  // Normalize only leading zeros, never the order of month and day.
  function golfRevInput(doc) {
    const raw=doc.querySelector("#date")?.value??"";
    const parts=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
    if(!parts)return null;
    const day=parts[3]+"-"+parts[1].padStart(2,"0")+"-"+parts[2].padStart(2,"0");
    const time=Date.parse(day+"T00:00Z");
    return Number.isFinite(time) && new Date(time).toISOString().slice(0,10)===day?day:null;
  }
  function golfRevHeading(doc,date) {
    const expected=full(date),padded=expected.replace(/ (\d), /," 0$1, ");
    return doc.body.innerText.split("\n").some(line=>line.trim()===expected||line.trim()===padded);
  }
  const emptyPapillion="No times available.";
  const emptyMeadows="The Meadows\nThere are no available tee times based on the selected filters.";
  const searched=new WeakMap();
  const progress=new WeakMap();
  const selection=new WeakMap();
  const busySelector=".ui.active.dimmer,.ui.active.loader,.ui.loading,.loading.spinner,[aria-busy=true],[role=progressbar]";
  const busy=node=>node?.matches?.(busySelector)||node?.querySelector?.(busySelector);
  const meadowsField=doc=>[...doc.querySelectorAll('input[type=text]')].find(e=>visible(e)&&/^\d\d\/\d\d\/\d{4}$/.test(e.value));
  const meadowsForm=doc=>doc.body.innerText.includes("Moorhead Golf Courses\nThe Meadows\nVillage Green") && meadowsField(doc);
  const matchesFilters=(doc,date)=>meadowsForm(doc)?.value===numeric(date) &&
    doc.querySelector("#checked0")?.checked && doc.body.innerText.includes("Desired Time\nAll\nSearch");
  function isAccessChallenge(doc) {
    const text=doc.body?.innerText??"";
    return /captcha|verify (?:that )?you(?:'re| are) (?:a )?human|just a moment|checking your browser|security verification|turnstile|waiting room|access denied/i.test(text) ||
      (/you have been blocked|unable to access/i.test(text) && /security service|why have i been blocked|security solution/i.test(text));
  }
  function requirePublicForm(doc) {
    if(isAccessChallenge(doc) || /sign out|log out/i.test(doc.body.innerText))
      throw Error("Public calendar unavailable");
  }
  function dated(doc,url,date,job) {
    if (!allowed(job,url) || date!==job.targetDate) return false;
    const body=doc.body.innerText;
    if (/captcha|verify you are human|sign out|log out|loading\.\.\./i.test(body)) return false;
    if(job.courseKey==="falcon") return body.includes("SIGN IN") &&
      body.replace(/\s+/g," ").includes("Results for "+dateText(date,{weekday:"short"})+", "+numeric(date)+" "+job.players+" Player"+(job.players===1?"":"s")+" 9 or 18 Holes") &&
      button(doc,"Falcon")?.getAttribute("aria-expanded")==="true";
    if(golfRev(job.courseKey)) return golfRevInput(doc)===date &&
      doc.querySelector("#course")?.selectedOptions[0]?.textContent.trim()===job.courseName &&
      doc.querySelector("#player")?.selectedOptions[0]?.textContent.trim()==="All" &&
      golfRevHeading(doc,date);
    return searched.get(job)===date && body.includes("\nThe Meadows\n") &&
      (meadowsForm(doc) ? matchesFilters(doc,date) && !!button(doc,"Search") &&
        body.includes("Available Tee Times") : !!button(doc,"Back to find"));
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
    } else if(golfRev(job.courseKey)) {
      const initial=await wait(()=>!doc.body.innerText.includes("Loading...") && golfRevInput(doc));
      // GolfRev's day cells can clear the field without refreshing results.
      const start=Date.parse(initial+"T00:00Z");
      const days=(Date.parse(date+"T00:00Z")-start)/86400000;
      if(!Number.isInteger(days)||days<0||days>14) throw Error("Outside visible search window");
      for(let i=1;i<=days;i++) {
        const next=await wait(()=>visible(doc.querySelector("#nextday"))&&doc.querySelector("#nextday"));
        requirePublicForm(doc);
        const before=section(doc,job.courseKey),oldContent=before?.firstElementChild;
        next.click();
        const expected=new Date(start+86400000*i).toISOString().slice(0,10);
        await wait(()=>{
          requirePublicForm(doc);
          if(golfRevInput(doc)!==expected || !golfRevHeading(doc,expected) ||
              doc.body.innerText.includes("Loading..."))return false;
          if(visible(doc.querySelector("#nextday")))return true;
          // The last selectable day may not offer another advance. Never
          // accept a new heading over the preceding day's results.
          const after=section(doc,job.courseKey);
          return i===days && !!after && !busy(after) &&
            (after!==before || (!!after.firstElementChild && after.firstElementChild!==oldContent));
        });
      }
    } else {
      // ActivityReg remounts the form when the initial results arrive. Reacquire
      // the live input and allow one lost selection within the original deadline.
      searched.delete(job);
      progress.delete(job);
      const steps={form:false,opens:0,picks:0};
      selection.set(job,steps);
      let lastBack=0,backs=0,lastOpen=null,lastPick=null,retryAt=0;
      const search=await wait(()=>{
        requirePublicForm(doc);
        if(busy(doc.body)) return;
        const input=meadowsForm(doc);
        if(!input) {
          const back=doc.body.innerText.includes("\nThe Meadows\n") && button(doc,"Back to find");
          if(back && backs<2 && Date.now()-lastBack>1500) {
            lastBack=Date.now();
            backs++;
            back.click();
            requirePublicForm(doc);
            if(matchesFilters(doc,date)) return button(doc,"Search");
          }
          return;
        }
        steps.form=true;
        if(matchesFilters(doc,date)) return button(doc,"Search");
        if(!doc.querySelector("#checked0")?.checked || input.value===numeric(date) || steps.picks>=2 ||
            (input===lastPick && Date.now()<retryAt)) return;
        const days=[...doc.querySelectorAll('[role=gridcell][aria-label^="Choose "]')].filter(visible);
        if(days.length) {
          const match=days.filter(e=>e.getAttribute("aria-label").slice(7).replace(/(\d)(st|nd|rd|th),/,"$1,")===full(date));
          if(match.length!==1) return;
          lastPick=input;
          lastOpen=null;
          retryAt=Date.now()+1500;
          steps.picks++;
          match[0].click();
          return;
        }
        if(steps.opens>=2 || (input===lastOpen && Date.now()<retryAt)) return;
        const picker=[...doc.querySelectorAll(".react-datepicker__input-container button")].filter(visible);
        if(picker.length!==1) return;
        lastOpen=input;
        retryAt=Date.now()+1500;
        steps.opens++;
        picker[0].click();
      });
      requirePublicForm(doc);
      if(!allowed(job,url()) || !matchesFilters(doc,date) || button(doc,"Search")!==search || busy(doc.body))
        throw Error("Public calendar changed");
      const previous=section(doc,"meadows");
      // On desktop the filter form stays mounted. Require evidence that
      // Search actually refreshed the results before accepting identical text.
      let changed=!previous;
      const timer=doc.defaultView?.performance;
      const start=timer?.now();
      const state={loading:false,network:false,calendar:false,success:false};
      progress.set(job,state);
      const refreshed=()=>{
        const loading=!!busy(doc.body);
        if(loading) state.loading=true;
        for(const entry of timer?.getEntriesByType("resource")??[]) {
          if(entry.startTime<start || !["fetch","xmlhttprequest"].includes(entry.initiatorType)) continue;
          const link=new URL(entry.name);
          if(link.protocol!=="https:" || !link.hostname.endsWith(".activityreg.com")) continue;
          state.network=true;
          if(!/tee[-_]?times?|teegolf|golf.*availab/i.test(link.pathname)) continue;
          state.calendar=true;
          if(entry.responseStatus>=400) state.failed=true;
          if(entry.responseStatus===200 && entry.responseEnd>start) state.success=true;
        }
        return !state.failed && !loading && (changed || section(doc,"meadows")!==previous ||
          state.success || (state.loading && state.network)) &&
          !/something went wrong|try again|unable to|failed|error|loading/i.test(doc.body.innerText);
      };
      const observer=typeof MutationObserver==="function" && new MutationObserver(records=>{
        if(records.some(r=>r.target?.matches?.(busySelector) || [...r.addedNodes,...r.removedNodes].some(busy))) state.loading=true;
        if(records.some(r=>(r.type==="childList" && previous?.contains(r.target)) ||
            [...r.removedNodes].some(n=>n===previous || n.contains?.(previous)))) changed=true;
      });
      try {
        if(observer) observer.observe(doc.body,{childList:true,subtree:true,attributes:true,
          attributeFilter:["disabled","aria-busy","class"]});
        search.click();
        await wait(()=>{
          requirePublicForm(doc);
          return button(doc,"Back to find") || (refreshed() &&
            matchesFilters(doc,date) && button(doc,"Search") && section(doc,"meadows"));
        });
      } finally {if(observer) observer.disconnect();}
      searched.set(job,date);
    }
    await wait(()=>dated(doc,url(),date,job));
  }
  function section(doc,key) {
    if(golfRev(key)) return doc.querySelector("#tee_time_table_container");
    const titles=[...doc.querySelectorAll(".ui.header")].filter(e=>
      visible(e) && e.innerText.trim()==="The Meadows");
    if(titles.length!==1) return null;
    let area=titles[0].parentElement;
    while(area && area!==doc.body && area.innerText.trim()==="The Meadows") area=area.parentElement;
    if(!area || area===doc.body || !area.innerText.trim().startsWith("The Meadows\n") ||
        /Village Green|Back to find/.test(area.innerText)) return null;
    return area;
  }
  function openingRows(area,key) {
    if(!area) return [];
    if(golfRev(key)) return [...(area.firstElementChild?.children??[])].filter(visible);
    return [...area.querySelectorAll("button")].filter(e=>e.getBoundingClientRect().width>0);
  }
  function parseOpenings(area,job) {
    if(!area) return null;
    const trail=golfRev(job.courseKey);
    const text=area.innerText.trim();
    if(trail ? (text===emptyPapillion || text===emptyTrail) : text===emptyMeadows) return [];
    const rows=openingRows(area,job.courseKey);
    if(!rows.length || rows.length>200 || /loading|try again|error|no (?:available )?times|no available tee times/i.test(text)) return null;
    const slots=new Map();
    const clock=/\b(1[0-2]|0?[1-9]):([0-5]\d)\s*([AP])\.?M\.?(?!\w)/gi;
    if((text.match(clock)??[]).length!==rows.length) return null;
    for(const row of rows) {
      let label,remaining;
      if(trail) {
        // GolfRev's own party filter reads the third field in each result.
        const fields=row.children[0]?.children[0]?.children[0]?.children[0]?.children;
        const capacity=fields?.[2]?.innerText.trim();
        const count=/^([1-4])(?:\s+(?:players?|golfers?|spots?|available|left|open)\b|$)/i.exec(capacity??"");
        if(!count || !visible(fields[2]) || /sold out|unavailable|full|members only|call (?:us|course)/i.test(row.innerText)) return null;
        const action=[row,...row.querySelectorAll("[onclick],a[href]")].filter(e=>visible(e) &&
          !e.classList.contains("disabled") && /^(?:javascript:\s*)?showBooking\s*\(/i.test((e.getAttribute("onclick")||e.getAttribute("href")||"").trim()));
        if(action.length!==1) return null;
        label=row.innerText;
        remaining=Number(count[1]);
      } else {
        let card=row.parentElement;
        while(card && card!==area && !/\bAvailability\b/.test(card.innerText)) card=card.parentElement;
        if(!card || card===area || card.querySelectorAll("button").length!==1) return null;
        label=card.innerText;
        const capacity=/\bAvailability\s*([0-4])\s*\/\s*([0-4])\b/i.exec(label);
        if(!capacity || !/\bTime\s*\d/i.test(label) || +capacity[1]>+capacity[2]) return null;
        if(row.innerText.trim()==="Full" && !visible(row)) continue;
        if(row.innerText.trim()!=="Sign Up" || !visible(row) || row.classList.contains("disabled") || !+capacity[1]) return null;
        remaining=Number(capacity[1]);
      }
      const times=[...label.matchAll(clock)];
      if(times.length!==1) return null;
      if(remaining<job.players) continue;
      const [,h,m,period]=times[0];
      const hour=Number(h)%12+(period.toUpperCase()==="P"?12:0);
      const startsAtLocal=job.targetDate+"T"+String(hour).padStart(2,"0")+":"+m+":00";
      if(slots.has(startsAtLocal)) return null;
      slots.set(startsAtLocal,{startsAtLocal,timeLabel:Number(h)+":"+m+" "+period.toUpperCase()+"M",
        holes:[],minimumPlayers:1,availableSpots:remaining,priceCents:null,cartIncluded:false});
    }
    return [...slots.values()];
  }
  function readSnapshot(doc,pageUrl,job) {
    const slots=[];
    const result=status=>({courseKey:job.courseKey,status,pageUrl,pageTitle:job.courseName,
      readerVersion:version(job),
      observedAt:new Date().toISOString(),slots:status==="AVAILABLE"?slots:[]});
    if(!dated(doc,pageUrl,job.targetDate,job)) return result("PAGE_MISMATCH");
    if(job.courseKey!=="falcon") {
      const openings=parseOpenings(section(doc,job.courseKey),job);
      if(!openings) return job.courseKey==="papillion"
        ? failureSnapshot(job,pageUrl,"READER_ERROR",doc) : result("READER_ERROR");
      slots.push(...openings);
      return result(slots.length?"AVAILABLE":"NO_AVAILABILITY");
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
  const version=job=>job.courseKey==="falcon"?"public-sheet-v1":job.courseKey==="trailhead"?"public-sheet-v7":job.courseKey==="meadows"?"public-sheet-v6":"public-sheet-v10";
  function failureSnapshot(job,pageUrl,status,doc=root.document) {
    if(!allowed(job,pageUrl) || !["READER_ERROR","ACCESS_CHALLENGE","PAGE_MISMATCH"].includes(status)) return null;
    let renderFlags;
    if(doc?.body && (golfRev(job.courseKey)||job.courseKey==="meadows")) {
      const d=doc, date=job.targetDate;
      const state=progress.get(job);
      const steps=selection.get(job);
      // Bit two distinguishes date selection diagnostics from refresh evidence.
      const flags=job.courseKey==="meadows" ?
        (state ? [matchesFilters(d,date),true,state.loading,state.network,state.calendar,state.success,searched.get(job)===date] :
          [matchesFilters(d,date),false,steps?.form,steps?.opens,steps?.picks,steps?.opens>1 || steps?.picks>1,false]) :
        [d.querySelector("#date"),golfRevInput(d)===date,visible(d.querySelector("#nextday")),
          golfRevHeading(d,date),section(d,job.courseKey),section(d,job.courseKey)?.innerText.trim()===emptyPapillion,dated(d,pageUrl,date,job)];
      renderFlags=flags.map(flag=>flag?"1":"0").join("");
    }
    return {courseKey:job.courseKey,status,pageUrl,pageTitle:job.courseName,...(renderFlags?{renderFlags}:{}),
      readerVersion:version(job),observedAt:new Date().toISOString(),slots:[]};
  }
  const venue="Lakeside Village Golf & Athletic Club";
  const lakeAllowed=(job,url)=>job?.courseKey==="lakeside" && job.courseName==="Lakeside Village Golf & Athltc" &&
    url===job.bookingUrl && url==="https://www.golfnow.com/tee-times/facility/15905-lakeside-village-golf-athletic-club/search#date="+
      dateText(job.targetDate,{month:"short",day:"numeric",year:"numeric"}).replace(",","").replaceAll(" ","+");
  const lakeVersion="public-sheet-v9";
  // Four diagnostic bits on an unsettled page. Never transmit page text,
  // account details, search values, or a different venue's address.
  const issue={route:1,session:2,challenge:3,selection:4,heading:5,missingDay:6,day:7,address:8,identity:9};
  function lakeIssue(doc,url,date,job) {
    if(!lakeAllowed(job,url) || date!==job.targetDate) return issue.route;
    const clean=value=>(value??"").replace(/\s+/g," ").trim();
    const body=clean(doc.body?.innerText);
    if(/\b(?:sign|log)[ -]?out\b/i.test(body)) return issue.session;
    if(/verify (?:that )?you are human|captcha|checking your browser|access denied/i.test(body)) return issue.challenge;
    const title=venue+" Tee Times - Fayetteville, AR | GolfNow";
    const header=clean(doc.querySelector("h1")?.innerText);
    const selected=clean(doc.querySelector("#fed-search-big")?.value);
    if(selected && selected!==venue) return issue.selection;
    const dayLabel=dateText(date,{weekday:"short",month:"short",day:"numeric"});
    const expected="Showing Tee Times for: "+venue+" on ";
    const unpad=value=>value.replace(/ 0([1-9])(?=,|$)/," $1");
    const headings=[...doc.querySelectorAll("h2")].map(e=>clean(e.innerText)).filter(t=>/^Showing Tee Times for:/i.test(t));
    const labels=[dayLabel,dayLabel+", "+date.slice(0,4),full(date)];
    if(headings.some(t=>!t.startsWith(expected) || !labels.includes(unpad(t.slice(expected.length))))) return issue.heading;
    const days=[...doc.querySelectorAll("button.fed-search-input")].flatMap(e=>
      clean(e.innerText).match(/\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [A-Z][a-z]+ \d{1,2}, \d{4}\b/g)??[]);
    if(!days.length) return issue.missingDay;
    if(days.some(value=>unpad(value)!==full(date))) return issue.day;
    const address=/\b200 Village Lake Dr(?:ive)?\.?, Fayetteville, (?:Arkansas|AR),? 72703\b/g;
    const remainder=body.replace(address,"");
    if(/\b\d{1,5} [^,]{1,55}, [a-z .'-]{2,45}, (?:[a-z]{2}|Arkansas),? \d{5}\b/i.test(remainder)) return issue.address;
    const local=header===venue+" in Fayetteville, Arkansas" || header===venue+" in Fayetteville, AR";
    const named=local || (doc.title===title && header===venue);
    if(remainder!==body) return named && (headings.length || doc.title===title) ? 0 : issue.identity;
    // The city and selected venue must agree when the address is collapsed.
    // An exact date summary may render independently of the address panel.
    if(doc.title!==title) return issue.identity;
    if(headings.length) return named && selected===venue ? 0 : issue.identity;
    return named || (!header && selected===venue) ? 0 : issue.identity;
  }
  const lakeDated=(doc,url,date,job)=>lakeIssue(doc,url,date,job)===0;
  // Hidden duplicates in a promotion carousel cannot prove player capacity.
  const lakeTimes=doc=>[...doc.querySelectorAll("time")].filter(t=>t.getClientRects().length>0 &&
    !t.hidden && !t.parentElement?.closest("[hidden],[aria-hidden=true]") &&
    (typeof t.checkVisibility!=="function" || t.checkVisibility({visibilityProperty:true,opacityProperty:true})));
  function lakeSnapshot(doc,pageUrl,job) {
    const result=(status,slots=[])=>({courseKey:job.courseKey,status,pageUrl,pageTitle:job.courseName,
      readerVersion:lakeVersion,observedAt:new Date().toISOString(),slots});
    if(!lakeDated(doc,pageUrl,job.targetDate,job)) return result("PAGE_MISMATCH");
    const seen=new Set(),offers=new Map(),promos=[];
    const times=lakeTimes(doc);
    // The first bit distinguishes a dated list from a page that never settled.
    const flags=[true,times.length>4,times.length>20,false,false,false,false];
    const error=()=>({...result("READER_ERROR"),renderFlags:flags.map(Number).join("")});
    let incomplete=false;
    for(const time of times) {
      const parts=/^(1[012]|0?[1-9]):([0-5]\d)\s*(AM|PM)$/i.exec((time.innerText||time.textContent||"").trim());
      const link=time.closest("a");
      const card=link?.innerText.replace(/\s+/g," ");
      if(!parts || !card) {incomplete=true;continue;}
      flags[3]=true;
      const [,hour,minute]=parts,period=parts[3].toUpperCase();
      const hh=String(Number(hour)%12+(period==="PM"?12:0)).padStart(2,"0");
      const startsAtLocal=job.targetDate+"T"+hh+":"+minute+":00";
      const limits=/\b9\s*\/\s*([1-4])\s*[-–]\s*([1-4])\s*\//;
      const capacity=limits.exec(card)??limits.exec(link.textContent??"");
      if(!capacity && /daily deal/i.test(card)) {promos.push(startsAtLocal);flags[4]=true;continue;}
      if(!capacity || capacity[1]>capacity[2]) {incomplete=true;continue;}
      flags[5]=true;
      seen.add(startsAtLocal);
      const minimumPlayers=Number(capacity[1]),availableSpots=Number(capacity[2]);
      if(minimumPlayers<=job.players && job.players<=availableSpots)
        offers.set(startsAtLocal,{startsAtLocal,timeLabel:hour+":"+minute+" "+period,holes:[9],
          minimumPlayers,availableSpots,priceCents:null,cartIncluded:false});
    }
    flags[6]=incomplete;
    if(!seen.size || incomplete || promos.some(t=>!seen.has(t))) return error();
    return result(offers.size?"AVAILABLE":"NO_AVAILABILITY",[...offers.values()]);
  }
  root.TeeTimeSpotLakesideReader={SKIP_DATE_SELECTION:true,SKIP_PLAYER_SELECTION:true,
    isAllowedPageUrl:lakeAllowed,isTargetDateVisible:lakeDated,readSnapshot:lakeSnapshot,
    isAccessChallenge:doc=>/verify (?:that )?you are human|captcha|checking your browser|access denied/i.test(doc.body?.innerText??""),
    failureSnapshot:(job,pageUrl,status,doc=document)=>{
      const failure=lakeIssue(doc,pageUrl,job.targetDate,job);
      const times=lakeTimes(doc);
      const capacity=times.some(e=>/\b9\s*\/\s*[1-4]\s*[-–]\s*[1-4]/.test(e.closest("a")?.innerText??""));
      return {courseKey:job.courseKey,pageUrl,status,pageTitle:job.courseName,
        renderFlags:"0"+failure.toString(2).padStart(4,"0")+Number(times.length>0)+Number(capacity),
        observedAt:new Date().toISOString(),readerVersion:lakeVersion,slots:[]};
    },
    countRenderedSlots:doc=>lakeTimes(doc).length,
    async prepareRenderedResults(doc,win,job) {
      if(!job || !lakeDated(doc,win.location.href,job.targetDate,job)) return;
      const times=lakeTimes(doc);
      times.at(-1)?.scrollIntoView?.({block:"center",behavior:"instant"});
      // A promoted time has no player count. Reveal the public list once
      // and leave all validation to the ordinary bounded snapshot loop.
      if(times.length && times.every(t=>{
        const link=t.closest("a");
        return /daily deal/i.test(link?.innerText??"") &&
          !/\b9\s*\/\s*[1-4]\s*[-–]\s*[1-4]\s*\//.test((link.innerText??"")+" "+(link.textContent??""));
      }) && lakeDated(doc,win.location.href,job.targetDate,job))
        win.scrollBy({top:Math.min(win.innerHeight,1000),behavior:"instant"});
    }};
  root.TeeTimeSpotPublicSheetReader={failureSnapshot,isAccessChallenge,SKIP_DATE_SELECTION:true,SKIP_PLAYER_SELECTION:true,WAIT_FOR_EXPLICIT_EMPTY_STATE:true,
    selectCalendarDate,readSnapshot,isAllowedPageUrl:allowed,isTargetDateVisible:dated,
    hasEmptyNotice:doc=>doc.body.innerText.includes(emptyTrail)||doc.body.innerText.includes(emptyMeadows)||
      doc.body.innerText.includes(emptyPapillion),
    countRenderedSlots:(doc,date,job)=>job.courseKey==="falcon"?cards(doc).length:
      openingRows(section(doc,job.courseKey),job.courseKey).length};
})(globalThis);
