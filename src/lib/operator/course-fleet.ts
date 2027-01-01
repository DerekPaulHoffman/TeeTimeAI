import { Prisma, type CourseProbe, type WebsiteTrafficClass } from "@prisma/client";

import { currentSourceWatch } from "@/lib/automation/outdoor-watch";
import { classifyProviderCoverage } from "@/lib/automation/provider-coverage";
import { latestPair, monitoringPair as checkMonitoringPair, monitoringPairAcrossSearch, type MonitoringPair } from "@/lib/automation/monitoring-pairs";
import { syntheticWebsiteTrafficClasses } from "@/lib/engagement/traffic-class";
import { localReaderResultSchema } from "@/lib/local-reader/contracts";
import {
  getLocalReaderCourseKey,
  isLocalReaderCandidateUrl,
} from "@/lib/local-reader/course-key";
import { prisma } from "@/lib/prisma";
import { loadLiveOperatorSourceWatches, loadOperatorSourceWatches } from "./source-watches";
import { currentReaderRechecks, recentRestorationIds } from "./outdoor-sheet-recheck";

import {
  buildCourseInventory,
  summarizeCourseInventory,
} from "./course-status";

const NON_SYNTHETIC_TRAFFIC: { notIn: WebsiteTrafficClass[] } = {
  notIn: [...syntheticWebsiteTrafficClasses],
};
const RECENT_LOCAL_READER_DAYS = 30;

