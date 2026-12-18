import type { EmailStopUrls } from "@/lib/email/search-actions";
import { getSafeCustomerBookingUrl } from "@/lib/email/customer-booking-url";
import { absoluteUrl } from "@/lib/seo";
import { getCustomerStatusCopy, type CustomerEmailState } from "@/lib/email/customer-status-copy";
import {
  DEFAULT_TIME_ZONE,
  normalizeTimeZone,
  zonedDateTimeToDate
} from "@/lib/timezones";

export const MAX_EMAIL_AVAILABILITY_PILLS_PER_COURSE = 16;

export type CustomerEmailVariant =
  | "setup"
  | "morning"
  | "instant"
  | "outage"
  | "recovery";

export type CustomerEmailSearchSummary = {
  targetDate: string;
  startTime: string;
  endTime: string;
  players: number;
  requestedLayoutHoles?: 9 | 18 | null;
  durationMinutes?: number | null;
};

export type CustomerEmailAvailabilityTime = {
  startsAt: Date | string;
  endsAt?: Date | string | null;
  availableSpots: number;
  priceCents?: number | null;
  holes?: number | null;
  bookableHoleCounts?: Array<9 | 18>;
  isNew?: boolean;
};

export type CustomerEmailAvailabilityCourse = {
  courseId?: string;
  courseName: string;
  rank: number;
  courseAddress?: string;
  courseTimeZone?: string;
  bookingUrl?: string;
  factLine?: string;
  courseGuideUrl?: string;
  times: CustomerEmailAvailabilityTime[];
};

export type CustomerEmailMonitoringTone =
  | "monitored"
  | "scheduled"
  | "adding"
  | "retrying"
  | "direct";

export type CustomerEmailMonitoringCourse = {
  state?: CustomerEmailState;
  facts?: string;
  courseName: string;
  rank: number;
  courseAddress?: string;
  badgeLabel: string;
  detail: string;
  tone: CustomerEmailMonitoringTone;
  bookingUrl?: string;
  bookingLinkLabel?: string;
  phone?: string;
  factLine?: string;
  courseGuideUrl?: string;
};

export type CustomerEmailRenderInput = {
  mode?: "SIMULATOR";
  variant: CustomerEmailVariant;
  heading: string;
  intro: string;
  preheader: string;
  summary: CustomerEmailSearchSummary;
  availabilityCourses: CustomerEmailAvailabilityCourse[];
  monitoringCourses?: CustomerEmailMonitoringCourse[];
  checkedAt?: Date;
  userTimeZone?: string;
  stopUrls?: CustomerEmailStopUrls;
  assetBaseUrl?: string;
  showCadenceNote?: boolean;
};

export type CustomerEmailStopUrls = Pick<EmailStopUrls, "cancelled"> & Partial<Pick<EmailStopUrls, "booked">>;

const EMAIL_COLORS = {
  cream: "#f4efe5",
  dark: "#14231d",
  orange: "#e28a2f",
  line: "#d9e3dc",
  muted: "#5c6c64",
  paleMuted: "#5c6c64",
  blueBackground: "#e6f3f7",
  blueBorder: "#c5dce6",
  blueText: "#174152"
} as const;

