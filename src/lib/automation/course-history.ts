import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSafeCustomerBookingUrl } from "@/lib/email/customer-booking-url";
import { isValidTimeZone } from "@/lib/timezones";
import { minute, observations, samplingDates, updateOpenings } from "@/lib/course-profiles/sampling";
import { fetchCourseTeeSheet } from "./course-provider-read";
import { classifyProviderFailure, resolveProviderCapability } from "./provider-capabilities";
import { tryBackgroundProviderRead } from "./provider-request-lease";

const day = 1440 * minute;
const eligible = {
  isPublic: true, automationEligibility: "ALLOWED", bookingAccessMode: "PUBLIC_SIGNED_OUT",
  bookingMethod: "PUBLIC_ONLINE", monitoringMode: { in: ["AUTOMATIC", "SERVER_ONLY"] },
  monitoringStatus: { state: "HEALTHY", revalidationRequestedAt: null },
  preferences: { none: { teeSearch: {
    status: "ACTIVE", checkStatus: { in: ["QUEUED", "CHECKING"] }
  } } }
} satisfies Prisma.CourseWhereInput;

const fields = {
  id: true, name: true, website: true, detectedBookingUrl: true, providerFamilyKey: true,
  detectedPlatform: true, bookingMetadata: true, bookingWindowEvidenceUrl: true,
  timeZone: true, bookingWindowDaysAhead: true, bookingReleaseTimeLocal: true,
  observedInventoryHorizonDaysAhead: true, observedInventoryHorizonConfidence: true,
  observedInventoryHorizonSampleCount: true, updatedAt: true,
  monitoringStatus: { select: { revision: true } }
} satisfies Prisma.CourseSelect;

type Candidate = Prisma.CourseGetPayload<{ select: typeof fields }>;
type Task = { course: Candidate; family: string; date: string; interval: number; due: number };

function sourceHash(course: Candidate, family: string) {
  return createHash("sha256").update(JSON.stringify([
    "outdoor-pair-v1", family, course.detectedBookingUrl, course.bookingMetadata, course.timeZone
  ])).digest("hex");
}

async function plan(now: Date) {
  const courses = await prisma.course.findMany({
    where: eligible, orderBy: { id: "asc" },
    select: { ...fields, availabilityDays: {
      where: { playDate: { gte: new Date(+now - 2 * day) } },
      select: { playDate: true, nextCheckAt: true, lastAttemptAt: true, outcome: true }
    } }
  });
  const tasks: Task[] = [];
  for (const course of courses) {
    const capability = resolveProviderCapability(course);
    if (!capability.isRunnable || !isValidTimeZone(course.timeZone) ||
        !getSafeCustomerBookingUrl(course.detectedBookingUrl)) continue;
    const family = capability.providerFamilyKey;
    let next: Task | undefined;
    for (const { date, interval } of samplingDates(course, now)) {
      const prior = course.availabilityDays.find(d => d.playDate.toISOString().startsWith(date));
      // Shorten ordinary intervals as play approaches. Never shorten error backoff.
      const due = !prior ? Date.parse(date) - 15 * day :
        prior.outcome === "CHECKED" ? Math.min(+prior.nextCheckAt, +prior.lastAttemptAt + interval * minute)
          : +prior.nextCheckAt;
      if (due <= +now && (!next || due < next.due)) next = { course, family, interval, date, due };
    }
    if (next) tasks.push(next);
  }
  return tasks.sort((a, b) => a.due - b.due);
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
      where: { providerFamily: family, cooldownUntil: { gt: now } }, select: { courseId: true }
    })
  ]);
  if (cooling) return "cooling";
  if (!fresh || (prior && prior.nextCheckAt > now &&
      (prior.outcome !== "CHECKED" || +prior.lastAttemptAt + interval * minute > +now))) return "skipped";
  const hash = sourceHash(course, family);
  const previous = prior?.sourceHash === hash ? prior : null;
  const state = {
    providerFamily: family, sourceHash: hash, lastAttemptAt: now,
    nextCheckAt: new Date(+now + interval * minute), cooldownUntil: null as Date | null,
    outcome: "CHECKED", failures: 0, successfulReads: previous?.successfulReads ?? 0,
    observations: observations.parse(previous?.observations ?? [])
  };
  try {
    // Supplying the callback prevents the normal dispatcher from editing facility
    // membership. This reader writes only its own independent history.
    const result = await fetchCourseTeeSheet(course, key.playDate, 2, false, {
      onSharedFacilityDetected: () => undefined
    });
    if (result.reservationsPaused || result.targetDateStatus !== "OPEN") {
      state.outcome = result.reservationsPaused ? "PAUSED" : "NOT_OPEN";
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
  // Recheck eligibility and reject a changed source or a newer writer after I/O.
  const saved = await prisma.$transaction(async tx => {
    if (!await tx.course.findFirst({ where, select: { id: true } })) return false;
    const write = prior
      ? await tx.courseAvailabilityDay.updateMany({
          where: { ...key, lastAttemptAt: prior.lastAttemptAt }, data: state
        })
      : await tx.courseAvailabilityDay.createMany({ data: [{ ...key, ...state }], skipDuplicates: true });
    return write.count === 1;
  });
  if (!saved) return "skipped";
  if (state.cooldownUntil) return "cooling";
  if (state.failures) return "failed";
  return state.outcome === "CHECKED" ? "checked" : "closed";
}

export async function collectCourseHistory() {
  const started = Date.now();
  const now = new Date(started);
  const tasks = await plan(now);
  const stats = { due: tasks.length, checked: 0, closed: 0, skipped: 0, failed: 0, cooling: 0 };
  const busy = new Set<string>();
  let attempts = 0;
  for (const task of tasks) {
    if (Date.now() - started > 45_000 || attempts >= 48) break;
    if (busy.has(task.family)) { stats.skipped++; continue; }
    attempts++;
    try {
      const read = await tryBackgroundProviderRead(task.family, () => sample(task, new Date()));
      if (!read.acquired || read.value === "cooling") busy.add(task.family);
      stats[read.acquired ? read.value : "skipped"]++;
    } catch {
      stats.failed++;
    }
  }
  if (now.getUTCMinutes() === 0) {
    await prisma.courseAvailabilityDay.deleteMany({ where: { playDate: { lt: new Date(started - 182 * day) } } });
  }
  return stats;
}
