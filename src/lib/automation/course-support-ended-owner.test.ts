import { describe, expect, it } from "vitest";
import { endedOwnerSchema, matchesEndedOwner } from "./course-support-ended-owner";
import { appendCourseSupportLineage, createCourseSupportLineage, readCourseSupportLineage } from "./course-support-lineage";

const owner="11111111-1111-4111-8111-111111111111";
const other="44444444-4444-4444-8444-444444444444";
const base="a".repeat(40),runtime="b".repeat(40);
const recovered=new Date("2026-12-28T12:05:10.250Z");
const expires=new Date("2026-12-28T12:20:10.250Z");
const now=new Date("2026-12-28T12:30:00.000Z");
function fixture() {
  const initial={ownershipLineageV1:createCourseSupportLineage("original-run",owner,new Date("2026-12-28T12:00:00.000Z"))};
  const lineage=readCourseSupportLineage(appendCourseSupportLineage(initial,{
    kind:"RECOVERY_TRANSFER",actorThreadId:owner,ownerThreadId:owner,previousOwnerThreadId:owner,
  },recovered))!;
  const proof={kind:"ENDED_IDLE_RECOVERY" as const,
    assignmentRef:"course-assignment-55555555-5555-4555-8555-555555555555",owner,batch:"batch-reference",base,runtime,
    expires:expires.toISOString(),priorTurn:"22222222-2222-4222-8222-222222222222",
    turn:"33333333-3333-4333-8333-333333333333",prepared:"2026-12-28T12:05:09.000Z",
    completed:Math.floor(Date.parse("2026-12-28T12:05:11.000Z")/1000),
    observed:Date.parse("2026-12-28T12:25:00.000Z")};
  const fence={settled:true,probeCount:0,teeSearchCount:0,preferenceCount:0,batchSearchCount:0,
    reasons:[] as unknown[],memberships:[] as unknown[],deletedSearchRefs:[] as unknown[],
    probeEvidenceBySearch:[] as unknown[],probeEvidenceRefs:[] as unknown[],
    providerExecutionAttemptCourseRefs:[] as unknown[],searchExecutionMayHaveStartedCourseRefs:[] as unknown[]};
  const summary={dispatchAssignmentRef:proof.assignmentRef,ownershipLineageV1:lineage,
    backgroundRecoveryRunV1:{schemaVersion:1,recoveredAt:recovered.toISOString(),ownerThreadId:owner},
    remediation:{workMode:"IMPLEMENT_REUSABLE_SUPPORT"},searchExecutionFence:fence};
  const batch:Parameters<typeof matchesEndedOwner>[0]={ownerThreadId:owner,ownerAutomationRunId:"original-run",baseSha:base,
    revision:1,reference:proof.batch,heartbeatAt:new Date(recovered),leaseExpiresAt:new Date(expires),summary};
  return {batch,proof,summary,lineage,fence};
}

