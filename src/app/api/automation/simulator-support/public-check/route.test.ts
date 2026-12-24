import {afterEach,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";

const mocks=vi.hoisted(()=>({target:vi.fn(),discover:vi.fn(),read:vi.fn()}));
vi.mock("@/lib/prisma",()=>({prisma:{}}));
vi.mock("@/lib/automation/simulator-background-check",()=>({backgroundTarget:mocks.target,checkDay:()=>"2026-12-26"}));
vi.mock("@/lib/automation/provider-request-lease",()=>({runWithProviderRequestLease:async (_:string,work:()=>Promise<unknown>)=>({acquired:true,value:await work()})}));
vi.mock("@/lib/simulators/providers/uschedule",()=>({discoverUScheduleDefaultSimulatorBooking:mocks.discover}));
vi.mock("@/lib/simulators/providers",()=>({fetchSimulatorAvailability:mocks.read}));
import {POST} from "./route";
const id="c"+"a".repeat(24),runtime="f".repeat(40);
function request(extra:Record<string,unknown>={},key="test"){
  vi.stubEnv("AUTOMATION_API_KEY","test");vi.stubEnv("VERCEL_ENV","production");
  vi.stubEnv("SIMULATOR_MODE_ENABLED","true");vi.stubEnv("VERCEL_DEPLOYMENT_ID","test");vi.stubEnv("VERCEL_GIT_COMMIT_SHA",runtime);
  return new NextRequest("https://teetimespot.com/api/automation/simulator-support/public-check",{
    method:"POST",headers:{"x-automation-key":key},body:JSON.stringify({id,runtime,revision:1,...extra})});
}
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks();});
it("refuses untrusted and stale requests before reading an offering",async()=>{
  expect((await POST(request({},"wrong"))).status).toBe(401);
  expect((await POST(request({url:"https://example.org"}))).status).toBe(409);
  expect((await POST(request({runtime:"b".repeat(40)}))).status).toBe(409);
  expect(mocks.target).not.toHaveBeenCalled();
});
it("requires the live offering, a complete grid and matching dated one-hour slots",async()=>{
  const bookingUrl="https://clients.uschedule.com/local/booking";
  const o={id,monitoringRevision:1,course:{name:"Venue",timeZone:"America/New_York"},bookingUrl};
  mocks.target.mockResolvedValue(o);
  expect((await POST(request({revision:2}))).status).toBe(409);
  expect(mocks.discover).not.toHaveBeenCalled();
  mocks.discover.mockResolvedValue({serviceId:"42"});
  const slot={offeringId:id,productId:"42",bookingUrl,startsAt:new Date("2026-12-26T14:00Z"),endsAt:new Date("2026-12-26T15:00Z")};
  for(const bad of [{offeringId:"different"},{productId:"23"},{endsAt:slot.startsAt},{bookingUrl:"https://example.org"}]){
    mocks.read.mockResolvedValueOnce({complete:true,observedAt:new Date(),slots:[{...slot,...bad}]});
    expect((await POST(request())).status).toBe(409);
  }
  for(const data of [{complete:false,slots:[slot]},{complete:true,slots:[]}]){
    mocks.read.mockResolvedValueOnce({...data,observedAt:new Date()});
    expect((await POST(request())).status).toBe(409);
  }
  mocks.read.mockResolvedValueOnce({complete:true,observedAt:new Date(),slots:[slot]});
  expect(await (await POST(request())).json()).toMatchObject({proof:{starts:1,runtime,revision:1,offeringId:id}});
});