export function renderCustomerEmail(input: CustomerEmailRenderInput) {
  const availability = [...input.availabilityCourses]
    .filter((course) => course.times.length > 0)
    .sort((left, right) => left.rank - right.rank)
    .map((course) => renderAvailabilityCard(course, input.userTimeZone, input.assetBaseUrl, input.mode, input.summary.durationMinutes))
    .join("");
  const monitoring = input.monitoringCourses?.length
    ? renderMonitoringSection(input)
    : "";
  const safety = availability
    ? `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;margin:0 0 28px">
        <tr>
          <td style="background:#eaf3ee;border:1px solid ${EMAIL_COLORS.line};border-radius:14px;color:${EMAIL_COLORS.dark};font-family:Inter,Arial,sans-serif;font-size:13px;line-height:20px;padding:14px 16px">
            Those buttons go straight to each ${input.mode === "SIMULATOR" ? "venue" : "course"}'s own booking page. Tee Time Spot never books, holds, or handles payment or personal info. Availability is first come, first served. Click, book, play. &#9971;
          </td>
        </tr>
      </table>
    `
    : "";
  const standaloneStopControls = monitoring ? "" : renderEmailStopControls(input.stopUrls);
  const footerUnsubscribe = input.stopUrls?.cancelled
    ? `<a href="${escapeHtml(input.stopUrls.cancelled)}" style="color:#d7e7dd;display:inline-block;padding:14px 0;font-weight:700;text-decoration:underline">Unsubscribe</a>`
    : "";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="x-apple-disable-message-reformatting">
    <title>${escapeHtml(input.heading)}</title>
    <style>
      body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
      table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
      img { -ms-interpolation-mode: bicubic; border: 0; display: block; height: auto; line-height: 100%; outline: none; text-decoration: none; }
      table { border-collapse: collapse !important; }
      @media only screen and (max-width: 620px) {
        .email-outer { padding: 0 !important; }
        .email-shell-cell { padding: 0 !important; }
        .email-card { border-radius: 0 !important; }
        .email-pad { padding-left: 16px !important; padding-right: 16px !important; }
        .summary-cell { display: inline-block !important; width: 50% !important; box-sizing: border-box !important; }
        .time-pill-cell { display: inline-block !important; width: 50% !important; box-sizing: border-box !important; }
        .course-title, .course-location { display: block !important; width: 100% !important; box-sizing: border-box !important; }
        .course-location { padding-top: 8px !important; text-align: left !important; white-space: normal !important; }
        .footer-copy, .footer-link { display: block !important; text-align: left !important; width: 100% !important; }
        .footer-link { padding-top: 8px !important; }
      }
    </style>
  </head>
  <body style="background:${EMAIL_COLORS.cream};margin:0;padding:0">
    <div style="display:none;font-size:1px;color:${EMAIL_COLORS.cream};line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden">${escapeHtml(input.preheader)}</div>
    <table class="email-outer" role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${EMAIL_COLORS.cream};border-collapse:collapse;padding:24px;width:100%">
      <tr>
        <td class="email-shell-cell" align="center" style="padding:24px">
          <table class="email-card" role="presentation" width="680" cellpadding="0" cellspacing="0" style="background:${EMAIL_COLORS.cream};border:1px solid ${EMAIL_COLORS.line};border-collapse:separate!important;border-radius:16px;max-width:680px;overflow:hidden;width:100%">
            ${renderBrandBar()}
            ${renderHero(input)}
            ${renderSearchSummary(input.summary, input.mode)}
            <tr>
              <td class="email-pad" style="padding:28px 32px 0">
                ${availability}
                ${safety}
                ${monitoring}
                ${standaloneStopControls}
              </td>
            </tr>
            <tr>
              <td style="background:${EMAIL_COLORS.dark};padding:16px 20px">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td class="footer-copy" style="color:rgba(255,255,255,.68);font-family:Inter,Arial,sans-serif;font-size:11px;line-height:17px">You're getting this because you set up an alert on teetimespot.com</td>
                    <td class="footer-link" align="right" style="font-family:Inter,Arial,sans-serif;font-size:11px;line-height:17px">${footerUnsubscribe}</td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export function renderEmailStopControls(stopUrls?: CustomerEmailStopUrls) {
  if (!stopUrls) {
    return "";
  }

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:24px 0 28px">
      <tr>
        <td align="center" style="border-top:1px solid ${EMAIL_COLORS.line};padding-top:24px">
          <p style="color:${EMAIL_COLORS.dark};font-family:Inter,Arial,sans-serif;font-size:14px;font-weight:700;line-height:21px;margin:0 0 3px">Done with this alert?</p>
          <p style="color:${EMAIL_COLORS.muted};font-family:Inter,Arial,sans-serif;font-size:12px;line-height:18px;margin:0 0 14px">Stop these results once you have booked or no longer need them.</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;max-width:360px">
            ${stopUrls.booked ? `<tr>
              <td align="center">
                <a href="${escapeHtml(stopUrls.booked)}" style="color:#315846;display:block;font-family:Inter,Arial,sans-serif;font-size:13px;font-weight:700;line-height:20px;padding:12px 16px;text-decoration:underline">I booked &mdash; stop these results</a>
              </td>
            </tr>` : ""}
            <tr>
              <td align="center" style="padding-top:10px">
                <a href="${escapeHtml(stopUrls.cancelled)}" style="color:#6a5a4a;display:block;padding:12px 0;font-family:Inter,Arial,sans-serif;font-size:12px;font-weight:700;line-height:20px;text-decoration:underline">Cancel this alert</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  `;
}

export function formatCompactCourseLocation(address?: string | null) {
  if (!address?.trim()) {
    return "";
  }

  const parts = address.split(",").map((part) => part.trim()).filter(Boolean);
  const hasCountry = /^(usa|united states)$/i.test(parts.at(-1) ?? "");
  const stateIndex = parts.length - (hasCountry ? 2 : 1);
  const cityIndex = stateIndex - 1;
  const state = parts[stateIndex]?.match(/\b[A-Z]{2}\b/)?.[0];
  if (cityIndex >= 0 && state) {
    return `${parts[cityIndex]}, ${state}`;
  }

  return parts.length > 1 ? parts.slice(-2).join(", ") : parts[0] ?? "";
}

function renderBrandBar() {
  return `
    <tr>
      <td style="background:${EMAIL_COLORS.dark};padding:16px 20px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="color:#ffffff;font-family:Inter,Arial,sans-serif;font-size:21px;font-weight:800;line-height:26px">Tee Time Spot</td>
            <td align="right" style="color:rgba(255,255,255,.58);font-family:Inter,Arial,sans-serif;font-size:11px;line-height:17px">teetimespot.com</td>
          </tr>
        </table>
      </td>
    </tr>
  `;
}

function renderHero(input: CustomerEmailRenderInput) {
  const badge =
    input.variant === "setup"
      ? "SEARCH IS ACTIVE"
      : input.variant === "morning"
        ? "MORNING UPDATE"
        : input.variant === "outage"
          ? "STATUS UPDATE"
          : input.variant === "recovery"
            ? "BACK ON TRACK"
            : input.mode === "SIMULATOR" ? "NEW SIMULATOR ALERT" : "NEW TEE TIME ALERT";

  return `
    <tr>
      <td class="email-pad" style="padding:28px 32px 24px">
        <span style="background:${EMAIL_COLORS.orange};border-radius:5px;color:#251807;display:inline-block;font-family:Inter,Arial,sans-serif;font-size:11px;font-weight:800;letter-spacing:.4px;line-height:16px;margin:0 0 16px;padding:5px 10px">${badge}</span>
        <h1 style="color:${EMAIL_COLORS.dark};font-family:Inter,Arial,sans-serif;font-size:24px;font-weight:800;line-height:29px;margin:0 0 8px">${escapeHtml(input.heading)}</h1>
        <p style="color:${EMAIL_COLORS.muted};font-family:Inter,Arial,sans-serif;font-size:14px;line-height:22px;margin:0">${escapeHtml(input.intro)}</p>
      </td>
    </tr>
  `;
}

function renderSearchSummary(summary: CustomerEmailSearchSummary, mode?: "SIMULATOR") {
  const cells = mode === "SIMULATOR" ? [
    ["DATE", formatSearchDate(summary.targetDate)],
    ["SEARCH WINDOW", `${formatClockTime(summary.startTime)} &ndash; ${formatClockTime(summary.endTime)} venue local`],
    ["SESSION", summary.durationMinutes === null ? "Any length" : `${getSimulatorDurationMinutes(summary.durationMinutes)} minutes`],
    ["BOOKING", "One simulator bay"]
  ] : [
    ["DATE", formatSearchDate(summary.targetDate)],
    ["SEARCH WINDOW", `${formatClockTime(summary.startTime)} &ndash; ${formatClockTime(summary.endTime)} course local`],
    ["COURSE LAYOUT", summary.requestedLayoutHoles ? `${summary.requestedLayoutHoles} Holes` : "Any layout"],
    ["GOLFERS", String(summary.players)]
  ];

  return `
    <tr>
      <td style="border-bottom:1px solid #e8eeeb;border-top:1px solid #e8eeeb">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed">
          <tr>
            ${cells.map(([label, value], index) => `
              <td class="summary-cell" width="25%" style="${index > 0 ? "border-left:1px solid #e8eeeb;" : ""}padding:12px 20px;vertical-align:top">
                <p style="color:${EMAIL_COLORS.paleMuted};font-family:Inter,Arial,sans-serif;font-size:11px;font-weight:800;letter-spacing:.5px;line-height:16px;margin:0">${label}</p>
                <p style="color:${EMAIL_COLORS.dark};font-family:Inter,Arial,sans-serif;font-size:13px;font-weight:600;line-height:18px;margin:1px 0 0">${value}</p>
              </td>
            `).join("")}
          </tr>
        </table>
      </td>
    </tr>
  `;
}

function roundLengthLabel(time: CustomerEmailAvailabilityTime) {
  const lengths = new Set([...(time.bookableHoleCounts ?? []), time.holes]);
  const known = [9, 18].filter(holes => lengths.has(holes));
  return known.length ? `${known.join("/")} holes` : "";
}

function renderAvailabilityCard(
  course: CustomerEmailAvailabilityCourse,
  userTimeZone?: string,
  assetBaseUrl?: string,
  mode?: "SIMULATOR",
  durationMinutes?: number | null
) {
  const timeZone = normalizeTimeZone(course.courseTimeZone, DEFAULT_TIME_ZONE);
  const normalizedTimes = normalizeAvailabilityTimes(course.times, timeZone, mode, durationMinutes);
  if (mode === "SIMULATOR" && normalizedTimes.length === 0) return "";
  const visibleTimes = selectVisibleAvailabilityTimes(normalizedTimes);
  // A course can sell shorter rounds late in the day. Only share a label
  // when it describes every visible time, including previously shared times.
  const roundLabels = new Set(mode === "SIMULATOR" ? [] : visibleTimes.map(roundLengthLabel));
  const holesLabel = roundLabels.size === 1 ? [...roundLabels][0] : "";
  const hiddenTimeCount = normalizedTimes.length - visibleTimes.length;
  const date = visibleTimes[0]?.startsAtDate.toLocaleDateString("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
    timeZone
  }) ?? "";
  const renderGroup = (times: typeof visibleTimes, label: string, fresh: boolean) => {
    if (!times.length) return "";
    const columns = Math.min(times.length, mode === "SIMULATOR" ? 2 : 4);
    const labeledTimes = times.map(time => ({
      ...time,
      roundLabel: roundLabels.size > 1 ? roundLengthLabel(time) : ""
    }));
    const rows = chunkAvailabilityTimes(labeledTimes, columns)
      .map((row) => renderAvailabilityPillRow(row, timeZone, userTimeZone, mode, columns)).join("");
    return `<div data-availability-group="${fresh ? "new" : "existing"}" style="margin-bottom:16px;${fresh ? "padding:14px 10px;background:#fff3df;border:1px solid #efd1a4;border-radius:12px;" : ""}">
      <h3 style="color:${fresh ? EMAIL_COLORS.dark : "#1c593d"};font-family:Inter,Arial,sans-serif;font-size:14px;line-height:21px;margin:0 4px 9px">${fresh ? `<span style="background:${EMAIL_COLORS.orange};color:#251807;padding:4px 8px;border-radius:5px;font-size:11px">NEW</span> &nbsp; ` : ""}${label} (${times.length})</h3>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;border-collapse:separate!important">${rows}</table></div>`;
  };
  const bodyRows = renderGroup(visibleTimes.filter(time => time.isNew === true), "New since your last email", true)
    + renderGroup(visibleTimes.filter(time => time.isNew === false), "Still available · previously shared", false)
    + renderGroup(visibleTimes.filter(time => time.isNew == null), "Also available", false);
  const overflow = hiddenTimeCount > 0
    ? `<p style="color:${EMAIL_COLORS.muted};font-family:Inter,Arial,sans-serif;font-size:12px;line-height:18px;margin:8px 4px 0">${hiddenTimeCount} more ${mode === "SIMULATOR" ? "session time" : "tee time"}${hiddenTimeCount === 1 ? " is" : "s are"} available on the official booking page.</p>`
    : "";
  const price = mode === "SIMULATOR" ? null : formatPriceRange(
    visibleTimes.flatMap((time) => time.priceCents == null ? [] : [time.priceCents])
  );
  const metaItems = [
    price
      ? `<span style="color:${EMAIL_COLORS.dark};font-weight:700">${price}</span>`
      : "",
    holesLabel
      ? `<span>${holesLabel}</span>`
      : "",
    `<span>${date} &middot; ${mode === "SIMULATOR" ? "venue" : "course"} local time</span>`
  ].filter(Boolean);
  const meta = metaItems.join(
    `<span style="color:${EMAIL_COLORS.line};padding:0 8px">&middot;</span>`
  );
  const safeBookingUrl = getSafeCustomerBookingUrl(course.bookingUrl);
  const factLine = course.factLine
    ? `
      <tr>
        <td style="background:#ffffff;color:${EMAIL_COLORS.dark};font-family:Inter,Arial,sans-serif;font-size:12px;font-weight:700;line-height:19px;padding:12px 20px">
          ${escapeHtml(course.factLine)}
        </td>
      </tr>
    `
    : "";
  const cta = safeBookingUrl
    ? `
      <tr>
        <td style="padding:16px 20px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td align="center" bgcolor="${EMAIL_COLORS.orange}" style="background:${EMAIL_COLORS.orange};border-radius:14px">
                <a href="${escapeHtml(safeBookingUrl)}" style="color:#1d1309;display:block;font-family:Inter,Arial,sans-serif;font-size:14px;font-weight:800;line-height:21px;padding:12px 16px;text-decoration:none">${mode !== "SIMULATOR" && course.times.length === 1 ? "Book this tee time" : "Open official booking page"}</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    `
    : "";
  const courseGuideLink = mode !== "SIMULATOR" && course.courseGuideUrl
    ? `
      <tr>
        <td align="center" style="padding:0 20px 16px">
          <a href="${escapeHtml(absoluteUrl(course.courseGuideUrl))}" style="color:#087746;display:inline-block;padding:13px 0;font-family:Inter,Arial,sans-serif;font-size:12px;font-weight:800;line-height:18px;text-decoration:none">Course Guide &rarr;</a>
        </td>
      </tr>
    `
    : "";

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid ${EMAIL_COLORS.line};border-collapse:separate!important;border-radius:16px;margin:0 0 20px;overflow:hidden">
      ${renderCoursePhotoHeader({
        badge: mode === "SIMULATOR" ? "SIMULATOR" : "GOLF COURSE",
        badgeColor: "#6dbf9c",
        courseName: course.courseName,
        courseAddress: course.courseAddress,
        rank: course.rank,
        subline: date,
        assetBaseUrl,
        mode
      })}
      ${factLine}
      <tr>
        <td style="background:#f7f9f7;border-bottom:1px solid #e8eeeb;color:${EMAIL_COLORS.muted};font-family:Inter,Arial,sans-serif;font-size:12px;line-height:18px;padding:9px 20px">
          ${meta}
        </td>
      </tr>
      <tr>
        <td style="padding:12px 16px">
          ${bodyRows}
          ${overflow}
        </td>
      </tr>
      ${cta}
      ${courseGuideLink}
    </table>
  `;
}

type AvailabilityPill = CustomerEmailAvailabilityTime & {
  startsAtDate: Date;
  endsAtDate?: Date;
  roundLabel?: string;
};

function renderAvailabilityPillRow(
  times: AvailabilityPill[],
  courseTimeZone: string,
  userTimeZone?: string,
  mode?: "SIMULATOR",
  columnCount?: number
) {
  const columns = columnCount ?? (mode === "SIMULATOR" ? 2 : 4);
  const width = `${100 / columns}%`;
  const cells = times.map((time) =>
    renderAvailabilityPill(time, courseTimeZone, userTimeZone, mode, columns)
  );
  while (cells.length < columns) {
    cells.push(
      `<td class="time-pill-cell" width="${width}" style="box-sizing:border-box;padding:4px;vertical-align:top"></td>`
    );
  }

  return `<tr>${cells.join("")}</tr>`;
}

function renderAvailabilityPill(
  time: AvailabilityPill,
  courseTimeZone: string,
  userTimeZone?: string,
  mode?: "SIMULATOR",
  columns = mode === "SIMULATOR" ? 2 : 4
) {
  const normalizedUserTimeZone = normalizeTimeZone(userTimeZone, courseTimeZone);
  const primaryTime = mode === "SIMULATOR" && time.endsAtDate
    ? formatAvailabilityTimeRange(time.startsAtDate, time.endsAtDate, courseTimeZone)
    : formatAvailabilityTime(time.startsAtDate, courseTimeZone);
  const userLocalTime = normalizedUserTimeZone === courseTimeZone
    ? ""
    : `${mode === "SIMULATOR" && time.endsAtDate
      ? formatAvailabilityTimeRange(time.startsAtDate, time.endsAtDate, normalizedUserTimeZone, true)
      : formatAvailabilityTime(time.startsAtDate, normalizedUserTimeZone, true)} for you`;
  const userNote = userLocalTime
    ? `<span style="color:${time.isNew ? "#d7e7dd" : EMAIL_COLORS.muted};display:block;font-size:11px;font-weight:500;line-height:15px;margin-top:2px">${escapeHtml(userLocalTime)}</span>`
    : "";
  const newBadge = time.isNew
    ? `<span data-new-match="true" style="color:#f4a74f;display:block;font-size:11px;font-weight:800;letter-spacing:.4px;line-height:16px;margin-top:5px">NEW</span>`
    : "";
  const background = time.isNew ? EMAIL_COLORS.dark : "#eaf3ee";
  const border = time.isNew ? "#1f7a4d" : "#c8e6d2";
  const textColor = time.isNew ? "#ffffff" : "#1c593d";
  const round = time.roundLabel
    ? `<span data-round-length="true" style="color:${textColor};display:block;font-size:12px;font-weight:600;line-height:16px;margin-top:2px">${escapeHtml(time.roundLabel)}</span>`
    : "";

  return `
    <td class="time-pill-cell" width="${100 / columns}%" style="box-sizing:border-box;padding:4px;vertical-align:top">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate!important">
        <tr>
          <td align="center" bgcolor="${background}" style="background:${background};border:1px solid ${border};border-radius:10px;font-family:Inter,Arial,sans-serif;line-height:18px;padding:8px 6px;white-space:${mode === "SIMULATOR" ? "normal" : "nowrap"}">
            <span style="color:${textColor};font-size:14px;font-weight:800">${escapeHtml(primaryTime)}</span>${round}${newBadge}${userNote}
          </td>
        </tr>
      </table>
    </td>
  `;
}

