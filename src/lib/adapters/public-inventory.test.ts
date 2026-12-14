import { afterEach, expect, it, vi } from "vitest";
import { readPublicInventory } from "./public-inventory";

afterEach(() => { vi.unstubAllGlobals(); });
const url = "https://example.org/availability?players=2";
const read = (target = url, alias = "one") =>
  readPublicInventory("TeeItUp tee times", target, { "x-be-alias": alias });

it("shares only an identical concurrent public request and isolates results", async () => {
  const transport = vi.fn(async () => Response.json([{ available: 3 }]));
  vi.stubGlobal("fetch", transport);
  const [a, b] = await Promise.all([read(), read(), read(url, "two"), read(url + "1")]);
  expect(transport).toHaveBeenCalledTimes(3);
  expect(a).toEqual(b);
  expect(a).not.toBe(b);
  await read();
  expect(transport).toHaveBeenCalledTimes(4);
});
it("releases failed reads and keeps injected readers separate", async () => {
  const transport = vi.fn(async () => Response.json([]))
    .mockResolvedValueOnce(new Response(null, { status: 429 }));
  vi.stubGlobal("fetch", transport);
  const failed = await Promise.allSettled([read(), read()]);
  expect(failed.map(r => r.status)).toEqual(["rejected", "rejected"]);
  await expect(read()).resolves.toEqual([]);
  expect(transport).toHaveBeenCalledTimes(2);
  const custom = vi.fn(async () => Response.json([]));
  await Promise.all([1, 2].map(() => readPublicInventory("ForeUP", url, {}, custom)));
  expect(custom).toHaveBeenCalledTimes(2);
});
