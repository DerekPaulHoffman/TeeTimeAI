import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSafeCustomerBookingUrl } from "@/lib/email/customer-booking-url";
import { isValidTimeZone } from "@/lib/timezones";
import { minute, observations, samplingDates, updateOpenings } from "@/lib/course-profiles/sampling";
import { fetchCourseTeeSheet } from "./course-provider-read";
import { classifyProviderFailure, resolveProviderCapability } from "./provider-capabilities";
import { tryBackgroundProviderRead } from "./provider-request-lease";
import { historyCooldown, historyEligible as eligible, queueHistoryRead } from "./course-history-reader";
import { getLocalReaderCourseKey } from "@/lib/local-reader/course-key";
import { fetchSavedTeesnapHistory, isTeesnapMetadata } from "@/lib/adapters/teesnap";
import { ReservationsPausedError } from "@/lib/adapters/fetch-with-timeout";
import { fetchQuick18TeeSheet, isQuick18Metadata } from "@/lib/adapters/quick18";

const day = 1440 * minute;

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
type Task = { course: Candidate; family: string; date: string; interval: number; due: number; reader: boolean };

function sourceHash(course: Candidate, family: string, reader = false) {
  return createHash("sha256").update(JSON.stringify([
    reader ? "rendered-pair-v1" : "outdoor-pair-v1", family, course.detectedBookingUrl, course.bookingMetadata, course.timeZone
  ])).digest("hex");
}

async function plan(now: Date) {
  const courses = await prisma.course.findMany({
    where: eligible, orderBy: { id: "asc" },
    select: { ...fields, availabilityDays: {
      where: { playDate: { gte: new Date(+now - 2 * day) } },
      select: { playDate: true, nextCheckAt: true, lastAttemptAt: true, outcome: true, sourceHash: true, cooldownUntil: true }
    } }
  });
  const tasks: Task[] = [];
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
    for (const { date, interval } of samplingDates(course, now)) {
      const prior = course.availabilityDays.find(d => d.playDate.toISOString().startsWith(date));
      // Shorten ordinary intervals as play approaches. Never shorten error backoff.
      const due = !prior ? Date.parse(date) - 15 * day :
        prior.outcome === "CHECKED" ? Math.min(+prior.nextCheckAt, +prior.lastAttemptAt + interval * minute)
          : +prior.nextCheckAt;
      if (due <= +now && (!next || due < next.due)) next = { course, family, interval, date, due, reader };
    }
    if (next) tasks.push(next);
  }
  return tasks.sort((a, b) => Number(b.reader) - Number(a.reader) || a.due - b.due);
}

async function sample(task: Task, now: Date) {
  const { course, family, date, interval } = task;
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
  if (!fresh || (prior && prior.nextCheckAt > now &&
      (prior.outcome !== "CHECKED" || +prior.lastAttemptAt + interval * minute > +now))) return "skipped";
  const hash = sourceHash(course, family, task.reader);
  const previous = prior?.sourceHash === hash ? prior : null;
  const state = {
    providerFamily: family, sourceHash: hash, lastAttemptAt: now,
    nextCheckAt: new Date(+now + interval * minute), cooldownUntil: null as Date | null,
    outcome: "CHECKED", failures: 0, successfulReads: previous?.successfulReads ?? 0,
    observations: observations.parse(previous?.observations ?? [])
  };
  if (task.reader) {
    state.outcome = "READER_PENDING";
    state.nextCheckAt = new Date(+now + 6 * minute);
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

export async function collectCourseHistory() {
  const started = Date.now();
  const now = new Date(started);
  // The browser job expires after five minutes. Never count a late or
  // unclaimed job as a public observation, even if the reader is offline.
  await prisma.courseAvailabilityDay.updateMany({
    where: { playDate: { gte: new Date(started - 2 * day) }, outcome: "READER_PENDING", nextCheckAt: { lte: now } },
    data: { outcome: "READER_TIMEOUT", failures: { increment: 1 }, nextCheckAt: new Date(started + 30 * minute) }
  });
  const tasks = await plan(now);
  const stats = { due: tasks.length, checked: 0, closed: 0, skipped: 0, failed: 0, cooling: 0, queued: 0 };
  const busy = new Set<string>();
  const readerFamilies = new Set<string>();
  let attempts = 0;
  for (const task of tasks) {
    if (Date.now() - started > 45_000 || attempts >= 48) break;
    if (busy.has(task.family) || task.reader && readerFamilies.has(task.family)) { stats.skipped++; continue; }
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
