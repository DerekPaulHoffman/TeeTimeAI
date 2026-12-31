import { setTimeout as wait } from "node:timers/promises";
import { tryBackgroundProviderRead, tryScheduledRevalidationRead } from "./provider-request-lease";
import { getKnownProviderFamilyForHostname } from "./provider-capabilities";
import { readOfficialOutdoorPage } from "./search-monitoring-discovery";

type Page = { html: string; finalUrl: string };
type Claim = (family: string, run: () => Promise<Page>) => Promise<{acquired:true; value:Page} | {acquired:false}>;
export class OutdoorCapacityBusy extends Error {}

// Only a lost slot can retry here. Once a worker has made the request,
// never repeat it on an error or a denial.
export async function readScheduledSite(url: string, claim: Claim = tryBackgroundProviderRead,
  pause: (ms: number) => Promise<void> = wait) {
  const family = new URL(url).hostname.replace(/^www\./, "");
  for (const delay of [0, 500, 1000, 2000, 3000]) {
    if (delay) await pause(delay);
    const result = await claim(family, () => readOfficialOutdoorPage(url, url));
    if (result.acquired) return result.value;
  }
  throw new OutdoorCapacityBusy();
}

// Every claim checks for live demand again. In an idle system these short
// scheduled reads can use the spare slot while calendar refreshes continue.
export function readScheduledRevalidationSite(url:string,claim:Claim=tryScheduledRevalidationRead,
  pause?:Parameters<typeof readScheduledSite>[2]) {
  return readScheduledSite(url,(host,run)=>claim(getKnownProviderFamilyForHostname(host)??host,run),pause);
}