function renderMonitoringSection(input: CustomerEmailRenderInput) {
  const cards = [...(input.monitoringCourses ?? [])]
    .sort((left, right) => left.rank - right.rank)
    .map((course) => renderMonitoringCard(course, input.assetBaseUrl, input.mode))
    .join("");
  const cadence = input.showCadenceNote === false
    ? ""
    : `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0 0">
        <tr>
          <td style="background:#f2f4f2;border:1px solid #e8eeeb;border-radius:14px;color:${EMAIL_COLORS.muted};font-family:Inter,Arial,sans-serif;font-size:12px;line-height:19px;padding:12px 16px">
            ${input.mode === "SIMULATOR" ? "We only send an instant email when a new session matches your exact date, time window, and session length. Check your dashboard for the latest status." : "We only send an instant email when a new time matches your exact date, time window, and player count. Check your dashboard for the latest status."}
          </td>
        </tr>
      </table>
    `;
  const checkedAt = input.checkedAt
    ? `<p style="color:${EMAIL_COLORS.muted};font-family:Inter,Arial,sans-serif;font-size:12px;line-height:18px;margin:12px 0 0">Updated ${escapeHtml(formatCheckedAt(input.checkedAt, input.userTimeZone))}</p>`
    : "";

  return `
    <div style="padding-top:0">
      <h2 style="color:${EMAIL_COLORS.dark};font-family:Inter,Arial,sans-serif;font-size:18px;font-weight:800;line-height:27px;margin:0 0 4px">What we're watching for you</h2>
      <p style="color:${EMAIL_COLORS.muted};font-family:Inter,Arial,sans-serif;font-size:13px;line-height:21px;margin:0 0 20px">Here's the status of each ${input.mode === "SIMULATOR" ? "venue" : "course"} on your list. Some we monitor automatically &mdash; others need you to check directly.</p>
      ${cards}
      ${cadence}
      ${checkedAt}
      ${renderEmailStopControls(input.stopUrls)}
    </div>
  `;
}