export async function loadOperatorCourseFleet(input: { now?: Date } = {}) {
  const now = input.now ?? new Date();
  const recentLocalReaderSince = new Date(
    now.getTime() - RECENT_LOCAL_READER_DAYS * 24 * 60 * 60 * 1000,
  );
  const allCourses = await prisma.course.findMany({
    where: { OR: [{ offerings: { none: {} } }, { offerings: { some: { kind: "OUTDOOR", active: true } } }] },
    orderBy: { name: "asc" },
    select: {
      id: true,
      updatedAt: true,
      name: true,
      address: true,
      city: true,
      stateCode: true,
      isPublic: true,
      detectedPlatform: true,
      providerFamilyKey: true,
      automationEligibility: true,
      automationReason: true,
      bookingAccessMode: true,
      bookingMethod: true,
      bookingMetadata: true,
      intelligenceVerifiedAt: true,
      intelligenceReviewAt: true,
      intelligenceConfidence: true,
      detectedBookingUrl: true,
      website: true,
      automationDiscoveries: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
        select: {
          status: true,
          detectedPlatform: true,
          bookingMethod: true,
          automationEligibility: true,
          automationReason: true,
          bookingAccessMode: true,
          bookingUrl: true,
          confidence: true,
          evidence: true,
          createdAt: true,
        },
      },
      profile: {
        select: {
          canonicalSlug: true,
          status: true,
        },
      },
      supportIncident: {
        select: {
          id: true,
          status: true,
          kind: true,
          activeRealSearchCount: true,
          cycle: true,
          revision: true,
          decisionAt: true,
          firstSeenAt: true,
          resolvedAt: true,
          resolution: true,
          engineeringOnly: true,
          latestMessage: true,
          nextAction: true,
          failureClass: true,
          humanReviewReason: true,
          escalatedAt: true,
          escalationDeadlineAt: true,
          nextAttemptAt: true,
          activeBatchId: true,
          activeBatch: {
            select: {
              status: true,
              leaseExpiresAt: true,
            },
          },
          attemptCount: true,
          monitoringEvents: {
            where: { eventType: "HUMAN_REVIEW_REQUESTED" },
            orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
            take: 5,
            select: {
              incidentId: true,
              eventType: true,
              occurredAt: true,
              audit: true,
            },
          },
        },
      },
      monitoringStatus: {
        select: {
          reference: true,
          state: true,
          lastSuccessfulAt: true,
          lastFailureAt: true,
          nextAutomaticAttemptAt: true,
          revalidationRequestedAt: true,
        },
      },
      localReaderJobs: {
        where: {
          status: "COMPLETED",
          completedAt: { gte: recentLocalReaderSince },
        },
        orderBy: { completedAt: "desc" },
        take: 1,
        select: {
          completedAt: true,
          readerVersion: true,
          result: true,
        },
      },
    },
  });

  const allCourseIds = allCourses.map((course) => course.id);
  const signed = new Map<string,MonitoringPair>();
  const [
    reconfirmation,
    { latest: allLatestProbeByCourse, history },
    selectionCounts,
    activeAlertCounts,
    activeSyntheticAlertCounts,
    watches,
  ] = await Promise.all([
    currentReaderRechecks(prisma, recentRestorationIds(allCourses, now),
      allCourses.filter(c => c.providerFamilyKey === "PUBLIC_SHEET").map(c => c.id), now, signed),
    loadLiveProbeHistory(allCourseIds, now),
    prisma.coursePreference.groupBy({
      by: ["courseId"],
      where: {
        teeSearch: {
          mode: "OUTDOOR",
          trafficClass: NON_SYNTHETIC_TRAFFIC,
        },
      },
      _count: {
        _all: true,
      },
    }),
    prisma.coursePreference.groupBy({
      by: ["courseId"],
      where: {
        teeSearch: {
          mode: "OUTDOOR",
          status: "ACTIVE",
          trafficClass: NON_SYNTHETIC_TRAFFIC,
        },
      },
      _count: {
        _all: true,
      },
    }),
    prisma.coursePreference.groupBy({
      by: ["courseId"],
      where: {
        teeSearch: {
          mode: "OUTDOOR",
          status: "ACTIVE",
          trafficClass: "TEST",
          syntheticMultiCycle: true,
        },
      },
      _count: {
        _all: true,
      },
    }),
    loadLiveOperatorSourceWatches(prisma, now, allCourses).catch(() => new Map()),
  ]);
  const selectionCountByCourse = new Map(
    selectionCounts.map((group) => [group.courseId, group._count._all]),
  );
  const activeAlertCountByCourse = new Map(
    activeAlertCounts.map((group) => [group.courseId, group._count._all]),
  );
  const activeSyntheticAlertCountByCourse = new Map(
    activeSyntheticAlertCounts.map((group) => [
      group.courseId,
      group._count._all,
    ]),
  );
  const courses = buildCourseInventory(
    allCourses.map((course) => {
      const latestProbe = allLatestProbeByCourse.get(course.id);
      const monitoringPair = latestPair(history.get(course.id), signed.get(course.id), latestProbe);
      const latestLocalReaderJob = course.localReaderJobs[0];
      const latestLocalReaderResult = localReaderResultSchema.safeParse(
        latestLocalReaderJob?.result,
      );
      const localReaderVerified =
        latestLocalReaderResult.success &&
        (latestLocalReaderResult.data.status === "AVAILABLE" ||
          latestLocalReaderResult.data.status === "NO_AVAILABILITY");
      const coverageCategory = classifyProviderCoverage(
        {
          monitoringPair,
          monitoringStatus: course.monitoringStatus,
          isPublic: course.isPublic,
          website: course.website,
          detectedBookingUrl: course.detectedBookingUrl,
          detectedPlatform: course.detectedPlatform,
          providerFamilyKey: course.providerFamilyKey,
          bookingMethod: course.bookingMethod,
          automationEligibility: course.automationEligibility,
          automationReason: course.automationReason,
          bookingMetadata: course.bookingMetadata,
          intelligenceVerifiedAt: course.intelligenceVerifiedAt,
          intelligenceReviewAt: course.intelligenceReviewAt,
          intelligenceConfidence: course.intelligenceConfidence,
          probes: latestProbe
            ? [
                {
                  outcome: latestProbe.outcome,
                  observedAt: latestProbe.observedAt,
                },
              ]
            : [],
          supportIncident: course.supportIncident,
        },
        now,
      );
      return {
        id: course.id,
        name: course.name,
        address: course.address,
        city: course.city,
        stateCode: course.stateCode,
        providerFamilyKey: course.providerFamilyKey,
        automationEligibility: course.automationEligibility,
        automationReason: course.automationReason,
        bookingAccessMode: course.bookingAccessMode,
        bookingMethod: course.bookingMethod,
        detectedBookingUrl: sanitizeOperatorUrl(course.detectedBookingUrl),
        website: sanitizeOperatorUrl(course.website),
        localReaderSupported:
          getLocalReaderCourseKey(course.detectedBookingUrl) !== null,
        localReaderCandidate: isLocalReaderCandidateUrl(
          course.detectedBookingUrl,
        ),
        localReaderVerifiedAt: localReaderVerified
          ? (latestLocalReaderJob?.completedAt ?? null)
          : null,
        localReaderVersion: localReaderVerified
          ? (latestLocalReaderJob?.readerVersion ?? null)
          : null,
        activeAlertCount: activeAlertCountByCourse.get(course.id) ?? 0,
        activeSyntheticAlertCount:
          activeSyntheticAlertCountByCourse.get(course.id) ?? 0,
        selectionCount: selectionCountByCourse.get(course.id) ?? 0,
        monitoringStatus: course.monitoringStatus,
        monitoringPair,
        readerReconfirmationPending: reconfirmation.has(course.id),
        sourceWatch: currentSourceWatch(watches.get(course.id), course,
          (activeAlertCountByCourse.get(course.id) ?? 0) + (activeSyntheticAlertCountByCourse.get(course.id) ?? 0)),
        incident: course.supportIncident ? { ...course.supportIncident, activeRealSearchCount: activeAlertCountByCourse.get(course.id) ?? 0 } : null,
        latestProbe: latestProbe
          ? {
              courseId: latestProbe.courseId,
              outcome: latestProbe.outcome,
              observedAt: latestProbe.observedAt,
              message: latestProbe.message,
              evidenceUrl: sanitizeOperatorUrl(latestProbe.evidenceUrl),
            }
          : null,
        latestDiscovery: buildOperatorDiscoverySummary(
          course.automationDiscoveries[0] ?? null,
        ),
        coverageCategory,
        profileSlug:
          course.profile?.status === "PUBLISHED"
            ? course.profile.canonicalSlug
            : null,
      };
    }),
    now,
  );

  return {
    courses,
    counts: summarizeCourseInventory(courses),
  };
}

