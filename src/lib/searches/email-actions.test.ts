import { beforeEach, describe, expect, it, vi } from "vitest";

import { outdoorVerificationEmail, outdoorVerificationOwner } from "@/lib/automation/outdoor-verification-owner";
import { prisma } from "@/lib/prisma";
import {
  stopOutdoorVerification,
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

describe("search stop actions", () => {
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

  const run = { id: "search-1", createdAt: new Date("2026-12-30T10:42:22.122Z") };
  const verifiedScope = {
    createdAt: run.createdAt, alertGroupId: null, trafficClass: "TEST", mode: "OUTDOOR", syntheticMultiCycle: true,
    user: { clerkUserId: outdoorVerificationOwner, email: outdoorVerificationEmail },
    alertEmail: { equals: outdoorVerificationEmail, not: null },
    additionalEmails: { isEmpty: true }, emailDeliveries: { none: {} }
  };
  const active = { id: run.id, userId: "owner", status: "ACTIVE", alertGroupId: null };

  it("stops only the original verification and suppresses matches without a golfer stop event", async () => {
    mockedPrisma.teeSearch.findFirst.mockResolvedValue(active as never);
    mockedPrisma.teeSearch.findMany.mockResolvedValue([{ id: run.id }] as never);
    mockedPrisma.teeSearch.updateMany.mockResolvedValue({ count: 1 });
    await expect(stopOutdoorVerification(run)).resolves.toEqual({ id: run.id, status: "CANCELLED", changed: true });
    expect(mockedPrisma.teeSearch.findFirst.mock.calls.map(([args]) => args?.where)).toEqual([
      { id: run.id, ...verifiedScope }, { id: run.id, userId: "owner", ...verifiedScope }
    ]);
    expect(mockedPrisma.teeSearch.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: run.id, userId: "owner", status: { in: ["ACTIVE", "PAUSED"] } }
    }));
    expect(deliveryOutboxMocks.lockSearchForAlertMutation).toHaveBeenCalledWith(
      prisma, { searchId: run.id, userId: "owner" }
    );
    expect(mockedPrisma.teeSearch.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [run.id] }, userId: "owner", ...verifiedScope },
      data: expect.objectContaining({
        status: "CANCELLED", checkStatus: "STOPPED", nextCheckAt: null, workflowRunId: null,
        scheduleVersion: { increment: 1 }, alertGeneration: { increment: 1 },
        lastCheckOutcome: "Outdoor verification stopped."
      })
    });
    expect(mockedPrisma.teeTimeMatch.updateMany).toHaveBeenCalledWith({
      where: { teeSearchId: { in: [run.id] }, alertStatus: "PENDING" },
      data: { alertStatus: "SUPPRESSED", sentAt: null }
    });
    expect(mockedPrisma.websiteEvent.create).not.toHaveBeenCalled();
  });

  it("leaves the search alone if the verification no longer matches after the owner lock", async () => {
    mockedPrisma.teeSearch.findFirst.mockResolvedValueOnce(active as never).mockResolvedValueOnce(null);
    await expect(stopOutdoorVerification(run)).resolves.toBeNull();
    expect(deliveryOutboxMocks.lockSearchForAlertMutation).not.toHaveBeenCalled();
    expect(mockedPrisma.teeSearch.updateMany).not.toHaveBeenCalled();
    expect(mockedPrisma.websiteEvent.create).not.toHaveBeenCalled();
  });

  it("rolls back cleanup when the exact no-delivery test changes before the final write", async () => {
    mockedPrisma.teeSearch.findFirst.mockResolvedValue(active as never);
    mockedPrisma.teeSearch.findMany.mockResolvedValue([{ id: run.id }] as never);
    mockedPrisma.teeSearch.updateMany.mockResolvedValue({ count: 0 });
    await expect(stopOutdoorVerification(run)).rejects.toThrow("Outdoor verification changed during cleanup");
    expect(mockedPrisma.teeTimeMatch.updateMany).not.toHaveBeenCalled();
    expect(mockedPrisma.websiteEvent.create).not.toHaveBeenCalled();
  });

  it("preserves the normal cancellation message and event for an owner stop link", async () => {
    mockedPrisma.teeSearch.findFirst.mockResolvedValue(active as never);
    mockedPrisma.teeSearch.findMany.mockResolvedValue([{ id: run.id }] as never);
    mockedPrisma.teeSearch.updateMany.mockResolvedValue({ count: 1 });
    await stopOwnedTeeSearchFromEmail(run.id, "cancelled", "golfer");
    expect(mockedPrisma.teeSearch.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ lastCheckOutcome: "Cancelled from an email alert." })
    }));
    expect(mockedPrisma.websiteEvent.create).toHaveBeenCalledWith({
      data: { name: "search_stopped_cancelled", page: "/alerts/stop", metadata: { searchId: run.id, reason: "cancelled" } }
    });
  });
});
