import { describe, expect, it, vi } from "vitest";

import { createParkedCourseCampaignAudit } from "@/lib/automation/course-support-campaign";
import * as nativeCampaign from "@/lib/automation/course-support-campaign";

import {
  assessFutureAutomaticResolution,
  assessRollingHumanReview,
  buildOperatorCourseSupportCampaignSummary,
  createOperatorCourseSupportCampaignDependencies,
  loadCampaignAuditForAcceptance,
  loadFutureUnfamiliarIncidentsForAcceptance,
  loadImplementationBatchesForAcceptance,
  loadOperatorImplementationBatches,
  loadOperatorCourseSupportCampaign,
  loadRollingEndpointEventsForAcceptance,
  summarizeFutureAutomaticResolution,
  summarizeRepeatProviderImplementations,
  summarizeRollingHumanReview
} from "./course-support-campaign";

const capturedAt = new Date("2026-08-20T12:00:00.000Z");
const campaignRunId = "private-campaign-run";
const campaignMembershipDigest = "c".repeat(64);
type CampaignFixture = Parameters<
  typeof buildOperatorCourseSupportCampaignSummary
>[0]["campaign"];
type ImplementationBatchFixture = Parameters<
  typeof summarizeRepeatProviderImplementations
>[0]["batches"][number];
type FutureIncidentFixture = Parameters<
  typeof summarizeFutureAutomaticResolution
>[0]["incidents"][number];