export type OperatorCourseFleet = Awaited<
  ReturnType<typeof loadOperatorCourseFleet>
>;
export type OperatorCourseFleetCounts = OperatorCourseFleet["counts"];
export type OperatorCourseFleetCountsReadDatabase = Pick<
  Prisma.TransactionClient,
  "course" | "courseProbe" | "coursePreference" | "localReaderJob" | "courseMonitoringEvent" | "automationRun" | "courseSupportVerificationRequest"
>;

type ProbeKey = Pick<CourseProbe, "id" | "courseId" | "teeSearchId" | "outcome" | "observedAt">;
type LatestProbe = ProbeKey & Pick<CourseProbe, "message" | "evidenceUrl">;

// Keep one extra key for alternating searches. Never skip a failure or
// hide a stale newest reading from the UI.
async function loadLiveProbeHistory(courseIds: string[], now: Date) {
  const rows = courseIds.length ? await prisma.$queryRaw<LatestProbe[]>`
    SELECT latest.id, latest."courseId", latest."teeSearchId", latest.outcome, latest."observedAt",
      CASE WHEN row_number() OVER recent = 1 THEN latest.message END AS message,
      CASE WHEN row_number() OVER recent = 1 THEN latest."evidenceUrl" END AS "evidenceUrl"
    FROM unnest(${courseIds}::text[]) AS course(id)
    CROSS JOIN LATERAL (
      SELECT p.id, p."courseId", p."teeSearchId", p.outcome, p."observedAt", p.message, p."evidenceUrl"
      FROM "CourseProbe" p
      JOIN "TeeSearch" s ON s.id=p."teeSearchId" AND s.mode='OUTDOOR'
      WHERE p."courseId"=course.id
      ORDER BY p."observedAt" DESC, p.id DESC
      LIMIT 3
    ) latest
    WINDOW recent AS (PARTITION BY latest."courseId" ORDER BY latest."observedAt" DESC, latest.id DESC)
    ORDER BY latest."courseId", latest."observedAt" DESC, latest.id DESC
  ` : [];
  const latest = new Map<string, LatestProbe>();
  for (const row of rows) {
    if (!latest.has(row.courseId)) latest.set(row.courseId, row);
  }
  const history = await loadFleetPairs(prisma, [...latest.values()], now, rows);
  return { latest, history };
}

