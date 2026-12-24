import { Prisma } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rentalWrites, verificationTime } from "./rental-verification-writes";
import { canChangeWindow, verifiedRentalPair } from "./simulator-background-check";

afterEach(() => vi.restoreAllMocks());
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};
const prismaError = (code: string, meta?: Record<string, unknown>) => new Prisma.PrismaClientKnownRequestError("fixture transaction failure", {
  code, clientVersion: "test", ...(meta ? { meta } : {}),
});

describe("short rental verification writes", () => {
  it("serializes concurrent short writes without starting another worker's callback early", async () => {
    const firstReady = deferred(), releaseFirst = deferred(), order: string[] = [];
    const write = rentalWrites();
    let running = 0, maximum = 0;
    const first = write(async () => {
      maximum = Math.max(maximum, ++running); order.push("first-start"); firstReady.resolve();
      await releaseFirst.promise;
      order.push("first-end"); running--; return "first";
    });
    const second = write(async () => {
      maximum = Math.max(maximum, ++running); order.push("second"); running--; return "second";
    });
    const third = write(async () => {
      maximum = Math.max(maximum, ++running); order.push("third"); running--; return "third";
    });
    await firstReady.promise;
    expect(order).toEqual(["first-start"]);
    releaseFirst.resolve();
    expect(await Promise.all([first, second, third])).toEqual(["first", "second", "third"]);
    expect(order).toEqual(["first-start", "first-end", "second", "third"]);
    expect(maximum).toBe(1);
  });

  it("releases the local queue after the prior worker fails", async () => {
    const failure = Error("unrelated failure"), write = rentalWrites(), next = vi.fn(async () => "next");
    const first = write(async () => { throw failure; });
    const rejected = expect(first).rejects.toBe(failure);
    const second = write(next);
    await rejected;
    expect(await second).toBe("next");
    expect(next).toHaveBeenCalledOnce();
  });

  it.each([
    ["Prisma serialization", () => prismaError("P2034")],
    ["PostgreSQL serialization", () => prismaError("P2010", { code: "40001" })],
    ["PostgreSQL deadlock", () => prismaError("P2010", { code: "40P01" })],
    ["adapter commit conflict", () => Object.assign(Error("commit conflict"), {
      name: "DriverAdapterError", cause: { kind: "TransactionWriteConflict" },
    })],
  ] as const)("bounds retries for %s and releases the next queued writer after exhaustion", async (_name, conflict) => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const wait = vi.fn(async (ms: number) => { expect(ms).toBeGreaterThan(0); }), write = rentalWrites(wait), failure = conflict();
    const work = vi.fn(async () => { throw failure; });
    const first = expect(write(work)).rejects.toBe(failure);
    const next = write(async () => "next writer");
    await first;
    expect(work).toHaveBeenCalledTimes(5);
    expect(wait.mock.calls.map(([ms]) => ms)).toEqual([35, 55, 95, 175]);
    expect(await next).toBe("next writer");
  });

  it("retains local serialization while waiting to retry a rolled-back transaction", async () => {
    const retryReached = deferred(), retryAllowed = deferred(), events: string[] = [];
    const wait = async () => { retryReached.resolve(); await retryAllowed.promise; };
    const write = rentalWrites(wait);
    const work = vi.fn(async () => { events.push("attempt"); if (events.length === 1) throw prismaError("P2034"); return "committed"; });
    const first = write(work), second = write(async () => { events.push("next writer"); return "next"; });
    await retryReached.promise;
    expect(events).toEqual(["attempt"]);
    retryAllowed.resolve();
    expect(await Promise.all([first, second])).toEqual(["committed", "next"]);
    expect(events).toEqual(["attempt", "attempt", "next writer"]);
    expect(work).toHaveBeenCalledTimes(2);
  });

  it.each([Error("network unavailable"), prismaError("P2002"), prismaError("P2028"),
    prismaError("P2010", { code: "42501" }), Object.assign(Error("unverified code"), { code: "P2034" })])
    ("does not replay an unrelated or unverified error: %j", async failure => {
      const wait = vi.fn(async (ms: number) => { expect(ms).toBeGreaterThan(0); }), work = vi.fn(async () => { throw failure; });
      await expect(rentalWrites(wait)(work)).rejects.toBe(failure);
      expect(work).toHaveBeenCalledOnce(); expect(wait).not.toHaveBeenCalled();
    });
});