describe("operator course-support campaign aggregation", () => {
  it("passes a rolling human-review rate at the five-percent boundary", () => {
    const events = [
      endpointEvent({
        id: "human-1",
        incidentId: "incident-human",
        eventType: "HUMAN_REVIEW_REQUESTED",
        audit: { cycle: 2 }
      }),
      ...Array.from({ length: 19 }, (_, index) =>
        endpointEvent({
          id: `auto-${index}`,
          incidentId: `incident-auto-${index}`,
          eventType: "RECOVERED",
          audit: { automatedFinal: true, cycle: 1 }
        })
      )
    ];

    expect(summarizeRollingHumanReview(events)).toEqual({
      windowDays: 30,
      humanReviewCount: 1,
      endpointCount: 20,
      ratePercent: 5,
      targetPercent: 5,
      ambiguousEndpointCount: 0,
      status: "PASS"
    });
  });

  it("fails a rolling human-review rate over five percent", () => {
    const events = [
      endpointEvent({
        id: "human-1",
        incidentId: "incident-human-1",
        eventType: "HUMAN_REVIEW_REQUESTED",
        audit: { cycle: 2 }
      }),
      endpointEvent({
        id: "human-2",
        incidentId: "incident-human-2",
        eventType: "HUMAN_REVIEW_REQUESTED",
        audit: { cycle: 3 }
      }),
      ...Array.from({ length: 18 }, (_, index) =>
        endpointEvent({
          id: `auto-${index}`,
          incidentId: `incident-auto-${index}`,
          eventType: index === 0 ? "STATE_CHANGED" : "RECOVERED",
          audit: { automatedFinal: true, cycle: 1 }
        })
      )
    ];

    expect(summarizeRollingHumanReview(events)).toMatchObject({
      humanReviewCount: 2,
      endpointCount: 20,
      ratePercent: 10,
      status: "FAIL"
    });
  });

  it("returns no data when there are no valid endpoint events", () => {
    expect(
      summarizeRollingHumanReview([
        endpointEvent({
          id: "ordinary-check",
          incidentId: "incident-1",
          eventType: "CHECK_FAILED",
          audit: { cycle: 1 }
        }),
        endpointEvent({
          id: "detached-event",
          incidentId: null,
          eventType: "RECOVERED"
        })
      ])
    ).toEqual({
      windowDays: 30,
      humanReviewCount: 0,
      endpointCount: 0,
      ratePercent: null,
      targetPercent: 5,
      ambiguousEndpointCount: 0,
      status: "NO_DATA"
    });
  });

  it("counts explicit nonautomatic or operator finals as human review", () => {
    const result = summarizeRollingHumanReview([
      endpointEvent({
        id: "explicit-human",
        incidentId: "incident-1",
        eventType: "STATE_CHANGED",
        audit: { automatedFinal: false, cycle: 1 }
      }),
      endpointEvent({
        id: "operator-human",
        incidentId: "incident-2",
        eventType: "STATE_CHANGED",
        audit: { automatedFinal: true, cycle: 1 },
        source: "OPERATOR_CLI"
      })
    ]);

    expect(result).toMatchObject({
      humanReviewCount: 2,
      endpointCount: 2,
      ratePercent: 100,
      status: "FAIL"
    });
  });

  it("marks terminal endpoints without explicit safe provenance unknown", () => {
    const result = summarizeRollingHumanReview([
      endpointEvent({
        id: "legacy-state-final",
        incidentId: "incident-1",
        eventType: "STATE_CHANGED",
        audit: { automatedFinal: true, cycle: 1 },
        runtimeVersion: null
      })
    ]);

    expect(result).toMatchObject({
      endpointCount: 1,
      ratePercent: null,
      ambiguousEndpointCount: 1,
      status: "UNKNOWN"
    });
  });

  it("marks terminal endpoints with mismatched release provenance unknown", () => {
    const result = summarizeRollingHumanReview([
      endpointEvent({
        id: "mismatched-release-final",
        incidentId: "incident-1",
        eventType: "RECOVERED",
        audit: { automatedFinal: true, cycle: 1 },
        deploymentSha: "b".repeat(40),
        runtimeVersion: "a".repeat(40)
      })
    ]);

    expect(result).toMatchObject({
      endpointCount: 1,
      ratePercent: null,
      ambiguousEndpointCount: 1,
      status: "UNKNOWN"
    });
  });

  it("ignores an unscoped nonterminal state change before an automatic endpoint", () => {
    const result = summarizeRollingHumanReview([
      endpointEvent({
        id: "ordinary-degradation",
        incidentId: "incident-1",
        eventType: "STATE_CHANGED",
        toState: "AUTO_INVESTIGATING",
        audit: null,
        runtimeVersion: null
      }),
      endpointEvent({
        id: "automatic-final",
        incidentId: "incident-1",
        eventType: "RECOVERED",
        audit: { automatedFinal: true, cycle: 2 }
      })
    ]);

    expect(result).toEqual({
      windowDays: 30,
      humanReviewCount: 0,
      endpointCount: 1,
      ratePercent: 0,
      targetPercent: 5,
      ambiguousEndpointCount: 0,
      status: "PASS"
    });
  });

  it("associates pre-window human evidence with an in-window endpoint cycle", () => {
    const result = summarizeRollingHumanReview([
      endpointEvent({
        id: "earlier-human",
        incidentId: "incident-1",
        eventType: "HUMAN_REVIEW_REQUESTED",
        audit: { cycle: 3 },
        countsAsEndpoint: false
      }),
      endpointEvent({
        id: "in-window-final",
        incidentId: "incident-1",
        eventType: "STATE_CHANGED",
        audit: { automatedFinal: true, cycle: 3 }
      })
    ]);

    expect(result).toMatchObject({
      humanReviewCount: 1,
      endpointCount: 1,
      ratePercent: 100,
      status: "FAIL"
    });
  });

  it("does not credit automation when pre-window human evidence lacks cycle scope", () => {
    const result = summarizeRollingHumanReview([
      endpointEvent({
        id: "legacy-human",
        incidentId: "incident-1",
        eventType: "HUMAN_REVIEW_REQUESTED",
        countsAsEndpoint: false
      }),
      endpointEvent({
        id: "in-window-final",
        incidentId: "incident-1",
        eventType: "STATE_CHANGED",
        audit: { automatedFinal: true, cycle: 3 }
      })
    ]);

    expect(result).toMatchObject({
      endpointCount: 1,
      ratePercent: null,
      ambiguousEndpointCount: 1,
      status: "UNKNOWN"
    });
  });

  it("deduplicates repeated human-review events for the same incident cycle", () => {
    const result = summarizeRollingHumanReview([
      endpointEvent({
        id: "human-1",
        incidentId: "incident-1",
        eventType: "HUMAN_REVIEW_REQUESTED",
        audit: { cycle: 4 }
      }),
      endpointEvent({
        id: "human-duplicate",
        incidentId: "incident-1",
        eventType: "HUMAN_REVIEW_REQUESTED",
        audit: { cycle: 4 }
      })
    ]);

    expect(result).toMatchObject({
      humanReviewCount: 1,
      endpointCount: 1,
      ratePercent: 100,
      ambiguousEndpointCount: 0,
      status: "FAIL"
    });
  });

  it("coarsens legacy endpoints per incident and reports their rate as unknown", () => {
    const result = summarizeRollingHumanReview([
      endpointEvent({
        id: "human-with-cycle",
        incidentId: "incident-1",
        eventType: "HUMAN_REVIEW_REQUESTED",
        audit: { cycle: 4 }
      }),
      endpointEvent({
        id: "legacy-auto",
        incidentId: "incident-1",
        eventType: "RECOVERED"
      }),
      endpointEvent({
        id: "legacy-auto-duplicate",
        incidentId: "incident-1",
        eventType: "RECOVERED"
      })
    ]);

    expect(result).toEqual({
      windowDays: 30,
      humanReviewCount: 1,
      endpointCount: 1,
      ratePercent: null,
      targetPercent: 5,
      ambiguousEndpointCount: 1,
      status: "UNKNOWN"
    });
  });

  it("passes future unfamiliar courses with exact automatic terminal evidence within 24 hours", () => {
    const result = summarizeFutureAutomaticResolution({
      campaignCapturedAt: capturedAt,
      campaignRunId,
      campaignMembershipDigest,
      campaignIncidentCycles: [],
      incidents: [futureIncident()],
      now: new Date("2026-08-21T12:00:00.000Z")
    });

    expect(result).toEqual({
      windowDays: 30,
      eligibleCount: 1,
      automaticCount: 1,
      nonAutomaticCount: 0,
      pendingCount: 0,
      unknownCount: 0,
      ratePercent: 100,
      targetPercent: 95,
      status: "PASS"
    });
  });

  it("fails future unfamiliar courses resolved after the 24-hour deadline", () => {
    const result = summarizeFutureAutomaticResolution({
      campaignCapturedAt: capturedAt,
      campaignRunId,
      campaignMembershipDigest,
      campaignIncidentCycles: [],
      incidents: [
        futureIncident({
          resolvedAt: new Date("2026-08-21T14:01:00.000Z"),
          terminalEvents: [
            futureTerminalEvent({ occurredAt: new Date("2026-08-21T14:01:00.000Z") })
          ]
        })
      ],
      now: new Date("2026-08-21T15:00:00.000Z")
    });

    expect(result).toMatchObject({
      eligibleCount: 1,
      automaticCount: 0,
      nonAutomaticCount: 1,
      ratePercent: 0,
      status: "FAIL"
    });
  });

  it("counts human decisions and operator-provenance finals as nonautomatic", () => {
    const result = summarizeFutureAutomaticResolution({
      campaignCapturedAt: capturedAt,
      campaignRunId,
      campaignMembershipDigest,
      campaignIncidentCycles: [],
      incidents: [
        futureIncident({
          id: "future-human",
          courseId: "future-human-course",
          decisionAt: new Date("2026-08-20T15:00:00.000Z"),
          decisionActorId: "private-operator",
          resolution: "HUMAN_VERIFIED_TECHNICAL_LIMITATION"
        }),
        futureIncident({
          id: "future-operator",
          courseId: "future-operator-course",
          terminalEvents: [futureTerminalEvent({ source: "OPERATOR_DASHBOARD" })]
        })
      ],
      now: new Date("2026-08-21T12:00:00.000Z")
    });

    expect(result).toMatchObject({
      eligibleCount: 2,
      automaticCount: 0,
      nonAutomaticCount: 2,
      unknownCount: 0,
      ratePercent: 0,
      status: "FAIL"
    });
  });

  it("reports future acceptance unknown when terminal provenance is missing", () => {
    const result = summarizeFutureAutomaticResolution({
      campaignCapturedAt: capturedAt,
      campaignRunId,
      campaignMembershipDigest,
      campaignIncidentCycles: [],
      incidents: [
        futureIncident({
          terminalEvents: [
            futureTerminalEvent({ audit: { cycle: 1 } })
          ]
        })
      ],
      now: new Date("2026-08-21T12:00:00.000Z")
    });

    expect(result).toMatchObject({
      eligibleCount: 1,
      automaticCount: 0,
      unknownCount: 1,
      ratePercent: null,
      status: "UNKNOWN"
    });
  });

  it("does not count a nonterminal state change as a future automatic endpoint", () => {
    const result = summarizeFutureAutomaticResolution({
      campaignCapturedAt: capturedAt,
      campaignRunId,
      campaignMembershipDigest,
      campaignIncidentCycles: [],
      incidents: [
        futureIncident({
          status: "AUTO_INVESTIGATING",
          resolution: null,
          resolvedAt: null,
          terminalEvents: [
            futureTerminalEvent({
              eventType: "STATE_CHANGED",
              toState: "AUTO_INVESTIGATING"
            })
          ]
        })
      ],
      now: new Date("2026-08-20T16:00:00.000Z")
    });

    expect(result).toMatchObject({
      eligibleCount: 1,
      automaticCount: 0,
      pendingCount: 1,
      status: "IN_PROGRESS"
    });
  });

  it.each([
    { deploymentSha: null, runtimeVersion: "a".repeat(40) },
    { deploymentSha: "a".repeat(40), runtimeVersion: null },
    { deploymentSha: "b".repeat(40), runtimeVersion: "a".repeat(40) }
  ])(
    "reports future acceptance unknown for incomplete or mismatched runtime proof %#",
    ({ deploymentSha, runtimeVersion }) => {
    const result = summarizeFutureAutomaticResolution({
      campaignCapturedAt: capturedAt,
      campaignRunId,
      campaignMembershipDigest,
      campaignIncidentCycles: [],
      incidents: [
        futureIncident({
          terminalEvents: [
            futureTerminalEvent({ deploymentSha, runtimeVersion })
          ]
        })
      ],
      now: new Date("2026-08-21T12:00:00.000Z")
    });

    expect(result).toMatchObject({ unknownCount: 1, ratePercent: null, status: "UNKNOWN" });
    }
  );

  it("keeps a completed future cycle after the durable incident row reopens", () => {
    const result = summarizeFutureAutomaticResolution({
      campaignCapturedAt: capturedAt,
      campaignRunId,
      campaignMembershipDigest,
      campaignIncidentCycles: [],
      incidents: [
        futureIncident({
          cycle: 2,
          status: "AUTO_INVESTIGATING",
          resolution: null,
          confirmedAt: new Date("2026-08-21T10:00:00.000Z"),
          lastSeenAt: new Date("2026-08-21T10:00:00.000Z"),
          resolvedAt: null,
          terminalEvents: [futureTerminalEvent()]
        })
      ],
      now: new Date("2026-08-21T12:00:00.000Z")
    });

    expect(result).toMatchObject({
      eligibleCount: 2,
      automaticCount: 1,
      pendingCount: 1,
      status: "IN_PROGRESS"
    });
  });

  it("keeps a human-final future cycle after the durable incident row reopens", () => {
    const result = summarizeFutureAutomaticResolution({
      campaignCapturedAt: capturedAt,
      campaignRunId,
      campaignMembershipDigest,
      campaignIncidentCycles: [],
      incidents: [
        futureIncident({
          cycle: 2,
          status: "AUTO_INVESTIGATING",
          resolution: null,
          confirmedAt: new Date("2026-08-21T10:00:00.000Z"),
          lastSeenAt: new Date("2026-08-21T10:00:00.000Z"),
          resolvedAt: null,
          terminalEvents: [
            futureTerminalEvent({
              eventType: "HUMAN_DECISION",
              source: "OPERATOR_DASHBOARD",
              operatorActorId: "private-operator",
              runtimeVersion: null,
              deploymentSha: null,
              audit: {
                action: "set_course_outcome",
                automatedFinal: false,
                confirmedAt: "2026-08-20T14:00:00.000Z",
                cycle: 1
              }
            })
          ]
        })
      ],
      now: new Date("2026-08-21T12:00:00.000Z")
    });

    expect(result).toMatchObject({
      eligibleCount: 2,
      automaticCount: 0,
      nonAutomaticCount: 1,
      pendingCount: 1,
      unknownCount: 0,
      status: "FAIL"
    });
  });

  it("never lets another incident with the same cycle and timestamp satisfy an unresolved course", () => {
    const result = summarizeFutureAutomaticResolution({
      campaignCapturedAt: capturedAt,
      campaignRunId,
      campaignMembershipDigest,
      campaignIncidentCycles: [],
      incidents: [
        futureIncident({
          id: "unresolved-incident",
          courseId: "unresolved-course",
          status: "AUTO_INVESTIGATING",
          resolution: null,
          resolvedAt: null,
          terminalEvents: []
        }),
        futureIncident({ id: "resolved-incident", courseId: "resolved-course" })
      ],
      now: new Date("2026-08-21T15:00:00.000Z")
    });

    expect(result).toMatchObject({
      eligibleCount: 2,
      automaticCount: 1,
      nonAutomaticCount: 1,
      pendingCount: 0,
      status: "FAIL"
    });
  });

  it("returns no data when no future unfamiliar course is eligible", () => {
    expect(
      summarizeFutureAutomaticResolution({
        campaignCapturedAt: capturedAt,
        campaignRunId,
        campaignMembershipDigest,
        campaignIncidentCycles: [],
        incidents: [],
        now: new Date("2026-08-21T12:00:00.000Z")
      })
    ).toMatchObject({
      eligibleCount: 0,
      ratePercent: null,
      status: "NO_DATA"
    });
  });

  it("excludes a never-confirmed transient failure that recovered automatically", () => {
    expect(
      summarizeFutureAutomaticResolution({
        campaignCapturedAt: capturedAt,
        campaignRunId,
        campaignMembershipDigest,
        campaignIncidentCycles: [],
        incidents: [
          futureIncident({
            confirmedAt: null,
            terminalEvents: [
              futureTerminalEvent({
                audit: { automatedFinal: true, confirmedAt: null, cycle: 1 }
              })
            ]
          })
        ],
        now: new Date("2026-08-21T12:00:00.000Z")
      })
    ).toMatchObject({ eligibleCount: 0, status: "NO_DATA" });
  });

  it("reports a human endpoint with missing durable confirmation as unknown", () => {
    expect(
      summarizeFutureAutomaticResolution({
        campaignCapturedAt: capturedAt,
        campaignRunId,
        campaignMembershipDigest,
        campaignIncidentCycles: [],
        incidents: [
          futureIncident({
            status: "NEEDS_HUMAN",
            resolution: null,
            confirmedAt: null,
            resolvedAt: null,
            terminalEvents: []
          })
        ],
        now: new Date("2026-08-21T12:00:00.000Z")
      })
    ).toMatchObject({ eligibleCount: 1, unknownCount: 1, status: "UNKNOWN" });
  });

  it.each([
    ["untagged", null],
    ["wrong campaign run", { campaignRunId: "different-campaign-run" }],
    ["wrong membership digest", { campaignMembershipDigest: "d".repeat(64) }],
    ["invalid admission action", { action: "provider_evidence_changed" }],
    ["wrong baseline cycle", { priorCycle: 2 }],
    ["malformed admission cycle", { cycle: "2" }]
  ] as const)("counts an N+1 material-change cycle with %s admission evidence", (_, audit) => {
    expect(
      summarizeFutureAutomaticResolution({
        campaignCapturedAt: capturedAt,
        campaignRunId,
        campaignMembershipDigest,
        campaignIncidentCycles: [{ incidentId: "future-incident", cycle: 1 }],
        incidents: [
          futureIncident({
            cycle: 2,
            campaignAdmissionEvents: audit
              ? [futureCampaignAdmissionEvent(audit)]
              : [],
            terminalEvents: [
              futureTerminalEvent({
                audit: {
                  automatedFinal: true,
                  confirmedAt: "2026-08-20T14:00:00.000Z",
                  cycle: 2
                }
              })
            ]
          })
        ],
        now: new Date("2026-08-21T12:00:00.000Z")
      })
    ).toMatchObject({
      eligibleCount: 1,
      automaticCount: 1,
      status: "PASS"
    });
  });

  it("excludes only an exactly attributed campaign admission cycle", () => {
    expect(
      summarizeFutureAutomaticResolution({
        campaignCapturedAt: capturedAt,
        campaignRunId,
        campaignMembershipDigest,
        campaignIncidentCycles: [{ incidentId: "future-incident", cycle: 1 }],
        incidents: [
          futureIncident({
            cycle: 2,
            campaignAdmissionEvents: [futureCampaignAdmissionEvent()],
            terminalEvents: [
              futureTerminalEvent({
                audit: {
                  automatedFinal: true,
                  confirmedAt: "2026-08-20T14:00:00.000Z",
                  cycle: 2
                }
              })
            ]
          })
        ],
        now: new Date("2026-08-21T12:00:00.000Z")
      })
    ).toMatchObject({ eligibleCount: 0, status: "NO_DATA" });
  });

  it("does not attribute an exact-looking admission to a different baseline incident", () => {
    expect(
      summarizeFutureAutomaticResolution({
        campaignCapturedAt: capturedAt,
        campaignRunId,
        campaignMembershipDigest,
        campaignIncidentCycles: [{ incidentId: "different-incident", cycle: 1 }],
        incidents: [
          futureIncident({
            cycle: 2,
            campaignAdmissionEvents: [futureCampaignAdmissionEvent()],
            terminalEvents: [
              futureTerminalEvent({
                audit: {
                  automatedFinal: true,
                  confirmedAt: "2026-08-20T14:00:00.000Z",
                  cycle: 2
                }
              })
            ]
          })
        ],
        now: new Date("2026-08-21T12:00:00.000Z")
      })
    ).toMatchObject({ eligibleCount: 1, automaticCount: 1, status: "PASS" });
  });

  it("includes a later material-change cycle on a baseline course", () => {
    expect(
      summarizeFutureAutomaticResolution({
        campaignCapturedAt: capturedAt,
        campaignRunId,
        campaignMembershipDigest,
        campaignIncidentCycles: [{ incidentId: "future-incident", cycle: 1 }],
        incidents: [
          futureIncident({
            cycle: 3,
            confirmedAt: new Date("2026-08-21T10:00:00.000Z"),
            lastSeenAt: new Date("2026-08-21T11:00:00.000Z"),
            resolvedAt: new Date("2026-08-21T11:00:00.000Z"),
            campaignAdmissionEvents: [
              futureCampaignAdmissionEvent(),
              futureCampaignAdmissionEvent({ priorCycle: 2, cycle: 3 })
            ],
            terminalEvents: [
              futureTerminalEvent({
                occurredAt: new Date("2026-08-21T11:00:00.000Z"),
                audit: {
                  automatedFinal: true,
                  confirmedAt: "2026-08-21T10:00:00.000Z",
                  cycle: 3
                }
              })
            ]
          })
        ],
        now: new Date("2026-08-21T12:00:00.000Z")
      })
    ).toMatchObject({
      eligibleCount: 1,
      automaticCount: 1,
      nonAutomaticCount: 0,
      unknownCount: 0,
      ratePercent: 100,
      status: "PASS"
    });
  });

  it("counts each deployed implementation batch once without campaign membership", () => {
    const result = summarizeRepeatProviderImplementations({
      batches: [implementationBatch()]
    });

    expect(result).toEqual({
      repeatImplementationCount: 0,
      implementationBatchCount: 1,
      implementationGroupCount: 1,
      status: "PASS"
    });
  });

  it("fails when a future nonmember provider-fingerprint group is implemented twice", () => {
    const result = summarizeRepeatProviderImplementations({
      batches: [
        implementationBatch(),
        implementationBatch({ releaseSha: "release-sha-2" })
      ]
    });

    expect(result).toEqual({
      repeatImplementationCount: 1,
      implementationBatchCount: 2,
      implementationGroupCount: 1,
      status: "FAIL"
    });
  });

  it("does not combine implementations for different failure fingerprints", () => {
    const result = summarizeRepeatProviderImplementations({
      batches: [
        implementationBatch(),
        implementationBatch({
          failureFingerprint: "second-private-fingerprint",
          releaseSha: "release-sha-2"
        })
      ]
    });

    expect(result).toMatchObject({
      repeatImplementationCount: 0,
      implementationBatchCount: 2,
      implementationGroupCount: 2,
      status: "PASS"
    });
  });

  it("returns unknown for deployed implementation evidence without a runtime path", () => {
    const result = summarizeRepeatProviderImplementations({
      batches: [
        implementationBatch({
          summary: implementationSummary("docs/course-support.md")
        })
      ]
    });

    expect(result).toEqual({
      repeatImplementationCount: 0,
      implementationBatchCount: 0,
      implementationGroupCount: 0,
      status: "UNKNOWN"
    });
  });

  it("ignores undeployed work", () => {
    const result = summarizeRepeatProviderImplementations({
      batches: [implementationBatch({ deployedAt: null })]
    });

    expect(result).toMatchObject({
      repeatImplementationCount: 0,
      implementationBatchCount: 0,
      status: "PASS"
    });
  });

  it("evaluates automatic resolution as in progress, failed, passed, or unknown", () => {
    const rollingHumanReview = summarizeRollingHumanReview([]);
    const repeatImplementations = summarizeRepeatProviderImplementations({
      batches: []
    });

    expect(
      buildOperatorCourseSupportCampaignSummary({
        campaign: campaignInspection(),
        now: new Date("2026-08-20T18:00:00.000Z"),
        repeatImplementations,
        rollingHumanReview
      }).automaticWithin24Hours.status
    ).toBe("IN_PROGRESS");
    expect(
      buildOperatorCourseSupportCampaignSummary({
        campaign: campaignInspection({
          expectedCount: 20,
          totalCount: 20,
          terminalCount: 19,
          pendingCount: 1,
          readyCount: 1,
          monitoredCount: 19,
          terminalWithin24HoursCount: 19,
          automaticWithin24HoursCount: 19
        }),
        now: new Date("2026-08-20T18:00:00.000Z"),
        repeatImplementations,
        rollingHumanReview
      }).automaticWithin24Hours
    ).toMatchObject({ targetPercent: 95, status: "PASS" });
    expect(
      buildOperatorCourseSupportCampaignSummary({
        campaign: campaignInspection({
          expectedCount: 20,
          totalCount: 20,
          terminalCount: 19,
          pendingCount: 1,
          readyCount: 1,
          monitoredCount: 19,
          terminalWithin24HoursCount: 19,
          automaticWithin24HoursCount: 17
        }),
        now: new Date("2026-08-20T18:00:00.000Z"),
        repeatImplementations,
        rollingHumanReview
      }).automaticWithin24Hours.status
    ).toBe("FAIL");
    expect(
      buildOperatorCourseSupportCampaignSummary({
        campaign: campaignInspection({
          status: "COMPLETED",
          terminalCount: 2,
          pendingCount: 0,
          readyCount: 0,
          monitoredCount: 2,
          terminalWithin24HoursCount: 2,
          automaticWithin24HoursCount: 2
        }),
        now: new Date("2026-08-21T13:00:00.000Z"),
        repeatImplementations,
        rollingHumanReview
      }).automaticWithin24Hours.status
    ).toBe("PASS");
    expect(
      buildOperatorCourseSupportCampaignSummary({
        campaign: campaignInspection(),
        now: new Date("2026-08-21T12:00:00.000Z"),
        repeatImplementations,
        rollingHumanReview
      }).automaticWithin24Hours.status
    ).toBe("FAIL");
    expect(
      buildOperatorCourseSupportCampaignSummary({
        campaign: campaignInspection({ pendingCount: 1 }),
        now: new Date("2026-08-20T18:00:00.000Z"),
        repeatImplementations,
        rollingHumanReview
      }).automaticWithin24Hours.status
    ).toBe("UNKNOWN");
  });

  it("does not report campaign progress complete when a later course is globally parked", () => {
    const summary = buildOperatorCourseSupportCampaignSummary({
      campaign: campaignInspection({
        status: "COMPLETED",
        terminalCount: 2,
        pendingCount: 0,
        readyCount: 0,
        monitoredCount: 2,
        terminalWithin24HoursCount: 2,
        automaticWithin24HoursCount: 2,
        remainingGlobalParkedCount: 1
      }),
      now: new Date("2026-08-21T13:00:00.000Z"),
      repeatImplementations: summarizeRepeatProviderImplementations({ batches: [] }),
      rollingHumanReview: summarizeRollingHumanReview([])
    });

    expect(summary.progress).toMatchObject({
      terminalCount: 2,
      totalCount: 2,
      remainingGlobalParkedCount: 1,
      status: "IN_PROGRESS"
    });
  });

  it("returns only aggregate campaign data from the loader", async () => {
    const audit = createParkedCourseCampaignAudit({
      capturedAt,
      expectedCount: 2,
      members: [campaignMember(1), campaignMember(2)]
    });
    const result = await loadOperatorCourseSupportCampaign(
      { now: new Date("2026-08-20T18:00:00.000Z") },
      {
        inspectLatestCampaign: async () =>
          campaignInspection({ membershipDigest: audit.membershipDigest }),
        loadCampaignAudit: async () => audit,
        loadRollingEndpointEvents: async () => [],
        loadFutureUnfamiliarIncidents: async () => [
          futureIncident({
            id: "private-future-incident",
            courseId: "private-future-course"
          })
        ],
        loadImplementationBatches: async () => [
          implementationBatch({
            providerFamilyKey: "private-provider-family",
            failureFingerprint: "private-fingerprint"
          })
        ]
      }
    );

    expect(result).toMatchObject({
      expectedCount: 2,
      currentResults: {
        resultCount: 2,
        accountedCount: 2,
        totalCount: 2,
        bucketInvariantStatus: "PASS",
        status: "PASS"
      },
      futureAutomaticWithin24Hours: {
        eligibleCount: 1,
        automaticCount: 1,
        status: "PASS"
      },
      repeatImplementations: { implementationBatchCount: 1, status: "PASS" }
    });
    const serialized = JSON.stringify(result);
    for (const privateValue of [
      "private-run-id",
      audit.membershipDigest,
      audit.members[0].courseId,
      audit.members[0].incidentId,
      "private-future-course",
      "private-future-incident",
      "private-provider-family",
      "private-fingerprint",
      "src/lib/availability/private-reader.ts",
      "release-sha-1"
    ]) {
      expect(serialized).not.toContain(privateValue);
    }
  });

  it("reuses a supplied campaign inspection and audit without rereading progress", async () => {
    const audit = createParkedCourseCampaignAudit({
      capturedAt,
      expectedCount: 2,
      members: [campaignMember(1), campaignMember(2)]
    });
    const inspectLatestCampaign = vi.fn(async () => {
      throw new Error("campaign progress should not be recomputed");
    });
    const loadCampaignAudit = vi.fn(async () => {
      throw new Error("the supplied immutable audit should be reused");
    });

    const result = await loadOperatorCourseSupportCampaign(
      {
        now: new Date("2026-08-20T18:00:00.000Z"),
        campaignInspection: campaignInspection({
          membershipDigest: audit.membershipDigest
        }),
        campaignAudit: audit
      },
      {
        inspectLatestCampaign,
        loadCampaignAudit,
        loadRollingEndpointEvents: async () => [],
        loadFutureUnfamiliarIncidents: async () => [],
        loadImplementationBatches: async () => []
      }
    );

    expect(result?.expectedCount).toBe(2);
    expect(inspectLatestCampaign).not.toHaveBeenCalled();
    expect(loadCampaignAudit).not.toHaveBeenCalled();
  });
});

