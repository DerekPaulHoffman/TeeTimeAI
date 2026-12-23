"use strict";
(() => {
  let running = false;
  let finished = false;
  const startedAt = Date.now();
  let retryTimer;
  function retry() {
    if (finished || retryTimer || Date.now() - startedAt >= 20_000) return;
    retryTimer = setTimeout(() => { retryTimer = undefined; void read(); }, 500);
  }
  async function read() {
    if (running || finished) return;
    running = true;
    try {
      const { tabId } = await chrome.runtime.sendMessage({ type: "LOCAL_READER_IDENTIFY_TAB" });
      const { pendingJobs = {} } = await chrome.storage.local.get("pendingJobs");
      const job = pendingJobs[String(tabId)]?.job;
      if (!job) { retry(); return; }
      if (job.purpose==="OUTDOOR_DIRECTORY") {
        const city=job.directory==="albuquerque";
        const here=location.href.replace(/\/$/,"");
        if(here!==job.bookingUrl.replace(/\/$/,"") || Date.parse(job.expiresAt)<=Date.now() ||
            /captcha|security verification|verify you are human/i.test(document.body.innerText)) return;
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
        const paused=!city && /online reservations will be temporarily unavailable/i.test(document.body.innerText);
        if(city ? !entries.length : !/Omaha Parks & Recreation operates/i.test(document.body.innerText)) {retry();return;}
        if(entries.length>60) return;
        await chrome.runtime.sendMessage({type:"LOCAL_READER_RESULT",result:{
          purpose:"OUTDOOR_DIRECTORY",directory:job.directory,jobId:job.id,observedAt:new Date().toISOString(),
          readerVersion:"directory-v1",entries,paused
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
    } finally { running = false; }
  }
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === "LOCAL_READER_WAKE") void read();
  });
  void read();
})();
