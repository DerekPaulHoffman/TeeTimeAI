import { Prisma } from "@prisma/client";

import { outdoorVerificationWhere } from "@/lib/automation/outdoor-verification-owner";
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
  return stopTeeSearch(searchId, { source: "email", reason });
}

export async function stopOwnedTeeSearchFromEmail(
  searchId: string,
  reason: EmailStopReason,
  clerkUserId: string
) {
  return stopTeeSearch(searchId, { source: "email", reason, clerkUserId });
}

export async function stopOutdoorVerification(run: { id: string; createdAt: Date }) {
  return stopTeeSearch(run.id, { source: "verification", createdAt: run.createdAt });
}

async function stopTeeSearch(
  searchId: string,
  action: { source: "email"; reason: EmailStopReason; clerkUserId?: string } |
    { source: "verification"; createdAt: Date }
) {
  // Bind cleanup to the exact ungrouped, no-delivery run. A synthetic test
  // must never follow an alert group or record a golfer's stop-link visit.
  const verification = action.source === "verification";
  const scope: Prisma.TeeSearchWhereInput = verification
    ? { ...outdoorVerificationWhere, createdAt: action.createdAt, alertGroupId: null, emailDeliveries: { none: {} } }
    : action.clerkUserId ? { user: { clerkUserId: action.clerkUserId } } : {};
  const reason = verification ? "cancelled" : action.reason;
  return prisma.$transaction(async (transaction) => {
    const search = await transaction.teeSearch.findFirst({
      where: { id: searchId, ...scope },
      select: { id: true, status: true, userId: true }
    });

    if (!search) {
      return null;
    }

    await lockAlertOwner(transaction, search.userId);
    const current = await transaction.teeSearch.findFirst({
      where: { id: searchId, userId: search.userId, ...scope },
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
    const stopped = await transaction.teeSearch.updateMany({
      where: { id: { in: ids }, userId: search.userId, ...(verification ? scope : {}) },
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
        lastCheckOutcome: verification
          ? "Outdoor verification stopped."
          : reason === "booked"
            ? "Stopped from email after the golfer booked."
            : "Cancelled from an email alert."
      }
    });

    if (verification && stopped.count !== 1) throw new Error("Outdoor verification changed during cleanup");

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

    if (!verification) await transaction.websiteEvent.create({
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