describe("native acceptance primary reasons", () => {
  const now = new Date("2026-08-21T12:00:00.000Z");
  function futureInput(incidents: FutureIncidentFixture[]) {
    return { campaignCapturedAt: capturedAt, campaignRunId, campaignMembershipDigest,
      campaignIncidentCycles: [], incidents, now };
  }
  function reasonTotal(counts: Record<string, number>) {
    return Object.values(counts).reduce((total, count) => total + count, 0);
  }

  it.each([
    ["CONFIRMATION_UNAVAILABLE", futureIncident({ status: "NEEDS_HUMAN", confirmedAt: null, terminalEvents: [] })],
    ["CYCLE_UNAVAILABLE", futureIncident({ cycle: 0, terminalEvents: [] })],
    ["CONFIRMATION_CONFLICT", futureIncident({ terminalEvents: [futureTerminalEvent(), futureTerminalEvent({
      audit: { cycle: 1, confirmedAt: "2026-08-20T14:01:00.000Z", automatedFinal: true },
    })] })],
    ["EXACT_TERMINAL_UNAVAILABLE", futureIncident({ terminalEvents: [futureTerminalEvent({ audit: { cycle: 1 } })] })],
    ["AUTOMATED_FINAL_UNAVAILABLE", futureIncident({ terminalEvents: [futureTerminalEvent({
      audit: { cycle: 1, confirmedAt: "2026-08-20T14:00:00.000Z" },
    })] })],
    ["AUTOMATIC_SOURCE_UNPROVEN", futureIncident({ terminalEvents: [futureTerminalEvent({ source: "UNRECOGNIZED_SOURCE" })] })],
    ["RELEASE_PROOF_UNAVAILABLE_OR_CONFLICTING", futureIncident({ terminalEvents: [futureTerminalEvent({ runtimeVersion: null })] })],
  ] as const)("labels one actual future unknown cycle with %s", (reason, incident) => {
    const input = futureInput([incident]);
    const result = assessFutureAutomaticResolution(input);
    expect(result.summary).toEqual(summarizeFutureAutomaticResolution(input));
    expect(result.summary).toMatchObject({ eligibleCount: 1, unknownCount: 1, ratePercent: null, targetPercent: 95, status: "UNKNOWN" });
    expect(result.primaryReasonCounts).toEqual({ [reason]: 1 });
    expect(reasonTotal(result.primaryReasonCounts)).toBe(result.summary.unknownCount);
    expect(JSON.stringify(result)).not.toContain(incident.id);
    expect(JSON.stringify(result)).not.toContain(incident.courseId);
  });

  it.each([false, true])("retains the first incomplete terminal before a later complete terminal, tied=%s", (tied) => {
    const incomplete = futureTerminalEvent({ runtimeVersion: null });
    const complete = futureTerminalEvent({ occurredAt: tied ? incomplete.occurredAt : new Date("2026-08-20T16:00:00.000Z") });
    const input = futureInput([futureIncident({ terminalEvents: [incomplete, complete] })]);
    const before = JSON.stringify(input);
    expect(assessFutureAutomaticResolution(input)).toMatchObject({
      summary: { automaticCount: 0, unknownCount: 1, status: "UNKNOWN" },
      primaryReasonCounts: { RELEASE_PROOF_UNAVAILABLE_OR_CONFLICTING: 1 },
    });
    expect(JSON.stringify(input)).toBe(before);
    if (tied) {
      expect(assessFutureAutomaticResolution(futureInput([futureIncident({ terminalEvents: [complete, incomplete] })]))).toMatchObject({
        summary: { automaticCount: 1, unknownCount: 0, status: "PASS" }, primaryReasonCounts: {},
      });
    }
  });

  it("keeps a prior completed unknown and the later pending cycle on one reopened incident", () => {
    const result = assessFutureAutomaticResolution(futureInput([futureIncident({
      cycle: 2, status: "AUTO_INVESTIGATING", resolution: null, resolvedAt: null,
      confirmedAt: new Date("2026-08-21T10:00:00.000Z"),
      terminalEvents: [futureTerminalEvent({ deploymentSha: null })],
    })]));
    expect(result).toMatchObject({
      summary: { eligibleCount: 2, unknownCount: 1, pendingCount: 1, ratePercent: null, status: "UNKNOWN" },
      primaryReasonCounts: { RELEASE_PROOF_UNAVAILABLE_OR_CONFLICTING: 1 },
    });
  });

  it("excludes only the exact admission cycle and diagnoses a later baseline-course cycle", () => {
    const result = assessFutureAutomaticResolution({
      ...futureInput([futureIncident({
        cycle: 3, confirmedAt: new Date("2026-08-21T10:00:00.000Z"),
        campaignAdmissionEvents: [futureCampaignAdmissionEvent()],
        terminalEvents: [
          futureTerminalEvent({ runtimeVersion: null, audit: { cycle: 2, confirmedAt: "2026-08-20T14:00:00.000Z", automatedFinal: true } }),
          futureTerminalEvent({ runtimeVersion: null, occurredAt: new Date("2026-08-21T11:00:00.000Z"),
            audit: { cycle: 3, confirmedAt: "2026-08-21T10:00:00.000Z", automatedFinal: true } }),
        ],
      })]),
      campaignIncidentCycles: [{ incidentId: "future-incident", cycle: 1 }],
    });
    expect(result).toMatchObject({
      summary: { eligibleCount: 1, unknownCount: 1 }, primaryReasonCounts: { RELEASE_PROOF_UNAVAILABLE_OR_CONFLICTING: 1 },
    });
  });

  it("does not diagnose unknown terminal provenance dominated by a future human decision", () => {
    expect(assessFutureAutomaticResolution(futureInput([futureIncident({
      decisionAt: now, decisionActorId: "private-actor", terminalEvents: [futureTerminalEvent({ runtimeVersion: null })],
    })]))).toMatchObject({ summary: { nonAutomaticCount: 1, unknownCount: 0, status: "FAIL" }, primaryReasonCounts: {} });
  });

  it.each([
    ["AUTOMATED_FINAL_UNAVAILABLE", { audit: { cycle: 1 } }],
    ["AUTOMATIC_SOURCE_UNPROVEN", { audit: { cycle: 1, automatedFinal: true }, source: "UNRECOGNIZED_SOURCE" }],
    ["RELEASE_PROOF_UNAVAILABLE_OR_CONFLICTING", { audit: { cycle: 1, automatedFinal: true }, deploymentSha: null }],
  ] as const)("labels one scoped rolling ambiguous endpoint with %s", (reason, changes) => {
    const events = [endpointEvent({ id: "private-event", incidentId: "private-incident", eventType: "RECOVERED", ...changes })];
    const result = assessRollingHumanReview(events);
    expect(result.summary).toEqual(summarizeRollingHumanReview(events));
    expect(result.summary).toMatchObject({ endpointCount: 1, ambiguousEndpointCount: 1, ratePercent: null, targetPercent: 5, status: "UNKNOWN" });
    expect(result.primaryReasonCounts).toEqual({ [reason]: 1 });
    expect(JSON.stringify(result)).not.toContain("private-");
  });

  it("selects one deterministic provenance reason per key, independent of unknown event order", () => {
    const events = [
      endpointEvent({ id: "release-missing", incidentId: "private-incident", eventType: "RECOVERED", audit: { cycle: 1, automatedFinal: true }, runtimeVersion: null }),
      endpointEvent({ id: "flag-missing", incidentId: "private-incident", eventType: "RECOVERED", audit: { cycle: 1 } }),
    ];
    for (const ordered of [events, [...events].reverse()]) {
      expect(assessRollingHumanReview(ordered)).toMatchObject({
        summary: { endpointCount: 1, ambiguousEndpointCount: 1 }, primaryReasonCounts: { AUTOMATED_FINAL_UNAVAILABLE: 1 },
      });
    }
    events.push(endpointEvent({ id: "human", incidentId: "private-incident", eventType: "HUMAN_DECISION", audit: { cycle: 1 }, countsAsEndpoint: false }));
    expect(assessRollingHumanReview(events)).toMatchObject({
      summary: { endpointCount: 1, humanReviewCount: 1, ambiguousEndpointCount: 0, ratePercent: 100, status: "FAIL" }, primaryReasonCounts: {},
    });
  });

  it("coarsens in-window unscoped history to one legacy reason even with scoped human evidence", () => {
    const result = assessRollingHumanReview([
      endpointEvent({ id: "unscoped", incidentId: "private-incident", eventType: "RECOVERED" }),
      endpointEvent({ id: "scoped-human", incidentId: "private-incident", eventType: "HUMAN_DECISION", audit: { cycle: 2 } }),
      endpointEvent({ id: "scoped-auto", incidentId: "private-incident", eventType: "RECOVERED", audit: { cycle: 3, automatedFinal: true } }),
    ]);
    expect(result).toMatchObject({
      summary: { endpointCount: 1, humanReviewCount: 1, ambiguousEndpointCount: 1, ratePercent: null },
      primaryReasonCounts: { IN_WINDOW_CYCLE_UNSCOPED: 1 },
    });
  });

  it("prioritizes older unscoped evidence for every actual scoped ambiguity, including HUMAN", () => {
    const result = assessRollingHumanReview([
      endpointEvent({ id: "old-unscoped", incidentId: "private-incident", eventType: "HUMAN_REVIEW_REQUESTED", countsAsEndpoint: false }),
      endpointEvent({ id: "scoped-human", incidentId: "private-incident", eventType: "HUMAN_DECISION", audit: { cycle: 2 } }),
      endpointEvent({ id: "scoped-unknown", incidentId: "private-incident", eventType: "RECOVERED", audit: { cycle: 3 } }),
    ]);
    expect(result).toMatchObject({
      summary: { endpointCount: 2, humanReviewCount: 1, ambiguousEndpointCount: 2, ratePercent: null },
      primaryReasonCounts: { OLDER_HISTORY_CYCLE_UNSCOPED: 2 },
    });
    expect(reasonTotal(result.primaryReasonCounts)).toBe(result.summary.ambiguousEndpointCount);
  });

  it("has no reasons for empty, excluded, nonterminal or human-resolved evidence", () => {
    expect(assessFutureAutomaticResolution(futureInput([]))).toMatchObject({ summary: { status: "NO_DATA", ratePercent: null }, primaryReasonCounts: {} });
    expect(assessRollingHumanReview([
      endpointEvent({ id: "nonterminal", incidentId: "private-incident", eventType: "STATE_CHANGED", toState: "AUTO_INVESTIGATING" }),
      endpointEvent({ id: "unidentified", incidentId: null, eventType: "RECOVERED" }),
    ])).toMatchObject({ summary: { status: "NO_DATA", ratePercent: null }, primaryReasonCounts: {} });
  });
});

