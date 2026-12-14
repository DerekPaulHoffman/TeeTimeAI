"use client";

import { useEffect, useState } from "react";
import { formatObservationDateTime } from "@/lib/dates/observation-date-time";

// Use the server's observation clock even on phones with an inaccurate clock.
export function AlertCheckTiming({ observed, due, zone, retry = false }: {
  observed: number; due: number; zone: string; retry?: boolean;
}) {
  const [clock, setClock] = useState({ observed, elapsed: 0 });
  const remaining = due - observed - (clock.observed === observed ? clock.elapsed : 0);
  useEffect(() => {
    const start = performance.now();
    const timer = window.setInterval(() => {
      const elapsed = performance.now() - start;
      setClock({ observed, elapsed });
      if (elapsed >= due - observed) window.clearInterval(timer);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [observed, due]);
  const stamp = formatObservationDateTime(new Date(due), zone);
  const label = retry ? "Next attempt" : "Next check";
  return <time dateTime={new Date(due).toISOString()} title={stamp}>
    {remaining <= 0 ? label + " due now" :
      remaining <= 60_000 ? label + " within a minute" :
      remaining <= 15 * 60_000 ? label + " in about " + Math.ceil(remaining / 60_000) + " minutes" :
      label + " " + stamp}
  </time>;
}
