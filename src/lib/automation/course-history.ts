import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSafeCustomerBookingUrl } from "@/lib/email/customer-booking-url";
import { isValidTimeZone } from "@/lib/timezones";
import { isSimulatorModeEnabled } from "@/lib/simulators/config";
import { calendarMaxAge } from "@/lib/simulators/browser-calendar";
import { minute, observations, samplingDates, updateOpenings } from "@/lib/course-profiles/sampling";
import { fetchCourseTeeSheet } from "./course-provider-read";
import { classifyProviderFailure, resolveProviderCapability } from "./provider-capabilities";
import { tryBackgroundProviderRead } from "./provider-request-lease";
import { HISTORY_LEASE_MS } from "./course-history-lease";
import { historyCooldown, historyEligible as eligible, historyReaderDeadline, historyTimeoutDelay, matchesExpiredHistoryAttempt, queueHistoryRead } from "./course-history-reader";
import { getLocalReaderCourseKey } from "@/lib/local-reader/course-key";
import { localReaderCapabilitiesSchema, readerSupportsCapability } from "@/lib/local-reader/capabilities";
import { fetchSavedTeesnapHistory, isTeesnapMetadata } from "@/lib/adapters/teesnap";
import { ReservationsPausedError } from "@/lib/adapters/fetch-with-timeout";
import { fetchQuick18TeeSheet, isQuick18Metadata } from "@/lib/adapters/quick18";

const day = 1440 * minute;
// Both paths use the same background slot. Leave a full 30s Chrome poll
// plus 10s of slack before the next minutely collector when a job is waiting.
const directTurnWithReaderMs = 20_000;
const expiredHistoryFields = {
  purpose: true, teeSearchId: true, players: true, courseId: true, targetDate: true,
  jobExpiresAt: true, status: true, sourceContext: true,
} satisfies Prisma.LocalReaderJobSelect;

const fields = {
  id: true, name: true, website: true, detectedBookingUrl: true, providerFamilyKey: true,
  monitoringMode: true, address: true, activeAccessRecipeId: true,
  detectedPlatform: true, bookingMetadata: true, bookingWindowEvidenceUrl: true,
  timeZone: true, bookingWindowDaysAhead: true, bookingReleaseTimeLocal: true,
  observedInventoryHorizonDaysAhead: true, observedInventoryHorizonConfidence: true,
  observedInventoryHorizonSampleCount: true, updatedAt: true,
  monitoringStatus: { select: { revision: true } }
} satisfies Prisma.CourseSelect;

type Candidate = Prisma.CourseGetPayload<{ select: typeof fields }>;
type Task = { course: Candidate; family: string; date: string; interval: number; due: number; reader: boolean; retry: boolean };

function sourceHash(course: Candidate, family: string, reader = false) {
  return createHash("sha256").update(JSON.stringify([
    reader ? "rendered-pair-v1" : "outdoor-pair-v1", family, course.detectedBookingUrl, course.bookingMetadata, course.timeZone
  ])).digest("hex");
}

// A calendar's public advance limit is not a provider cooldown. A replacement
// source can be checked immediately. Other failures keep their existing backoff.
function outdatedWindow(row: { outcome: string; providerFamily: string; sourceHash: string }, hash: string) {
  return row.providerFamily === "CHRONOGOLF" && row.outcome === "NOT_OPEN" && row.sourceHash !== hash;
}