describe("transaction-bound native acceptance loaders", () => {
  const since = new Date("2026-08-20T12:00:00.000Z");
  const until = new Date("2026-08-21T12:00:00.000Z");

  it("preserves older endpoint and human history from the injected read client", async () => {
    const earlier = endpointEvent({ id: "older-event", incidentId: "private-incident", eventType: "HUMAN_REVIEW_REQUESTED",
      occurredAt: new Date("2026-08-19T12:00:00.000Z"), countsAsEndpoint: false });
    const current = endpointEvent({ id: "current-event", incidentId: "private-incident", eventType: "RECOVERED",
      audit: { cycle: 1, automatedFinal: true } });
    const findMany = vi.fn().mockResolvedValueOnce([{ incidentId: "private-incident" }, { incidentId: "private-incident" }])
      .mockResolvedValueOnce([earlier, current]);
    const database = { courseMonitoringEvent: { findMany } } as unknown as NonNullable<Parameters<typeof loadRollingEndpointEventsForAcceptance>[1]>;
    const events = await loadRollingEndpointEventsForAcceptance({ since, until }, database);
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findMany.mock.calls[0][0].where).toEqual({
      incidentId: { not: null }, occurredAt: { gte: since, lte: until },
      eventType: { in: ["HUMAN_REVIEW_REQUESTED", "HUMAN_DECISION", "RECOVERED", "STATE_CHANGED"] },
    });
    expect(findMany.mock.calls[1][0].where).toEqual({
      incidentId: { in: ["private-incident"] }, occurredAt: { lte: until },
      eventType: { in: ["HUMAN_REVIEW_REQUESTED", "HUMAN_DECISION", "RECOVERED", "STATE_CHANGED"] },
    });
    expect(events.map(event => event.countsAsEndpoint)).toEqual([false, true]);
    expect(assessRollingHumanReview(events)).toMatchObject({
      summary: { ambiguousEndpointCount: 1, status: "UNKNOWN" }, primaryReasonCounts: { OLDER_HISTORY_CYCLE_UNSCOPED: 1 },
    });
  });

  it("avoids a full-history read when the native endpoint seed is empty", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const database = { courseMonitoringEvent: { findMany } } as unknown as NonNullable<Parameters<typeof loadRollingEndpointEventsForAcceptance>[1]>;
    expect(await loadRollingEndpointEventsForAcceptance({ since, until }, database)).toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it("limits the live implementation read without filtering contradictory or duplicate releases", async () => {
    const batch=implementationBatch();
    const incomplete=implementationBatch({releaseSha:null});
    const raw=vi.fn().mockResolvedValue([batch,batch,incomplete]);
    const rows=await loadOperatorImplementationBatches({capturedAt:since,until},{ $queryRaw:raw });
    const [[parts,start,end]]=raw.mock.calls;
    const sql=parts.join("?").replace(/\s+/g," ");
    expect([start,end]).toEqual([since,until]);
    expect(sql).toContain('"deployedAt" BETWEEN ? AND ?');
    expect(sql).toContain('"releaseSha" <> \'\' AND "releaseSha" <> "baseSha"');
    expect(sql).toContain("OR summary #> '{remediation,requiresImplementationPath}' = 'true'::jsonb");
    expect(sql).toContain("summary -> 'releaseProvenance'");
    expect(sql).not.toMatch(/DISTINCT|LIMIT|SELECT \*/i);
    expect(summarizeRepeatProviderImplementations({batches:rows})).toMatchObject({status:"FAIL",implementationBatchCount:2});
    expect(summarizeRepeatProviderImplementations({batches:[rows[2]]})).toMatchObject({status:"UNKNOWN"});
  });

  it("reads audit and implementation evidence through their injected clients", async () => {
    const audit = { nativeAudit: "private-audit" };
    const auditRead = vi.fn().mockResolvedValue({ audit });
    const batch = implementationBatch();
    const batchRead = vi.fn().mockResolvedValue([batch]);
    expect(await loadCampaignAuditForAcceptance("private-run", { automationRun: { findUnique: auditRead } } as unknown as NonNullable<Parameters<typeof loadCampaignAuditForAcceptance>[1]>)).toBe(audit);
    expect(auditRead).toHaveBeenCalledExactlyOnceWith({ where: { id: "private-run" }, select: { audit: true } });
    expect(await loadImplementationBatchesForAcceptance({ capturedAt: since, until }, { courseSupportBatch: { findMany: batchRead } } as unknown as NonNullable<Parameters<typeof loadImplementationBatchesForAcceptance>[1]>)).toEqual([batch]);
    expect(batchRead).toHaveBeenCalledExactlyOnceWith({
      where: { deployedAt: { gte: since, lte: until } },
      select: { providerFamilyKey: true, failureFingerprint: true, baseSha: true, releaseSha: true, deployedAt: true, summary: true },
    });
  });

  it("binds every factory dependency and native inspection context to one client", async () => {
    const database = {
      automationRun: { findUnique: vi.fn().mockResolvedValue({ audit: "native-audit" }) },
      courseMonitoringEvent: { findMany: vi.fn().mockResolvedValue([]) },
      courseSupportIncident: { findMany: vi.fn().mockResolvedValue([]) },
      courseSupportBatch: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as NonNullable<Parameters<typeof createOperatorCourseSupportCampaignDependencies>[0]>;
    const context = { now: until, admissionRuntimeVersion: "a".repeat(40) };
    const inspection = vi.spyOn(nativeCampaign, "inspectLatestParkedCourseCampaign").mockResolvedValue(null);
    try {
      const dependencies = createOperatorCourseSupportCampaignDependencies(database, context);
      expect(await dependencies.inspectLatestCampaign()).toBeNull();
      expect(inspection).toHaveBeenCalledExactlyOnceWith(database, context);
      expect(await dependencies.loadCampaignAudit("private-run")).toBe("native-audit");
      expect(await dependencies.loadRollingEndpointEvents({ since, until })).toEqual([]);
      expect(await dependencies.loadFutureUnfamiliarIncidents({ since, until })).toEqual([]);
      expect(await dependencies.loadImplementationBatches({ capturedAt: since, until })).toEqual([]);
      expect(database.automationRun.findUnique).toHaveBeenCalledTimes(1);
      expect(database.courseMonitoringEvent.findMany).toHaveBeenCalledTimes(1);
      expect(database.courseSupportIncident.findMany).toHaveBeenCalledTimes(3);
      expect(database.courseSupportBatch.findMany).toHaveBeenCalledTimes(1);
    } finally { inspection.mockRestore(); }
  });
});

describe("future acceptance native incident loader", () => {
  const until = new Date("2026-09-30T12:00:00.000Z");
  const since = new Date(until.getTime() - 30 * 24 * 60 * 60 * 1_000);
  const recentConfirmation = new Date("2026-09-30T10:00:00.000Z");
  const oldObservation = new Date("2026-08-20T15:00:00.000Z");

  function queryRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown> : {};
  }

  // A generic predicate interpreter exercises the actual Prisma where/select
  // emitted by the loader, rather than feeding preselected aggregator fixtures.
  function matchesWhere(row: Record<string, unknown>, where: unknown): boolean {
    return Object.entries(queryRecord(where)).every(([key, filter]) => {
      if (key === "OR") {
        return Array.isArray(filter) && filter.some((alternative) => matchesWhere(row, alternative));
      }
      const value = row[key];
      const predicate = queryRecord(filter);
      if ("some" in predicate) {
        return Array.isArray(value) && value.some((entry) => matchesWhere(queryRecord(entry), predicate.some));
      }
      if ("in" in predicate) return Array.isArray(predicate.in) && predicate.in.includes(value);
      if ("gte" in predicate || "lte" in predicate) {
        return value instanceof Date &&
          (!(predicate.gte instanceof Date) || value >= predicate.gte) &&
          (!(predicate.lte instanceof Date) || value <= predicate.lte);
      }
      return value === filter;
    });
  }

  function databaseFor(incidents: FutureIncidentFixture[]) {
    const rows = incidents.map(({ campaignAdmissionEvents, terminalEvents, ...incident }) => ({
      ...incident,
      monitoringEvents: [...campaignAdmissionEvents, ...terminalEvents].map((event) => ({
        toState: null, operatorActorId: null, runtimeVersion: null, deploymentSha: null,
        ...event,
      })),
    }));
    const findMany = vi.fn(async (query: { where?: unknown; select?: unknown }) => {
      const eventWhere = queryRecord(queryRecord(query.select).monitoringEvents).where;
      return rows.filter((row) => matchesWhere(row, query.where)).map((row) => ({
        ...row,
        monitoringEvents: row.monitoringEvents.filter((event) => matchesWhere(event, eventWhere)),
      }));
    });
    return {
      findMany,
      database: { courseSupportIncident: { findMany } } as unknown as NonNullable<
        Parameters<typeof loadFutureUnfamiliarIncidentsForAcceptance>[1]
      >,
    };
  }

  function summarize(incidents: Awaited<ReturnType<typeof loadFutureUnfamiliarIncidentsForAcceptance>>) {
    return summarizeFutureAutomaticResolution({
      campaignCapturedAt: capturedAt, campaignRunId, campaignMembershipDigest,
      campaignIncidentCycles: [{ incidentId: "future-incident", cycle: 1 }],
      incidents, now: until,
    });
  }

  it("reads a recently confirmed material-change cycle even when the last failure observation is old", async () => {
    const { database, findMany } = databaseFor([futureIncident({
      cycle: 2, status: "AUTO_INVESTIGATING", resolution: null, resolvedAt: null,
      confirmedAt: recentConfirmation, lastSeenAt: oldObservation, terminalEvents: [],
    })]);
    const loaded = await loadFutureUnfamiliarIncidentsForAcceptance({ since, until }, database);
    expect(loaded).toHaveLength(1);
    expect(summarize(loaded)).toMatchObject({ eligibleCount: 1, pendingCount: 1, unknownCount: 0 });
    expect(findMany.mock.calls.map(([query]) => queryRecord(query.where).status)).toEqual([
      "AUTO_INVESTIGATING", "NEEDS_HUMAN", "RESOLVED",
    ]);
    expect(queryRecord(findMany.mock.calls[0][0].where).OR).toEqual([
      { lastSeenAt: { gte: since, lte: until } },
      { confirmedAt: { gte: since, lte: until } },
      { monitoringEvents: { some: {
        occurredAt: { gte: since, lte: until },
        OR: [
          { eventType: "RECOVERED" },
          { eventType: "STATE_CHANGED", toState: { in: ["FINAL_MANUAL", "FINAL_IDENTITY", "FINAL_TECHNICAL"] } },
          { eventType: "HUMAN_DECISION" },
        ],
      } } },
    ]);
  });

  it.each([
    ["RECOVERED", "HEALTHY", "COURSE_SUPPORT_RESPONDER", true, 1, 0],
    ["STATE_CHANGED", "FINAL_TECHNICAL", "COURSE_SUPPORT_RESPONDER", true, 1, 0],
    ["HUMAN_DECISION", "FINAL_TECHNICAL", "OPERATOR_CLI", false, 0, 1],
  ] as const)("retains an earlier completed cycle through %s after a later out-of-window reopen", async (
    eventType, toState, source, automatedFinal, automaticCount, nonAutomaticCount,
  ) => {
    const confirmedAt = "2026-09-10T10:00:00.000Z";
    const { database } = databaseFor([futureIncident({
      cycle: 3, status: "AUTO_INVESTIGATING", resolution: null, resolvedAt: null,
      confirmedAt: new Date("2026-10-01T10:00:00.000Z"),
      lastSeenAt: new Date("2026-10-01T11:00:00.000Z"),
      terminalEvents: [futureTerminalEvent({
        eventType, toState, source, occurredAt: new Date("2026-09-10T11:00:00.000Z"),
        audit: { cycle: 2, confirmedAt, automatedFinal },
      })],
    })]);
    const loaded = await loadFutureUnfamiliarIncidentsForAcceptance({ since, until }, database);
    expect(loaded).toHaveLength(1);
    expect(summarize(loaded)).toMatchObject({ eligibleCount: 1, automaticCount, nonAutomaticCount, unknownCount: 0 });
  });

  it("does not admit a never-confirmed transient recovery merely because its endpoint was loaded", async () => {
    const { database } = databaseFor([futureIncident({
      confirmedAt: null, lastSeenAt: oldObservation,
      terminalEvents: [futureTerminalEvent({
        occurredAt: new Date("2026-09-10T11:00:00.000Z"),
        audit: { cycle: 1, confirmedAt: null, automatedFinal: true },
      })],
    })]);
    const loaded = await loadFutureUnfamiliarIncidentsForAcceptance({ since, until }, database);
    expect(loaded).toHaveLength(1);
    expect(summarize(loaded)).toMatchObject({ eligibleCount: 0, unknownCount: 0, status: "NO_DATA" });
  });

  it("preserves legacy observation-based accounting for a human endpoint with no confirmation", async () => {
    const { database } = databaseFor([futureIncident({
      status: "NEEDS_HUMAN", resolution: null, resolvedAt: null, confirmedAt: null,
      lastSeenAt: new Date("2026-09-30T11:00:00.000Z"), terminalEvents: [],
    })]);
    const loaded = await loadFutureUnfamiliarIncidentsForAcceptance({ since, until }, database);
    expect(loaded).toHaveLength(1);
    expect(summarize(loaded)).toMatchObject({ eligibleCount: 1, unknownCount: 1, ratePercent: null, status: "UNKNOWN" });
  });

  it("does not discard or credit a newly discovered completed cycle with missing runtime provenance", async () => {
    const confirmedAt = "2026-09-10T10:00:00.000Z";
    const { database } = databaseFor([futureIncident({
      confirmedAt: new Date("2026-10-01T10:00:00.000Z"), lastSeenAt: oldObservation,
      terminalEvents: [futureTerminalEvent({
        occurredAt: new Date("2026-09-10T11:00:00.000Z"), runtimeVersion: null,
        audit: { cycle: 1, confirmedAt, automatedFinal: true },
      })],
    })]);
    const loaded = await loadFutureUnfamiliarIncidentsForAcceptance({ since, until }, database);
    expect(loaded).toHaveLength(1);
    expect(summarize(loaded)).toMatchObject({ eligibleCount: 1, automaticCount: 0, unknownCount: 1, ratePercent: null, status: "UNKNOWN" });
  });

  it("still excludes an exactly attributed immutable campaign admission cycle", async () => {
    const { database } = databaseFor([futureIncident({
      cycle: 2, confirmedAt: recentConfirmation, lastSeenAt: oldObservation,
      campaignAdmissionEvents: [{
        ...futureCampaignAdmissionEvent(), occurredAt: new Date("2026-09-30T09:00:00.000Z"),
      }],
      terminalEvents: [futureTerminalEvent({
        occurredAt: new Date("2026-09-30T11:00:00.000Z"),
        audit: { cycle: 2, confirmedAt: recentConfirmation.toISOString(), automatedFinal: true },
      })],
    })]);
    const loaded = await loadFutureUnfamiliarIncidentsForAcceptance({ since, until }, database);
    expect(loaded[0].campaignAdmissionEvents).toHaveLength(1);
    expect(summarize(loaded)).toMatchObject({ eligibleCount: 0, status: "NO_DATA" });
  });

  it("does not select future, old, nonterminal or revalidation-only rows without eligible current dates", async () => {
    const rows = [
      futureIncident({
        id: "future-dates", confirmedAt: new Date("2026-10-01T10:00:00.000Z"),
        lastSeenAt: new Date("2026-10-01T11:00:00.000Z"),
        terminalEvents: [futureTerminalEvent({ occurredAt: new Date("2026-10-01T11:00:00.000Z") })],
      }),
      futureIncident({ id: "old-dates" }),
      futureIncident({
        id: "nonterminal-only", terminalEvents: [futureTerminalEvent({
          eventType: "STATE_CHANGED", toState: "AUTO_INVESTIGATING",
          occurredAt: new Date("2026-09-10T11:00:00.000Z"),
        })],
      }),
      futureIncident({
        id: "revalidation-only", terminalEvents: [],
        campaignAdmissionEvents: [{
          ...futureCampaignAdmissionEvent(), occurredAt: new Date("2026-09-10T11:00:00.000Z"),
        }],
      }),
    ];
    const { database } = databaseFor(rows);
    const loaded = await loadFutureUnfamiliarIncidentsForAcceptance({ since, until }, database);
    expect(loaded).toEqual([]);
    expect(summarize(loaded)).toMatchObject({ eligibleCount: 0, status: "NO_DATA" });
  });

  it.each(["2026-08-30T10:00:00.000Z", "2026-10-01T10:00:00.000Z"])(
    "does not grant an in-window endpoint admission when its confirmation is outside the window: %s", async (confirmation) => {
      const { database } = databaseFor([futureIncident({
        confirmedAt: new Date(confirmation), lastSeenAt: oldObservation,
        terminalEvents: [futureTerminalEvent({
          occurredAt: new Date("2026-09-10T11:00:00.000Z"),
          audit: { cycle: 1, confirmedAt: confirmation, automatedFinal: true },
        })],
      })]);
      const loaded = await loadFutureUnfamiliarIncidentsForAcceptance({ since, until }, database);
      expect(loaded).toHaveLength(1);
      expect(summarize(loaded)).toMatchObject({ eligibleCount: 0, status: "NO_DATA" });
    },
  );
});

