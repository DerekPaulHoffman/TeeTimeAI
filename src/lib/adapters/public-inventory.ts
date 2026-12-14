import { fetchWithProviderTimeout, providerHttpError } from "./fetch-with-timeout";

// In-flight, anonymous public GETs only. No persisted cache, customer details,
// shared response streams or reuse across browser sessions / custom transports.
const pending = new Map<string, Promise<unknown>>();

export async function readPublicInventory(
  provider: "ForeUP" | "TeeItUp tee times",
  url: URL | string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const read = async () => {
    const response = await fetchWithProviderTimeout(url, { headers }, fetchImpl);
    if (!response.ok) throw providerHttpError(provider, response);
    return response.json() as Promise<unknown>;
  };
  if (fetchImpl !== fetch || Object.keys(headers).some(key =>
    !["accept", "x-be-alias", "origin", "referer"].includes(key))) return read();
  const key = JSON.stringify([provider, String(url), headers]);
  const existing = pending.get(key);
  if (existing) return structuredClone(await existing);
  const promise = read();
  pending.set(key, promise);
  try {
    return await promise;
  } finally {
    pending.delete(key);
  }
}
