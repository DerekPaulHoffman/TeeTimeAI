import {NextRequest,NextResponse} from "next/server";
import {z} from "zod";
import {assertAutomationRequest} from "@/lib/api/automation-auth";
import {getAutomationRuntimeVersion} from "@/lib/automation/runtime-version";
import {prisma} from "@/lib/prisma";
import {isSimulatorModeEnabled} from "@/lib/simulators/config";
import {currentSimulatorRevalidationTarget,verifySimulatorRevalidationProvider} from "@/lib/automation/simulator-revalidation";

export const runtime="nodejs";
export const maxDuration=120;
const schema=z.object({id:z.string().regex(/^c[a-z0-9]{20,32}$/),revision:z.number().int().nonnegative(),
  reservationId:z.string().regex(/^simulator-revalidation-[a-f0-9-]{36}$/),runtime:z.string().regex(/^[a-f0-9]{40}$/)}).strict();
export async function POST(request:NextRequest) {
  const denied=assertAutomationRequest(request);
  if(denied) return denied;
  const input=schema.safeParse(await request.json().catch(()=>null));
  const unavailable=()=>NextResponse.json({verified:false},{status:409,headers:{"Cache-Control":"no-store"}});
  if(!input.success || request.nextUrl.hostname!=="teetimespot.com" || process.env.VERCEL_ENV!=="production" ||
      !process.env.VERCEL_DEPLOYMENT_ID || getAutomationRuntimeVersion()!==input.data.runtime || !isSimulatorModeEnabled()) return unavailable();
  try {
    const load=()=>prisma.$transaction(tx=>currentSimulatorRevalidationTarget(tx,input.data),{timeout:10000});
    const current=await load();
    if (!current || current.reservation.transport!=="DIRECT_PUBLIC") return unavailable();
    const observation=await verifySimulatorRevalidationProvider(current,{signal:request.signal});
    if (!await load()) return unavailable();
    return NextResponse.json(observation,{headers:{"Cache-Control":"no-store"}});
  } catch {return unavailable();}
}
