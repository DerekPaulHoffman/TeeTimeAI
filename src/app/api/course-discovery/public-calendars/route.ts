import type { NextRequest } from "next/server";
import { z } from "zod";
import { discoveryRequest } from "../_shared";
import { calendarReport } from "@/lib/simulators/browser-calendar";
import { nextPublicCalendar, settlePublicCalendar } from "@/lib/simulators/browser-calendar-service";

export const runtime = "nodejs";
const schema = z.union([z.object({ next: z.literal(true) }).strict(), calendarReport]);
export async function POST(request: NextRequest) {
  return discoveryRequest(request, schema, async (input) => {
    if ("next" in input) return nextPublicCalendar();
    return settlePublicCalendar(input);
  });
}
