"use client";

import { Share2 } from "lucide-react";
import { useState } from "react";

import { trackWebsiteEvent } from "@/lib/engagement/client";
import { friendInviteUrl } from "@/lib/engagement/discovery-source";
import styles from "./invite-golf-buddy.module.css";

export function InviteGolfBuddy({ footer = false }: { footer?: boolean }) {
  const [outcome, setOutcome] = useState<"idle" | "manual" | "copied" | "shared">("idle");

  async function invite() {
    setOutcome("idle");
    // Never share the current URL, the receipt, or any data from a saved alert.
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: "Tee Time Spot",
          text: "Want to play? Set a free tee time alert and get an email when a matching time opens. You book directly with the course.",
          url: friendInviteUrl
        });
      } catch (error) {
        if (typeof error === "object" && error && "name" in error && error.name === "AbortError") return;
        setOutcome("manual");
        return;
      }
      setOutcome("shared");
      trackWebsiteEvent({ name: "referral_shared" });
      return;
    }

    try {
      await navigator.clipboard.writeText(friendInviteUrl);
    } catch {
      setOutcome("manual");
      return;
    }
    setOutcome("copied");
    trackWebsiteEvent({ name: "referral_link_copied" });
  }

  return (
    <div className={footer ? styles.footer : styles.invite}>
      <button type="button" onClick={invite}>
        <Share2 aria-hidden="true" size={16} />
        {footer ? "Share Tee Time Spot" : "Invite a golf buddy"}
      </button>
      <span role="status">
        {outcome === "shared" && "Only the public site link was shared."}
        {outcome === "copied" && "Invite link copied. Paste it into your group chat."}
        {outcome === "manual" && (
          <label>
            Copy this public invite link
            <input readOnly value={friendInviteUrl} onFocus={event => event.currentTarget.select()} />
          </label>
        )}
      </span>
    </div>
  );
}
