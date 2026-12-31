import { COURSE_SUPPORT_BATCH_LEASE_MS } from "./course-support-responder-policy";

export const DEFAULT_COURSE_SUPPORT_HEARTBEAT_INTERVAL_MS = 4 * 60 * 1_000;
export const DEFAULT_COURSE_SUPPORT_LEASE_WATCH_MINUTES = 45;

// The packet is read-only. Re-reading one cannot extend the owner's time.
// Leave one minute for the next one-shot heartbeat and packet check.
export function contractRenewalTiming(leaseExpiresAt: string | null, now: number) {
  const expiry=leaseExpiresAt ? Date.parse(leaseExpiresAt) : NaN;
  if (!Number.isSafeInteger(now) || now<=0 || !Number.isFinite(expiry) ||
      new Date(expiry).toISOString()!==leaseExpiresAt || expiry<=now || expiry-now>COURSE_SUPPORT_BATCH_LEASE_MS)
    return {action:"STOP",nextPollMs:0};
  const renewBy=expiry-COURSE_SUPPORT_BATCH_LEASE_MS+DEFAULT_COURSE_SUPPORT_HEARTBEAT_INTERVAL_MS;
  const checkAt=renewBy-60_000;
  return {action:now>=checkAt?"RENEW_IF_ACTIVE":"CHECK_BEFORE_WAIT",checkAt:new Date(checkAt).toISOString(),
    renewByAt:new Date(renewBy).toISOString(),nextPollMs:Math.max(0,Math.min(60_000,checkAt-now))};
}

export async function runCourseSupportLeaseWatch(input: {
  maxMinutes?: number;
  intervalMs?: number;
  renew: (signal: AbortSignal) => Promise<{ heartbeatRecorded: boolean; leaseExpiresAt?: string | null;
    outcome?: string; stateChanged?: boolean; requiredAction?: string }>;
  onRenewed?: (input: {
    renewalCount: number;
    leaseExpiresAt?: string | null;
  }) => void;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}) {
  const maxMinutes =
    input.maxMinutes ?? DEFAULT_COURSE_SUPPORT_LEASE_WATCH_MINUTES;
  const intervalMs =
    input.intervalMs ?? DEFAULT_COURSE_SUPPORT_HEARTBEAT_INTERVAL_MS;
  if (!Number.isInteger(maxMinutes) || maxMinutes < 5 || maxMinutes > 60) {
    throw new Error("--max-minutes must be an integer from 5 through 60.");
  }
  if (
    !Number.isInteger(intervalMs) ||
    intervalMs < 60_000 ||
    intervalMs > 5 * 60_000
  ) {
    throw new Error(
      "--interval-seconds must be an integer from 60 through 300."
    );
  }

  const now = input.now ?? Date.now;
  const sleep =
    input.sleep ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  let lastClock = 0;
  const readClock = () => {
    const value = now();
    if (!Number.isSafeInteger(value) || value < lastClock) {
      throw new Error("Course-support lease watch clock is invalid; ownership is unconfirmed.");
    }
    lastClock = value;
    return value;
  };
  const deadline = readClock() + maxMinutes * 60_000;
  let renewalCount = 0;
  let expiry: number | undefined;

  // A suspended process can resume after either deadline. A previous
  // heartbeat cannot authorize another write or attest to a live lease then.
  while (true) {
    const before = readClock();
    if (expiry !== undefined && expiry <= before) {
      throw new Error("Course-support lease expired during the watch; ownership is unconfirmed.");
    }
    if (before >= deadline) break;
    // Prevent a pending read or writer retry from starting a new write
    // past the deadline. An already issued write must still settle once.
    const controller = new AbortController();
    const cutoff = Math.min(deadline, expiry ?? deadline);
    const timeout = setTimeout(() => controller.abort(new Error(
      cutoff < deadline
        ? "Course-support lease expired during the watch; ownership is unconfirmed."
        : "Course-support renewal reached the watch deadline; ownership is unconfirmed.",
    )), cutoff - before);
    let result: Awaited<ReturnType<typeof input.renew>>;
    try {
      result = await input.renew(controller.signal);
      controller.signal.throwIfAborted();
    } finally {
      clearTimeout(timeout);
    }
    if (renewalCount === 0 && result.heartbeatRecorded === false &&
        result.outcome === "implementation_path_required" && result.stateChanged === false &&
        result.requiredAction === "CLAIM_IMPLEMENTATION_PATH") {
      return { outcome: "implementation_path_required" as const, heartbeatRecorded: false,
        stateChanged: false as const, requiredAction: "CLAIM_IMPLEMENTATION_PATH" as const,
        renewalCount: 0, maxMinutes };
    }
    if (result.outcome === "writer_busy") {
      throw new Error("Course-support lease watch writer admission remained busy; ownership is unconfirmed.");
    }
    if (result.heartbeatRecorded !== true) {
      throw new Error("Course-support lease watch lost durable batch ownership.");
    }
    const received = readClock();
    if (received >= deadline) {
      throw new Error("Course-support renewal reached the watch deadline; ownership is unconfirmed.");
    }
    const stamp = typeof result.leaseExpiresAt === "string" ? Date.parse(result.leaseExpiresAt) : NaN;
    if ((result.outcome !== undefined && result.outcome !== "ready") ||
        !Number.isFinite(stamp) || stamp <= received || new Date(stamp).toISOString() !== result.leaseExpiresAt) {
      throw new Error("Course-support lease watch received no valid future expiry; ownership is unconfirmed.");
    }
    expiry = stamp;
    renewalCount += 1;
    input.onRenewed?.({
      renewalCount,
      leaseExpiresAt: result.leaseExpiresAt
    });
    const next = before + intervalMs;
    if (next >= deadline) break;
    const delay = next - readClock();
    if (delay > 0) await sleep(delay);
  }

  if (expiry === undefined || expiry <= readClock()) {
    throw new Error("Course-support lease expired during the watch; ownership is unconfirmed.");
  }
  return {
    outcome: "lease_watch_complete" as const,
    heartbeatRecorded: true,
    leaseExpiresAt: new Date(expiry).toISOString(),
    renewalCount,
    maxMinutes
  };
}
