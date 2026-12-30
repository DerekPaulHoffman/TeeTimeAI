"use strict";

// Read only rendered, dated cards. Never activate a booking or waitlist control.
(function (root) {
  const route = /^https:\/\/booking\.noteefy\.app\/e\/(?:[a-z0-9-]{1,90}-)?([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\?date=(\d{4}-\d{2}-\d{2})$/;
  function isAllowedPageUrl(job, url) {
    const match = route.exec(url);
    return !!match && job?.courseKey === "noteefy:" + match[1] &&
      job.targetDate === match[2] && job.bookingUrl === "https://booking.noteefy.app/e/" + match[1] + "?date=" + match[2];
  }
  const cards = doc => [...doc.querySelectorAll('button[aria-label^="Book "]')];
  function dayHeading(date) {
    return new Date(date + "T12:00:00Z").toLocaleDateString("en-US", {
      weekday:"short", month:"long", day:"numeric", year:"numeric", timeZone:"UTC"
    }).replace(", ", ". ");
  }
  function datedCards(doc,date) {
    const heading=dayHeading(date);
    return cards(doc).filter(button => {
      const section = button.parentElement?.parentElement?.parentElement?.parentElement?.parentElement;
      return !button.disabled && button.getAttribute("aria-disabled") !== "true" &&
        section?.innerText?.trim().split("\n",1)[0] === heading;
    });
  }
  function layouts(text, name) {
    const lines = text.split("\n").map(s=>s.trim()).filter(Boolean);
    const groups = new Map();
    let current;
    for (let i=0;i<lines.length;i++) {
      if (lines[i]==="Group Size") break;
      if (lines[i]==="Select all" && i) {
        current = lines[i-1].toLowerCase();
      } else if (current && /^\d+ tee times?$/.test(lines[i])) {
        const label = lines[i-1];
        if (groups.has(label)) return new Set();
        groups.set(label,current);
      }
    }
    if (!current) return new Set([name]);
    const key = name.toLowerCase().replace(/ golf (course|center)$/,"");
    return new Set([...groups].filter(([,group])=>group===key).map(([label])=>label));
  }
  // Exclude only a complete, passive attribution line. A simultaneous
  // verification request or any other challenge wording must still stop us.
  function challengeText(text) {
    return text.replace(/^[ \t]*This site is protected by (?:re)?CAPTCHA\.?[ \t]*$/gim,"");
  }
  function isAccessChallenge(doc) {
    return /\b(?:verify (?:that )?you(?:'re| are) (?:a )?human|(?:re|h)?captcha|security verification|turnstile|checking your browser|waiting room|just a moment)\b/i.test(challengeText(doc.body?.innerText || ""));
  }
  function readSnapshot(doc,pageUrl,job) {
    const slots=[];
    const result = status=>({courseKey:job.courseKey,status,pageUrl,pageTitle:job.courseName,
      readerVersion:"noteefy-rendered-v1",observedAt:new Date().toISOString(),slots:status==="AVAILABLE"?slots:[]});
    if (!isAllowedPageUrl(job,pageUrl)) return result("PAGE_MISMATCH");
    const text=doc.body.innerText;
    if (isAccessChallenge(doc)) return result("ACCESS_CHALLENGE");
    const lines=text.split("\n").map(s=>s.trim()).filter(Boolean);
    const start=lines.findIndex(line=>/^Log in$/i.test(line))+1;
    // A partial render can omit the public header. Wait within the normal
    // snapshot deadline and never accept a signed-in or ambiguous view.
    if (!start || lines.some(line=>/^(?:log\s*out|sign\s*out|my account|(?:log|sign) in to continue)\b/i.test(line)))
      return result("READER_ERROR");
    // The next open day can appear below an empty sheet. Only a single
    // named venue with an explicit dated notice proves an empty result.
    const headings=lines.filter(s=>/^[A-Z][a-z]{2}\. [A-Z][a-z]+ \d{1,2}, \d{4}$/.test(s));
    const venue=lines[start]==="Book Tee Times"?lines[start+1]:lines[start];
    if (!cards(doc).length && !lines.includes("Courses") && !lines.includes("Select all") &&
        start>0 && venue===job.courseName && headings.length===1 &&
        headings[0]===dayHeading(job.targetDate) && lines.indexOf("No tee times on this date")>lines.indexOf(headings[0]))
      return result("NO_AVAILABILITY");
    const names=layouts(text,job.courseName);
    let named=0;
    for (const button of datedCards(doc,job.targetDate)) {
      const label=/^Book ((1[0-2]|0?[1-9]):([0-5]\d) (AM|PM)), ([^,]+), \$/.exec(button.getAttribute("aria-label"));
      if (!label || !names.has(label[5])) continue;
      const card=button.parentElement.parentElement.parentElement;
      const players=/^([1-4])(?: to ([1-4]))? players?$/m.exec(card.innerText);
      const holes=/^(9 or 18|9|18) holes$/m.exec(card.innerText);
      if (card.innerText.split("\n")[0]!==label[1] || !players || !holes ||
          card.querySelectorAll('button[aria-label^="Book "]').length!==1) return result("READER_ERROR");
      const minimumPlayers=Number(players[1]), availableSpots=Number(players[2]||players[1]);
      if (minimumPlayers>availableSpots) return result("READER_ERROR");
      named++;
      if (job.players<minimumPlayers || job.players>availableSpots) continue;
      const hour=Number(label[2])%12+(label[4]==="PM"?12:0);
      slots.push({startsAtLocal:job.targetDate+"T"+String(hour).padStart(2,"0")+":"+label[3]+":00",
        timeLabel:label[1],holes:holes[1].split(" or ").map(Number),minimumPlayers,availableSpots,
        priceCents:null,cartIncluded:false});
    }
    if (!named || slots.length>200) return result("READER_ERROR");
    return result(slots.length?"AVAILABLE":"NO_AVAILABILITY");
  }
  // A deadline or challenge may occur before any dated cards render. Keep
  // the failure on the validated tenant and date, with no availability.
  function failureSnapshot(job,pageUrl,status) {
    if (!isAllowedPageUrl(job,pageUrl) || !["READER_ERROR","ACCESS_CHALLENGE"].includes(status)) return null;
    return {courseKey:job.courseKey,status,pageUrl,pageTitle:job.courseName,
      readerVersion:"noteefy-rendered-v1",observedAt:new Date().toISOString(),slots:[]};
  }
  root.TeeTimeSpotNoteefyReader={SKIP_DATE_SELECTION:true,SKIP_PLAYER_SELECTION:true,failureSnapshot,challengeText,isAccessChallenge,
    WAIT_FOR_EXPLICIT_EMPTY_STATE:true,isAllowedPageUrl,readSnapshot,countRenderedSlots:doc=>cards(doc).length,
    isTargetDateVisible:(doc,url,date,job)=>isAllowedPageUrl(job,url) &&
      doc.body.innerText.split("\n").some(s=>s.trim()===dayHeading(date))};
})(globalThis);