function renderMonitoringCard(course: CustomerEmailMonitoringCourse, assetBaseUrl?: string, mode?: "SIMULATOR") {
  const copy = course.state
    ? getCustomerStatusCopy(course.state, { simulator: mode === "SIMULATOR", facts: course.facts })
    : { badgeLabel: course.badgeLabel, heading: course.badgeLabel, detail: course.detail,
        nextStep: undefined, userActionNeeded: course.tone === "direct", tone: course.tone };
  const green = copy.tone === "monitored";
  const background = green ? "#eaf3ee" : "#fff3df";
  const border = green ? "#c8e1d2" : "#efd1a4";
  const safeBookingUrl = getSafeCustomerBookingUrl(course.bookingUrl);
  const actionStyle = `background:${EMAIL_COLORS.orange};border-radius:10px;color:#251807;display:block;padding:13px 12px;font-family:Inter,Arial,sans-serif;font-size:14px;font-weight:800;line-height:20px;text-align:center;text-decoration:none`;
  const bookingLink = safeBookingUrl
    ? `<a href="${escapeHtml(safeBookingUrl)}" style="${actionStyle}">${escapeHtml(course.bookingLinkLabel ?? "View official site")} &rarr;</a>`
    : "";
  const phoneHref = course.phone ? formatTelephoneHref(course.phone) : "";
  const phoneLink = phoneHref
    ? `<a href="${escapeHtml(phoneHref)}" style="${actionStyle};margin-top:10px">Call ${escapeHtml(course.phone ?? "the course")} &rarr;</a>` : "";
  const courseGuideLink = mode !== "SIMULATOR" && course.courseGuideUrl
    ? `<a href="${escapeHtml(absoluteUrl(course.courseGuideUrl))}" style="color:#087746;display:block;padding:12px 0;font-family:Inter,Arial,sans-serif;font-size:12px;font-weight:800;line-height:20px;text-decoration:underline">Course Guide &rarr;</a>` : "";
  const factLine = mode !== "SIMULATOR" && course.factLine
    ? `<p style="color:${EMAIL_COLORS.dark};font-family:Inter,Arial,sans-serif;font-size:12px;font-weight:700;line-height:19px;margin:0 0 12px">${escapeHtml(course.factLine)}</p>` : "";
  return `<table data-email-state="${course.state ?? "legacy"}" role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid ${EMAIL_COLORS.line};border-collapse:separate!important;border-radius:14px;margin:0 0 18px;overflow:hidden">
    ${renderCoursePhotoHeader({ badge: mode === "SIMULATOR" ? "SIMULATOR" : "GOLF COURSE",
      badgeColor: "#d7f1df", courseName: course.courseName, courseAddress: course.courseAddress,
      rank: course.rank, assetBaseUrl, mode })}
    <tr><td style="padding:18px;background:#ffffff;border-radius:0 0 14px 14px">
      ${factLine}
      <div data-follow-up="${copy.userActionNeeded ? "user" : "automatic"}" style="background:${background};border:1px solid ${border};border-radius:12px;padding:14px 12px;font-family:Inter,Arial,sans-serif">
        <span style="display:inline-block;background:${green ? "#d8e9dd" : EMAIL_COLORS.orange};color:${green ? "#1c593d" : "#251807"};border-radius:5px;padding:5px 9px;font-size:11px;font-weight:800;line-height:16px">${escapeHtml(copy.badgeLabel)}</span>
        <h3 style="color:${EMAIL_COLORS.dark};font-size:18px;line-height:24px;margin:12px 0 7px">${escapeHtml(copy.heading)}</h3>
        <p style="color:${EMAIL_COLORS.muted};font-size:13px;line-height:21px;margin:0">${escapeHtml(copy.detail)}</p>
        ${copy.nextStep ? `<div style="border-top:1px solid ${border};margin-top:14px;padding-top:12px;color:${EMAIL_COLORS.muted};font-size:12px;line-height:20px"><strong style="color:${EMAIL_COLORS.dark}">${copy.userActionNeeded ? "Your next step" : "What we’ll do next"}</strong><br>${escapeHtml(copy.nextStep)}</div>` : ""}
      </div>
      ${bookingLink || phoneLink ? `<div style="margin-top:16px">${bookingLink}${phoneLink}</div>` : ""}
      ${courseGuideLink}
    </td></tr>
  </table>`;
}

