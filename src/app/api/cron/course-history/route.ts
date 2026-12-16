import { collectCourseHistory } from "@/lib/automation/course-history";
import { hasDatabaseConfig } from "@/lib/env";

export const maxDuration = 120;

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (process.env.COURSE_HISTORY_ENABLED !== "true") return Response.json({ enabled: false });
  if (!hasDatabaseConfig()) return new Response("History unavailable", { status: 503 });

  try {
    const stats = await collectCourseHistory();
    console.info("[course-history]", stats);
    return Response.json(stats);
  } catch {
    return new Response("History unavailable", { status: 503 });
  }
}
