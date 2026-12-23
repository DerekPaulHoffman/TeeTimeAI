import {directoryLink,directoryResult,directories} from "../local-reader/outdoor-directory";
import type { Prisma } from "@prisma/client";
import {
  getLocalReaderCourseKey,
  getLocalReaderJobUrl,
} from "@/lib/local-reader/course-key";
import {
  queueLocalReaderCourseVerification,
  getLocalReaderCourseVerification,
} from "@/lib/local-reader/service";
import { buildProviderFailureFingerprint } from "./provider-capabilities";
import { setTimeout as wait } from "node:timers/promises";

export function reviewedRound(
  url: string,
  previous: string | null,
  metadata: Prisma.JsonValue,
) {
  const match =
    /^https:\/\/([a-z0-9-]+\.myvscloud\.com)\/webtrac\/web\/search\.html\?module=GR&secondarycode=([1-9]\d{0,8})&numberofholes=(9|18)$/u.exec(
      url,
    );
  const key = getLocalReaderCourseKey(url);
  if (!match || !key || key !== "webtrac:" + match[1]) return null;
  if (previous || metadata) {
    if (
      !previous ||
      !metadata ||
      typeof metadata !== "object" ||
      Array.isArray(metadata) ||
      metadata.provider !== "WEBTRAC" ||
      metadata.courseCode !== match[2] ||
      metadata.bookingBaseUrl !== previous ||
      previous.replace("?module=gr&", "?module=GR&") !==
        url.split("&numberofholes")[0] ||
      (metadata.roundHoles != null && metadata.roundHoles !== Number(match[3]))
    )
      return null;
  }
  return { key, code: match[2], holes: Number(match[3]) };
}

