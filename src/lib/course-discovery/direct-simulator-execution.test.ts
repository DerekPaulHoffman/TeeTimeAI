import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CourseAccessRecipeData } from "./recipe";
import { canReadSimulatorDirectly, getOrQueueRecipeExecution } from "./runtime";

const mocks = vi.hoisted(() => ({ execute: vi.fn(), active: vi.fn(), current: vi.fn(), db: {
  $queryRaw: vi.fn(), $transaction: vi.fn(), teeSearch: { findUnique: vi.fn() }, coursePreference: { findFirst: vi.fn() },
  courseDiscoveryJob: { findFirst: vi.fn() }, courseOffering: { findUnique: vi.fn() },
  course: { findFirst: vi.fn(), findUnique: vi.fn() },
  courseAccessRecipe: { findUniqueOrThrow: vi.fn() }, localReaderJob: { upsert: vi.fn(), findUnique: vi.fn(),
    findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
} }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.db }));
vi.mock("./service", () => ({ getActiveAccessRecipe: mocks.active, assertActiveAccessRecipeInTransaction: mocks.current }));
vi.mock("./config", () => ({ isDiscoveryPilotSearch: async () => true }));
vi.mock("./executor", () => ({ executeAccessRecipe: mocks.execute }));

const target = { kind: "SIMULATOR" as const, courseId: "course", offeringId: "bay" };
const input = { timeZone: "America/New_York", date: "2035-12-16", players: 1, durationMinutes: 60, startTime: "08:00", endTime: "17:00" };
const request = { target, input, searchId: "search", allowDirectSimulatorRead: true };
const bookingUrl = "https://example.org/book";
const hash = "a".repeat(64);
const recipe = { engine: "EXISTING_ADAPTER", target, source: { bookingUrl }, adapter: { family: "ACUITY" } };
const jobs = mocks.db.localReaderJob;
function result() {
  return { status: "EMPTY", complete: true, observedAt: new Date().toISOString(), sourceUrl: bookingUrl, slots: [],
    evidence: { recipeHash: hash, venueVerified: true, dateVerified: true, capacityVerified: true, durationVerified: true, completeVerified: true } };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.active.mockResolvedValue({ recipe, record: { id: "recipe", hash } });
  mocks.db.$transaction.mockImplementation(callback => callback(mocks.db));
  mocks.db.teeSearch.findUnique.mockResolvedValue({ ...input, date: new Date(input.date), id: "search", status: "ACTIVE",
    mode: "SIMULATOR", preferences: [target], scheduleVersion: 2, alertGeneration: 1, userTimeZone: input.timeZone });
  mocks.db.coursePreference.findFirst.mockResolvedValue(target);
  mocks.db.courseOffering.findUnique.mockResolvedValue({ activeAccessRecipeId: "recipe" });
  mocks.db.courseAccessRecipe.findUniqueOrThrow.mockResolvedValue({ payload: recipe });
  jobs.upsert.mockImplementation(({ create }) => {
    const row = { ...create, id: "job" };
    jobs.findUnique.mockResolvedValue(row);
    return row;
  });
  mocks.execute.mockImplementation(result);
});

