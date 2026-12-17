// A full local worker pool is not a failed request to the booking site.
// Give a five-minute search another turn soon when that is all it needs.
// Keep normal backoff for a real provider failure or an unfinished browser job.
export function simulatorCapacityRetryAt(
  cadenceMinutes: number,
  results: readonly { rank?: number; outcome: string }[],
  waiting: ReadonlySet<number>,
  now: Date,
) {
  if (cadenceMinutes !== 5 || !waiting.size) return null;
  const unresolved = results.filter(row => row.outcome !== "MATCH_FOUND" && row.outcome !== "NO_MATCH");
  if (unresolved.length !== waiting.size ||
      !unresolved.every(row => row.outcome === "FETCH_FAILED" && row.rank !== undefined && waiting.has(row.rank))) return null;
  return new Date(now.getTime() + 30_000);
}