export async function reviewedCalendars(
  db: Prisma.TransactionClient,
  names: string[],
  since: Date,
) {
  const events = await db.courseMonitoringEvent.findMany({
    where: {
      OR:[{source:"OPERATOR_CLI",audit:{path:["action"],equals:"reviewed_outdoor_calendar"}},
          {source:"COURSE_SUPPORT_RESPONDER",occurredAt:{gt:new Date(Date.now()-3600000)},
           OR:[{audit:{path:["action"],equals:"directory_outdoor_calendar"}},{audit:{path:["action"],equals:"linked_outdoor_calendar"}}]}],
      eventType: "REVALIDATION_REQUESTED",
      occurredAt: { gt: since },

      course: {
        ...(names.length ? { name: { in: names } } : {}),
        isPublic: true,
        activeAccessRecipeId: null,
        monitoringMode: "AUTOMATIC",
        automationReason: "NONE",
        supportIncident: {
          status: "NEEDS_HUMAN",
          humanReviewReason: "AUTOMATION_STALLED",
          activeBatchId: null,
          activeRealSearchCount: 0,
          decisionAt: null,
          resolution: null,
        },
        monitoringStatus: { state: "ENGINEERING_VERIFICATION_NEEDED" },
        preferences: {
          none: { teeSearch: { status: { in: ["ACTIVE", "PAUSED"] } } },
        },
      },
    },
    include: {
      course: {
        include: {
          supportIncident: true,
          monitoringStatus: true,
          offerings: { where: { active: true } },
        },
      },
    },
    orderBy: { occurredAt: "desc" },
    take: 100,
  });
  const seen = new Set<string>();
  const out = [];
  for (const event of events) {
    const c = event.course,
      i = c.supportIncident,
      status = c.monitoringStatus,
      bookingUrl = event.evidenceUrl;
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    const audit = event.audit as Prisma.JsonObject;
    if (
      !i ||
      !status ||
      !bookingUrl ||
      !c.website ||
      event.incidentId !== i.id ||
      audit.cycle !== i.cycle ||
      audit.website !== c.website ||
      audit.name !== c.name ||
      c.offerings.length !== 1 ||
      c.offerings[0].kind !== "OUTDOOR" ||
      c.offerings[0].publicAccessStatus !== "PUBLIC" ||
      c.offerings[0].bookingUrl
    )
      continue;
    if(event.source==="COURSE_SUPPORT_RESPONDER" && audit.action==="linked_outdoor_calendar") {
      if(audit.address!==c.address || c.detectedBookingUrl || c.providerFamilyKey!=="SOURCE_MISSING") continue;
    } else if(event.source==="COURSE_SUPPORT_RESPONDER") {
      if(typeof audit.directoryJob!=="string" || audit.address!==c.address || c.detectedBookingUrl ||
          c.providerFamilyKey!=="SOURCE_MISSING") continue;
      const job=await db.localReaderJob.findFirst({where:{id:audit.directoryJob,status:"COMPLETED",
        deviceId:{not:null},purpose:"OFFICIAL_SOURCE_DISCOVERY",courseKey:"directory:albuquerque",
        bookingUrl:directories.albuquerque,createdAt:{gt:new Date(Date.now()-3600000)}}});
      const parsed=directoryResult.safeParse(job?.result);
      if(!job || !parsed.success || parsed.data.jobId!==job.id || directoryLink(c,parsed.data)!==bookingUrl) continue;
    }
    const round = reviewedRound(
      bookingUrl,
      c.detectedBookingUrl,
      c.bookingMetadata,
    );
    if (
      !round ||
      (await db.automationRun.count({
        where: {
          status: "RUNNING",
          promptVersion: "course-support-course-dispatch-v1",
          audit: { path: ["target", "courseId"], equals: c.id },
        },
      }))
    )
      continue;
    out.push({
      id: c.id,
      c,
      i,
      status,
      bookingUrl,
      ...round,
      eventId: event.id,
      reviewedAt: event.occurredAt,
    });
  }
  return out.reverse();
}
type Candidate = Awaited<ReturnType<typeof reviewedCalendars>>[number];
export async function proveRound(a: Candidate, targetDate: string) {
  const req = {
    courseId: a.id,
    targetDate,
    players: 2,
    bookingUrl: a.bookingUrl,
    notBefore: new Date(),
  };
  const url = getLocalReaderJobUrl(a.key, targetDate, 2, a.bookingUrl);
  const job = await queueLocalReaderCourseVerification(req);
  if (!job || job.bookingUrl !== url) return null;
  for (let n = 0; n < 32; n++) {
    await wait(3000);
    const read = await getLocalReaderCourseVerification(req);
    if (read?.status === "PENDING") continue;
    if (
      read?.status !== "COMPLETED" ||
      read.readerVersion !== "webtrac-rendered-v2" ||
      read.observedAt <= req.notBefore
    )
      return null;
    return { jobId: job.id, url, targetDate, notBefore: req.notBefore };
  }
  return null;
}
export async function bindRound(
  tx: Prisma.TransactionClient,
  original: Candidate,
  proof: NonNullable<Awaited<ReturnType<typeof proveRound>>>,
  since: Date,
) {
  const fresh = (await reviewedCalendars(tx, [original.c.name], since)).find(
    (r) => r.eventId === original.eventId,
  );
  if (
    !fresh ||
    fresh.i.revision !== original.i.revision ||
    fresh.status.revision !== original.status.revision ||
    +fresh.c.updatedAt !== +original.c.updatedAt ||
    fresh.c.offerings[0].id !== original.c.offerings[0].id
  )
    return false;
  const { id, c, i, status, bookingUrl, code, holes } = fresh;
  const now = new Date();
  const job = await tx.localReaderJob.findFirst({
    where: {
      id: proof.jobId,
      courseId: id,
      status: "COMPLETED",
      purpose: "COURSE_VERIFICATION",
      deviceId: { not: null },
      claimedAt: { gte: proof.notBefore },
      bookingUrl: proof.url,
      players: 2,
      targetDate: proof.targetDate,
      resultExpiresAt: { gt: now },
    },
  });
  const result = job?.result as Prisma.JsonObject | null;
  if (
    !job ||
    !result ||
    result.pageUrl !== proof.url ||
    result.readerVersion !== "webtrac-rendered-v2" ||
    !["AVAILABLE", "NO_AVAILABILITY"].includes(String(result.status))
  )
    return false;
  const failureFingerprint = buildProviderFailureFingerprint({
    providerFamilyKey: "WEBTRAC",
    failureClass: "UNKNOWN",
    operation: "AVAILABILITY",
  });
  const prior = (c.bookingMetadata as Prisma.JsonObject | null) ?? {};
  await tx.course.update({
    where: { id, updatedAt: c.updatedAt },
    data: {
      providerFamilyKey: "WEBTRAC",
      detectedPlatform: "CUSTOM",
      bookingMethod: "PUBLIC_ONLINE",
      detectedBookingUrl: bookingUrl,
      bookingAccessMode: "PUBLIC_SIGNED_OUT",
      bookingMetadata: {
        ...prior,
        provider: "WEBTRAC",
        courseCode: code,
        bookingBaseUrl: bookingUrl,
        roundHoles: holes,
      },
      monitoringMode: "LOCAL_READER_ONLY",
      automationEligibility: "NEEDS_REVIEW",
      automationReason: "OTHER",
      intelligenceVerifiedAt: null,
      intelligenceReviewAt: null,
      intelligenceConfidence: null,
    },
  });
  await tx.courseSupportIncident.update({
    where: {
      id: i.id,
      revision: i.revision,
      activeBatchId: null,
      cycle: i.cycle,
    },
    data: {
      status: "AUTO_INVESTIGATING",
      providerFamilyKey: "WEBTRAC",
      platformSnapshot: "CUSTOM",
      bookingUrlSnapshot: bookingUrl,
      kind: "BLOCKED_TOOLING",
      failureFingerprint,
      failureClass: "UNKNOWN",
      cycle: { increment: 1 },
      revision: { increment: 1 },
      engineeringOnly: true,
      attemptCount: 0,
      escalatedAt: null,
      humanReviewReason: null,
      nextReminderAt: null,
      nextAttemptAt: new Date(+now + 1200000),
      escalationDeadlineAt: new Date(+now + 3600000),
      latestMessage:
        "Chrome confirmed the course and round. Waiting for an independent outdoor check.",
      nextAction:
        "Verify the dated course calendar through the normal monitoring workflow.",
    },
  });
  await tx.courseMonitoringStatus.update({
    where: { courseId: id, revision: status.revision },
    data: {
      state: "AUTO_INVESTIGATING",
      stateChangedAt: now,
      nextAutomaticAttemptAt: now,
      revalidationRequestedAt: job.createdAt,
      failureFingerprint,
      revision: { increment: 1 },
    },
  });
  await tx.courseMonitoringEvent.create({
    data: {
      courseId: id,
      incidentId: i.id,
      eventType: "REVALIDATION_REQUESTED",
      source: "COURSE_SUPPORT_RESPONDER",
      fromState: "ENGINEERING_VERIFICATION_NEEDED",
      toState: "AUTO_INVESTIGATING",
      evidenceUrl: bookingUrl,
      message:
        "Reviewed official public course link and verified dated filters with the signed Chrome reader.",
      audit: {
        action: "select_verified_reader",
        jobId: job.id,
        cycle: i.cycle + 1,
        previousUrl: c.detectedBookingUrl,
        officialSource: c.website,
        previousReason: i.humanReviewReason,
        previousFailure: i.failureClass,
        previousEngineeringOnly: i.engineeringOnly,
        monitoringProofRecorded: false,
      },
    },
  });

  return true;
}