async function plan(now: Date) {
  const courses = await prisma.course.findMany({
    where: eligible, orderBy: { id: "asc" },
    select: { ...fields, availabilityDays: {
      where: { playDate: { gte: new Date(+now - 2 * day) } },
      select: { courseId: true, providerFamily: true, playDate: true, nextCheckAt: true, lastAttemptAt: true,
        outcome: true, failures: true, sourceHash: true, cooldownUntil: true }
    } }
  });
  const retryCourses = courses.filter(course => course.availabilityDays.some(row =>
    row.outcome === "READER_TIMEOUT" && row.failures === 1 && row.nextCheckAt <= now));
  const expiredJobs = retryCourses.length ? await prisma.localReaderJob.findMany({
    where: { purpose: "COURSE_HISTORY", teeSearchId: null, players: 2,
      courseId: { in: retryCourses.map(course => course.id) }, jobExpiresAt: { lte: now, gte: new Date(+now - 2 * day) },
      status: { in: ["PENDING", "LEASED", "EXPIRED"] } },
    orderBy: [{ jobExpiresAt: "desc" }, { id: "asc" }], take: 200,
    select: expiredHistoryFields,
  }) : [];
  const tasks: (Task & { courseDue: number })[] = [];
  for (const course of courses) {
    const capability = resolveProviderCapability(course);
    if (!capability.isRunnable || !isValidTimeZone(course.timeZone) ||
        !getSafeCustomerBookingUrl(course.detectedBookingUrl)) continue;
    const family = capability.providerFamilyKey;
    const renderedSource = sourceHash(course, family, true);
    const directSource = sourceHash(course, family);
    const reader = course.monitoringMode === "AUTOMATIC" &&
      (family === "CHRONOGOLF" || (family === "TEEITUP" &&
        getLocalReaderCourseKey(course.detectedBookingUrl)?.startsWith("teeitup:") === true && course.availabilityDays.some(row =>
        row.sourceHash === renderedSource ||
        row.outcome === "NOT_FOUND" && row.sourceHash === directSource)));
    if (reader && course.availabilityDays.some(d => d.cooldownUntil && d.cooldownUntil > now)) continue;
    let next: Task | undefined;
    let courseDue = Infinity;
    for (const { date, interval } of samplingDates(course, now)) {
      const prior = course.availabilityDays.find(d => d.playDate.toISOString().startsWith(date));
      // Shorten ordinary intervals as play approaches. Never shorten error backoff.
      const due = !prior || outdatedWindow(prior, reader ? renderedSource : directSource) ? Date.parse(date) - 15 * day :
        prior.outcome === "CHECKED" ? Math.min(+prior.nextCheckAt, +prior.lastAttemptAt + interval * minute)
          : +prior.nextCheckAt;
      if (!(due <= +now)) continue;
      // A retry chooses what to read when this course gets a turn. It must
      // not move a course with older pending dates to the back of the queue.
      courseDue = Math.min(courseDue, due);
      const retry = reader && prior?.outcome === "READER_TIMEOUT" && prior.failures === 1 &&
        prior.sourceHash === renderedSource && expiredJobs.some(job => matchesExpiredHistoryAttempt(job, prior, now));
      if (!next || Number(retry) > Number(next.retry) || retry === next.retry && due < next.due) {
        next = { course, family, interval, date, due, reader, retry };
      }
    }
    if (next) tasks.push({ ...next, courseDue });
  }
  return tasks.sort((a, b) => Number(b.reader) - Number(a.reader) || a.courseDue - b.courseDue || a.due - b.due);
}