// The acceptance reader measures all matching rows before it runs a query.
// Load two readings for one search or all three for A, B, A. Never skip
// a failed check to reach an earlier success.
async function loadFleetPairs(
  db: Pick<Prisma.TransactionClient, "courseProbe">,
  latest: Pick<CourseProbe, "courseId" | "observedAt" | "outcome">[],
  now: Date,
  liveKeys?: ProbeKey[],
) {
  const pairs = new Map<string, MonitoringPair>();
  const since = new Date(+now - 30 * 86400000);
  const courseIds = latest.filter(p => p.observedAt >= since && p.observedAt <= now &&
    (p.outcome === "MATCH_FOUND" || p.outcome === "NO_MATCH")).map(p => p.courseId);
  if (!courseIds.length) return pairs;
  const eligible = new Set(courseIds);
  const keys = liveKeys?.filter(p => eligible.has(p.courseId) && p.observedAt >= since && p.observedAt <= now)
    ?? await db.courseProbe.findMany({
    where: { courseId: { in: courseIds }, teeSearch: { mode: "OUTDOOR" }, observedAt: { gte: since, lte: now } },
    orderBy: [{ observedAt: "desc" }, { id: "desc" }],
    select: { courseId: true, id: true, teeSearchId: true, outcome: true, observedAt: true },
  });
  const byCourse = new Map<string, typeof keys>();
  for (const key of keys) {
    const probes = byCourse.get(key.courseId);
    if (!probes) byCourse.set(key.courseId, [key]);
    else if (probes.length === 1 ||
      (probes.length === 2 && probes[0].teeSearchId !== probes[1].teeSearchId)) probes.push(key);
  }
  const selected = Array.from(byCourse, ([id, probes]) => ({ id, probes }))
    .filter(c => c.probes.length >= 2 && c.probes[0].teeSearchId === c.probes.at(-1)?.teeSearchId &&
      c.probes.every(p => p.outcome === "MATCH_FOUND" || p.outcome === "NO_MATCH"));
  if (!selected.length) return pairs;
  const ids=selected.flatMap(c=>c.probes.map(p=>p.id));
  if (new Set(ids).size!==ids.length || ids.some(id=>!id)) throw new Error("READ_FAILED");
  const rows=await db.courseProbe.findMany({
    where:{id:{in:ids},teeSearch:{mode:"OUTDOOR"}},
    select:{id:true,courseId:true,teeSearchId:true,offeringId:true,runtimeVersion:true,observedAt:true,outcome:true,
      message:true,rawSummary:true,automationRunId:true,automationRun:{select:{status:true,runtimeVersion:true}}},
  });
  const byId=new Map(rows.map(row=>[row.id,row]));
  if(rows.length!==ids.length || byId.size!==ids.length) throw new Error("READ_FAILED");
  for(const c of selected) {
    const [latest,previous,earlier]=c.probes.map(p=>{
      const row=byId.get(p.id);
      if(!row || row.courseId!==c.id || row.teeSearchId!==p.teeSearchId ||
          row.outcome!==p.outcome || +row.observedAt!==+p.observedAt)
        throw new Error("READ_FAILED");
      return {...row,mode:"OUTDOOR" as const,week:null};
    });
    const pair=earlier ? monitoringPairAcrossSearch(earlier,previous,latest,now)
      : checkMonitoringPair(previous,latest,now);
    if(pair)pairs.set(c.id,pair);
  }
  return pairs;
}

