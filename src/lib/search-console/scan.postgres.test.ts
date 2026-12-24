// @vitest-environment node
import { afterAll, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { latestReport, scan } from "./scan";

const fixtures = vi.hoisted(() => ({
  inspect: vi
    .fn()
    .mockResolvedValue({
      indexStatusResult: { verdict: "NEUTRAL", coverageState: "Crawled - currently not indexed" }
    })
}));
vi.mock("./google", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./google")>()),
  connect: async () => ({ traffic: async () => new Map(), inspect: fixtures.inspect })
}));

const db = process.env.GSC_TEST_DATABASE_URL;
afterAll(async () => {
  if (db) await prisma.$disconnect();
});
it.skipIf(!db)(
  "atomically claims a single live sitemap scan and persists the ranked inputs",
  async () => {
    if (
      !db ||
      db !== process.env.DATABASE_URL ||
      !["localhost", "127.0.0.1"].includes(new URL(db).hostname) ||
      new URL(db).pathname !== "/tts_gsc_test"
    )
      throw new Error("Use an isolated local GSC database");
    const settings = { provider: "mock", account: "mock" };
    expect(await latestReport()).toBeNull();
    const results = await Promise.all([scan(settings), scan(settings)]);
    expect(results.filter((r) => r.status === "complete")).toHaveLength(1);
    const report = await latestReport();
    expect(report?.pages.length).toBeGreaterThan(10);
    expect(report?.pages.every((p) => p.result?.state === "candidate")).toBe(true);
    expect((await scan(settings)).status).toMatch(/finished/);
    expect(fixtures.inspect).toHaveBeenCalledTimes(report!.pages.length);
  },
  20000
);
