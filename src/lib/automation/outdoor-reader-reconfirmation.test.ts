import {beforeEach,afterEach,expect,it,vi} from "vitest";
import {Prisma} from "@prisma/client";
import {reconfirmLegacyOutdoorReaders,inspectLegacyOutdoorReaderReconfirmation,
  outdoorReaderReconfirmationSchema,outdoorReaderReconfirmed,outdoorReaderReconfirmationVersion} from "./outdoor-reader-reconfirmation";
import {buildCourseSupportProviderSnapshotFingerprint} from "./course-support-provider-fingerprint";

const mocks=vi.hoisted(()=>({pair:vi.fn(),lock:vi.fn(),clock:vi.fn()}));
vi.mock("@/lib/local-reader/reader-pair",()=>({ensureReaderPair:mocks.pair}));
vi.mock("./course-monitoring",()=>({acquireCourseMonitoringWriteLockInTransaction:mocks.lock}));
vi.mock("./rental-verification-writes",async importOriginal=>({
  ...await importOriginal<typeof import("./rental-verification-writes")>(),verificationTime:mocks.clock,
}));
const now=new Date("2026-12-24T18:00:00Z"),runtime="b".repeat(40),legacy="a".repeat(40);
const at=(offset:number)=>new Date(+now+offset);
const checkpointId="outdoor-reader-reconfirmation-legacy-request";
type StoredRun={id:string;status:string;outcome?:string;runtimeVersion?:string;promptVersion?:string;
  startedAt?:Date;completedAt?:Date|null;audit:Record<string,unknown>};
function fixture(){
  const c={id:"course-1",name:"Public Golf Course",isPublic:true,website:"https://official.example/",address:"10 Main St, Town CT",
    timeZone:"America/New_York",detectedBookingUrl:"https://public.cps.golf/",detectedPlatform:"CPS" as const,
    providerFamilyKey:"CPS",bookingMethod:"PUBLIC_ONLINE" as const,automationEligibility:"NEEDS_REVIEW" as const,
    automationReason:"CAPTCHA_OR_QUEUE" as const,monitoringMode:"LOCAL_READER_ONLY" as const,bookingAccessMode:"PUBLIC_SIGNED_OUT",
    bookingMetadata:null,updatedAt:at(-600000),preferences:[],discoveryJobs:[],supportBatchIncidents:[],supportVerificationRequests:[],
    offerings:[{active:true,kind:"OUTDOOR",publicAccessStatus:"PUBLIC"}],
    supportIncident:{id:"incident-1",courseId:"course-1",cycle:3,revision:9,status:"RESOLVED",resolution:"MONITORING_RESTORED",
      decisionAt:null,decisionActorId:null,activeBatchId:null,activeRealSearchCount:0,engineeringOnly:true,resolvedAt:at(-30000)},
    monitoringStatus:{state:"HEALTHY",revision:4,lastSuccessfulAt:at(-120000),lastFailureAt:null},
  };
  const fingerprint=buildCourseSupportProviderSnapshotFingerprint(c);
  const e={schemaVersion:1,kind:"PROVIDER_VERIFICATION",providerExecution:true,runtimeVersion:legacy,releaseSha:legacy,
    adapterKey:"LOCAL_READER:CPS",outcome:"NO_MATCH",observedAt:at(-120000).toISOString(),providerSnapshotFingerprint:fingerprint};
  return {id:"legacy-request",courseId:c.id,status:"SUCCEEDED",outcome:"NO_MATCH",completedAt:at(-60000),
    releaseSha:legacy,runtimeVersion:legacy,providerSnapshotAt:at(-180000),providerSnapshotFingerprint:fingerprint,
    targetDateLocal:"2026-12-23",players:1,evidence:e,course:c,batchIncident:{incidentId:"incident-1",cycle:3,
      result:"RESTORED",verifiedAt:at(-40000),proofSnapshot:{...e},
      batch:{id:"batch-1",status:"SUCCEEDED",completedAt:at(-30000),releaseSha:legacy,searchDispatches:[]}}};
}
function database(){
  const row=fixture();let checkpoint:StoredRun|null=null,inside=false,eligible=true;
  const query=vi.fn(async query=>(Array.isArray(query)?query:query.strings).join("").includes("outdoor_reader_reconfirmation_pending")
    ? checkpoint?.status==="RUNNING"?[{id:row.id,courseId:row.courseId}]:[]
    : eligible?[{id:row.id,courseId:row.courseId}]:[]);
  const find=vi.fn(async()=>row);
  const findRun=vi.fn(async({where})=>checkpoint?.id===where.id?checkpoint:null);
  const create=vi.fn(async({data})=>{checkpoint={...structuredClone(data),completedAt:data.completedAt??null};return checkpoint;});
  const update=vi.fn(async({where,data})=>{
    if(!checkpoint || checkpoint.id!==where.id || checkpoint.status!==where.status) return {count:0};
    Object.assign(checkpoint,structuredClone(data));return {count:1};
  });
  const tx={$queryRaw:query,courseSupportVerificationRequest:{findUnique:find},
    automationRun:{findUnique:findRun,create,updateMany:update}};
  const transaction=vi.fn(async worker=>{inside=true;try{return await worker(tx);}finally{inside=false;}});
  return {db:{...tx,$transaction:transaction} as never,row,query,find,findRun,create,update,transaction,
    checkpoint:()=>checkpoint,inside:()=>inside,setEligible:(value:boolean)=>{eligible=value;}};
}
const success=()=>({status:"COMPLETED" as const,firstId:"first-job",secondId:"second-job",
  firstObservedAt:at(60000),observedAt:at(120000),slots:[],readerVersion:"cps-rendered-v1"});