/** A supplied client must belong to the caller's read-only RepeatableRead snapshot. */
export async function loadOperatorCourseFleetCounts(
  input: { now?: Date } = {},
  database?: OperatorCourseFleetCountsReadDatabase,
): Promise<OperatorCourseFleetCounts> {
  if (database === undefined) {
    return prisma.$transaction(async (transaction) => {
      await transaction.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      await transaction.$executeRawUnsafe("SET LOCAL statement_timeout = '25000ms'");
      return loadOperatorCourseFleetCounts(input, transaction);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 5_000, timeout: 30_000 });
  }
  const now = input.now ?? new Date();
  const recentLocalReaderSince = new Date(
    now.getTime() - RECENT_LOCAL_READER_DAYS * 24 * 60 * 60 * 1000,
  );
  const courses = await database.course.findMany({
    where: { OR: [{ offerings: { none: {} } }, { offerings: { some: { kind: "OUTDOOR", active: true } } }] },
    select: {
      id: true,
      updatedAt: true,
      isPublic: true,
      detectedPlatform: true,
      providerFamilyKey: true,
      automationEligibility: true,
      automationReason: true,
      bookingAccessMode: true,
      bookingMethod: true,
      bookingMetadata: true,
      intelligenceVerifiedAt: true,
      intelligenceReviewAt: true,
      intelligenceConfidence: true,
      detectedBookingUrl: true,
      website: true,
      supportIncident: {
        select: {
          id: true,
          status: true,
          kind: true,
          activeRealSearchCount: true,
          cycle: true,
          revision: true,
          decisionAt: true,
          firstSeenAt: true,
          resolvedAt: true,
          resolution: true,
          engineeringOnly: true,
          latestMessage: true,
          nextAction: true,
          failureClass: true,
          humanReviewReason: true,
          escalatedAt: true,
          escalationDeadlineAt: true,
          nextAttemptAt: true,
          activeBatchId: true,
          activeBatch: {
            select: {
              status: true,
              leaseExpiresAt: true,
            },
          },
          attemptCount: true,
          monitoringEvents: {
            where: { eventType: "HUMAN_REVIEW_REQUESTED" },
            orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
            take: 5,
            select: {
              id: true,
              courseId: true,
              incidentId: true,
              eventType: true,
              occurredAt: true,
            },
          },
        },
      },
      monitoringStatus: {
        select: {
          reference: true,
          state: true,
          lastSuccessfulAt: true,
          lastFailureAt: true,
          nextAutomaticAttemptAt: true,
          revalidationRequestedAt: true,
        },
      },
      localReaderJobs: {
        where: {
          status: "COMPLETED",
          completedAt: { gte: recentLocalReaderSince },
        },
        orderBy: { completedAt: "desc" },
        take: 1,
        select: {
          id: true,
          courseId: true,
          status: true,
          completedAt: true,
          updatedAt: true,
        },
      },
    },
  });

  // Bulk nested pagination happens after Prisma fetches child scalars. Keep its
  // original winner selection, then hydrate only those exact complete payloads
  // in the same snapshot. Never choose a different timestamp-tied reader job.
  const readerSelections = courses.flatMap((course) => course.localReaderJobs);
  const readerSelectionById = new Map(readerSelections.map((job) => [job.id, job]));
  const eventSelections = courses.flatMap((course) => course.supportIncident?.monitoringEvents ?? []);
  const eventSelectionById = new Map(eventSelections.map((event) => [event.id, event]));
  const validClock = (clock: Date | null): clock is Date => clock instanceof Date && Number.isFinite(clock.getTime());
  const sameClock = (left: Date | null, right: Date | null) => validClock(left) && validClock(right) && left.getTime() === right.getTime();
  const invalidBindings = () => { throw new Error("READ_FAILED"); };
  if (readerSelectionById.size !== readerSelections.length || eventSelectionById.size !== eventSelections.length) invalidBindings();
  for (const course of courses) {
    if (course.localReaderJobs.length > 1 || (course.supportIncident?.monitoringEvents.length ?? 0) > 5) invalidBindings();
    for (const job of course.localReaderJobs) {
      if (!job.id || job.courseId !== course.id || job.status !== "COMPLETED" ||
          !validClock(job.completedAt) || !validClock(job.updatedAt)) invalidBindings();
    }
    for (const event of course.supportIncident?.monitoringEvents ?? []) {
      if (!event.id || event.courseId !== course.id || event.incidentId !== course.supportIncident?.id ||
          event.eventType !== "HUMAN_REVIEW_REQUESTED" || !validClock(event.occurredAt)) invalidBindings();
    }
  }
  const readerResults = readerSelections.length > 0 ? await database.localReaderJob.findMany({
    where: { id: { in: readerSelections.map((job) => job.id) } },
    select: { id: true, courseId: true, status: true, completedAt: true, updatedAt: true, result: true },
  }) : [];
  const readerResultById = new Map(readerResults.map((job) => [job.id, job]));
  if (readerResults.length !== readerSelections.length || readerResultById.size !== readerResults.length) invalidBindings();
  for (const job of readerResults) {
    const selected = readerSelectionById.get(job.id);
    if (!Object.hasOwn(job, "result") || job.result === undefined || !selected || job.courseId !== selected.courseId || job.status !== selected.status ||
        !sameClock(job.completedAt, selected.completedAt) || !sameClock(job.updatedAt, selected.updatedAt)) invalidBindings();
  }
  const eventAudits = eventSelections.length > 0 ? await database.courseMonitoringEvent.findMany({
    where: { id: { in: eventSelections.map((event) => event.id) } },
    select: { id: true, courseId: true, incidentId: true, eventType: true, occurredAt: true, audit: true },
  }) : [];
  const eventAuditById = new Map(eventAudits.map((event) => [event.id, event]));
  if (eventAudits.length !== eventSelections.length || eventAuditById.size !== eventAudits.length) invalidBindings();
  for (const event of eventAudits) {
    const selected = eventSelectionById.get(event.id);
    if (!Object.hasOwn(event, "audit") || event.audit === undefined || !selected || event.courseId !== selected.courseId || event.incidentId !== selected.incidentId ||
        event.eventType !== selected.eventType || !sameClock(event.occurredAt, selected.occurredAt)) invalidBindings();
  }

  const courseIds = courses.map((course) => course.id);
  const signed = new Map<string,MonitoringPair>();
  const [reconfirmation, latestProbes, activeAlertCounts, activeSyntheticAlertCounts, watches] =
    await Promise.all([
      currentReaderRechecks(database, recentRestorationIds(courses, now),
        courses.filter(c => c.providerFamilyKey === "PUBLIC_SHEET").map(c => c.id), now, signed),
      courseIds.length > 0
        ? database.courseProbe.findMany({
            where: { courseId: { in: courseIds }, teeSearch: { mode: "OUTDOOR" } },
            orderBy: { observedAt: "desc" },
            distinct: ["courseId"],
            select: {
              courseId: true,
              outcome: true,
              observedAt: true,
            },
          })
        : [],
      database.coursePreference.groupBy({
        by: ["courseId"],
        where: {
          teeSearch: {
            mode: "OUTDOOR", status: "ACTIVE",
            trafficClass: NON_SYNTHETIC_TRAFFIC,
          },
        },
        _count: { _all: true },
      }),
      database.coursePreference.groupBy({
        by: ["courseId"],
        where: {
          teeSearch: {
            mode: "OUTDOOR", status: "ACTIVE",
            trafficClass: "TEST",
            syntheticMultiCycle: true,
          },
        },
        _count: { _all: true },
      }),
      loadOperatorSourceWatches(database, now, courses),
    ]);
  const history = await loadFleetPairs(database, latestProbes, now);
  const latestProbeByCourse = new Map(
    latestProbes.map((probe) => [probe.courseId, probe]),
  );
  const activeAlertCountByCourse = new Map(
    activeAlertCounts.map((group) => [group.courseId, group._count._all]),
  );
  const activeSyntheticAlertCountByCourse = new Map(
    activeSyntheticAlertCounts.map((group) => [
      group.courseId,
      group._count._all,
    ]),
  );
  const inventory = buildCourseInventory(
    courses.map((course) => {
      const latestProbe = latestProbeByCourse.get(course.id);
      const monitoringPair = latestPair(history.get(course.id),signed.get(course.id),latestProbe);
      const selectedLocalReaderJob = course.localReaderJobs[0];
      const latestLocalReaderJob = selectedLocalReaderJob ? readerResultById.get(selectedLocalReaderJob.id) : undefined;
      const latestLocalReaderResult = localReaderResultSchema.safeParse(
        latestLocalReaderJob?.result,
      );
      const localReaderVerified =
        latestLocalReaderResult.success &&
        (latestLocalReaderResult.data.status === "AVAILABLE" ||
          latestLocalReaderResult.data.status === "NO_AVAILABILITY");
      return {
        id: course.id,
        name: course.id,
        address: null,
        city: null,
        stateCode: null,
        providerFamilyKey: course.providerFamilyKey,
        automationEligibility: course.automationEligibility,
        automationReason: course.automationReason,
        bookingAccessMode: course.bookingAccessMode,
        bookingMethod: course.bookingMethod,
        detectedBookingUrl: course.detectedBookingUrl,
        website: course.website,
        localReaderSupported:
          getLocalReaderCourseKey(course.detectedBookingUrl) !== null,
        localReaderCandidate: isLocalReaderCandidateUrl(
          course.detectedBookingUrl,
        ),
        localReaderVerifiedAt: localReaderVerified
          ? (latestLocalReaderJob?.completedAt ?? null)
          : null,
        localReaderVersion: null,
        activeAlertCount: activeAlertCountByCourse.get(course.id) ?? 0,
        activeSyntheticAlertCount:
          activeSyntheticAlertCountByCourse.get(course.id) ?? 0,
        selectionCount: 0,
        monitoringStatus: course.monitoringStatus,
        monitoringPair,
        readerReconfirmationPending: reconfirmation.has(course.id),
        sourceWatch: currentSourceWatch(watches.get(course.id), course,
          activeAlertCountByCourse.get(course.id) ?? 0),
        incident: course.supportIncident ? {
          ...course.supportIncident,
          activeRealSearchCount: activeAlertCountByCourse.get(course.id) ?? 0,
          monitoringEvents: course.supportIncident.monitoringEvents.map((event) => eventAuditById.get(event.id)!),
        } : null,
        // Counts use the probe outcome and clock, not its explanatory message.
        latestProbe: latestProbe
          ? { ...latestProbe, message: null, evidenceUrl: null }
          : null,
        // Discovery summaries supply display copy, not priority or queue counts.
        latestDiscovery: null,
        profileSlug: null,
        coverageCategory: classifyProviderCoverage(
          {
            monitoringPair,
            monitoringStatus: course.monitoringStatus,
            isPublic: course.isPublic,
            website: course.website,
            detectedBookingUrl: course.detectedBookingUrl,
            detectedPlatform: course.detectedPlatform,
            providerFamilyKey: course.providerFamilyKey,
            bookingMethod: course.bookingMethod,
            automationEligibility: course.automationEligibility,
            automationReason: course.automationReason,
            bookingMetadata: course.bookingMetadata,
            intelligenceVerifiedAt: course.intelligenceVerifiedAt,
            intelligenceReviewAt: course.intelligenceReviewAt,
            intelligenceConfidence: course.intelligenceConfidence,
            probes: latestProbe
              ? [
                  {
                    outcome: latestProbe.outcome,
                    observedAt: latestProbe.observedAt,
                  },
                ]
              : [],
            supportIncident: course.supportIncident,
          },
          now,
        ),
      };
    }),
    now,
  );
  return summarizeCourseInventory(inventory);
}

