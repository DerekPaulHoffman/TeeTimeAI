import type { WebsiteEventInput } from "./engagement";
import { detectDiscoverySource } from "./discovery-source";
import { sanitizePagePath } from "./page-path";
import { detectWebsiteTrafficClass } from "./traffic-class";

const visitKey = "tee-time-spot:visit";
const idleLimit = 30 * 60_000;

// No cookie, localStorage, account identifier or fingerprint. If storage is
// blocked, keep aggregate measurement and leave the journey unknown.
function nextVisitEvent(name: WebsiteEventInput["name"]) {
  try {
    const now = Date.now();
    const prior = JSON.parse(window.sessionStorage.getItem(visitKey) ?? "null");
    const active = prior && typeof prior.id === "string" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(prior.id) &&
      Number.isSafeInteger(prior.seq) && prior.seq > 0 && prior.seq < 100000 &&
      prior.start <= prior.last && prior.last <= now && now - prior.last < idleLimit &&
      now - prior.start < 4 * 60 * 60_000;
    const id = active ? prior.id : crypto.randomUUID();
    const seq = active ? prior.seq + 1 : 1;
    const pending = name === "alert_sign_in_clicked" ||
      (active && prior.pending === true && name !== "alert_sign_in_completed");
    window.sessionStorage.setItem(visitKey, JSON.stringify({
      id, seq, start: active ? prior.start : now, last: now, pending
    }));
    return { id, seq };
  } catch {
    return undefined;
  }
}

export function recordSignInReturn() {
  try {
    const prior = JSON.parse(window.sessionStorage.getItem(visitKey) ?? "null");
    if (prior?.pending && Date.now() - prior.last < idleLimit && Date.now() - prior.start < 4 * 60 * 60_000) {
      trackWebsiteEvent({ name: "alert_sign_in_completed" });
    }
  } catch {
    // Optional measurement.
  }
}

export function trackWebsiteEvent(event: WebsiteEventInput) {
  const trafficClass = detectWebsiteTrafficClass();
  const payload = JSON.stringify({
    ...event,
    page: sanitizePagePath(event.page) ?? getCurrentPage(),
    discoverySource: detectDiscoverySource(),
    trafficClass,
    visit: trafficClass === "PUBLIC" ? nextVisitEvent(event.name) : undefined
  });

  if (typeof navigator !== "undefined" && "sendBeacon" in navigator) {
    try {
      const blob = new Blob([payload], { type: "application/json" });
      if (navigator.sendBeacon("/api/analytics/events", blob)) {
        return;
      }
    } catch {
      // Fall through to a keepalive request when beacon queuing is unavailable.
    }
  }

  void fetch("/api/analytics/events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: payload,
    keepalive: true
  }).catch(() => {
    // Analytics should never block the product workflow.
  });
}

function getCurrentPage() {
  if (typeof window === "undefined") {
    return undefined;
  }

  return sanitizePagePath(window.location.pathname);
}
