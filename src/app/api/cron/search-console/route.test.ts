// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "./route";
import { scan } from "@/lib/search-console/scan";
vi.mock("@/lib/search-console/scan", () => ({ scan: vi.fn() }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
const request = () =>
  new Request("https://teetimespot.com/api/cron/search-console", {
    headers: { authorization: "Bearer test" }
  });
it("rejects missing or incorrect cron secrets and leaves previews and unconfigured sites inert", async () => {
  vi.stubEnv("CRON_SECRET", "");
  expect((await GET(request())).status).toBe(401);
  vi.stubEnv("CRON_SECRET", "different");
  expect((await GET(request())).status).toBe(401);
  vi.stubEnv("CRON_SECRET", "test");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("GSC_PROVIDER", "");
  expect(await (await GET(request())).json()).toEqual({ enabled: false });
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("GSC_PROVIDER", "projects/12/locations/global/workloadIdentityPools/one/providers/two");
  vi.stubEnv("GSC_SERVICE_ACCOUNT", "reader@sample.iam.gserviceaccount.com");
  expect(await (await GET(request())).json()).toEqual({ enabled: false });
  expect(scan).not.toHaveBeenCalled();
  vi.stubEnv("VERCEL_ENV", "production");
  vi.mocked(scan).mockRejectedValueOnce(new Error("sensitive"));
  const res = await GET(request());
  expect(res.status).toBe(503);
  expect(await res.text()).not.toContain("sensitive");
});
