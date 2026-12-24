// @vitest-environment node
import {randomUUID} from "node:crypto";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
const m=vi.hoisted(()=>({target:vi.fn(),verify:vi.fn()}));
vi.mock("@/lib/prisma",()=>({prisma:{$transaction:(work:(db:unknown)=>unknown)=>work({})}}));
vi.mock("@/lib/automation/simulator-revalidation",()=>({currentSimulatorRevalidationTarget:m.target,verifySimulatorRevalidationProvider:m.verify}));
import {POST} from "./route";
const id="c"+"a".repeat(24),runtime="a".repeat(40),reservationId="simulator-revalidation-"+randomUUID();
function request(extra:Record<string,unknown>={},key="test") {
  return new NextRequest("https://teetimespot.com/api/automation/simulator-support/revalidation",{method:"POST",
    headers:{"x-automation-key":key},body:JSON.stringify({id,runtime,revision:4,reservationId,...extra})});
}
beforeEach(()=>{
  vi.clearAllMocks();vi.stubEnv("AUTOMATION_API_KEY","test");vi.stubEnv("VERCEL_ENV","production");
  vi.stubEnv("VERCEL_DEPLOYMENT_ID","test");vi.stubEnv("VERCEL_GIT_COMMIT_SHA",runtime);vi.stubEnv("SIMULATOR_MODE_ENABLED","true");
});
afterEach(()=>vi.unstubAllEnvs());
it("requires authentication, production release and a minimal current reservation body",async()=>{
  expect((await POST(request({},"wrong"))).status).toBe(401);
  for(const patch of [{url:"https://attacker.example"},{runtime:"b".repeat(40)},{reservationId:"unknown"},{credentials:{}}])
    expect((await POST(request(patch))).status).toBe(409);
  expect(m.target).not.toHaveBeenCalled();expect(m.verify).not.toHaveBeenCalled();
});
it("refuses a lost reservation and native-only method before public provider reads",async()=>{
  m.target.mockResolvedValue(null);
  expect((await POST(request())).status).toBe(409);
  m.target.mockResolvedValue({reservation:{transport:"LOCAL_RECIPE"}});
  expect((await POST(request())).status).toBe(409);
  expect(m.verify).not.toHaveBeenCalled();
});
it("rechecks ownership after the read and returns only an observation",async()=>{
  m.target.mockResolvedValue({reservation:{transport:"DIRECT_PUBLIC"}});m.verify.mockResolvedValue({kind:"SIMULATOR_REVALIDATION_OBSERVATION_V1"});
  expect(await (await POST(request())).json()).toEqual({kind:"SIMULATOR_REVALIDATION_OBSERVATION_V1"});
  expect(m.target).toHaveBeenCalledTimes(2);
  m.target.mockReset().mockResolvedValueOnce({reservation:{transport:"DIRECT_PUBLIC"}}).mockResolvedValueOnce(null);
  expect((await POST(request())).status).toBe(409);
});
