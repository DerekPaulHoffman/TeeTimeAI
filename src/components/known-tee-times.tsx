"use client";

import { useEffect, useState } from "react";
import { GROUP_SIZE_UNAVAILABLE, ONLINE_BOOKING_PAUSED } from "@/lib/customer-monitoring-status";
import type { KnownTeeTime } from "@/lib/courses/known-tee-times";
import type { CourseAlertSupport } from "@/lib/courses/intelligence";
import { getDashboardCourseAction } from "@/lib/searches/dashboard-course-action";
import { CourseStatusEmoji } from "@/components/course-status-emoji";
import type { CourseCandidate } from "@/lib/places/google";
import { CourseCheckSpinner } from "@/components/course-check-spinner";
import { filterVisibleSimulatorSessions, type PublicSimulatorSession } from "@/lib/simulators/public-sessions";

export type CourseTimeCheck = { status: "LOADING" | "CHECKED" | "FAILED" | "UNAVAILABLE" | "UNSUPPORTED_DURATION" | "UNSUPPORTED_PLAYERS" | "BUSY" | "NOT_OPEN" | "BOOKING_PAUSED"; times: KnownTeeTime[]; sessions?: PublicSimulatorSession[]; facilityCourses?: CourseCandidate[] };
export function useCourseTimeChecks(courseIds: string[], date: string, players: number, revision: number, onFacility?: (id: string, courses: CourseCandidate[]) => void,
  simulator?: { startTime: string; endTime: string; durationMinutes: number | null }) {
  const isSimulator = Boolean(simulator);
  const startTime = simulator?.startTime, endTime = simulator?.endTime, durationMinutes = simulator?.durationMinutes;
  // Check the top of the displayed list first. Keep the two provider workers bounded.
  const ids = [...new Set(courseIds)].slice(0, 60).join(",");
  const key = `${ids}|${date}|${isSimulator ? `${startTime}|${endTime}|${durationMinutes}` : players}|${revision}`;
  const [result, setResult] = useState<{ key: string; courses: Record<string, CourseTimeCheck> } | null>(null);
  useEffect(() => {
    if (!ids || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const controller = new AbortController();
    const pending = ids.split(",");
    const busy: string[] = [];
    const update = (id: string, check: CourseTimeCheck) => {
      if (!controller.signal.aborted) setResult(previous => ({ key, courses: { ...(previous?.key === key ? previous.courses : {}), [id]: check } }));
    };
    async function worker(queue: string[], deferBusy: boolean) {
      while (queue.length && !controller.signal.aborted) {
        const id = queue.shift()!;
        update(id, { status: "LOADING", times: [] });
        try {
          const params = isSimulator
            ? new URLSearchParams({ offeringId: id, date, startTime: startTime!, endTime: endTime!,
              ...(durationMinutes != null ? { durationMinutes: String(durationMinutes) } : {}) })
            : new URLSearchParams({ courseId: id, date, players: String(players) });
          const signal = isSimulator ? controller.signal : AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
          const response = await fetch(`/api/courses/${isSimulator ? "check-sessions" : "check-times"}?${params}`, { signal });
          const data = response.ok ? await response.json() : { status: "FAILED", times: [] };
          // BUSY means this request never acquired the venue or a provider slot.
          // Finish the other cards first. Never replay a completed or failed read.
          if (deferBusy && data.status === "BUSY") {
            busy.push(id);
            continue;
          }
          if (!controller.signal.aborted && Array.isArray(data.facilityCourses)) onFacility?.(id, data.facilityCourses);
          update(id, { status: data.status ?? "FAILED", times: data.times ?? [],
            ...(isSimulator ? { sessions: data.sessions ?? [] } : {}),
            ...(Array.isArray(data.facilityCourses) ? { facilityCourses: data.facilityCourses } : {}),
          });
        } catch { update(id, { status: "FAILED", times: [] }); }
      }
    }
    let retry: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(async () => {
      await Promise.all([worker(pending, isSimulator), worker(pending, isSimulator)]);
      if (busy.length && !controller.signal.aborted) {
        retry = setTimeout(() => { void worker(busy, false); }, 1_000);
      }
    }, 150);
    return () => { clearTimeout(timer); clearTimeout(retry); controller.abort(); };
  }, [ids, date, players, revision, key, onFacility, isSimulator, startTime, endTime, durationMinutes]);
  return result?.key === key ? result.courses : {};
}

export function CourseTimeCheckStatus({ check, alertSupport, simulator = false, alertsReady = false }: {
  check?: CourseTimeCheck; alertSupport?: CourseAlertSupport; simulator?: boolean; alertsReady?: boolean;
}) {
  if (check?.status === "UNAVAILABLE" && alertsReady && !alertSupport) {
    return <p className="course-time-check" role="status">
      {simulator
        ? "Save an alert to check sessions, or see current times on the official site."
        : "See the official site for current tee times."}
    </p>;
  }
  if (simulator) {
    const status = check?.status;
    return <p className={`course-time-check${status === "LOADING" ? " is-loading" : ""}`} role="status" aria-atomic="true">
      {status === "LOADING" ? <CourseCheckSpinner /> : status !== "CHECKED" ? <CourseStatusEmoji emoji={status === "NOT_OPEN" ? "🕒" : !status || status === "BUSY" ? "⏳" : "⚠️"} /> : null}
      <span>{!status ? "Waiting to check sessions…" : status === "LOADING" ? "Checking latest sessions…" :
        status === "CHECKED" ? "Sessions checked just now" : status === "NOT_OPEN" ? "Booking is not open for this date yet." :
          status === "BUSY" ? "Checks are busy. Search again in a moment, or use the official site." :
            status === "UNSUPPORTED_DURATION" ? "No supported session length fits these filters. Change the time window or session length." :
            status === "UNAVAILABLE" ? "Live sessions aren't available here yet. Check the official site." :
              "We couldn't check current sessions. Use the official site."}</span>
    </p>;
  }
  if (!check || check.status === "LOADING") return <p className={`course-time-check${check ? " is-loading" : ""}`} role="status" aria-atomic="true">
    {check ? <CourseCheckSpinner /> : <CourseStatusEmoji emoji="⏳" />}
    <span>{check ? "Checking latest tee times…" : "Waiting to check tee times…"}</span>
  </p>;
  if (check.status === "CHECKED") return <p className="course-time-check">Tee times checked just now</p>;
  if (check.status === "UNSUPPORTED_PLAYERS") return <p className="course-time-check" role="status">
    <span>{GROUP_SIZE_UNAVAILABLE}</span>
  </p>;
  if (check.status === "BOOKING_PAUSED") return <p className="course-time-check" role="status">
    <CourseStatusEmoji emoji="🕒" /><span>{ONLINE_BOOKING_PAUSED}</span>
  </p>;
  if (check.status === "UNAVAILABLE" && alertSupport) {
    const action = getDashboardCourseAction(alertSupport);
    return <div>
      <p className="course-time-check" role="status"><CourseStatusEmoji emoji={action.emoji} /><span>{alertSupport === "PHONE_ONLY" ? "Call the course for tee times." : `${action.label}.`}</span></p>
      <p className="course-time-check-detail">{alertSupport === "PHONE_ONLY" ? "This course does not publish an online tee sheet." : action.detail}</p>
    </div>;
  }
  return <p className="course-time-check" role="status"><CourseStatusEmoji emoji={check.status === "NOT_OPEN" ? "🕒" : check.status === "BUSY" ? "⏳" : "⚠️"} /><span>{check.status === "NOT_OPEN" ? "Booking is not open for this date yet." : check.status === "BUSY" ? "Checks are busy. Search again in a moment, or use the official site." : "We couldn't check current tee times. Use the official site."}</span></p>;
}

function StartTimeList<T extends { startsAt: string }>({ times, timeZone, renderTime, simulator = false }: {
  times: T[];
  timeZone: string;
  renderTime: (time: T, label: string, showLengths: boolean, sharedStart: boolean) => React.ReactNode;
  simulator?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showLengths, setShowLengths] = useState(false);
  const clock = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
  const sorted = [...times].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const starts = [...new Set(sorted.map(time => Date.parse(time.startsAt)))];
  const compact = starts.length > 5;
  const open = !compact || expanded;
  const gaps = starts.slice(1).map((start, i) => start - starts[i]);
  const longest = Math.max(...gaps);
  const gap = gaps.indexOf(longest);
  const localHour = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23" });
  const periods = new Map<string, React.ReactNode[]>();
  if (open) for (const [index, time] of sorted.entries()) {
    const stamp = Date.parse(time.startsAt);
    const hour = Number(localHour.format(stamp));
    const period = !compact ? "" : hour < 12 ? "Morning" : hour < 17 ? "Afternoon" : "Evening";
    const links = periods.get(period) ?? [];
    const sharedStart = sorted[index - 1]?.startsAt === time.startsAt || sorted[index + 1]?.startsAt === time.startsAt;
    links.push(renderTime(time, clock.format(stamp), showLengths, sharedStart));
    periods.set(period, links);
  }
  return <>
    {compact && <div className="start-time-summary">
      <div>
        <strong>{starts.length} available start times</strong>
        <div>First {clock.format(starts[0])} · Last {clock.format(starts[starts.length - 1])}</div>
        {longest >= 1.5 * Math.min(...gaps) && <div>Largest gap {clock.format(starts[gap])} – {clock.format(starts[gap + 1])}</div>}
      </div>
      <button className="more-tee-times" type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "Show fewer times" : "View times"}
      </button>
    </div>}
    {open && simulator && <button className="more-tee-times" type="button" aria-pressed={showLengths}
      onClick={() => setShowLengths(!showLengths)}>{showLengths ? "Hide session lengths" : "Show session lengths"}</button>}
    {Array.from(periods, ([period, links]) => <div key={period}>
      {period && <p><strong>{period}</strong></p>}
      <div className="known-tee-time-list">{links}</div>
    </div>)}
  </>;
}

