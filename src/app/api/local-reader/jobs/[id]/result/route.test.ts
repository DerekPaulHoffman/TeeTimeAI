import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  assertLocalReaderRequest: vi.fn(),
  completeLocalReaderJob: vi.fn(),
  settleInvalidHistoryResult: vi.fn(),
  consumeSearchScheduleQueueMessage: vi.fn(),
  hasDatabaseConfig: vi.fn()
}));

vi.mock("@/lib/env", () => ({
  hasDatabaseConfig: mocks.hasDatabaseConfig
}));
vi.mock("@/lib/local-reader/auth", () => ({
  assertLocalReaderRequest: mocks.assertLocalReaderRequest
}));
vi.mock("@/lib/local-reader/service", () => ({
  completeLocalReaderJob: mocks.completeLocalReaderJob
}));
vi.mock("@/lib/local-reader/invalid-history-result", () => ({
  settleInvalidHistoryResult: mocks.settleInvalidHistoryResult
}));
vi.mock("@/lib/automation/search-schedule-consumer", () => ({
  consumeSearchScheduleQueueMessage: mocks.consumeSearchScheduleQueueMessage
}));

import { POST } from "./route";

const result = {
  jobId: "job-1",
  courseKey: "cps:grassyhill.cps.golf",
  status: "NO_AVAILABILITY",
  observedAt: "2026-07-27T16:00:00.000Z",
  pageUrl: "https://grassyhill.cps.golf/onlineresweb/search-teetime",
  pageTitle: "Grassy Hill Country Club",
  slots: [],
  readerVersion: "1.3.3"
};

function request() {
  return new NextRequest("https://teetimespot.com/api/local-reader/jobs/job-1/result", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-local-reader-lease": "lease-1",
      "x-local-reader-timestamp": String(
        Date.parse("2026-07-27T16:00:00.000Z")
      )
    },
    body: JSON.stringify(result)
  });
}

