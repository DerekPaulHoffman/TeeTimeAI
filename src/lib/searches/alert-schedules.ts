import { startSearchSchedule } from "@/lib/automation/search-scheduler";

/** The save transaction already queued each date. Try every launch even if one
 * fails. The recovery cron can pick up any unattached rows independently. */
export async function startAlertSchedules(
  search: { id: string; occurrenceIds?: string[] }, manual = false,
) {
  const ids = search.occurrenceIds ?? [search.id];
  const results = await Promise.allSettled(ids.map(id =>
    manual ? startSearchSchedule(id, { reuseIfRecent: true }) : startSearchSchedule(id)));
  const failed = results.find(result => result.status === "rejected");
  if (failed) {
    if (manual) throw failed.reason;
    console.error("Some saved dates are waiting for workflow recovery", {
      failedCount: results.filter(result => result.status === "rejected").length,
    });
    return null;
  }
  const started = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
  return started.find(schedule => !schedule.reused) ?? started[0] ?? null;
}
