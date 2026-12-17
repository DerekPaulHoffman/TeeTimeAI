import { describe, expect, it } from "vitest";

import { simulatorCapacityRetryAt } from "./simulator-capacity";

const now = new Date("2026-12-17T18:10:00Z");
const failed = { rank: 2, outcome: "FETCH_FAILED" };
const waits = new Set([2]);

describe("simulator checks waiting on local capacity", () => {
  it("retries an unclaimed venue promptly even if its siblings succeeded", () => {
    const mixed = [{ rank: 3, outcome: "NO_MATCH" }, failed, { rank: 1, outcome: "MATCH_FOUND" }];
    expect(simulatorCapacityRetryAt(5, mixed, waits, now)).toEqual(new Date("2026-12-17T18:10:30Z"));
    expect(simulatorCapacityRetryAt(5, [failed], waits, now)).toEqual(new Date("2026-12-17T18:10:30Z"));
  });

  it.each(["CHECK_PENDING", "BOOKING_NOT_OPEN", "FETCH_FAILED", "NEEDS_ADAPTER"])(
    "keeps the existing schedule if another venue returned %s", outcome => {
      expect(simulatorCapacityRetryAt(5, [failed, { rank: 3, outcome }], waits, now)).toBeNull();
    },
  );

  it("only expedites a pending venue with confirmed local contention", () => {
    const pending = { rank: 1, outcome: "CHECK_PENDING" };
    expect(simulatorCapacityRetryAt(5, [pending], new Set(), now)).toBeNull();
    expect(simulatorCapacityRetryAt(5, [pending, failed], new Set([1, 2]), now))
      .toEqual(new Date("2026-12-17T18:10:30Z"));
    expect(simulatorCapacityRetryAt(5, [pending, failed], new Set([1]), now)).toBeNull();
    expect(simulatorCapacityRetryAt(15, [pending], new Set([1]), now)).toBeNull();
  });

  it("does not speed up provider failures or longer cadences", () => {
    expect(simulatorCapacityRetryAt(5, [failed], new Set(), now)).toBeNull();
    expect(simulatorCapacityRetryAt(5, [failed], new Set([1]), now)).toBeNull();
    expect(simulatorCapacityRetryAt(15, [failed], waits, now)).toBeNull();
  });
});