export function SimulatorSessions({ sessions, timeZone, date, startTime, endTime, durationMinutes }: {
  sessions: PublicSimulatorSession[]; timeZone: string; date: string; startTime: string; endTime: string; durationMinutes: number | null;
}) {
  const visible = filterVisibleSimulatorSessions(sessions, timeZone, date, startTime, endTime, durationMinutes);
  if (!visible.length) return <p className="course-time-check"><CourseStatusEmoji emoji="🔎" /><span>No matching sessions found for this date, time window, and session length.</span></p>;
  const zone = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(new Date(visible[0].startsAt)).find(part => part.type === "timeZoneName")?.value;
  const checked = new Intl.DateTimeFormat("en-US", { timeZone, dateStyle: "medium", timeStyle: "short" });
  const starts = new Map<string, PublicSimulatorSession[]>();
  for (const session of visible) {
    const key = `${session.startsAt}|${session.bookingUrl}`;
    const options = starts.get(key);
    if (options) options.push(session);
    else starts.set(key, [session]);
  }
  return <section className="known-tee-times" aria-label="Available simulator sessions">
    <p><strong>Session start times</strong> · {date} · {zone}</p>
    <StartTimeList key={[date, startTime, endTime, durationMinutes, visible[0].bookingUrl].join("|")}
      timeZone={timeZone} simulator times={Array.from(starts, ([key, options]) => ({ key, options, startsAt: options[0].startsAt }))}
      renderTime={({ key, options }, start, showLengths) => {
        const session = options[0];
        const lengths = options.map(option => (Date.parse(option.endsAt) - Date.parse(option.startsAt)) / 60_000);
        const durations = `${lengths.join(", ")} minutes`;
        const confirmed = Math.min(...options.map(option => Date.parse(option.confirmedAt)));
        return <a key={key} className="known-tee-time simulator-session-time" href={session.bookingUrl} target="_blank" rel="noreferrer"
          aria-label={[start, session.roomName, durations].filter(Boolean).join(", ")}
          title={`${durations}. Last checked ${checked.format(confirmed)}. You book direct on the official site.`}>
          <strong>{start}</strong>
          {session.roomName && <span>{session.roomName}</span>}
          {showLengths && <span>{durations}</span>}
        </a>;
      }} />
    <p>Availability can change. You book direct on the official site.</p>
  </section>;
}

