import { randomUUID } from "node:crypto";

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { browserFamily, calendarMaxAge, calendars } from "@/lib/simulators/browser-calendar";
import { isSimulatorModeEnabled } from "@/lib/simulators/config";

import { normalizeProviderFamilyKey } from "./provider-capabilities";

export const GLOBAL_PROVIDER_REQUEST_KEY = "__GLOBAL_PROVIDER_REQUEST__";
const PROVIDER_FAMILY_MUTEX_SLOT = -1;
const PROVIDER_REQUEST_SLOTS = 2;
const PROVIDER_REQUEST_LEASE_MS = 2 * 60 * 1000;
const PROVIDER_REQUEST_HEARTBEAT_MS = 30 * 1000;
const PROVIDER_REQUEST_CLAIM_ATTEMPTS = 8;
const PROVIDER_REQUEST_RETRY_MS = 500;
const CALENDAR_HEAD_START_MS = 15_000;

export type ProviderRequestLease = {
  providerFamilyKey: string;
  globalSlot: number;
  leaseToken: string;
};

type ProviderRequestLeaseDependencies = {
  claim: (providerFamilyKey: string) => Promise<ProviderRequestLease | null>;
  renew: (lease: ProviderRequestLease) => Promise<boolean>;
  release: (lease: ProviderRequestLease) => Promise<void>;
  wait: (milliseconds: number) => Promise<void>;
};

const defaultDependencies: ProviderRequestLeaseDependencies = {
  claim: claimProviderRequestLease,
  renew: renewProviderRequestLease,
  release: releaseProviderRequestLease,
  wait: (milliseconds) =>
    new Promise((resolve) => {
      setTimeout(resolve, milliseconds);
    })
};

export async function runWithProviderRequestLease<T>(
  providerFamilyKey: string,
  worker: () => Promise<T>,
  dependencies: ProviderRequestLeaseDependencies = defaultDependencies,
  attempts = PROVIDER_REQUEST_CLAIM_ATTEMPTS
) {
  const normalizedFamily = normalizeProviderFamilyKey(providerFamilyKey);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const lease = await dependencies.claim(normalizedFamily);
    if (lease) {
      const heartbeatController = new AbortController();
      let heartbeatError: unknown = null;
      const heartbeat = maintainProviderRequestLease(
        lease,
        dependencies.renew,
        heartbeatController.signal
      ).catch((error) => {
        heartbeatError = error;
      });
      try {
        const value = await worker();
        heartbeatController.abort();
        await heartbeat;
        if (heartbeatError) {
          throw heartbeatError;
        }
        return { acquired: true as const, value };
      } finally {
        heartbeatController.abort();
        await heartbeat;
        await dependencies.release(lease);
      }
    }
    if (attempt < attempts - 1) {
      await dependencies.wait(PROVIDER_REQUEST_RETRY_MS);
    }
  }
  return { acquired: false as const };
}

async function maintainProviderRequestLease(
  lease: ProviderRequestLease,
  renew: ProviderRequestLeaseDependencies["renew"],
  signal: AbortSignal
) {
  while (await waitForProviderRequestHeartbeat(signal)) {
    if (!(await renew(lease))) {
      throw new Error("Provider request lease expired while provider work was still running");
    }
  }
}

function waitForProviderRequestHeartbeat(signal: AbortSignal) {
  if (signal.aborted) {
    return Promise.resolve(false);
  }

  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, PROVIDER_REQUEST_HEARTBEAT_MS);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// Background history can use only the second global slot and never queues
// behind a customer or another worker for the same provider.
export function tryBackgroundProviderRead<T>(family: string, worker: () => Promise<T>) {
  return runWithProviderRequestLease(family, worker, {
    ...defaultDependencies,
    claim: key => claimProviderRequestLease(key, true)
  }, 1);
}

// Recheck demand at each direct calendar read or browser turn. Up to four
// already queued same-origin scripts/styles can share one serial turn.
// Documents, data and form requests always claim separately. Keep all
// history, discovery, and the rolling calendar on their existing slot.
export function tryScheduledRevalidationRead<T>(family: string, worker: () => Promise<T>) {
  return runWithProviderRequestLease(family, worker, {
    ...defaultDependencies,
    claim: key => prisma.$transaction(tx => {
      const now=new Date();
      return claimProviderSlot(tx,key,true,randomUUID(),now,new Date(+now+PROVIDER_REQUEST_LEASE_MS),"revalidation");
    })
  }, 1);
}

export const tryScheduledSimulatorResource = tryScheduledRevalidationRead;

export async function claimProviderRequestLease(providerFamilyKey: string, background = false) {
  providerFamilyKey = normalizeProviderFamilyKey(providerFamilyKey);
  const now = new Date();
  return prisma.$transaction(transaction => claimProviderSlot(transaction, providerFamilyKey,
    background, randomUUID(), now, new Date(+now + PROVIDER_REQUEST_LEASE_MS)));
}