describe("local reader result route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertLocalReaderRequest.mockReturnValue(null);
    mocks.hasDatabaseConfig.mockReturnValue(true);
    mocks.settleInvalidHistoryResult.mockReset().mockResolvedValue(false);
    mocks.consumeSearchScheduleQueueMessage.mockReset();
    mocks.consumeSearchScheduleQueueMessage.mockResolvedValue({ outcome: "started" });
    mocks.completeLocalReaderJob.mockResolvedValue({
      searchId: "search-1",
      completedAt: new Date("2026-07-27T16:00:00.000Z"),
      resumeScheduleVersion: 8
    });
  });

  it("rejects a redirected calendar without storing evidence or starting a search", async () => {
    const input = request();
    const response = await POST(new NextRequest(input.url, {
      method: "POST", headers: input.headers,
      body: JSON.stringify({ ...result, pageUrl: "https://grassyhill.cps.golf/challenge" })
    }), { params: Promise.resolve({ id: "job-1" }) });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ code: "INVALID_READER_RESULT" });
    expect(mocks.completeLocalReaderJob).not.toHaveBeenCalled();
    expect(mocks.consumeSearchScheduleQueueMessage).not.toHaveBeenCalled();
  });

  it("keeps invalid history evidence rejected after a failure receipt releases its lease", async () => {
    mocks.settleInvalidHistoryResult.mockResolvedValueOnce(true);
    const input = request();
    const payload = { ...result, pageUrl: "https://www.chronogolf.com/auth" };
    const response = await POST(new NextRequest(input.url, {
      method: "POST", headers: input.headers, body: JSON.stringify(payload),
    }), { params: Promise.resolve({ id: "job-1" }) });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ code: "INVALID_READER_RESULT" });
    expect(mocks.settleInvalidHistoryResult).toHaveBeenCalledExactlyOnceWith({
      jobId: "job-1", leaseToken: "lease-1", payload,
      receivedAt: expect.any(Date), deviceRequestAt: new Date("2026-07-27T16:00:00.000Z"),
    });
    expect(mocks.completeLocalReaderJob).not.toHaveBeenCalled();
    expect(mocks.consumeSearchScheduleQueueMessage).not.toHaveBeenCalled();
  });

  it("keeps a failed settlement retryable instead of discarding the reader receipt", async () => {
    mocks.settleInvalidHistoryResult.mockRejectedValueOnce(new Error("private database detail"));
    const input = request();
    const response = await POST(new NextRequest(input.url, {
      method: "POST", headers: input.headers, body: JSON.stringify({ ...result, slots: "invalid" }),
    }), { params: Promise.resolve({ id: "job-1" }) });
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private database detail");
    expect(mocks.completeLocalReaderJob).not.toHaveBeenCalled();
    expect(mocks.consumeSearchScheduleQueueMessage).not.toHaveBeenCalled();
  });

  it("never settles an unauthenticated invalid body", async () => {
    mocks.assertLocalReaderRequest.mockReturnValueOnce(new Response(null, { status: 401 }));
    const response = await POST(request(), { params: Promise.resolve({ id: "job-1" }) });
    expect(response.status).toBe(401);
    expect(mocks.settleInvalidHistoryResult).not.toHaveBeenCalled();
  });

  it("acknowledges only after result completion durably queues the owning search", async () => {
    const response = await POST(request(), {
      params: Promise.resolve({ id: "job-1" })
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      status: "COMPLETED",
      completedAt: "2026-07-27T16:00:00.000Z"
    });
    expect(mocks.completeLocalReaderJob).toHaveBeenCalledWith({
      jobId: "job-1",
      leaseToken: "lease-1",
      result,
      receivedAt: expect.any(Date),
      deviceRequestAt: new Date("2026-07-27T16:00:00.000Z")
    });
  });

  it("starts the durably queued generation without creating another schedule", async () => {

    const response = await POST(request(), {
      params: Promise.resolve({ id: "job-1" })
    });

    expect(response.status).toBe(200);
    expect(mocks.completeLocalReaderJob).toHaveBeenCalledOnce();
    expect(mocks.consumeSearchScheduleQueueMessage).toHaveBeenCalledExactlyOnceWith({
      searchId: "search-1", scheduleVersion: 8, trigger: "START_FAILED"
    });
    expect(mocks.completeLocalReaderJob.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.consumeSearchScheduleQueueMessage.mock.invocationCallOrder[0]
    );
  });

  it("keeps a completed result acknowledged when Workflow start is uncertain", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.consumeSearchScheduleQueueMessage.mockRejectedValueOnce(new Error("Start response lost"));
    try {
      const response = await POST(request(), { params: Promise.resolve({ id: "job-1" }) });
      expect(response.status).toBe(200);
      expect(mocks.completeLocalReaderJob).toHaveBeenCalledOnce();
      expect(mocks.consumeSearchScheduleQueueMessage).toHaveBeenCalledOnce();
      expect(warning).toHaveBeenCalledOnce();
    } finally {
      warning.mockRestore();
    }
  });

  it.each([
    { searchId: null, resumeScheduleVersion: null },
    { searchId: "search-1", resumeScheduleVersion: null }
  ])("does not start a detached or no-longer-current search: %j", async (resume) => {
    mocks.completeLocalReaderJob.mockResolvedValueOnce({
      ...resume, completedAt: new Date("2026-07-27T16:00:00.000Z")
    });
    const response = await POST(request(), { params: Promise.resolve({ id: "job-1" }) });
    expect(response.status).toBe(200);
    expect(mocks.consumeSearchScheduleQueueMessage).not.toHaveBeenCalled();
  });

  it("does not start an uncommitted reader result", async () => {
    mocks.completeLocalReaderJob.mockRejectedValueOnce(new Error("Reader lease changed"));
    const response = await POST(request(), { params: Promise.resolve({ id: "job-1" }) });
    expect(response.status).toBe(409);
    expect(mocks.consumeSearchScheduleQueueMessage).not.toHaveBeenCalled();
  });
});
