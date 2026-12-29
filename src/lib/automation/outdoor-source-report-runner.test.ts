import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { detachedSourceCursor, runOutdoorSourceReport } from "../../../scripts/automation/outdoor-source-report";
import { outdoorSourceFacts } from "./outdoor-source-report";
import { outdoorReviewLeads } from "./outdoor-review-leads";

const mocks=vi.hoisted(()=>({read:vi.fn(),write:vi.fn(),rename:vi.fn(),query:vi.fn(),collect:vi.fn(),official:vi.fn()}));
vi.mock("node:fs",()=>({readFileSync:mocks.read,writeFileSync:mocks.write,renameSync:mocks.rename}));
vi.mock("@/lib/prisma",()=>({prisma:{$queryRaw:mocks.query}}));
vi.mock("@/lib/automation/search-monitoring-discovery",async importOriginal=>({
  ...await importOriginal<typeof import("./search-monitoring-discovery")>(),collectOfficialSiteEvidence:mocks.collect,
  readOfficialOutdoorPage:mocks.official}));

const now=new Date("2026-12-24T15:00:00Z");
const id=(n:number)=>"c"+String(n).padStart(24,"0");
const row=(n:number)=>({id:id(n),name:"Public Course "+n,state:"CT",website:"https://course"+n+".example/",
  address:"10 Main St, Town CT",metadata:null,timeZone:"America/New_York",cycle:1,failure:"UNSUPPORTED_FAMILY"});
const prior=(n:number,checked=now.toISOString())=>({...row(n),version:4 as const,navigationVersion:2,semanticVersion:1,
  checked,reason:"NO_PUBLIC_BOOKING_LINK",urls:[],sourceWebsite:row(n).website,
  semanticKey:JSON.stringify([JSON.stringify(outdoorSourceFacts({observedUrls:[]}))]),changedAt:null});
const output=()=>JSON.parse(mocks.write.mock.calls.at(-1)![1]) as ReturnType<typeof prior>[];
let originalArgv:string[];

beforeEach(()=>{
  vi.resetAllMocks();vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(now);
  originalArgv=process.argv;process.argv=["node","unrelated-test.ts"];
  vi.spyOn(console,"log").mockImplementation(()=>{});
  vi.stubGlobal("fetch",vi.fn(()=>{throw Error("External calls forbidden");}));
  mocks.official.mockRejectedValue(Error("Unexpected official read"));
  mocks.collect.mockResolvedValue({observedUrls:[],visibleText:"Public golf course"});
});
afterEach(()=>{process.argv=originalArgv;vi.unstubAllGlobals();vi.restoreAllMocks();vi.useRealTimers();});

function setup(originals:number[],rows:ReturnType<typeof row>[],cache:ReturnType<typeof prior>[]=[]){
  mocks.read.mockImplementation((path:string)=>JSON.stringify(path.endsWith("outdoor-ids.json")?originals.map(id):cache));
  mocks.query.mockResolvedValue(rows);
}

it.each(["winter","spring","redirect","other venue"])("checks only the reviewed seasonal page (%s)",async mode=>{
  const course={...row(1),name:"Golf & Event Center at Balloon Fiesta Park",
    address:"9401 Balloon Museum Dr NE, Albuquerque, NM 87113, USA",website:"http://www.cabq.gov/golf/golf-training-center"};
  const official="https://www.cabq.gov/parksandrecreation/recreation/golf/golf-center-at-balloon-fiesta-park";
  const link="https://golf-event-center-at-balloon-fiesta-park.book.teeitup.com/?course=41";
  vi.setSystemTime(new Date(mode==="winter"?"2027-04-01T05:59:59Z":"2027-04-01T06:00:00Z"));
  mocks.official.mockResolvedValue({finalUrl:mode==="redirect"?"https://www.cabq.gov/golf/":official,
    html:'<h1>'+(mode==="other venue"?"Other Course":"Golf Center at Balloon Fiesta Park")+'</h1>'+
      '<p>Fall/Winter 2026-2027 | November 1 to March 31 CLOSED For our golf customers seeking alternatives</p>'+
      '<a href="'+link+'">Book a Tee Time</a>'});
  setup([1],[course]);
  await runOutdoorSourceReport();
  expect(mocks.official).toHaveBeenCalledExactlyOnceWith(official,official);
  expect(mocks.collect).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(output()[0]).toMatchObject({sourceWebsite:course.website,urls:mode==="spring"?[link]:[],
    reason:mode==="spring"?"CHECK_COURSE_IDENTITY":mode==="winter"?"RESERVATIONS_PAUSED":"NEEDS_RENDERED_REVIEW"});
  expect(outdoorReviewLeads(output(),Date.now()).map(lead=>lead.url)).toEqual(mode==="spring"?[link]:[]);
});

it("refreshes detached official sites without inflating original ledger counts",async()=>{
  setup([1],[row(1),row(2)]);
  await runOutdoorSourceReport();
  expect(mocks.collect.mock.calls.map(call=>call[0])).toEqual([row(1).website,row(2).website]);
  expect(output().map(r=>r.id)).toEqual([id(1),id(2)]);
  const metrics=JSON.parse(vi.mocked(console.log).mock.calls[0][0] as string);
  expect(metrics).toMatchObject({open:1,reviewed:1,detached:{open:1,reviewed:1}});
  expect(Object.values(metrics.results).reduce((a,b)=>Number(a)+Number(b),0)).toBe(1);
  expect(Object.values(metrics.detached.results).reduce((a,b)=>Number(a)+Number(b),0)).toBe(1);
  const query=mocks.query.mock.calls[0][0].join("");
  expect(query).not.toContain("WHERE c.id=ANY");
  for(const gate of ['c."isPublic"','i."decisionAt" IS NULL','i."activeRealSearchCount"=0','i."activeBatchId" IS NULL',
    "o.kind='OUTDOOR'","o.kind!='OUTDOOR'","t.status='ACTIVE'","t.status='PAUSED'",'t."trafficClass" NOT IN',
    "a.status='RUNNING'","LIMIT 100"]) expect(query).toContain(gate);
});