describe("signed-out outdoor calendar checks", () => {
  const outdoor = { kind: "OUTDOOR" as const, courseId: "course" };
  const read = { target: outdoor, searchId: "search", input: { ...input, durationMinutes: undefined } };
  const calendar = { ...recipe, target: outdoor, adapter: { family: "CHELSEA", protocol: "PUBLIC_BOOKING_ADMIN_V1" } };
  beforeEach(() => {
    mocks.active.mockResolvedValue({ recipe: calendar, record: { id: "recipe", hash } });
    mocks.db.courseAccessRecipe.findUniqueOrThrow.mockResolvedValue({ payload: calendar });
    mocks.db.course.findFirst.mockResolvedValue({ id: "course" });
    mocks.db.course.findUnique.mockResolvedValue({ activeAccessRecipeId: "recipe" });
    mocks.db.teeSearch.findUnique.mockResolvedValue({ ...read.input, date: new Date(input.date), id: "search", status: "ACTIVE",
      mode: "OUTDOOR", preferences: [outdoor], scheduleVersion: 2, alertGeneration: 1, userTimeZone: input.timeZone });
  });
  it("reads the verified calendar immediately with the regular completion checks", async () => {
    expect(await getOrQueueRecipeExecution(read)).toMatchObject({ state: "ready", jobId: "job",
      freshDirectRead: true, result: { status: "EMPTY" } });
    expect(mocks.db.course.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: {
      id: "course", activeAccessRecipeId: "recipe", isPublic: true, monitoringMode: "AUTOMATIC",
      automationEligibility: "ALLOWED", bookingMethod: "PUBLIC_ONLINE", bookingAccessMode: "PUBLIC_SIGNED_OUT",
    } }));
    expect(mocks.current).toHaveBeenCalledOnce();
    expect(jobs.update.mock.calls[0][0].data.status).toBe("COMPLETED");
  });
  it.each(["course changed", "other provider", "different course", "first execution"])("leaves %s on the worker", async reason => {
    if (reason === "course changed") mocks.db.course.findFirst.mockResolvedValue(null);
    if (reason === "other provider") mocks.active.mockResolvedValue({ recipe: { ...calendar, adapter: { family: "CPS" } }, record: { id: "recipe", hash } });
    if (reason === "different course") mocks.active.mockResolvedValue({ recipe: { ...calendar, target: { ...outdoor, courseId: "different" } }, record: { id: "recipe", hash } });
    if (reason === "first execution") mocks.db.courseDiscoveryJob.findFirst.mockResolvedValue({
      id: "job", firstPickedUpAt: new Date(), deadlineAt: new Date(Date.now() + 60_000),
    });
    expect(await getOrQueueRecipeExecution(read)).toEqual({ state: "pending" });
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it("releases the original job to the worker on a transient failure", async () => {
    mocks.execute.mockRejectedValueOnce(new Error("Timeout"));
    expect(await getOrQueueRecipeExecution(read)).toEqual({ state: "pending" });
    expect(jobs.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "job", deviceId: "workflow-http", leaseToken: expect.any(String) }),
      data: expect.objectContaining({ status: "PENDING", leaseToken: null }),
    }));
  });
  it.each(["ACCESS_REQUIRED", "PROVIDER_THROTTLED"])("stops on %s", async reason => {
    mocks.execute.mockImplementation(() => ({ ...result(), complete: false, status: reason === "ACCESS_REQUIRED" ? reason : "FAILED",
      evidence: { ...result().evidence, reason, completeVerified: false } }));
    expect(await getOrQueueRecipeExecution(read)).toMatchObject({ state: "ready", result: { complete: false } });
    expect(jobs.updateMany).not.toHaveBeenCalled();
  });
});