function renderCoursePhotoHeader(input: {
  badge: string;
  badgeColor: string;
  courseName: string;
  courseAddress?: string;
  rank: number;
  subline?: string;
  assetBaseUrl?: string;
  mode?: "SIMULATOR";
}) {
  const assetUrl = getCourseAssetUrl(input.rank, input.assetBaseUrl, input.mode);
  const location = formatCompactCourseLocation(input.courseAddress);
  const locationCell = location
    ? `<td class="course-location" align="right" style="color:#e2ece5;font-family:Inter,Arial,sans-serif;font-size:11px;line-height:17px;white-space:nowrap">&#128205; ${escapeHtml(location)}</td>`
    : "";

  return `
    <tr>
      <td background="${escapeHtml(assetUrl)}" bgcolor="${EMAIL_COLORS.dark}" style="background-color:${EMAIL_COLORS.dark};background-image:linear-gradient(0deg,rgba(10,29,20,.85),rgba(10,29,20,.1)),url('${escapeHtml(assetUrl)}');background-position:center;background-repeat:no-repeat;background-size:cover;height:132px">
        ${assetUrl ? `<!--[if gte mso 9]>
        <v:rect xmlns:v="urn:schemas-microsoft-com:vml" fill="true" stroke="false" style="width:614px;height:132px;">
          <v:fill type="frame" src="${escapeHtml(assetUrl)}" color="${EMAIL_COLORS.dark}" />
          <v:textbox inset="0,0,0,0">
        <![endif]-->` : ""}
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="height:132px">
          <tr>
            <td style="padding:22px 20px;vertical-align:bottom">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td class="course-title" style="vertical-align:top">
                    <span style="background:#153c2d;border-radius:5px;color:#d7f1df;display:inline-block;font-family:Inter,Arial,sans-serif;font-size:11px;font-weight:800;letter-spacing:.4px;line-height:16px;margin:0 0 12px;padding:5px 9px">${input.badge}</span>
                    <p style="color:#ffffff;font-family:Inter,Arial,sans-serif;font-size:23px;font-weight:800;line-height:28px;margin:0;overflow-wrap:anywhere">${escapeHtml(input.courseName)}</p>
                    ${input.subline ? `<p style="color:#e2ece5;font-family:Inter,Arial,sans-serif;font-size:12px;line-height:18px;margin:2px 0 0">${input.subline}</p>` : ""}
                  </td>
                  ${locationCell}
                </tr>
              </table>
            </td>
          </tr>
        </table>
        ${assetUrl ? `<!--[if gte mso 9]>
          </v:textbox>
        </v:rect>
        <![endif]-->` : ""}
      </td>
    </tr>
  `;
}