beforeEach(()=>{vi.resetAllMocks();vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(now);
  mocks.clock.mockImplementation(async()=>new Date());mocks.pair.mockResolvedValue({status:"PENDING"});});
afterEach(()=>vi.useRealTimers());

it("reserves once, queues without holding the course transaction, and records two independent checks",async()=>{
  const d=database();
  mocks.pair.mockImplementation(async()=>{expect(d.inside()).toBe(false);return {status:"PENDING"};});
  await reconfirmLegacyOutdoorReaders(d.db,runtime);
  expect(d.create).toHaveBeenCalledTimes(1);
  expect(mocks.pair).toHaveBeenCalledWith(expect.objectContaining({courseId:d.row.courseId,requestId:d.row.id,
    runtime,mode:"retrospective",targetDate:"2026-12-25",players:1,notBefore:now,
    fingerprint:d.row.providerSnapshotFingerprint}));
  expect(d.checkpoint()).toMatchObject({id:checkpointId,status:"RUNNING",runtimeVersion:runtime});
  vi.setSystemTime(at(600000));mocks.pair.mockResolvedValue(success());
  await reconfirmLegacyOutdoorReaders(d.db,runtime);
  expect(d.create).toHaveBeenCalledTimes(1);
  const saved=d.checkpoint()!;
  expect(saved).toMatchObject({status:"COMPLETED",outcome:outdoorReaderReconfirmed,promptVersion:outdoorReaderReconfirmationVersion});
  expect(outdoorReaderReconfirmationSchema.parse(saved.audit)).toMatchObject({runtime,requestId:d.row.id,cycle:3,
    incidentRevision:9,monitoringRevision:4,sourceFingerprint:d.row.providerSnapshotFingerprint,bookingUrl:d.row.course.detectedBookingUrl,
    checkedAt:at(600000).toISOString(),outcome:"NO_MATCH",observations:[
      {jobId:"first-job",observedAt:at(60000).toISOString()},{jobId:"second-job",observedAt:at(120000).toISOString()}]});
  await reconfirmLegacyOutdoorReaders(d.db,"c".repeat(40));
  expect(d.create).toHaveBeenCalledTimes(1);expect(mocks.pair).toHaveBeenCalledTimes(2);
});

