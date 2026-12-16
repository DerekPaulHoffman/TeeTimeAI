import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { getDiscoverySourceFingerprint } from "@/lib/course-discovery/service";
import {
  createTeeSearchForUser,
  deleteTeeSearchForUser,
  listTeeSearchesForUser,
  updateTeeSearchForUser,
} from "./service";

const deliveryOutboxMocks = vi.hoisted(() => ({
  lockSearchForAlertMutation: vi.fn(),
}));

const courseMonitoringMocks = vi.hoisted(() => ({
  requestTechnicalFinalRevalidationForDemand: vi.fn(),
}));

const localReaderServiceMocks = vi.hoisted(() => ({
  getNewestCompletedLocalReaderProviderObservationsInTransaction: vi.fn(),
}));

const providerObservationMocks = vi.hoisted(() => ({
  getCourseProviderObservationFencesInTransaction: vi.fn(),
}));
const simulatorDemandMocks = vi.hoisted(() => ({ getSimulatorVenueForDemand: vi.fn() }));
vi.mock("@/lib/searches/course-setup-receipts", () => ({ registerCourseSetupReceipts: vi.fn() }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    course: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
    },
    courseOffering: { findMany: vi.fn(), upsert: vi.fn() },
    courseProbe: {
      findMany: vi.fn(),
    },
    courseDiscoveryJob: { findFirst: vi.fn() },
    googlePlaceReview: {
      findMany: vi.fn(),
    },
    coursePreference: {
      updateMany: vi.fn(),
    },
    courseSupportBatchSearch: {
      updateMany: vi.fn(),
    },
    teeSearch: {
      count: vi.fn(),
      create: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      delete: vi.fn(),
      update: vi.fn(),
    },
  },
}));
vi.mock("@/lib/email/search-delivery-outbox", () => deliveryOutboxMocks);
vi.mock("@/lib/automation/course-monitoring", () => courseMonitoringMocks);
vi.mock("@/lib/local-reader/service", () => localReaderServiceMocks);
vi.mock("@/lib/places/simulator-google", () => simulatorDemandMocks);
vi.mock(
  "@/lib/automation/provider-execution-marker",
  () => providerObservationMocks,
);

const mockedPrisma = vi.mocked(prisma, { deep: true });
function mockQueue(count: number) {
  mockedPrisma.teeSearch.findMany.mockResolvedValue(Array.from({ length: count }, (_, i) =>
    ({ id: `other-${i}`, alertGroupId: null })) as never);
}
let databaseSaveTime: Date | undefined;

function mockLatestProbeSnapshot(probeIds: string[] = [], availabilityObservedAt = new Date()) {
  mockedPrisma.$queryRaw.mockResolvedValue([
    { id: null, availabilityObservedAt },
    ...probeIds.map(id => ({ id, availabilityObservedAt: null })),
  ]);
}

const currentSlotSettings = {
  startsAt: new Date("2026-08-31T14:00:00.000Z"),
  availableSpots: 4,
};
const currentCourseSettings = {
  timeZone: "America/New_York",
  layoutHoleCounts: [],
  layoutHolesVerifiedAt: null,
};
function currentSearchSettings(courseIds = ["course-1"]) {
  return {
    createdAt: new Date("2026-07-01T11:49:00Z"),
    date: new Date("2026-08-31T00:00:00.000Z"),
    startTime: "09:00",
    endTime: "18:00",
    players: 2,
    requestedLayoutHoles: null,
    preferences: courseIds.map((id, index) => ({ rank: index + 1, course: { id } })),
  };
}