function endpointEvent(input: {
  id: string;
  incidentId: string | null;
  eventType: string;
  audit?: unknown;
  countsAsEndpoint?: boolean;
  deploymentSha?: string | null;
  occurredAt?: Date | null;
  operatorActorId?: string | null;
  runtimeVersion?: string | null;
  source?: string | null;
  toState?: string | null;
}) {
  return {
    id: input.id,
    incidentId: input.incidentId,
    eventType: input.eventType,
    toState:
      input.toState === undefined && input.eventType === "STATE_CHANGED"
        ? "FINAL_TECHNICAL"
        : (input.toState ?? null),
    source: input.source === undefined ? "COURSE_SUPPORT_RESPONDER" : input.source,
    operatorActorId: input.operatorActorId ?? null,
    runtimeVersion:
      input.runtimeVersion === undefined &&
      (input.eventType === "RECOVERED" || input.eventType === "STATE_CHANGED")
        ? "a".repeat(40)
        : (input.runtimeVersion ?? null),
    deploymentSha:
      input.deploymentSha === undefined &&
      (input.eventType === "RECOVERED" || input.eventType === "STATE_CHANGED")
        ? "a".repeat(40)
        : (input.deploymentSha ?? null),
    occurredAt:
      input.occurredAt === undefined
        ? new Date("2026-08-20T15:00:00.000Z")
        : input.occurredAt,
    countsAsEndpoint: input.countsAsEndpoint ?? true,
    audit: input.audit ?? null
  };
}

