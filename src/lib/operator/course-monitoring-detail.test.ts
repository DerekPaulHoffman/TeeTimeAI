import { beforeEach, describe, expect, it, vi } from "vitest";
import { sourceObservation } from "../automation/outdoor-source-evidence";

const mocks = vi.hoisted(() => ({status: vi.fn(), count: vi.fn(), deliveries: vi.fn(), watch: vi.fn(), receipts: vi.fn()}));
vi.mock("@/lib/prisma", () => ({prisma: {
  courseMonitoringStatus: {findFirst: mocks.status}, teeSearch: {count: mocks.count},
  searchEmailDelivery: {count: mocks.deliveries}, automationRun: {findFirst: mocks.watch, findMany: mocks.receipts},
}}));
vi.mock("@/lib/automation/search-scheduler", () => ({startSearchSchedule: vi.fn()}));
vi.mock("@/lib/local-reader/service", () => ({queueLocalReaderCourseVerification: vi.fn()}));
import { loadOperatorCourseMonitoringDetail } from "./course-monitoring";

const now = new Date("2026-12-24T18:00:00Z");
const reference = "cm_123456789012345678901234";
function row() {
  return {courseId: "course-1", reference, state: "ENGINEERING_VERIFICATION_NEEDED", revision: 4,
    nextAutomaticAttemptAt: null, course: {id: "course-1", name: "Municipal Golf", isPublic: true,
      updatedAt: new Date(+now - 120_000), website: "https://example.test/", detectedBookingUrl: null, monitoringEvents: [],
      supportIncident: {id: "incident-1", cycle: 3, revision: 7, status: "NEEDS_HUMAN",
        activeRealSearchCount: 0, decisionAt: null, resolvedAt: null, resolution: null, activeBatchId: null,
        failureClass: "MISSING_SOURCE", humanReviewReason: "AUTOMATION_STALLED", nextAttemptAt: null}}};
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.status.mockResolvedValue(row()); mocks.count.mockResolvedValue(0); mocks.deliveries.mockResolvedValue(0);
  mocks.watch.mockResolvedValue({completedAt: now, audit: {rows: [{courseId: "course-1", incidentId: "incident-1",
    cycle: 3, revision: 7, reason: "CITY_BOOKING_PAUSED", checked: +now - 60_000, next: +now + 3_600_000}]}});
  mocks.receipts.mockResolvedValue([sourceObservation({...row().course, incidentId:"incident-1", cycle:3, revision:7},
    {kind:"directory", url:"https://parks.omaha.gov/golf-course/", job:"job", observed:+now-60000,
      reason:"CITY_BOOKING_PAUSED"}, +now-60000, +now+3600000, "a".repeat(40))]);
});
describe("operator course source schedule detail", () => {
  it("shows the scheduler's bounded recheck without changing the incident or monitoring state", async () => {
    expect(await loadOperatorCourseMonitoringDetail(reference, {now})).toMatchObject({
      state: "ENGINEERING_VERIFICATION_NEEDED", nextAutomaticAttemptAt: null,
      incident: {status: "NEEDS_HUMAN"}, sourceWatch: {message: "The city has paused online reservations.",
        checkedAt: new Date(+now - 60_000), nextAt: new Date(+now + 3_600_000)},
    });
  });
  it.each(["decision", "revision", "demand", "stale", "missing", "edited", "unsaved", "unavailable"])("does not claim a recheck with %s evidence", async kind => {
    const status = row();
    if (kind === "decision") Object.assign(status.course.supportIncident, {decisionAt: now});
    if (kind === "revision") status.course.supportIncident.revision++;
    if (kind === "demand") mocks.count.mockResolvedValue(1);
    if (kind === "missing") mocks.watch.mockRejectedValue(new Error("Unavailable"));
    if (kind === "edited") status.course.updatedAt = now;
    if (kind === "unsaved") mocks.receipts.mockResolvedValue([]);
    if (kind === "unavailable") mocks.receipts.mockRejectedValue(new Error("Unavailable"));
    mocks.status.mockResolvedValue(status);
    expect((await loadOperatorCourseMonitoringDetail(reference, {
      now: kind === "stale" ? new Date(+now + 17 * 60_000) : now,
    }))?.sourceWatch).toBeUndefined();
  });
});