function confirmedDateEditMatch(startsAt = "2026-10-01T14:00:00.000Z") {
  const confirmedAt = new Date("2026-09-30T03:29:00.000Z");
  return {
    id: "old-date-match",
    startsAt: new Date(startsAt),
    availableSpots: 2,
    availabilityStatus: "AVAILABLE",
    alertStatus: "SENT",
    lastConfirmedAt: confirmedAt,
    course: {
      id: "course-1",
      ...currentCourseSettings,
      monitoringStatus: {
        state: "HEALTHY",
        lastSuccessfulAt: confirmedAt,
        lastFailureAt: new Date("2026-09-30T03:20:00.000Z"),
      },
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-07-01T12:00:00.000Z"));
  databaseSaveTime = undefined;
  mockedPrisma.$queryRaw.mockImplementation(async query =>
    "text" in query && query.text === 'SELECT statement_timestamp() AS "savedAt"'
      ? [{ savedAt: databaseSaveTime ?? new Date() }]
      : [],
  );
  mockedPrisma.$transaction.mockImplementation(async (callback) =>
    (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma),
  );
  deliveryOutboxMocks.lockSearchForAlertMutation.mockResolvedValue({
    id: "search-1",
    status: "ACTIVE",
    alertGeneration: 2,
  });
  courseMonitoringMocks.requestTechnicalFinalRevalidationForDemand.mockResolvedValue(
    {
      requestedCourseIds: [],
    },
  );
  localReaderServiceMocks.getNewestCompletedLocalReaderProviderObservationsInTransaction.mockResolvedValue(
    new Map(),
  );
  providerObservationMocks.getCourseProviderObservationFencesInTransaction.mockResolvedValue(
    new Map(),
  );
  mockedPrisma.courseDiscoveryJob.findFirst.mockResolvedValue(null);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("listTeeSearchesForUser", () => {
  it("projects the database cutoff and exact durable negative without leaking receipts", async () => {
    vi.setSystemTime(new Date("2026-07-01T12:30:00Z"));
    const availabilityObservedAt = new Date("2026-07-01T12:10:00Z");
    const setupStartedAt = new Date("2026-07-01T12:00:00Z");
    const futureDeadline = new Date("2026-07-01T12:15:00Z");
    const preference = (courseId: string, outcome: string | null, deadlineAt = futureDeadline, startedAt = setupStartedAt) => ({
      courseId, offeringId: null, offering: null, course: { id: courseId, ...currentCourseSettings },
      setupReceipts: [{ courseId, offeringId: null, startedAt, deadlineAt, outcome }],
    });
    const stored = { ...currentSearchSettings(), id: "active", mode: "OUTDOOR", status: "ACTIVE", matches: [],
      alertGeneration: 1, setupStartedAt, preferences: [
        preference("due", null, availabilityObservedAt),
        preference("unconfirmed", "UNCONFIRMED"),
        preference("unverified", "LEGACY_UNVERIFIED"),
        preference("pending", null),
        preference("old-receipt", "UNCONFIRMED", availabilityObservedAt, new Date("2026-07-01T11:00:00Z")),
      ] };
    const paused = { ...stored, id: "paused", status: "PAUSED", preferences: [stored.preferences[1]] };
    mockedPrisma.teeSearch.findMany.mockResolvedValue([stored, paused] as never);
    mockLatestProbeSnapshot([], availabilityObservedAt);

    const [activeSearch, pausedSearch] = await listTeeSearchesForUser("owner-1");

    expect(activeSearch.availabilityObservedAt).toEqual(availabilityObservedAt);
    expect(activeSearch.preferences.map(preference => preference.setupDeadlineReached)).toEqual([true, true, true, false, false]);
    expect(activeSearch.preferences[4].setupDeadlineAt).toEqual(futureDeadline);
    expect(activeSearch.preferences.every(preference => !("setupReceipts" in preference))).toBe(true);
    expect(pausedSearch.preferences[0].setupDeadlineReached).toBe(false);
  });

  it("uses database time for current simulator booking-opening proof across a skewed host clock", async () => {
    vi.setSystemTime(new Date("2026-07-01T12:30:00Z"));
    const opensAt = new Date("2026-07-01T12:15:00Z");
    const stored = { ...currentSearchSettings(), id: "simulator-search", mode: "SIMULATOR", status: "ACTIVE", matches: [],
      alertGeneration: 0, setupStartedAt: new Date("2026-07-01T12:00:00Z"), preferences: [
        { courseId: "course-1", offeringId: "simulator-1", offering: { id: "simulator-1", kind: "SIMULATOR" },
          course: { id: "course-1", ...currentCourseSettings } },
      ] };
    const probe = { id: "opening-probe", teeSearchId: stored.id, courseId: "course-1", offeringId: "simulator-1",
      outcome: "NO_MATCH", observedAt: new Date("2026-07-01T12:05:00Z"),
      rawSummary: { mode: "SIMULATOR", bookingNotOpen: true, opensAt: opensAt.toISOString() } };
    mockedPrisma.teeSearch.findMany.mockResolvedValue([stored] as never);
    mockedPrisma.courseProbe.findMany.mockResolvedValue([probe] as never);
    mockLatestProbeSnapshot([probe.id], new Date("2026-07-01T12:10:00Z"));
    expect((await listTeeSearchesForUser("owner-1"))[0].probes).toEqual([probe]);

    vi.setSystemTime(new Date("2026-07-01T12:01:00Z"));
    mockLatestProbeSnapshot([probe.id], opensAt);
    const [opened] = await listTeeSearchesForUser("owner-1");
    expect(opened.probes).toEqual([]);
    expect(opened.preferences[0]).toMatchObject({ setupProbe: undefined, setupDeadlineReached: true });
  });

  it.each([false, true])("projects the exact owned-request terminal investigation with migrated outdoor offering %s", async (migrated) => {
    vi.setSystemTime(new Date("2026-10-22T00:40:00Z"));
    mockedPrisma.courseDiscoveryJob.findFirst.mockClear();
    const course = {
      id: "course-1", name: "Public Golf Club", address: "1 Fairway Rd",
      website: "https://golf.example/", detectedBookingUrl: null, timeZone: "America/New_York",
      providerFamilyKey: null, bookingMetadata: {}, isPublic: true, activeAccessRecipeId: null,
      bookingMethod: "UNKNOWN", bookingAccessMode: "UNKNOWN", automationEligibility: "UNKNOWN", automationReason: "NONE",
    } as Parameters<typeof getDiscoverySourceFingerprint>[0];
    const offering = migrated ? { id: `outdoor-${course.id}`, courseId: course.id, kind: "OUTDOOR" } : null;
    const stored = { id: "search-1", userId: "owner-1", status: "ACTIVE", mode: "OUTDOOR", alertGeneration: 0,
      createdAt: new Date("2026-10-22T00:35:40Z"), date: new Date("2026-10-23T00:00:00Z"),
      startTime: "08:00", endTime: "18:00", players: 2, durationMinutes: null, statusEmailSnapshot: null,
      checkStatus: "WAITING", nextCheckAt: new Date("2026-10-22T00:42:47Z"), matches: [],
      preferences: [{ id: "pref-1", courseId: course.id, offeringId: offering?.id ?? null, course, offering }] };
    const completedAt = new Date("2026-10-22T00:37:34Z");
    const job = { targetKey: "course:course-1", courseId: course.id, offeringId: null, baseRecipeId: null,
      sourceFingerprint: getDiscoverySourceFingerprint(course), status: "FAILED", createdAt: stored.createdAt, completedAt,
      request: { demand: { searchId: stored.id, alertGeneration: 0 }, target: { courseId: course.id, kind: "OUTDOOR" },
        input: { date: "2026-10-23", timeZone: course.timeZone, players: 2, startTime: "08:00", endTime: "18:00" },
        identity: { name: course.name, address: course.address, officialUrl: course.website,
          bookingUrl: null, timeZone: course.timeZone, providerFamily: null } } };
    mockedPrisma.teeSearch.findMany.mockResolvedValue([stored] as never);
    mockLatestProbeSnapshot();
    mockedPrisma.courseDiscoveryJob.findFirst.mockResolvedValue(job as never);
    const [projected] = await listTeeSearchesForUser("owner-1");
    expect(projected.preferences[0].discoveryStatus).toEqual({ state: "TERMINAL_FAILURE", completedAt });
    expect(projected).toMatchObject({ status: "ACTIVE", checkStatus: "WAITING", nextCheckAt: stored.nextCheckAt });
    expect(mockedPrisma.teeSearch.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "owner-1" } }));
    expect(mockedPrisma.courseDiscoveryJob.findFirst).toHaveBeenCalledExactlyOnceWith({
      where: { targetKey: "course:course-1", courseId: "course-1", offeringId: null,
        AND: [{ request: { path: ["demand", "searchId"], equals: "search-1" } },
          { request: { path: ["demand", "alertGeneration"], equals: 0 } }] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { targetKey: true, courseId: true, offeringId: true, sourceFingerprint: true,
        baseRecipeId: true, status: true, request: true, createdAt: true, completedAt: true },
    });
    expect(projected.preferences[0].discoveryStatus).not.toHaveProperty("request");
    expect(mockedPrisma.teeSearch.update).not.toHaveBeenCalled();
    mockedPrisma.courseDiscoveryJob.findFirst.mockResolvedValue({ ...job, status: "RUNNING", completedAt: null } as never);
    expect((await listTeeSearchesForUser("owner-1"))[0].preferences[0].discoveryStatus).toBeNull();
  });

  it("bounds discovery status reads to twenty-five active selected targets and skips inactive history", async () => {
    const searches = Array.from({ length: 6 }, (_, index) => ({
      id: `search-${index}`, status: "ACTIVE", alertGeneration: 0, mode: "OUTDOOR", durationMinutes: null,
      statusEmailSnapshot: null, matches: [],
      ...currentSearchSettings(Array.from({ length: 5 }, (_, target) => `course-${index}-${target}`)),
      createdAt: new Date("2026-06-30T00:00:00Z"),
    })).map(search => ({ ...search, preferences: search.preferences.map(preference => ({ ...preference,
      id: `pref-${preference.course.id}`, courseId: preference.course.id, offeringId: null, offering: null })) }));
    mockedPrisma.teeSearch.findMany.mockResolvedValue(searches as never);
    mockLatestProbeSnapshot();
    mockedPrisma.courseDiscoveryJob.findFirst.mockClear();
    const projected = await listTeeSearchesForUser("owner-1");
    expect(mockedPrisma.courseDiscoveryJob.findFirst).toHaveBeenCalledTimes(25);
    expect(projected.flatMap(search => search.preferences).every(preference => preference.discoveryStatus === null)).toBe(true);
    mockedPrisma.courseDiscoveryJob.findFirst.mockClear();
    mockedPrisma.teeSearch.findMany.mockResolvedValue(searches.map(search => ({ ...search, status: "PAUSED" })) as never);
    await listTeeSearchesForUser("owner-1");
    expect(mockedPrisma.courseDiscoveryJob.findFirst).not.toHaveBeenCalled();
  });

  it("hides the old probe totals and last check after an owned settings edit", async () => {
    const oldProbe = {
      id: "old-probe", teeSearchId: "search-1", courseId: "course-1",
      outcome: "MATCH_FOUND", observedAt: new Date("2026-09-30T03:31:59.787Z"),
      rawSummary: { providerExecution: "RUNNABLE_PROVIDER_CHECK", providerObservedAt: "2026-09-30T03:31:59.691Z", visibleSlotCount: 17, playerEligibleSlotCount: 17 },
    };
    const storedSearch = {
      id: "search-1", status: "PAUSED", alertGeneration: 3,
      ...currentSearchSettings(), matches: [],
      createdAt: new Date("2026-09-30T03:21:52.387Z"),
      statusEmailSnapshot: { schemaVersion: 1, kind: "ALERT_GENERATION_START", alertGeneration: 3, generationStartedAt: "2026-09-30T03:51:32.423Z" },
      lastCheckedAt: new Date("2026-09-30T03:31:59.691Z"), lastCheckOutcome: "MATCH_FOUND",
    };
    mockedPrisma.teeSearch.findMany.mockResolvedValue([storedSearch] as never);
    mockLatestProbeSnapshot(["old-probe"]);
    mockedPrisma.courseProbe.findMany.mockResolvedValue([oldProbe] as never);

    const [projected] = await listTeeSearchesForUser("user-1");

    expect(projected.probes).toEqual([]);
    expect(projected.lastCheckedAt).toBeNull();
    expect(projected.lastCheckOutcome).toBeNull();
    expect(projected.statusEmailSnapshot).toBeNull();
    expect(storedSearch.lastCheckOutcome).toBe("MATCH_FOUND");
    expect(mockedPrisma.teeSearch.update).not.toHaveBeenCalled();
    expect(oldProbe.rawSummary.visibleSlotCount).toBe(17);
  });

  it("projects earlier same-intent setup proof without exposing prior-generation inventory", async () => {
    const setupStartedAt = new Date("2026-07-01T11:49:00Z");
    const observedAt = new Date("2026-07-01T11:50:00Z");
    const stored = { ...currentSearchSettings(), id: "search-1", mode: "OUTDOOR", status: "ACTIVE", matches: [],
      alertGeneration: 1, setupStartedAt, lastCheckedAt: observedAt,
      statusEmailSnapshot: { schemaVersion: 1, kind: "ALERT_GENERATION_START", alertGeneration: 1, generationStartedAt: "2026-07-01T11:59:00Z" },
      preferences: [{ courseId: "course-1", offeringId: null, course: { id: "course-1", ...currentCourseSettings } }],
    };
    const probe = { id: "confirmed-setup", teeSearchId: stored.id, courseId: "course-1", offeringId: null,
      outcome: "MATCH_FOUND", observedAt, rawSummary: { providerExecution: "RUNNABLE_PROVIDER_CHECK",
        providerObservedAt: observedAt.toISOString(), visibleSlotCount: 17 } };
    mockedPrisma.teeSearch.findMany.mockResolvedValue([stored] as never);
    mockLatestProbeSnapshot([probe.id]);
    mockedPrisma.courseProbe.findMany.mockResolvedValue([probe] as never);
    const [projected] = await listTeeSearchesForUser("user-1");
    expect(projected.preferences[0]).toMatchObject({ setupDeadlineAt: new Date("2026-07-01T12:04:00Z"),
      setupProbe: { outcome: "MATCH_FOUND", observedAt, rawSummary: null } });
    expect(projected).toMatchObject({ probes: [], matches: [], lastCheckedAt: null });
    mockedPrisma.teeSearch.findMany.mockResolvedValue([{ ...stored, setupStartedAt: null }] as never);
    expect((await listTeeSearchesForUser("user-1"))[0].preferences[0].setupProbe).toBeUndefined();
  });
  it("hides the old date from a paused dashboard search while retaining its durable match", async () => {
    const storedMatch = confirmedDateEditMatch();
    const storedSearch = {
      id: "search-1", status: "PAUSED", statusEmailSnapshot: null,
      ...currentSearchSettings(),
      date: new Date("2026-09-30T00:00:00.000Z"), startTime: "10:00", endTime: "14:00",
      matches: [storedMatch],
    };
    mockedPrisma.teeSearch.findMany.mockResolvedValue([storedSearch] as never);
    mockLatestProbeSnapshot();

    const [projected] = await listTeeSearchesForUser("user-1");

    expect(projected.matches).toEqual([]);
    expect(projected.status).toBe("PAUSED");
    expect(storedSearch.matches).toEqual([storedMatch]);
    expect(storedMatch.availabilityStatus).toBe("AVAILABLE");
    expect(storedMatch.alertStatus).toBe("SENT");
  });

  it("keeps a current-window confirmed match visible while the alert is paused", async () => {
    mockedPrisma.teeSearch.findMany.mockResolvedValue([{
      id: "search-1", status: "PAUSED", statusEmailSnapshot: null,
      ...currentSearchSettings(),
      date: new Date("2026-09-30T00:00:00.000Z"), startTime: "10:00", endTime: "14:00",
      matches: [confirmedDateEditMatch("2026-09-30T14:00:00.000Z")],
    }] as never);
    mockLatestProbeSnapshot();

    const [projected] = await listTeeSearchesForUser("user-1");

    expect(projected.matches).toHaveLength(1);
    expect(projected.matches[0].startsAt).toEqual(new Date("2026-09-30T14:00:00.000Z"));
    expect(projected.matches[0].course).not.toHaveProperty("monitoringStatus");
  });

  it("keeps the generation clock marker out of the public search shape", async () => {
    mockedPrisma.teeSearch.findMany.mockResolvedValue([
      {
        id: "search-1",
        statusEmailSnapshot: {
          schemaVersion: 1,
          kind: "ALERT_GENERATION_START",
          alertGeneration: 3,
          generationStartedAt: "2026-08-11T20:00:00.000Z",
        },
        preferences: [],
        matches: [],
      },
    ] as never);
    mockLatestProbeSnapshot();

    const searches = await listTeeSearchesForUser("user-1");

    expect(searches[0]?.statusEmailSnapshot).toBeNull();
  });

  it("unwraps a durable generation envelope to the legacy public snapshot", async () => {
    const courseSnapshot = [
      { courseId: "course-1", courseName: "Course", state: "checking" },
    ];
    mockedPrisma.teeSearch.findMany.mockResolvedValue([
      {
        id: "search-1",
        statusEmailSnapshot: {
          schemaVersion: 1,
          kind: "ALERT_GENERATION_STATUS",
          alertGeneration: 3,
          generationStartedAt: "2026-08-11T20:00:00.000Z",
          courseSnapshot,
        },
        preferences: [],
        matches: [],
      },
    ] as never);
    mockLatestProbeSnapshot();

    const searches = await listTeeSearchesForUser("user-1");

    expect(searches[0]?.statusEmailSnapshot).toEqual(courseSnapshot);
  });

  it("preserves stale match rows durably while hiding them after newer failure evidence", async () => {
    const confirmedAt = new Date("2026-08-31T14:00:00.000Z");
    const failedAt = new Date("2026-08-31T14:01:00.000Z");
    const currentMatch = {
      id: "match-current",
      ...currentSlotSettings,
      availabilityStatus: "AVAILABLE",
      lastConfirmedAt: confirmedAt,
      course: {
        id: "course-current",
        ...currentCourseSettings,
        monitoringStatus: {
          lastSuccessfulAt: confirmedAt,
          lastFailureAt: new Date("2026-08-31T13:59:00.000Z"),
        },
      },
    };
    const staleMatch = {
      id: "match-stale",
      ...currentSlotSettings,
      availabilityStatus: "AVAILABLE",
      lastConfirmedAt: confirmedAt,
      course: {
        id: "course-stale",
        ...currentCourseSettings,
        monitoringStatus: {
          lastSuccessfulAt: confirmedAt,
          lastFailureAt: failedAt,
        },
      },
    };
    const persistedSearch = {
      id: "search-1",
      statusEmailSnapshot: null,
      ...currentSearchSettings(["course-current", "course-stale"]),
      matches: [currentMatch, staleMatch],
    };
    mockedPrisma.teeSearch.findMany.mockResolvedValue([
      persistedSearch,
    ] as never);
    mockLatestProbeSnapshot();

    const searches = await listTeeSearchesForUser("user-1");

    expect(persistedSearch.matches).toHaveLength(2);
    expect(searches[0]?.matches).toEqual([
      expect.objectContaining({
        id: "match-current",
        course: { id: "course-current", ...currentCourseSettings },
      }),
    ]);
    expect(searches[0]?.matches[0]?.course).not.toHaveProperty(
      "monitoringStatus",
    );
  });

  it.each(["FINAL_MANUAL", "FINAL_TECHNICAL", "FINAL_IDENTITY"] as const)(
    "hides a legacy AVAILABLE match after the course reaches %s",
    async (state) => {
      const confirmedAt = new Date("2026-08-31T14:00:00.000Z");
      const persistedMatch = {
        id: "legacy-final-match",
        ...currentSlotSettings,
        availabilityStatus: "AVAILABLE",
        lastConfirmedAt: confirmedAt,
        course: {
          id: "course-final",
          ...currentCourseSettings,
          monitoringStatus: {
            state,
            lastSuccessfulAt: confirmedAt,
            lastFailureAt: null,
          },
        },
      };
      mockedPrisma.teeSearch.findMany.mockResolvedValue([
        {
          id: "search-1",
          statusEmailSnapshot: null,
          ...currentSearchSettings(["course-final"]),
          matches: [persistedMatch],
        },
      ] as never);
      mockLatestProbeSnapshot();

      const searches = await listTeeSearchesForUser("user-1");

      expect(searches[0]?.matches).toEqual([]);
    },
  );

  it.each(["FRESH_UNCONSUMED", "EXPIRED_UNCONSUMED"] as const)(
    "hides a current durable match after a newer %s local-reader completion",
    async (state) => {
      const confirmedAt = new Date("2026-08-31T14:00:00.000Z");
      const providerObservedAt = new Date("2026-08-31T14:01:00.000Z");
      const persistedMatch = {
        id: "match-reader-stale",
        ...currentSlotSettings,
        availabilityStatus: "AVAILABLE",
        lastConfirmedAt: confirmedAt,
        course: {
          id: "course-1",
          ...currentCourseSettings,
          monitoringStatus: {
            lastSuccessfulAt: confirmedAt,
            lastFailureAt: new Date("2026-08-31T13:59:00.000Z"),
          },
        },
      };
      const persistedSearch = {
        id: "search-1",
        statusEmailSnapshot: null,
        ...currentSearchSettings(),
        matches: [persistedMatch],
      };
      mockedPrisma.teeSearch.findMany.mockResolvedValue([
        persistedSearch,
      ] as never);
      mockLatestProbeSnapshot();
      localReaderServiceMocks.getNewestCompletedLocalReaderProviderObservationsInTransaction.mockResolvedValue(
        new Map([
          [
            "course-1",
            {
              providerObservedAt,
              resultExpiresAt: new Date("2026-08-31T14:11:00.000Z"),
              state,
            },
          ],
        ]),
      );

      const searches = await listTeeSearchesForUser("user-1");

      expect(persistedSearch.matches).toEqual([persistedMatch]);
      expect(searches[0]?.matches).toEqual([]);
      expect(
        localReaderServiceMocks.getNewestCompletedLocalReaderProviderObservationsInTransaction,
      ).toHaveBeenCalledWith(prisma, ["course-1"]);
      expect(
        providerObservationMocks.getCourseProviderObservationFencesInTransaction,
      ).toHaveBeenCalledWith(prisma, ["course-1"]);
      expect(mockedPrisma.$transaction.mock.calls[0]?.[1]).toEqual({
        isolationLevel: "RepeatableRead",
      });
    },
  );

  it.each(["FRESH_UNCONSUMED", "EXPIRED_UNCONSUMED"] as const)(
    "hides the visible match when an independent equal-millisecond reader source remains %s after a sibling was consumed",
    async (state) => {
      const confirmedAt = new Date("2026-08-31T14:00:00.000Z");
      mockedPrisma.teeSearch.findMany.mockResolvedValue([
        {
          id: "search-1",
          statusEmailSnapshot: null,
          ...currentSearchSettings(),
          matches: [
            {
              id: "match-reader-equal",
              ...currentSlotSettings,
              availabilityStatus: "AVAILABLE",
              lastConfirmedAt: confirmedAt,
              course: {
                id: "course-1",
                ...currentCourseSettings,
                monitoringStatus: {
                  lastSuccessfulAt: confirmedAt,
                  lastFailureAt: null,
                },
              },
            },
          ],
        },
      ] as never);
      mockLatestProbeSnapshot();
      localReaderServiceMocks.getNewestCompletedLocalReaderProviderObservationsInTransaction.mockResolvedValue(
        new Map([
          [
            "course-1",
            {
              providerObservedAt: confirmedAt,
              resultExpiresAt: new Date("2026-08-31T14:10:00.000Z"),
              state,
            },
          ],
        ]),
      );

      const searches = await listTeeSearchesForUser("user-1");

      expect(searches[0]?.matches).toEqual([]);
    },
  );

  it("shows the current match after explicit local-reader source consumption", async () => {
    const confirmedAt = new Date("2026-08-31T14:00:00.000Z");
    mockedPrisma.teeSearch.findMany.mockResolvedValue([
      {
        id: "search-1",
        statusEmailSnapshot: null,
        ...currentSearchSettings(),
        matches: [
          {
            id: "match-reader-consumed",
            ...currentSlotSettings,
            availabilityStatus: "AVAILABLE",
            lastConfirmedAt: confirmedAt,
            course: {
              id: "course-1",
              ...currentCourseSettings,
              monitoringStatus: {
                lastSuccessfulAt: confirmedAt,
                lastFailureAt: null,
              },
            },
          },
        ],
      },
    ] as never);
    mockLatestProbeSnapshot();
    localReaderServiceMocks.getNewestCompletedLocalReaderProviderObservationsInTransaction.mockResolvedValue(
      new Map([
        [
          "course-1",
          {
            providerObservedAt: new Date("2026-08-31T14:01:00.000Z"),
            resultExpiresAt: new Date("2026-08-31T14:10:00.000Z"),
            state: "CONSUMED",
          },
        ],
      ]),
    );

    const searches = await listTeeSearchesForUser("user-1");

    expect(searches[0]?.matches).toEqual([
      expect.objectContaining({ id: "match-reader-consumed" }),
    ]);
  });

  it("hides a current match for any extant unreleased provider marker", async () => {
    const confirmedAt = new Date("2026-08-31T14:00:00.000Z");
    mockedPrisma.teeSearch.findMany.mockResolvedValue([
      {
        id: "search-1",
        statusEmailSnapshot: null,
        ...currentSearchSettings(),
        matches: [
          {
            id: "match-marker-stale",
            ...currentSlotSettings,
            availabilityStatus: "AVAILABLE",
            lastConfirmedAt: confirmedAt,
            course: {
              id: "course-1",
              ...currentCourseSettings,
              monitoringStatus: {
                lastSuccessfulAt: confirmedAt,
                lastFailureAt: null,
              },
            },
          },
        ],
      },
    ] as never);
    mockLatestProbeSnapshot();
    providerObservationMocks.getCourseProviderObservationFencesInTransaction.mockResolvedValue(
      new Map([
        [
          "course-1",
          {
            observationStartedAt: new Date("2026-08-31T13:59:59.999Z"),
            leaseExpiresAt: new Date("2026-08-31T14:20:00.000Z"),
            retryUntil: new Date("2026-08-31T14:30:00.000Z"),
            state: "EXPIRED_TERMINAL",
          },
        ],
      ]),
    );

    const searches = await listTeeSearchesForUser("user-1");

    expect(searches[0]?.matches).toEqual([]);
    expect(
      localReaderServiceMocks.getNewestCompletedLocalReaderProviderObservationsInTransaction,
    ).toHaveBeenCalledWith(prisma, ["course-1"]);
    expect(
      providerObservationMocks.getCourseProviderObservationFencesInTransaction,
    ).toHaveBeenCalledWith(prisma, ["course-1"]);
    expect(mockedPrisma.$transaction.mock.calls[0]?.[1]).toEqual({
      isolationLevel: "RepeatableRead",
    });
  });

  it("returns the newest probe for every selected course after repeated multi-course checks", async () => {
    mockedPrisma.teeSearch.findMany.mockResolvedValue([
      {
        id: "search-1",
        alertGeneration: 0,
        createdAt: new Date("2026-07-27T17:00:00.000Z"),
        statusEmailSnapshot: null,
        preferences: [
          { course: { id: "course-1" } },
          { course: { id: "course-2" } },
          { course: { id: "course-3" } },
          { course: { id: "course-4" } },
          { course: { id: "course-5" } },
        ],
        matches: [],
      },
    ] as never);
    mockLatestProbeSnapshot([
      "probe-course-1-latest", "probe-course-2-latest", "probe-course-3-latest",
      "probe-course-4-unchanged", "probe-course-5-unchanged",
    ]);
    mockedPrisma.courseProbe.findMany.mockResolvedValue([
      {
        id: "probe-course-3-latest",
        teeSearchId: "search-1",
        courseId: "course-3",
        outcome: "FETCH_FAILED",
        observedAt: new Date("2026-07-27T17:19:31.000Z"),
      },
      {
        id: "probe-course-2-latest",
        teeSearchId: "search-1",
        courseId: "course-2",
        outcome: "MATCH_FOUND",
        observedAt: new Date("2026-07-27T17:19:30.000Z"),
        rawSummary: { providerExecution: "RUNNABLE_PROVIDER_CHECK", providerObservedAt: "2026-07-27T17:19:29.000Z" },
      },
      {
        id: "probe-course-1-latest",
        teeSearchId: "search-1",
        courseId: "course-1",
        outcome: "MATCH_FOUND",
        observedAt: new Date("2026-07-27T17:19:29.000Z"),
        rawSummary: { providerExecution: "RUNNABLE_PROVIDER_CHECK", providerObservedAt: "2026-07-27T17:19:28.000Z" },
      },
      {
        id: "probe-course-5-unchanged",
        teeSearchId: "search-1",
        courseId: "course-5",
        outcome: "NEEDS_ADAPTER",
        observedAt: new Date("2026-07-27T17:15:27.000Z"),
      },
      {
        id: "probe-course-4-unchanged",
        teeSearchId: "search-1",
        courseId: "course-4",
        outcome: "NEEDS_ADAPTER",
        observedAt: new Date("2026-07-27T17:15:26.000Z"),
      },
    ] as never);

    const searches = await listTeeSearchesForUser("user-1");

    expect(mockedPrisma.teeSearch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "user-1" },
        include: expect.objectContaining({ probes: false }),
      }),
    );
    expect(mockedPrisma.courseProbe.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: {
            in: [
              "probe-course-1-latest",
              "probe-course-2-latest",
              "probe-course-3-latest",
              "probe-course-4-unchanged",
              "probe-course-5-unchanged",
            ],
          },
        },
      }),
    );
    expect(searches[0]?.probes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          courseId: "course-1",
          outcome: "MATCH_FOUND",
        }),
        expect.objectContaining({
          courseId: "course-2",
          outcome: "MATCH_FOUND",
        }),
        expect.objectContaining({
          courseId: "course-3",
          outcome: "FETCH_FAILED",
        }),
        expect.objectContaining({
          courseId: "course-4",
          outcome: "NEEDS_ADAPTER",
        }),
        expect.objectContaining({
          courseId: "course-5",
          outcome: "NEEDS_ADAPTER",
        }),
      ]),
    );
    expect(searches[0]?.probes).toHaveLength(5);
  });
});