function sanitizeOperatorUrl(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username ||
      url.password
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function buildOperatorDiscoverySummary(
  discovery: {
    status: string;
    detectedPlatform: string;
    bookingMethod: string;
    automationEligibility: string;
    automationReason: string;
    bookingAccessMode: string;
    bookingUrl: string | null;
    confidence: number;
    evidence: unknown;
    createdAt: Date;
  } | null,
) {
  if (!discovery) return null;
  const bookingUrl = sanitizeOperatorUrl(discovery.bookingUrl);
  const evidence = readOperatorEvidenceRecord(discovery.evidence);
  const learnedFrom = readOperatorEvidenceString(evidence, "learnedFrom");
  const finalUrl = sanitizeOperatorUrl(
    readOperatorEvidenceString(evidence, "finalUrl"),
  );
  const accountRequired =
    discovery.automationReason === "ACCOUNT_REQUIRED" &&
    [
      "ACCOUNT_REQUIRED",
      "ACCOUNT_SELF_SERVICE",
      "ACCOUNT_STAFF_PROVISIONED",
    ].includes(discovery.bookingAccessMode);
  const officialAccountFinding = Boolean(
    discovery.status === "VERIFIED" &&
    bookingUrl &&
    accountRequired &&
    learnedFrom &&
    [
      "official-booking-cta-account-access",
      "official-booking-cta-account-sign-in",
    ].includes(learnedFrom),
  );
  const officialLinkCorroborated = Boolean(
    discovery.status !== "FAILED" &&
    bookingUrl &&
    (officialAccountFinding ||
      hasOperatorOfficialLinkCorroboration(evidence, bookingUrl)),
  );
  const providerLandingFound = Boolean(
    bookingUrl &&
    finalUrl &&
    ["LEARNED", "VERIFIED", "BLOCKED"].includes(discovery.status) &&
    haveSameOperatorUrlOrigin(bookingUrl, finalUrl),
  );
  return {
    status: discovery.status,
    detectedPlatform: discovery.detectedPlatform,
    bookingMethod: discovery.bookingMethod,
    automationEligibility: discovery.automationEligibility,
    automationReason: discovery.automationReason,
    bookingAccessMode: discovery.bookingAccessMode,
    bookingCandidateRecorded: Boolean(
      discovery.status !== "FAILED" &&
      (bookingUrl || discovery.detectedPlatform !== "UNKNOWN"),
    ),
    officialLinkCorroborated,
    providerLandingFound,
    confidence: discovery.confidence,
    observedAt: discovery.createdAt,
  };
}

function readOperatorEvidenceRecord(
  value: unknown,
): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readOperatorEvidenceString(
  value: Record<string, unknown> | null,
  key: string,
) {
  const candidate = value?.[key];
  return typeof candidate === "string" ? candidate : null;
}

function hasOperatorOfficialLinkCorroboration(
  evidence: Record<string, unknown> | null,
  bookingUrl: string,
) {
  const proof = readOperatorEvidenceRecord(
    evidence?.courseIdentityCorroboration,
  );
  if (
    proof?.kind !== "OFFICIAL_COURSE_PROVIDER_LINK" &&
    proof?.kind !== "OFFICIAL_COURSE_NON_RUNNABLE_BOOKING_LINK"
  ) {
    return false;
  }
  const officialWebsiteUrl = sanitizeOperatorUrl(
    readOperatorEvidenceString(proof, "officialWebsiteUrl"),
  );
  const officialPageUrl = sanitizeOperatorUrl(
    readOperatorEvidenceString(proof, "officialPageUrl"),
  );
  const providerUrl = sanitizeOperatorUrl(
    readOperatorEvidenceString(proof, "providerUrl"),
  );
  return Boolean(
    officialWebsiteUrl &&
    officialPageUrl &&
    providerUrl === bookingUrl &&
    haveSameOperatorUrlOrigin(officialWebsiteUrl, officialPageUrl),
  );
}

function haveSameOperatorUrlOrigin(left: string, right: string) {
  const leftUrl = new URL(left);
  const rightUrl = new URL(right);
  const normalizeHostname = (hostname: string) =>
    hostname.toLocaleLowerCase("en-US").replace(/^www\./u, "");
  return (
    normalizeHostname(leftUrl.hostname) ===
      normalizeHostname(rightUrl.hostname) &&
    leftUrl.port === rightUrl.port &&
    (leftUrl.protocol === rightUrl.protocol ||
      (leftUrl.protocol === "http:" && rightUrl.protocol === "https:"))
  );
}
