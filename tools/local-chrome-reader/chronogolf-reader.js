(function initializeChronogolfReader(root) {
  "use strict";

  const READER_VERSION = "chronogolf-rendered-v1";
  const COURSE_KEY = /^chronogolf:([a-z0-9][a-z0-9-]{0,127})$/;
  const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
  const CHALLENGE_TEXT =
    /\b(?:just a moment|verify you are human|checking your browser|captcha|turnstile|waiting room)\b/i;

  function normalizeText(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isAllowedPageUrl(job, value) {
    try {
      const courseMatch = COURSE_KEY.exec(job?.courseKey || "");
      if (!courseMatch || !LOCAL_DATE.test(job.targetDate)) return false;
      const expected = new URL(job.bookingUrl);
      const url = new URL(value);
      return (
        expected.protocol === "https:" &&
        expected.hostname === "www.chronogolf.com" &&
        expected.pathname === `/club/${courseMatch[1]}` &&
        url.protocol === "https:" &&
        url.hostname === expected.hostname &&
        url.pathname === expected.pathname &&
        url.username === "" &&
        url.password === ""
      );
    } catch {
      return false;
    }
  }

  function toLocalDateTime(targetDate, timeLabel) {
    const match = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(timeLabel);
    if (!match) return null;
    let hour = Number(match[1]) % 12;
    if (match[3].toUpperCase() === "PM") hour += 12;
    return `${targetDate}T${String(hour).padStart(2, "0")}:${match[2]}:00`;
  }

  function isTargetDateVisible(documentRoot, pageUrl, targetDate) {
    return matchesDate(documentRoot, pageUrl, targetDate, false);
  }

  function matchesDate(documentRoot, pageUrl, targetDate, outsideWindow) {
    try {
      const url = new URL(pageUrl);
      if (url.hostname !== "www.chronogolf.com" ||
          url.searchParams.getAll("date").length !== 1 ||
          url.searchParams.get("date") !== targetDate ||
          !LOCAL_DATE.test(targetDate)) return false;
      const date = new Date(`${targetDate}T12:00:00.000Z`);
      if (date.toISOString().slice(0, 10) !== targetDate) return false;
      const options = {
        weekday: "short", month: "long", day: "numeric", timeZone: "UTC",
      };
      const labels = new Set([
        date.toLocaleDateString("en-US", options),
        date.toLocaleDateString("en-US", { ...options, year: "numeric" }),
      ]);
      // Desktop uses a selected calendar day, mobile uses a read-only field.
      // Require agreement when both are rendered during a layout transition.
      const inputs = Array.from(documentRoot.querySelectorAll("input[readonly]"));
      const selected = Array.from(documentRoot.querySelectorAll(
        '[aria-selected="true"][aria-label^="Choose "], [aria-selected="true"][aria-label^="Not available "]',
      ));
      const full = date.toLocaleDateString("en-US", { ...options, weekday: "long", year: "numeric" });
      if (outsideWindow && !selected.some(day => day.getClientRects().length > 0)) return false;
      return (inputs.length > 0 || selected.length > 0) &&
        inputs.every(input => labels.has(normalizeText(input.value))) &&
        selected.every(day => (!outsideWindow || day.getAttribute("aria-disabled") === "true") &&
          normalizeText(day.getAttribute("aria-label")).replace(/(\d)(?:st|nd|rd|th),/, "$1,") ===
          (outsideWindow ? "Not available " : "Choose ") + full);
    } catch {
      return false;
    }
  }

  // The public calendar adds default filters on hydration. An active filter
  // or a different date can make a perfectly open sheet look unavailable.
  function isUnfilteredCalendar(job, pageUrl) {
    if (!isAllowedPageUrl(job, pageUrl)) return false;
    const url = new URL(pageUrl);
    const defaults = new Map([["date",job.targetDate],["step","teetimes"],["deals","false"],
      ["coursesIds",""],["holes",""],["groupSize","0"]]);
    return !url.port && !url.hash && url.searchParams.has("date") && url.searchParams.has("step") &&
      Array.from(url.searchParams).every(([key,value]) =>
        defaults.get(key) === value && url.searchParams.getAll(key).length === 1);
  }

  function readHistoryWindow(documentRoot, pageUrl, job) {
    if (job?.historyWindowCheck !== true || !isUnfilteredCalendar(job, pageUrl) ||
        !matchesDate(documentRoot, pageUrl, job.targetDate, true) ||
        documentRoot.querySelector("[data-testid='teeTimeCard'], [aria-busy='true']")) return null;
    const body = normalizeText(documentRoot.body?.innerText);
    if (CHALLENGE_TEXT.test(body) || hasEmptyNotice(documentRoot) || /\bsold out\b/i.test(body)) return null;
    const notices = Array.from(documentRoot.querySelectorAll("h3")).filter(heading =>
      heading.getClientRects().length > 0 && normalizeText(heading.innerText) === "Reservations available soon");
    const limits = notices.map(heading =>
      /As a public player, you can book up to (\d{1,2}) days? in advance with this course, and this selected date is outside of your booking range\./
        .exec(normalizeText(heading.parentElement?.innerText))?.[1]);
    const days = Number(limits[0]);
    if (!Number.isInteger(days) || days > 30 || !limits.every(value => value === String(days)) ||
        !body.includes("Public players can book up to " + days + (days === 1 ? " day" : " days") + " in advance at this course.")) {
      return null;
    }
    return {
      ...result(job.courseKey, "READER_ERROR", job.bookingUrl, "Outside public booking window", []),
      readerVersion: "chronogolf-history-window-v1",
      historyWindowDaysAhead: days,
    };
  }

  function hasEmptyNotice(documentRoot, pageUrl, job) {
    if (/\bno tee times (?:found|available)\b/i.test(normalizeText(documentRoot.body?.innerText))) {
      return true;
    }
    return Array.from(documentRoot.querySelectorAll("h3")).some(heading => {
      if (!heading.getClientRects().length) return false;
      const title = normalizeText(heading.innerText);
      const message = normalizeText(heading.parentElement?.innerText);
      if (title === "Sold out") {
        return message === "Sold out Select another date to check available tee times." &&
          isUnfilteredCalendar(job, pageUrl) && isTargetDateVisible(documentRoot, pageUrl, job.targetDate) &&
          !documentRoot.querySelector("[data-testid='teeTimeCard'], [aria-busy='true']");
      }
      return title === "New tee times coming soon" &&
        message.includes("New tee times will be released for booking shortly.");
    });
  }

  // The same public calendar can render native buttons or role-based controls.
  // Readiness and parsing must agree on which cards are actionable.
  function renderedCards(documentRoot) {
    return Array.from(documentRoot.querySelectorAll(
      "button[data-testid='teeTimeCard'], [data-testid='teeTimeCard'][role='button']",
    )).filter((card) =>
      !card.matches(":disabled") &&
      !card.closest("[hidden], [inert], [aria-hidden='true'], [aria-disabled='true'], [data-state='closed'][role='dialog']") &&
      (!card.checkVisibility || card.checkVisibility({
        // Chrome can suspend the opening fade indefinitely in a background
        // tab. Only an open booking dialog may rely on layout instead.
        checkOpacity: !(documentRoot.hidden && card.closest("[role='dialog'][data-state='open']")),
        checkVisibilityCSS: true,
      }))
    );
  }

  function parseCard(card, job) {
    const text = normalizeText(card.innerText || card.textContent);
    const timeMatch = /\b(\d{1,2}:\d{2}\s*(?:AM|PM))\b/i.exec(text);
    const startsAtLocal = timeMatch
      ? toLocalDateTime(job.targetDate, timeMatch[1])
      : null;
    const playerText = normalizeText(
      card.querySelector(
        "[title*='player available' i], [title='# of players available']",
      )?.textContent,
    );
    const playersMatch = /^([1-4])(?:\s*-\s*([1-4]))?$/u.exec(playerText);
    const holesText = normalizeText(
      card.querySelector("[title='Hole count']")?.textContent,
    );
    const holes = [...holesText.matchAll(/\b(9|18)\b/gu)].map((match) =>
      Number(match[1]),
    );
    const priceMatch = /\$(\d{1,4})(?:\.(\d{2}))?\b/u.exec(text);
    if (!startsAtLocal || !playersMatch || holes.length === 0) return null;

    return {
      startsAtLocal,
      timeLabel: timeMatch[1].toUpperCase(),
      holes: [...new Set(holes)].sort((left, right) => left - right),
      minimumPlayers: Number(playersMatch[1]),
      availableSpots: Number(playersMatch[2] || playersMatch[1]),
      priceCents: priceMatch
        ? Number(priceMatch[1]) * 100 + Number(priceMatch[2] || 0)
        : null,
      cartIncluded: false,
    };
  }

  function readSnapshot(documentRoot, pageUrl, job) {
    const pageTitle = normalizeText(documentRoot.title);
    const courseName = normalizeText(job?.courseName) || "Chronogolf course";
    const courseKey = normalizeText(job?.courseKey) || "unknown";
    if (!isAllowedPageUrl(job, pageUrl)) {
      return result(courseKey, "PAGE_MISMATCH", pageUrl, pageTitle, []);
    }
    const bodyText = normalizeText(
      documentRoot.body?.innerText || documentRoot.body?.textContent,
    );
    if (CHALLENGE_TEXT.test(bodyText)) {
      return result(
        courseKey,
        "ACCESS_CHALLENGE",
        pageUrl,
        pageTitle || `${courseName} access challenge`,
        [],
      );
    }

    const cards = renderedCards(documentRoot);
    if (!cards.length && !hasEmptyNotice(documentRoot, pageUrl, job)) {
      return result(courseKey, "READER_ERROR", pageUrl, pageTitle || courseName, []);
    }
    const parsed = cards.map((card) => parseCard(card, job));
    const slots = parsed
      .filter(Boolean)
      .filter(
        (slot) =>
          Number(job.players) >= slot.minimumPlayers &&
          Number(job.players) <= slot.availableSpots,
      )
      .sort((left, right) =>
        left.startsAtLocal.localeCompare(right.startsAtLocal),
      );
    const status =
      slots.length > 0
        ? "AVAILABLE"
        : cards.length > 0 && parsed.every((slot) => slot === null)
          ? "READER_ERROR"
          : "NO_AVAILABILITY";
    return result(courseKey, status, pageUrl, pageTitle || courseName, slots);
  }

  function result(courseKey, status, pageUrl, pageTitle, slots) {
    return {
      courseKey,
      status,
      observedAt: new Date().toISOString(),
      pageUrl,
      pageTitle: pageTitle || "Unknown page",
      slots,
      readerVersion: READER_VERSION,
    };
  }

  root.TeeTimeSpotChronogolfReader = {
    READER_VERSION,
    // Public cards include both group-size bounds. readSnapshot filters these
    // without depending on the responsive, asynchronously loaded controls.
    SKIP_PLAYER_SELECTION: true,
    WAIT_FOR_EXPLICIT_EMPTY_STATE: true,
    countRenderedSlots: (documentRoot) => renderedCards(documentRoot).length,
    isAllowedPageUrl,
    isTargetDateVisible,
    readHistoryWindow,
    hasEmptyNotice,
    readSnapshot,
  };
})(globalThis);
