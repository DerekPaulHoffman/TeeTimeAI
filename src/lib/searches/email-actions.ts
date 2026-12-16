import { Prisma } from "@prisma/client";

import type { EmailStopReason } from "@/lib/email/search-actions";
import { lockSearchForAlertMutation } from "@/lib/email/search-delivery-outbox";
import { prisma } from "@/lib/prisma";
import { groupMemberWhere, groupTransactionOptions, lockAlertOwner } from "./alert-group";

export async function getEmailStopSearchSummary(searchId: string) {
  const search = await prisma.teeSearch.findUnique({
    where: { id: searchId },
    select: {
      id: true,
      userId: true,
      alertGroupId: true,
      date: true,
      startTime: true,
      endTime: true,
      players: true,
      status: true,
      preferences: {
        orderBy: { rank: "asc" },
        select: {
          rank: true,
          course: { select: { name: true, timeZone: true } }
        }
      }
    }
  });
  return withStopDates(search);
}

export async function getOwnerEmailStopSearchSummary(
  searchId: string,
  clerkUserId: string
) {
  const search = await prisma.teeSearch.findFirst({
    where: {
      id: searchId,
      user: { clerkUserId }
    },
    select: {
      id: true,
      userId: true,
      alertGroupId: true,
      date: true,
      startTime: true,
      endTime: true,
      players: true,
      status: true,
      preferences: {
        orderBy: { rank: "asc" },
        select: {
          rank: true,
          course: { select: { name: true, timeZone: true } }
        }
      }
    }
  });
  return withStopDates(search);
}

async function withStopDates<T extends { userId: string; alertGroupId: string | null; date: Date; status: string }>(search: T | null) {
  if (!search) return null;
  const remaining = search.alertGroupId ? await prisma.teeSearch.findMany({
    where: { userId: search.userId, alertGroupId: search.alertGroupId, status: { in: ["ACTIVE", "PAUSED"] } },
    select: { date: true, status: true }, orderBy: { date: "asc" },
  }) : [];
  return { ...search, status: remaining[0]?.status ?? search.status,
    dates: remaining.length ? remaining.map(member => member.date) : [search.date] };
}

export async function stopTeeSearchFromEmail(
  searchId: string,
  reason: EmailStopReason
) {
  return stopTeeSearch(searchId, reason);
}

export async function stopOwnedTeeSearchFromEmail(
  searchId: string,
  reason: EmailStopReason,
  clerkUserId: string
) {
  return stopTeeSearch(searchId, reason, clerkUserId);
}

async function stopTeeSearch(
  searchId: string,
  reason: EmailStopReason,
  clerkUserId?: string
) {
  return prisma.$transaction(async (transaction) => {
    const search = await transaction.teeSearch.findFirst({
      where: {
        id: searchId,
        ...(clerkUserId ? { user: { clerkUserId } } : {})
      },
      select: { id: true, status: true, userId: true }
    });

    if (!search) {
      return null;
    }

    await lockAlertOwner(transaction, search.userId);
    const current = await transaction.teeSearch.findFirst({
      where: { id: searchId, userId: search.userId, ...(clerkUserId ? { user: { clerkUserId } } : {}) },
      select: { alertGroupId: true, status: true },
    });
    if (!current) return null;
    const members = await transaction.teeSearch.findMany({
      where: { ...groupMemberWhere(search.userId, searchId, current.alertGroupId), status: { in: ["ACTIVE", "PAUSED"] } },
      select: { id: true }, orderBy: { date: "asc" },
    });
    const status = reason === "booked" ? "COMPLETED" : "CANCELLED";
    const ids: string[] = [];
    for (const member of members) {
      const locked = await lockSearchForAlertMutation(transaction, { searchId: member.id, userId: search.userId });
      if (locked.status === "ACTIVE" || locked.status === "PAUSED") ids.push(locked.id);
    }
    if (!ids.length) return { id: searchId, status: current.status, changed: false };
    await transaction.teeSearch.updateMany({
      where: { id: { in: ids }, userId: search.userId },
      data: {
        status,
        scheduleVersion: { increment: 1 },
        alertGeneration: { increment: 1 },
        checkStatus: "STOPPED",
        nextCheckAt: null,
        workflowRunId: null,
        checkLeaseToken: null,
        checkLeaseExpiresAt: null,
        recheckRequestedAt: null,
        lastCheckOutcome:
          reason === "booked"
            ? "Stopped from email after the golfer booked."
            : "Cancelled from an email alert."
      }
    });

    await transaction.teeTimeMatch.updateMany({
      where: {
        teeSearchId: { in: ids },
        alertStatus: "PENDING"
      },
      data: {
        alertStatus: "SUPPRESSED",
        sentAt: null
      }
    });

    await transaction.websiteEvent.create({
      data: {
        name: reason === "booked" ? "search_stopped_booked" : "search_stopped_cancelled",
        page: "/alerts/stop",
        metadata: {
          searchId,
          reason
        } satisfies Prisma.InputJsonObject
      }
    });

    return { id: searchId, status, changed: true };
  }, groupTransactionOptions);
}
