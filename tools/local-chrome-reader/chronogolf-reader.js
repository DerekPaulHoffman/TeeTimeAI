(function initializeChronogolfReader(root) {
  "use strict";

  const READER_VERSION = "chronogolf-rendered-v1";
  const COURSE_KEY = /^chronogolf:([a-z0-9][a-z0-9-]{0,127})$/;
  const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
  const CHALLENGE_TEXT =
    /\b(?:just a moment|verify you are human|checking your browser|captcha|turnstile|waiting room)\b/i;
  const COURSE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const NON_COURSE = /\b(?:indoors?|sim(?:ulator)?s?|virtual|track[ -]?man|golfzon|topgolf|bays?\s*#?\s*\d+|(?:golf|hitting|practice) bays?|driving range|practice|lessons?|academy|putting|mini(?:ature)?[ -]?golf|events?|tournaments?|leagues?|members?[- ]only|private)\b|^(?:range|bays?|bay [a-z])$/i;

  function normalizeText(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function outdoorName(value) {
    if (typeof value !== "string" || value.length > 200) return false;
    const name = normalizeText(value.replaceAll("_", " "));
    return name.length > 0 && !NON_COURSE.test(name);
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

  function visibleControl(element, documentRoot) {
    return element.getClientRects().length > 0 && !element.matches(":disabled") &&
      !element.closest("[hidden], [inert], [aria-hidden='true'], [aria-disabled='true'], [data-state='closed'][role='dialog']") &&
      (!element.checkVisibility || element.checkVisibility({
        checkOpacity: !(documentRoot.hidden && element.closest("[role='dialog'][data-state='open']")),
        checkVisibilityCSS: true,
      }));
  }

  // This optional receipt covers the whole club. Neither the profile order
  // nor the card's purchasable round identifies which layout has a time.
  function publicClub(documentRoot, pageUrl, job, cards, parsed) {
    try {
      if (job.historyWindowCheck || job.cardTextIncludes?.length || !isUnfilteredCalendar(job, pageUrl) ||
          !isTargetDateVisible(documentRoot, pageUrl, job.targetDate) || documentRoot.querySelector("[aria-busy='true']")) return;
      const slug = COURSE_KEY.exec(job.courseKey)[1];
      const base = "https://www.chronogolf.com/club/" + slug + "?";
      if (job.bookingUrl !== base + "date=" + job.targetDate + "&step=teetimes" ||
          !pageUrl.startsWith(base) || pageUrl.includes("#")) return;
      const selected = documentRoot.querySelectorAll("input[readonly], [aria-selected='true'][aria-label^='Choose ']");
      if (!Array.from(selected).some(day => visibleControl(day, documentRoot))) return;
      const body = normalizeText(documentRoot.body?.innerText);
      if (/\b(?:members?[- ]only|sign[- ]?in required|log[- ]?in required|reservations available soon|new tee times coming soon)\b/i.test(body)) return;
      if (cards.length) {
        if (hasEmptyNotice(documentRoot, pageUrl, job) ||
            parsed.some(slot => !slot || slot.minimumPlayers > slot.availableSpots ||
              !/^(?:0?[1-9]|1[0-2]):[0-5]\d\s*(?:AM|PM)$/.test(slot.timeLabel)) ||
            cards.some(card => !visibleControl(card, documentRoot) ||
              NON_COURSE.test(normalizeText(card.innerText || card.textContent)))) return;
      } else {
        // A release-window placeholder is not a complete empty calendar.
        if (documentRoot.querySelector("[data-testid='teeTimeCard']") ||
            !Array.from(documentRoot.querySelectorAll("h3, [role='status'], p, div, span")).some(node => {
              if (!/^(?:sold out|no tee times (?:found|available)\.?)$/i.test(normalizeText(node.textContent)) ||
                  !visibleControl(node, documentRoot)) return false;
              const text = normalizeText(node.innerText);
              return /^no tee times (?:found|available)\.?$/i.test(text) ||
                (text === "Sold out" && normalizeText(node.parentElement?.innerText) ===
                  "Sold out Select another date to check available tee times.");
            })) return;
      }
      const scripts = documentRoot.querySelectorAll('[id="__NEXT_DATA__"]');
      if (scripts.length !== 1 || !scripts[0].matches('script[type="application/json"]:not([src])')) return;
      const json = scripts[0].textContent;
      if (!json || json.length > 2_000_000) return;
      const props = JSON.parse(json)?.props?.pageProps;
      const club = props?.club;
      if (!club || props.currentUser || props.isAuthenticated || props.isLoggedIn ||
          club.slug !== slug || !Number.isInteger(club.id) || club.id < 1 || club.id > 2_147_483_647 ||
          club.active !== true || club.features?.onlineBookingEnabled !== true ||
          (club.state !== undefined && club.state !== "published") || club.private || club.membersOnly ||
          (club.name !== undefined && !outdoorName(club.name)) ||
          !Array.isArray(club.courses) || club.courses.length < 2 || club.courses.length > 8) return;
      const ids = new Set();
      for (const course of club.courses) {
        if (typeof course?.uuid !== "string" || !COURSE_UUID.test(course.uuid) ||
            ![9,18].includes(course.holes) || (course.active !== undefined && course.active !== true) ||
            !outdoorName(course.name) || course.private || course.membersOnly || course.indoor || course.isIndoor) return;
        ids.add(course.uuid.toLowerCase());
      }
      if (ids.size === club.courses.length) return { clubId: club.id, courseIds: [...ids].sort() };
    } catch {
      // An absent or malformed public profile leaves the ordinary read intact.
      return;
    }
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
    const snapshot = result(courseKey, status, pageUrl, pageTitle || courseName, slots);
    const club = status !== "READER_ERROR" && publicClub(documentRoot, pageUrl, job, cards, parsed);
    if (club) {
      snapshot.chronogolfClub = club;
      snapshot.slots = slots.map(slot => ({ ...slot, priceCents: null }));
    }
    return snapshot;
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
