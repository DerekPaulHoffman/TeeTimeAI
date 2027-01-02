"use strict";
(() => {
  let running = false;
  let finished = false;
  const startedAt = Date.now();
  let retryTimer;
  let pauseSeenAt;
  let tableLead;
  function namedTeeTimes(label) {
    if(!/\btee times?\b/i.test(label))return;
    const name=label.replace(/^(?:book |reserve |view )?(?:a )?tee times?(?: at| for)?[ :–-]+/i,"")
      .replace(/[ :–-]+(?:(?:book|reserve|view) )?(?:a )?tee times?$/i,"").trim();
    if(name!==label && !/^(?:book|view|reserve|find|online|public|available|check)(?: a)?$/i.test(name) &&
        /^[a-zA-Z0-9 .&'/-]{4,100}$/.test(name))return name;
  }
  function omahaDirectory(text) {
    // Keep the original city heading. Alternate wording must explicitly
    // identify the golf courses the city operates in the same clause.
    return /\bOmaha Parks & Recreation operates\b/i.test(text) ||
      /\bOmaha Parks (?:&|and) Recreation (?:manages|operates) (?:(?:[1-9]\d?|one|two|three|four|five|six|seven|eight|nine|ten) )?(?:(?:public|municipal) )?golf courses?\b/i.test(text);
  }
  // Keep the named, visible rows so an unlabelled button outside a course
  // row can never be associated with the nearest course on the page.
  const courseLabel=name=>name.trim().toLowerCase().replace(/ golf (?:course|club)$/,"");
  function omahaCourseTables(text) {
    if (!/^Golf Course [–-] City of Omaha Parks and Recreation$/i.test(document.title?.trim()??"") ||
        !/\bOfficial Website Of The City Of Omaha, NE\b/i.test(text) ||
        !/\bOmaha['’]s Premier Golf Courses\b/i.test(text) ||
        !text.includes("18-Hole Golf Courses") || !text.includes("9-Hole Golf Courses")) return false;
    const shown=node=>!!node && !node.closest('[hidden],[inert],[aria-hidden="true"],[aria-busy="true"]') &&
      node.checkVisibility?.({visibilityProperty:true,opacityProperty:true})===true;
    const names=new Map();
    for (const id of ["tablepress-25","tablepress-26"]) {
      const tables=document.querySelectorAll("table#"+id);
      if(tables.length!==1 || !shown(tables[0]) || tables[0].rows.length!==5)return false;
      for(const row of Array.from(tables[0].rows).slice(1)) {
        const cell=row.cells[0];
        if(!shown(row) || !shown(cell))return false;
        const name=cell.innerText.replace(/\s+/g," ").match(/^([a-z][a-z .'-]{2,55} golf course)\b/i)?.[1];
        if(!name || !text.toLowerCase().includes(name.toLowerCase()))return false;
        names.set(courseLabel(name),{row,name});
      }
    }
    return names.size===8 && names;
  }
  const generic=/^(?:(?:book|reserve|view) )?(?:a )?tee times?$/i;
  // Keep this exact allowlist in sync with cityWidgetId. Only report the
  // signed city link. The reader never visits a widget or follows a redirect.
  function widgetId(url) {
    const id=/^https:\/\/www\.chronogolf\.com\/club\/([1-9]\d{0,9})\/widget\?(?:medium=widget&source=club|target=_blank&source=chronogolf&medium=profile)$/.exec(url)?.[1];
    return id && Number(id)<=2147483647 ? id : null;
  }
  function publicControl(a) {
    return !a.closest?.('[aria-busy="true"],[disabled],.disabled') &&
      !a.hasAttribute?.("onclick") && !a.hasAttribute?.("download") &&
      !/\b(?:members?|private|sign[ -]?in|log[ -]?in|account|passholders?|residents? only)\b/i.test(a.getAttribute?.("title")??"");
  }
  function tableCourse(tables,a,label,aria) {
    const row=a.closest?.("tr");
    const inRow=row && [...tables.values()].find(entry=>entry.row===row);
    const labels=[label,aria].filter(Boolean);
    if(!labels.length || (row && !inRow) || !publicControl(a))return;
    let entry=inRow;
    for(const text of labels) {
      if(generic.test(text))continue;
      const name=namedTeeTimes(text);
      const match=name && tables.get(courseLabel(name));
      if(!match || (entry && entry!==match))return;
      entry=match;
    }
    return entry?.name;
  }
  const accessNotice = /\b(?:access denied|request (?:was )?blocked|just a moment|checking your browser|verify (?:that )?you are human|security (?:verification|check)|captcha|turnstile|waiting room)\b/i;
  // A generic booking instruction can coexist with a current citywide pause.
  // Only an explicit statement of availability contradicts the pause. Do not
  // turn an old, negated or conflicting notice into a reopening signal.
  function omahaPause(text) {
    const mentionsPause = /\bonline (?:reservations?|bookings?)\b[^.!?]{0,48}\b(?:temporarily unavailable|paused|suspended)\b/i.test(text);
    if (!mentionsPause) return false;
    const paused = /\bonline (?:reservations?|bookings?) (?:(?:is|are|will be|will remain|remains?|have been|has been) )?(?:(?:now|currently) )?(?:temporarily unavailable|(?:temporarily )?(?:paused|suspended))\b/i.test(text);
    if (!paused ||
        /\bonline (?:reservations?|bookings?)\b[^.!?]{0,32}\b(?:no longer|not|never|was|were|previously|formerly|may be|might be)\b[^.!?]{0,24}\b(?:temporarily unavailable|paused|suspended)\b/i.test(text) ||
        /\bonline (?:reservations?|bookings?) (?:(?:is|are|have|has) )?(?:(?:now|currently|again) )?(?:available|open|reopened|resumed|restored)\b/i.test(text) ||
        /\b(?:reservations?|bookings?) (?:is|are) (?:now )?(?:available|open) online\b/i.test(text)) return null;
    return true;
  }
  function retry() {
    if (finished || retryTimer || Date.now() - startedAt >= 20_000) return;
    retryTimer = setTimeout(() => { retryTimer = undefined; void read(); }, 500);
  }
  async function failedDirectory(job,readDiagnostic) {
    await chrome.runtime.sendMessage({type:"LOCAL_READER_RESULT",result:{
      purpose:"OUTDOOR_DIRECTORY",directory:"omaha",jobId:job.id,observedAt:new Date().toISOString(),
      readerVersion:"directory-v1",paused:false,entries:[],readFailure:"NO_RESULT",readDiagnostic
    }});
    finished=true;
    clearTimeout(retryTimer);
  }
  async function read() {
    if (running || finished) return;
    running = true;
    try {
      const tabId = (await chrome.runtime.sendMessage({ type: "LOCAL_READER_IDENTIFY_TAB" }))?.tabId;
      if(!Number.isInteger(tabId) || tabId<=0) { retry(); return; }
      const { pendingJobs = {} } = await chrome.storage.local.get("pendingJobs");
      const job = pendingJobs[String(tabId)]?.job;
      if (!job) { retry(); return; }
      if (job.purpose==="OUTDOOR_DIRECTORY") {
        const city=job.directory==="albuquerque";
        const here=location.href.replace(/\/$/,"");
        const text=document.body.innerText.replace(/\s+/gu," ").trim();
        if(here!==job.bookingUrl.replace(/\/$/,"") || !(Date.parse(job.expiresAt)>Date.now()))return;
        const omaha=job.directory==="omaha" && location.href==="https://parks.omaha.gov/golf-course/";
        if(!omaha && !city)return;
        if(/captcha|security verification|verify you are human/i.test(text) ||
            (omaha && (accessNotice.test(text) || accessNotice.test(document.title??"")))) {
          if(omaha)await failedDirectory(job,"ACCESS_NOTICE");
          return;
        }
        const entries=[];
        if(city) {
          for(const a of document.querySelectorAll("a[href]")) {
            const name=a.querySelector("h2")?.innerText.trim();
            if(!name || !/book a tee time/i.test(a.innerText)) continue;
            const u=new URL(a.href);
            const code=u.searchParams.get("secondarycode");
            const holes=Number(u.searchParams.get("numberofholes"));
            if(u.origin!==location.origin || u.pathname!=="/webtrac/web/search.html" || u.username || u.password ||
                u.searchParams.get("module")!=="GR" || !/^[1-9]\d{0,8}$/.test(code) ||
                ![9,18].includes(holes) || !/^[a-zA-Z0-9 .&'/-]{2,100}$/.test(name) ||
                ["secondarycode","numberofholes","module"].some(k=>u.searchParams.getAll(k).length!==1)) continue;
            entries.push({name,code,holes});
          }
        }
        let paused=city ? false : omahaPause(text);
        const needsTables=omaha && !omahaDirectory(text);
        const tables=needsTables && omahaCourseTables(text);
        if(tableLead && tableLead.inTable!==!!tables) {await failedDirectory(job,"AMBIGUOUS_NOTICE");return;}
        if(city ? !entries.length : needsTables && !tables) {
          if(needsTables)pauseSeenAt=undefined;
          if(omaha && Date.now()-startedAt>=19_500)
            await failedDirectory(job,text?"DIRECTORY_IDENTITY_UNCONFIRMED":"EMPTY_DOCUMENT");
          else retry();
          return;
        }
        const bookingLinks=[];
        const widgets=new Set();
        if(omaha) {
          // A stable city listing supplies a lead only. Provider identity
          // and dated public openings must still be verified independently.
          for(const a of document.querySelectorAll("a[href]")) {
            if(a.closest?.('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"]') ||
                (a.checkVisibility && !a.checkVisibility({visibilityProperty:true,opacityProperty:true})))continue;
            const label=(a.innerText||"").replace(/\s+/g," ").trim();
            const aria=(a.getAttribute?.("aria-label")||"").replace(/\s+/g," ").trim();
            const name=tables ? tableCourse(tables,a,label,aria) :
              namedTeeTimes(label && !generic.test(label) ? label : aria);
            if(!name || (!tables && aria && !generic.test(aria) && namedTeeTimes(aria)?.toLowerCase()!==name.toLowerCase()))continue;
            let u;
            try {u=new URL(a.href);} catch {continue;}
            const widget=widgetId(u.href);
            if(u.protocol!=="https:" || u.username || u.password || u.port ||
                (u.hash && u.hash!=="#teetimes") || (u.search && !widget && !/^\?course=[1-9]\d{0,8}$/.test(u.search))) continue;
            if(widget) {
              const title=(a.getAttribute?.("title")??"").replace(/\s+/g," ").trim();
              const titled=title && !generic.test(title) ? namedTeeTimes(title) || title : "";
              if((a.getAttribute?.("href")??a.href)!==u.href || !publicControl(a) ||
                  (!tables && !namedTeeTimes(label)) || (titled && courseLabel(titled)!==courseLabel(name)) ||
                  /\b(?:members?|private|account|login|sign[ -]?in|session|checkout|password|payment|redirect)\b/i.test(name))continue;
              if(widgets.has(widget)) {await failedDirectory(job,"AMBIGUOUS_NOTICE");return;}
              widgets.add(widget);
            } else if(u.hostname==="www.chronogolf.com") {
              // Keep only the public profile as printed by the city. Do not
              // forward filters, redirects or a normalized, different path.
              const raw=a.getAttribute?.("href")??a.href;
              const slug=/^https:\/\/www\.chronogolf\.com\/club\/([a-z0-9]+(?:-[a-z0-9]+)*-golf-(?:course|club))(?:-nebraska)?$/.exec(raw)?.[1];
              if(!slug || raw!==u.href || raw.length>160 || /(?:^|-)(?:log-?in|sign-?in|account|token|session|checkout|private|members?|admin|password|cancel|register|payment|reservations?)(?:-|$)/.test(slug))continue;
              if(tables && courseLabel(slug.replaceAll("-"," "))!==courseLabel(name))continue;
            } else if(tables) {
              if(!/^https:\/\/[a-z0-9-]+\.book\.teeitup\.(?:com|golf)\/\?course=[1-9]\d{0,8}$/.test(u.href) ||
                  (a.getAttribute?.("href")??a.href)!==u.href)continue;
            } else if(!/^https:\/\/(?:[a-z0-9-]+\.cps\.golf\/|[a-z0-9-]+\.book\.teeitup\.(?:golf|com)\/(?:\?course=[1-9]\d{0,8})?|foreupsoftware\.com\/index\.php\/booking\/\d+(?:\/\d+)?(?:#teetimes)?|app\.membersports\.com\/tee-times\/[1-9]\d{0,9}\/[1-9]\d{0,9}\/0\/[18]\/0|bookateetime\.teequest\.com\/course\/[1-9]\d{0,8}\/?|booking\.noteefy\.app\/e\/[0-9a-f-]{36})$/.test(u.href)) continue;
            bookingLinks.push({name,url:u.href});
            if(bookingLinks.length>40) return;
          }
          if((tables || widgets.size) && bookingLinks.length && (paused!==false ||
              new Set(bookingLinks.map(l=>l.name)).size!==bookingLinks.length ||
              new Set(bookingLinks.map(l=>l.url)).size!==bookingLinks.length)) {
            await failedDirectory(job,"AMBIGUOUS_NOTICE");
            return;
          }
          // The heading can render before the notice or the course links.
          // Recheck this document only. An empty page never proves reopening.
          if(paused===true)pauseSeenAt??=Date.now();
          if(pauseSeenAt!==undefined && !paused)paused=null;
          if(paused===null) {await failedDirectory(job,"AMBIGUOUS_NOTICE");return;}
          if((tables && bookingLinks.length) || widgets.size || tableLead) {
            const signature=JSON.stringify(bookingLinks);
            const now=Date.now();
            tableLead??={signature,since:now,inTable:!!tables};
            if(tableLead.signature!==signature || Date.parse(job.expiresAt)-now<1500 ||
                (now-tableLead.since<4000 && now-startedAt>=19_500)) {
              await failedDirectory(job,"AMBIGUOUS_NOTICE");return;
            }
            if(now-tableLead.since<4000) {retry();return;}
          }
          if(!bookingLinks.length) {
            if(Date.now()-startedAt<19_500 && Date.parse(job.expiresAt)-Date.now()>1_000 &&
                (!paused || Date.now()-pauseSeenAt<2_000)) {
              retry();return;
            }
            if(needsTables && Date.now()-pauseSeenAt<2_000) {await failedDirectory(job,"AMBIGUOUS_NOTICE");return;}
            if(!paused) {await failedDirectory(job,"EMPTY_DIRECTORY");return;}
          }
        }
        if(entries.length>60) return;
        await chrome.runtime.sendMessage({type:"LOCAL_READER_RESULT",result:{
          purpose:"OUTDOOR_DIRECTORY",directory:job.directory,jobId:job.id,observedAt:new Date().toISOString(),
          readerVersion:"directory-v1",entries,paused,...(bookingLinks.length?{bookingLinks}:{})
        }});
        finished=true;
        return;
      }
      if (job.purpose !== "OFFICIAL_SOURCE_DISCOVERY" || Date.parse(job.expiresAt) <= Date.now()) return;
      const page = globalThis.TeeTimeOfficialSourceReader.readPage(document, location.href, job.course);
      // A document_idle injection may see a redirect/intermediate document or
      // an unfinished client render. Do not permanently submit that empty page.
      if (page.status === "OBSERVED" && !page.bookingLinks.length && !page.nextUrls.length &&
        Date.now() - startedAt < 19_500 && Date.parse(job.expiresAt) - Date.now() > 1_000) {
        retry(); return;
      }
      await chrome.runtime.sendMessage({ type: "LOCAL_READER_SOURCE_PAGE", jobId: job.id, page });
      finished = true;
      clearTimeout(retryTimer);
    } catch {
      // The service worker may be waking up or the tab mapping not yet
      // committed. Retry this document only, within the original window.
      retry();
    } finally { running = false; }
  }
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === "LOCAL_READER_WAKE") void read();
  });
  void read();
})();