export function useKnownTeeTimes(courseIds: string[], date: string) {
  const ids = [...new Set(courseIds)].sort().slice(0, 60).join(",");
  const key = `${ids}|${date}`;
  const [result, setResult] = useState<{ key: string; courses: Record<string, KnownTeeTime[]> } | null>(null);
  useEffect(() => {
    if (!ids || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ date });
    ids.split(",").forEach((id) => params.append("courseId", id));
    const refresh = () => {
      void fetch(`/api/courses/known-times?${params}`, { signal: controller.signal })
        .then(async (response) => response.ok ? response.json() : { courses: {} })
        .then((data) => { if (!controller.signal.aborted) setResult({ key, courses: data.courses ?? {} }); })
        .catch(() => {});
    };
    const timer = setTimeout(refresh, 150);
    const interval = setInterval(refresh, 60_000);
    return () => { clearTimeout(timer); clearInterval(interval); controller.abort(); };
  }, [ids, date, key]);
  return result?.key === key ? result.courses : {};
}

export function filterVisibleTeeTimes(times: KnownTeeTime[], timeZone: string, startTime: string, endTime: string, players: number) {
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return times.filter(time => time.availableSpots >= players &&
    clock.format(new Date(time.startsAt)) >= startTime && clock.format(new Date(time.startsAt)) <= endTime);
}