async function sample(task: Task, now: Date) {
  const { course, family, date, interval } = task;
  if (task.reader && !samplingDates(course, now).some(sample => sample.date === date)) return "skipped";
  const key = { courseId: course.id, playDate: new Date(date) };
  const where = { ...eligible, id: course.id, updatedAt: course.updatedAt,
    monitoringStatus: { ...eligible.monitoringStatus, revision: course.monitoringStatus!.revision } };
  const [fresh, prior, cooling] = await Promise.all([
    prisma.course.findFirst({ where, select: { id: true } }),
    prisma.courseAvailabilityDay.findUnique({ where: { courseId_playDate: key } }),
    prisma.courseAvailabilityDay.findFirst({
      where: historyCooldown(family, course.id, now, task.reader), select: { courseId: true }
    })
  ]);
  if (cooling) return "cooling";
  const hash = sourceHash(course, family, task.reader);
  if (!fresh || (prior && prior.nextCheckAt > now && !outdatedWindow(prior, hash) &&
      (prior.outcome !== "CHECKED" || +prior.lastAttemptAt + interval * minute > +now))) return "skipped";
  const previous = prior?.sourceHash === hash ? prior : null;
  const state = {
    providerFamily: family, sourceHash: hash, lastAttemptAt: now,
    nextCheckAt: new Date(+now + interval * minute), cooldownUntil: null as Date | null,
    outcome: "CHECKED", failures: 0, successfulReads: previous?.successfulReads ?? 0,
    observations: observations.parse(previous?.observations ?? [])
  };
  if (task.reader) {
    state.outcome = "READER_PENDING";
    state.failures = previous?.failures ?? 0;
    state.nextCheckAt = new Date(+historyReaderDeadline(now, date, course.timeZone) + minute);
  } else try {
    // Supplying the callback prevents the normal dispatcher from editing facility
    // membership. This reader writes only its own independent history.
    const result = family === "TEESNAP" && isTeesnapMetadata(course.bookingMetadata)
      ? await fetchSavedTeesnapHistory({
          courseId: course.id, address: course.address, timeZone: course.timeZone,
          date: key.playDate, players: 2, metadata: course.bookingMetadata
        })
      : family === "QUICK18" && isQuick18Metadata(course.bookingMetadata)
      ? await fetchQuick18TeeSheet({ courseId: course.id, date: key.playDate, players: 2,
          metadata: course.bookingMetadata, historyCourseName: course.name })
      : await fetchCourseTeeSheet(course, key.playDate, 2, false, {
          onSharedFacilityDetected: () => undefined
        });
    const paused = "reservationsPaused" in result && result.reservationsPaused;
    if (paused || result.targetDateStatus !== "OPEN") {
      state.outcome = paused ? "PAUSED" : "NOT_OPEN";
      state.nextCheckAt = new Date(+now + 6 * 60 * minute);
    } else {
      if (result.slots.some(slot => !getSafeCustomerBookingUrl(slot.bookingUrl))) {
        throw new Error("Invalid public booking link");
      }
      state.observations = updateOpenings(state.observations, result.slots, {
        courseId: course.id, family, date, timeZone: course.timeZone, now
      });
      state.successfulReads++;
    }
  } catch (error) {
    if (error instanceof ReservationsPausedError) {
      state.outcome = "PAUSED";
      state.nextCheckAt = new Date(+now + 6 * 60 * minute);
    } else {
      const failure = classifyProviderFailure({ error, now });
      state.outcome = failure.failureClass;
      state.failures = (previous?.failures ?? 0) + 1;
      const retry = Math.max(30 * minute * 2 ** Math.min(5, state.failures - 1),
        (failure.retryAfterSeconds ?? 0) * 1000);
      if (["RATE_LIMIT", "AUTH", "CHALLENGE"].includes(state.outcome)) {
        state.cooldownUntil = new Date(+now + Math.max(retry, 60 * minute));
      }
      state.nextCheckAt = state.cooldownUntil ?? new Date(+now + retry);
    }
  }
  // Recheck eligibility and reject a changed source or a newer writer after I/O.
  const saved = await prisma.$transaction(async tx => {
    if (!await tx.course.findFirst({ where, select: { id: true } })) return false;
    if (task.reader) {
      const queued = await queueHistoryRead(tx, course, family, date, hash, interval, now);
      if (queued !== true) return queued;
    }
    const write = prior
      ? await tx.courseAvailabilityDay.updateMany({
          where: { ...key, lastAttemptAt: prior.lastAttemptAt }, data: state
        })
      : await tx.courseAvailabilityDay.createMany({ data: [{ ...key, ...state }], skipDuplicates: true });
    if (task.reader && !write.count) throw new Error("Superseded course history read");
    return write.count === 1;
  });
  if (saved === "busy") return "readerBusy";
  if (!saved) return "skipped";
  if (task.reader) return "queued";
  if (state.cooldownUntil) return "cooling";
  if (state.failures) return "failed";
  return state.outcome === "CHECKED" ? "checked" : "closed";
}

