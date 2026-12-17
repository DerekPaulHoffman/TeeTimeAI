// Leave 45 seconds for scheduling, pickup and rendering before the four-minute
// goal. A live browser check took nearly 38 seconds after the scheduled wake.
// Keep explicit slower schedules unchanged. The same boundary must release
// consumed evidence, or a wake can silently reuse the previous observation.
export function readerRefreshAfterMs(cadenceMinutes: number) {
  return cadenceMinutes === 5 ? 195_000 : cadenceMinutes * 60_000;
}