function futureIncident(
  overrides: Partial<FutureIncidentFixture> = {}
): FutureIncidentFixture {
  return {
    id: "future-incident",
    courseId: "future-course",
    cycle: 1,
    status: "RESOLVED",
    resolution: "MONITORING_RESTORED",
    confirmedAt: new Date("2026-08-20T14:00:00.000Z"),
    lastSeenAt: new Date("2026-08-20T15:00:00.000Z"),
    resolvedAt: new Date("2026-08-20T15:00:00.000Z"),
    decisionAt: null,
    decisionActorId: null,
    campaignAdmissionEvents: [],
    terminalEvents: [futureTerminalEvent()],
    ...overrides
  };
}

function futureTerminalEvent(
  overrides: Partial<FutureIncidentFixture["terminalEvents"][number]> = {}
): FutureIncidentFixture["terminalEvents"][number] {
  return {
    eventType: "RECOVERED",
    toState: null,
    source: "COURSE_SUPPORT_RESPONDER",
    operatorActorId: null,
    runtimeVersion: "a".repeat(40),
    deploymentSha: "a".repeat(40),
    occurredAt: new Date("2026-08-20T15:00:00.000Z"),
    audit: {
      automatedFinal: true,
      confirmedAt: "2026-08-20T14:00:00.000Z",
      cycle: 1
    },
    ...overrides
  };
}

