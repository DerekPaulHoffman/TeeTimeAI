// The five-minute target is between observations. Budget up to a minute for
// the signed reader alarm plus five seconds for workflow and queue startup.
// Keep explicit slower schedules unchanged. The same boundary must release
// consumed evidence, or a wake can silently reuse the previous observation.
export function readerRefreshAfterMs(cadenceMinutes: number) {
  return cadenceMinutes === 5 ? 235_000 : cadenceMinutes * 60_000;
}