describe("same-owner ended idle recovery evidence",()=>{
  it("matches one idle same-owner continuation after its original lease ends without mutating evidence",()=>{
    const f=fixture(),before=structuredClone(f);
    const proof=JSON.parse(JSON.stringify(f.proof));
    expect(endedOwnerSchema.parse(proof)).toEqual(f.proof);
    expect(matchesEndedOwner(f.batch,proof,runtime,now)).toBe(true);
    expect(matchesEndedOwner(f.batch,proof,runtime,now)).toBe(true);
    expect(f).toEqual(before);
  });

  it("allows absent or explicit null release/recheck provenance, with no invented activity",()=>{
    const f=fixture();
    f.batch.summary={...f.summary,releaseProvenance:null,recheckDispatch:null};
    expect(matchesEndedOwner(f.batch,f.proof,runtime,now)).toBe(true);
  });

  it.each([
    null,[],{}, {kind:"OTHER"},{owner:"not-a-native-owner"},{owner:other},
    {assignmentRef:"wrong-assignment"},{assignmentRef:"course-assignment-"+"x".repeat(36)},
    {batch:"another-batch"},{base:"c".repeat(40)},{runtime:"c".repeat(40)},
    {base:"pending"},{runtime:runtime.toUpperCase()},{expires:"not-a-date"},
    {priorTurn:"invalid"},{turn:"invalid"},{completed:0},{completed:1.5},{observed:0},
    {prepared:"invalid"},{extra:"unexpected"},
  ])("rejects absent, malformed or differently bound proof: %j",patch=>{
    const f=fixture();
    const proof=patch===null || Array.isArray(patch) || Object.keys(patch).length===0 ? patch : {...f.proof,...patch};
    expect(matchesEndedOwner(f.batch,proof,runtime,now)).toBe(false);
  });

  it.each(["owner","run","base","head","reference","revision-zero","revision-two","heartbeat","expiry","same-turn"])(
    "rejects a changed %s binding",scenario=>{
      const f=fixture();let head=runtime;
      if(scenario==="owner")f.batch.ownerThreadId=other;
      if(scenario==="run")f.batch.ownerAutomationRunId="different-run";
      if(scenario==="base")f.batch.baseSha="c".repeat(40);
      if(scenario==="head")head="c".repeat(40);
      if(scenario==="reference")f.batch.reference="other-batch";
      if(scenario==="revision-zero")f.batch.revision=0;
      if(scenario==="revision-two")f.batch.revision=2;
      if(scenario==="heartbeat")f.batch.heartbeatAt=new Date(+recovered+1);
      if(scenario==="expiry")f.batch.leaseExpiresAt=new Date(+expires+1);
      if(scenario==="same-turn")f.proof.turn=f.proof.priorTurn;
      expect(matchesEndedOwner(f.batch,f.proof,head,now)).toBe(false);
    },
  );

  it.each(["probeCount","teeSearchCount","preferenceCount","batchSearchCount"] as const)(
    "rejects evidence that acquired work in %s",key=>{
      const f=fixture();f.fence[key]=1;
      expect(matchesEndedOwner(f.batch,f.proof,runtime,now)).toBe(false);
    },
  );
  it.each(["reasons","memberships","deletedSearchRefs","probeEvidenceBySearch","probeEvidenceRefs",
    "providerExecutionAttemptCourseRefs","searchExecutionMayHaveStartedCourseRefs"] as const)(
    "rejects any retained execution or ambiguity in %s",key=>{
      const f=fixture();f.fence[key].push("existing-evidence");
      expect(matchesEndedOwner(f.batch,f.proof,runtime,now)).toBe(false);
    },
  );

  it.each(["unsettled","missing-fence","wrong-mode","wrong-assignment","wrong-recovery-owner","recovery-time",
    "release","recheck"])("rejects %s summary evidence",scenario=>{
    const f=fixture();
    if(scenario==="unsettled")f.fence.settled=false;
    if(scenario==="missing-fence")f.batch.summary={...f.summary,searchExecutionFence:undefined};
    if(scenario==="wrong-mode")f.summary.remediation.workMode="REUSE_ONLY";
    if(scenario==="wrong-assignment")f.summary.dispatchAssignmentRef="course-assignment-66666666-6666-4666-8666-666666666666";
    if(scenario==="wrong-recovery-owner")f.summary.backgroundRecoveryRunV1.ownerThreadId=other;
    if(scenario==="recovery-time")f.summary.backgroundRecoveryRunV1.recoveredAt=new Date(+recovered+1).toISOString();
    if(scenario==="release")f.batch.summary={...f.summary,releaseProvenance:{releaseSha:runtime}};
    if(scenario==="recheck")f.batch.summary={...f.summary,recheckDispatch:{queuedCount:0}};
    expect(matchesEndedOwner(f.batch,f.proof,runtime,now)).toBe(false);
  });

  it.each(["missing","legacy","incomplete","run","claim-owner","claim-actor","transfer-owner","transfer-actor",
    "previous-owner","one-event","extra-event","wrong-kind","wrong-sequence","reversed-time"])(
    "requires exact complete claim/transfer lineage: %s",scenario=>{
      const f=fixture();
      if(scenario==="missing")f.batch.summary={...f.summary,ownershipLineageV1:undefined};
      if(scenario==="legacy")f.lineage.completeness="LEGACY_INCOMPLETE";
      if(scenario==="incomplete"){f.lineage.completeness="INVALID_EVENT_INCOMPLETE";f.lineage.omittedEventCount=1;}
      if(scenario==="run")f.lineage.originalAutomationRunId="unrelated-run";
      if(scenario==="claim-owner")f.lineage.events[0].ownerThreadId=other;
      if(scenario==="claim-actor")f.lineage.events[0].actorThreadId=other;
      if(scenario==="transfer-owner")f.lineage.events[1].ownerThreadId=other;
      if(scenario==="transfer-actor")f.lineage.events[1].actorThreadId=other;
      if(scenario==="previous-owner")f.lineage.events[1].previousOwnerThreadId=other;
      if(scenario==="one-event")f.lineage.events.pop();
      if(scenario==="extra-event")f.batch.summary=appendCourseSupportLineage(f.summary,{
        kind:"RECOVERY_TRANSFER",actorThreadId:owner,ownerThreadId:owner,previousOwnerThreadId:owner,
      },new Date(+recovered+1));
      if(scenario==="wrong-kind")f.batch.summary=appendCourseSupportLineage({
        ...f.summary,ownershipLineageV1:createCourseSupportLineage("original-run",owner,new Date("2026-12-28T12:00:00Z")),
      },{kind:"RECOVERY_FENCE_ADOPTION",actorThreadId:owner,ownerThreadId:owner},recovered);
      if(scenario==="wrong-sequence")f.lineage.events[1].sequence=3;
      if(scenario==="reversed-time")f.lineage.events[1].observedAt="2026-12-28T11:59:00.000Z";
      expect(matchesEndedOwner(f.batch,f.proof,runtime,now)).toBe(false);
    },
  );

  it("accepts exact expiry observation and whole-second native completion precision",()=>{
    const f=fixture();
    f.proof.observed=+expires;
    f.proof.completed=Math.floor(+recovered/1000);
    f.proof.prepared=recovered.toISOString();
    expect(matchesEndedOwner(f.batch,f.proof,runtime,now)).toBe(true);
  });

  it("expires observation freshness exactly at sixteen minutes",()=>{
    const f=fixture();
    expect(matchesEndedOwner(f.batch,f.proof,runtime,new Date(f.proof.observed+16*60_000-1))).toBe(true);
    expect(matchesEndedOwner(f.batch,f.proof,runtime,new Date(f.proof.observed+16*60_000))).toBe(false);
  });

  it.each(["prepared-after-recovery","recovery-at-expiry","completion-before-recovery","observed-before-completion",
    "observed-before-expiry","future-observation","invalid-now","missing-heartbeat","invalid-heartbeat","invalid-expiry"])(
    "fails closed on inconsistent timing: %s",scenario=>{
      const f=fixture();let at=now;
      if(scenario==="prepared-after-recovery")f.proof.prepared=new Date(+recovered+1).toISOString();
      if(scenario==="recovery-at-expiry"){
        f.summary.backgroundRecoveryRunV1.recoveredAt=expires.toISOString();
        f.lineage.events[1].observedAt=expires.toISOString();f.batch.heartbeatAt=expires;
        f.proof.completed=Math.floor(+expires/1000);
      }
      if(scenario==="completion-before-recovery")f.proof.completed=Math.floor(+recovered/1000)-1;
      if(scenario==="observed-before-completion")f.proof.completed=Math.floor(f.proof.observed/1000)+1;
      if(scenario==="observed-before-expiry")f.proof.observed=+expires-1;
      if(scenario==="future-observation")f.proof.observed=+now+1;
      if(scenario==="invalid-now")at=new Date(NaN);
      if(scenario==="missing-heartbeat")f.batch.heartbeatAt=undefined;
      if(scenario==="invalid-heartbeat")f.batch.heartbeatAt=new Date(NaN);
      if(scenario==="invalid-expiry")f.batch.leaseExpiresAt=new Date(NaN);
      expect(matchesEndedOwner(f.batch,f.proof,runtime,at)).toBe(false);
    },
  );
});
