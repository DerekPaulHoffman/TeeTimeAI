import { describe, expect, it } from "vitest";

import {
  ACTIVE_DEMAND_ESCALATION_MS,
  ACTIVE_HUMAN_RETRY_MS,
  ACTIVE_REMINDER_MS,
  FAILURE_CONFIRMATION_WINDOW_MS,
  CUSTOMER_ENDPOINT_DELIVERY_HEADROOM_MS,
  INACTIVE_HUMAN_RETRY_MS,
  INACTIVE_INVESTIGATION_MS,
  INACTIVE_REMINDER_MS,
  decideMonitoringFailureState,
  getFirstFailureRetryAt,
  getCourseMonitoringEscalationDeadline,
  getHumanReviewReminderAt,
  getHumanReviewRetryAt,
  inferHumanReviewReason,
  sanitizeExactEvidenceUrl,
  sanitizeEvidenceUrl,
  selectSearchWorkflowMonitoringRetryAt,
  shouldSleepTechnicalFinalSearch
} from "./course-monitoring";

describe("course monitoring lifecycle", () => {
  it("keeps one failure degraded and confirms two independent paths", () => {
    expect(
      decideMonitoringFailureState([], {
        readPath: "TYPED_PROVIDER_ADAPTER",
        failureFingerprint: "FOREUP:CHALLENGE"
      })
    ).toMatchObject({
      confirmed: false,
      state: "DEGRADED_RETRYING",
      independentPathCount: 1,
      samePathCount: 1
    });

    expect(
      decideMonitoringFailureState(
        [
          {
            readPath: "TYPED_PROVIDER_ADAPTER",
            failureFingerprint: "FOREUP:CHALLENGE"
          }
        ],
        {
          readPath: "SIGNED_OUT_BROWSER",
          failureFingerprint: "FOREUP:CHALLENGE"
        }
      )
    ).toMatchObject({
      confirmed: true,
      state: "AUTO_INVESTIGATING",
      independentPathCount: 2
    });
  });

  it("confirms two consecutive observations from the same path", () => {
    const observation = {
      readPath: "TYPED_PROVIDER_ADAPTER",
      failureFingerprint: "CPS:CHALLENGE"
    };
    expect(decideMonitoringFailureState([observation], observation)).toMatchObject({
      confirmed: true,
      state: "AUTO_INVESTIGATING",
      samePathCount: 2
    });
  });

  it.each([
    ["the same read path", "TYPED_PROVIDER_ADAPTER"],
    ["an independent read path", "SIGNED_OUT_BROWSER"],
  ])("does not cross-confirm a different failure fingerprint from %s", (_label, readPath) => {
    expect(
      decideMonitoringFailureState(
        [
          {
            readPath,
            failureFingerprint: "FOREUP:READ_ERROR_A",
          },
        ],
        {
          readPath: "TYPED_PROVIDER_ADAPTER",
          failureFingerprint: "FOREUP:READ_ERROR_B",
        },
      ),
    ).toMatchObject({
      confirmed: false,
      state: "DEGRADED_RETRYING",
      independentPathCount: 1,
      samePathCount: 1,
    });
  });

  it("normalizes the current fingerprint before matching prior observations", () => {
    expect(
      decideMonitoringFailureState(
        [
          {
            readPath: "TYPED_PROVIDER_ADAPTER",
            failureFingerprint: " foreup:challenge ",
          },
        ],
        {
          readPath: "SIGNED_OUT_BROWSER",
          failureFingerprint: "FOREUP:CHALLENGE",
        },
      ),
    ).toMatchObject({
      confirmed: true,
      state: "AUTO_INVESTIGATING",
      independentPathCount: 2,
    });
  });

  it("uses the active and inactive escalation and reminder cadences", () => {
    const now = new Date("2026-07-27T12:00:00.000Z");
    expect(getCourseMonitoringEscalationDeadline(now, 1).getTime() - now.getTime()).toBe(
      ACTIVE_DEMAND_ESCALATION_MS - CUSTOMER_ENDPOINT_DELIVERY_HEADROOM_MS
    );
    expect(getCourseMonitoringEscalationDeadline(now, 0).getTime() - now.getTime()).toBe(
      INACTIVE_INVESTIGATION_MS
    );
    expect(INACTIVE_INVESTIGATION_MS).toBe(30 * 60 * 1000);
    expect(ACTIVE_DEMAND_ESCALATION_MS).toBe(30 * 60 * 1000);
    expect(CUSTOMER_ENDPOINT_DELIVERY_HEADROOM_MS).toBe(2 * 60 * 1000);
    expect(getHumanReviewRetryAt(now, 1).getTime() - now.getTime()).toBe(ACTIVE_HUMAN_RETRY_MS);
    expect(getHumanReviewRetryAt(now, 0).getTime() - now.getTime()).toBe(INACTIVE_HUMAN_RETRY_MS);
    expect(INACTIVE_HUMAN_RETRY_MS).toBe(6 * 60 * 60 * 1000);
    expect(getHumanReviewReminderAt(now, 1).getTime() - now.getTime()).toBe(ACTIVE_REMINDER_MS);
    expect(getHumanReviewReminderAt(now, 0).getTime() - now.getTime()).toBe(INACTIVE_REMINDER_MS);
    expect(FAILURE_CONFIRMATION_WINDOW_MS).toBe(15 * 60 * 1000);
  });

  it("anchors the first retry to the check episode instead of failure completion", () => {
    const episodeStartedAt = new Date("2026-07-27T12:00:00.000Z");
    const failureObservedAt = new Date("2026-07-27T12:00:04.000Z");

    expect(
      getFirstFailureRetryAt(failureObservedAt, episodeStartedAt).toISOString()
    ).toBe("2026-07-27T12:02:00.000Z");
  });

  it("keeps customer workflows off the responder's hot investigation loop", () => {
    const now = new Date("2026-07-27T12:00:00.000Z");
    expect(
      selectSearchWorkflowMonitoringRetryAt({
        statuses: [
          {
            courseId: "auto-investigating",
            state: "AUTO_INVESTIGATING",
            nextAutomaticAttemptAt: now
          }
        ],
        transientRetryCourseIds: ["auto-investigating"],
        now
      })
    ).toBeNull();

    expect(
      selectSearchWorkflowMonitoringRetryAt({
        statuses: [
          {
            courseId: "first-failure",
            state: "DEGRADED_RETRYING",
            nextAutomaticAttemptAt: new Date(now.getTime() + 2 * 60 * 1000)
          },
          {
            courseId: "human-review",
            state: "ENGINEERING_VERIFICATION_NEEDED",
            nextAutomaticAttemptAt: new Date(now.getTime() + ACTIVE_HUMAN_RETRY_MS)
          }
        ],
        transientRetryCourseIds: ["first-failure", "human-review"],
        now
      })?.toISOString()
    ).toBe("2026-07-27T12:02:00.000Z");
  });

  it("moves stale persisted retries into the future", () => {
    const now = new Date("2026-07-27T12:00:00.000Z");
    expect(
      selectSearchWorkflowMonitoringRetryAt({
        statuses: [
          {
            courseId: "stale-revalidation",
            state: "REVALIDATING_FINAL",
            nextAutomaticAttemptAt: new Date("2026-07-27T11:00:00.000Z")
          }
        ],
        transientRetryCourseIds: ["stale-revalidation"],
        now
      })?.toISOString()
    ).toBe("2026-07-27T12:02:00.000Z");
  });

  it("normalizes an overdue first-failure deadline to the current check", () => {
    const now = new Date("2026-07-27T12:02:04.000Z");
    expect(
      selectSearchWorkflowMonitoringRetryAt({
        statuses: [
          {
            courseId: "first-failure",
            state: "DEGRADED_RETRYING",
            nextAutomaticAttemptAt: new Date("2026-07-27T12:02:00.000Z")
          }
        ],
        transientRetryCourseIds: ["first-failure"],
        now
      })?.toISOString()
    ).toBe("2026-07-27T12:02:04.000Z");
  });

  it("keeps the persisted customer endpoint deadline as a hard wake", () => {
    const now = new Date("2026-07-27T12:20:00.000Z");
    const escalationDeadlineAt = new Date("2026-07-27T12:28:00.000Z");

    expect(
      selectSearchWorkflowMonitoringRetryAt({
        statuses: [],
        incidents: [
          {
            courseId: "deadline-course",
            status: "AUTO_INVESTIGATING",
            humanReviewReason: null,
            escalationDeadlineAt
          }
        ],
        transientRetryCourseIds: [],
        now
      })
    ).toEqual(escalationDeadlineAt);
  });

  it("does not schedule another workflow from an already consumed endpoint deadline", () => {
    const now = new Date("2026-07-27T12:30:00.000Z");
    expect(
      selectSearchWorkflowMonitoringRetryAt({
        statuses: [
          {
            courseId: "deadline-course",
            state: "AUTO_INVESTIGATING",
            nextAutomaticAttemptAt: null,
          },
        ],
        incidents: [
          {
            courseId: "deadline-course",
            status: "AUTO_INVESTIGATING",
            humanReviewReason: null,
            escalationDeadlineAt: new Date("2026-07-27T12:28:00.000Z"),
          },
        ],
        transientRetryCourseIds: ["deadline-course"],
        now,
      }),
    ).toBeNull();
  });

  it("sleeps only when every course is in a final state without revalidation", () => {
    expect(
      shouldSleepTechnicalFinalSearch([
        {
          monitoringStatus: {
            state: "FINAL_TECHNICAL",
            revalidationRequestedAt: null
          }
        },
        {
          monitoringStatus: {
            state: "FINAL_MANUAL",
            revalidationRequestedAt: null
          }
        }
      ])
    ).toBe(true);
    expect(
      shouldSleepTechnicalFinalSearch([
        {
          monitoringStatus: {
            state: "ENGINEERING_VERIFICATION_NEEDED",
            revalidationRequestedAt: null,
            nextAutomaticAttemptAt: new Date()
          }
        }
      ])
    ).toBe(false);
    expect(
      shouldSleepTechnicalFinalSearch([
        {
          monitoringStatus: {
            state: "ENGINEERING_VERIFICATION_NEEDED",
            revalidationRequestedAt: null
          }
        }
      ])
    ).toBe(true);
    expect(
      shouldSleepTechnicalFinalSearch([
        {
          monitoringStatus: {
            state: "REVALIDATING_FINAL",
            revalidationRequestedAt: new Date()
          }
        }
      ])
    ).toBe(false);
  });

  it("accepts only credential-free HTTPS evidence links", () => {
    expect(sanitizeEvidenceUrl("https://course.example/book#times")).toBe(
      "https://course.example/book"
    );
    expect(sanitizeEvidenceUrl("https://user:secret@course.example/book")).toBeNull();
    expect(sanitizeEvidenceUrl("http://course.example/book")).toBeNull();
  });

  it("retains a bounded exact-page anchor without weakening ordinary URL sanitization", () => {
    const exactFaqUrl =
      "https://www.cabq.gov/parksandrecreation/recreation/golf/faq#autotoc-item-autotoc-1";

    expect(sanitizeExactEvidenceUrl(exactFaqUrl)).toBe(exactFaqUrl);
    expect(sanitizeEvidenceUrl(exactFaqUrl)).toBe(
      "https://www.cabq.gov/parksandrecreation/recreation/golf/faq",
    );
    expect(
      sanitizeExactEvidenceUrl("https://course.example/faq#access-token-secret"),
    ).toBeNull();
    expect(
      sanitizeExactEvidenceUrl("https://course.example/faq#access_token=secret"),
    ).toBeNull();
  });

  it("maps precise human review reasons without policy classifications", () => {
    expect(
      inferHumanReviewReason({
        kind: "BLOCKED_TOOLING",
        failureClass: "UNKNOWN"
      })
    ).toBe("AUTOMATION_STALLED");
    expect(
      inferHumanReviewReason({
        kind: "READER_CANDIDATE",
        failureClass: "READER_PARSER_MISSING"
      })
    ).toBe("READER_RELOAD_REQUIRED");
    expect(
      inferHumanReviewReason({ kind: "READER_CANDIDATE", failureClass: "CHALLENGE" }),
    ).toBe("CAPTCHA_OR_QUEUE");
    expect(
      inferHumanReviewReason({
        kind: "FETCH_FAILED",
        failureClass: "CHALLENGE"
      })
    ).toBe("CAPTCHA_OR_QUEUE");
    expect(
      inferHumanReviewReason({
        kind: "NEEDS_ADAPTER",
        failureClass: "MISSING_SOURCE"
      })
    ).toBe("SOURCE_UNVERIFIED");
  });
});