function normalizeAvailabilityTimes<T extends CustomerEmailAvailabilityTime>(
  times: T[],
  timeZone: string,
  mode?: "SIMULATOR",
  durationMinutes?: number | null
): Array<T & { startsAtDate: Date; endsAtDate?: Date }> {
  return times
    .map((time) => {
      const startsAtDate = time.startsAt instanceof Date
        ? time.startsAt
        : zonedDateTimeToDate(time.startsAt, timeZone);
      const endsAtDate = mode === "SIMULATOR"
        ? time.endsAt == null
          ? new Date(startsAtDate.getTime() + getSimulatorDurationMinutes(durationMinutes) * 60_000)
          : time.endsAt instanceof Date ? time.endsAt : zonedDateTimeToDate(time.endsAt, timeZone)
        : undefined;
      return { ...time, startsAtDate, ...(mode === "SIMULATOR" ? { endsAtDate } : {}) };
    })
    .filter((time) => !Number.isNaN(time.startsAtDate.getTime()) && (mode !== "SIMULATOR" ||
      (time.endsAtDate !== undefined && time.endsAtDate.getTime() > time.startsAtDate.getTime())))
    .sort((left, right) => left.startsAtDate.getTime() - right.startsAtDate.getTime());
}

function selectVisibleAvailabilityTimes<
  T extends CustomerEmailAvailabilityTime & { startsAtDate: Date }
