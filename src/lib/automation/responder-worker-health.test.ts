import { describe, expect, it, vi } from "vitest";
import { assessWorkerHealth, workerRecoveryGraceMs } from "./responder-worker-health";

const checked=Date.parse("2026-12-28T12:00:00Z"),minute=60_000;
const input={outdoor:["original-outdoor"],simulators:["original-simulator"],checked,previousChecked:checked-10*minute};
const date=(offset:number)=>new Date(checked+offset);
const iso=(offset:number)=>date(offset).toISOString();
function database() {
  const batches=vi.fn().mockResolvedValue([]),runs=vi.fn().mockResolvedValue([]);
  const offerings=vi.fn().mockResolvedValue([{id:"original-simulator",courseId:"simulator-parent"}]);
  const operator=vi.fn().mockResolvedValue(null);
  const write=vi.fn(()=>{throw Error("Observer must not write");});
  const db={courseSupportBatch:{findMany:batches,update:write},automationRun:{findMany:runs,create:write},
    courseOffering:{findMany:offerings,update:write},courseMonitoringEvent:{findFirst:operator,create:write},
    $transaction:write};
  return {db:db as unknown as Parameters<typeof assessWorkerHealth>[0],batches,runs,offerings,operator,write};
}
function batch() {
  return {id:"batch",status:"CLAIMED",completedAt:null,ownerThreadId:"child",baseSha:"a".repeat(40),
    releaseSha:null as string|null,deployedAt:null as Date|null,leaseExpiresAt:date(-minute),heartbeatAt:date(-2*minute),
    summary:null as unknown,verificationRuntimeHold:null as unknown,
    incidents:[{courseId:"shore-acres-outside-cohort",incidentId:"incident",cycle:3}]};
}
function dispatch(state="RESERVED") {
  return {id:"dispatch",status:"RUNNING",completedAt:null,audit:{schemaVersion:1,assignmentRef:"assignment",state,
    reservedAt:iso(-5*minute),expiresAt:iso(5*minute),childThreadId:null as string|null,
    target:{courseId:"detached-outside-cohort"}}};
}
function heldBatch() {
  return {...batch(),status:"VERIFYING",releaseSha:"b".repeat(40),deployedAt:date(-60*minute),
    leaseExpiresAt:date(-40*minute),heartbeatAt:date(-41*minute),summary:{plannedPaths:["src/lib/adapters/example.ts"]},
    verificationRuntimeHold:{version:1,reasonCode:"MANAGED_RUNTIME_CHECKOUT_MISSING",phase:"VALIDATE_MANAGED_CHECKOUT",
      runtimeVersion:"b".repeat(40),releaseSha:"b".repeat(40),ownerThreadId:"child",incidentId:"incident",cycle:3,
      originalJobId:"original-job",sourceFingerprint:"c".repeat(64),observedAt:iso(-45*minute),heldAt:iso(-40*minute)}};
}

