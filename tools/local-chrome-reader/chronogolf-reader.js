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
      const selected = Array.from(documentRoot.querySelectorAll('[aria-selected="true"][aria-label^="Choose "]'));
      const full = date.toLocaleDateString("en-US", { ...options, weekday: "long", year: "numeric" });
      return (inputs.length > 0 || selected.length > 0) &&
        inputs.every(input => labels.has(normalizeText(input.value))) &&
        selected.every(day => normalizeText(day.getAttribute("aria-label"))
          .replace(/(\d)(?:st|nd|rd|th),/, "$1,") === "Choose " + full);
    } catch {
      return false;
    }
  }

  function hasEmptyNotice(documentRoot) {
    if (/\bno tee times (?:found|available)\b/i.test(normalizeText(documentRoot.body?.innerText))) {
      return true;
    }
    return Array.from(documentRoot.querySelectorAll("h3")).some(heading =>
      heading.getClientRects().length > 0 &&
      normalizeText(heading.innerText) === "New tee times coming soon" &&
      normalizeText(heading.parentElement?.innerText).includes(
        "New tee times will be released for booking shortly."
      )
    );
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
    if (!cards.length && !hasEmptyNotice(documentRoot)) {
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
    hasEmptyNotice,
    readSnapshot,
  };
})(globalThis);