it("keeps all five scheduled original reads ahead of extras",async()=>{
  setup([1,2,3,4,5,6],[1,2,3,4,5,6,7].map(row));
  await runOutdoorSourceReport();
  expect(mocks.collect).toHaveBeenCalledTimes(5);
  expect(mocks.collect.mock.calls.map(call=>call[0])).toEqual([1,2,3,4,5].map(n=>row(n).website));
});

it("preserves --initial capacity for the original roster without initial detached reads",async()=>{
  setup([1,2,3,4,5,6],[1,2,3,4,5,6,7].map(row));process.argv.push("--initial");
  await runOutdoorSourceReport();
  expect(mocks.collect.mock.calls.map(call=>call[0])).toEqual([1,2,3,4,5,6].map(n=>row(n).website));
});

it("spends remaining capacity on extras while retaining fresh original observations",async()=>{
  setup([1,2],[1,2,3,4,5,6,7].map(row),[prior(1)]);
  await runOutdoorSourceReport();
  expect(mocks.collect.mock.calls.map(call=>call[0])).toEqual([2,3,4,5,6].map(n=>row(n).website));
  expect(output().find(r=>r.id===id(1))).toEqual(prior(1));
});

it("advances detached rotation using the latest checked extra, never an original or future receipt",async()=>{
  const cache=[prior(1),prior(2,new Date(+now-1000).toISOString()),prior(3),prior(4,new Date(+now+1).toISOString())];
  expect(detachedSourceCursor([id(1)],cache)).toBe(id(3));
  setup([1],[row(1),row(4),row(5)],cache);
  await runOutdoorSourceReport();
  expect(mocks.query.mock.calls[0].slice(1)).toContain(id(3));
  expect(mocks.collect.mock.calls.map(call=>call[0])).toEqual([row(4).website,row(5).website]);
});

it("advances by selected query order when parallel reads finish out of order or wrap",()=>{
  const tick=+now-10000;
  const early={...prior(100,new Date(+now-1).toISOString()),refreshTick:tick};
  const last={...prior(2,new Date(+now-5000).toISOString()),refreshTick:tick};
  const older={...prior(99),refreshTick:tick-600000};
  expect(detachedSourceCursor([id(1)],[prior(1),early,last,older])).toBe(id(2));
});

it("reaches detached work after the bounded original refresh backlog clears",async()=>{
  const originals=[1,2,3,4,5,6];
  let cache:ReturnType<typeof prior>[]=[];
  for(let tick=0;tick<3;tick++){
    mocks.write.mockClear();
    setup(originals,[...originals,7,8].map(row),cache);
    await runOutdoorSourceReport();
    cache=output();
    vi.setSystemTime(new Date(+now+(tick+1)*600000));
  }
  expect(cache.some(r=>r.id===id(7))).toBe(true);
  expect(cache.some(r=>r.id===id(8))).toBe(true);
});

it("rotates beyond a full bounded page without starving higher detached IDs",async()=>{
  const originals=Array.from({length:27},(_,n)=>n+1);
  const extras=Array.from({length:140},(_,n)=>n+28);
  let cache=originals.map(n=>prior(n));
  for(let tick=0;tick<28;tick++){
    mocks.read.mockImplementation((path:string)=>JSON.stringify(path.endsWith("outdoor-ids.json")?originals.map(id):cache));
    mocks.query.mockImplementation(async (_strings:unknown,...values:unknown[])=>{
      const cursor=values.find(v=>typeof v==="string") as string;
      const rotated=extras.filter(n=>id(n)>cursor).concat(extras.filter(n=>id(n)<=cursor));
      return [...originals,...rotated.slice(0,73)].map(row);
    });
    mocks.write.mockClear();
    await runOutdoorSourceReport();cache=output();
    expect(cache.length).toBeLessThanOrEqual(100);
    vi.setSystemTime(new Date(+now+(tick+1)*600000));
  }
  expect(new Set(mocks.collect.mock.calls.map(call=>call[0]))).toEqual(new Set(extras.map(n=>row(n).website)));
  expect(mocks.collect).toHaveBeenCalledTimes(140);
});

it("retains the existing evidence shape accepted by the guarded lead consumer",async()=>{
  mocks.collect.mockResolvedValue({observedUrls:[],visibleText:"Public Course 2 public golf course",
    linkCandidates:[{url:"https://www.chronogolf.com/club/public-course-2",label:"Book Tee Times"}]});
  setup([1],[row(2)]);
  await runOutdoorSourceReport();
  expect(outdoorReviewLeads(output(),+now)).toEqual([expect.objectContaining({
    id:id(2),cycle:1,sourceWebsite:row(2).website,url:"https://www.chronogolf.com/club/public-course-2",
  })]);
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["overflow","duplicate"])("fails before reads or report writes on %s queue evidence",async kind=>{
  setup([1],kind==="overflow"?Array.from({length:101},(_,n)=>row(n+1)):[row(1),row(1)]);
  await expect(runOutdoorSourceReport()).rejects.toThrow("Invalid outdoor source queue");
  expect(mocks.collect).not.toHaveBeenCalled();expect(mocks.write).not.toHaveBeenCalled();
});
