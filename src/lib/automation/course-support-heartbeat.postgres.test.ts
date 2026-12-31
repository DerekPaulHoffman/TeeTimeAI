// @vitest-environment node
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { expect, it, vi } from "vitest";

let client: PrismaClient;
vi.mock("@/lib/prisma", () => ({ prisma: client }));
const url = process.env.OUTDOOR_TEST_DATABASE_URL;

it.skipIf(!url).each(["operation", "verification"] as const)(
  "rechecks expiry after a row lock stalls the %s heartbeat and keeps another worker moving",
  async kind => {
    const parsed = new URL(url!);
    if (parsed.hostname !== "127.0.0.1" || parsed.pathname !== "/outdoor_preview") {
      throw Error("Isolated outdoor database required");
    }
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    const ids = [randomUUID(), randomUUID()];
    try {
      const { heartbeatCourseSupportBatch, renewCourseSupportBatchOperationLease } =
        await import("./course-support-batches");
      const initial = new Date(Date.now() - 60_000);
      await client.courseSupportBatch.createMany({ data: ids.map(id => ({
        id, reference: id, ownerThreadId: id, leaseToken: id, baseSha: "a".repeat(40),
        providerFamilyKey: "fixture", failureFingerprint: id, summary: { plannedPaths: [] },
        heartbeatAt: initial, leaseExpiresAt: new Date(Date.now() + 60_000),
      })) });
      const renew = (id: string) => {
        const input = { batchId: id, ownerThreadId: id, leaseToken: id, now: initial };
        return kind === "operation" ? renewCourseSupportBatchOperationLease(input) : heartbeatCourseSupportBatch(input);
      };
      let pending: ReturnType<typeof renew> | undefined;
      await client.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "CourseSupportBatch" WHERE id = ${ids[0]} FOR UPDATE`;
        pending = renew(ids[0]);
        // Synchronize on a real lock wait so the first read has succeeded.
        // A timing-only test could expire the job before it even starts.
        const deadline = Date.now() + 3000;
        for (;;) {
          const [row] = await tx.$queryRaw<Array<{ waiting: boolean }>>`
            SELECT EXISTS(SELECT FROM pg_locks
              WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS waiting`;
          if (row.waiting) break;
          if (Date.now() >= deadline) throw Error("Missing blocked renewal");
          await wait(10);
        }
        expect(await renew(ids[1])).toMatchObject({ outcome: "ready", heartbeatRecorded: true });
        await tx.$executeRaw`UPDATE "CourseSupportBatch"
          SET "leaseExpiresAt" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 millisecond'
          WHERE id = ${ids[0]}`;
      });
      expect(await pending).toMatchObject({ outcome: "recovery_required", heartbeatRecorded: false });
      const batch = await client.courseSupportBatch.findUniqueOrThrow({ where: { id: ids[0] } });
      expect(batch).toMatchObject({ revision: 0, heartbeatAt: initial });
      expect(+batch.leaseExpiresAt).toBeLessThanOrEqual(Date.now());
    } finally {
      await client.courseSupportBatch.deleteMany({ where: { id: { in: ids } } });
      await client.$disconnect();
    }
  }, 20000,
);
