// Budget one minute for a legacy alarm and 30 seconds for workflow startup,
// rendering and persistence. Five seconds missed the alarm on live checks.
// Keep explicit slower schedules unchanged. The same boundary must release
// consumed evidence, or a wake can silently reuse the previous observation.
export function readerRefreshAfterMs(cadenceMinutes: number) {
  return cadenceMinutes === 5 ? 210_000 : cadenceMinutes * 60_000;
}