it("provides an inspection-only production selector without checkpoints or reader work",async()=>{
  const d=database();
  expect(await inspectLegacyOutdoorReaderReconfirmation(d.db,d.row.id,now)).toMatchObject({
    requestId:d.row.id,courseId:d.row.courseId,sourceFingerprint:d.row.providerSnapshotFingerprint});
  expect(d.transaction).not.toHaveBeenCalled();expect(d.create).not.toHaveBeenCalled();expect(mocks.pair).not.toHaveBeenCalled();
  const sql=d.query.mock.calls[0][0].strings.join("");
  for(const gate of ["READER_PAIR_V1","'active'","'readerPair'","'ACTIVE','PAUSED'","'PENDING','LEASED'",
      "'QUEUED','CHECKING','RETRYABLE_FAILED'",'"activeTargetKey"',"course-support-course-dispatch-v1","limit 2"]) expect(sql).toContain(gate);
});

it("admits detached former-demand restorations and only old paused stopped TEST fixtures",async()=>{
  const d=database();d.row.course.supportIncident.engineeringOnly=false;
  Object.assign(d.row.course,{preferences:[{teeSearch:{status:"PAUSED",checkStatus:"STOPPED",trafficClass:"TEST",date:at(-86400000)}}]});
  await reconfirmLegacyOutdoorReaders(d.db,runtime);
  expect(mocks.pair).toHaveBeenCalledTimes(1);expect(d.checkpoint()?.status).toBe("RUNNING");
});

it.each([
  {status:"ACTIVE",checkStatus:"STOPPED",trafficClass:"TEST",date:at(-86400000)},
  {status:"PAUSED",checkStatus:"STOPPED",trafficClass:"PUBLIC",date:at(-86400000)},
  {status:"PAUSED",checkStatus:"STOPPED",trafficClass:"AUTOMATION",date:at(-86400000)},
  {status:"PAUSED",checkStatus:"WAITING",trafficClass:"TEST",date:at(-86400000)},
  {status:"PAUSED",checkStatus:"STOPPED",trafficClass:"TEST",date:now},
  {status:"PAUSED",checkStatus:"STOPPED",trafficClass:"TEST",date:at(86400000)},
])("retains demand protection for $status $trafficClass $checkStatus $date",async teeSearch=>{
  const d=database();Object.assign(d.row.course,{preferences:[{teeSearch}]});
  await reconfirmLegacyOutdoorReaders(d.db,runtime);
  expect(d.checkpoint()).toMatchObject({status:"FAILED",outcome:"reader_reconfirmation_ineligible"});
  expect(mocks.pair).not.toHaveBeenCalled();
});

it.each(["demand","simulator","owned","discovery","live verification","source","revision-source","incident","cycle","manual",
  "unhealthy","new failure","not restored","open batch","customer batch","provider proof","new paired proof","old","future"])(
  "rejects unsafe legacy admission: %s",async kind=>{
    const d=database(),r=d.row,c=r.course;
    if(kind==="demand") Object.assign(c,{preferences:[{teeSearch:{status:"ACTIVE",checkStatus:"WAITING",trafficClass:"PUBLIC",date:now}}]});
    if(kind==="simulator") c.offerings.push({active:true,kind:"SIMULATOR",publicAccessStatus:"PUBLIC"});
    if(kind==="owned") Object.assign(c,{supportBatchIncidents:[{id:"live-owner"}]});
    if(kind==="discovery") Object.assign(c,{discoveryJobs:[{id:"live-discovery"}]});
    if(kind==="live verification") Object.assign(c,{supportVerificationRequests:[{deadlineAt:at(1000)}]});
    if(kind==="source") c.detectedBookingUrl="https://other.cps.golf/";
    if(kind==="revision-source") c.updatedAt=now;
    if(kind==="incident") c.supportIncident.status="AUTO_INVESTIGATING";
    if(kind==="cycle") c.supportIncident.cycle++;
    if(kind==="manual") Object.assign(c.supportIncident,{decisionAt:at(-60000),decisionActorId:"operator"});
    if(kind==="unhealthy") c.monitoringStatus.state="DEGRADED_RETRYING";
    if(kind==="new failure") Object.assign(c.monitoringStatus,{lastFailureAt:now});
    if(kind==="not restored") r.batchIncident.result="NEEDS_HUMAN";
    if(kind==="open batch") Object.assign(r.batchIncident.batch,{completedAt:null});
    if(kind==="customer batch") Object.assign(r.batchIncident.batch,{searchDispatches:[{id:"demand"}]});
    if(kind==="provider proof") r.evidence.adapterKey="FOREUP";
    if(kind==="new paired proof") Object.assign(r.evidence,{readerPair:{firstId:"first",secondId:"second"}});
    if(kind==="old") r.completedAt=at(-8*86400000);
    if(kind==="future") r.completedAt=at(1000);
    await reconfirmLegacyOutdoorReaders(d.db,runtime);
    expect(d.checkpoint()).toMatchObject({status:"FAILED",outcome:"reader_reconfirmation_ineligible"});
    expect(mocks.pair).not.toHaveBeenCalled();
  });

