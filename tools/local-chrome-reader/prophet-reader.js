(function initializeProphetReader(root) {
  "use strict";

  const READER_VERSION = "legacy-prophet-rendered-v4";
  const HOSTNAME = "secure.east.prophetservices.com";
  const PUBLIC_PATH =
    /^\/([a-z0-9][a-z0-9_-]{0,60}V3)\/(?:\(S\([a-z0-9_-]{1,128}\)\)\/)?(Home\/NIndex(?:\/Home\/nIndex)?)?\/?$/iu;

  function validRules(job, rules) {
    return rules?.version === 1 && rules.kind === "prophet" &&
      Object.keys(rules).length === 9 &&
      typeof job.courseKey === "string" && /^[a-z0-9][a-z0-9-]{0,79}$/u.test(job.courseKey) &&
      job.courseKey === rules.courseKey &&
      typeof job.courseName === "string" && job.courseName.trim().length > 0 &&
      job.courseName.length <= 160 && job.courseName === rules.courseName &&
      typeof rules.tenant === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,60}V3$/u.test(rules.tenant) &&
      typeof rules.courseIds === "string" && /^[1-9]\d{0,8}(?:,[1-9]\d{0,8}){0,7}$/u.test(rules.courseIds) &&
      typeof rules.allowTenantRoot === "boolean" && typeof rules.allowTableDate === "boolean" &&
      typeof rules.requireEmptyNotice === "boolean";
  }
  const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
  const CHALLENGE_TEXT =
    /\b(?:just a moment|verify you are human|checking your browser|captcha|turnstile|waiting room)\b/i;

  function normalizeText(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizeQueryDate(value) {
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(value || "");
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null;
    }
    return `${match[1]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  function isExpectedQuery(url, job, config) {
    const allowedKeys = new Set(["CourseId", "Date", "Time", "Player", "Hole"]);
    return (
      url.searchParams.size === allowedKeys.size &&
      Array.from(allowedKeys).every((key) => url.searchParams.has(key)) &&
      Array.from(url.searchParams.keys()).every((key) => allowedKeys.has(key)) &&
      url.searchParams.get("CourseId") === config.courseIds &&
      normalizeQueryDate(url.searchParams.get("Date")) === job.targetDate &&
      url.searchParams.get("Time") === "AnyTime" &&
      url.searchParams.get("Player") === String(job.players) &&
      url.searchParams.get("Hole") === "18" &&
      url.hash === ""
    );
  }

  function isAllowedPageUrl(job, value) {
    try {
      const config = job?.courseRules;
      if (
        !validRules(job, config) ||
        !LOCAL_DATE.test(job.targetDate || "") ||
        !Number.isInteger(job.players) ||
        job.players < 1 ||
        job.players > 4 ||
        !Array.isArray(job.cardTextIncludes) ||
        job.cardTextIncludes.length !== 0
      ) {
        return false;
      }
      const expected = new URL(job.bookingUrl);
      const rendered = new URL(value);
      const path = PUBLIC_PATH.exec(rendered.pathname);
      return (
        expected.protocol === "https:" &&
        expected.host === HOSTNAME &&
        expected.pathname === `/${config.tenant}/Home/NIndex` &&
        expected.searchParams.get("Date") === job.targetDate &&
        expected.username === "" &&
        expected.password === "" &&
        isExpectedQuery(expected, job, config) &&
        rendered.protocol === "https:" &&
        rendered.host === HOSTNAME &&
        path?.[1].toLowerCase() === config.tenant.toLowerCase() &&
        (Boolean(path[2]) || config.allowTenantRoot) &&
        rendered.username === "" &&
        rendered.password === "" &&
        isExpectedQuery(rendered, job, config)
      );
    } catch {
      return false;
    }
  }

  function displayedDate(documentRoot) {
    const value =
      documentRoot.querySelector("#txtFromDateLarge")?.value ||
      documentRoot.querySelector("#txtFromDate")?.value ||
      "";
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/u.exec(value);
    return match ? `${match[3]}-${match[1]}-${match[2]}` : null;
  }

  function isRendered(element) {
    if (element.closest("[hidden], [aria-hidden=true]")) return false;
    if (element.checkVisibility) {
      return element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    }
    return true;
  }

  function visibleCards(documentRoot) {
    return Array.from(documentRoot.querySelectorAll(".teeSheet a.teetime, a.teetime")).filter(isRendered);
  }

  function isTargetDateDisplayed(documentRoot, job) {
    const inputDate = displayedDate(documentRoot);
    if (inputDate) return inputDate === job.targetDate;
    if (!job.courseRules.allowTableDate) return false;

    const [year, month, day] = job.targetDate.split("-").map(Number);
    const targetDate = new Date(Date.UTC(year, month - 1, day));
    const weekday = new Intl.DateTimeFormat("en-US", {
      weekday: "long",
      timeZone: "UTC"
    }).format(targetDate);
    const monthName = new Intl.DateTimeFormat("en-US", {
      month: "long",
      timeZone: "UTC"
    }).format(targetDate);
    const label = (cell) => normalizeText(cell.innerText || cell.textContent);
    const dateCells = Array.from(documentRoot.querySelectorAll("td")).filter((cell) =>
      isRendered(cell) && /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) [A-Za-z]+ \d{1,2}$/i.test(label(cell))
    );
    const expected = new RegExp(`^${weekday} ${monthName} 0?${day}$`, "i");
    const matching = dateCells.filter((cell) => expected.test(label(cell)));
    if (matching.length !== 1) return false;
    if (dateCells.length === 1) return true;
    // A seven-day ribbon includes the requested date even when another date is active.
    const selected = dateCells.filter((cell) =>
      cell.matches('[aria-selected="true"], [aria-current="date"], .active, .selected')
    );
    if (selected.length) return selected.length === 1 && selected[0] === matching[0];
    const color = (cell) => documentRoot.defaultView.getComputedStyle(cell).backgroundColor;
    const others = dateCells.filter((cell) => cell !== matching[0]).map(color);
    const highlight = color(matching[0]);
    return others.length >= 2 && new Set(others).size === 1 && highlight !== others[0] &&
      Boolean(highlight) && !["transparent", "rgba(0, 0, 0, 0)"].includes(highlight);
  }

  function toLocalDateTime(targetDate, timeLabel) {
    const match = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(timeLabel);
    if (!match) return null;
    let hour = Number(match[1]) % 12;
    if (match[3].toUpperCase() === "PM") hour += 12;
    return `${targetDate}T${String(hour).padStart(2, "0")}:${match[2]}:00`;
  }

  function parseCard(card, job) {
    const text = normalizeText(card.innerText || card.textContent);
    const timeMatch = /\b(\d{1,2}:\d{2}\s*(?:AM|PM))\b/i.exec(text);
    const playerMatch =
      /\b([1-4])\s*(?:to|[-–—/])\s*([1-4])\s+(?:Players?|Golfers?)\b/i.exec(text);
    const explicitHolesMatch = /\b(9|18)\s*Holes?\b/i.exec(text);
    const standaloneHolesMatches = Array.from(
      text.matchAll(/(?<![$\d])\b(9|18)\b(?![:\d])/gu)
    );
    const holesMatch =
      explicitHolesMatch ?? standaloneHolesMatches[standaloneHolesMatches.length - 1] ?? null;
    const priceMatch = /\$(\d{1,4})(?:\.(\d{2}))?\b/u.exec(text);
    const startsAtLocal = timeMatch ? toLocalDateTime(job.targetDate, timeMatch[1]) : null;
    if (!startsAtLocal || !playerMatch || !holesMatch) return null;

    return {
      startsAtLocal,
      timeLabel: timeMatch[1].toUpperCase(),
      holes: [Number(holesMatch[1])],
      minimumPlayers: Number(playerMatch[1]),
      availableSpots: Number(playerMatch[2]),
      priceCents: priceMatch ? Number(priceMatch[1]) * 100 + Number(priceMatch[2] || 0) : null,
      cartIncluded: /\bCart Price Included\b/i.test(text)
    };
  }

  function isTargetDateVisible(documentRoot, pageUrl, targetDate, job) {
    return job?.targetDate === targetDate && isAllowedPageUrl(job, pageUrl) &&
      isTargetDateDisplayed(documentRoot, job);
  }

  function countRenderedSlots(documentRoot) {
    return visibleCards(documentRoot).length;
  }

  function readSnapshot(documentRoot, pageUrl, job) {
    const config = job?.courseRules;
    const pageTitle = normalizeText(documentRoot.title);
    if (!config || !isAllowedPageUrl(job, pageUrl)) {
      return result("PAGE_MISMATCH", job, pageTitle, []);
    }
    const bodyText = normalizeText(documentRoot.body?.innerText || documentRoot.body?.textContent);
    if (CHALLENGE_TEXT.test(bodyText)) {
      return result("ACCESS_CHALLENGE", job, pageTitle || "Calendar access challenge", []);
    }
    if (!isTargetDateDisplayed(documentRoot, job)) {
      return result("PAGE_MISMATCH", job, pageTitle, []);
    }

    const cards = visibleCards(documentRoot);
    const parsed = cards.map((card) => parseCard(card, job));
    const slots = parsed
      .filter(Boolean)
      .filter(
        (slot) =>
          Number(job.players) >= slot.minimumPlayers && Number(job.players) <= slot.availableSpots
      )
      .sort((left, right) => left.startsAtLocal.localeCompare(right.startsAtLocal));
    const status =
      slots.length > 0
        ? "AVAILABLE"
        : cards.length > 0 && parsed.every((slot) => slot === null)
          ? "READER_ERROR"
          : config.requireEmptyNotice &&
              !/\bNo tee times available\b/i.test(bodyText)
            ? "READER_ERROR"
          : "NO_AVAILABILITY";
    const detail = status === "READER_ERROR"
      ? cards.length ? "Unrecognized public tee times" : "Empty calendar not confirmed"
      : pageTitle;
    return result(status, job, detail, slots);
  }

  function result(status, job, pageTitle, slots) {
    return {
      courseKey: job.courseKey,
      status,
      observedAt: new Date().toISOString(),
      pageUrl: job.bookingUrl,
      pageTitle: pageTitle || job.courseName,
      slots,
      readerVersion: READER_VERSION
    };
  }

  root.TeeTimeSpotProphetReader = {
    READER_VERSION,
    SKIP_DATE_SELECTION: true,
    SKIP_PLAYER_SELECTION: true,
    countRenderedSlots,
    isTargetDateVisible,
    isAllowedPageUrl,
    readSnapshot
  };
})(globalThis);
