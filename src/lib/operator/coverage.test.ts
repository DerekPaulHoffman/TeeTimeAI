import { describe, expect, it } from "vitest";
import { lookupFields, verdict, type Evidence } from "./coverage";

const now = new Date("2026-12-16T15:00Z");
const row = { last: now, access: "PUBLIC", outcome: "NO_MATCH" } as Evidence;
describe("operator verification", () => {
  it("distinguishes empty calendars from unopened windows and failed reads", () => {
    expect(verdict(row, now)).toBe("Verified");
    expect(verdict({ ...row, readerReconfirmationPending: true }, now)).toBe("Awaiting reconfirmation");
    expect(verdict({ ...row, outcome: "BOOKING_NOT_OPEN" }, now)).toBe(
      "Waiting for release",
    );
    expect(
      verdict({ ...row, outcome: "FETCH_FAILED", success: now }, now),
    ).toBe("Review");
    expect(verdict({ ...row, last: null }, now)).toBe("Untested");
    expect(verdict({ ...row, last: new Date(0) }, now)).toBe("Stale");
    expect(verdict({ ...row, access: "NOT_PUBLIC" }, now)).toBe("Restricted");
  });
  it("displays only bounded fields from lookup reports", () => {
    expect(
      lookupFields(
        '[COURSE_LOOKUP_MISS] {"query":"Club","location":"CT","latitude":42}',
      ),
    ).toEqual(["Club", "CT", "Unspecified"]);
    expect(lookupFields("broken")[0]).toBe("Unparsed report");
  });
});