describe("createTeeSearchForUser", () => {
  it("persists Glen's canonical id even when the shared place belongs to Knolls", async () => {
    databaseSaveTime = new Date("2026-07-01T11:55:00.000Z");
    const group = { rootCourseId: "knolls", courseIds: ["knolls", "glen"] };
    const root = { id: "knolls", googlePlaceId: "tashua-place", name: "Tashua Knolls", isPublic: true, automationEligibility: "BLOCKED", timeZone: "America/New_York", layoutHoleCounts: [18], layoutHolesVerifiedAt: new Date("2026-07-01"), bookingMetadata: { sharedFacility: group } };
    const glen = { ...root, id: "glen", googlePlaceId: null, name: "Tashua Glen", automationEligibility: "ALLOWED", layoutHoleCounts: [9] };
    mockedPrisma.course.findUnique.mockImplementation(async args => args.where.id === "glen" ? glen as never : root as never);
    mockedPrisma.teeSearch.create.mockResolvedValue({ id: "shared-search" } as never);
    await createTeeSearchForUser("owner", {
      mode: "OUTDOOR", date: "2027-08-15", startTime: "08:00", endTime: "11:00", players: 4,
      userTimeZone: "America/New_York", cadenceMinutes: 5, additionalEmails: ["friend@example.com"], requestedLayoutHoles: 9,
      courses: [{ courseId: "glen", googlePlaceId: "tashua-place", name: "Tashua Glen", rank: 1, latitude: 41.24, longitude: -73.2 }],
    });
    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      userId: "owner", createdAt: databaseSaveTime, setupStartedAt: databaseSaveTime,
      additionalEmails: ["friend@example.com"], preferences: { create: [{ rank: 1, course: { connect: { id: "glen" } } }] },
    }) }));
  });

  it.each(["wrong-place", "missing-group", "private-root"])("rejects %s instead of silently saving Knolls for a Glen selection", async mode => {
    const group = { rootCourseId: "knolls", courseIds: ["knolls", "glen"] };
    const root = { id: "knolls", googlePlaceId: "tashua-place", isPublic: mode !== "private-root", bookingMetadata: mode === "missing-group" ? {} : { sharedFacility: group } };
    const child = { id: "glen", googlePlaceId: null, isPublic: true, bookingMetadata: { sharedFacility: group } };
    mockedPrisma.course.findUnique.mockImplementation(async args => args.where.id === "glen" ? child as never : root as never);
    await expect(createTeeSearchForUser("owner", {
      mode: "OUTDOOR", date: "2027-08-15", startTime: "08:00", endTime: "11:00", players: 4,
      userTimeZone: "America/New_York", cadenceMinutes: 5, additionalEmails: [],
      courses: [{ courseId: "glen", googlePlaceId: mode === "wrong-place" ? "foreign" : "tashua-place", name: "Tashua Glen", rank: 1, latitude: 41.24, longitude: -73.2 }],
    })).rejects.toThrow(/details do not match/);
    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mockedPrisma.course.findMany.mockResolvedValue([]);
    mockedPrisma.course.update.mockResolvedValue({ id: "course-1" } as never);
    mockedPrisma.googlePlaceReview.findMany.mockResolvedValue([]);
    mockQueue(0);
    mockedPrisma.courseOffering.findMany.mockReset().mockResolvedValue([]);
    mockedPrisma.courseOffering.upsert.mockReset();
    simulatorDemandMocks.getSimulatorVenueForDemand.mockReset();
  });

  it("persists simulator demand from canonical verified offering duration without party-capacity filtering", async () => {
    databaseSaveTime = new Date("2026-07-01T12:05:00.000Z");
    const offering = {
      id: "sim-1", courseId: "venue-1", kind: "SIMULATOR", active: true,
      publicAccessStatus: "PUBLIC", bookingUrl: "https://venue.example/book",
      evidenceUrl: "https://venue.example/simulator", verifiedAt: new Date("2026-07-01"),
      maxPartySize: 2, supportedDurationsMinutes: [60, 120],
      course: { id: "venue-1", googlePlaceId: "place-1", timeZone: "America/New_York" },
    };
    mockedPrisma.courseOffering.findMany.mockResolvedValue([offering] as never);
    mockedPrisma.teeSearch.create.mockResolvedValue({ id: "sim-search" } as never);
    const input = {
      mode: "SIMULATOR" as const, durationMinutes: 120, date: "2027-08-15",
      startTime: "13:00", endTime: "17:00", userTimeZone: "America/New_York",
      players: 4, cadenceMinutes: 5, additionalEmails: [],
      courses: [{ offeringId: "sim-1", courseId: "venue-1", googlePlaceId: "place-1",
        name: "Venue", latitude: 41, longitude: -73, rank: 1 }],
    };
    await createTeeSearchForUser("user-1", input);
    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        mode: "SIMULATOR", durationMinutes: 120, createdAt: databaseSaveTime, setupStartedAt: databaseSaveTime,
        preferences: { create: [expect.objectContaining({
          course: { connect: { id: "venue-1" } },
          offering: { connect: { id: "sim-1" } },
        })] },
      }),
    }));
    await expect(createTeeSearchForUser("user-1", { ...input, players: 9 })).rejects.toThrow(/1 to 4 players/i);
    await createTeeSearchForUser("user-1", { ...input, durationMinutes: 90 });
    expect(mockedPrisma.teeSearch.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ durationMinutes: 90 }),
    }));
    await createTeeSearchForUser("user-1", { ...input, durationMinutes: undefined });
    expect(mockedPrisma.teeSearch.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ durationMinutes: 60 }),
    }));
    await createTeeSearchForUser("user-1", { ...input, durationMinutes: null });
    expect(mockedPrisma.teeSearch.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ durationMinutes: null }),
    }));
    await expect(createTeeSearchForUser("user-1", { ...input, startTime: "13:00", endTime: "14:00" }))
      .rejects.toThrow(/time window long enough/i);
    expect(mockedPrisma.googlePlaceReview.findMany).toHaveBeenCalled();
  });

  const pendingSimulatorInput = {
    mode: "SIMULATOR" as const, date: "2027-08-15", startTime: "13:00", endTime: "17:00",
    players: 4, cadenceMinutes: 15, additionalEmails: [],
    courses: [{ googlePlaceId: "pending-simulator", name: "Client supplied venue", rank: 1,
      latitude: 0, longitude: 0, publicAccessStatus: "PUBLIC" as const,
      website: "http://127.0.0.1/admin", timeZone: "Asia/Tokyo", distanceMeters: 500 }],
  };

  function pendingSimulatorOffering() {
    return {
      id: "pending-offering", courseId: "physical-venue", kind: "SIMULATOR", active: true,
      publicAccessStatus: "UNVERIFIED", bookingUrl: "https://official-venue.example/" as string | null,
      evidenceUrl: null, verifiedAt: null, supportedDurationsMinutes: [],
      course: { id: "physical-venue", googlePlaceId: "pending-simulator",
        name: "Official Indoor Golf", latitude: 41.3, longitude: -73.2,
        timeZone: "America/New_York", isPublic: true, detectedPlatform: "TEEITUP" },
    };
  }

  function mockPendingSimulatorCreation(website: string | null = "https://official-venue.example/") {
    const offering = pendingSimulatorOffering();
    offering.bookingUrl = website;
    simulatorDemandMocks.getSimulatorVenueForDemand.mockResolvedValue({
      googlePlaceId: "pending-simulator", name: "Official Indoor Golf", address: "10 Main St",
      latitude: 41.3, longitude: -73.2, timeZone: "America/New_York", website: website ?? undefined,
    });
    mockedPrisma.course.findUnique.mockResolvedValue(null);
    mockedPrisma.course.upsert.mockResolvedValue(offering.course as never);
    mockedPrisma.courseOffering.upsert.mockResolvedValue(offering as never);
    mockedPrisma.courseOffering.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([offering] as never);
    mockedPrisma.teeSearch.create.mockResolvedValue({ id: "pending-search" } as never);
    return offering;
  }

  it("creates same-day simulator demand through midnight only while a full session remains", async () => {
    vi.setSystemTime(new Date("2026-10-09T21:00:00.000Z"));
    mockPendingSimulatorCreation();
    await createTeeSearchForUser("owner-1", { ...pendingSimulatorInput,
      date: "2026-10-09", startTime: "18:00", endTime: "24:00" });
    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ date: new Date("2026-10-09T00:00:00.000Z"), endTime: "24:00" }),
    }));
    vi.setSystemTime(new Date("2026-10-10T03:00:00.001Z"));
    await expect(createTeeSearchForUser("owner-1", { ...pendingSimulatorInput,
      date: "2026-10-09", startTime: "18:00", endTime: "24:00" }))
      .rejects.toThrow(/complete session still available/);
    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledTimes(1);
  });

  it("saves newly discovered simulator demand from server-owned identity without claiming rental proof", async () => {
    mockPendingSimulatorCreation();
    await createTeeSearchForUser("owner-1", pendingSimulatorInput);
    expect(simulatorDemandMocks.getSimulatorVenueForDemand).toHaveBeenCalledWith("pending-simulator", expect.anything());
    expect(mockedPrisma.course.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { googlePlaceId: "pending-simulator" }, update: {},
      create: expect.objectContaining({ name: "Official Indoor Golf", latitude: 41.3, longitude: -73.2,
        website: "https://official-venue.example/", timeZone: "America/New_York", isPublic: null }),
    }));
    const courseCreate = mockedPrisma.course.upsert.mock.calls[0][0].create;
    expect(courseCreate).not.toHaveProperty("detectedPlatform");
    expect(courseCreate).not.toHaveProperty("layoutHoleCounts");
    expect(mockedPrisma.courseOffering.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { courseId_kind: { courseId: "physical-venue", kind: "SIMULATOR" } }, update: {},
      create: expect.objectContaining({ publicAccessStatus: "UNVERIFIED", supportedDurationsMinutes: [],
        bookingUrl: "https://official-venue.example/", monitoringState: "UNKNOWN", automationEligibility: "UNKNOWN" }),
    }));
    const offeringCreate = mockedPrisma.courseOffering.upsert.mock.calls[0][0].create;
    expect(offeringCreate).not.toHaveProperty("verifiedAt");
    expect(offeringCreate).not.toHaveProperty("evidenceUrl");
    expect(offeringCreate).not.toHaveProperty("providerMetadata");
    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      userId: "owner-1", mode: "SIMULATOR", durationMinutes: 60,
      preferences: { create: [expect.objectContaining({ course: { connect: { id: "physical-venue" } },
        offering: { connect: { id: "pending-offering" } }, distanceMetersAtSelection: 500 })] },
    }) }));
    expect(mockedPrisma.course.update).not.toHaveBeenCalled();
  });

  it("saves source-missing simulator demand with no invented booking link", async () => {
    mockPendingSimulatorCreation(null);
    // Undefined is the explicit provider response here, not a client URL fallback.
    simulatorDemandMocks.getSimulatorVenueForDemand.mockResolvedValue({
      googlePlaceId: "pending-simulator", name: "Official Indoor Golf", latitude: 41.3,
      longitude: -73.2, timeZone: "America/New_York",
    });
    await createTeeSearchForUser("owner-1", pendingSimulatorInput);
    expect(mockedPrisma.courseOffering.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ bookingUrl: null, publicAccessStatus: "UNVERIFIED" }),
    }));
  });

  it("reuses pending offerings without evidence or supported durations and preserves outdoor knowledge", async () => {
    const offering = pendingSimulatorOffering();
    mockedPrisma.courseOffering.findMany.mockResolvedValue([offering] as never);
    mockedPrisma.teeSearch.create.mockResolvedValue({ id: "pending-search" } as never);
    await createTeeSearchForUser("owner-1", pendingSimulatorInput);
    expect(simulatorDemandMocks.getSimulatorVenueForDemand).not.toHaveBeenCalled();
    expect(mockedPrisma.course.upsert).not.toHaveBeenCalled();
    expect(mockedPrisma.courseOffering.upsert).not.toHaveBeenCalled();
    expect(mockedPrisma.course.update).not.toHaveBeenCalled();
    expect(offering.course).toMatchObject({ isPublic: true, detectedPlatform: "TEEITUP" });
  });

  it.each([
    { accessOverride: "VERIFIED_PRIVATE", classification: "MEMBERS_ONLY_SIMULATOR" },
    { accessOverride: "VERIFIED_NON_COURSE", classification: "DRIVING_RANGE" },
  ])("rejects exact non-rental review %s before resolving or saving", async (review) => {
    mockedPrisma.googlePlaceReview.findMany.mockResolvedValue([{ ...review, googlePlaceId: "pending-simulator",
      active: true, updatedAt: new Date(), canonicalPlaceId: null }] as never);
    mockedPrisma.courseOffering.findMany.mockResolvedValue([]);
    await expect(createTeeSearchForUser("owner-1", pendingSimulatorInput)).rejects.toThrow(/not a public simulator/i);
    expect(simulatorDemandMocks.getSimulatorVenueForDemand).not.toHaveBeenCalled();
    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
  });

  it("refuses an offering withdrawn between discovery and persistence", async () => {
    const offering = pendingSimulatorOffering();
    mockedPrisma.courseOffering.findMany.mockResolvedValueOnce([offering] as never)
      .mockResolvedValueOnce([{ ...offering, publicAccessStatus: "NOT_PUBLIC" }] as never);
    await expect(createTeeSearchForUser("owner-1", pendingSimulatorInput)).rejects.toThrow(/no longer available/i);
    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
  });

  it("preserves concurrent offering verification when upsert returns an existing reviewed rental", async () => {
    const offering = mockPendingSimulatorCreation();
    const reviewed = { ...offering, publicAccessStatus: "PUBLIC", supportedDurationsMinutes: [120],
      evidenceUrl: "https://official-venue.example/rentals", verifiedAt: new Date() };
    mockedPrisma.courseOffering.upsert.mockResolvedValue(reviewed as never);
    mockedPrisma.courseOffering.findMany.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([reviewed] as never);
    await createTeeSearchForUser("owner-1", pendingSimulatorInput);
    expect(mockedPrisma.courseOffering.upsert.mock.calls[0][0].update).toEqual({});
    expect(mockedPrisma.teeSearch.create).toHaveBeenCalled();
    expect(reviewed).toMatchObject({ publicAccessStatus: "PUBLIC", supportedDurationsMinutes: [120] });
  });

  it("adds only an unverified simulator offering to an existing physical outdoor course", async () => {
    const offering = mockPendingSimulatorCreation();
    const outdoor = { ...offering.course, isPublic: true, detectedPlatform: "TEEITUP",
      bookingMetadata: { courseId: "physical-18" }, layoutHoleCounts: [18],
      detectedBookingUrl: "https://outdoor.example/tee-times", automationEligibility: "ALLOWED" };
    mockedPrisma.course.findUnique.mockResolvedValue(outdoor as never);
    mockedPrisma.course.upsert.mockResolvedValue(outdoor as never);
    await createTeeSearchForUser("owner-1", pendingSimulatorInput);
    expect(mockedPrisma.course.upsert.mock.calls[0][0].update).toEqual({});
    expect(mockedPrisma.course.update).not.toHaveBeenCalled();
    expect(outdoor).toMatchObject({ isPublic: true, detectedPlatform: "TEEITUP", layoutHoleCounts: [18],
      detectedBookingUrl: "https://outdoor.example/tee-times", bookingMetadata: { courseId: "physical-18" } });
  });

  it("rejects two provider aliases for the same simulator before writing demand", async () => {
    const offering = pendingSimulatorOffering();
    mockedPrisma.googlePlaceReview.findMany.mockResolvedValue([{ googlePlaceId: "simulator-alias",
      canonicalPlaceId: "pending-simulator", classification: "INDOOR_SIMULATOR",
      accessOverride: "VERIFIED_NON_COURSE", active: true, updatedAt: new Date() }] as never);
    mockedPrisma.courseOffering.findMany.mockResolvedValue([offering] as never);
    await expect(createTeeSearchForUser("owner-1", { ...pendingSimulatorInput, courses: [
      pendingSimulatorInput.courses[0], { ...pendingSimulatorInput.courses[0], googlePlaceId: "simulator-alias", rank: 2 },
    ] })).rejects.toThrow(/distinct simulator/i);
    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
    expect(mockedPrisma.course.upsert).not.toHaveBeenCalled();
  });

  it("refuses an exact review retargeted while the provider identity is being resolved", async () => {
    mockPendingSimulatorCreation();
    mockedPrisma.googlePlaceReview.findMany.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([{
      googlePlaceId: "pending-simulator", canonicalPlaceId: "different-physical-venue",
      classification: "INDOOR_SIMULATOR", accessOverride: "VERIFIED_NON_COURSE", active: true,
    }] as never);
    await expect(createTeeSearchForUser("owner-1", pendingSimulatorInput)).rejects.toThrow(/venue changed/i);
    expect(mockedPrisma.course.upsert).not.toHaveBeenCalled();
    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
  });

  it("rejects an offering-only selection when a new canonical review proves members-only access", async () => {
    const offering = pendingSimulatorOffering();
    mockedPrisma.courseOffering.findMany.mockResolvedValue([offering] as never);
    mockedPrisma.googlePlaceReview.findMany.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([
      { googlePlaceId: "pending-simulator", canonicalPlaceId: "members-only-canonical",
        classification: "INDOOR_SIMULATOR", accessOverride: "VERIFIED_NON_COURSE", active: true },
      { googlePlaceId: "members-only-canonical", canonicalPlaceId: null,
        classification: "MEMBERS_ONLY_SIMULATOR", accessOverride: null, active: true },
    ] as never);
    await expect(createTeeSearchForUser("owner-1", { ...pendingSimulatorInput,
      courses: [{ offeringId: "pending-offering", name: "Venue", latitude: 41.3, longitude: -73.2, rank: 1 }],
    })).rejects.toThrow(/not a public simulator/i);
    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
  });

  it("accepts the next course-local date after UTC midnight and ignores the submitted timezones", async () => {
    vi.setSystemTime(new Date("2026-09-30T03:16:30.000Z"));
    mockedPrisma.course.findUnique.mockResolvedValue(null);
    mockedPrisma.teeSearch.create.mockResolvedValue({ id: "search-1" } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-09-30",
      startTime: "10:00",
      endTime: "14:00",
      userTimeZone: "Asia/Tokyo",
      players: 2,
      cadenceMinutes: 5,
      courses: [{
        name: "Oak Hills Park Golf Course", latitude: 41.11, longitude: -73.46,
        timeZone: "Asia/Tokyo", rank: 1,
      }],
    });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ date: new Date("2026-09-30T00:00:00.000Z"),
        preferences: { create: [expect.objectContaining({ course: {
          connectOrCreate: expect.objectContaining({ create: expect.objectContaining({ timeZone: "America/New_York" }) }),
        } })] },
      }),
    }));
  });

  it.each(["2026-09-29", "2026-09-28"])("rejects local same-day or past creation %s before persisting", async (date) => {
    vi.setSystemTime(new Date("2026-09-30T03:16:30.000Z"));
    mockedPrisma.course.findUnique.mockResolvedValue(null);
    await expect(createTeeSearchForUser("user-1", {
      date, startTime: "10:00", endTime: "14:00", players: 2, cadenceMinutes: 5,
      courses: [{ name: "Eastern Course", latitude: 41.11, longitude: -73.46, rank: 1 }],
    })).rejects.toThrow(/future/);
    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
    expect(mockedPrisma.course.update).not.toHaveBeenCalled();
  });

  it("uses the persisted canonical timezone instead of tampered client coordinates", async () => {
    vi.setSystemTime(new Date("2026-09-30T03:16:30.000Z"));
    mockedPrisma.course.findUnique.mockResolvedValue({
      id: "canonical-course", timeZone: "Asia/Tokyo", isPublic: true,
    } as never);

    await expect(createTeeSearchForUser("user-1", {
      date: "2026-09-30", startTime: "10:00", endTime: "14:00",
      userTimeZone: "America/Los_Angeles", players: 2, cadenceMinutes: 5,
      courses: [{ courseId: "canonical-course", name: "Canonical Course",
        latitude: 41.11, longitude: -73.46, timeZone: "America/New_York", rank: 1 }],
    })).rejects.toThrow(/future/);
    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
  });

  it("persists a review-pending direct lookup candidate without marking it public", async () => {
    mockedPrisma.course.findUnique.mockResolvedValue(null);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2027-08-15",
      startTime: "13:00",
      endTime: "17:00",
      players: 2,
      cadenceMinutes: 15,
      courses: [
        {
          googlePlaceId: "review-pending-course",
          name: "Review Pending Golf Club",
          publicAccessStatus: "UNVERIFIED",
          website: "https://review-pending.example/",
          latitude: 41.47,
          longitude: -72.8,
          rank: 1,
        },
      ],
    });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          preferences: {
            create: [
              expect.objectContaining({
                course: {
                  connectOrCreate: expect.objectContaining({
                    create: expect.objectContaining({
                      isPublic: null,
                      website: "https://review-pending.example/",
                    }),
                  }),
                },
              }),
            ],
          },
        }),
      }),
    );
  });

  it("connects demo selections to an existing supported nearby course", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "foreup-course-1",
        name: "Tashua Knolls Golf Course",
        automationEligibility: "ALLOWED",
      },
    ]);
    mockedPrisma.course.findUnique.mockResolvedValue(null);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-08-15",
      startTime: "13:00",
      endTime: "17:00",
      userTimeZone: "America/Los_Angeles",
      players: 2,
      cadenceMinutes: 15,
      alertEmail: "GOLFER@example.com",
      additionalEmails: ["FRIEND@example.com", "friend@example.com"],
      courses: [
        {
          googlePlaceId: "tashua-knolls",
          name: "Tashua Knolls Golf Course",
          address: "40 Tashua Knolls Ln, Trumbull, CT",
          latitude: 41.242,
          longitude: -73.209,
          distanceMeters: 2092,
          rank: 1,
        },
      ],
    });

    expect(mockedPrisma.course.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            {
              automationEligibility: "ALLOWED",
              detectedPlatform: { not: "UNKNOWN" },
            },
            { automationEligibility: "BLOCKED" },
            { layoutHolesVerifiedAt: { not: null } },
          ]),
        }),
      }),
    );
    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          alertEmail: "golfer@example.com",
          additionalEmails: ["friend@example.com"],
          userTimeZone: "America/Los_Angeles",
          preferences: {
            create: [
              {
                rank: 1,
                distanceMetersAtSelection: 2092,
                course: {
                  connect: { id: "foreup-course-1" },
                },
              },
            ],
          },
        }),
      }),
    );
  });

  it("refreshes a reusable course rating without clearing it when Places omits one", async () => {
    mockedPrisma.course.findUnique.mockResolvedValue({
      id: "course-1",
      googlePlaceId: "course-place",
      name: "Example Golf Course",
      address: "1 Main St",
      latitude: 41.2,
      longitude: -72.8,
      website: null,
      phone: null,
      isPublic: true,
      automationEligibility: "ALLOWED",
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    } as never);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-08-15",
      startTime: "13:00",
      endTime: "17:00",
      players: 2,
      cadenceMinutes: 15,
      courses: [
        {
          googlePlaceId: "course-place",
          name: "Example Golf Course",
          address: "1 Main St",
          latitude: 41.2,
          longitude: -72.8,
          rating: 4.6,
          rank: 1,
        },
      ],
    });

    expect(mockedPrisma.course.update).toHaveBeenCalledWith({
      where: { id: "course-1" },
      data: {
        rating: 4.6,
        ratingObservedAt: expect.any(Date),
      },
    });

    vi.clearAllMocks();
    mockedPrisma.course.findUnique.mockResolvedValue({
      id: "course-1",
      googlePlaceId: "course-place",
      name: "Example Golf Course",
      address: "1 Main St",
      latitude: 41.2,
      longitude: -72.8,
      website: null,
      phone: null,
      isPublic: true,
      automationEligibility: "ALLOWED",
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    } as never);
    mockedPrisma.googlePlaceReview.findMany.mockResolvedValue([]);
    mockQueue(0);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-2",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-08-16",
      startTime: "13:00",
      endTime: "17:00",
      players: 2,
      cadenceMinutes: 15,
      courses: [
        {
          googlePlaceId: "course-place",
          name: "Example Golf Course",
          address: "1 Main St",
          latitude: 41.2,
          longitude: -72.8,
          rank: 1,
        },
      ],
    });

    expect(mockedPrisma.course.update).not.toHaveBeenCalled();
  });

  it("connects composite Google facility names to an existing supported nearby course", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "foreup-course-1",
        name: "Tashua Knolls Golf Course",
        automationEligibility: "ALLOWED",
      },
    ]);
    mockedPrisma.course.findUnique.mockResolvedValue(null);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-08-15",
      startTime: "13:00",
      endTime: "17:00",
      players: 2,
      cadenceMinutes: 15,
      alertEmail: "golfer@example.com",
      courses: [
        {
          googlePlaceId: "tashua-knolls-and-glen",
          name: "Tashua Knolls & Tashua Glen Golf Course",
          address: "40 Tashua Knolls Ln, Trumbull, CT",
          latitude: 41.2888889,
          longitude: -73.2494444,
          rank: 1,
        },
      ],
    });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          preferences: {
            create: [
              {
                rank: 1,
                course: {
                  connect: { id: "foreup-course-1" },
                },
              },
            ],
          },
        }),
      }),
    );
  });

  it("does not connect unrelated nearby supported courses", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "foreup-course-1",
        name: "Tashua Knolls Golf Course",
        automationEligibility: "ALLOWED",
      },
    ]);
    mockedPrisma.course.findUnique.mockResolvedValue(null);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-08-15",
      startTime: "13:00",
      endTime: "17:00",
      players: 2,
      cadenceMinutes: 15,
      alertEmail: "golfer@example.com",
      courses: [
        {
          googlePlaceId: "oak-hills",
          name: "Oak Hills Park Golf Course",
          address: "165 Fillow St, Norwalk, CT",
          latitude: 41.242,
          longitude: -73.209,
          rank: 1,
        },
      ],
    });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          preferences: {
            create: [
              expect.objectContaining({
                course: {
                  connectOrCreate: expect.objectContaining({
                    where: {
                      googlePlaceId: "oak-hills",
                    },
                  }),
                },
              }),
            ],
          },
        }),
      }),
    );
  });

  it("uses a stable manual place key when creating manual courses", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([]);
    mockedPrisma.course.findUnique.mockResolvedValue(null);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-08-15",
      startTime: "13:00",
      endTime: "17:00",
      players: 2,
      cadenceMinutes: 15,
      alertEmail: "golfer@example.com",
      courses: [
        {
          name: "Manual Public Course",
          latitude: 41.2,
          longitude: -73.2,
          rank: 1,
        },
      ],
    });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          preferences: {
            create: [
              expect.objectContaining({
                course: {
                  connectOrCreate: expect.objectContaining({
                    where: {
                      googlePlaceId: "manual-Manual Public Course-41.2--73.2",
                    },
                    create: expect.objectContaining({
                      googlePlaceId: "manual-Manual Public Course-41.2--73.2",
                      isManual: true,
                    }),
                  }),
                },
              }),
            ],
          },
        }),
      }),
    );
  });

  it("saves and revalidates a search when every selected course is technical", async () => {
    mockedPrisma.course.findUnique.mockResolvedValue({
      id: "fairview-farm",
      automationEligibility: "BLOCKED",
    } as never);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await expect(
      createTeeSearchForUser("user-1", {
        date: "2026-08-15",
        startTime: "06:00",
        endTime: "16:00",
        players: 4,
        cadenceMinutes: 5,
        alertEmail: "golfer@example.com",
        courses: [
          {
            googlePlaceId: "fairview-farm",
            name: "Fairview Farm Golf Course",
            latitude: 41.815,
            longitude: -73.071,
            rank: 1,
          },
        ],
      }),
    ).resolves.toEqual({ id: "search-1" });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledOnce();
    expect(
      courseMonitoringMocks.requestTechnicalFinalRevalidationForDemand,
    ).toHaveBeenCalledWith({
      courseIds: ["fairview-farm"],
    });
  });

  it("allows an alert containing only the exact Grassy Hill local-reader course", async () => {
    mockedPrisma.course.findUnique.mockResolvedValue({
      id: "grassy-hill",
      googlePlaceId: "grassy-hill-place",
      name: "Grassy Hill Country Club",
      address: "441 Clark Ln, Orange, CT 06477",
      latitude: 41.27,
      longitude: -73.02,
      website: "http://www.grassyhillcountryclub.com/",
      detectedBookingUrl: "https://grassyhill.cps.golf/",
      phone: null,
      isPublic: true,
      automationEligibility: "BLOCKED",
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    } as never);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await expect(
      createTeeSearchForUser("user-1", {
        date: "2026-08-15",
        startTime: "06:00",
        endTime: "16:00",
        players: 4,
        cadenceMinutes: 5,
        courses: [
          {
            courseId: "grassy-hill",
            googlePlaceId: "grassy-hill-place",
            name: "Grassy Hill Country Club",
            latitude: 41.27,
            longitude: -73.02,
            rank: 1,
          },
        ],
      }),
    ).resolves.toEqual({ id: "search-1" });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledOnce();
  });

  it("reuses a nearby official-site-only course when its Google place id changed", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "fairview-farm",
        name: "Fairview Farm Golf Course",
        automationEligibility: "BLOCKED",
      },
    ] as never);
    mockedPrisma.course.findUnique.mockResolvedValue(null);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await expect(
      createTeeSearchForUser("user-1", {
        date: "2026-08-15",
        startTime: "06:00",
        endTime: "16:00",
        players: 4,
        cadenceMinutes: 5,
        alertEmail: "golfer@example.com",
        courses: [
          {
            googlePlaceId: "replacement-fairview-place-id",
            name: "Fairview Farm Golf Course",
            latitude: 41.8151,
            longitude: -73.0711,
            rank: 1,
          },
        ],
      }),
    ).resolves.toEqual({ id: "search-1" });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledOnce();
  });

  it("reuses a blocked course when Google returns a generic label at the same location", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "fairview-farm",
        name: "Fairview Farm Golf Course",
        latitude: 41.7470436,
        longitude: -73.07518,
        automationEligibility: "BLOCKED",
      },
    ] as never);
    mockedPrisma.course.findUnique.mockResolvedValue(null);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await expect(
      createTeeSearchForUser("user-1", {
        date: "2026-08-15",
        startTime: "06:00",
        endTime: "16:00",
        players: 4,
        cadenceMinutes: 5,
        alertEmail: "golfer@example.com",
        courses: [
          {
            googlePlaceId: "generic-fairview-place-id",
            name: "Golf Course",
            latitude: 41.7478038,
            longitude: -73.074469,
            rank: 1,
          },
        ],
      }),
    ).resolves.toEqual({ id: "search-1" });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledOnce();
  });

  it("does not reuse an arbitrary blocked course for an ambiguous generic label", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "bethpage-black",
        name: "Bethpage Black Golf Course",
        latitude: 40.7445,
        longitude: -73.455,
        automationEligibility: "BLOCKED",
      },
      {
        id: "bethpage-red",
        name: "Bethpage Red Golf Course",
        latitude: 40.7435,
        longitude: -73.455,
        automationEligibility: "BLOCKED",
      },
    ] as never);
    mockedPrisma.course.findUnique.mockResolvedValue(null);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-08-15",
      startTime: "06:00",
      endTime: "16:00",
      players: 4,
      cadenceMinutes: 5,
      courses: [
        {
          googlePlaceId: "generic-bethpage",
          name: "Golf Course",
          latitude: 40.744,
          longitude: -73.455,
          rank: 1,
        },
      ],
    });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          preferences: {
            create: [
              expect.objectContaining({
                course: {
                  connectOrCreate: expect.objectContaining({
                    where: { googlePlaceId: "generic-bethpage" },
                  }),
                },
              }),
            ],
          },
        }),
      }),
    );
  });

  it("does not reuse a different numbered course at the same resort", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "pinehurst-no-4",
        name: "Pinehurst No. 4",
        latitude: 35.194,
        longitude: -79.469,
        automationEligibility: "ALLOWED",
      },
    ] as never);
    mockedPrisma.course.findUnique.mockResolvedValue(null);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-08-15",
      startTime: "06:00",
      endTime: "16:00",
      players: 4,
      cadenceMinutes: 5,
      courses: [
        {
          googlePlaceId: "pinehurst-no-2",
          name: "Pinehurst No. 2",
          latitude: 35.195,
          longitude: -79.47,
          rank: 1,
        },
      ],
    });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          preferences: {
            create: [
              expect.objectContaining({
                course: {
                  connectOrCreate: expect.objectContaining({
                    where: { googlePlaceId: "pinehurst-no-2" },
                  }),
                },
              }),
            ],
          },
        }),
      }),
    );
  });

  it("keeps a clearly identified official-site-only preference in a mixed search", async () => {
    mockedPrisma.course.findUnique.mockImplementation(async ({ where }) => {
      if ("googlePlaceId" in where && where.googlePlaceId === "fairview-farm") {
        return {
          id: "fairview-farm",
          automationEligibility: "BLOCKED",
        } as never;
      }
      if ("googlePlaceId" in where && where.googlePlaceId === "timberlin") {
        return { id: "timberlin", automationEligibility: "ALLOWED" } as never;
      }
      return null;
    });
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-08-15",
      startTime: "06:00",
      endTime: "16:00",
      players: 4,
      cadenceMinutes: 5,
      alertEmail: "golfer@example.com",
      courses: [
        {
          googlePlaceId: "fairview-farm",
          name: "Fairview Farm Golf Course",
          latitude: 41.815,
          longitude: -73.071,
          rank: 1,
        },
        {
          googlePlaceId: "timberlin",
          name: "Timberlin Golf Course",
          latitude: 41.62,
          longitude: -72.77,
          rank: 2,
        },
      ],
    });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          preferences: {
            create: [
              expect.objectContaining({
                course: { connect: { id: "fairview-farm" } },
              }),
              expect.objectContaining({
                course: { connect: { id: "timberlin" } },
              }),
            ],
          },
        }),
      }),
    );
  });

  it("rejects a mixed search containing a known private course", async () => {
    mockedPrisma.course.findUnique.mockImplementation(async ({ where }) => {
      if (
        "googlePlaceId" in where &&
        where.googlePlaceId === "private-course"
      ) {
        return {
          id: "private-course",
          name: "Private Course",
          isPublic: false,
          automationEligibility: "BLOCKED",
          layoutHoleCounts: [],
          layoutHolesVerifiedAt: null,
        } as never;
      }
      if ("googlePlaceId" in where && where.googlePlaceId === "public-course") {
        return {
          id: "public-course",
          name: "Public Course",
          isPublic: true,
          automationEligibility: "ALLOWED",
          layoutHoleCounts: [],
          layoutHolesVerifiedAt: null,
        } as never;
      }
      return null;
    });

    await expect(
      createTeeSearchForUser("user-1", {
        date: "2026-08-15",
        startTime: "06:00",
        endTime: "16:00",
        players: 4,
        cadenceMinutes: 15,
        courses: [
          {
            googlePlaceId: "private-course",
            name: "Private Course",
            latitude: 41.8,
            longitude: -73.1,
            rank: 1,
          },
          {
            googlePlaceId: "public-course",
            name: "Public Course",
            latitude: 41.7,
            longitude: -73,
            rank: 2,
          },
        ],
      }),
    ).rejects.toThrow("only create alerts for public golf courses");

    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
  });

  it("does not bypass an exact private place with a nearby supported alias", async () => {
    mockedPrisma.course.findUnique.mockResolvedValue({
      id: "exact-private",
      name: "Example Golf Course",
      isPublic: false,
      automationEligibility: "BLOCKED",
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    } as never);
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "nearby-public-alias",
        name: "Example Golf Course",
        isPublic: true,
        latitude: 41.8,
        longitude: -73.1,
        automationEligibility: "ALLOWED",
        layoutHoleCounts: [],
        layoutHolesVerifiedAt: null,
      },
    ] as never);

    await expect(
      createTeeSearchForUser("user-1", {
        date: "2026-08-15",
        startTime: "06:00",
        endTime: "16:00",
        players: 2,
        cadenceMinutes: 15,
        courses: [
          {
            googlePlaceId: "exact-private-place",
            name: "Example Golf Course",
            latitude: 41.8,
            longitude: -73.1,
            rank: 1,
          },
        ],
      }),
    ).rejects.toThrow("only create alerts for public golf courses");

    expect(mockedPrisma.course.findMany).not.toHaveBeenCalled();
    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
  });

  it("rejects mismatched persisted and Google course identifiers", async () => {
    mockedPrisma.course.findUnique.mockImplementation(async ({ where }) => {
      if ("id" in where && where.id === "public-course-row") {
        return {
          id: "public-course-row",
          name: "Public Course",
          googlePlaceId: "public-course-place",
          isPublic: true,
          automationEligibility: "ALLOWED",
          layoutHoleCounts: [],
          layoutHolesVerifiedAt: null,
        } as never;
      }
      if (
        "googlePlaceId" in where &&
        where.googlePlaceId === "private-course-place"
      ) {
        return {
          id: "private-course-row",
          name: "Private Course",
          googlePlaceId: "private-course-place",
          isPublic: false,
          automationEligibility: "BLOCKED",
          layoutHoleCounts: [],
          layoutHolesVerifiedAt: null,
        } as never;
      }
      return null;
    });

    await expect(
      createTeeSearchForUser("user-1", {
        date: "2026-08-15",
        startTime: "06:00",
        endTime: "16:00",
        players: 2,
        cadenceMinutes: 15,
        courses: [
          {
            courseId: "public-course-row",
            googlePlaceId: "private-course-place",
            name: "Private Course",
            latitude: 41.8,
            longitude: -73.1,
            rank: 1,
          },
        ],
      }),
    ).rejects.toThrow("only create alerts for public golf courses");

    expect(mockedPrisma.course.findMany).not.toHaveBeenCalled();
    expect(mockedPrisma.course.update).not.toHaveBeenCalled();
    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
  });

  it("accepts a strongly linked supported canonical course for a Google alias", async () => {
    mockedPrisma.course.findUnique.mockImplementation(async ({ where }) => {
      if ("id" in where && where.id === "course-tashua-confirmed") {
        return {
          id: "course-tashua-confirmed",
          googlePlaceId: "demo-tashua-knolls",
          name: "Tashua Knolls Golf Course",
          address: "40 Tashua Knolls Ln, Trumbull, CT",
          latitude: 41.242,
          longitude: -73.209,
          website: "https://www.tashuaknolls.com/",
          phone: null,
          isPublic: true,
          automationEligibility: "ALLOWED",
          layoutHoleCounts: [],
          layoutHolesVerifiedAt: null,
        } as never;
      }
      if (
        "googlePlaceId" in where &&
        where.googlePlaceId === "google-tashua-facility"
      ) {
        return {
          id: "course-tashua-unreviewed",
          googlePlaceId: "google-tashua-facility",
          name: "Tashua Knolls & Tashua Glen Golf Course",
          address: "40 Tashua Knolls Ln, Trumbull, CT 06611, USA",
          latitude: 41.2888889,
          longitude: -73.2494444,
          website: "http://www.tashuaknolls.com/",
          phone: null,
          isPublic: true,
          automationEligibility: "UNKNOWN",
          layoutHoleCounts: [],
          layoutHolesVerifiedAt: null,
        } as never;
      }
      return null;
    });
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-08-15",
      startTime: "06:00",
      endTime: "16:00",
      players: 2,
      cadenceMinutes: 15,
      courses: [
        {
          courseId: "course-tashua-confirmed",
          googlePlaceId: "google-tashua-facility",
          name: "Tashua Knolls & Tashua Glen Golf Course",
          address: "40 Tashua Knolls Ln, Trumbull, CT 06611, USA",
          latitude: 41.2888889,
          longitude: -73.2494444,
          website:
            "https://foreupsoftware.com/index.php/booking/21017#/teetimes",
          rank: 1,
        },
      ],
    });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          preferences: {
            create: [
              {
                rank: 1,
                course: { connect: { id: "course-tashua-confirmed" } },
              },
            ],
          },
        }),
      }),
    );
  });

  it.each(["VERIFIED_PRIVATE", "VERIFIED_NON_COURSE"] as const)(
    "rejects an active %s place review even when no Course row exists",
    async (accessOverride) => {
      mockedPrisma.googlePlaceReview.findMany.mockResolvedValue([
        {
          googlePlaceId: "review-blocked-place",
          accessOverride,
          name: "Reviewed Place",
          classification: "Reviewed exclusion",
          evidenceUrl: "https://evidence.example/review",
          reviewedAt: new Date("2026-07-20T00:00:00.000Z"),
          updatedAt: new Date("2026-07-20T00:00:00.000Z"),
          active: true,
          canonicalPlaceId: null,
          canonicalName: null,
          canonicalAddress: null,
          canonicalWebsiteUrl: null,
          canonicalPhone: null,
          latitude: null,
          longitude: null,
          retainWhenCanonicalAbsent: false,
        },
      ] as never);
      mockedPrisma.course.findUnique.mockResolvedValue(null);

      await expect(
        createTeeSearchForUser("user-1", {
          date: "2026-08-15",
          startTime: "06:00",
          endTime: "16:00",
          players: 2,
          cadenceMinutes: 15,
          courses: [
            {
              googlePlaceId: "review-blocked-place",
              name: "Reviewed Place",
              latitude: 41.8,
              longitude: -73.1,
              rank: 1,
            },
          ],
        }),
      ).rejects.toThrow("only create alerts for public golf courses");

      expect(mockedPrisma.course.findUnique).not.toHaveBeenCalled();
      expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
    },
  );

  it("rejects an alias whose canonical place has an active private review", async () => {
    mockedPrisma.googlePlaceReview.findMany.mockResolvedValue([
      {
        googlePlaceId: "alias-place",
        accessOverride: null,
        name: "Alias Course",
        classification: "Canonical alias",
        evidenceUrl: "https://evidence.example/alias",
        reviewedAt: new Date("2026-07-20T00:00:00.000Z"),
        updatedAt: new Date("2026-07-20T00:00:00.000Z"),
        active: true,
        canonicalPlaceId: "canonical-private-place",
        canonicalName: "Canonical Private Course",
        canonicalAddress: null,
        canonicalWebsiteUrl: null,
        canonicalPhone: null,
        latitude: null,
        longitude: null,
        retainWhenCanonicalAbsent: true,
      },
      {
        googlePlaceId: "canonical-private-place",
        accessOverride: "VERIFIED_PRIVATE",
        name: "Canonical Private Course",
        classification: "Verified private",
        evidenceUrl: "https://evidence.example/private",
        reviewedAt: new Date("2026-07-20T00:00:00.000Z"),
        updatedAt: new Date("2026-07-20T00:00:00.000Z"),
        active: true,
        canonicalPlaceId: null,
        canonicalName: null,
        canonicalAddress: null,
        canonicalWebsiteUrl: null,
        canonicalPhone: null,
        latitude: null,
        longitude: null,
        retainWhenCanonicalAbsent: false,
      },
    ] as never);

    await expect(
      createTeeSearchForUser("user-1", {
        date: "2026-08-15",
        startTime: "06:00",
        endTime: "16:00",
        players: 2,
        cadenceMinutes: 15,
        courses: [
          {
            googlePlaceId: "alias-place",
            name: "Alias Course",
            latitude: 41.8,
            longitude: -73.1,
            rank: 1,
          },
        ],
      }),
    ).rejects.toThrow("only create alerts for public golf courses");

    expect(mockedPrisma.course.findUnique).not.toHaveBeenCalled();
    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
  });

  it("does not overwrite reusable course identity fields from alert input", async () => {
    mockedPrisma.course.findUnique.mockResolvedValue({
      id: "public-course-row",
      name: "Canonical Public Course",
      googlePlaceId: "public-course-place",
      isPublic: true,
      automationEligibility: "ALLOWED",
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    } as never);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-08-15",
      startTime: "06:00",
      endTime: "16:00",
      players: 2,
      cadenceMinutes: 15,
      courses: [
        {
          courseId: "public-course-row",
          name: "Tampered Course Name",
          city: "Wrong City",
          stateCode: "ZZ",
          latitude: -20,
          longitude: 120,
          rank: 1,
        },
      ],
    });

    expect(mockedPrisma.course.update).not.toHaveBeenCalled();
    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          preferences: {
            create: [
              {
                rank: 1,
                course: { connect: { id: "public-course-row" } },
              },
            ],
          },
        }),
      }),
    );
  });

  it("persists a verified compatible physical course-layout preference", async () => {
    mockedPrisma.course.findUnique.mockResolvedValue({
      id: "eighteen-hole-course",
      name: "Verified Eighteen Golf Course",
      automationEligibility: "ALLOWED",
      layoutHoleCounts: [18],
      layoutHolesVerifiedAt: new Date("2026-07-11T12:00:00.000Z"),
    } as never);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-08-15",
      startTime: "09:00",
      endTime: "18:00",
      players: 4,
      cadenceMinutes: 5,
      requestedLayoutHoles: 18,
      courses: [
        {
          courseId: "eighteen-hole-course",
          name: "Verified Eighteen Golf Course",
          latitude: 41.2,
          longitude: -73.2,
          rank: 1,
        },
      ],
    });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ requestedLayoutHoles: 18 }),
      }),
    );
  });

  it("rejects Woodhaven for an 18-hole physical course-layout search", async () => {
    mockedPrisma.course.findUnique.mockResolvedValue({
      id: "woodhaven",
      name: "Woodhaven Country Club",
      automationEligibility: "UNKNOWN",
      layoutHoleCounts: [9],
      layoutHolesVerifiedAt: new Date("2026-07-11T12:00:00.000Z"),
    } as never);

    await expect(
      createTeeSearchForUser("user-1", {
        date: "2026-08-15",
        startTime: "09:00",
        endTime: "18:00",
        players: 4,
        cadenceMinutes: 5,
        requestedLayoutHoles: 18,
        courses: [
          {
            courseId: "woodhaven",
            name: "Woodhaven Country Club",
            latitude: 41.415596,
            longitude: -73.039627,
            rank: 1,
          },
        ],
      }),
    ).rejects.toThrow(
      "The selected course layout does not match this 18-hole search: Woodhaven Country Club (9-hole).",
    );

    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
  });

  it("reuses verified nearby Woodhaven evidence when Google returns an alternate id", async () => {
    mockedPrisma.course.findMany.mockResolvedValue([
      {
        id: "woodhaven",
        name: "Woodhaven Golf Course",
        automationEligibility: "UNKNOWN",
        layoutHoleCounts: [9],
        layoutHolesVerifiedAt: new Date("2026-07-11T12:00:00.000Z"),
      },
    ] as never);
    mockedPrisma.course.findUnique.mockResolvedValue(null);

    await expect(
      createTeeSearchForUser("user-1", {
        date: "2026-08-15",
        startTime: "09:00",
        endTime: "18:00",
        players: 4,
        cadenceMinutes: 5,
        requestedLayoutHoles: 18,
        courses: [
          {
            googlePlaceId: "alternate-woodhaven-id",
            name: "Woodhaven Country Club",
            latitude: 41.4157,
            longitude: -73.0395,
            rank: 1,
          },
        ],
      }),
    ).rejects.toThrow(/Woodhaven Golf Course \(9-hole\)/);

    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
  });

  it("allows an unverified course in a layout-specific search", async () => {
    mockedPrisma.course.findUnique.mockResolvedValue({
      id: "unverified-course",
      name: "Unverified Public Course",
      automationEligibility: "ALLOWED",
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    } as never);
    mockedPrisma.teeSearch.create.mockResolvedValue({
      id: "search-1",
    } as never);

    await createTeeSearchForUser("user-1", {
      date: "2026-08-15",
      startTime: "09:00",
      endTime: "18:00",
      players: 4,
      cadenceMinutes: 5,
      requestedLayoutHoles: 18,
      courses: [
        {
          courseId: "unverified-course",
          name: "Unverified Public Course",
          latitude: 41.2,
          longitude: -73.2,
          rank: 1,
        },
      ],
    });

    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledOnce();
  });

  it.each([3, 4])("allows another alert with %i active or paused searches", async (count) => {
    mockQueue(count);
    mockedPrisma.course.findUnique.mockResolvedValue({
      id: "course-1",
      name: "Public Golf Course",
      automationEligibility: "ALLOWED",
      layoutHoleCounts: [],
      layoutHolesVerifiedAt: null,
    } as never);
    mockedPrisma.teeSearch.create.mockResolvedValue({ id: "search-1" } as never);

    await expect(createTeeSearchForUser("user-1", {
      date: "2026-08-15",
      startTime: "13:00",
      endTime: "17:00",
      players: 2,
      cadenceMinutes: 15,
      courses: [{
        courseId: "course-1",
        name: "Public Golf Course",
        latitude: 41.242,
        longitude: -73.209,
        rank: 1,
      }],
    })).resolves.toEqual({ id: "search-1" });

    expect(mockedPrisma.teeSearch.findMany).toHaveBeenCalledWith({
      select: { id: true, alertGroupId: true },
      where: { userId: "user-1", status: { in: ["ACTIVE", "PAUSED"] } },
    });
    expect(mockedPrisma.teeSearch.create).toHaveBeenCalledOnce();
  });

  it("rejects a sixth queued search for the same user", async () => {
    mockQueue(5);

    await expect(
      createTeeSearchForUser("user-1", {
        date: "2026-08-15",
        startTime: "13:00",
        endTime: "17:00",
        players: 2,
        cadenceMinutes: 15,
        alertEmail: "golfer@example.com",
        courses: [
          {
            googlePlaceId: "tashua-knolls",
            name: "Tashua Knolls Golf Course",
            latitude: 41.242,
            longitude: -73.209,
            rank: 1,
          },
        ],
      }),
    ).rejects.toThrow(
      "You can keep up to 5 active or paused searches in the queue.",
    );

    expect(mockedPrisma.teeSearch.create).not.toHaveBeenCalled();
  });
});