describe("read-only responder worker health",()=>{
  it("observes global active owners while keeping operator provenance scoped to the original 35",async()=>{
    const {db,batches,runs,operator,write}=database();
    expect(await assessWorkerHealth(db,input)).toEqual({overdue:0,intervention:false});
    expect(batches.mock.calls[0][0].where).toEqual({status:{in:["CLAIMED","IMPLEMENTING","VERIFYING"]},completedAt:null});
    expect(runs.mock.calls[0][0].where).toEqual({promptVersion:"course-support-course-dispatch-v1",status:"RUNNING",completedAt:null});
    expect(batches.mock.calls[0][0].take).toBe(101);
    expect(runs.mock.calls[0][0].take).toBe(101);
    expect(operator.mock.calls[0][0].where).toEqual({courseId:{in:["original-outdoor","simulator-parent"]},
      occurredAt:{gt:new Date(input.previousChecked),lte:new Date(checked)},
      OR:[{operatorActorId:{not:null}},{source:{in:["OPERATOR_DASHBOARD","OPERATOR_CLI"]}}]});
    expect(write).not.toHaveBeenCalled();
  });

  it.each(["CLAIMED","IMPLEMENTING","VERIFYING"])("counts a lingering expired %s batch even when its consumed dispatch is already terminal",async status=>{
    const {db,batches,runs}=database();
    batches.mockResolvedValue([{...batch(),status,leaseExpiresAt:date(-workerRecoveryGraceMs-1)}]);
    // A completed consumed dispatch never needs its historical audit parsed.
    runs.mockResolvedValue([{id:"old-consumed",status:"COMPLETED",completedAt:date(-60*minute),audit:{old:"unknown"}}]);
    expect(await assessWorkerHealth(db,input)).toMatchObject({overdue:1});
  });

  it.each([-minute,-workerRecoveryGraceMs,5*minute])("allows scheduled recovery while the batch lease offset is %i",async offset=>{
    const {db,batches}=database();
    batches.mockResolvedValue([{...batch(),leaseExpiresAt:date(offset)}]);
    expect(await assessWorkerHealth(db,input)).toMatchObject({overdue:0});
  });

  it.each(["RESERVED","STARTING","BOUND"])("finds a %s handoff that exceeded its own deadline and recovery grace",async state=>{
    const {db,runs}=database();
    const run=dispatch(state);
    Object.assign(run.audit,{reservedAt:iso(-40*minute),expiresAt:iso(-30*minute),
      ...(state!=="RESERVED"?{launchStartedAt:iso(-39*minute)}:{}),
      ...(state==="BOUND"?{boundAt:iso(-38*minute),childThreadId:"child"}:{})});
    runs.mockResolvedValue([run]);
    expect(await assessWorkerHealth(db,input)).toMatchObject({overdue:1});
  });

  it("gives a bound child its bounded startup deadline and the next normal recovery tick",async()=>{
    const {db,runs}=database();
    const run=dispatch("BOUND");
    Object.assign(run.audit,{reservedAt:iso(-32*minute),expiresAt:iso(-22*minute),
      launchStartedAt:iso(-32*minute),boundAt:iso(-31*minute),childThreadId:"child"});
    runs.mockResolvedValue([run]);
    expect(await assessWorkerHealth(db,input)).toMatchObject({overdue:0});
    expect(await assessWorkerHealth(db,{...input,checked:checked+1})).toMatchObject({overdue:1});
  });

  it("checks the actual lease on a consumed simulator assignment",async()=>{
    const {db,runs}=database();
    const run={...dispatch("CONSUMED"),audit:{...dispatch("CONSUMED").audit,
      reservedAt:iso(-40*minute),expiresAt:iso(-30*minute),childThreadId:"child",
      target:{courseId:"simulator-course-outside-cohort",mode:"SIMULATOR",offeringId:"other-rental"},
      simulatorClaim:{token:"owned",claimedAt:iso(-35*minute),leaseExpiresAt:iso(-20*minute)}}};
    runs.mockResolvedValue([run]);
    expect(await assessWorkerHealth(db,input)).toMatchObject({overdue:1});
    run.audit.simulatorClaim.leaseExpiresAt=iso(5*minute);
    expect(await assessWorkerHealth(db,input)).toMatchObject({overdue:0});
  });

  it("deduplicates multiple lingering owners for the same blocked course",async()=>{
    const {db,batches,runs}=database();
    batches.mockResolvedValue([{...batch(),leaseExpiresAt:date(-40*minute)}]);
    const run=dispatch();
    Object.assign(run.audit,{reservedAt:iso(-40*minute),expiresAt:iso(-30*minute),target:{courseId:"shore-acres-outside-cohort"}});
    runs.mockResolvedValue([run]);
    expect(await assessWorkerHealth(db,input)).toMatchObject({overdue:1});
  });

  it("separates unrelated outdoor batches only after checking every simulator parent and dispatch",async()=>{
    const {db,batches,runs,write}=database();
    const late={...batch(),status:"IMPLEMENTING",leaseExpiresAt:date(-40*minute)};
    batches.mockResolvedValue([late]);
    expect(await assessWorkerHealth(db,input)).toMatchObject({overdue:1,independentOutdoorDelayAt:checked});
    expect(await assessWorkerHealth(db,{...input,simulators:[]})).not.toHaveProperty("independentOutdoorDelayAt");
    batches.mockResolvedValue([{...late,incidents:[...late.incidents,
      {...late.incidents[0],courseId:"simulator-parent",incidentId:"other"}]}]);
    expect(await assessWorkerHealth(db,input)).toEqual({overdue:2,intervention:false});
    batches.mockResolvedValue([late]);
    // A separate overdue dispatch on the same course must not disappear through deduplication.
    const run=dispatch();
    Object.assign(run.audit,{reservedAt:iso(-40*minute),expiresAt:iso(-30*minute),
      target:{courseId:late.incidents[0].courseId}});
    runs.mockResolvedValue([run]);
    expect(await assessWorkerHealth(db,input)).toEqual({overdue:1,intervention:false});
    runs.mockResolvedValue([{...run,audit:{...run.audit,
      target:{mode:"SIMULATOR",courseId:"simulator-parent",offeringId:"original-simulator"}}}]);
    expect(await assessWorkerHealth(db,input)).toEqual({overdue:2,intervention:false});
    expect(write).not.toHaveBeenCalled();
  });

  it("ignores an exact published-runtime hold without treating a shaped but unrelated hold as authority",async()=>{
    const {db,batches}=database();
    batches.mockResolvedValue([heldBatch()]);
    expect(await assessWorkerHealth(db,input)).toMatchObject({overdue:0});
    for(const change of [{ownerThreadId:"other"},{releaseSha:"d".repeat(40)},{incidentId:"other"},
      {cycle:4},{heldAt:iso(60_000)},{observedAt:iso(-65*minute)}]) {
      const row=heldBatch();
      Object.assign(row.verificationRuntimeHold,change);
      batches.mockResolvedValue([row]);
      expect(await assessWorkerHealth(db,input)).toMatchObject({overdue:1});
    }
    batches.mockResolvedValue([{...heldBatch(),summary:{plannedPaths:[]}}]);
    expect(await assessWorkerHealth(db,input)).toMatchObject({overdue:1});
  });

  it("never rejects historical terminal owners because their obsolete audit or hold is malformed",async()=>{
    const {db,batches,runs}=database();
    batches.mockResolvedValue([{id:"old",status:"RETRYABLE_FAILED",completedAt:date(-60*minute),verificationRuntimeHold:{old:true}}]);
    runs.mockResolvedValue([{id:"old",status:"COMPLETED",completedAt:date(-60*minute),audit:null},
      {id:"cancelled",status:"RUNNING",completedAt:null,audit:{state:"CANCELLED"}},
      {id:"expired",status:"RUNNING",completedAt:null,audit:{state:"EXPIRED"}}]);
    expect(await assessWorkerHealth(db,input)).toEqual({overdue:0,intervention:false});
  });

  it.each(["original-outdoor","simulator-parent"])("detects durable operator activity on %s even after incident actor fields were cleared",async courseId=>{
    const {db,operator}=database();
    for(const provenance of [{source:"OPERATOR_CLI",operatorActorId:null},
      {source:"OPERATOR_DASHBOARD",operatorActorId:null},{source:"COURSE_SUPPORT_RESPONDER",operatorActorId:"operator"}]) {
      operator.mockResolvedValue({courseId,occurredAt:date(-minute),...provenance});
      expect(await assessWorkerHealth(db,input)).toEqual({overdue:0,intervention:true});
    }
  });

  it.each(["batches","runs","offerings","operator"] as const)("cannot return green when the %s read fails",async key=>{
    const mocks=database();
    mocks[key].mockRejectedValue(Error("private provider details"));
    await expect(assessWorkerHealth(mocks.db,input)).rejects.toThrow(/^Responder worker health unavailable$/);
  });

  it.each(["overflow","duplicate","malformed","missing simulator","future clock","foreign event"])("fails closed on %s evidence",async kind=>{
    const mocks=database();
    if(kind==="overflow")mocks.runs.mockResolvedValue(Array.from({length:101},(_,i)=>({...dispatch(),id:String(i)})));
    if(kind==="duplicate")mocks.batches.mockResolvedValue([batch(),batch()]);
    if(kind==="malformed")mocks.runs.mockResolvedValue([{...dispatch(),audit:{state:"STARTING"}}]);
    if(kind==="missing simulator")mocks.offerings.mockResolvedValue([]);
    if(kind==="future clock")mocks.batches.mockResolvedValue([{...batch(),heartbeatAt:date(60_000)}]);
    if(kind==="foreign event")mocks.operator.mockResolvedValue({courseId:"unrelated",source:"OPERATOR_CLI",operatorActorId:"operator",occurredAt:date(-minute)});
    await expect(assessWorkerHealth(mocks.db,input)).rejects.toThrow(/^Responder worker health unavailable$/);
  });

  it.each([{...input,previousChecked:checked+1},{...input,checked:NaN},
    {...input,outdoor:["duplicate","duplicate"]},{...input,outdoor:[],simulators:[]}])("rejects an invalid scope without reading",async scope=>{
    const mocks=database();
    await expect(assessWorkerHealth(mocks.db,scope)).rejects.toThrow(/^Responder worker health unavailable$/);
    expect(mocks.batches).not.toHaveBeenCalled();
  });
});
