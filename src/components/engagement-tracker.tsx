"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

import { trackWebsiteEvent } from "@/lib/engagement/client";
import { detectDiscoverySource, referralEntrySource } from "@/lib/engagement/discovery-source";

export function EngagementTracker() {
  const pathname = usePathname();
  const checkedEntry = useRef(false);

  useEffect(() => {
    if (checkedEntry.current) return;
    checkedEntry.current = true;
    const entry = referralEntrySource();
    if (entry) {
      detectDiscoverySource(entry);
      trackWebsiteEvent({ name: "referral_opened" });
    }
  }, []);

  useEffect(() => {
    trackWebsiteEvent({
      name: "page_viewed",
      page: pathname
    });
  }, [pathname]);

  useEffect(() => {
    function handleTrackedClick(event: MouseEvent) {
      const target = event.target instanceof Element ? event.target : null;
      const element = target?.closest<HTMLElement>("[data-analytics-event]");
      const name = element?.dataset.analyticsEvent;

      if (
        !element ||
        (name !== "start_search_clicked" &&
          name !== "dashboard_opened" &&
          name !== "email_preview_opened")
      ) {
        return;
      }

      const label = (element.innerText.trim() || element.getAttribute("aria-label")?.trim() || "").slice(0, 120);
      if (!label) return;
      if (name === "start_search_clicked") {
        const rawMode = element.dataset.analyticsMode;
        const mode = rawMode === "OUTDOOR" || rawMode === "SIMULATOR" ? rawMode : undefined;
        trackWebsiteEvent({ name, metadata: { label, ...(mode ? { mode } : {}) } });
        return;
      }

      trackWebsiteEvent({ name, metadata: { label } });
    }

    document.addEventListener("click", handleTrackedClick);
    return () => document.removeEventListener("click", handleTrackedClick);
  }, []);

  return null;
}