// The last calendar in a group can occupy the start of every usable tick.
// Wait outside all leases and check only that refresh before waiting again.
// Keep the 15s calendar head start clear of the last possible pause.
async function allowCalendarToFinish(started: number) {
  const checkpoints = [8_000, 13_000, 18_000];
  const now = new Date();
  if (!isSimulatorModeEnabled() || +now >= started + checkpoints[0]) return;
  const upcoming = await prisma.simulatorCalendar.findMany({
    where: {
      failure: null, observedAt: { gt: new Date(+now - calendarMaxAge), lte: now },
      OR: [
        { leaseStartedAt: { gt: new Date(+now - 12_000), lte: now }, leaseExpiresAt: { gt: now } },
        { nextCheckAt: { lte: new Date(started + 33_000) } },
      ],
    },
    select: { offeringId: true, nextCheckAt: true, leaseStartedAt: true, leaseExpiresAt: true }, take: 2,
  });
  if (upcoming.length !== 1) return;
  const calendar = upcoming[0];
  let owner = calendar.leaseStartedAt;
  let expires = calendar.leaseExpiresAt;
  if (!owner || !expires) {
    if (owner || expires || !(+calendar.nextCheckAt >= started - 2_000 && +calendar.nextCheckAt <= started + 6_000)) return;
  } else if (+expires <= +now || +owner <= +now - 12_000 || +owner > +now) return;
  for (const offset of checkpoints) {
    const pause = Math.min(started + offset, expires?.getTime() ?? Infinity) - Date.now();
    if (pause > 0) await new Promise(resolve => setTimeout(resolve, pause));
    if (offset === checkpoints.at(-1) || (expires && +expires <= Date.now())) return;
    const active = await prisma.simulatorCalendar.findUnique({
      where: { offeringId: calendar.offeringId },
      select: { leaseStartedAt: true, leaseExpiresAt: true },
    });
    if (!active?.leaseStartedAt || !active.leaseExpiresAt || +active.leaseExpiresAt <= Date.now() ||
        +active.leaseStartedAt > Date.now() || (owner ? +active.leaseStartedAt !== +owner : active.leaseStartedAt < now)) return;
    owner = active.leaseStartedAt;
    expires = active.leaseExpiresAt;
  }
}

// Calendar refreshes can occupy both polls after the normal 20s handoff.
// Leave room for one earlier poll if a compatible reader has missed a full
// tick. Its heartbeat predicts timing only. All callers still claim normally.
async function allowWaitingReaderPoll(started: number) {
  const handoff = started + directTurnWithReaderMs;
  const now = Date.now();
  if (!isSimulatorModeEnabled() || now >= handoff) return;
  const jobs = await prisma.localReaderJob.findMany({
    where: { purpose: "COURSE_HISTORY", teeSearchId: null, status: "PENDING", players: 2,
      createdAt: { lte: new Date(now - minute) }, jobExpiresAt: { gt: new Date(now + HISTORY_LEASE_MS) } },
    orderBy: { jobExpiresAt: "asc" }, take: 8,
    select: { requiredCapabilityKey: true, requiredParserVersion: true, jobExpiresAt: true },
  });
  if (!jobs.length) return;
  const pollMs = 30_000;
  const agents = await prisma.localReaderAgent.findMany({
    where: { lastSeenAt: { gte: new Date(now - pollMs), lte: new Date(now) } },
    orderBy: { lastSeenAt: "desc" }, take: 20, select: { lastSeenAt: true, capabilities: true },
  });
  let resume = Infinity;
  for (const agent of agents) {
    const poll = +agent.lastSeenAt + pollMs;
    if (poll >= handoff) continue;
    const parsed = localReaderCapabilitiesSchema.safeParse(agent.capabilities);
    if (parsed.success && jobs.some(job => +job.jobExpiresAt > poll + HISTORY_LEASE_MS &&
      readerSupportsCapability(parsed.data, job.requiredCapabilityKey, job.requiredParserVersion))) {
      resume = Math.min(resume, poll + 2_000);
    }
  }
  if (resume === Infinity) return;
  const wait = Math.min(resume, handoff) - Date.now();
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
}

