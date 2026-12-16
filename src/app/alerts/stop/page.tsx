import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { CalendarDays, Check, CircleOff, Flag, Users } from "lucide-react";

import { confirmEmailAlertStop } from "./actions";
import {
  readEmailStopTokenForOwnerRecovery,
  verifyEmailStopToken
} from "@/lib/email/search-actions";
import {
  getEmailStopSearchSummary,
  getOwnerEmailStopSearchSummary
} from "@/lib/searches/email-actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Manage email alert",
  description: "Stop a Tee Time Spot email alert.",
  referrer: "no-referrer",
  robots: {
    index: false,
    follow: false
  }
};

type StopAlertPageProps = {
  searchParams: Promise<{
    token?: string;
    done?: string;
    invalid?: string;
  }>;
};

export default async function StopAlertPage({ searchParams }: StopAlertPageProps) {
  const params = await searchParams;

  if (params.done === "booked" || params.done === "cancelled") {
    return <StoppedState reason={params.done} />;
  }

  const previewReason = getPreviewReason(params.token);
  if (previewReason) {
    return <PreviewConfirmationState reason={previewReason} />;
  }

  const action = params.token ? safelyVerifyToken(params.token) : null;
  const recoveryAction =
    !action && params.token
      ? readEmailStopTokenForOwnerRecovery(params.token)
      : null;
  const clerkUserId = recoveryAction ? await getSignedInClerkUserId() : null;
  const selectedAction = action ?? recoveryAction;
  if (!selectedAction || params.invalid || (recoveryAction && !clerkUserId)) {
    return <InvalidState />;
  }

  const search = action
    ? await getEmailStopSearchSummary(action.searchId)
    : await getOwnerEmailStopSearchSummary(
        selectedAction.searchId,
        clerkUserId as string
      );
  if (!search) {
    return <InvalidState />;
  }

  const alreadyStopped = search.status !== "ACTIVE" && search.status !== "PAUSED";
  const booked = selectedAction.reason === "booked";
  const courseNames = search.preferences.map((preference) => preference.course.name);

  return (
    <main className="email-action-page">
      <section className="email-action-panel" aria-labelledby="stop-alert-heading">
        <div className={`email-action-icon ${booked ? "is-booked" : "is-cancelled"}`}>
          {booked ? <Flag size={26} /> : <CircleOff size={26} />}
        </div>
        <p className="eyebrow email-action-eyebrow">Tee Time Spot alert controls</p>
        <h1 id="stop-alert-heading">
          {alreadyStopped
            ? "This alert is already off."
            : booked
              ? "Nice—did you book a tee time?"
              : "Cancel this tee-time alert?"}
        </h1>
        <p className="email-action-copy">
          {alreadyStopped
            ? "We are no longer checking or sending emails for this search."
            : booked
              ? "Confirm below and we’ll mark this search complete, stop checking, and stop every email for it."
              : "Confirm below and we’ll stop checking these courses and stop every email for this search."}
        </p>
        {recoveryAction ? (
          <p className="email-action-copy">
            This older email link can no longer stop the alert by itself. Because you are signed
            in as the alert owner, you can still confirm the change below.
          </p>
        ) : null}

        <div className="email-action-summary">
          <div>
            <CalendarDays size={18} />
            <span>{search.dates.length > 1 ? "Stops all remaining dates · " : ""}{search.dates.map(formatSearchDate).join(" · ")}</span>
          </div>
          <div>
            <Users size={18} />
            <span>
              {search.players} golfer{search.players === 1 ? "" : "s"} · {formatTime(search.startTime)}–
              {formatTime(search.endTime)} course local time
            </span>
          </div>
          <p>{courseNames.join(", ")}</p>
        </div>

        {alreadyStopped ? (
          <Link className="button button-dark email-action-button" href="/">
            Back to Tee Time Spot
          </Link>
        ) : (
          <div className="email-action-buttons">
            <form action={confirmEmailAlertStop}>
              <input name="token" type="hidden" value={params.token} />
              <button
                className={`button email-action-button ${booked ? "button-primary" : "button-danger"}`}
                type="submit"
              >
                {booked ? "Yes, I booked—stop emails" : "Yes, cancel this alert"}
              </button>
            </form>
            <Link className="button button-ghost email-action-button" href="/dashboard">
              Keep this alert active
            </Link>
          </div>
        )}
      </section>
    </main>
  );
}

