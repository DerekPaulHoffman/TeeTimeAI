import { googleSettings } from "@/lib/search-console/google";
import { scan } from "@/lib/search-console/scan";

export const maxDuration = 240;
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (
    !process.env.CRON_SECRET ||
    request.headers.get("authorization") !== "Bearer " + process.env.CRON_SECRET
  ) {
    return new Response("Unauthorized", { status: 401 });
  }
  const settings = googleSettings();
  if (!settings || process.env.VERCEL_ENV !== "production") return Response.json({ enabled: false });
  try {
    const result = await scan(settings);
    return Response.json(result, {
      status: ["identity", "access", "temporary"].includes(result.status) ? 503 : 200
    });
  } catch {
    return Response.json({ status: "Scan unavailable" }, { status: 503 });
  }
}