function futureCampaignAdmissionEvent(
  auditOverrides: Record<string, unknown> = {}
): FutureIncidentFixture["campaignAdmissionEvents"][number] {
  return {
    eventType: "REVALIDATION_REQUESTED",
    source: "COURSE_SUPPORT_RESPONDER",
    occurredAt: new Date("2026-08-20T13:30:00.000Z"),
    audit: {
      action: "parked_cohort_admission",
      campaignRunId,
      campaignMembershipDigest,
      priorCycle: 1,
      cycle: 2,
      customerDataIncluded: false,
      ...auditOverrides
    }
  };
}

function campaignMember(index: number) {
  return {
    courseId: `private-course-${index}`,
    incidentId: `private-incident-${index}`,
    cycle: 1,
    revision: 0,
    monitoringRevision: 0,
    monitoringFailureFingerprint: "legacy-private-fingerprint",
    kind: "NEEDS_ADAPTER",
    providerFamilyKey: "private-provider-family",
    failureClass: "SOURCE_MISSING",
    failureFingerprint: "private-fingerprint",
    providerSnapshotFingerprint: "1".repeat(64),
    attemptLedgerFingerprint: "2".repeat(64),
    playbookConclusion: "CONTINUE",
    latestProbeAt: null,
    latestDiscoveryAt: null
  };
}

