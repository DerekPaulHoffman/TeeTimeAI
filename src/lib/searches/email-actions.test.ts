import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import {
  stopOwnedTeeSearchFromEmail,
  stopTeeSearchFromEmail
} from "./email-actions";

const deliveryOutboxMocks = vi.hoisted(() => ({
  lockSearchForAlertMutation: vi.fn()
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    teeSearch: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn()
    },
    teeTimeMatch: {
      updateMany: vi.fn()
    },
    websiteEvent: {
      create: vi.fn()
    }
  }
}));
vi.mock("@/lib/email/search-delivery-outbox", () => deliveryOutboxMocks);

const mockedPrisma = vi.mocked(prisma, { deep: true });

describe("stopTeeSearchFromEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedPrisma.teeSearch.findMany.mockResolvedValue([]);
    mockedPrisma.$transaction.mockImplementation(async (callback) =>
      (callback as (transaction: typeof prisma) => Promise<unknown>)(prisma)
    );
    deliveryOutboxMocks.lockSearchForAlertMutation.mockResolvedValue({
      id: "search-1",
      status: "ACTIVE"
    });
  });

  it("marks a booked search complete and stops every future notification path", async () => {
    mockedPrisma.teeSearch.findFirst.mockResolvedValue({
      id: "search-1",
      userId: "owner",
      status: "ACTIVE"
    } as never);
    mockedPrisma.teeSearch.findMany.mockResolvedValue([{ id: "search-1" }] as never);
    mockedPrisma.teeTimeMatch.updateMany.mockResolvedValue({ count: 2 } as never);
    mockedPrisma.websiteEvent.create.mockResolvedValue({ id: "event-1" } as never);

    await expect(stopTeeSearchFromEmail("search-1", "booked")).resolves.toEqual({
      id: "search-1",
      status: "COMPLETED",
      changed: true
    });
    expect(mockedPrisma.teeSearch.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["search-1"] }, userId: "owner" },
        data: expect.objectContaining({
          status: "COMPLETED",
          checkStatus: "STOPPED",
          nextCheckAt: null,
          workflowRunId: null,
          scheduleVersion: { increment: 1 },
          alertGeneration: { increment: 1 }
        })
      })
    );
    expect(deliveryOutboxMocks.lockSearchForAlertMutation).toHaveBeenCalledWith(
      prisma,
      { searchId: "search-1", userId: "owner" }
    );
    expect(mockedPrisma.teeTimeMatch.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { teeSearchId: { in: ["search-1"] }, alertStatus: "PENDING" },
        data: { alertStatus: "SUPPRESSED", sentAt: null }
      })
    );
    expect(mockedPrisma.websiteEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: "search_stopped_booked" })
      })
    );
  });

  it("leaves an already-cancelled search unchanged", async () => {
    mockedPrisma.teeSearch.findFirst.mockResolvedValue({
      id: "search-1",
      userId: "owner",
      status: "CANCELLED"
    } as never);

    await expect(stopTeeSearchFromEmail("search-1", "cancelled")).resolves.toEqual({
      id: "search-1",
      status: "CANCELLED",
      changed: false
    });
    expect(mockedPrisma.teeSearch.updateMany).not.toHaveBeenCalled();
    expect(mockedPrisma.teeTimeMatch.updateMany).not.toHaveBeenCalled();
  });

  it("does not let an invalid legacy link act on another owner's search", async () => {
    mockedPrisma.teeSearch.findFirst.mockResolvedValue(null);

    await expect(
      stopOwnedTeeSearchFromEmail("search-1", "cancelled", "owner-1")
    ).resolves.toBeNull();
    expect(mockedPrisma.teeSearch.findFirst).toHaveBeenCalledWith({
      where: {
        id: "search-1",
        user: { clerkUserId: "owner-1" }
      },
      select: { id: true, status: true, userId: true }
    });
    expect(mockedPrisma.teeSearch.updateMany).not.toHaveBeenCalled();
  });
});
