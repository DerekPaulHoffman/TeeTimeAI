"use strict";

(function startLocalReader() {
  let running = false;
  let pendingJobLookupAttempts = 0;
  const PENDING_JOB_LOOKUP_LIMIT = 20;
  const MONTH_NAMES = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  const MONTH_INDEX = Object.fromEntries(
    MONTH_NAMES.map((month, index) => [month.toLowerCase(), index + 1]),
  );
  const MONTH_SHORT_INDEX = Object.fromEntries(
    MONTH_NAMES.map((month, index) => [
      month.slice(0, 3).toLowerCase(),
      index + 1,
    ]),
  );
  const CHALLENGE_TEXT =
    /\b(?:just a moment|verify you are human|checking your browser|performing security verification|security verification|captcha|turnstile|waiting room)\b/i;

  function delay(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  function targetDateLabel(targetDate) {
    const [year, month, day] = targetDate.split("-").map(Number);
    return `${MONTH_NAMES[month - 1]} ${day}, ${year}`;
  }

  function pad(value) {
    return String(value).padStart(2, "0");
  }

  function parseDisplayedDate(value) {
    const normalized = String(value || "")
      .replace(/\s+/g, " ")
      .trim();
    const numeric = /\b(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/u.exec(normalized);
    if (numeric) {
      const year =
        numeric[3].length === 2
          ? 2000 + Number(numeric[3])
          : Number(numeric[3]);
      return `${year}-${pad(Number(numeric[1]))}-${pad(Number(numeric[2]))}`;
    }
    const written =
      /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2}),\s+(\d{4})\b/iu.exec(
        normalized,
      );
    if (!written) return null;
    const monthName = written[1].toLowerCase();
    const month =
      MONTH_INDEX[monthName] || MONTH_SHORT_INDEX[monthName.slice(0, 3)];
    return `${written[3]}-${pad(month)}-${pad(Number(written[2]))}`;
  }

  function getDisplayedDate() {
    const renderedSlot = document.querySelector("time[datetime]");
    const renderedDate = renderedSlot
      ?.getAttribute("datetime")
      ?.match(/^\d{4}-\d{2}-\d{2}/u)?.[0];
    if (renderedDate) return renderedDate;

    for (const input of document.querySelectorAll("input")) {
      const parsed = parseDisplayedDate(input.value);
      if (parsed) return parsed;
    }
    const bodyText =
      document.body?.innerText || document.body?.textContent || "";
    return parseDisplayedDate(bodyText);
  }

  function findDateStepButton(direction) {
    const expectedText =
      direction > 0
        ? new Set([">", "arrow_forward", "chevron_right"])
        : new Set(["<", "arrow_back", "chevron_left"]);
    const expectedLabel =
      direction > 0 ? /\bnext\b/i : /\bprevious\b|\bprev\b/i;
    return Array.from(
      document.querySelectorAll("button, [role='button'][aria-label]")
    ).find((button) => {
      const text = String(button.innerText || button.textContent || "").trim();
      const ariaLabel = button.getAttribute("aria-label") || "";
      return (
        expectedText.has(text) ||
        expectedLabel.test(ariaLabel) ||
        (direction > 0
          ? button.querySelector(".fa-chevron-right, .bi-chevron-right")
          : button.querySelector(".fa-chevron-left, .bi-chevron-left"))
      );
    });
  }

  function visibleDayNumber(element) {
    const dayNumbers = element.querySelectorAll(".day-background-upper");
    const visible = element.querySelector(
      ".day-background-upper[aria-hidden='false']",
    );
    if (dayNumbers.length > 0) return (visible?.textContent || "").trim();
    return (element.textContent || "").trim();
  }

  async function chooseWithDateArrows(targetDate) {
    let displayedDate = getDisplayedDate();
    if (!displayedDate) return false;
    for (
      let attempt = 0;
      attempt < 62 && displayedDate !== targetDate;
      attempt += 1
    ) {
      const direction = displayedDate < targetDate ? 1 : -1;
      const button = findDateStepButton(direction);
      if (
        !button ||
        button.disabled === true ||
        button.getAttribute("aria-disabled") === "true"
      ) {
        return false;
      }
      button.click();
      const previousDate = displayedDate;
      const changeDeadline = Date.now() + 3_000;
      while (Date.now() < changeDeadline) {
        await delay(100);
        displayedDate = getDisplayedDate();
        if (displayedDate && displayedDate !== previousDate) break;
      }
      if (!displayedDate || displayedDate === previousDate) return false;
    }
    return displayedDate === targetDate;
  }

  async function chooseWithCalendar(targetDate) {
    if (!document.querySelector(".day-unit")) {
      const dateControl =
        Array.from(document.querySelectorAll("input")).find((input) =>
          parseDisplayedDate(input.value),
        ) ||
        document.querySelector(".date-picker input") ||
        document.querySelector("button[aria-label*='date' i]");
      dateControl?.click();
      await delay(500);
    }

    const [targetYear, targetMonth, targetDayNumber] = targetDate
      .split("-")
      .map(Number);
    const expectedMonth = `${MONTH_NAMES[targetMonth - 1]} ${targetYear}`;
    const targetDay = String(targetDayNumber);
    const selectionDeadline = Date.now() + 10_000;
    while (Date.now() < selectionDeadline) {
      const displayedMonth = document
        .querySelector(".topbar-title")
        ?.textContent?.trim();
      if (displayedMonth && displayedMonth !== expectedMonth) return false;

      const dayUnit = Array.from(document.querySelectorAll(".day-unit")).find(
        (element) => visibleDayNumber(element) === targetDay,
      );
      const button = dayUnit?.querySelector("button.btn-day-unit, button");
      if (
        button &&
        button.disabled !== true &&
        button.getAttribute("aria-disabled") !== "true"
      ) {
        button.click();
        return true;
      }
      await delay(250);
    }
    return false;
  }

  async function chooseTargetDate(targetDate) {
    try {
      const currentUrl = new URL(location.href);
      if (
        currentUrl.hostname === "www.chronogolf.com" &&
        currentUrl.searchParams.get("date") === targetDate
      ) {
        return;
      }
    } catch {
      // Continue with the rendered date controls.
    }
    if (location.hostname.endsWith(".ezlinksgolf.com")) {
      if (getDisplayedDate() === targetDate) return;
      const [targetYear, targetMonth, targetDay] = targetDate.split("-").map(Number);
      document.querySelector("button.ui-datepicker-trigger")?.click();
      await delay(300);
      const month = document.querySelector("#ui-datepicker-div .ui-datepicker-month");
      const year = document.querySelector("#ui-datepicker-div .ui-datepicker-year");
      if (!(month instanceof HTMLSelectElement) || !(year instanceof HTMLSelectElement)) {
        throw new Error("The EZLinks public date picker did not render.");
      }
      year.value = String(targetYear);
      year.dispatchEvent(new Event("change", { bubbles: true }));
      await delay(200);
      const refreshedMonth = document.querySelector("#ui-datepicker-div .ui-datepicker-month");
      if (!(refreshedMonth instanceof HTMLSelectElement)) {
        throw new Error("The EZLinks public month picker did not render.");
      }
      refreshedMonth.value = String(targetMonth - 1);
      refreshedMonth.dispatchEvent(new Event("change", { bubbles: true }));
      await delay(200);
      const day = document.querySelector(
        `#ui-datepicker-div td[data-handler='selectDay'][data-year='${targetYear}'][data-month='${targetMonth - 1}'] a[data-date='${targetDay}']`,
      );
      if (!(day instanceof HTMLElement)) {
        throw new Error(`Target date ${targetDate} is outside the public EZLinks booking window.`);
      }
      day.click();
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        if (getDisplayedDate() === targetDate) return;
        await delay(100);
      }
      throw new Error(`Target date ${targetDate} did not become selectable.`);
    }
    if (
      document.querySelector(`time[datetime^="${CSS.escape(targetDate)}T"]`)
    ) {
      return;
    }
    if (getDisplayedDate() === targetDate) return;
    if (await chooseWithDateArrows(targetDate)) return;
    if (await chooseWithCalendar(targetDate)) return;
    throw new Error(`Target date ${targetDate} did not become selectable.`);
  }

  function matchesCourseText(value, expectedValues) {
    const normalized = String(value || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    return expectedValues.some((expected) =>
      normalized.includes(String(expected).trim().toLowerCase()),
    );
  }

  async function chooseCourse(job) {
    const expectedValues = Array.isArray(job.cardTextIncludes)
      ? job.cardTextIncludes
      : [];
    if (expectedValues.length === 0) return;

    const selectedControl = Array.from(
      document.querySelectorAll("select, [role='combobox'], mat-select"),
    ).find((control) =>
      matchesCourseText(
        control instanceof HTMLSelectElement
          ? control.selectedOptions[0]?.textContent
          : control.textContent,
        expectedValues,
      ),
    );
    if (selectedControl) return;

    for (const select of document.querySelectorAll("select")) {
      const option = Array.from(select.options).find((candidate) =>
        matchesCourseText(candidate.textContent, expectedValues),
      );
      if (!option) continue;
      select.value = option.value;
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await delay(1_000);
      return;
    }

    const courseControl = Array.from(
      document.querySelectorAll(
        "[role='combobox'], mat-select, .mat-select-trigger, .ng-select-container",
      ),
    ).find(
      (control) =>
        /\bcourse\b/i.test(control.getAttribute("aria-label") || "") ||
        /\bcourse\b/i.test(
          control.closest("label, form, section, aside")?.textContent || "",
        ),
    );
    courseControl?.click();
    if (courseControl) {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const option = Array.from(
          document.querySelectorAll(
            "[role='option'], mat-option, .mat-option, .ng-option",
          ),
        ).find((candidate) =>
          matchesCourseText(candidate.textContent, expectedValues),
        );
        if (option) {
          option.click();
          await delay(1_000);
          return;
        }
        await delay(100);
      }
    }
    throw new Error(`Course ${job.courseName} did not become selectable.`);
  }

  async function choosePlayers(players) {
    if (location.hostname.endsWith(".ezlinksgolf.com")) {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const body = document.body?.innerText || "";
        if (CHALLENGE_TEXT.test(body)) {
          throw new Error("The public page displayed an access challenge.");
        }
        const selected = document.querySelector("#players-button");
        if (!selected) {
          await delay(200);
          continue;
        }
        if (String(selected.textContent || "").trim() === String(players)) return;
        if (selected.getAttribute("aria-expanded") !== "true") selected.click();
        await delay(200);
        const options = Array.from(
          document.querySelectorAll("[aria-labelledby='players-button'] [role='menuitem']"),
        );
        const option = options.find(
          (candidate) => String(candidate.textContent || "").trim() === String(players),
        );
        if (option) {
          option.click();
          await delay(500);
          return;
        }
      }
      throw new Error(`Group size ${players} is not offered by this EZLinks course.`);
    }
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const playerButtons = Array.from(
        document.querySelectorAll(
          "button.mat-button-toggle-button[name='fontStyle']",
        ),
      );
      const exactButton = playerButtons.find(
        (candidate) =>
          String(candidate.textContent || "").trim() === String(players),
      );
      // CPS can omit the single-player filter while showing single openings
      // under Any. The CPS parser still enforces each card's player bounds.
      const anyButton = location.hostname.endsWith(".cps.golf")
        ? playerButtons.find((candidate) =>
            String(candidate.textContent || "").trim() === "Any" &&
            candidate.disabled !== true &&
            candidate.getAttribute("aria-disabled") !== "true",
          )
        : null;
      const button = exactButton || anyButton;
      if (button) {
        if (button.getAttribute("aria-pressed") !== "true") {
          button.click();
          await delay(500);
        }
        if (button === anyButton && button.getAttribute("aria-pressed") !== "true") {
          await delay(100);
          continue;
        }
        return;
      }

      const expectedLabel = `${players} ${players === 1 ? "player" : "players"}`;
      const radio = Array.from(
        document.querySelectorAll("input[type='radio'], [role='radio']"),
      ).find((candidate) =>
        String(
          candidate.getAttribute("aria-label") ||
            candidate.closest("label")?.textContent ||
            document.querySelector(`label[for="${candidate.id}"]`)
              ?.textContent ||
            "",
        )
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase()
          .includes(expectedLabel),
      );
      if (radio) {
        if (
          radio.getAttribute("aria-checked") !== "true" &&
          radio.checked !== true
        ) {
          radio.click();
          await delay(1_000);
        }
        return;
      }
      await delay(100);
    }
    throw new Error(`Group size ${players} did not become selectable.`);
  }

  // CPS can show only a month heading and a selected cell when no times
  // are listed. Never treat a calendar click or a blank grid as a result.
  function confirmsEmptyCpsDay(targetDate) {
    const headings = document.querySelectorAll("button.topbar-title");
    const selected = document.querySelectorAll(
      ".day-unit .day-background-upper.is-selected.is-visible[aria-hidden='false']",
    );
    if (headings.length !== 1 || selected.length !== 1) return false;
    const [year, month, day] = targetDate.split("-").map(Number);
    const cell = selected[0].closest(".day-unit");
    const button = cell?.querySelector("button.btn-day-unit");
    return headings[0].textContent.trim() === `${MONTH_NAMES[month - 1]} ${year}` &&
      selected[0].textContent.trim() === String(day) &&
      !!button && !button.disabled && button.getAttribute("aria-disabled") !== "true" &&
      !document.querySelector("time[datetime], button.btn-teesheet, .mat-card, [aria-busy='true']") &&
      /\bno tee times (?:are currently )?available\b/i.test(document.body?.innerText || document.body?.textContent || "");
  }

  function accessChallenge(reader, job, body = document.body?.innerText || "") {
    return CHALLENGE_TEXT.test(reader?.challengeText?.(body) ?? body) ||
      reader?.isAccessChallenge?.(document, job, location.href);
  }

  async function waitForTargetPage(job, reader, deadline) {
    const { targetDate } = job;
    const expectedLabel = targetDateLabel(targetDate);
    let slotCount = 0;
    let slotsStableSince = null;
    let emptyStableSince = null;
    let windowNotice = null;
    let criteriaOpened = false;
    while (Date.now() < deadline) {
      const now = Date.now();
      const body = document.body?.innerText || "";
      if (accessChallenge(reader, job, body)) {
        throw new Error("The public page displayed an access challenge.");
      }
      if (job.historyWindowCheck && reader.readHistoryWindow) {
        const notice = reader.readHistoryWindow(document, location.href, job);
        if (!notice) windowNotice = null;
        else {
          if (windowNotice?.days !== notice.historyWindowDaysAhead) {
            windowNotice = { days: notice.historyWindowDaysAhead, since: now };
          }
          if (now - windowNotice.since >= 2_000) return notice;
        }
      }
      if (!criteriaOpened && reader?.revealAppliedCriteria?.(document, location.href, job)) {
        criteriaOpened = true;
        await delay(250);
        continue;
      }
      // On a split calendar an unrelated date in the page text cannot
      // replace a missing or stale selection. Dated slots still prove themselves.
      const cpsGrid = location.hostname.endsWith(".cps.golf") && !!document.querySelector(".day-unit");
      const emptyCpsDay = cpsGrid && confirmsEmptyCpsDay(targetDate);
      const targetDateVisible =
        typeof reader?.isTargetDateVisible === "function"
          ? reader.isTargetDateVisible(document, location.href, targetDate, job)
          : cpsGrid ? emptyCpsDay : reader?.hasAppliedSearchDate?.(document, job) ??
            (body.includes(expectedLabel) || getDisplayedDate() === targetDate);
      const currentSlotCount =
        typeof reader?.countRenderedSlots === "function"
          ? reader.countRenderedSlots(document, targetDate, job)
          : document.querySelectorAll(
              `time[datetime^="${CSS.escape(targetDate)}T"], [data-testid='teeTimeCard'][role='button']`,
            ).length;
      if (currentSlotCount > 0 &&
          (typeof reader?.isTargetDateVisible !== "function" || targetDateVisible)) {
        if (currentSlotCount !== slotCount) {
          slotCount = currentSlotCount;
          slotsStableSince = now;
        } else if (slotsStableSince !== null && now - slotsStableSince >= 750) {
          return;
        }
      } else {
        slotCount = 0;
        slotsStableSince = null;
      }
      const ezLinksStillLoading =
        location.hostname.endsWith(".ezlinksgolf.com") &&
        /\bplease wait\.\.\./i.test(body);
      if (
        targetDateVisible &&
        !ezLinksStillLoading &&
        currentSlotCount === 0 &&
        (emptyCpsDay || /\b(?:no tee times|no availability|no results)\b/i.test(body) ||
          reader?.hasEmptyNotice?.(document, location.href, job) === true)
      ) {
        emptyStableSince ??= now;
        if (now - emptyStableSince >= 5_000) return;
      } else if (
        targetDateVisible &&
        currentSlotCount === 0 &&
        reader?.WAIT_FOR_EXPLICIT_EMPTY_STATE !== true &&
        !ezLinksStillLoading
      ) {
        emptyStableSince ??= now;
        if (now - emptyStableSince >= 8_000) return;
      } else {
        emptyStableSince = null;
      }
      await delay(250);
    }
    throw new Error(reader?.describeUnsettledSearch?.(document, job, criteriaOpened) ??
      `The public page did not render ${targetDate} in time.`);
  }

  async function readSettledSnapshot(reader, job, deadline) {
    while (true) {
      // A notice can replace or cover the calendar after it first settles.
      if (accessChallenge(reader, job)) {
        throw new Error("The public page displayed an access challenge.");
      }
      const snapshot = reader.readSnapshot(document, location.href, job);
      // A stable time label is not proof its card details have finished rendering.
      // Keep malformed evidence unresolved, and never extend the original budget.
      if (snapshot.status !== "READER_ERROR" || Date.now() >= deadline) {
        return snapshot;
      }
      await delay(Math.min(250, deadline - Date.now()));
    }
  }

  async function readPendingJob() {
    if (running) return;
    const stored = await chrome.storage.local.get("pendingJobs");
    const tabId = String(
      (
        await chrome.runtime
          .sendMessage({ type: "LOCAL_READER_IDENTIFY_TAB" })
          .catch(() => null)
      )?.tabId || "",
    );
    const pending = tabId ? stored.pendingJobs?.[tabId] : null;
    const readers = [
      globalThis.TeeTimeSpotCpsReader,
      globalThis.TeeTimeSpotChronogolfReader,
      globalThis.TeeTimeSpotTenForeReader,
      globalThis.TeeTimeSpotEzLinksReader,
      globalThis.TeeTimeSpotWebTracReader,
      globalThis.TeeTimeSpotMemberSportsReader,
      globalThis.TeeTimeSpotTeeItUpReader,
      globalThis.TeeTimeSpotNoteefyReader,
      globalThis.TeeTimeSpotLakesideReader,
      globalThis.TeeTimeSpotPublicSheetReader,
      globalThis.TeeTimeSpotProphetReader,
    ];
    const reader =
      readers.find((candidate) =>
        candidate?.isAllowedPageUrl(pending?.job, location.href),
      ) ||
      readers.find((candidate) =>
        candidate?.isExpectedChallengePage?.(pending?.job, location.href),
      );
    if (!pending?.job) {
      if (pendingJobLookupAttempts < PENDING_JOB_LOOKUP_LIMIT) {
        pendingJobLookupAttempts += 1;
        setTimeout(() => void readPendingJob(), 250);
      }
      return;
    }
    // A wake message can race the initial asynchronous storage and tab lookups.
    if (pending.result) return;
    if (running) return;
    pendingJobLookupAttempts = 0;
    if (!reader) {
      return;
    }

    running = true;
    try {
      if (typeof reader.waitForPassiveChallengeClearance === "function") {
        const cleared = await reader.waitForPassiveChallengeClearance(
          document,
          window,
        );
        if (!cleared) {
          throw new Error("The public page displayed an access challenge.");
        }
      }
      if (!reader.isAllowedPageUrl(pending.job, location.href)) {
        throw new Error(
          "The public page did not return to the allowlisted search route.",
        );
      }
      if (reader.isAccessChallenge?.(document, pending.job, location.href)) {
        throw new Error("The public page displayed an access challenge.");
      }
      await chooseCourse(pending.job);
      if (reader.SKIP_PLAYER_SELECTION !== true) {
        await choosePlayers(pending.job.players);
      }
      if (reader.SKIP_DATE_SELECTION !== true &&
          !reader.hasDatedCalendar?.(pending.job, location.href)) {
        await chooseTargetDate(pending.job.targetDate);
      }
      const started = Date.now();
      const golfRev = ["trailhead", "papillion"].includes(pending.job.courseKey);
      let snapshotDeadline = started + (golfRev ? 35_000 : 25_000);
      if (reader.selectCalendarDate) {
        await reader.selectCalendarDate(document, pending.job, () => location.href, snapshotDeadline, delay);
      }
      // Each GolfRev day advances independently. Leave time for the final
      // empty notice to remain stable for five seconds even in a background tab.
      if (golfRev) snapshotDeadline = Math.min(started + 50_000, Math.max(snapshotDeadline, Date.now() + 15_000));
      const notice = await waitForTargetPage(pending.job, reader, snapshotDeadline);
      if (notice) {
        const latest = reader.readHistoryWindow(document, location.href, pending.job);
        if (latest?.historyWindowDaysAhead !== notice.historyWindowDaysAhead) {
          throw new Error("The calendar window changed while reading.");
        }
        await chrome.runtime.sendMessage({ type: "LOCAL_READER_RESULT", result: latest });
        return;
      }
      if (typeof reader.prepareRenderedResults === "function") {
        await reader.prepareRenderedResults(document, window, pending.job);
      }
      const snapshot = await readSettledSnapshot(reader, pending.job, snapshotDeadline);
      // Preserve an explicit date rejection instead of replacing it with a generic error.
      if (snapshot.status !== "PAGE_MISMATCH" && snapshot.status !== "ACCESS_CHALLENGE" && reader.isTargetDateVisible &&
          !reader.isTargetDateVisible(document, location.href, pending.job.targetDate, pending.job)) {
        throw new Error("The public calendar date changed while reading.");
      }
      await chrome.runtime.sendMessage({
        type: "LOCAL_READER_RESULT",
        result: snapshot,
      });
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : String(error || "Unknown error");
      const status = accessChallenge(reader, pending.job)
        ? "ACCESS_CHALLENGE"
        : location.pathname.includes("/auth/")
          ? "PAGE_MISMATCH"
          : "READER_ERROR";
      await chrome.runtime.sendMessage({
        type: "LOCAL_READER_RESULT",
        result: reader?.failureSnapshot?.(pending.job,location.href,status,document) ?? {
          courseKey: pending.job.courseKey,
          status,
          observedAt: new Date().toISOString(),
          pageUrl: location.href,
          pageTitle: `Reader error: ${detail}`.slice(0, 200),
          slots: [],
          readerVersion: reader?.READER_VERSION || "rendered-reader-v1",
        },
      });
    } finally {
      running = false;
    }
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "LOCAL_READER_WAKE") void readPendingJob();
  });
  void readPendingJob();
})();
