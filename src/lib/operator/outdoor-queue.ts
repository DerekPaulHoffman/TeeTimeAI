import { cache } from "react";
import { syntheticWebsiteTrafficClasses } from "@/lib/engagement/traffic-class";
import { prisma } from "@/lib/prisma";
import { currentSourceWatch } from "@/lib/automation/outdoor-watch";
import { loadLiveOperatorSourceWatches } from "./source-watches";
import { isCourseWaitingForMaterialChange } from "./course-status";

export type QueueDisposition = { incidentId: string; revision: number; parked: boolean; nextReview?: Date };

// Both reports receive the same Date object during one server render. Share
// only that request's snapshot, never a cached alert count across requests.
// Keep the same parked-work proof as the full inventory without fetching
// discovery documents, reader results and every course's probe history.
export const loadOutdoorQueue = cache(async (now: Date) => {
  const rows = await prisma.courseSupportIncident.findMany({
    where: { status: { not: "RESOLVED" }, course: { OR: [
      { offerings: { none: {} } }, { offerings: { some: { kind: "OUTDOOR", active: true } } }
    ] } },
    select: {
      id: true, cycle: true, status: true, humanReviewReason: true, escalatedAt: true,
      escalationDeadlineAt: true, nextAttemptAt: true, activeBatchId: true,
      revision: true, decisionAt: true, resolution: true, resolvedAt: true,
      activeRealSearchCount: true, failureClass: true,
      course: { select: {
        id: true, updatedAt: true, isPublic: true,
        monitoringStatus: { select: { state: true, nextAutomaticAttemptAt: true, revalidationRequestedAt: true } },
        _count: { select: { preferences: { where: { teeSearch: {
          mode: "OUTDOOR", status: "ACTIVE", trafficClass: { notIn: [...syntheticWebsiteTrafficClasses] }
        } } } } }
      } },
      monitoringEvents: { where: { eventType: "HUMAN_REVIEW_REQUESTED" },
        orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 5,
        select: { incidentId: true, eventType: true, occurredAt: true, audit: true } }
    }
  });
  const watches = await loadLiveOperatorSourceWatches(prisma, now, rows.map(i => i.course)).catch(() => new Map());
  let affected = 0, open = 0;
  const dispositions = new Map<string, QueueDisposition>();
  for (const i of rows) {
    // Incidents are unique per course. Count a course once even when two
    // golfers have alerts, using the current preferences on both tabs.
    const activeAlertCount = i.course._count.preferences;
    if (activeAlertCount > 0) affected++;
    const sourceWatch = currentSourceWatch(watches.get(i.course.id), { ...i.course, supportIncident: i }, activeAlertCount);
    const parked = isCourseWaitingForMaterialChange({
      activeAlertCount, monitoringStatus: i.course.monitoringStatus, sourceWatch,
      incident: { ...i, activeRealSearchCount: activeAlertCount }
    });
    if (!parked) open++;
    dispositions.set(i.course.id, {
      incidentId: i.id, revision: i.revision, parked, nextReview: sourceWatch?.nextAt
    });
  }
  return { affected, open, dispositions };
});
