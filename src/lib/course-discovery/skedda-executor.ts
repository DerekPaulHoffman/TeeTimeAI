import { deriveSkeddaMetadata, extractSkeddaSlots, validateSkeddaCalendar, type SkeddaMetadata, type SkeddaSource } from "./skedda-source";
import { readSkeddaPublicCalendar, type SkeddaReaderDependencies } from "./skedda-public-reader";
import type { AccessExecutionInput } from "./recipe";

// One reviewed December transition. Each digest covers the full venue
// identity, rules and resource list. Never authorize a third configuration
// or transfer this review to another saved rental on the same platform.
const previousRules = "100bbdb042aab00d77c14a5f951449c7617dee04d3f2993f2bc286cef198b54c";
const reviewedRules = "f873e282089799ce95108fdc7fb10b9f0e03681538e076bb8f8e0bad26dbee58";
export function matchesReviewedSkeddaRules(saved: SkeddaMetadata, current: SkeddaMetadata) {
  const accepted = saved.configurationSha256 === previousRules && current.configurationSha256 === reviewedRules
    ? reviewedRules : saved.configurationSha256;
  return JSON.stringify(current) === JSON.stringify({ ...saved, configurationSha256: accepted });
}
type Dependencies=SkeddaReaderDependencies&{now?:()=>Date;readCalendar?:typeof readSkeddaPublicCalendar};
async function read(source:SkeddaSource,input:AccessExecutionInput,deps:Dependencies){
  if(!deps.localCapabilities?.includes("LOCAL_CHROME"))throw Error("LOCAL_CHROME_REQUIRED");
  const result=await(deps.readCalendar??readSkeddaPublicCalendar)(source,input,deps);
  const metadata=deriveSkeddaMetadata(source,result.web,result.visibleResources,input);
  validateSkeddaCalendar(result.web,result.calendar,result.requestUrl,input.date);
  return {...result,metadata};
}
export async function inspectSkedda(source:SkeddaSource,input:AccessExecutionInput,deps:Dependencies){return(await read(source,input,deps)).metadata;}
export async function executeSkedda(source:SkeddaSource,saved:SkeddaMetadata,input:AccessExecutionInput,deps:Dependencies&{toInstant:(value:unknown,input:AccessExecutionInput)=>Date}){
  const result=await read(source,input,deps);if(!matchesReviewedSkeddaRules(saved,result.metadata))throw Error("ADAPTER_CONFIGURATION_CHANGED");
  return extractSkeddaSlots(source,saved,result.web,result.calendar,input,deps.now?.()??new Date(),deps.toInstant);
}