>(times: T[]) {
  return [...times]
    .sort(
      (left, right) =>
        Number(right.isNew === true) - Number(left.isNew === true) ||
        left.startsAtDate.getTime() - right.startsAtDate.getTime()
    )
    .slice(0, MAX_EMAIL_AVAILABILITY_PILLS_PER_COURSE)
    .sort((left, right) => left.startsAtDate.getTime() - right.startsAtDate.getTime());
}

function chunkAvailabilityTimes<
  T extends CustomerEmailAvailabilityTime & { startsAtDate: Date }
>(times: T[], columns = 4) {
  const rows: T[][] = [];
  for (let index = 0; index < times.length; index += columns) {
    rows.push(times.slice(index, index + columns));
  }
  return rows;
}

export function getRenderedAvailabilityTimes<
  T extends CustomerEmailAvailabilityTime
>(times: T[], timeZone?: string) {
  const normalizedTimeZone = normalizeTimeZone(timeZone, DEFAULT_TIME_ZONE);
  return selectVisibleAvailabilityTimes(
    normalizeAvailabilityTimes(times, normalizedTimeZone)
  );
}

function formatAvailabilityTime(
  startsAt: Date,
  timeZone: string,
  includeWeekday = false
) {
  return startsAt.toLocaleString("en-US", {
    ...(includeWeekday ? { weekday: "short" as const } : {}),
    hour: "numeric",
    minute: "2-digit",
    timeZone
  });
}