describe("database-authoritative rental verification time", () => {
  it("uses PostgreSQL's timestamp unchanged when it is four seconds ahead of the desktop", async () => {
    const desktop = Date.parse("2030-01-01T12:00:00Z"), database = new Date(desktop + 4000);
    vi.spyOn(Date, "now").mockReturnValue(desktop);
    const query = vi.fn(async () => [{ now: database }]);
    const result = await verificationTime({ $queryRaw: query } as unknown as Pick<Prisma.TransactionClient, "$queryRaw">);
    expect(result).toBe(database);
    expect(query).toHaveBeenCalledOnce();
    expect((query.mock.calls[0] as unknown as [TemplateStringsArray])[0].join("")).toMatch(/SELECT\s+clock_timestamp\(\)\s+AS now/i);
    const a = { observedAt: new Date(+database - 1000).toISOString(), starts: 2, date: "2030-01-04",
      offeringId: "offering", revision: 12, runtime: "a".repeat(40), source: "verified configuration" };
    expect(verifiedRentalPair(a, { ...a, observedAt: database.toISOString() }, +result)).toBe(true);
  });
  it.each([[], [{}], [{ now: null }], [{ now: "2030-01-01T12:00:00Z" }], [{ now: 1893499200000 }], [{ now: new Date(NaN) }]].map(rows => ({ rows })))
    ("rejects an absent or invalid database timestamp without falling back to workstation time: %j", async ({ rows }) => {
      const query = vi.fn(async () => rows);
      await expect(verificationTime({ $queryRaw: query } as unknown as Pick<Prisma.TransactionClient, "$queryRaw">))
        .rejects.toThrow("VERIFICATION_CLOCK_UNAVAILABLE");
      expect(query).toHaveBeenCalledOnce();
    });
  it("preserves a database read failure without replacing it with desktop time", async () => {
    const failure = Error("database unavailable"), query = vi.fn(async () => { throw failure; });
    await expect(verificationTime({ $queryRaw: query } as unknown as Pick<Prisma.TransactionClient, "$queryRaw">)).rejects.toBe(failure);
    expect(query).toHaveBeenCalledOnce();
  });
});

describe("one bounded named-calendar strategy correction", () => {
  const now = Date.parse("2030-01-01T12:00:00Z");
  const next = { offeringId: "offering", incidentId: "incident", revision: 12, strategy: "named-calendars-db-time-v1" };
  const prior = () => ({ outcome: "public_rental_unconfirmed" as string | null,
    startedAt: new Date(now - 360000), completedAt: new Date(now - 300000) as Date | null,
    audit: { offeringId: next.offeringId, incidentId: next.incidentId, revision: next.revision,
      strategy: "public-day-v1", diagnostic: { reason: "PUBLIC_CHECK_UNAVAILABLE" } } });
  it("permits the changed strategy only after five minutes on the same incident and revision", () => {
    const failure = prior();
    expect(canChangeWindow(failure, next, now - 1)).toBe(false);
    expect(canChangeWindow(failure, next, now)).toBe(true);
    expect(failure.audit.strategy).toBe("public-day-v1");
    for (const changed of [{ ...next, offeringId: "other" }, { ...next, incidentId: "other" }, { ...next, revision: 13 },
      { ...next, strategy: "public-day-v1" }]) expect(canChangeWindow(failure, changed, now)).toBe(false);
  });
  it.each(["reserved", "unfinished", "already-changed", "other-error", "invalid-start", "invalid-end", "end-before-start", "future-end"])
    ("does not authorize a repeated, in-flight or invalid attempt: %s", async scenario => {
      const failure = prior();
      if (scenario === "reserved") failure.outcome = "verification_reserved";
      if (scenario === "unfinished") failure.completedAt = null;
      if (scenario === "already-changed") failure.audit.strategy = next.strategy;
      if (scenario === "other-error") failure.audit.diagnostic.reason = "UNRELATED_FAILURE";
      if (scenario === "invalid-start") failure.startedAt = new Date(NaN);
      if (scenario === "invalid-end") failure.completedAt = new Date(NaN);
      if (scenario === "end-before-start") failure.completedAt = new Date(+failure.startedAt - 1);
      if (scenario === "future-end") failure.completedAt = new Date(now + 1);
      expect(canChangeWindow(failure, next, now)).toBe(false);
    });
  it("admits only one local competing reservation after rechecking the latest state inside each short write", async () => {
    let latest = prior(), reservations = 0;
    const write = rentalWrites();
    const reserve = () => write(async () => {
      if (!canChangeWindow(latest, next, now)) return false;
      reservations++;
      latest = { ...latest, outcome: "verification_reserved", audit: { ...latest.audit, strategy: next.strategy } };
      return true;
    });
    expect(await Promise.all([reserve(), reserve()])).toEqual([true, false]);
    expect(reservations).toBe(1);
    // Even a later settled failure of that new strategy cannot spend it again.
    latest = { ...latest, outcome: "public_rental_unconfirmed", completedAt: new Date(now) };
    expect(canChangeWindow(latest, next, now + 360000)).toBe(false);
  });
});
