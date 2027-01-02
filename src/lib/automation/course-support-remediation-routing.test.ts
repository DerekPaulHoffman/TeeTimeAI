import { describe, expect, it } from "vitest";

import type { AutomationPlaybookAssessment } from "./course-monitoring-playbook";
import { buildCourseSupportClaimActionPlan } from "./course-support-action-plan";
import {
  getCourseSupportRemediationDirective,
  isAssignedDetachedStageProgression,
  isCourseSupportDiscoveryAction,
  isStructuralCourseSupportFailure,
  isTransientCourseSupportFailure,
  routeCourseSupportRemediation,
  type CourseSupportRemediationRoutingInput,
} from "./course-support-remediation-routing";

const incompletePlaybook = (
  nextStage: AutomationPlaybookAssessment["nextStage"] = "TYPED_ADAPTER",
) => ({
  conclusion: "INCOMPLETE" as const,
  nextStage,
});

const runnableCourse = {
  isPublic: true,
  detectedPlatform: "FOREUP",
  providerFamilyKey: "FOREUP",
  detectedBookingUrl:
    "https://foreupsoftware.com/index.php/booking/1/2#/teetimes",
  website: "https://public-course.example/",
  bookingMetadata: {
    scheduleId: 2,
    bookingBaseUrl:
      "https://foreupsoftware.com/index.php/booking/1/2#/teetimes",
  },
  bookingMethod: "PUBLIC_ONLINE",
  automationEligibility: "ALLOWED",
  automationReason: "NONE",
  attemptCount: 0,
  playbookAssessment: incompletePlaybook(),
} satisfies CourseSupportRemediationRoutingInput;