function getSimulatorDurationMinutes(durationMinutes?: number | null) {
  return durationMinutes != null && Number.isFinite(durationMinutes) && durationMinutes > 0
    ? durationMinutes : 60;
}

function formatAvailabilityTimeRange(startsAt: Date, endsAt: Date, timeZone: string, includeWeekday = false) {
  const dayChanges = startsAt.toLocaleDateString("en-US", { timeZone }) !== endsAt.toLocaleDateString("en-US", { timeZone });
  const zoneLabel = (date: Date) => new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" })
    .formatToParts(date).find((part) => part.type === "timeZoneName")?.value ?? timeZone;
  const startZone = zoneLabel(startsAt);
  const endZone = zoneLabel(endsAt);
  const start = formatAvailabilityTime(startsAt, timeZone, includeWeekday || dayChanges);
  const end = formatAvailabilityTime(endsAt, timeZone, dayChanges);
  return `${start}${startZone !== endZone ? ` ${startZone}` : ""} – ${end} ${endZone}`;
}

function formatCheckedAt(value: Date, timeZone?: string) {
  const normalizedTimeZone = normalizeTimeZone(timeZone, DEFAULT_TIME_ZONE);
  const date = value.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: normalizedTimeZone
  });
  const time = value.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: normalizedTimeZone,
    timeZoneName: "short"
  });
  return `${date} at ${time}`;
}

function formatSearchDate(value: string) {
  return new Date(`${value}T12:00:00.000Z`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC"
  });
}

function formatClockTime(value: string) {
  if (value === "24:00") return "Midnight";
  const [hours = 0, minutes = 0] = value.split(":").map(Number);
  const suffix = hours >= 12 ? "PM" : "AM";
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

function getCourseAssetUrl(rank: number, assetBaseUrl?: string, mode?: "SIMULATOR") {
  const assetPath = mode === "SIMULATOR" ? "/images/indoor-golf-simulator-hero.webp" : `/email/course-card-${rank % 2 === 0 ? 2 : 1}.png`;
  if (assetBaseUrl === "") {
    return assetPath;
  }
  if (assetBaseUrl) {
    return new URL(assetPath, assetBaseUrl).toString();
  }
  return absoluteUrl(assetPath);
}

function formatPriceRange(prices: number[]) {
  if (prices.length === 0) {
    return null;
  }
  const minimum = Math.min(...prices);
  const maximum = Math.max(...prices);
  return minimum === maximum
    ? formatPrice(minimum)
    : `${formatPrice(minimum)}&ndash;${formatPrice(maximum)}`;
}

function formatPrice(priceCents: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: priceCents % 100 === 0 ? 0 : 2
  }).format(priceCents / 100);
}

function formatTelephoneHref(phone: string) {
  const normalized = phone.trim().replace(/(?!^\+)[^\d]/g, "");
  return normalized ? `tel:${normalized}` : "";
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return character;
    }
  });
}
