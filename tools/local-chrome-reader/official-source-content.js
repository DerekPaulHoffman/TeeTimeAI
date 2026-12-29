"use strict";
(() => {
  let running = false;
  let finished = false;
  const startedAt = Date.now();
  let retryTimer;
  let pauseSeenAt;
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
        if(/captcha|security verification|verify you are human/i.test(text)) {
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
        if(city ? !entries.length : !omahaDirectory(text)) {
          if(omaha && Date.now()-startedAt>=19_500)await failedDirectory(job,"MISSING_HEADING");
          else retry();
          return;
        }
        let paused=city ? false : omahaPause(text);
        const bookingLinks=[];
        if(omaha) {
          // Only public booking links explicitly labeled with a course.
          // Never send page text, session parameters, or an unscoped button.
          for(const a of document.querySelectorAll("a[href]")) {
            if(a.closest?.('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"]') ||
                (a.checkVisibility && !a.checkVisibility({visibilityProperty:true})))continue;
            const label=(a.innerText||"").replace(/\s+/g," ").trim();
            const aria=(a.getAttribute?.("aria-label")||"").replace(/\s+/g," ").trim();
            const generic=/^(?:(?:book|reserve|view) )?(?:a )?tee times?$/i;
            const name=namedTeeTimes(label && !generic.test(label) ? label : aria);
            if(!name || (aria && !generic.test(aria) && namedTeeTimes(aria)?.toLowerCase()!==name.toLowerCase()))continue;
            let u;
            try {u=new URL(a.href);} catch {continue;}
            if(u.protocol!=="https:" || u.username || u.password || u.port ||
                (u.hash && u.hash!=="#teetimes") || (u.search && !/^\?course=[1-9]\d{0,8}$/.test(u.search))) continue;
            if(!/^https:\/\/(?:[a-z0-9-]+\.cps\.golf\/|[a-z0-9-]+\.book\.teeitup\.(?:golf|com)\/(?:\?course=[1-9]\d{0,8})?|foreupsoftware\.com\/index\.php\/booking\/\d+(?:\/\d+)?(?:#teetimes)?|app\.membersports\.com\/tee-times\/[1-9]\d{0,9}\/[1-9]\d{0,9}\/0\/[18]\/0|bookateetime\.teequest\.com\/course\/[1-9]\d{0,8}\/?|booking\.noteefy\.app\/e\/[0-9a-f-]{36})$/.test(u.href)) continue;
            bookingLinks.push({name,url:u.href});
            if(bookingLinks.length>40) return;
          }
          // The heading can render before the notice or the course links.
          // Recheck this document only. An empty page never proves reopening.
          if(paused===true)pauseSeenAt??=Date.now();
          if(pauseSeenAt!==undefined && !paused)paused=null;
          if(paused===null) {await failedDirectory(job,"AMBIGUOUS_NOTICE");return;}
          if(!bookingLinks.length) {
            if(Date.now()-startedAt<19_500 && Date.parse(job.expiresAt)-Date.now()>1_000 &&
                (!paused || Date.now()-pauseSeenAt<2_000)) {
              retry();return;
            }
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