// The signed reader can reserve the same background slot atomically with its
// bounded browser lease. An abandoned claim expires with that lease.
export async function claimProviderSlot(transaction: Prisma.TransactionClient, providerFamilyKey: string,
  background: boolean, leaseToken: string, now: Date, leaseExpiresAt: Date,
  backgroundKind: "history" | "calendar" | "revalidation" = "history") {
    // A browser releases capacity between individual page resources. Don't
    // fill that gap with another history request while alerts are waiting.
    // Existing reads finish normally and the next history tick can resume.
    if (background && await transaction.localReaderJob.findFirst({
      where: { purpose: "RECIPE_CHECK", status: { in: ["PENDING", "LEASED"] }, jobExpiresAt: { gt: now } },
      select: { id: true },
    })) return null;
    // Give the calendar worker one polling interval to refresh a live feed.
    // An offline reader or an abandoned calendar must not starve history.
    const idleResource = background && backgroundKind==="revalidation" &&
      !await transaction.teeSearch.findFirst({where:{status:"ACTIVE"},select:{id:true}});
    if (background && !idleResource && backgroundKind !== "calendar" && isSimulatorModeEnabled() &&
        await transaction.simulatorCalendar.findFirst({
          where: {
            failure: null,
            observedAt: { gt: new Date(+now - calendarMaxAge), lte: now },
            nextCheckAt: { lte: new Date(+now + CALENDAR_HEAD_START_MS) },
            offering: {
              active: true, kind: "SIMULATOR", providerFamilyKey: browserFamily,
              bookingUrl: { in: Object.values(calendars).map(calendar => calendar.booking) },
              monitoringMode: "AUTOMATIC", monitoringState: "HEALTHY",
              automationEligibility: "ALLOWED", publicAccessStatus: "PUBLIC",
            },
          },
          select: { offeringId: true },
        })) return null;
    const familyRows = await transaction.$queryRaw<Array<{ leaseToken: string }>>(
      Prisma.sql`
        INSERT INTO "ProviderRequestLease" (
          "providerFamilyKey", "slot", "leaseToken", "leaseExpiresAt", "updatedAt"
        )
        VALUES (
          ${providerFamilyKey}, ${PROVIDER_FAMILY_MUTEX_SLOT}, ${leaseToken}, ${leaseExpiresAt}, ${now}
        )
        ON CONFLICT ("providerFamilyKey", "slot") DO UPDATE
        SET
          "leaseToken" = EXCLUDED."leaseToken",
          "leaseExpiresAt" = EXCLUDED."leaseExpiresAt",
          "updatedAt" = EXCLUDED."updatedAt"
        WHERE "ProviderRequestLease"."leaseExpiresAt" <= ${now}
        RETURNING "leaseToken"
      `
    );
    if (!familyRows[0]) {
      return null;
    }

    // An idle revalidation takes at most slot zero and never competes with
    // slot one. As soon as any search is active the normal history rules apply.
    const firstSlot=background && !idleResource ? 1 : 0;
    for (let globalSlot = firstSlot; globalSlot < (idleResource?1:PROVIDER_REQUEST_SLOTS); globalSlot += 1) {
      const globalRows = await transaction.$queryRaw<Array<{ slot: number }>>(
        Prisma.sql`
          INSERT INTO "ProviderRequestLease" (
            "providerFamilyKey", "slot", "leaseToken", "leaseExpiresAt", "updatedAt"
          )
          VALUES (
            ${GLOBAL_PROVIDER_REQUEST_KEY}, ${globalSlot}, ${leaseToken}, ${leaseExpiresAt}, ${now}
          )
          ON CONFLICT ("providerFamilyKey", "slot") DO UPDATE
          SET
            "leaseToken" = EXCLUDED."leaseToken",
            "leaseExpiresAt" = EXCLUDED."leaseExpiresAt",
            "updatedAt" = EXCLUDED."updatedAt"
          WHERE "ProviderRequestLease"."leaseExpiresAt" <= ${now}
          RETURNING "slot"
        `
      );
      if (globalRows[0]) {
        return {
          providerFamilyKey,
          globalSlot: globalRows[0].slot,
          leaseToken
        };
      }
    }

    await transaction.providerRequestLease.deleteMany({
      where: {
        providerFamilyKey,
        slot: PROVIDER_FAMILY_MUTEX_SLOT,
        leaseToken
      }
    });
    return null;
}

async function renewProviderRequestLease(lease: ProviderRequestLease) {
  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() + PROVIDER_REQUEST_LEASE_MS);

  try {
    return await prisma.$transaction(async (transaction) => {
      const family = await transaction.providerRequestLease.updateMany({
        where: {
          providerFamilyKey: lease.providerFamilyKey,
          slot: PROVIDER_FAMILY_MUTEX_SLOT,
          leaseToken: lease.leaseToken,
          leaseExpiresAt: { gt: now }
        },
        data: { leaseExpiresAt, updatedAt: now }
      });
      const global = await transaction.providerRequestLease.updateMany({
        where: {
          providerFamilyKey: GLOBAL_PROVIDER_REQUEST_KEY,
          slot: lease.globalSlot,
          leaseToken: lease.leaseToken,
          leaseExpiresAt: { gt: now }
        },
        data: { leaseExpiresAt, updatedAt: now }
      });
      if (family.count !== 1 || global.count !== 1) {
        throw new ProviderRequestLeaseLostError();
      }
      return true;
    });
  } catch (error) {
    if (error instanceof ProviderRequestLeaseLostError) {
      return false;
    }
    throw error;
  }
}

class ProviderRequestLeaseLostError extends Error {}

export async function releaseProviderRequestLease(lease: ProviderRequestLease) {
  await prisma.$transaction([
    prisma.providerRequestLease.deleteMany({
      where: {
        providerFamilyKey: lease.providerFamilyKey,
        slot: PROVIDER_FAMILY_MUTEX_SLOT,
        leaseToken: lease.leaseToken
      }
    }),
    prisma.providerRequestLease.deleteMany({
      where: {
        providerFamilyKey: GLOBAL_PROVIDER_REQUEST_KEY,
        slot: lease.globalSlot,
        leaseToken: lease.leaseToken
      }
    })
  ]);
}

export function releaseHistorySlots(transaction: Prisma.TransactionClient, leaseToken: string) {
  return transaction.providerRequestLease.deleteMany({
    where: { leaseToken, slot: { in: [PROVIDER_FAMILY_MUTEX_SLOT, 1] } }
  });
}