describe("updateTeeSearchForUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQueue(0);
    mockedPrisma.googlePlaceReview.findMany.mockResolvedValue([]);
    mockedPrisma.teeSearch.findUniqueOrThrow.mockReset().mockResolvedValue({
      ...currentSearchSettings(), mode: "OUTDOOR", durationMinutes: null, preferences: [],
    } as never);
    mockedPrisma.coursePreference.updateMany.mockResolvedValue({
      count: 1,
    } as never);
    mockedPrisma.teeSearch.update.mockResolvedValue({
      id: "search-1",
      status: "ACTIVE",
      statusEmailSnapshot: null,
      matches: [],
    } as never);
  });

  it("resumes an alert when four other active or paused alerts exist", async () => {
    mockQueue(4);

    await expect(updateTeeSearchForUser("user-1", "search-1", {
      status: "ACTIVE",
    })).resolves.toBeDefined();

    expect(mockedPrisma.teeSearch.findMany).toHaveBeenCalledWith({
      select: { id: true, alertGroupId: true },
      where: {
        userId: "user-1",
        status: { in: ["ACTIVE", "PAUSED"] },
      },
    });
    expect(mockedPrisma.teeSearch.update).toHaveBeenCalledOnce();
  });

  it("rejects resuming an alert when five other active or paused alerts exist", async () => {
    mockQueue(5);

    await expect(updateTeeSearchForUser("user-1", "search-1", {
      status: "ACTIVE",
    })).rejects.toThrow("You can keep up to 5 active or paused searches in the queue.");

    expect(mockedPrisma.teeSearch.update).not.toHaveBeenCalled();
  });

  it("keeps the setup anchor for a full-form rank, recipient and cadence edit, even though delivery is fenced", async () => {
    databaseSaveTime = new Date("2026-07-01T12:05:00.000Z");
    const createdAt = new Date("2026-07-01T11:49:00Z");
    const criteria = { ...currentSearchSettings(), mode: "OUTDOOR", date: new Date("2026-08-31T11:32:00Z"), durationMinutes: null,
      preferences: [], createdAt, setupStartedAt: createdAt };
    mockedPrisma.teeSearch.findUniqueOrThrow.mockResolvedValue(criteria as never);
    await updateTeeSearchForUser("user-1", "search-1", {
      date: "2026-08-31", startTime: "09:00", endTime: "18:00", players: 2,
      durationMinutes: null, requestedLayoutHoles: null, userTimeZone: "America/Chicago",
      additionalEmails: ["friend@example.com"], cadenceMinutes: 15,
      coursePreferences: [{ id: "pref-1", rank: 1 }],
    });
    const data = mockedPrisma.teeSearch.update.mock.calls[0][0].data;
    expect(data).not.toHaveProperty("setupStartedAt");
    expect(data).toMatchObject({
      alertGeneration: { increment: 1 }, scheduleVersion: { increment: 1 }, workflowRunId: null, checkLeaseToken: null,
      statusEmailSnapshot: { alertGeneration: 3, generationStartedAt: databaseSaveTime.toISOString() },
    });
    expect(deliveryOutboxMocks.lockSearchForAlertMutation.mock.invocationCallOrder[0]).toBeLessThan(
      mockedPrisma.teeSearch.findUniqueOrThrow.mock.invocationCallOrder.at(-1)!,
    );
  });

  it("starts a new clock on changed locked criteria and preserves it across pause and resume", async () => {
    databaseSaveTime = new Date("2026-07-01T11:55:00.000Z");
    const criteria = { ...currentSearchSettings(), mode: "OUTDOOR", durationMinutes: null, preferences: [] };
    mockedPrisma.teeSearch.findUniqueOrThrow.mockResolvedValueOnce({ ...criteria, players: 4 } as never)
      .mockResolvedValue(criteria as never);
    await updateTeeSearchForUser("user-1", "search-1", { players: 4 });
    expect(mockedPrisma.teeSearch.update.mock.calls[0][0].data).toMatchObject({ setupStartedAt: databaseSaveTime });
    await updateTeeSearchForUser("user-1", "search-1", { status: "PAUSED" });
    vi.setSystemTime(new Date("2026-07-01T13:00:00Z"));
    await updateTeeSearchForUser("user-1", "search-1", { status: "ACTIVE" });
    expect(mockedPrisma.teeSearch.update.mock.calls[1][0].data).not.toHaveProperty("setupStartedAt");
    expect(mockedPrisma.teeSearch.update.mock.calls[2][0].data).not.toHaveProperty("setupStartedAt");
  });

  it("keeps distinct setup receipts for criteria edits in the same database millisecond", async () => {
    databaseSaveTime = new Date("2026-07-01T11:55:00.000Z");
    const criteria = { ...currentSearchSettings(), mode: "OUTDOOR", durationMinutes: null,
      preferences: [], setupStartedAt: databaseSaveTime };
    mockedPrisma.teeSearch.findUniqueOrThrow.mockResolvedValue(criteria as never);
    await updateTeeSearchForUser("user-1", "search-1", { players: 4 });
    expect(mockedPrisma.teeSearch.update.mock.calls[0][0].data).toMatchObject({
      setupStartedAt: new Date(databaseSaveTime.getTime() + 1),
      statusEmailSnapshot: { alertGeneration: 3, generationStartedAt: databaseSaveTime.toISOString() },
    });
  });

  it("keeps the first legacy generation's known setup anchor when it is first edited", async () => {
    const createdAt = new Date("2026-07-01T11:49:00Z");
    deliveryOutboxMocks.lockSearchForAlertMutation.mockResolvedValue({ status: "ACTIVE", alertGeneration: 0 });
    mockedPrisma.teeSearch.findUniqueOrThrow.mockResolvedValue({ mode: "OUTDOOR", players: 2,
      createdAt, setupStartedAt: null } as never);
    await updateTeeSearchForUser("user-1", "search-1", { additionalEmails: ["friend@example.com"] });
    expect(mockedPrisma.teeSearch.update.mock.calls[0][0].data).toMatchObject({ setupStartedAt: createdAt });
  });

  it("lets a same-day simulator alert save its existing viable window and cadence", async () => {
    vi.setSystemTime(new Date("2026-10-09T21:00:00.000Z"));
    mockedPrisma.teeSearch.findUniqueOrThrow.mockReset().mockResolvedValue({
      mode: "SIMULATOR", date: new Date("2026-10-09T00:00:00.000Z"),
      startTime: "18:00", endTime: "24:00", players: 2, durationMinutes: 60,
      preferences: [{ course: { timeZone: "America/New_York" }, offering: {
        active: true, kind: "SIMULATOR", publicAccessStatus: "UNVERIFIED",
        course: { timeZone: "America/New_York", googlePlaceId: null },
      } }],
    } as never);
    mockedPrisma.teeSearch.update.mockResolvedValue({ mode: "SIMULATOR", preferences: [],
      matches: [], probes: [], statusEmailSnapshot: null } as never);
    await expect(updateTeeSearchForUser("owner-1", "search-1", {
      mode: "SIMULATOR", date: "2026-10-09", startTime: "18:00", endTime: "24:00",
      players: 2, durationMinutes: 60, cadenceMinutes: 15,
    })).resolves.toBeDefined();
    expect(mockedPrisma.teeSearch.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ cadenceMinutes: 15, endTime: "24:00" }),
    }));
  });

  it("keeps the stored 120-minute simulator duration on a partial edit", async () => {
    vi.setSystemTime(new Date("2026-10-10T01:30:00.000Z"));
    mockedPrisma.teeSearch.findUniqueOrThrow.mockReset().mockResolvedValue({
      mode: "SIMULATOR", date: new Date("2026-10-09T00:00:00.000Z"),
      startTime: "18:00", endTime: "24:00", players: 2, durationMinutes: 120,
      preferences: [{ course: { timeZone: "America/New_York" }, offering: {
        active: true, kind: "SIMULATOR", publicAccessStatus: "UNVERIFIED",
        course: { timeZone: "America/New_York", googlePlaceId: null },
      } }],
    } as never);
    mockedPrisma.teeSearch.update.mockResolvedValue({ mode: "SIMULATOR", preferences: [],
      matches: [], probes: [], statusEmailSnapshot: null } as never);
    await expect(updateTeeSearchForUser("owner-1", "search-1", {
      mode: "SIMULATOR", date: "2026-10-09", startTime: "18:00", endTime: "24:00",
      players: 2, additionalEmails: ["friend@example.com"],
    })).resolves.toBeDefined();
    expect(mockedPrisma.teeSearch.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.not.objectContaining({ durationMinutes: expect.anything() }),
    }));
    vi.setSystemTime(new Date("2026-10-10T02:30:00.000Z"));
    await expect(updateTeeSearchForUser("owner-1", "search-1", {
      mode: "SIMULATOR", date: "2026-10-09", startTime: "18:00", endTime: "24:00",
      players: 2, additionalEmails: ["friend@example.com"],
    })).rejects.toThrow(/complete session still available/);
  });

  it("lets an owner pause an alert with a withdrawn simulator offering but rejects resuming it", async () => {
    mockedPrisma.teeSearch.findUniqueOrThrow.mockReset().mockResolvedValue({
      mode: "SIMULATOR", date: new Date("2027-08-15T00:00:00.000Z"),
      startTime: "13:00", endTime: "17:00", players: 4, durationMinutes: 120,
      preferences: [{ offering: { active: false, publicAccessStatus: "PUBLIC", bookingUrl: "https://venue.example/book",
        evidenceUrl: "https://venue.example/rentals", verifiedAt: new Date(),
        maxPartySize: 8, supportedDurationsMinutes: [120], course: { timeZone: "America/New_York" } } }],
    } as never);
    mockedPrisma.teeSearch.update.mockResolvedValue({ mode: "SIMULATOR", preferences: [], matches: [], probes: [],
      statusEmailSnapshot: null } as never);
    await expect(updateTeeSearchForUser("user-1", "search-1", { status: "PAUSED" })).resolves.toBeDefined();
    expect(mockedPrisma.teeSearch.update).toHaveBeenCalledTimes(1);
    await expect(updateTeeSearchForUser("user-1", "search-1", { status: "ACTIVE" }))
      .rejects.toThrow(/no longer supports/i);
    expect(mockedPrisma.teeSearch.update).toHaveBeenCalledTimes(1);
  });

  it("lets an owner edit and resume pending simulator demand without rental proof", async () => {
    const search = { mode: "SIMULATOR", createdAt: new Date("2026-06-30T14:00:00Z"), date: new Date("2027-08-15T00:00:00.000Z"),
      startTime: "13:00", endTime: "17:00", players: 4, durationMinutes: 60,
      preferences: [{ offering: { kind: "SIMULATOR", active: true, publicAccessStatus: "UNVERIFIED",
        bookingUrl: null, evidenceUrl: null, verifiedAt: null, supportedDurationsMinutes: [],
        course: { timeZone: "America/New_York", googlePlaceId: "pending-venue" } } }],
    };
    mockedPrisma.teeSearch.findUniqueOrThrow.mockReset().mockResolvedValue(search as never);
    mockedPrisma.teeSearch.update.mockResolvedValue({ mode: "SIMULATOR", preferences: [], matches: [], probes: [],
      statusEmailSnapshot: null } as never);
    await expect(updateTeeSearchForUser("owner-1", "search-1", { startTime: "14:00" })).resolves.toBeDefined();
    await expect(updateTeeSearchForUser("owner-1", "search-1", { status: "ACTIVE" })).resolves.toBeDefined();
    expect(mockedPrisma.teeSearch.update).toHaveBeenCalledTimes(2);
    expect(mockedPrisma.course.update).not.toHaveBeenCalled();
    expect(mockedPrisma.courseOffering.upsert).not.toHaveBeenCalled();
  });

  it.each(["direct", "canonical alias"])("rejects resuming pending demand after a %s members-only simulator review", async (identity) => {
    mockedPrisma.teeSearch.findUniqueOrThrow.mockReset().mockResolvedValue({
      mode: "SIMULATOR", date: new Date("2027-08-15T00:00:00.000Z"),
      startTime: "13:00", endTime: "17:00", players: 4, durationMinutes: 60,
      preferences: [{ offering: { kind: "SIMULATOR", active: true, publicAccessStatus: "UNVERIFIED",
        bookingUrl: null, evidenceUrl: null, verifiedAt: null, supportedDurationsMinutes: [],
        course: { timeZone: "America/New_York", googlePlaceId: "members-venue" } } }],
    } as never);
    mockedPrisma.googlePlaceReview.findMany.mockResolvedValue(identity === "direct" ? [{ googlePlaceId: "members-venue",
      active: true, classification: "MEMBERS_ONLY_SIMULATOR", accessOverride: null, canonicalPlaceId: null }] as never : [
      { googlePlaceId: "members-venue", active: true, classification: "INDOOR_SIMULATOR",
        accessOverride: "VERIFIED_NON_COURSE", canonicalPlaceId: "canonical-members-venue" },
      { googlePlaceId: "canonical-members-venue", active: true, classification: "MEMBERS_ONLY_SIMULATOR",
        accessOverride: null, canonicalPlaceId: null },
    ] as never);
    await expect(updateTeeSearchForUser("owner-1", "search-1", { status: "ACTIVE" }))
      .rejects.toThrow(/not a public simulator/i);
    expect(mockedPrisma.teeSearch.update).not.toHaveBeenCalled();
  });

  it("returns zero current matches after editing the date without changing historical availability", async () => {
    vi.setSystemTime(new Date("2026-09-30T03:40:00.000Z"));
    const storedMatch = confirmedDateEditMatch();
    const updatedSearch = {
      id: "search-1", status: "PAUSED", statusEmailSnapshot: null,
      ...currentSearchSettings(),
      date: new Date("2026-09-30T00:00:00.000Z"), startTime: "10:00", endTime: "14:00",
      matches: [storedMatch],
    };
    mockedPrisma.teeSearch.findUniqueOrThrow.mockReset().mockResolvedValue({
      ...currentSearchSettings(),
      preferences: [{ course: { timeZone: "America/New_York" } }],
    } as never);
    deliveryOutboxMocks.lockSearchForAlertMutation.mockResolvedValue({ status: "PAUSED", alertGeneration: 2 });
    mockedPrisma.teeSearch.update.mockResolvedValue(updatedSearch as never);

    const projected = await updateTeeSearchForUser("user-1", "search-1", {
      date: "2026-09-30", startTime: "10:00", endTime: "14:00", players: 2,
    });

    expect(projected.matches).toEqual([]);
    expect(projected.status).toBe("PAUSED");
    expect(mockedPrisma.teeSearch.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ date: new Date("2026-09-30T00:00:00.000Z") }),
    }));
    expect(updatedSearch.matches).toEqual([storedMatch]);
    expect(storedMatch.availabilityStatus).toBe("AVAILABLE");
    expect(storedMatch.alertStatus).toBe("SENT");
  });

  it("accepts a future course-local edit after UTC midnight", async () => {
    vi.setSystemTime(new Date("2026-09-30T03:16:30.000Z"));
    mockedPrisma.teeSearch.findUniqueOrThrow.mockReset().mockResolvedValue({
      ...currentSearchSettings(),
      preferences: [{ course: { timeZone: "America/New_York" } }],
    } as never);

    await updateTeeSearchForUser("user-1", "search-1", {
      date: "2026-09-30", userTimeZone: "Asia/Tokyo",
    });

    expect(mockedPrisma.teeSearch.findUniqueOrThrow).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "search-1", userId: "user-1" },
    }));
    expect(mockedPrisma.teeSearch.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ date: new Date("2026-09-30T00:00:00.000Z") }),
    }));
  });

  it("rejects an edit when one canonical course has already reached the selected local date", async () => {
    vi.setSystemTime(new Date("2026-09-30T03:16:30.000Z"));
    mockedPrisma.teeSearch.findUniqueOrThrow.mockReset().mockResolvedValue({
      preferences: [{ course: { timeZone: "America/New_York" } }, { course: { timeZone: "Asia/Tokyo" } }],
    } as never);

    await expect(updateTeeSearchForUser("user-1", "search-1", {
      date: "2026-09-30", userTimeZone: "America/Los_Angeles",
      coursePreferences: [{ id: "pref-1", rank: 1 }, { id: "pref-2", rank: 2 }],
    })).rejects.toThrow(/every selected course/);

    expect(mockedPrisma.teeSearch.update).not.toHaveBeenCalled();
    expect(mockedPrisma.coursePreference.updateMany).not.toHaveBeenCalled();
  });

  it("hides a persisted match from the mutation response after newer failure evidence", async () => {
    const successObservedAt = new Date("2026-08-31T14:00:00.000Z");
    const failureObservedAt = new Date("2026-08-31T14:01:00.000Z");
    const persistedMatch = {
      id: "match-stale",
      ...currentSlotSettings,
      availabilityStatus: "AVAILABLE",
      lastConfirmedAt: successObservedAt,
      bookingUrl: "https://official.example/book",
      course: {
        id: "course-1",
        ...currentCourseSettings,
        monitoringStatus: {
          lastSuccessfulAt: successObservedAt,
          lastFailureAt: failureObservedAt,
        },
      },
    };
    mockedPrisma.teeSearch.update.mockResolvedValue({
      id: "search-1",
      status: "PAUSED",
      statusEmailSnapshot: null,
      ...currentSearchSettings(),
      matches: [persistedMatch],
    } as never);

    const updated = await updateTeeSearchForUser("user-1", "search-1", {
      status: "PAUSED",
    });

    expect(persistedMatch.availabilityStatus).toBe("AVAILABLE");
    expect(updated.matches).toEqual([]);
  });

  it("hides a current match after a newer expired local-reader completion", async () => {
    const confirmedAt = new Date("2026-08-31T14:00:00.000Z");
    mockedPrisma.teeSearch.update.mockResolvedValue({
      id: "search-1",
      status: "PAUSED",
      statusEmailSnapshot: null,
      ...currentSearchSettings(),
      matches: [
        {
          id: "match-reader-stale",
          ...currentSlotSettings,
          availabilityStatus: "AVAILABLE",
          lastConfirmedAt: confirmedAt,
          course: {
            id: "course-1",
            ...currentCourseSettings,
            monitoringStatus: {
              lastSuccessfulAt: confirmedAt,
              lastFailureAt: null,
            },
          },
        },
      ],
    } as never);
    localReaderServiceMocks.getNewestCompletedLocalReaderProviderObservationsInTransaction.mockResolvedValue(
      new Map([
        [
          "course-1",
          {
            providerObservedAt: new Date("2026-08-31T14:01:00.000Z"),
            resultExpiresAt: new Date("2026-08-31T14:11:00.000Z"),
            state: "EXPIRED_UNCONSUMED",
          },
        ],
      ]),
    );

    const updated = await updateTeeSearchForUser("user-1", "search-1", {
      status: "PAUSED",
    });

    expect(updated.matches).toEqual([]);
  });

  it("reorders course preferences without colliding with existing ranks", async () => {
    await updateTeeSearchForUser("user-1", "search-1", {
      coursePreferences: [
        { id: "pref-b", rank: 1 },
        { id: "pref-a", rank: 2 },
      ],
    });

    expect(deliveryOutboxMocks.lockSearchForAlertMutation).toHaveBeenCalledWith(
      prisma,
      {
        searchId: "search-1",
        userId: "user-1",
      },
    );
    expect(mockedPrisma.coursePreference.updateMany).toHaveBeenNthCalledWith(
      1,
      {
        where: { id: "pref-b", teeSearchId: "search-1" },
        data: { rank: -1 },
      },
    );
    expect(mockedPrisma.coursePreference.updateMany).toHaveBeenNthCalledWith(
      2,
      {
        where: { id: "pref-a", teeSearchId: "search-1" },
        data: { rank: -2 },
      },
    );
    expect(mockedPrisma.coursePreference.updateMany).toHaveBeenNthCalledWith(
      3,
      {
        where: { id: "pref-b", teeSearchId: "search-1" },
        data: { rank: 1 },
      },
    );
    expect(mockedPrisma.coursePreference.updateMany).toHaveBeenNthCalledWith(
      4,
      {
        where: { id: "pref-a", teeSearchId: "search-1" },
        data: { rank: 2 },
      },
    );
    expect(mockedPrisma.teeSearch.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          alertGeneration: { increment: 1 },
          statusEmailSentAt: null,
          statusEmailSnapshot: expect.objectContaining({
            kind: "ALERT_GENERATION_START",
            alertGeneration: 3,
          }),
        }),
      }),
    );
  });

  it("rejects changing a search to an incompatible verified layout", async () => {
    mockedPrisma.teeSearch.findUniqueOrThrow.mockReset().mockResolvedValue({
      id: "search-1",
      preferences: [
        {
          course: {
            name: "Woodhaven Country Club",
            layoutHoleCounts: [9],
            layoutHolesVerifiedAt: new Date("2026-07-11T12:00:00.000Z"),
          },
        },
      ],
    } as never);

    await expect(
      updateTeeSearchForUser("user-1", "search-1", {
        requestedLayoutHoles: 18,
      }),
    ).rejects.toThrow("Woodhaven Country Club (9-hole)");

    expect(mockedPrisma.teeSearch.update).not.toHaveBeenCalled();
  });
});

describe("deleteTeeSearchForUser", () => {
  it("records an owner-deletion tombstone before the search row is removed", async () => {
    mockedPrisma.teeSearch.findUniqueOrThrow.mockResolvedValue({ alertGroupId: null } as never);
    mockedPrisma.courseSupportBatchSearch.updateMany.mockResolvedValue({
      count: 1,
    } as never);
    mockedPrisma.teeSearch.delete.mockResolvedValue({
      id: "search-1",
    } as never);

    await deleteTeeSearchForUser("user-1", "search-1");

    expect(
      mockedPrisma.courseSupportBatchSearch.updateMany,
    ).toHaveBeenCalledWith({
      where: { teeSearchId: "search-1", removedAt: null },
      data: {
        removedAt: expect.any(Date),
        removalReason: "SEARCH_DELETED_BY_OWNER",
      },
    });
    expect(mockedPrisma.teeSearch.delete).toHaveBeenCalledWith({
      where: { id: "search-1", userId: "user-1" },
    });
  });
});