export function KnownTeeTimes({ times, timeZone, date, startTime, endTime, players, showEmpty = false, showDetails = false }: {
  times: KnownTeeTime[]; timeZone: string; date: string; startTime: string; endTime: string; players: number;
  showEmpty?: boolean;
  showDetails?: boolean;
}) {
  const group = [date, startTime, endTime, players, times[0]?.bookingUrl].join("|");
  const zone = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(new Date(times[0]?.startsAt ?? `${date}T12:00:00Z`)).find(part => part.type === "timeZoneName")?.value;
  const visible = filterVisibleTeeTimes(times, timeZone, startTime, endTime, players);
  if (!visible.length) return showEmpty ? <p className="course-time-check"><CourseStatusEmoji emoji="🔎" /><span>No matching public tee times found for this date and time window.</span></p> : null;
  return <section className="known-tee-times" aria-label="Previously checked tee times">
    <p><strong><CourseStatusEmoji emoji="⛳" /> {showEmpty ? "Public tee times" : "Previously checked times"}</strong> · {date} · {zone}</p>
    <StartTimeList key={group} times={visible} timeZone={timeZone} renderTime={(time, label, _, sharedStart) => <a
      key={`${time.startsAt}|${time.holes}`} className="known-tee-time" href={time.bookingUrl} target="_blank" rel="noreferrer"
      title={`${time.availableSpots} spots${time.holes ? ` · ${time.holes} holes` : ""}${time.priceCents !== null ? ` · $${(time.priceCents / 100).toFixed(2)}` : ""}. Last checked ${new Intl.DateTimeFormat("en-US", { timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(time.confirmedAt))}. You book direct on the official site.`}
    >
      <strong>{label}{sharedStart && !showDetails && time.holes ? ` · ${time.holes} holes` : ""}</strong>
      {showDetails ? <span className="facility-time-detail">{time.availableSpots} spots{time.holes ? ` · ${time.holes}-hole round` : ""}{time.priceCents !== null ? ` · $${(time.priceCents / 100).toFixed(2)}` : " · Price unavailable"}</span> : null}
    </a>} />
    {visible.some(time => /^https:\/\/(?:www\.)?foreupsoftware\.com\//i.test(time.bookingUrl)) ?
      <p className="booking-handoff">On the official site, choose the public rate if asked. Check the date is <strong>{new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`))}</strong> and select {players} {players === 1 ? "player" : "players"}.</p> : null}
    <p>Availability can change. You book direct on the official site.</p>
  </section>;
}