it.each(["runtime","source","incident revision","monitoring revision","expired"])("ends a pending checkpoint on %s change",async kind=>{
  const d=database();await reconfirmLegacyOutdoorReaders(d.db,runtime);
  if(kind==="source") d.row.course.detectedBookingUrl="https://other.cps.golf/";
  if(kind==="incident revision") d.row.course.supportIncident.revision++;
  if(kind==="monitoring revision") d.row.course.monitoringStatus.revision++;
  vi.setSystemTime(at(kind==="expired"?2400001:600000));
  await reconfirmLegacyOutdoorReaders(d.db,kind==="runtime"?"c".repeat(40):runtime);
  expect(d.checkpoint()?.status).toBe("FAILED");expect(mocks.pair).toHaveBeenCalledTimes(1);
  await reconfirmLegacyOutdoorReaders(d.db,runtime);expect(mocks.pair).toHaveBeenCalledTimes(1);
});

it.each(["same job","same timestamp","before checkpoint","future","terminal","source race"])("never credits an invalid pair: %s",async kind=>{
  const d=database();await reconfirmLegacyOutdoorReaders(d.db,runtime);vi.setSystemTime(at(600000));
  const result=success();
  if(kind==="same job") result.secondId=result.firstId;
  if(kind==="same timestamp") result.observedAt=result.firstObservedAt;
  if(kind==="before checkpoint") result.firstObservedAt=at(-1);
  if(kind==="future") result.observedAt=at(700000);
  mocks.pair.mockImplementation(async()=>{
    if(kind==="source race") d.setEligible(false);
    return kind==="terminal"?{status:"TERMINAL",observedAt:now,resultStatus:"EXPIRED"}:result;
  });
  await reconfirmLegacyOutdoorReaders(d.db,runtime);
  expect(d.checkpoint()?.status).toBe("FAILED");expect(d.checkpoint()?.outcome).not.toBe(outdoorReaderReconfirmed);
});

it("defers an unavailable source without repeating or erasing a checkpoint",async()=>{
  const d=database();mocks.pair.mockRejectedValue(Error("Reader unavailable"));
  await expect(reconfirmLegacyOutdoorReaders(d.db,runtime)).resolves.toBeUndefined();
  expect(d.checkpoint()?.status).toBe("RUNNING");
  mocks.pair.mockResolvedValue(null);vi.setSystemTime(at(600000));await reconfirmLegacyOutdoorReaders(d.db,runtime);
  expect(d.create).toHaveBeenCalledTimes(1);expect(d.update).not.toHaveBeenCalled();
});

it("settles a pending checkpoint even after the legacy source selection no longer admits it",async()=>{
  const d=database();await reconfirmLegacyOutdoorReaders(d.db,runtime);
  d.setEligible(false);vi.setSystemTime(at(600000));
  await reconfirmLegacyOutdoorReaders(d.db,runtime);
  expect(d.checkpoint()).toMatchObject({status:"FAILED",outcome:"reader_reconfirmation_superseded"});
  expect(mocks.pair).toHaveBeenCalledTimes(1);
});