function PreviewConfirmationState({ reason }: { reason: "booked" | "cancelled" }) {
  const booked = reason === "booked";

  return (
    <main className="email-action-page">
      <section className="email-action-panel" aria-labelledby="preview-stop-alert-heading">
        <div className={`email-action-icon ${booked ? "is-booked" : "is-cancelled"}`}>
          {booked ? <Flag size={26} /> : <CircleOff size={26} />}
        </div>
        <p className="eyebrow email-action-eyebrow">Confirmation page preview</p>
        <h1 id="preview-stop-alert-heading">
          {booked ? "Nice—did you book a tee time?" : "Cancel this tee-time alert?"}
        </h1>
        <p className="email-action-copy">
          This is a safe preview of the confirmation step. No alert will be changed from this page.
        </p>

        <div className="email-action-summary">
          <div>
            <CalendarDays size={18} />
            <span>Wednesday, July 15, 2026</span>
          </div>
          <div>
            <Users size={18} />
            <span>2 golfers · 7:30–9:00 AM course local time</span>
          </div>
          <p>Fairview Farm Golf Course, Fairchild Wheeler Golf Course, Tashua Knolls Golf Course</p>
        </div>

        <Link className="button button-dark email-action-button" href="/email-preview">
          Back to email preview
        </Link>
      </section>
    </main>
  );
}

function StoppedState({ reason }: { reason: "booked" | "cancelled" }) {
  return (
    <main className="email-action-page">
      <section className="email-action-panel" aria-labelledby="alert-stopped-heading">
        <div className="email-action-icon is-success">
          <Check size={28} />
        </div>
        <p className="eyebrow email-action-eyebrow">Alert turned off</p>
        <h1 id="alert-stopped-heading">
          {reason === "booked" ? "Enjoy your round!" : "This alert is cancelled."}
        </h1>
        <p className="email-action-copy">
          We stopped the search and all future emails for it. You can start a new alert whenever
          you need one.
        </p>
        <Link className="button button-primary email-action-button" href="/search">
          Create another alert
        </Link>
      </section>
    </main>
  );
}

function InvalidState() {
  return (
    <main className="email-action-page">
      <section className="email-action-panel" aria-labelledby="invalid-alert-link-heading">
        <div className="email-action-icon is-cancelled">
          <CircleOff size={26} />
        </div>
        <p className="eyebrow email-action-eyebrow">Alert link unavailable</p>
        <h1 id="invalid-alert-link-heading">This link is invalid or has expired.</h1>
        <p className="email-action-copy">
          Open your dashboard to manage the alert, or use the controls in a newer Tee Time Spot
          email.
        </p>
        <Link className="button button-dark email-action-button" href="/dashboard">
          Open dashboard
        </Link>
      </section>
    </main>
  );
}

function safelyVerifyToken(token: string) {
  try {
    return verifyEmailStopToken(token);
  } catch {
    return null;
  }
}

async function getSignedInClerkUserId() {
  try {
    return (await auth()).userId;
  } catch {
    return null;
  }
}

function getPreviewReason(token?: string) {
  if (token === "preview-booked") {
    return "booked" as const;
  }
  if (token === "preview-cancelled") {
    return "cancelled" as const;
  }
  return null;
}

function formatSearchDate(date: Date) {
  return date.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC"
  });
}

function formatTime(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  return new Date(2026, 0, 1, hours, minutes).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit"
  });
}
