import {NextRequest,NextResponse} from "next/server";
import {z} from "zod";
import {assertAutomationRequest} from "@/lib/api/automation-auth";
import {getAutomationRuntimeVersion} from "@/lib/automation/runtime-version";
import {backgroundTarget, checkDay} from "@/lib/automation/simulator-background-check";
import {getCourseLocalDate} from "@/lib/courses/inventory-horizon";
import {prisma} from "@/lib/prisma";
import {isSimulatorModeEnabled} from "@/lib/simulators/config";
import {discoverUScheduleDefaultSimulatorBooking} from "@/lib/simulators/providers/uschedule";
import {fetchSimulatorAvailability} from "@/lib/simulators/providers";
import {runWithProviderRequestLease} from "@/lib/automation/provider-request-lease";
import {isFiveIronSource,inspectFiveIronRental} from "@/lib/automation/five-iron-recovery";
import {hostedSource,inspectHostedRental} from "@/lib/automation/hosted-simulator-rental";
import {transitionTarget} from "@/lib/automation/simulator-calendar-transition";
import {verifyAcuityCalendarRecoveryProvider} from "@/lib/automation/acuity-calendar-recovery";
import {unverifiedRental,inspectPublicRental} from "@/lib/automation/simulator-public-rental";

export const runtime="nodejs";
export const maxDuration=120;
const requestSchema=z.object({id:z.string().regex(/^c[a-z0-9]{20,32}$/),revision:z.number().int().nonnegative(),
  runtime:z.string().regex(/^[a-f0-9]{40}$/)}).strict();

// Return only a dated reader observation. No user, search, incident, delivery
// or booking writes. Never accept a URL or provider metadata from the caller.
export async function POST(request:NextRequest) {
  const denied=assertAutomationRequest(request);
  if(denied) return denied;
  const input=requestSchema.safeParse(await request.json().catch(()=>null));
  const sha=getAutomationRuntimeVersion();
  const unavailable=()=>NextResponse.json({verified:false},{status:409});
  if(!input.success || process.env.VERCEL_ENV!=="production" || !process.env.VERCEL_DEPLOYMENT_ID ||
    request.nextUrl.hostname!=="teetimespot.com" || !isSimulatorModeEnabled() || sha!==input.data.runtime) return unavailable();
  try {
    const o=await backgroundTarget(prisma,input.data.id);
    if(!o) {
      const legacy=await transitionTarget(prisma,input.data.id);
      if(legacy) {
        if(legacy.monitoringRevision!==input.data.revision) return unavailable();
        const result=await runWithProviderRequestLease("acuityscheduling.com",()=>verifyAcuityCalendarRecoveryProvider({
          offering:legacy,storedRecipe:legacy.storedRecipe,date:checkDay(legacy.course.timeZone),runtime:sha,
        }));
        return result.acquired && result.value ? NextResponse.json(result.value,{headers:{"Cache-Control":"no-store"}}) : unavailable();
      }
      const rental=await unverifiedRental(prisma,input.data.id);
      if(!rental || rental.monitoringRevision!==input.data.revision) return unavailable();
      if(hostedSource(rental)) {
        const result=await runWithProviderRequestLease("clients.uschedule.com",()=>inspectHostedRental(rental,sha));
        if(!result.acquired || !result.value) return unavailable();
        return NextResponse.json(result.value,{headers:{"Cache-Control":"no-store"}});
      }
      if(isFiveIronSource(rental.bookingUrl)) {
        const result=await runWithProviderRequestLease("api.5iron.golf",()=>inspectFiveIronRental(rental,sha));
        if(!result.acquired || !result.value) return unavailable();
        return NextResponse.json(result.value,{headers:{"Cache-Control":"no-store"}});
      }
      const result=await runWithProviderRequestLease("acuityscheduling.com",()=>inspectPublicRental(rental,sha));
      if(!result.acquired || !result.value) return unavailable();
      return NextResponse.json(result.value,{headers:{"Cache-Control":"no-store"}});
    }
    if(o.activeAccessRecipeId || o.monitoringRevision!==input.data.revision ||
       !/^https:\/\/clients\.uschedule\.com\/[a-z0-9_-]+\/booking$/.test(o.bookingUrl)) return unavailable();
    const date=checkDay(o.course.timeZone);
    const result=await runWithProviderRequestLease("clients.uschedule.com",async()=>{
      const metadata=await discoverUScheduleDefaultSimulatorBooking(o.bookingUrl,o.course.name);
      if(!metadata) return null;
      const data=await fetchSimulatorAvailability({offering:{...o,providerFamilyKey:"USCHEDULE_SIM_BOOKING",
        providerMetadata:metadata},date,timeZone:o.course.timeZone,partySize:1,durationMinutes:60});
      if(!data.complete || !data.slots.length || data.slots.some(slot=>slot.offeringId!==o.id ||
        slot.productId!==metadata.serviceId || slot.bookingUrl!==o.bookingUrl ||
        +slot.endsAt-+slot.startsAt!==3600000 || getCourseLocalDate(slot.startsAt,o.course.timeZone)!==date)) return null;
      return {metadata,proof:{observedAt:data.observedAt.toISOString(),starts:data.slots.length,date,runtime:sha,
        revision:o.monitoringRevision,offeringId:o.id,source:JSON.stringify(metadata)}};
    });
    return result.acquired && result.value ? NextResponse.json(result.value,{headers:{"Cache-Control":"no-store"}}) : unavailable();
  } catch {return unavailable();}
}