describe("public simulator HTTP checks", () => {
  it.each(["ADAPTER_IDENTITY_MISMATCH", "ADAPTER_READ_FAILED", "SKEDDA_PUBLIC_READ_FAILED", "YOUCANBOOK_AVAILABILITY_UNVERIFIED",
    "BROWSER_UNAVAILABLE", "PROVIDER_THROTTLED", "ACCESS_REQUIRED", "EMPTY"])(
    "coalesces callbacks but expires a first %s failure before the next poll only when safe", async reason => {
      const value = result();
      const previous = { id: "job", status: "COMPLETED", scheduleVersion: 2,
        resultExpiresAt: new Date(Date.now() + 90_000), result: reason === "EMPTY" ? value : {
          ...value, status: reason === "ACCESS_REQUIRED" ? reason : "INCOMPLETE", complete: false,
          evidence: { ...value.evidence, reason, completeVerified: false },
        } };
      jobs.findUnique.mockResolvedValue(previous);
      expect(await getOrQueueRecipeExecution(request)).toMatchObject({ state: "ready", result: previous.result });
      expect(jobs.upsert).not.toHaveBeenCalled();
      if (!["PROVIDER_THROTTLED", "ACCESS_REQUIRED", "EMPTY"].includes(reason)) {
        const expiration = jobs.updateMany.mock.calls[0][0].data.resultExpiresAt;
        expect(expiration.getTime() - Date.now()).toBeGreaterThan(40_000);
        expect(expiration.getTime() - Date.now()).toBeLessThan(60_000);
        previous.resultExpiresAt = new Date(Date.now() + 10_000);
        await getOrQueueRecipeExecution(request);
        expect(jobs.updateMany).toHaveBeenCalledOnce();
        previous.resultExpiresAt = new Date(Date.now() - 1);
        jobs.findUnique.mockResolvedValue({ ...previous, sourceContext: { target, input, recipeId: "recipe", recipeHash: hash, alertGeneration: 1 } });
        expect(await getOrQueueRecipeExecution({ ...request, allowDirectSimulatorRead: false })).toEqual({ state: "pending" });
        expect(jobs.upsert).toHaveBeenCalledOnce();
      } else expect(jobs.updateMany).not.toHaveBeenCalled();
    });
  it.each(["YOUCANBOOKME", "SIMPLY_SCHEDULE_APPOINTMENTS", "ACUITY"])("accepts %s with the same completion checks", async family => {
    mocks.active.mockResolvedValue({ recipe: { ...recipe, adapter: { family } }, record: { id: "recipe", hash } });
    expect(await getOrQueueRecipeExecution(request)).toMatchObject({ state: "ready", jobId: "job", result: { status: "EMPTY" } });
    expect(jobs.upsert.mock.calls[0][0].create).toMatchObject({ deviceId: "workflow-http", status: "LEASED", leaseToken: expect.any(String) });
    expect(mocks.current).toHaveBeenCalledOnce();
    expect(jobs.update.mock.calls[0][0].data.status).toBe("COMPLETED");
    expect(jobs.updateMany).not.toHaveBeenCalled();
  });
  it.each([{ adapter: { family: "PLAYBYPOINT" } }, { adapter: { family: "SKEDDA" } }, { adapter: { family: "USCHEDULE" } },
    { engine: "BROWSER_JSON" }, { adapter: { family: "ACUITY", officialContactProof: {} } },
    { adapter: { family: "ACUITY", requiredCapability: "LOCAL_CHROME" } }, { target: { kind: "OUTDOOR" } }])("keeps %j on the worker", patch => {
    expect(canReadSimulatorDirectly({ ...recipe, ...patch } as unknown as CourseAccessRecipeData)).toBe(false);
  });
  it("does not start a second read for a live lease", async () => {
    jobs.findUnique.mockResolvedValue({ status: "LEASED", jobExpiresAt: new Date(Date.now() + 5_000) });
    expect(await getOrQueueRecipeExecution(request)).toEqual({ state: "pending" });
    expect(jobs.upsert).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it("preserves local-only and cold execution", async () => {
    await getOrQueueRecipeExecution({ ...request, allowDirectSimulatorRead: false });
    jobs.findUnique.mockResolvedValue(null);
    mocks.db.courseDiscoveryJob.findFirst.mockResolvedValue({ id: "j", firstPickedUpAt: new Date(), deadlineAt: new Date(Date.now() + 20_000) });
    await getOrQueueRecipeExecution(request);
    expect(jobs.upsert.mock.calls.map(([args]) => args.create.status)).toEqual(["PENDING", "PENDING"]);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it.each(["timeout", "invalid", "incomplete"])("never publishes %s evidence", async condition => {
    if (condition === "timeout") mocks.execute.mockRejectedValue(new Error("DEADLINE_EXCEEDED"));
    if (condition === "invalid") mocks.current.mockRejectedValue(new Error("changed"));
    if (condition === "incomplete") mocks.execute.mockResolvedValue({ ...result(), status: "INCOMPLETE", complete: false });
    expect(await getOrQueueRecipeExecution(request)).toEqual({ state: "pending" });
    expect(jobs.update).not.toHaveBeenCalled();
    expect(jobs.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      id: "job", status: "LEASED", leaseToken: jobs.upsert.mock.calls[0][0].create.leaseToken, deviceId: "workflow-http" }) }));
  });
  it.each(["ACCESS_REQUIRED", "PROVIDER_THROTTLED"])("preserves %s without a duplicate attempt", async reason => {
    mocks.execute.mockImplementation(() => ({ ...result(), complete: false, status: reason === "ACCESS_REQUIRED" ? reason : "FAILED",
      evidence: { ...result().evidence, reason, completeVerified: false } }));
    expect(await getOrQueueRecipeExecution(request)).toMatchObject({ state: "ready", result: { complete: false } });
    expect(jobs.updateMany).not.toHaveBeenCalled();
  });
});