function campaignInspection(overrides: Partial<CampaignFixture> = {}): CampaignFixture {
  return {
    runId: "private-run-id",
    status: "RUNNING" as const,
    capturedAt: capturedAt.toISOString(),
    expectedCount: 2,
    totalCount: 2,
    terminalCount: 0,
    pendingCount: 2,
    readyCount: 2,
    activeCount: 0,
    monitoredCount: 0,
    bookingNotOpenCount: 0,
    factualLimitationCount: 0,
    technicalLimitationCount: 0,
    sourceUnverifiedCount: 0,
    engineeringBlockerCount: 0,
    currentResultMissingCount: 0,
    humanReviewCount: 0,
    terminalWithin24HoursCount: 0,
    automaticWithin24HoursCount: 0,
    remainingGlobalParkedCount: 2,
    membershipDigest: "0".repeat(64),
    ...overrides
  };
}

function implementationBatch(
  overrides: Partial<ImplementationBatchFixture> = {}
): ImplementationBatchFixture {
  const base = baseImplementationBatch();
  const releaseSha = overrides.releaseSha === undefined ? base.releaseSha : overrides.releaseSha;
  return {
    ...base,
    ...overrides,
    summary:
      overrides.summary ??
      implementationSummary(
        "src/lib/availability/private-reader.ts",
        releaseSha ?? "missing-release-sha"
      )
  };
}

function baseImplementationBatch() {
  return {
    providerFamilyKey: "provider-family",
    failureFingerprint: "failure-fingerprint",
    baseSha: "base-sha",
    releaseSha: "release-sha-1",
    deployedAt: new Date("2026-08-20T14:00:00.000Z"),
    summary: implementationSummary("src/lib/availability/private-reader.ts")
  };
}

function implementationSummary(runtimePath: string, releaseSha = "release-sha-1") {
  return {
    remediation: { requiresImplementationPath: true },
    releaseProvenance: {
      schemaVersion: 1,
      fromSha: "base-sha",
      toSha: releaseSha,
      branch: "feature/private-reader",
      committedPaths: [runtimePath],
      descendantVerified: true
    }
  };
}