export async function collectCourseHistory() {
  const started = Date.now();
  const now = new Date(started);
  // Reconcile one minute after the stored deadline. Never count a late or
  // unclaimed job as a public observation, even if the reader is offline.
  const pending = await prisma.courseAvailabilityDay.findMany({
    where: { playDate: { gte: new Date(started - 2 * day) }, outcome: "READER_PENDING", nextCheckAt: { lte: now } },
    orderBy: [{ nextCheckAt: "asc" }, { courseId: "asc" }], take: 48,
    select: { courseId: true, playDate: true, sourceHash: true, providerFamily: true,
      lastAttemptAt: true, failures: true, nextCheckAt: true },
  });
  const expired = pending.length ? await prisma.localReaderJob.findMany({
    where: { purpose: "COURSE_HISTORY", teeSearchId: null, players: 2,
      status: { in: ["PENDING", "LEASED", "EXPIRED"] }, jobExpiresAt: { lte: now },
      OR: pending.map(row => ({ courseId: row.courseId, targetDate: row.playDate.toISOString().slice(0, 10),
        sourceContext: { path: ["queuedAt"], equals: row.lastAttemptAt.toISOString() } })),
    }, select: expiredHistoryFields, orderBy: [{ jobExpiresAt: "asc" }, { id: "asc" }], take: pending.length,
  }) : [];
  for (const row of pending) {
    if (!expired.some(job => matchesExpiredHistoryAttempt(job, row, now))) continue;
    await prisma.courseAvailabilityDay.updateMany({
      where: { courseId: row.courseId, playDate: row.playDate, sourceHash: row.sourceHash,
        lastAttemptAt: row.lastAttemptAt, outcome: "READER_PENDING", failures: row.failures, nextCheckAt: row.nextCheckAt },
      data: { outcome: "READER_TIMEOUT", failures: { increment: 1 },
        nextCheckAt: new Date(started + historyTimeoutDelay(row.failures + 1)) },
    });
  }
  const tasks = await plan(now);
  if (tasks.length) await allowCalendarToFinish(started);
  const stats = { due: tasks.length, checked: 0, closed: 0, skipped: 0, failed: 0, cooling: 0, queued: 0 };
  const busy = new Set<string>();
  const readerFamilies = new Set<string>();
  let attempts = 0;
  let checkedHandoff = false;
  let startedDirect = false;
  for (const task of tasks) {
    if (Date.now() - started > 45_000 || attempts >= 48) break;
    if (busy.has(task.family) || task.reader && readerFamilies.has(task.family)) { stats.skipped++; continue; }
    if (!task.reader && !startedDirect) {
      startedDirect = true;
      await allowWaitingReaderPoll(started);
      if (Date.now() - started > 45_000) break;
    }
    // The plan puts browser publication first. Check once between direct
    // reads, outside the lease. Include work waiting from a previous tick.
    if (!task.reader && !checkedHandoff && Date.now() - started >= directTurnWithReaderMs) {
      checkedHandoff = true;
      const waiting = await prisma.localReaderJob.findFirst({
        where: { purpose: "COURSE_HISTORY", status: "PENDING", teeSearchId: null,
          jobExpiresAt: { gt: new Date(Date.now() + HISTORY_LEASE_MS) } },
        select: { id: true },
      });
      if (waiting || Date.now() - started > 45_000) break;
    }
    attempts++;
    try {
      const read = await tryBackgroundProviderRead(task.family, () => sample(task, new Date()));
      if (read.acquired && (read.value === "queued" || read.value === "readerBusy")) readerFamilies.add(task.family);
      if (!read.acquired || read.value === "cooling") busy.add(task.family);
      stats[read.acquired && read.value !== "readerBusy" ? read.value : "skipped"]++;
    } catch {
      stats.failed++;
    }
  }
  if (now.getUTCMinutes() === 0) {
    await prisma.localReaderJob.deleteMany({ where: {
      purpose: "COURSE_HISTORY", jobExpiresAt: { lt: new Date(started - day) }
    } });
    await prisma.courseAvailabilityDay.deleteMany({ where: { playDate: { lt: new Date(started - 182 * day) } } });
  }
  return stats;
}
