(function initializeWebTracReader(root) {
  "use strict";

  const READER_VERSION = "webtrac-rendered-v2";
  const TENANT_HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myvscloud\.com$/;
  const SEARCH_PATH = /^\/webtrac\/web\/search\.html\/?$/;
  const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
  const NON_MEMBER_HEADING = "Non-Member Tee Time Search";
  const TOWN_ACCESS_NOTICE =
    /just a moment|checking your browser|security verification|access denied|verify you are human|captcha|turnstile|waiting room/i;
  const TOWN_DENIED = "Reader error: The public town search returned HTTP 403.";
  const TOWN_CHALLENGE = "Reader error: The public town search displayed an access challenge.";
  const COURSE_DENIED = "Reader error: The public course search returned HTTP 403.";
  const COURSE_CHALLENGE = "Reader error: The public course search displayed an access challenge.";
  const EMPTY_SEARCH = "Your search did not return any matching results.";
  const EMPTY_NON_MEMBER_SEARCH =
    "Your search did not return any matching results. Please try changing some of your filter settings and search again.";
  const CHALLENGE_TEXT =
    /\b(?:just a moment|verify you are human|checking your browser|captcha|turnstile|waiting room)\b/i;

  function normalizeText(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function expectedDateLabel(targetDate) {
    const [year, month, day] = String(targetDate || "").split("-");
    return `${month}/${day}/${year}`;
  }

  function hasExactJobQuery(url, job) {
    const allowedKeys = new Set([
      "Action",
      "begindate",
      "begintime",
      "display",
      "grwebsearch_buttonsearch",
      "module",
      "numberofplayers",
      "page",
      "search"
    ]);
    const expected = new URL(job.bookingUrl);
    if (url.port) return false;
    if (expected.searchParams.has("interfaceparameter")) {
      // Never let a date-specific public search fall back to the member
      // interface or become a different course/round selection on redirect.
      if (url.pathname !== "/webtrac/web/search.html" ||
          url.searchParams.get("interfaceparameter") !== "WebTrac_2" ||
          url.searchParams.get("webscreendesign") !== "webtrac golf design 2" ||
          !/^[a-z]{3,}web\.myvscloud\.com$/.test(url.hostname) ||
          typeof job.courseName !== "string" || !job.courseName.trim() || job.courseName.length > 160 ||
          new Date(job.targetDate).toISOString().slice(0, 10) !== job.targetDate) return false;
      allowedKeys.add("interfaceparameter");
      allowedKeys.add("webscreendesign");
    } else if (expected.searchParams.has("secondarycode")) {
      const code = expected.searchParams.get("secondarycode");
      const holes = expected.searchParams.get("numberofholes");
      if (!/^[1-9]\d{0,8}$/.test(code) || !/^(9|18)$/.test(holes) ||
          url.searchParams.get("secondarycode") !== code ||
          url.searchParams.get("numberofholes") !== holes) return false;
      allowedKeys.add("secondarycode");
      allowedKeys.add("numberofholes");
    }
    return (
      url.searchParams.size === allowedKeys.size &&
      Array.from(allowedKeys).every((key) => url.searchParams.has(key)) &&
      Array.from(url.searchParams.keys()).every((key) => allowedKeys.has(key)) &&
      url.searchParams.get("Action") === "Start" &&
      url.searchParams.get("begindate") === expectedDateLabel(job.targetDate) &&
      url.searchParams.get("begintime") === "12:00 am" &&
      url.searchParams.get("display") === "Detail" &&
      url.searchParams.get("grwebsearch_buttonsearch") === "yes" &&
      url.searchParams.get("module") === "GR" &&
      url.searchParams.get("numberofplayers") === String(job.players) &&
      url.searchParams.get("page") === "1" &&
      url.searchParams.get("search") === "yes"
    );
  }

  function isAllowedPageUrl(job, value) {
    try {
      if (
        !/^webtrac:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myvscloud\.com$/.test(
          job?.courseKey || ""
        ) ||
        !LOCAL_DATE.test(job.targetDate || "") ||
        !Number.isInteger(job.players) ||
        job.players < 1 ||
        job.players > 4 ||
        !Array.isArray(job.cardTextIncludes) ||
        job.cardTextIncludes.length !== 0
      ) {
        return false;
      }
      const hostname = job.courseKey.slice("webtrac:".length);
      const expected = new URL(job.bookingUrl);
      const rendered = new URL(value);
      return (
        TENANT_HOSTNAME.test(hostname) &&
        expected.protocol === "https:" &&
        expected.hostname === hostname &&
        SEARCH_PATH.test(expected.pathname) &&
        expected.username === "" &&
        expected.password === "" &&
        expected.hash === "" &&
        hasExactJobQuery(expected, job) &&
        rendered.protocol === "https:" &&
        rendered.hostname === hostname &&
        SEARCH_PATH.test(rendered.pathname) &&
        rendered.username === "" &&
        rendered.password === "" &&
        rendered.hash === "" &&
        hasExactJobQuery(rendered, job)
      );
    } catch {
      return false;
    }
  }

  function cellText(row, title) {
    const cells = Array.from(row.querySelectorAll("td"));
    let cell = cells.find(
      (candidate) =>
        normalizeText(candidate.getAttribute("data-title")).toLowerCase() === title.toLowerCase()
    );
    if (!cell && cells.length) {
      const headers = Array.from(row.closest("table")?.rows[0]?.cells || [])
        .map(h => normalizeText(h.innerText || h.textContent));
      if (headers.length === cells.length && headers.indexOf(title) === headers.lastIndexOf(title))
        cell = cells[headers.indexOf(title)];
    }
    return normalizeText(cell?.innerText || cell?.textContent);
  }

  function courseLabel(name, job) {
    const label = normalizeText(name).toLowerCase();
    if (job.courseKey === "webtrac:idboiseweb.myvscloud.com" && label.endsWith(" golf club"))
      return label.slice(0, -" golf club".length);
    return label.replace(/(?: park)? golf course(?: and learning center)?$/, "");
  }

  function actionText(row, job) {
    const action = cellText(row, "Item Action");
    if (job.courseKey !== "webtrac:idboiseweb.myvscloud.com") return action;
    const alternate = cellText(row, "Click to Reserve");
    return action && alternate && action !== alternate ? "" : action || alternate;
  }

  function toLocalDateTime(targetDate, timeLabel) {
    const match = /^(\d{1,2}):(\d{2})\s*(am|pm)$/i.exec(timeLabel);
    if (!match) return null;
    let hour = Number(match[1]) % 12;
    if (match[3].toLowerCase() === "pm") hour += 12;
    return `${targetDate}T${String(hour).padStart(2, "0")}:${match[2]}:00`;
  }

  function parseRow(row, job) {
    if (cellText(row, "Date") !== expectedDateLabel(job.targetDate)) return null;
    const timeLabel = cellText(row, "Time");
    const startsAtLocal = toLocalDateTime(job.targetDate, timeLabel);
    const openSlots = Number.parseInt(cellText(row, "Open Slots"), 10);
    const holesMatch = /\b(9|18)\b/u.exec(cellText(row, "Holes"));
    if (
      !startsAtLocal ||
      !Number.isInteger(openSlots) ||
      openSlots < 1 ||
      openSlots > 4 ||
      !holesMatch
    ) {
      return null;
    }
    return {
      startsAtLocal,
      timeLabel: normalizeText(timeLabel).toUpperCase(),
      holes: [Number(holesMatch[1])],
      minimumPlayers: job.courseKey === "webtrac:idboiseweb.myvscloud.com" ? 2 : 1,
      availableSpots: openSlots,
      priceCents: null,
      cartIncluded: false
    };
  }

  function rowsForTargetDate(documentRoot, targetDate) {
    const label = expectedDateLabel(targetDate);
    return Array.from(documentRoot.querySelectorAll("table tr")).filter(
      (row) => cellText(row, "Date") === label
    );
  }

  function countRenderedSlots(documentRoot, targetDate) {
    return rowsForTargetDate(documentRoot, targetDate).length;
  }

  function visible(element) {
    if (!element || element.closest('[hidden],[inert],[aria-hidden="true"],[aria-busy="true"]')) return false;
    if (element.checkVisibility) return element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    for (let node = element; node; node = node.parentElement) {
      const style = node.ownerDocument.defaultView.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    }
    return true;
  }

  function visibleText(element) {
    return normalizeText(element?.innerText ?? element?.textContent);
  }

  function completedEmptySearch(doc) {
    const notices = doc.querySelectorAll('[id="grwebsearch_nextgenfilterresultsgroup"]');
    if (notices.length !== 1 || !visible(notices[0]) ||
        notices[0].querySelector('[aria-busy="true"]') || doc.querySelector("table td")) return false;
    const paragraphs = notices[0].querySelectorAll("p");
    const message = visibleText(notices[0]).replace(/^Filter Your Search\s*/, "").replace(/\s*Search Now$/, "");
    if (paragraphs.length && (paragraphs.length !== 1 || !visible(paragraphs[0]) ||
        visibleText(paragraphs[0]) !== message)) return false;
    return (message === EMPTY_SEARCH || message === EMPTY_NON_MEMBER_SEARCH) &&
      visibleText(doc.body).includes(EMPTY_SEARCH);
  }

  function hasAppliedSearchDate(documentRoot, job) {
    const dates = documentRoot.querySelectorAll('button[id^="begindate_vm_"][id$="_button"]');
    // Public course searches collapse applied criteria even on a finished
    // empty result. Only enter the empty-state wait with an exact day and
    // visible result. readSnapshot rechecks the full selection at the end.
    if (!new URL(job.bookingUrl).searchParams.has("interfaceparameter")) {
      return dates.length === 1 && normalizeText(dates[0].textContent) === expectedDateLabel(job.targetDate) &&
        completedEmptySearch(documentRoot);
    }
    return dates.length === 1 && visible(dates[0]) && visibleText(dates[0]) === expectedDateLabel(job.targetDate);
  }

  function townMatches(job, pageTitle) {
    const location = /^Non-Member Tee Time Search - ([A-Za-z]+(?: [A-Za-z]+)*), ([A-Z]{2})$/.exec(pageTitle);
    return !!location && job.courseKey === "webtrac:" + (location[2] + location[1].replaceAll(" ", "")).toLowerCase() +
      "web.myvscloud.com";
  }

  // Only the current, direct top-level navigation can corroborate a 403.
  // A missing timing entry says nothing about access. Never report the
  // rendered denial title, request identifiers or any navigation metadata.
  function accessNotice(doc, job, pageUrl) {
    if (!isAllowedPageUrl(job, pageUrl)) return null;
    const scope = new URL(job.bookingUrl).searchParams;
    const town = scope.has("interfaceparameter");
    if (!town && !scope.has("secondarycode")) return null;
    if (pageUrl === job.bookingUrl) {
      try {
        const view = doc?.defaultView;
        const entries = view && view === view.top ? view.performance?.getEntriesByType?.("navigation") : null;
        const entry = entries?.length === 1 ? entries[0] : null;
        if (entry?.entryType === "navigation" && entry.name === job.bookingUrl &&
            entry.redirectCount === 0 && entry.responseStatus === 403) return town ? TOWN_DENIED : COURSE_DENIED;
      } catch { /* Some browsers do not expose navigation timing. */ }
    }
    return TOWN_ACCESS_NOTICE.test(normalizeText(doc?.title)) || TOWN_ACCESS_NOTICE.test(visibleText(doc?.body))
      ? (town ? TOWN_CHALLENGE : COURSE_CHALLENGE) : null;
  }

  function failureSnapshot(job, pageUrl, status, doc) {
    if (status !== "ACCESS_CHALLENGE" || !isAllowedPageUrl(job, pageUrl)) return null;
    const scope = new URL(job.bookingUrl).searchParams;
    const town = scope.has("interfaceparameter");
    if (!town && !scope.has("secondarycode")) return null;
    return {
      courseKey: job.courseKey, status, observedAt: new Date().toISOString(),
      pageUrl: job.bookingUrl, pageTitle: accessNotice(doc, job, pageUrl) || (town ? TOWN_CHALLENGE : COURSE_CHALLENGE),
      slots: [], readerVersion: READER_VERSION
    };
  }

  // Compact WebTrac layouts move the applied filters into a closed dialog.
  // Only reveal it. Never adjust a filter, submit the form or use a result action.
  function revealAppliedCriteria(doc, pageUrl, job) {
    if (!new URL(job.bookingUrl).searchParams.has("interfaceparameter") ||
        !isAllowedPageUrl(job, pageUrl) || !townMatches(job, normalizeText(doc.title)) ||
        doc.querySelector("dialog[open]") || accessNotice(doc, job, pageUrl)) return false;
    const single = selector => {
      const nodes = doc.querySelectorAll(selector);
      return nodes.length === 1 ? nodes[0] : null;
    };
    const heading = single("form#grwebsearch h1#grwebsearch_nextgenheader");
    const panel = single("form#grwebsearch #grwebsearch_nextgengroup1");
    const date = single('button[id^="begindate_vm_"][id$="_button"]');
    const toggle = single("button.filter-button");
    const dialog = single('dialog.filters-dialog[aria-label="Search Filters"]');
    if (!visible(heading) || visibleText(heading) !== NON_MEMBER_HEADING || !panel ||
        !date || visible(date) || !dialog?.contains(date) || dialog.parentElement !== panel ||
        !visible(toggle) || toggle.parentElement !== panel || toggle.disabled ||
        !toggle.matches('button[type="button"][aria-haspopup="dialog"]') ||
        toggle.matches('[aria-disabled="true"],[formaction],[form],[onclick]') ||
        !/^Show Tee Time Search Criteria [1-9] applied$/.test(visibleText(toggle))) return false;
    toggle.click();
    return true;
  }

  function describeUnsettledSearch(doc, job, opened) {
    if (!new URL(job.bookingUrl).searchParams.has("interfaceparameter")) {
      const dates = doc.querySelectorAll('button[id^="begindate_vm_"][id$="_button"]');
      if (dates.length !== 1) return "The public course search did not show a unique day.";
      if (normalizeText(dates[0].textContent) !== expectedDateLabel(job.targetDate))
        return "The public course search did not confirm the requested day.";
      return "The public course search did not finish loading its results.";
    }
    if (!townMatches(job, normalizeText(doc.title))) return "The public town search page did not appear.";
    if (!doc.querySelector("#grwebsearch_nextgenheader")) return "The town calendar heading did not appear.";
    if (opened) return "The town search criteria did not settle after opening the panel.";
    if (doc.querySelector("dialog.filters-dialog:not([open])")) return "The town search criteria stayed collapsed.";
    return "The town calendar did not confirm the requested day.";
  }

  function nonMemberRow(row, job) {
    const columns = ["Course", "Date", "Time", "Holes", "Open Slots", "Item Action"];
    const headers = row.closest("table")?.rows[0]?.cells;
    const values = new Map();
    for (const cell of row.cells) {
      const title = normalizeText(cell.getAttribute("data-title"));
      const header = headers?.length === row.cells.length && headers[cell.cellIndex].tagName === "TH"
        ? visibleText(headers[cell.cellIndex]) : "";
      if (header && title && title !== header) return null;
      const column = title || header;
      if (!columns.includes(column)) continue;
      if (values.has(column) || !visible(cell)) return null;
      values.set(column, visibleText(cell));
    }
    const action = values.get("Item Action");
    if (values.size !== columns.length ||
        values.get("Course") !== normalizeText(job.courseName) ||
        values.get("Date") !== expectedDateLabel(job.targetDate) ||
        !/^(?:0?[1-9]|1[0-2]):[0-5]\d\s*(?:am|pm)$/i.test(values.get("Time")) ||
        !/^(?:9|18)(?: \((?:Front|Back)\))?$/.test(values.get("Holes")) ||
        !/^[1-4]$/.test(values.get("Open Slots")) ||
        !/^(?:Add To Cart|Unavailable)$/i.test(action) ||
        (/^Add To Cart$/i.test(action) && row.querySelector('[disabled],[aria-disabled="true"]'))) return null;
    const slot = parseRow(row, job);
    return slot && { slot, available: /^Add To Cart$/i.test(action) };
  }

  function readNonMemberSearch(documentRoot, job, result, pageTitle) {
    const headings = Array.from(documentRoot.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading]"))
      .filter(node => visible(node) && /tee time search/i.test(visibleText(node)));
    const single = selector => {
      const fields = documentRoot.querySelectorAll(selector);
      return fields.length === 1 && visible(fields[0]) ? fields[0] : null;
    };
    const heading = single('#grwebsearch_nextgenheader');
    const players = single('button[id^="numberofplayers_vm_"][id$="_button"]');
    const time = single('input[id^="begintime_vm_"][id$="_input"]');
    const results = single("#grwebsearch_nextgenfilterresultsgroup");
    if (!townMatches(job, pageTitle) ||
        headings.length !== 1 || headings[0] !== heading || !heading.matches('h1,[role=heading][aria-level="1"]') ||
        visibleText(heading) !== NON_MEMBER_HEADING ||
        !hasAppliedSearchDate(documentRoot, job) || visibleText(players) !== String(job.players) ||
        normalizeText(time?.value).toLowerCase() !== "12:00 am" || !results ||
        documentRoot.querySelector('select[name="secondarycode"],button[id^="secondarycode_vm_"],button[id^="numberofholes_vm_"]')) {
      return result("PAGE_MISMATCH", []);
    }
    // Validate every data row. Filtering to the requested day first could
    // discard an unexpected second course, a stale date, or a loading row.
    const rows = Array.from(documentRoot.querySelectorAll("table tr")).filter(row => row.querySelector("td"));
    if (!rows.length) {
      const notices = Array.from(results.querySelectorAll("p")).filter(visible);
      const message = visibleText(results).replace(/^Filter Your Search\s*/, "").replace(/\s*Search Now$/, "");
      const confirmed = notices.length === 1 && visibleText(notices[0]) === EMPTY_NON_MEMBER_SEARCH &&
        message === EMPTY_NON_MEMBER_SEARCH;
      return result(confirmed ? "NO_AVAILABILITY" : "PAGE_MISMATCH", []);
    }
    if (visibleText(results).includes("Your search did not return any matching results.") ||
        rows.some(row => !results.contains(row) || !visible(row))) return result("PAGE_MISMATCH", []);
    const parsed = rows.map(row => nonMemberRow(row, job));
    if (parsed.some(entry => !entry)) return result("READER_ERROR", []);
    const slots = parsed.filter(({ available, slot }) => available &&
      slot.minimumPlayers <= job.players && job.players <= slot.availableSpots).map(entry => entry.slot)
      .sort((left, right) => left.startsAtLocal.localeCompare(right.startsAtLocal));
    return result(slots.length ? "AVAILABLE" : "NO_AVAILABILITY", slots);
  }

  function readSnapshot(documentRoot, pageUrl, job) {
    const pageTitle = normalizeText(documentRoot.title);
    const scope = isAllowedPageUrl(job, job.bookingUrl) ? new URL(job.bookingUrl).searchParams : null;
    const town = scope?.has("interfaceparameter");
    const result = (status, slots) => ({
      courseKey: job.courseKey,
      status,
      observedAt: new Date().toISOString(),
      pageUrl: job.bookingUrl,
      pageTitle: town && status !== "AVAILABLE" && status !== "NO_AVAILABILITY"
        ? "Reader error: The public town calendar could not be verified." : pageTitle || job.courseName,
      slots,
      readerVersion: READER_VERSION
    });
    if (!scope || !isAllowedPageUrl(job, pageUrl)) {
      return result("PAGE_MISMATCH", []);
    }
    const notice = accessNotice(documentRoot, job, pageUrl);
    if (notice) return { ...result("ACCESS_CHALLENGE", []), pageTitle: notice };
    if (town) {
      return readNonMemberSearch(documentRoot, job, result, pageTitle);
    }
    const bodyText = normalizeText(documentRoot.body?.innerText || documentRoot.body?.textContent);
    if (CHALLENGE_TEXT.test(bodyText)) {
      return result("ACCESS_CHALLENGE", []);
    }
    const rows = rowsForTargetDate(documentRoot, job.targetDate);
    if (scope.has("secondarycode")) {
      if (job.courseKey === "webtrac:idboiseweb.myvscloud.com" && job.players < 2)
        return result("PAGE_MISMATCH", []);
      const single = selector => {
        const fields = documentRoot.querySelectorAll(selector);
        return fields.length === 1 ? fields[0] : null;
      };
      const filter = name => normalizeText(single('button[id^="' + name + '_vm_"][id$="_button"]')?.textContent);
      const selected = single('select[name="secondarycode"]');
      const name = courseLabel(job.courseName, job);
      const holes = scope.get("numberofholes");
      if (!rows.length && !selected && completedEmptySearch(documentRoot))
        return { ...result("PAGE_MISMATCH", []), pageTitle: "Reader error: The empty result did not confirm the course." };
      if (!name || filter("begindate") !== expectedDateLabel(job.targetDate) ||
          filter("numberofplayers") !== String(job.players) ||
          filter("numberofholes") !== holes + " Holes" ||
          normalizeText(single('input[id^="begintime_vm_"][id$="_input"]')?.value).toLowerCase() !== "12:00 am" ||
          (selected ? selected.value !== scope.get("secondarycode") ||
            courseLabel(filter("secondarycode"), job) !== name : !rows.length || filter("secondarycode")) ||
          rows.some(row => courseLabel(cellText(row, "Course"), job) !== name ||
            cellText(row, "Holes").split(" ")[0] !== holes) ||
          Array.from(documentRoot.querySelectorAll("table tr")).some(row =>
            cellText(row, "Date") && cellText(row, "Date") !== expectedDateLabel(job.targetDate))) {
        return result("PAGE_MISMATCH", []);
      }
      if (!rows.length && !completedEmptySearch(documentRoot)) return result("PAGE_MISMATCH", []);
      if (rows.some(row => !parseRow(row, job) ||
          !/^(Add To Cart|Unavailable)$/i.test(actionText(row, job)))) return result("READER_ERROR", []);
    }
    const parsed = rows.map((row) => parseRow(row, job));
    const slots = parsed
      .filter((_, index) => !scope.has("secondarycode") ||
        /^Add To Cart$/i.test(actionText(rows[index], job)))
      .filter(Boolean)
      .filter((slot) => slot.minimumPlayers <= Number(job.players) && Number(job.players) <= slot.availableSpots)
      .sort((left, right) => left.startsAtLocal.localeCompare(right.startsAtLocal));
    if (slots.length > 0) return result("AVAILABLE", slots);
    if (rows.length > 0 && parsed.every((slot) => slot === null)) {
      return result("READER_ERROR", []);
    }
    if (rows.length > 0) {
      return result("NO_AVAILABILITY", []);
    }
    // WebTrac can collapse the applied filters into a dialog. The URL alone
    // doesn't prove which search finished, and the date may be in the dialog.
    const filterResults = documentRoot.getElementById("grwebsearch_nextgenfilterresultsgroup");
    if (filterResults || bodyText.includes(EMPTY_SEARCH)) {
      const single = selector => {
        const fields = documentRoot.querySelectorAll(selector);
        return fields.length === 1 ? fields[0] : null;
      };
      const date = single('button[id^="begindate_vm_"][id$="_button"]');
      const players = single('button[id^="numberofplayers_vm_"][id$="_button"]');
      const time = single('input[id^="begintime_vm_"][id$="_input"]');
      const confirmed = completedEmptySearch(documentRoot) &&
        normalizeText(date?.textContent) === expectedDateLabel(job.targetDate) &&
        normalizeText(players?.textContent) === String(job.players) &&
        normalizeText(time?.value).toLowerCase() === "12:00 am" &&
        !documentRoot.querySelector('td[data-title="Date"]');
      return result(confirmed ? "NO_AVAILABILITY" : "PAGE_MISMATCH", []);
    }
    return result("PAGE_MISMATCH", []);
  }

  root.TeeTimeSpotWebTracReader = {
    READER_VERSION,
    SKIP_DATE_SELECTION: true,
    SKIP_PLAYER_SELECTION: true,
    countRenderedSlots,
    isAccessChallenge: (doc, job, pageUrl) => !!accessNotice(doc, job, pageUrl),
    failureSnapshot,
    revealAppliedCriteria,
    describeUnsettledSearch,
    hasAppliedSearchDate,
    isAllowedPageUrl,
    readSnapshot
  };
})(globalThis);
