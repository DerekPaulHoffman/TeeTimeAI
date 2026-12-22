(function initializeWebTracReader(root) {
  "use strict";

  const READER_VERSION = "webtrac-rendered-v2";
  const TENANT_HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myvscloud\.com$/;
  const SEARCH_PATH = /^\/webtrac\/web\/search\.html\/?$/;
  const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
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
    if (expected.searchParams.has("secondarycode")) {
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

  function readSnapshot(documentRoot, pageUrl, job) {
    const pageTitle = normalizeText(documentRoot.title);
    const result = (status, slots) => ({
      courseKey: job.courseKey,
      status,
      observedAt: new Date().toISOString(),
      pageUrl: job.bookingUrl,
      pageTitle: pageTitle || job.courseName,
      slots,
      readerVersion: READER_VERSION
    });
    if (!isAllowedPageUrl(job, pageUrl)) {
      return result("PAGE_MISMATCH", []);
    }
    const bodyText = normalizeText(documentRoot.body?.innerText || documentRoot.body?.textContent);
    if (CHALLENGE_TEXT.test(bodyText)) {
      return result("ACCESS_CHALLENGE", []);
    }

    const rows = rowsForTargetDate(documentRoot, job.targetDate);
    const scope = new URL(job.bookingUrl).searchParams;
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
      if (!rows.length && (documentRoot.querySelector("table td") ||
          !documentRoot.getElementById("grwebsearch_nextgenfilterresultsgroup")?.textContent
            .includes("Your search did not return any matching results."))) return result("PAGE_MISMATCH", []);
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
    const empty = "Your search did not return any matching results.";
    const filterResults = documentRoot.getElementById("grwebsearch_nextgenfilterresultsgroup");
    if (filterResults || bodyText.includes(empty)) {
      const single = selector => {
        const fields = documentRoot.querySelectorAll(selector);
        return fields.length === 1 ? fields[0] : null;
      };
      const date = single('button[id^="begindate_vm_"][id$="_button"]');
      const players = single('button[id^="numberofplayers_vm_"][id$="_button"]');
      const time = single('input[id^="begintime_vm_"][id$="_input"]');
      const confirmed = bodyText.includes(empty) &&
        normalizeText(filterResults?.textContent).includes(empty) &&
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
    isAllowedPageUrl,
    readSnapshot
  };
})(globalThis);