describe("course-support remediation routing", () => {
  it("allows the failed learner owner's exact pending browser retry without granting another attempt", () => {
    // Exact persisted failed-learner directive from a source-discovery repair.
    const remediationDirective = { workMode: "IMPLEMENT_REUSABLE_SUPPORT",
      strategyAction: "DISCOVER_WITH_BROWSER", playbookStage: "BROWSER_ADAPTER_RETRY",
      allowUnchangedRuntime: true, requiresImplementationPath: false,
      reason: "FAILED_LEARNER_IMPLEMENTATION_HANDOFF", retryBudget: null };
    const pending = { remediationDirective, playbookConclusion: "INCOMPLETE" as const,
      nextPlaybookStage: "BROWSER_ADAPTER_RETRY" as const,
      nextPlaybookStageStatus: "PENDING" as const, nextPlaybookStageAttemptCount: 0 };
    expect(isAssignedDetachedStageProgression(pending)).toBe(true);
    expect(isAssignedDetachedStageProgression({ ...pending,
      nextPlaybookStageStatus: "FAILED_RETRYABLE", nextPlaybookStageAttemptCount: 1 })).toBe(false);
    expect(isAssignedDetachedStageProgression({ ...pending, remediationDirective: {
      ...remediationDirective, reason: "IMPLEMENTATION_REQUIRED" } })).toBe(false);
    expect(isAssignedDetachedStageProgression({ ...pending,
      nextPlaybookStage: "LOCAL_READER" })).toBe(false);
  });
  it.each(["OFFICIAL_IDENTITY", "BROWSER_ADAPTER_RETRY", "INDEPENDENT_CONFIRMATION"] as const)(
    "gives the coding owner the failed learner repair at %s, instead of another unchanged verifier", stage => {
      const input = { ...runnableCourse, detectedPlatform: "CUSTOM", providerFamilyKey: "CUSTOM",
        detectedBookingUrl: null, bookingMetadata: null, bookingMethod: "UNKNOWN",
        automationEligibility: "UNKNOWN", failureClass: "UNSUPPORTED_FAMILY" as const,
        playbookAssessment: incompletePlaybook(stage), currentLearnerEngineeringHandoff: true };
      const route = routeCourseSupportRemediation(input);
      expect(route).toMatchObject({ workMode: "IMPLEMENT_REUSABLE_SUPPORT",
        reason: "FAILED_LEARNER_IMPLEMENTATION_HANDOFF", allowUnchangedRuntime: true, requiresImplementationPath: false });
      const plan = buildCourseSupportClaimActionPlan({ route, incidentKind: "NEEDS_ADAPTER",
        incidentProviderFamilyKey: "CUSTOM", course: input });
      expect(plan.primaryAction).toBe("IMPLEMENT_REUSABLE_SUPPORT");
      expect(plan.allowedActions).toContain("INVESTIGATE_PUBLIC_SOURCE");
      expect(routeCourseSupportRemediation({ ...input, currentLearnerEngineeringHandoff: false }).reason)
        .not.toBe("FAILED_LEARNER_IMPLEMENTATION_HANDOFF");
      expect(routeCourseSupportRemediation({ ...input, priorUnchangedAttempt: route.attemptSignature }).workMode)
        .toBe("WAIT_FOR_MATERIAL_CHANGE");
    });
  it.each(["AUTH", "CHALLENGE"] as const)("does not turn %s into public research authority", failureClass => {
    expect(routeCourseSupportRemediation({ ...runnableCourse, failureClass,
      currentLearnerEngineeringHandoff: true }).reason).not.toBe("FAILED_LEARNER_IMPLEMENTATION_HANDOFF");
  });
  it("preserves authoritative terminal facts and private-course exclusions over learner hints", () => {
    for (const input of [
      { ...runnableCourse, isPublic: false },
      { ...runnableCourse, playbookAssessment: { conclusion: "TECHNICAL_FINAL" as const, nextStage: null } },
    ]) expect(routeCourseSupportRemediation({ ...input, currentLearnerEngineeringHandoff: true }).reason)
      .not.toBe("FAILED_LEARNER_IMPLEMENTATION_HANDOFF");
  });
  it("shares exactly the native discovery action set with recovery readers", () => {
    for (const action of [
      "DISCOVER_WITH_HTTP", "DISCOVER_WITH_BROWSER", "VERIFY_TECHNICAL_CONSTRAINT",
    ]) {
      expect(isCourseSupportDiscoveryAction(action)).toBe(true);
    }
    for (const action of [
      "RUN_TYPED_ADAPTER", "RETRY_PROVIDER", "REPAIR_PROVIDER_ADAPTER",
      "FINAL_TECHNICAL_CONSTRAINT", "FINAL_MANUAL_BOOKING", "FINAL_PRIVATE_OR_INVALID",
      "UNKNOWN", "", null, undefined, {}, 1,
    ]) {
      expect(isCourseSupportDiscoveryAction(action)).toBe(false);
    }
  });

  it.each([
    "DISCOVER_WITH_HTTP",
    "DISCOVER_WITH_BROWSER",
    "VERIFY_TECHNICAL_CONSTRAINT",
    "REPAIR_PROVIDER_ADAPTER",
  ] as const)(
    "recognizes exact pending, started, and retryable LOCAL_READER assignment for %s",
    (strategyAction) => {
      const remediationDirective = {
        workMode: "ADVANCE_DISCOVERY" as const,
        strategyAction,
        playbookStage: "LOCAL_READER" as const,
        allowUnchangedRuntime: true,
        requiresImplementationPath: false,
        retryBudget: null,
      };
      expect(
        isAssignedDetachedStageProgression({
          remediationDirective,
          playbookConclusion: "INCOMPLETE",
          nextPlaybookStage: "LOCAL_READER",
          nextPlaybookStageStatus: "PENDING",
          nextPlaybookStageAttemptCount: 0,
        }),
      ).toBe(true);
      expect(
        isAssignedDetachedStageProgression({
          remediationDirective: {
            ...remediationDirective,
            retryBudget: {
              maximumAttempts: 4,
              attemptsCompleted: 1,
              attemptsRemaining: 3,
              exhausted: false,
            },
          },
          playbookConclusion: "INCOMPLETE",
          nextPlaybookStage: "LOCAL_READER",
          nextPlaybookStageStatus: "FAILED_RETRYABLE",
          nextPlaybookStageAttemptCount: 1,
        }),
      ).toBe(true);
      expect(
        isAssignedDetachedStageProgression({
          remediationDirective: {
            ...remediationDirective,
            retryBudget: {
              maximumAttempts: 4,
              attemptsCompleted: 1,
              attemptsRemaining: 3,
              exhausted: false,
            },
          },
          playbookConclusion: "INCOMPLETE",
          nextPlaybookStage: "LOCAL_READER",
          nextPlaybookStageStatus: "STARTED",
          nextPlaybookStageAttemptCount: 1,
        }),
      ).toBe(true);
    },
  );

  it.each([
    ["missing budget", null],
    [
      "exhausted budget",
      {
        maximumAttempts: 4,
        attemptsCompleted: 4,
        attemptsRemaining: 0,
        exhausted: true,
      },
    ],
  ] as const)(
    "rejects retryable LOCAL_READER progression with %s",
    (_label, retryBudget) => {
      expect(
        isAssignedDetachedStageProgression({
          remediationDirective: {
            workMode: "ADVANCE_DISCOVERY",
            strategyAction: "REPAIR_PROVIDER_ADAPTER",
            playbookStage: "LOCAL_READER",
            allowUnchangedRuntime: true,
            requiresImplementationPath: false,
            retryBudget,
          },
          playbookConclusion: "INCOMPLETE",
          nextPlaybookStage: "LOCAL_READER",
          nextPlaybookStageStatus: "FAILED_RETRYABLE",
          nextPlaybookStageAttemptCount: 1,
        }),
      ).toBe(false);
    },
  );

  it.each([
    ["missing budget", null],
    [
      "exhausted budget",
      {
        maximumAttempts: 4,
        attemptsCompleted: 4,
        attemptsRemaining: 0,
        exhausted: true,
      },
    ],
  ] as const)(
    "rejects started LOCAL_READER progression with %s",
    (_label, retryBudget) => {
      expect(
        isAssignedDetachedStageProgression({
          remediationDirective: {
            workMode: "ADVANCE_DISCOVERY",
            strategyAction: "REPAIR_PROVIDER_ADAPTER",
            playbookStage: "LOCAL_READER",
            allowUnchangedRuntime: true,
            requiresImplementationPath: false,
            retryBudget,
          },
          playbookConclusion: "INCOMPLETE",
          nextPlaybookStage: "LOCAL_READER",
          nextPlaybookStageStatus: "STARTED",
          nextPlaybookStageAttemptCount: 1,
        }),
      ).toBe(false);
    },
  );

  it("recognizes an exact pending browser-adapter repair as detached progression", () => {
    expect(
      isAssignedDetachedStageProgression({
        remediationDirective: {
          workMode: "ADVANCE_DISCOVERY",
          strategyAction: "REPAIR_PROVIDER_ADAPTER",
          playbookStage: "BROWSER_ADAPTER_RETRY",
          allowUnchangedRuntime: true,
          requiresImplementationPath: false,
          retryBudget: null,
        },
        playbookConclusion: "INCOMPLETE",
        nextPlaybookStage: "BROWSER_ADAPTER_RETRY",
        nextPlaybookStageStatus: "PENDING",
        nextPlaybookStageAttemptCount: 0,
      }),
    ).toBe(true);
  });

  it("does not broaden started progression to the browser-adapter stage", () => {
    expect(
      isAssignedDetachedStageProgression({
        remediationDirective: {
          workMode: "ADVANCE_DISCOVERY",
          strategyAction: "REPAIR_PROVIDER_ADAPTER",
          playbookStage: "BROWSER_ADAPTER_RETRY",
          allowUnchangedRuntime: true,
          requiresImplementationPath: false,
          retryBudget: {
            maximumAttempts: 4,
            attemptsCompleted: 1,
            attemptsRemaining: 3,
            exhausted: false,
          },
        },
        playbookConclusion: "INCOMPLETE",
        nextPlaybookStage: "BROWSER_ADAPTER_RETRY",
        nextPlaybookStageStatus: "STARTED",
        nextPlaybookStageAttemptCount: 1,
      }),
    ).toBe(false);
  });

  it("does not reinterpret a browser-adapter implementation assignment as detached progression", () => {
    expect(
      isAssignedDetachedStageProgression({
        remediationDirective: {
          workMode: "IMPLEMENT_REUSABLE_SUPPORT",
          strategyAction: "REPAIR_PROVIDER_ADAPTER",
          playbookStage: "BROWSER_ADAPTER_RETRY",
          allowUnchangedRuntime: false,
          requiresImplementationPath: true,
          retryBudget: null,
        },
        playbookConclusion: "INCOMPLETE",
        nextPlaybookStage: "BROWSER_ADAPTER_RETRY",
        nextPlaybookStageStatus: "PENDING",
        nextPlaybookStageAttemptCount: 0,
      }),
    ).toBe(false);
  });

  it("permits only a finite unchanged-runtime budget for transient failures", () => {
    const available = routeCourseSupportRemediation({
      ...runnableCourse,
      failureClass: "RATE_LIMIT",
      attemptCount: 3,
    });
    expect(available).toMatchObject({
      workMode: "VERIFY_TRANSIENT",
      allowUnchangedRuntime: true,
      requiresImplementationPath: false,
      reason: "TRANSIENT_RETRY_AVAILABLE",
      retryBudget: {
        maximumAttempts: 4,
        attemptsCompleted: 3,
        attemptsRemaining: 1,
        exhausted: false,
      },
    });

    const exhausted = routeCourseSupportRemediation({
      ...runnableCourse,
      failureClass: "RATE_LIMIT",
      attemptCount: 4,
    });
    expect(exhausted).toMatchObject({
      workMode: "WAIT_FOR_MATERIAL_CHANGE",
      resumeWorkMode: "VERIFY_TRANSIENT",
      allowUnchangedRuntime: false,
      reason: "TRANSIENT_RETRY_BUDGET_EXHAUSTED",
      retryBudget: { exhausted: true, attemptsRemaining: 0 },
    });
  });

  it.each([
    ["SCHEMA", runnableCourse],
    ["NOT_FOUND", runnableCourse],
    ["READER_PARSER_MISSING", runnableCourse],
  ] as const)(
    "routes structural %s failures to reusable implementation",
    (failureClass, course) => {
      const result = routeCourseSupportRemediation({
        ...course,
        failureClass,
        attemptCount: 1,
        playbookAssessment: incompletePlaybook(),
      });

      expect(result).toMatchObject({
        workMode: "IMPLEMENT_REUSABLE_SUPPORT",
        allowUnchangedRuntime: false,
        requiresImplementationPath: true,
        retryBudget: null,
        reason: "IMPLEMENTATION_REQUIRED",
      });
    },
  );

  it("advances recognized TenFore work toward its reusable rendered reader", () => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedPlatform: "CUSTOM",
      providerFamilyKey: "TENFORE",
      detectedBookingUrl: "https://fox.tenfore.golf/example",
      bookingMetadata: null,
      failureClass: "UNSUPPORTED_FAMILY",
      attemptCount: 1,
      playbookAssessment: incompletePlaybook("OFFICIAL_IDENTITY"),
    });

    expect(result).toMatchObject({
      workMode: "ADVANCE_DISCOVERY",
      allowUnchangedRuntime: true,
      requiresImplementationPath: false,
      retryBudget: null,
      reason: "PLAYBOOK_STAGE_PENDING",
    });
  });

  it("keeps a non-runnable TenFore browser-adapter retry on the detached repair route", () => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedPlatform: "CUSTOM",
      providerFamilyKey: "TENFORE",
      detectedBookingUrl: "https://fox.tenfore.golf/example",
      bookingMetadata: null,
      failureClass: "UNSUPPORTED_FAMILY",
      attemptCount: 1,
      playbookAssessment: incompletePlaybook("BROWSER_ADAPTER_RETRY"),
    });

    expect(result).toMatchObject({
      workMode: "ADVANCE_DISCOVERY",
      allowUnchangedRuntime: true,
      requiresImplementationPath: false,
      reason: "PLAYBOOK_STAGE_PENDING",
      strategy: { action: "REPAIR_PROVIDER_ADAPTER" },
      attemptSignature: { playbookStage: "BROWSER_ADAPTER_RETRY" },
    });
    expect(
      isAssignedDetachedStageProgression({
        remediationDirective: {
          workMode: result.workMode,
          strategyAction: result.strategy.action,
          playbookStage: result.attemptSignature?.playbookStage,
          allowUnchangedRuntime: result.allowUnchangedRuntime,
          requiresImplementationPath: result.requiresImplementationPath,
          retryBudget: result.retryBudget,
        },
        playbookConclusion: "INCOMPLETE",
        nextPlaybookStage: "BROWSER_ADAPTER_RETRY",
        nextPlaybookStageStatus: "PENDING",
        nextPlaybookStageAttemptCount: 0,
      }),
    ).toBe(true);
  });

  it("advances one current discovery stage without calling it a transient retry", () => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedPlatform: "UNKNOWN",
      providerFamilyKey: "SOURCE_MISSING",
      detectedBookingUrl: null,
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "MISSING_SOURCE",
      playbookAssessment: incompletePlaybook("OFFICIAL_HTTP_DISCOVERY"),
    });

    expect(result).toMatchObject({
      workMode: "ADVANCE_DISCOVERY",
      allowUnchangedRuntime: true,
      requiresImplementationPath: false,
      retryBudget: null,
      reason: "PLAYBOOK_STAGE_PENDING",
      attemptSignature: {
        playbookStage: "OFFICIAL_HTTP_DISCOVERY",
      },
    });
    expect(getCourseSupportRemediationDirective(result)).toEqual({
      workMode: "ADVANCE_DISCOVERY",
      strategyAction: "DISCOVER_WITH_HTTP",
      playbookStage: "OFFICIAL_HTTP_DISCOVERY",
    });
  });

  it("advances official identity before requiring implementation for a source-free course", () => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedPlatform: "UNKNOWN",
      providerFamilyKey: "SOURCE_MISSING",
      detectedBookingUrl: null,
      website: null,
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "MISSING_SOURCE",
      playbookAssessment: incompletePlaybook("OFFICIAL_IDENTITY"),
    });

    expect(result).toMatchObject({
      workMode: "ADVANCE_DISCOVERY",
      allowUnchangedRuntime: true,
      requiresImplementationPath: false,
      retryBudget: null,
      reason: "PLAYBOOK_STAGE_PENDING",
      strategy: {
        action: "REPAIR_PROVIDER_ADAPTER",
        reason: "UNSAFE_DISCOVERY_SOURCE",
      },
      attemptSignature: {
        playbookStage: "OFFICIAL_IDENTITY",
      },
    });
    expect(getCourseSupportRemediationDirective(result)).toEqual({
      workMode: "ADVANCE_DISCOVERY",
      strategyAction: "REPAIR_PROVIDER_ADAPTER",
      playbookStage: "OFFICIAL_IDENTITY",
    });
  });

  it.each([1, 4])(
    "keeps a source-free transient failure on discovery after %i provider attempts",
    (attemptCount) => {
      const result = routeCourseSupportRemediation({
        ...runnableCourse,
        detectedPlatform: "UNKNOWN",
        providerFamilyKey: "SOURCE_MISSING",
        detectedBookingUrl: null,
        website: null,
        bookingMetadata: null,
        automationEligibility: "NEEDS_REVIEW",
        failureClass: "NETWORK",
        attemptCount,
        playbookAssessment: incompletePlaybook("OFFICIAL_HTTP_DISCOVERY"),
      });

      expect(result).toMatchObject({
        workMode: "ADVANCE_DISCOVERY",
        allowUnchangedRuntime: true,
        requiresImplementationPath: false,
        retryBudget: null,
        reason: "PLAYBOOK_STAGE_PENDING",
        strategy: {
          action: "REPAIR_PROVIDER_ADAPTER",
          reason: "PROVIDER_ADAPTER_DEFECT",
        },
        attemptSignature: {
          playbookStage: "OFFICIAL_HTTP_DISCOVERY",
        },
      });
      expect(getCourseSupportRemediationDirective(result)).toEqual({
        workMode: "ADVANCE_DISCOVERY",
        strategyAction: "REPAIR_PROVIDER_ADAPTER",
        playbookStage: "OFFICIAL_HTTP_DISCOVERY",
      });
    },
  );

  it("keeps a source-conflict transient failure on the fail-closed implementation route", () => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedPlatform: "UNKNOWN",
      providerFamilyKey: "SOURCE_CONFLICT",
      detectedBookingUrl: null,
      website: null,
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "NETWORK",
      attemptCount: 1,
      playbookAssessment: incompletePlaybook("OFFICIAL_HTTP_DISCOVERY"),
    });

    expect(result).toMatchObject({
      workMode: "IMPLEMENT_REUSABLE_SUPPORT",
      allowUnchangedRuntime: false,
      requiresImplementationPath: true,
      reason: "IMPLEMENTATION_REQUIRED",
    });
  });

  it("does not treat an unknown concrete provider as source-free", () => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedPlatform: "UNKNOWN",
      providerFamilyKey: "booking.vendor.example",
      detectedBookingUrl: null,
      website: null,
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "NETWORK",
      attemptCount: 1,
      playbookAssessment: incompletePlaybook("OFFICIAL_HTTP_DISCOVERY"),
    });

    expect(result).toMatchObject({
      workMode: "IMPLEMENT_REUSABLE_SUPPORT",
      allowUnchangedRuntime: false,
      requiresImplementationPath: true,
      reason: "IMPLEMENTATION_REQUIRED",
    });
  });

  it.each([
    {
      label: "unsafe persisted source",
      website: "javascript:alert(1)",
      failureClass: "MISSING_SOURCE" as const,
      nextStage: "OFFICIAL_IDENTITY" as const,
    },
  ])("keeps $label on the fail-closed implementation route", ({
    website,
    failureClass,
    nextStage,
  }) => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedPlatform: "UNKNOWN",
      providerFamilyKey: "SOURCE_MISSING",
      detectedBookingUrl: null,
      website,
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass,
      playbookAssessment: incompletePlaybook(nextStage),
    });

    expect(result).toMatchObject({
      workMode: "IMPLEMENT_REUSABLE_SUPPORT",
      allowUnchangedRuntime: false,
      requiresImplementationPath: true,
      reason: "IMPLEMENTATION_REQUIRED",
      attemptSignature: { playbookStage: nextStage },
    });
  });

  it.each([
    ["BROWSER_ADAPTER_RETRY", "MISSING_SOURCE"],
    ["BROWSER_ADAPTER_RETRY", "NETWORK"],
    ["LOCAL_READER", "NETWORK"],
    ["INDEPENDENT_CONFIRMATION", "MISSING_SOURCE"],
  ] as const)("finishes source-free %s with %s through the owned verifier", (stage, failureClass) => {
    const course = {
      ...runnableCourse,
      detectedPlatform: "UNKNOWN",
      providerFamilyKey: "SOURCE_MISSING",
      detectedBookingUrl: null,
      website: null,
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass,
      attemptCount: 17,
      playbookAssessment: incompletePlaybook(stage),
    } satisfies CourseSupportRemediationRoutingInput;
    const route = routeCourseSupportRemediation(course);
    expect(route).toMatchObject({
      workMode: "ADVANCE_DISCOVERY",
      allowUnchangedRuntime: true,
      requiresImplementationPath: false,
      retryBudget: null,
      attemptSignature: { playbookStage: stage },
    });
    expect(buildCourseSupportClaimActionPlan({
      route, course, incidentKind: "NEEDS_ADAPTER", incidentProviderFamilyKey: "SOURCE_MISSING",
    })).toMatchObject(stage === "INDEPENDENT_CONFIRMATION"
      ? { primaryAction: "SEARCH_FOR_OFFICIAL_SOURCE", allowedActions: ["SEARCH_FOR_OFFICIAL_SOURCE"] }
      : { primaryAction: "VERIFY_CURRENT_RUNTIME", allowedActions: ["VERIFY_CURRENT_RUNTIME"] });
    if (stage !== "INDEPENDENT_CONFIRMATION") {
      expect(isAssignedDetachedStageProgression({
        remediationDirective: { ...route, strategyAction: route.strategy.action, playbookStage: stage },
        playbookConclusion: "INCOMPLETE", nextPlaybookStage: stage,
        nextPlaybookStageStatus: "PENDING", nextPlaybookStageAttemptCount: 0,
      })).toBe(true);
    }
    const exhausted = routeCourseSupportRemediation({
      ...course, playbookAssessment: { conclusion: "UNRESOLVED_EXHAUSTED", nextStage: null },
    });
    expect(exhausted).toMatchObject({ workMode: "WAIT_FOR_MATERIAL_CHANGE", reason: "PLAYBOOK_EXHAUSTED" });
  });

  it("advances an available local reader instead of repairing a stale platform snapshot", () => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedPlatform: "CUSTOM",
      providerFamilyKey: "CPS",
      detectedBookingUrl:
        "https://public-course.cps.golf/onlineresweb/search-teetime",
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "HTTP_5XX",
      playbookAssessment: incompletePlaybook("LOCAL_READER"),
      priorUnchangedAttempt: {
        workMode: "IMPLEMENT_REUSABLE_SUPPORT",
        strategyAction: "REPAIR_PROVIDER_ADAPTER",
        playbookStage: "LOCAL_READER",
      },
      materialChanges: { providerSnapshotChanged: true },
    });

    expect(result).toMatchObject({
      workMode: "ADVANCE_DISCOVERY",
      allowUnchangedRuntime: true,
      requiresImplementationPath: false,
      reason: "MATERIAL_CHANGE_REOPENED",
      attemptSignature: {
        strategyAction: "DISCOVER_WITH_HTTP",
        playbookStage: "LOCAL_READER",
      },
    });
    expect(isAssignedDetachedStageProgression({
      remediationDirective: {
        ...getCourseSupportRemediationDirective(result),
        allowUnchangedRuntime: result.allowUnchangedRuntime,
        requiresImplementationPath: result.requiresImplementationPath,
        retryBudget: result.retryBudget,
      },
      playbookConclusion: "INCOMPLETE",
      nextPlaybookStage: "LOCAL_READER",
      nextPlaybookStageStatus: "PENDING",
      nextPlaybookStageAttemptCount: 0,
    })).toBe(true);
  });

  it("reuses newly runnable support for a sibling with a stale unsupported failure", () => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      failureClass: "UNSUPPORTED_FAMILY",
      attemptCount: 2,
    });

    expect(result).toMatchObject({
      workMode: "VERIFY_TRANSIENT",
      allowUnchangedRuntime: true,
      requiresImplementationPath: false,
      reason: "EXISTING_SUPPORT_READY",
      strategy: { action: "RUN_TYPED_ADAPTER" },
    });
  });

  it("lets an unknown unsupported family advance discovery before implementation", () => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedPlatform: "CUSTOM",
      providerFamilyKey: "booking.public-course.example",
      detectedBookingUrl: "https://booking.public-course.example/tee-times",
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "UNSUPPORTED_FAMILY",
      playbookAssessment: incompletePlaybook("OFFICIAL_HTTP_DISCOVERY"),
    });

    expect(result).toMatchObject({
      workMode: "ADVANCE_DISCOVERY",
      strategy: {
        action: "DISCOVER_WITH_HTTP",
        reason: "UNKNOWN_PROVIDER_FAMILY",
      },
      allowUnchangedRuntime: true,
      requiresImplementationPath: false,
    });
  });

  it("parks an identical non-transient attempt until a material change occurs", () => {
    const priorUnchangedAttempt = {
      workMode: "ADVANCE_DISCOVERY" as const,
      strategyAction: "DISCOVER_WITH_HTTP" as const,
      playbookStage: "OFFICIAL_HTTP_DISCOVERY" as const,
    };
    const input = {
      ...runnableCourse,
      detectedPlatform: "UNKNOWN",
      providerFamilyKey: "SOURCE_MISSING",
      detectedBookingUrl: null,
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "MISSING_SOURCE" as const,
      playbookAssessment: incompletePlaybook("OFFICIAL_HTTP_DISCOVERY"),
      priorUnchangedAttempt,
    };

    expect(routeCourseSupportRemediation(input)).toMatchObject({
      workMode: "WAIT_FOR_MATERIAL_CHANGE",
      resumeWorkMode: "ADVANCE_DISCOVERY",
      allowUnchangedRuntime: false,
      reason: "UNCHANGED_ATTEMPT_ALREADY_RECORDED",
    });

    expect(
      routeCourseSupportRemediation({
        ...input,
        materialChanges: { providerSnapshotChanged: true },
      }),
    ).toMatchObject({
      workMode: "ADVANCE_DISCOVERY",
      allowUnchangedRuntime: true,
      materialChangeDetected: true,
      reason: "MATERIAL_CHANGE_REOPENED",
    });
  });

  it("allows a different playbook stage after an earlier unchanged discovery attempt", () => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedPlatform: "UNKNOWN",
      providerFamilyKey: "SOURCE_MISSING",
      detectedBookingUrl: null,
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "MISSING_SOURCE",
      discoveryAttempt: "HTTP_INCONCLUSIVE",
      playbookAssessment: incompletePlaybook("RENDERED_BROWSER_DISCOVERY"),
      priorUnchangedAttempt: {
        workMode: "ADVANCE_DISCOVERY",
        strategyAction: "DISCOVER_WITH_HTTP",
        playbookStage: "OFFICIAL_HTTP_DISCOVERY",
      },
    });

    expect(result).toMatchObject({
      workMode: "ADVANCE_DISCOVERY",
      strategy: { action: "DISCOVER_WITH_BROWSER" },
      attemptSignature: { playbookStage: "RENDERED_BROWSER_DISCOVERY" },
    });
  });

  it.each([
    "OFFICIAL_IDENTITY",
    "TYPED_ADAPTER",
    "OFFICIAL_HTTP_DISCOVERY",
    "HTTP_ADAPTER_RETRY",
    "RENDERED_BROWSER_DISCOVERY",
    "BROWSER_ADAPTER_RETRY",
    "LOCAL_READER",
    "INDEPENDENT_CONFIRMATION",
  ] as const)("advances an unsupported public family through %s without a safe contract", (stage) => {
    const course = {
      ...runnableCourse,
      detectedPlatform: "CUSTOM",
      providerFamilyKey: "EZLINKS",
      detectedBookingUrl: "https://public-course.ezlinksgolf.com/",
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "UNSUPPORTED_FAMILY" as const,
      discoveryAttempt: "HTTP_INCONCLUSIVE" as const,
      playbookAssessment: incompletePlaybook(stage),
      providerContractEvidenceAvailable: false,
    };
    const result = routeCourseSupportRemediation(course);

    expect(result).toMatchObject({
      workMode: "ADVANCE_DISCOVERY",
      allowUnchangedRuntime: true,
      requiresImplementationPath: false,
      retryBudget: null,
      reason: "PLAYBOOK_STAGE_PENDING",
      strategy: { action: "REPAIR_PROVIDER_ADAPTER" },
      attemptSignature: {
        workMode: "ADVANCE_DISCOVERY",
        strategyAction: "REPAIR_PROVIDER_ADAPTER",
        playbookStage: stage,
      },
    });
    expect(buildCourseSupportClaimActionPlan({
      route: result,
      incidentKind: "NEEDS_ADAPTER",
      incidentProviderFamilyKey: "EZLINKS",
      course,
    })).toMatchObject({
      primaryAction: "VERIFY_CURRENT_RUNTIME",
      allowedActions: ["VERIFY_CURRENT_RUNTIME"],
    });
    if (stage === "BROWSER_ADAPTER_RETRY" || stage === "LOCAL_READER") {
      expect(isAssignedDetachedStageProgression({
        remediationDirective: {
          workMode: result.workMode,
          strategyAction: result.strategy.action,
          playbookStage: result.attemptSignature?.playbookStage,
          allowUnchangedRuntime: result.allowUnchangedRuntime,
          requiresImplementationPath: result.requiresImplementationPath,
          retryBudget: result.retryBudget,
        },
        playbookConclusion: "INCOMPLETE",
        nextPlaybookStage: stage,
        nextPlaybookStageStatus: "PENDING",
        nextPlaybookStageAttemptCount: 0,
      })).toBe(true);
    }
  });

  it.each([
    "RENDERED_BROWSER_DISCOVERY",
    "BROWSER_ADAPTER_RETRY",
    "INDEPENDENT_CONFIRMATION",
  ] as const)("retains reusable implementation when %s has an actionable contract", (stage) => {
    const course = {
      ...runnableCourse,
      detectedPlatform: "CUSTOM",
      providerFamilyKey: "EZLINKS",
      detectedBookingUrl: "https://public-course.ezlinksgolf.com/",
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "UNSUPPORTED_FAMILY" as const,
      discoveryAttempt: "HTTP_INCONCLUSIVE" as const,
      playbookAssessment: incompletePlaybook(stage),
    };
    const withContract = routeCourseSupportRemediation({
      ...course,
      providerContractEvidenceAvailable: true,
    });
    expect(withContract).toMatchObject({
      workMode: "IMPLEMENT_REUSABLE_SUPPORT",
      allowUnchangedRuntime: false,
      requiresImplementationPath: true,
    });
    expect(buildCourseSupportClaimActionPlan({
      route: withContract,
      incidentKind: "NEEDS_ADAPTER",
      incidentProviderFamilyKey: "EZLINKS",
      course,
    }).allowedActions).toEqual(stage === "INDEPENDENT_CONFIRMATION"
      ? ["IMPLEMENT_REUSABLE_SUPPORT"]
      : ["IMPLEMENT_REUSABLE_SUPPORT", "INSPECT_PROVIDER_CONTRACT"]);
  });

  const renderedCourse = {
    ...runnableCourse,
    detectedPlatform: "CUSTOM",
    providerFamilyKey: "EZLINKS",
    detectedBookingUrl: "https://public-course.ezlinksgolf.com/",
    bookingMetadata: null,
    automationEligibility: "NEEDS_REVIEW",
    discoveryAttempt: "HTTP_INCONCLUSIVE" as const,
    playbookAssessment: incompletePlaybook("RENDERED_BROWSER_DISCOVERY"),
    providerContractEvidenceAvailable: false,
  };

  it.each([
    "RENDERED_BROWSER_DISCOVERY",
    "BROWSER_ADAPTER_RETRY",
  ] as const)(
    "checks the owned booking-page stage before repairing an EZLINKS schema failure at %s",
    (stage) => {
      for (const isPublic of [true, null] as const) {
        const course = {
          ...renderedCourse, isPublic, failureClass: "SCHEMA" as const,
          playbookAssessment: incompletePlaybook(stage),
        };
        const route = routeCourseSupportRemediation(course);
        expect(route).toMatchObject({
          workMode: "ADVANCE_DISCOVERY",
          allowUnchangedRuntime: true,
          requiresImplementationPath: false,
          attemptSignature: { playbookStage: stage },
        });
        expect(buildCourseSupportClaimActionPlan({
          route,
          incidentKind: "NEEDS_ADAPTER",
          incidentProviderFamilyKey: "EZLINKS",
          course,
        })).toMatchObject({
          primaryAction: "VERIFY_CURRENT_RUNTIME",
          allowedActions: ["VERIFY_CURRENT_RUNTIME"],
        });
        if (stage === "BROWSER_ADAPTER_RETRY") {
          const directive = {
            ...getCourseSupportRemediationDirective(route),
            allowUnchangedRuntime: route.allowUnchangedRuntime,
            requiresImplementationPath: route.requiresImplementationPath,
            retryBudget: route.retryBudget,
          };
          expect(isAssignedDetachedStageProgression({
            remediationDirective: directive,
            playbookConclusion: "INCOMPLETE",
            nextPlaybookStage: stage,
            nextPlaybookStageStatus: "PENDING",
            nextPlaybookStageAttemptCount: 0,
          })).toBe(true);
          expect(isAssignedDetachedStageProgression({
            remediationDirective: directive,
            playbookConclusion: "INCOMPLETE",
            nextPlaybookStage: stage,
            nextPlaybookStageStatus: "FAILED_RETRYABLE",
            nextPlaybookStageAttemptCount: 1,
          })).toBe(false);
        }
      }
    },
  );

  const registeredReader = {
    ...renderedCourse,
    detectedBookingUrl: "https://public-course.ezlinksgolf.com/index.html",
    automationReason: "CAPTCHA_OR_QUEUE",
    failureClass: "READER_PARSER_MISSING" as const,
    discoveryAttempt: "NONE" as const,
    playbookAssessment: incompletePlaybook("OFFICIAL_IDENTITY"),
  };

  it.each(["OFFICIAL_IDENTITY", "TYPED_ADAPTER", "LOCAL_READER"] as const)(
    "keeps the exact %s check for a stale missing-parser report on a registered reader",
    (stage) => {
      for (const isPublic of [true, null]) {
        const course = { ...registeredReader, isPublic, playbookAssessment: incompletePlaybook(stage) };
        const route = routeCourseSupportRemediation(course);
        expect(route).toMatchObject({
          workMode: "ADVANCE_DISCOVERY",
          reason: "PLAYBOOK_STAGE_PENDING",
          attemptSignature: { playbookStage: stage },
          strategy: { action: "REPAIR_PROVIDER_ADAPTER" },
        });
        expect(buildCourseSupportClaimActionPlan({
          route, incidentKind: "BLOCKED_TOOLING", incidentProviderFamilyKey: "EZLINKS", course,
        }).allowedActions).toEqual(["VERIFY_CURRENT_RUNTIME"]);
        expect(routeCourseSupportRemediation({
          ...course, priorUnchangedAttempt: route.attemptSignature,
        }).workMode).toBe("WAIT_FOR_MATERIAL_CHANGE");
      }
    },
  );

  it("keeps private identity, unrecognized links, actionable contracts and real defects fenced", () => {
    expect(routeCourseSupportRemediation({ ...registeredReader, isPublic: false }).workMode)
      .toBe("COMPLETE_CLASSIFICATION");
    for (const change of [
      { detectedBookingUrl: "https://public-course.ezlinksgolf.com/booking" },
      { providerContractEvidenceAvailable: true },
      { failureClass: "SCHEMA" as const },
    ]) {
      expect(routeCourseSupportRemediation({ ...registeredReader, ...change }).workMode)
        .toBe("IMPLEMENT_REUSABLE_SUPPORT");
    }
  });

  it.each(["MISSING_METADATA", "UNKNOWN", "READER_PARSER_MISSING"] as const)(
    "checks the rendered booking page before repairing a %s provider adapter",
    (failureClass) => {
      const route = routeCourseSupportRemediation({
        ...renderedCourse, isPublic: null, failureClass,
      });
      expect(route).toMatchObject({
        workMode: "ADVANCE_DISCOVERY",
        attemptSignature: { playbookStage: "RENDERED_BROWSER_DISCOVERY" },
      });
    },
  );

  it.each(["RENDERED_BROWSER_DISCOVERY", "BROWSER_ADAPTER_RETRY"] as const)(
    "keeps explicit private identity out of the owned browser stage at %s", (stage) => {
      const route = routeCourseSupportRemediation({
        ...renderedCourse, isPublic: false, failureClass: "SCHEMA",
        playbookAssessment: incompletePlaybook(stage),
      });
      expect(route).toMatchObject({
        workMode: "COMPLETE_CLASSIFICATION",
        strategy: { action: "FINAL_PRIVATE_OR_INVALID" },
      });
    },
  );

  it.each([
    ["RENDERED_BROWSER_DISCOVERY", null],
    ["RENDERED_BROWSER_DISCOVERY", "http://localhost/tee-times"],
    ["RENDERED_BROWSER_DISCOVERY", "https://user:secret@course.example/"],
    ["BROWSER_ADAPTER_RETRY", null],
    ["BROWSER_ADAPTER_RETRY", "http://localhost/tee-times"],
    ["BROWSER_ADAPTER_RETRY", "https://user:secret@course.example/"],
  ] as const)(
    "keeps a missing or unsafe booking source out of %s: %s",
    (stage, detectedBookingUrl) => {
      const route = routeCourseSupportRemediation({
        ...renderedCourse, isPublic: null, website: null,
        detectedBookingUrl, failureClass: "SCHEMA",
        playbookAssessment: incompletePlaybook(stage),
      });
      expect(route.workMode).not.toBe("ADVANCE_DISCOVERY");
      expect(route.strategy.action).toBe("REPAIR_PROVIDER_ADAPTER");
    },
  );

  it.each([
    ["RENDERED_BROWSER_DISCOVERY", "AUTH", "ACCOUNT_REQUIRED"],
    ["RENDERED_BROWSER_DISCOVERY", "CHALLENGE", "CAPTCHA_OR_QUEUE"],
    ["BROWSER_ADAPTER_RETRY", "AUTH", "ACCOUNT_REQUIRED"],
    ["BROWSER_ADAPTER_RETRY", "CHALLENGE", "CAPTCHA_OR_QUEUE"],
  ] as const)("preserves the observed %s access gate for %s", (stage, failureClass, automationReason) => {
    const route = routeCourseSupportRemediation({
      ...renderedCourse, isPublic: null, failureClass,
      automationEligibility: "BLOCKED", automationReason,
      playbookAssessment: incompletePlaybook(stage),
    });
    expect(route.strategy.action).toBe("VERIFY_TECHNICAL_CONSTRAINT");
    expect(route.workMode).not.toBe("IMPLEMENT_REUSABLE_SUPPORT");
  });

  it.each(["RENDERED_BROWSER_DISCOVERY", "BROWSER_ADAPTER_RETRY"] as const)(
    "keeps a current actionable provider contract on implementation at %s",
    (stage) => {
      const route = routeCourseSupportRemediation({
        ...renderedCourse, isPublic: true, failureClass: "SCHEMA",
        playbookAssessment: incompletePlaybook(stage),
        providerContractEvidenceAvailable: true,
      });
      expect(route).toMatchObject({
        workMode: "IMPLEMENT_REUSABLE_SUPPORT",
        requiresImplementationPath: true,
      });
    },
  );

  it("does not treat a contract marker as actionable while public identity is pending", () => {
    const route = routeCourseSupportRemediation({
      ...renderedCourse, isPublic: null, failureClass: "SCHEMA",
      playbookAssessment: incompletePlaybook("BROWSER_ADAPTER_RETRY"),
      providerContractEvidenceAvailable: true,
    });
    expect(route).toMatchObject({
      workMode: "ADVANCE_DISCOVERY",
      allowUnchangedRuntime: true,
      requiresImplementationPath: false,
    });
  });

  it("keeps a source-free unsupported public family on its bounded rendered stage", () => {
    const course = {
      ...runnableCourse,
      detectedPlatform: "CUSTOM",
      providerFamilyKey: "EZLINKS",
      detectedBookingUrl: null,
      website: null,
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "UNSUPPORTED_FAMILY" as const,
      playbookAssessment: incompletePlaybook("RENDERED_BROWSER_DISCOVERY"),
      providerContractEvidenceAvailable: false,
    };
    const result = routeCourseSupportRemediation(course);

    expect(result).toMatchObject({
      workMode: "ADVANCE_DISCOVERY",
      allowUnchangedRuntime: true,
      requiresImplementationPath: false,
      attemptSignature: { playbookStage: "RENDERED_BROWSER_DISCOVERY" },
    });
    expect(buildCourseSupportClaimActionPlan({
      route: result,
      incidentKind: "NEEDS_ADAPTER",
      incidentProviderFamilyKey: "EZLINKS",
      course,
    })).toMatchObject({
      primaryAction: "VERIFY_CURRENT_RUNTIME",
      allowedActions: ["VERIFY_CURRENT_RUNTIME"],
    });
  });

  it.each([
    "http://localhost/tee-times",
    "https://reader:secret@public-course.example/tee-times",
    "not a URL",
  ])("does not treat an unsafe non-null source as source-free discovery: %s", (detectedBookingUrl) => {
    const course = {
      ...runnableCourse,
      detectedPlatform: "CUSTOM",
      providerFamilyKey: "EZLINKS",
      detectedBookingUrl,
      website: null,
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "UNSUPPORTED_FAMILY" as const,
      playbookAssessment: incompletePlaybook("RENDERED_BROWSER_DISCOVERY"),
      providerContractEvidenceAvailable: false,
    };
    const result = routeCourseSupportRemediation(course);

    expect(result).toMatchObject({
      workMode: "IMPLEMENT_REUSABLE_SUPPORT",
      allowUnchangedRuntime: false,
      requiresImplementationPath: true,
    });
    const plan = buildCourseSupportClaimActionPlan({
      route: result,
      incidentKind: "NEEDS_ADAPTER",
      incidentProviderFamilyKey: "EZLINKS",
      course,
    });
    expect(plan.primaryAction).toBe("IMPLEMENT_REUSABLE_SUPPORT");
    expect(plan.allowedActions).not.toContain("VERIFY_CURRENT_RUNTIME");
  });

  it("keeps a provider-specific browser adapter retry on detached verification without contract evidence", () => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedPlatform: "CUSTOM",
      providerFamilyKey: "booking.public-course.example",
      detectedBookingUrl: "https://booking.public-course.example/tee-times",
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "MISSING_METADATA",
      discoveryAttempt: "HTTP_INCONCLUSIVE",
      playbookAssessment: incompletePlaybook("BROWSER_ADAPTER_RETRY"),
      providerContractEvidenceAvailable: false,
    });

    expect(result).toMatchObject({
      workMode: "ADVANCE_DISCOVERY",
      allowUnchangedRuntime: true,
      requiresImplementationPath: false,
      reason: "PLAYBOOK_STAGE_PENDING",
      strategy: {
        action: "REPAIR_PROVIDER_ADAPTER",
        reason: "MISSING_PROVIDER_METADATA",
        browserAllowed: false,
      },
      attemptSignature: {
        workMode: "ADVANCE_DISCOVERY",
        strategyAction: "REPAIR_PROVIDER_ADAPTER",
        playbookStage: "BROWSER_ADAPTER_RETRY",
      },
    });
    expect(
      isAssignedDetachedStageProgression({
        remediationDirective: {
          workMode: result.workMode,
          strategyAction: result.strategy.action,
          playbookStage: result.attemptSignature?.playbookStage,
          allowUnchangedRuntime: result.allowUnchangedRuntime,
          requiresImplementationPath: result.requiresImplementationPath,
          retryBudget: result.retryBudget,
        },
        playbookConclusion: "INCOMPLETE",
        nextPlaybookStage: "BROWSER_ADAPTER_RETRY",
        nextPlaybookStageStatus: "PENDING",
        nextPlaybookStageAttemptCount: 0,
      }),
    ).toBe(true);

    expect(
      routeCourseSupportRemediation({
        ...runnableCourse,
        detectedPlatform: "CUSTOM",
        providerFamilyKey: "booking.public-course.example",
        detectedBookingUrl:
          "https://booking.public-course.example/tee-times",
        bookingMetadata: null,
        automationEligibility: "NEEDS_REVIEW",
        failureClass: "MISSING_METADATA",
        discoveryAttempt: "HTTP_INCONCLUSIVE",
        playbookAssessment: incompletePlaybook("BROWSER_ADAPTER_RETRY"),
        priorUnchangedAttempt: result.attemptSignature,
      }),
    ).toMatchObject({
      workMode: "WAIT_FOR_MATERIAL_CHANGE",
      resumeWorkMode: "ADVANCE_DISCOVERY",
      strategy: { action: "REPAIR_PROVIDER_ADAPTER" },
      attemptSignature: {
        strategyAction: "REPAIR_PROVIDER_ADAPTER",
        playbookStage: "BROWSER_ADAPTER_RETRY",
      },
      reason: "UNCHANGED_ATTEMPT_ALREADY_RECORDED",
    });
  });

  it("promotes public stable provider-contract evidence to reusable implementation", () => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedPlatform: "FOREUP",
      providerFamilyKey: "FOREUP",
      detectedBookingUrl:
        "https://www.foreupsoftware.com/index.php/booking/12345",
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "MISSING_METADATA",
      discoveryAttempt: "HTTP_INCONCLUSIVE",
      playbookAssessment: incompletePlaybook("BROWSER_ADAPTER_RETRY"),
      providerContractEvidenceAvailable: true,
    });

    expect(result).toMatchObject({
      workMode: "IMPLEMENT_REUSABLE_SUPPORT",
      allowUnchangedRuntime: false,
      requiresImplementationPath: true,
      reason: "IMPLEMENTATION_REQUIRED",
      strategy: {
        action: "REPAIR_PROVIDER_ADAPTER",
        providerFamilyKey: "FOREUP",
        browserAllowed: false,
      },
      attemptSignature: {
        workMode: "IMPLEMENT_REUSABLE_SUPPORT",
        strategyAction: "REPAIR_PROVIDER_ADAPTER",
        playbookStage: "BROWSER_ADAPTER_RETRY",
      },
    });
  });

  it.each([
    {
      label: "private identity",
      overrides: {
        isPublic: false,
        now: new Date("2026-01-01T00:00:00.000Z"),
        intelligenceVerifiedAt: "2024-01-01T00:00:00.000Z",
        intelligenceReviewAt: "2025-01-01T00:00:00.000Z",
        intelligenceConfidence: 0.9,
      },
      expectedProviderFamilyKey: "FOREUP",
    },
    {
      label: "source-missing family",
      overrides: {
        detectedPlatform: "UNKNOWN",
        providerFamilyKey: "SOURCE_MISSING",
        detectedBookingUrl: null,
        website: "https://official-course/",
        failureClass: "MISSING_SOURCE",
      },
      expectedProviderFamilyKey: "SOURCE_MISSING",
    },
    {
      label: "source-conflict family",
      overrides: {
        detectedPlatform: "FOREUP",
        providerFamilyKey: "SOURCE_CONFLICT",
        detectedBookingUrl: "https://booking.teeitup.com/tee-times",
        website: null,
      },
      expectedProviderFamilyKey: "SOURCE_CONFLICT",
    },
  ])(
    "does not promote provider-contract evidence for a $label",
    ({ overrides, expectedProviderFamilyKey }) => {
      const result = routeCourseSupportRemediation({
        ...runnableCourse,
        detectedPlatform: "FOREUP",
        providerFamilyKey: "FOREUP",
        detectedBookingUrl:
          "https://www.foreupsoftware.com/index.php/booking/12345",
        bookingMetadata: null,
        automationEligibility: "NEEDS_REVIEW",
        failureClass: "MISSING_METADATA",
        discoveryAttempt: "HTTP_INCONCLUSIVE",
        playbookAssessment: incompletePlaybook("BROWSER_ADAPTER_RETRY"),
        providerContractEvidenceAvailable: true,
        ...overrides,
      });

      expect(result).toMatchObject({
        workMode: "ADVANCE_DISCOVERY",
        allowUnchangedRuntime: true,
        requiresImplementationPath: false,
        strategy: {
          action: "REPAIR_PROVIDER_ADAPTER",
          providerFamilyKey: expectedProviderFamilyKey,
          browserAllowed: false,
        },
        attemptSignature: {
          workMode: "ADVANCE_DISCOVERY",
          strategyAction: "REPAIR_PROVIDER_ADAPTER",
          playbookStage: "BROWSER_ADAPTER_RETRY",
        },
      });
    },
  );

  it("parks an exhausted unresolved playbook and reopens it only for material change", () => {
    const input = {
      ...runnableCourse,
      failureClass: "MISSING_METADATA" as const,
      playbookAssessment: {
        conclusion: "UNRESOLVED_EXHAUSTED" as const,
        nextStage: null,
      },
    };

    expect(routeCourseSupportRemediation(input)).toMatchObject({
      workMode: "WAIT_FOR_MATERIAL_CHANGE",
      allowUnchangedRuntime: false,
      reason: "PLAYBOOK_EXHAUSTED",
    });
    expect(
      routeCourseSupportRemediation({
        ...input,
        materialChanges: { operatorRequested: true },
      }),
    ).toMatchObject({
      workMode: "VERIFY_TRANSIENT",
      reason: "MATERIAL_CHANGE_REOPENED",
    });
  });

  it.each(["MISSING_SOURCE", "MISSING_METADATA"] as const)("hands an exhausted public %s discovery ladder to reusable support implementation", (failureClass) => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedBookingUrl:
        "https://foreupsoftware.com/index.php/booking/12345#/teetimes",
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass,
      providerContractEvidenceAvailable: true,
      playbookAssessment: {
        conclusion: "UNRESOLVED_EXHAUSTED",
        nextStage: null,
      },
    });

    expect(result).toMatchObject({
      workMode: "IMPLEMENT_REUSABLE_SUPPORT",
      allowUnchangedRuntime: false,
      requiresImplementationPath: true,
      reason: "EXHAUSTED_DISCOVERY_IMPLEMENTATION_HANDOFF",
      attemptSignature: {
        workMode: "IMPLEMENT_REUSABLE_SUPPORT",
        playbookStage: null,
      },
    });
  });

  it.each(["MISSING_SOURCE", "MISSING_METADATA", "UNSUPPORTED_FAMILY"] as const)("keeps the bounded exhausted public %s implementation handoff available without a preexisting contract marker", (failureClass) => {
    const course = {
      ...runnableCourse,
      detectedBookingUrl:
        "https://foreupsoftware.com/index.php/booking/12345#/teetimes",
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass,
      providerContractEvidenceAvailable: false,
      playbookAssessment: {
        conclusion: "UNRESOLVED_EXHAUSTED",
        nextStage: null,
      },
    } as const;
    const result = routeCourseSupportRemediation(course);

    expect(result).toMatchObject({
      workMode: "IMPLEMENT_REUSABLE_SUPPORT",
      allowUnchangedRuntime: false,
      requiresImplementationPath: true,
      reason: "EXHAUSTED_DISCOVERY_IMPLEMENTATION_HANDOFF",
      attemptSignature: {
        workMode: "IMPLEMENT_REUSABLE_SUPPORT",
        playbookStage: null,
      },
    });
    expect(buildCourseSupportClaimActionPlan({
      route: result,
      incidentKind: "NEEDS_ADAPTER",
      incidentProviderFamilyKey: "FOREUP",
      course,
    }).allowedActions).toEqual([
      "IMPLEMENT_REUSABLE_SUPPORT",
      "INSPECT_PROVIDER_CONTRACT",
    ]);
  });

  it("does not assign an exhausted source-free unsupported family to implementation", () => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedPlatform: "CUSTOM",
      providerFamilyKey: "EZLINKS",
      website: null,
      detectedBookingUrl: null,
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "UNSUPPORTED_FAMILY",
      providerContractEvidenceAvailable: false,
      playbookAssessment: {
        conclusion: "UNRESOLVED_EXHAUSTED",
        nextStage: null,
      },
    });

    expect(result).toMatchObject({
      workMode: "WAIT_FOR_MATERIAL_CHANGE",
      reason: "PLAYBOOK_EXHAUSTED",
      requiresImplementationPath: false,
    });
  });

  it("keeps the exhausted public EZLinks handoff one-shot without a contract marker", () => {
    const course = {
      ...runnableCourse,
      detectedPlatform: "CUSTOM",
      providerFamilyKey: "EZLINKS",
      detectedBookingUrl: "https://public-course.ezlinksgolf.com/",
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "UNSUPPORTED_FAMILY" as const,
      providerContractEvidenceAvailable: false,
      playbookAssessment: {
        conclusion: "UNRESOLVED_EXHAUSTED" as const,
        nextStage: null,
      },
    };
    const first = routeCourseSupportRemediation(course);

    expect(first).toMatchObject({
      workMode: "IMPLEMENT_REUSABLE_SUPPORT",
      strategy: { action: "REPAIR_PROVIDER_ADAPTER" },
      reason: "EXHAUSTED_DISCOVERY_IMPLEMENTATION_HANDOFF",
      allowUnchangedRuntime: false,
      requiresImplementationPath: true,
      attemptSignature: { playbookStage: null },
    });
    expect(buildCourseSupportClaimActionPlan({
      route: first,
      incidentKind: "NEEDS_ADAPTER",
      incidentProviderFamilyKey: "EZLINKS",
      course,
    }).allowedActions).toEqual([
      "IMPLEMENT_REUSABLE_SUPPORT",
      "INSPECT_PROVIDER_CONTRACT",
    ]);

    expect(routeCourseSupportRemediation({
      ...course,
      priorUnchangedAttempt: first.attemptSignature,
    })).toMatchObject({
      workMode: "WAIT_FOR_MATERIAL_CHANGE",
      reason: "UNCHANGED_ATTEMPT_ALREADY_RECORDED",
      resumeWorkMode: "IMPLEMENT_REUSABLE_SUPPORT",
      attemptSignature: first.attemptSignature,
    });
  });

  it.each([
    { label: "stale private", isPublic: false },
    { label: "unknown public status", isPublic: null },
  ])("does not assign an exhausted $label course to implementation from a safe URL alone", ({ isPublic }) => {
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      isPublic,
      detectedPlatform: "CUSTOM",
      providerFamilyKey: "EZLINKS",
      detectedBookingUrl: "https://public-course.ezlinksgolf.com/",
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "UNSUPPORTED_FAMILY",
      discoveryAttempt: "HTTP_INCONCLUSIVE",
      now: new Date("2026-01-01T00:00:00.000Z"),
      intelligenceVerifiedAt: "2024-01-01T00:00:00.000Z",
      intelligenceReviewAt: "2025-01-01T00:00:00.000Z",
      intelligenceConfidence: 0.9,
      providerContractEvidenceAvailable: false,
      playbookAssessment: {
        conclusion: "UNRESOLVED_EXHAUSTED",
        nextStage: null,
      },
    });

    expect(result).toMatchObject({
      workMode: "WAIT_FOR_MATERIAL_CHANGE",
      reason: "PLAYBOOK_EXHAUSTED",
      requiresImplementationPath: false,
    });
  });

  it("does not assign the same exhausted implementation handoff twice without material change", () => {
    const priorUnchangedAttempt = {
      workMode: "IMPLEMENT_REUSABLE_SUPPORT" as const,
      strategyAction: "DISCOVER_WITH_HTTP" as const,
      playbookStage: null,
    };
    const result = routeCourseSupportRemediation({
      ...runnableCourse,
      detectedBookingUrl:
        "https://foreupsoftware.com/index.php/booking/12345#/teetimes",
      bookingMetadata: null,
      automationEligibility: "NEEDS_REVIEW",
      failureClass: "MISSING_METADATA",
      providerContractEvidenceAvailable: true,
      priorUnchangedAttempt,
      playbookAssessment: {
        conclusion: "UNRESOLVED_EXHAUSTED",
        nextStage: null,
      },
    });

    expect(result).toMatchObject({
      workMode: "WAIT_FOR_MATERIAL_CHANGE",
      resumeWorkMode: "IMPLEMENT_REUSABLE_SUPPORT",
      allowUnchangedRuntime: false,
      requiresImplementationPath: false,
      reason: "UNCHANGED_ATTEMPT_ALREADY_RECORDED",
      attemptSignature: priorUnchangedAttempt,
    });
  });

  it.each(["FACTUAL_FINAL", "TECHNICAL_FINAL", "MONITORING_RESTORED"] as const)(
    "completes a terminal %s playbook instead of retrying it",
    (conclusion) => {
      expect(
        routeCourseSupportRemediation({
          ...runnableCourse,
          failureClass: "SCHEMA",
          playbookAssessment: { conclusion, nextStage: null },
        }),
      ).toMatchObject({
        workMode: "COMPLETE_CLASSIFICATION",
        allowUnchangedRuntime: true,
        requiresImplementationPath: false,
        reason: "CLASSIFICATION_READY",
      });
    },
  );

  it("does not repeat an unchanged implementation attempt", () => {
    const input = {
      ...runnableCourse,
      failureClass: "SCHEMA" as const,
      priorUnchangedAttempt: {
        workMode: "IMPLEMENT_REUSABLE_SUPPORT" as const,
        strategyAction: "REPAIR_PROVIDER_ADAPTER" as const,
        playbookStage: "TYPED_ADAPTER" as const,
      },
    };
    expect(routeCourseSupportRemediation(input)).toMatchObject({
      workMode: "WAIT_FOR_MATERIAL_CHANGE",
      resumeWorkMode: "IMPLEMENT_REUSABLE_SUPPORT",
      reason: "UNCHANGED_ATTEMPT_ALREADY_RECORDED",
    });
    expect(
      routeCourseSupportRemediation({
        ...input,
        materialChanges: { relevantRuntimeChanged: true },
      }),
    ).toMatchObject({
      workMode: "IMPLEMENT_REUSABLE_SUPPORT",
      reason: "MATERIAL_CHANGE_REOPENED",
    });
  });

  it("classifies transient and structural failure sets without overlap", () => {
    expect(isTransientCourseSupportFailure("NETWORK")).toBe(true);
    expect(isStructuralCourseSupportFailure("NETWORK")).toBe(false);
    expect(isStructuralCourseSupportFailure("UNSUPPORTED_FAMILY")).toBe(true);
    expect(isTransientCourseSupportFailure("UNSUPPORTED_FAMILY")).toBe(false);
  });

  it("rejects invalid attempt and retry budgets", () => {
    expect(() =>
      routeCourseSupportRemediation({ ...runnableCourse, attemptCount: -1 }),
    ).toThrow("attemptCount must be a nonnegative integer");
    expect(() =>
      routeCourseSupportRemediation({
        ...runnableCourse,
        transientRetryBudget: 0,
      }),
    ).toThrow("transientRetryBudget must be a positive integer");
  });
});
