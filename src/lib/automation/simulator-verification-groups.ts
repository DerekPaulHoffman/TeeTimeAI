import {canStartSimulatorRevalidation} from "./simulator-revalidation-observation";

// A provider repair may use most of the tick. Start the usual single
// revalidation loop beside it, without sharing a venue or adding capacity.
export async function runSimulatorVerificationGroups(roster:string[],groups:string[][],
  repair:(ids:string[])=>Promise<boolean>,check:(ids:string[],limit:number)=>Promise<number>,
  elapsed=()=>process.uptime()*1000) {
  const assigned=new Set<string>();
  const batches=groups.map(group=>group.filter(id=>{
    if(assigned.has(id))return false;
    assigned.add(id);
    return true;
  })).filter(group=>group.length);
  const independent=roster.filter(id=>!assigned.has(id));
  const overlapping=roster.filter(id=>assigned.has(id));
  const startChecks=async()=>independent.length && canStartSimulatorRevalidation(elapsed()) ? check(independent,2) : 0;
  const [checks,...settled]=await Promise.allSettled([
    startChecks(),...batches.map(async ids=>repair(ids)),
  ] as const);
  if(checks.status==="rejected" || settled.some(r=>r.status==="rejected"))
    throw Error("Verification group unavailable");
  // A degraded venue may need an independent restoration pair after its
  // repair group declines it. Eligibility is rechecked under the usual lock.
  const remaining=2-checks.value;
  if(overlapping.length && remaining>0 && canStartSimulatorRevalidation(elapsed()))
    await check(overlapping,remaining);
  return settled.some(r=>r.status==="fulfilled" && r.value);
}
