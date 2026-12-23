(function initializeTenForeReader(root) {
  "use strict";

  const READER_VERSION = "tenfore-rendered-v5";
  const SKIP_PLAYER_SELECTION = true;
  const SKIP_DATE_SELECTION = true;
  const TENANT_PATH = /^\/([a-z0-9][a-z0-9-]{0,127})\/?$/;
  const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
  const TIME_PATTERN = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i;
  const CAPACITY_PATTERN = /^([1-4])(?:\s*-\s*([1-4]))?$/;
  const GRID_CARD = ".results-grid .tee-time-card";
  const CARD_SELECTOR = ".bg-white.text-xl.font-medium.leading-none, " + GRID_CARD;
  const CHALLENGE_TEXT =
    /\b(?:just a moment|verify you are human|checking your browser|captcha|turnstile|waiting room)\b/i;
  const MONTH_SHORT = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];

  function normalizeText(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isAllowedPageUrl(job, value) {
    try {
      if (
        !/^tenfore:[a-z0-9][a-z0-9-]{0,127}$/u.test(job?.courseKey || "") ||
        !LOCAL_DATE.test(job?.targetDate || "")
      ) {
        return false;
      }
      const expectedTenant = job.courseKey.slice("tenfore:".length);
      const expected = new URL(job.bookingUrl);
      const url = new URL(value);
      return (
        expected.protocol === "https:" &&
        expected.hostname === "fox.tenfore.golf" &&
        TENANT_PATH.exec(expected.pathname)?.[1] === expectedTenant &&
        expected.searchParams.get("date") === job.targetDate &&
        expected.searchParams.size === 1 && !expected.port && !expected.username && !expected.password && !expected.hash &&
        url.protocol === "https:" &&
        url.hostname === expected.hostname &&
        TENANT_PATH.exec(url.pathname)?.[1] === expectedTenant &&
        url.searchParams.get("date") === job.targetDate &&
        url.searchParams.size === 1 && !url.port &&
        url.username === "" &&
        url.password === "" &&
        url.hash === ""
      );
    } catch {
      return false;
    }
  }

  function targetDateLabel(targetDate) {
    const [year, month, day] = targetDate.split("-").map(Number);
    return `${MONTH_SHORT[month - 1]} ${day}, ${year}`;
  }

  function toLocalDateTime(targetDate, timeLabel) {
    const match = TIME_PATTERN.exec(normalizeText(timeLabel));
    if (!match) return null;
    if (Number(match[1]) < 1 || Number(match[1]) > 12 || Number(match[2]) > 59) {
      return null;
    }
    let hour = Number(match[1]) % 12;
    if (match[3].toUpperCase() === "PM") hour += 12;
    return `${targetDate}T${String(hour).padStart(2, "0")}:${match[2]}:00`;
  }

  function findCard(timeElement) {
    const knownCard = timeElement.closest(CARD_SELECTOR);
    if (knownCard) return knownCard;
    if (timeElement.closest("header, nav, footer")) return null;

    let candidate = timeElement.parentElement;
    for (let depth = 0; candidate && depth < 6; depth += 1) {
      if (candidate === timeElement.ownerDocument.body || candidate === timeElement.ownerDocument.documentElement) {
        return null;
      }
      if (candidate.querySelector(CARD_SELECTOR)) return null;
      const text = normalizeText(candidate.textContent || candidate.innerText);
      const hasBookingLabel = /\bOnline Booking\b/i.test(text) ||
        Array.from(candidate.querySelectorAll("*")).some((element) =>
          element.children.length === 0 && isRendered(element) &&
          /^Online Booking$/i.test(normalizeText(element.textContent)),
        );
      if (hasBookingLabel && text.length < 500) {
        return candidate;
      }
      candidate = candidate.parentElement;
    }
    return null;
  }

  function isRendered(element) {
    if (element.closest("template, [hidden]")) return false;
    const view = element.ownerDocument?.defaultView;
    const ownStyle = view?.getComputedStyle(element);
    if (ownStyle?.visibility === "hidden" || ownStyle?.visibility === "collapse") {
      return false;
    }
    for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
      const style = view?.getComputedStyle(ancestor);
      if (style?.display === "none" || style?.contentVisibility === "hidden") {
        return false;
      }
    }
    return true;
  }

  // Challenge text lives in a separate frame. The calendar behind it can
  // still show cards or a call-the-shop notice. Check the frame's visibility
  // only, without accessing its contents or treating the badge as a prompt.
  function isAccessChallenge(doc) {
    const frames = doc.querySelectorAll(
      'iframe[title*="recaptcha challenge" i], iframe[src*="/recaptcha/enterprise/bframe"], iframe[src*="/recaptcha/api2/bframe"]',
    );
    for (const frame of frames) {
      if (!isRendered(frame)) continue;
      const view = doc.defaultView;
      const rect = frame.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0 ||
          rect.left >= view.innerWidth || rect.top >= view.innerHeight) continue;
      let transparent = false;
      for (let node = frame; node; node = node.parentElement) {
        if (view.getComputedStyle(node).opacity === "0") {
          transparent = true;
          break;
        }
      }
      if (!transparent) return true;
    }
    return false;
  }

  function parseGridCard(card, job) {
    const times = card.querySelectorAll(".tt-time");
    const capacities = card.querySelectorAll(".slots-icons");
    const layouts = card.querySelectorAll(".holes-indicator");
    if ([times, capacities, layouts].some(nodes => nodes.length !== 1 || !isRendered(nodes[0]))) return null;
    const timeLabel = normalizeText(times[0].textContent).replace(/\s*Back 9$/i, "");
    const startsAtLocal = toLocalDateTime(job.targetDate, timeLabel);
    const spots = /^([1-4]) of 4 spots available$/.exec(capacities[0].title);
    const layout = /^Supports (9|18|9 \/ 18|18 \/ 9) holes$/.exec(layouts[0].title);
    if (!startsAtLocal || !spots || !layout) return null;
    // The provider can show two prices on the same card, or a $0 placeholder.
    return { startsAtLocal, timeLabel: timeLabel.toUpperCase(), holes: layout[1].split(" / ").map(Number),
      minimumPlayers: 1, availableSpots: Number(spots[1]), priceCents: null, cartIncluded: false };
  }

  function parseCard(card, job) {
    if (card.matches(GRID_CARD)) return parseGridCard(card, job);
    const lines = Array.from(card.querySelectorAll("*"))
      .filter((element) => element.children.length === 0 && isRendered(element))
      .map((element) => normalizeText(element.textContent))
      .filter(Boolean);
    const timeLabels = [
      ...Array.from(card.querySelectorAll(".text-2xl.font-bold"))
        .filter(isRendered)
        .map((element) => normalizeText(element.textContent)),
      ...Array.from(card.querySelectorAll("*"))
        .filter((element) => element.children.length > 0 && isRendered(element))
        .flatMap((element) => Array.from(element.childNodes)
          .filter((node) => node.nodeType === 3)
          .map((node) => normalizeText(node.textContent))),
      ...lines,
    ].filter((label) => TIME_PATTERN.test(label));
    const starts = timeLabels.map((label) => toLocalDateTime(job.targetDate, label));
    if (starts.length === 0 || starts.some((value) => value === null) || new Set(starts).size !== 1) {
      return null;
    }
    const timeLabel = timeLabels[0];
    const startsAtLocal = starts[0];

    const timeIndex = lines.findIndex((line) => TIME_PATTERN.test(line));
    const details = timeIndex >= 0 ? lines.slice(timeIndex + 1) : lines;
    const holesIndex = details.findIndex(
      (line) => line === "9" || line === "18",
    );
    const capacityLine = details
      .slice(holesIndex >= 0 ? holesIndex + 1 : 0)
      .find((line) => CAPACITY_PATTERN.test(line));
    const capacity = capacityLine
      ? CAPACITY_PATTERN.exec(capacityLine)
      : null;
    const price = details
      .map((line) => /^\$(\d{1,4})(?:\.(\d{2}))?$/u.exec(line))
      .find(Boolean);
    if (holesIndex < 0 || !capacity || Number(capacity[1]) > Number(capacity[2] || capacity[1])) {
      return null;
    }

    return {
      startsAtLocal,
      timeLabel: timeLabel.toUpperCase(),
      holes: [Number(details[holesIndex])],
      minimumPlayers: Number(capacity[1]),
      availableSpots: Number(capacity[2] || capacity[1]),
      priceCents: price
        ? Number(price[1]) * 100 + Number(price[2] || 0)
        : null,
      cartIncluded: false,
    };
  }

  function getTimeElements(documentRoot) {
    const preferred = Array.from(
      documentRoot.querySelectorAll(".text-2xl.font-bold, .results-grid .tt-time"),
    ).filter((element) => isRendered(element) && TIME_PATTERN.test(normalizeText(element.textContent)));
    const fallback = Array.from(documentRoot.querySelectorAll("body *")).filter(
      (element) =>
        element.children.length === 0 &&
        !(element.matches(".date-button") && element.closest("button[type='button']")) &&
        TIME_PATTERN.test(normalizeText(element.textContent)) &&
        isRendered(element),
    );
    return [...new Set([...preferred, ...fallback])];
  }

  function countRenderedSlots(documentRoot) {
    const cards = Array.from(documentRoot.querySelectorAll(GRID_CARD)).filter(isRendered);
    return cards.length || getTimeElements(documentRoot).length;
  }

  function result(courseKey, status, pageUrl, pageTitle, slots) {
    return {
      courseKey,
      status,
      observedAt: new Date().toISOString(),
      pageUrl,
      pageTitle: pageTitle || "TenFore tee times",
      slots,
      readerVersion: READER_VERSION,
    };
  }

  function isTargetDateVisible(documentRoot, targetDate) {
    const dates = Array.from(documentRoot.querySelectorAll(
      ".filter-section[data-filter-key='selectedDate'] .filter-value, button[type='button'] > span.date-button",
    )).filter(el=>!TIME_PATTERN.test(normalizeText(el.textContent)));
    return dates.length === 1 && isRendered(dates[0]) && normalizeText(dates[0].textContent) === targetDateLabel(targetDate);
  }

  // The single-course calendar reuses the empty heading across searches.
  // Only inspect timing metadata for the page's own public full-day search.
  function searches(entries) {
    return entries.filter(entry =>
      ["fetch","xmlhttprequest"].includes(entry.initiatorType) &&
      /^https:\/\/swan\.tenfore\.golf\/api\/TeeTimes\/Search\?/i.test(entry.name));
  }
  function datedSearch(entries, since, date) {
    const history=searches(entries);
    const initial=history.filter(entry=>entry.responseEnd<=since).at(-1);
    const matches=history.filter(entry=>entry.startTime>=since);
    if (matches.length !== 1) return false;
    const entry=matches[0], params=new URL(entry.name).searchParams;
    if(initial && new URL(initial.name).searchParams.getAll("golfCourseIds").join()!==params.get("golfCourseIds")) return false;
    return entry.responseEnd > entry.startTime && entry.responseStatus===200 &&
      params.getAll("dateFrom").length===1 && params.get("dateFrom")===date+"T00:00:00" &&
      params.getAll("dateTo").length===1 && params.get("dateTo")===date+"T23:59:59" &&
      params.getAll("golfCourseIds").length===1 && /^\d+$/.test(params.get("golfCourseIds"));
  }

  // Some tenants ignore the date link on initial load. Use only the public
  // calendar controls, and require the previous results to disappear.
  async function selectCalendarDate(doc, job, currentUrl, deadline, delay) {
    const [year, month, day] = job.targetDate.split("-").map(Number);
    const label = new Date(Date.UTC(year, month - 1, day));
    if (label.toISOString().slice(0, 10) !== job.targetDate) throw new Error("Invalid calendar day");
    const heading = label.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
    const visible = selector => Array.from(doc.querySelectorAll(selector)).filter(isRendered);
    const safe = () => {
      const text = normalizeText(doc.body?.innerText || doc.body?.textContent);
      if (!isAllowedPageUrl(job, currentUrl()) || CHALLENGE_TEXT.test(text) || isAccessChallenge(doc) ||
          /verification check|please try again/i.test(text) || visible(".search-error").length) {
        throw new Error("Could not verify the public calendar");
      }
    };
    while (Date.now() < deadline && !isTargetDateVisible(doc, job.targetDate)) {
      safe();
      const dayButtons=visible("button[type='button'] > span.date-button").filter(el=>
        /^[A-Z][a-z]{2} \d{1,2}, \d{4}$/.test(normalizeText(el.textContent)));
      if (dayButtons.length===1) {
        const clock=doc.defaultView?.performance;
        const title=visible("nav.breadcrumb a.breadcrumb-link");
        const old=visible("h3").filter(el=>normalizeText(el.textContent)==="NO TEE TIMES FOUND");
        const prior=[...old,...visible(CARD_SELECTOR)];
        // The empty placeholder can appear before the page starts its first
        // search. Avoid racing it and replacing the requested day.
        if(clock && old.length && !searches(clock.getEntriesByType("resource")).length &&
            deadline-Date.now()>14000) {
          await delay(250);
          continue;
        }
        if (title.length!==1 || normalizeText(title[0].textContent)!==job.courseName || !prior.length) {
          await delay(250);
          continue;
        }
        const trigger=dayButtons[0].parentElement;
        if (trigger.form || trigger.disabled || visible(".dp__calendar_item").length) throw Error("Unexpected calendar");
        trigger.click();
        await delay(400);
        safe();
        const cells=visible(".dp__calendar_item[role='gridcell']").filter(el=>el.id===job.targetDate);
        const cell=cells[0]?.querySelector(".dp__cell_inner.dp__pointer");
        if (cells.length!==1 || !cell || !isRendered(cell) || normalizeText(cell.textContent)!==String(day) ||
          cells[0].matches("[aria-disabled=true]") || cell.matches(".dp__cell_disabled,.dp__cell_offset") ||
          cell.closest("form,a,button")) throw Error("Day unavailable");
        const since=clock?.now();
        cell.click();
        while (Date.now()<deadline) {
          await delay(250);
          safe();
          if (prior.every(el=>!el.isConnected) && !cell.isConnected && isTargetDateVisible(doc,job.targetDate)) return;
          if (old.length===1 && prior.length===1 && !cell.isConnected && clock &&
              isTargetDateVisible(doc,job.targetDate) && !visible(CARD_SELECTOR).length &&
              datedSearch(clock.getEntriesByType("resource"),since,job.targetDate)) return;
        }
        const requests=clock ? searches(clock.getEntriesByType("resource")).filter(e=>e.startTime>=since):[];
        const last=requests.at(-1);
        const full=last && datedSearch([last],since,job.targetDate);
        throw Error("No fresh dated calendar: "+[requests.length,last?.responseStatus,!!full,
          old.length,prior.length,cell.isConnected,isTargetDateVisible(doc,job.targetDate)].join("/"));
      }
      const filters = visible(".filter-section[data-filter-key='selectedDate']");
      const previous = visible(".results-grid, .empty-state");
      if (filters.length !== 1 || previous.length !== 1 ||
          !previous[0].querySelector(".tee-time-card") && !/no tee times found/i.test(previous[0].textContent)) {
        await delay(250);
        continue;
      }
      if (visible(".dropdown-panel").length) throw new Error("Unexpected open filter");
      filters[0].click();
      await delay(250);
      safe();
      const panels = visible(".dropdown-panel");
      const panel = panels[0];
      const monthLabel = () => normalizeText(panel.querySelector(".calendar-header .month-year")?.textContent);
      if (panels.length !== 1 || panel.querySelectorAll(".calendar-header .month-year").length !== 1) {
        throw new Error("No unique calendar");
      }
      const priorMonth = new Date(Date.UTC(year, month - 2, 1)).toLocaleDateString("en-US",
        { month: "long", year: "numeric", timeZone: "UTC" });
      if (monthLabel() === priorMonth) {
        const next = panel.querySelectorAll(".calendar-header button.nav-button:not(:disabled) .fa-chevron-right");
        if (next.length !== 1 || !isRendered(next[0])) throw new Error("No next month");
        next[0].closest("button").click();
        await delay(250);
        safe();
      }
      const cells = Array.from(panel.querySelectorAll(".calendar-grid button.date-cell:not(.other-month)"))
        .filter(cell => isRendered(cell) && normalizeText(cell.textContent) === String(day));
      if (!panel.isConnected || monthLabel() !== heading || cells.length !== 1 || cells[0].disabled ||
          cells[0].matches(".disabled, [aria-disabled=true]") || cells[0].form) throw new Error("Day unavailable");
      cells[0].click();
      while (Date.now() < deadline) {
        await delay(250);
        safe();
        if (!previous[0].isConnected && !panel.isConnected && isTargetDateVisible(doc, job.targetDate)) return;
      }
      throw new Error("Unconfirmed calendar refresh");
    }
  }

  function hasBookingPause(documentRoot) {
    const headings = Array.from(documentRoot.querySelectorAll("h2")).filter(
      (heading) => isRendered(heading) &&
        normalizeText(heading.textContent) === "Call For Tee Time Availability",
    );
    if (headings.length !== 1) return false;
    const notice = headings[0].parentElement;
    return normalizeText(notice.innerText ?? notice.textContent) ===
      "Call For Tee Time Availability No online bookings available for this date. Call the pro shop for more information.";
  }

  function readSnapshot(documentRoot, pageUrl, job) {
    const pageTitle = normalizeText(documentRoot.title);
    const courseKey = normalizeText(job?.courseKey) || "unknown";
    if (!isAllowedPageUrl(job, pageUrl)) {
      return result(courseKey, "PAGE_MISMATCH", pageUrl, pageTitle, []);
    }
    const bodyText = normalizeText(
      documentRoot.body?.textContent || documentRoot.body?.innerText,
    );
    if (CHALLENGE_TEXT.test(bodyText) || isAccessChallenge(documentRoot)) {
      return result(
        courseKey,
        "ACCESS_CHALLENGE",
        pageUrl,
        pageTitle || "TenFore access challenge",
        [],
      );
    }

    if (!isTargetDateVisible(documentRoot, job.targetDate)) {
      return result(courseKey, "PAGE_MISMATCH", pageUrl, pageTitle, []);
    }

    const timeElements = getTimeElements(documentRoot);
    if (documentRoot.querySelector("span.date-button")) {
      const names=Array.from(documentRoot.querySelectorAll("nav.breadcrumb a.breadcrumb-link")).filter(isRendered);
      const buttons=Array.from(documentRoot.querySelectorAll("button")).filter(isRendered).map(b=>normalizeText(b.textContent));
      if (names.length!==1 || normalizeText(names[0].textContent)!==job.courseName ||
        !buttons.includes("12:00 AM") || !buttons.includes("11:59 PM")) {
        return result(courseKey,"PAGE_MISMATCH",pageUrl,pageTitle,[]);
      }
    }
    // An unloaded calendar can show today's date and zero cards for the
    // entire wait. Never treat a loading error or a blank grid as a sellout.
    const visible = normalizeText(documentRoot.body?.innerText || documentRoot.body?.textContent);
    if (/\b(?:couldn['’]t load tee times|unable to load tee times|please try again|verification check|loading tee times)\b/i.test(visible) ||
        documentRoot.querySelector(".empty-outside-window, .search-error")) {
      return result(courseKey, "READER_ERROR", pageUrl, pageTitle, []);
    }
    // A dated call-the-shop notice gives no inventory evidence, even if the
    // page also contains a generic empty label. Conflicting cards must settle.
    if (hasBookingPause(documentRoot)) {
      const conflict = timeElements.length || Array.from(documentRoot.querySelectorAll(CARD_SELECTOR)).some(isRendered) ||
        /\b(?:no tee times|no availability|no results)\b/i.test(visible);
      return result(courseKey, conflict ? "READER_ERROR" : "BOOKING_PAUSED", pageUrl, pageTitle, []);
    }
    if (!timeElements.length && !/\b(?:no tee times|no availability|no results)\b/i.test(visible)) {
      return result(courseKey, "READER_ERROR", pageUrl, pageTitle, []);
    }
    // Collect known cards before parsing: an unfinished time or capacity field
    // must not disappear into an otherwise successful or empty tee sheet.
    const cards = [...new Set([
      ...Array.from(documentRoot.querySelectorAll(CARD_SELECTOR)).filter(isRendered),
      ...timeElements.map(findCard).filter((card) => card && isRendered(card)),
    ])];
    const parsed = cards.map((card) => parseCard(card, job));
    if (
      parsed.some((slot) => slot === null) ||
      (timeElements.length > 0 && cards.length === 0)
    ) {
      return result(courseKey, "READER_ERROR", pageUrl, pageTitle, []);
    }
    const seen = new Set();
    const slots = parsed
      .filter(
        (slot) =>
          Number(job.players) >= slot.minimumPlayers &&
          Number(job.players) <= slot.availableSpots,
      )
      .filter((slot) => {
        const key = `${slot.startsAtLocal}|${slot.holes.join(",")}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((left, right) =>
        left.startsAtLocal.localeCompare(right.startsAtLocal),
      );
    const status = slots.length > 0 ? "AVAILABLE" : "NO_AVAILABILITY";
    return result(courseKey, status, pageUrl, pageTitle, slots);
  }

  root.TeeTimeSpotTenForeReader = {
    datedSearch,
    READER_VERSION,
    WAIT_FOR_EXPLICIT_EMPTY_STATE: true,
    SKIP_PLAYER_SELECTION,
    SKIP_DATE_SELECTION,
    countRenderedSlots,
    // The shared wait loop must see the same selected day and notice as
    // readSnapshot. Otherwise it waits for cards until the job times out.
    isTargetDateVisible: (doc, _url, day) => isTargetDateVisible(doc, day),
    hasEmptyNotice: hasBookingPause,
    isAccessChallenge,
    selectCalendarDate,
    isAllowedPageUrl,
    readSnapshot,
  };
})(globalThis);