it("terminalizes an ineligible head once while admitting the next eligible request",async()=>{
  const d=database(),bad=d.row,good=fixture();good.id="other-request";
  bad.course.detectedBookingUrl="https://changed.cps.golf/";
  const records=[bad,good],runs=new Map<string,StoredRun>();
  d.query.mockImplementation(async query=>{
    const sql=(Array.isArray(query)?query:query.strings).join("");
    if(sql.includes("outdoor_reader_reconfirmation_pending")) return [...runs.values()].filter(r=>r.status==="RUNNING")
      .map(r=>({id:r.audit.requestId,courseId:r.audit.courseId}));
    const specific=sql.includes("and r.id=")?query.values.find((v:unknown)=>records.some(r=>r.id===v)):null;
    return records.filter(r=>(!specific||r.id===specific)&&(!runs.has("outdoor-reader-reconfirmation-"+r.id)||
      runs.get("outdoor-reader-reconfirmation-"+r.id)!.status==="RUNNING")).map(r=>({id:r.id,courseId:r.courseId}));
  });
  d.find.mockImplementation(async({where})=>records.find(r=>r.id===where.id)!);
  d.findRun.mockImplementation(async({where})=>runs.get(where.id)??null);
  d.create.mockImplementation(async({data})=>{runs.set(data.id,data);return data;});
  await reconfirmLegacyOutdoorReaders(d.db,runtime);
  expect(runs.get(checkpointId)).toMatchObject({status:"FAILED",outcome:"reader_reconfirmation_ineligible"});
  expect(runs.get("outdoor-reader-reconfirmation-other-request")).toMatchObject({status:"RUNNING"});
  expect(mocks.pair).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({requestId:"other-request"}));
  await reconfirmLegacyOutdoorReaders(d.db,runtime);
  expect(d.create).toHaveBeenCalledTimes(2);
});

const conflict=()=>new Prisma.PrismaClientKnownRequestError("retry", {code:"P2034",clientVersion:"test"});
it("retries a rolled-back settlement with fresh ownership and the same two readings",async()=>{
  const d=database();
  await reconfirmLegacyOutdoorReaders(d.db,runtime);
  vi.setSystemTime(at(600000));
  mocks.pair.mockClear().mockResolvedValue(success());
  d.update.mockRejectedValueOnce(conflict());
  await reconfirmLegacyOutdoorReaders(d.db,runtime);
  expect(d.update).toHaveBeenCalledTimes(2);
  expect(mocks.lock).toHaveBeenCalledTimes(4);
  expect(mocks.pair).toHaveBeenCalledTimes(1);
  expect(d.checkpoint()).toMatchObject({status:"COMPLETED",outcome:outdoorReaderReconfirmed});
});

it("stops a conflicted write if scheduled authority is withdrawn",async()=>{
  const d=database();
  let allowed=true;
  d.create.mockImplementationOnce(async()=>{allowed=false;throw conflict();});
  await reconfirmLegacyOutdoorReaders(d.db,runtime,()=>allowed);
  expect(d.create).toHaveBeenCalledTimes(1);
  expect(mocks.pair).not.toHaveBeenCalled();
});

it("still admits the next course after the first runs out of retries",async()=>{
  const d=database();
  d.query.mockResolvedValueOnce([{id:"stuck",courseId:"other"}]).mockResolvedValueOnce([{id:d.row.id,courseId:d.row.courseId}]);
  for(let i=0;i<5;i++) d.transaction.mockRejectedValueOnce(conflict());
  await expect(reconfirmLegacyOutdoorReaders(d.db,runtime)).rejects.toThrow("write was deferred");
  expect(d.transaction).toHaveBeenCalledTimes(6);
  expect(mocks.pair).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({courseId:d.row.courseId}));
  expect(d.checkpoint()?.status).toBe("RUNNING");
});

it("does no work when scheduled authority is disabled",async()=>{
  const d=database();await reconfirmLegacyOutdoorReaders(d.db,runtime,()=>false);
  expect(d.query).not.toHaveBeenCalled();expect(mocks.pair).not.toHaveBeenCalled();
});
