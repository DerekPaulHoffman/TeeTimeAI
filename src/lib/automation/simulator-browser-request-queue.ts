type RequestLease = <T>(hostname: string, work: () => Promise<T>) => Promise<
  { acquired: true; value: T } | { acquired: false }
>;
type PendingRequest = {
  hostname: string;
  assetOrigin?: string;
  signal: AbortSignal;
  work: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

function waitForCapacity(signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const finish = () => { signal.removeEventListener("abort", abort); resolve(); };
    const timer = setTimeout(finish, 500);
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** Queue this browser's resources before claiming the shared one-host/two-global
 * leases. A busy lease is backpressure, not a failed public page. The caller's
 * original response/session signal bounds both queued and capacity-waiting work.
 */
export function createSimulatorBrowserRequestQueue(lease: RequestLease, signal: AbortSignal) {
  const pending: PendingRequest[] = [];
  const activeHosts = new Set<string>();
  const idle = new Set<() => void>();
  const notifyIdle = () => {
    if (pending.length || activeHosts.size) return;
    for (const resolve of idle) resolve();
    idle.clear();
  };
  const abortPending = () => {
    for (const request of pending.splice(0)) request.reject(signal.reason);
    notifyIdle();
  };
  signal.addEventListener("abort", abortPending, { once: true });

  const execute = async (request: PendingRequest) => {
    const batch: Array<{ request: PendingRequest; value: unknown }> = [];
    try {
      for (;;) {
        request.signal.throwIfAborted();
        const result = await lease(request.hostname, async () => {
          // Cancellation while the durable lease was being acquired must not
          // start another provider request; the lease helper still releases it.
          request.signal.throwIfAborted();
          const started = Date.now();
          const first = await request.work();
          // Only already-authorized scripts and styles from the same origin
          // can share a short turn. Finish one body before starting another.
          // Never wait for new work or pass a queued document or data read.
          while (request.assetOrigin && batch.length < 3 && Date.now() - started < 1_500 && !signal.aborted) {
            const index = pending.findIndex(next => next.hostname === request.hostname);
            if (index < 0 || pending[index].assetOrigin !== request.assetOrigin) break;
            const [next] = pending.splice(index, 1);
            try {
              next.signal.throwIfAborted();
              batch.push({ request: next, value: await next.work() });
            } catch (error) {
              next.reject(error);
              break;
            }
          }
          return first;
        });
        // Don't publish a successful response until lease release succeeds.
        if (result.acquired) for (const entry of batch) {
          if (entry.request.signal.aborted) entry.request.reject(entry.request.signal.reason);
          else entry.request.resolve(entry.value);
        }
        request.signal.throwIfAborted();
        if (result.acquired) { request.resolve(result.value); return; }
        await waitForCapacity(request.signal);
      }
    } catch (error) {
      for (const entry of batch) entry.request.reject(error);
      request.reject(error);
    }
    finally { activeHosts.delete(request.hostname); drain(); notifyIdle(); }
  };

  const drain = () => {
    if (signal.aborted) { abortPending(); return; }
    while (activeHosts.size < 2) {
      // Preserve per-host order without letting that host block another lane.
      const index = pending.findIndex(request => !activeHosts.has(request.hostname));
      if (index < 0) return;
      const [request] = pending.splice(index, 1);
      if (request.signal.aborted) { request.reject(request.signal.reason); continue; }
      activeHosts.add(request.hostname);
      void execute(request);
    }
  };

  return {
    run<T>(hostname: string, work: () => Promise<T>, requestSignal?: AbortSignal, assetOrigin?: string): Promise<T> {
      const combined = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
      combined.throwIfAborted();
      return new Promise<T>((resolve, reject) => {
        pending.push({ hostname: hostname.toLowerCase(), assetOrigin, signal: combined, work, resolve: value => resolve(value as T), reject });
        drain();
      });
    },
    dispose() { signal.removeEventListener("abort", abortPending); },
    // Browser response bodies can be consumed before the route callback has
    // finished releasing its durable lease. A short-lived helper must await
    // those callbacks after closing the browser and before reporting success.
    waitForIdle(): Promise<void> {
      if (!pending.length && !activeHosts.size) return Promise.resolve();
      return new Promise(resolve => { idle.add(resolve); });
    },
  };
}
