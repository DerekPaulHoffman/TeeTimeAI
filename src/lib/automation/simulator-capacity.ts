// One turn already waits through eight local slot checks. In a multi-venue
// search the next available slot can go to another venue twice in a row.
// Only retry an unclaimed slot, never an attempted provider request.
export async function readWhenSimulatorSlotOpens<T extends { acquired: boolean }>(
  read: () => Promise<T>, signal: AbortSignal, multiVenue: boolean,
) {
  const turns = multiVenue ? 4 : 2;
  let result = await read();
  for (let turn = 1; turn < turns && !result.acquired && !signal.aborted; turn++) {
    result = await read();
  }
  return result;
}

// A full worker pool or another search holding the venue can delay a read.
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
      !unresolved.every(row => (row.outcome === "FETCH_FAILED" || row.outcome === "CHECK_PENDING") &&
        row.rank !== undefined && waiting.has(row.rank))) return null;
  return new Date(now.getTime() + 30_000);
}
