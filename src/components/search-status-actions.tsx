"use client";

import { type DragEvent, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertDatePicker } from "./alert-date-picker";
import { getMinimumSearchDateInputValue } from "@/lib/dates/local-date";
import { formatAlertDates } from "@/lib/searches/alert-dates";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  CircleAlert,
  CirclePause,
  Clock3,
  GripVertical,
  Pencil,
  Play,
  RefreshCw,
  Save,
  Trash2,
  X
} from "lucide-react";

import {
  MAX_ADDITIONAL_ALERT_EMAILS,
  MAX_PLAYERS_PER_SEARCH
} from "@/lib/validation/search-constraints";
import type { SearchMode } from "@/lib/searches/search-mode";

type SearchStatus = "ACTIVE" | "PAUSED" | "COMPLETED" | "CANCELLED";
type SearchCheckStatus = "IDLE" | "QUEUED" | "CHECKING" | "WAITING" | "FAILED" | "STOPPED";
type CoursePreferenceFormValue = {
  courseName: string;
  id: string;
  rank: number;
};

export function SearchStatusActions({
  mode = "OUTDOOR",
  searchId,
  windowEnded = false,
  status,
  initialDate,
  initialDates,
  courseTimeZones,
  initialStartTime,
  initialEndTime,
  initialUserTimeZone,
  initialPlayers,
  initialRequestedLayoutHoles,
  initialAdditionalEmails,
  initialMuteReopenedTimes = false,
  initialCheckStatus,
  initialScheduleVersion,
  initialLastCheckedAt,
  initialNextCheckAt,
  availabilityRefreshAt,
  availabilityRefreshDelayMs,
  initialCoursePreferences
}: {
  mode?: SearchMode;
  searchId: string;
  windowEnded?: boolean;
  status: SearchStatus;
  initialDate: string;
  initialDates?: string[];
  courseTimeZones?: string[];
  initialStartTime: string;
  initialEndTime: string;
  initialUserTimeZone: string;
  initialPlayers: number;
  initialRequestedLayoutHoles: 9 | 18 | null;
  initialAdditionalEmails: string[];
  initialMuteReopenedTimes?: boolean;
  initialCheckStatus: SearchCheckStatus;
  initialScheduleVersion?: number;
  initialLastCheckedAt: string | null;
  initialNextCheckAt: string | null;
  availabilityRefreshAt?: string | null;
  availabilityRefreshDelayMs?: number;
  initialCoursePreferences: CoursePreferenceFormValue[];
}) {
  const router = useRouter();
  const midnightHelpId = useId();
  const dateId = useId();
  const [pending, setPending] = useState(false);
  const [removalRequested, setRemovalRequested] = useState(false);
  const removeButtonRef = useRef<HTMLButtonElement>(null);
  const keepButtonRef = useRef<HTMLButtonElement>(null);
  const serverStateKey = JSON.stringify([
    searchId,
    status,
    initialScheduleVersion,
    initialCheckStatus,
    initialLastCheckedAt,
    initialNextCheckAt,
    getSavedForm()
  ]);
  const [optimisticStatus, setOptimisticStatus] = useState<{
    serverStateKey: string;
    value: SearchStatus;
  } | null>(null);
  const [optimisticCheckStatus, setOptimisticCheckStatus] = useState<{
    serverStateKey: string;
    value: SearchCheckStatus;
  } | null>(null);
  // Optimistic feedback belongs to the server snapshot that requested it.
  // A newer lifecycle, intent, or check clock immediately supersedes it.
  const localStatus = optimisticStatus?.serverStateKey === serverStateKey
    ? optimisticStatus.value : status;
  const localCheckStatus = localStatus !== "ACTIVE"
    ? "STOPPED"
    : optimisticCheckStatus?.serverStateKey === serverStateKey
      ? optimisticCheckStatus.value : initialCheckStatus;
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draggedPreferenceId, setDraggedPreferenceId] = useState<string | null>(null);
  const [dropTargetPreferenceId, setDropTargetPreferenceId] = useState<string | null>(null);
  const [form, setForm] = useState(getSavedForm);

  function getSavedForm() {
    return {
      date: initialDate,
      dates: initialDates,
      startTime: initialStartTime,
      endTime: initialEndTime,
      userTimeZone: initialUserTimeZone,
      players: initialPlayers,
      requestedLayoutHoles: initialRequestedLayoutHoles,
      additionalEmails: initialAdditionalEmails.join("\n"),
      ...(mode === "OUTDOOR" ? { muteReopenedTimes: initialMuteReopenedTimes } : {}),
      coursePreferences: [...initialCoursePreferences].sort((a, b) => a.rank - b.rank)
    };
  }

  useEffect(() => {
    if (removalRequested) keepButtonRef.current?.focus();
  }, [removalRequested]);

  useEffect(() => {
    if (localStatus !== "ACTIVE" || !availabilityRefreshAt) return;
    const remaining = availabilityRefreshDelayMs ?? Date.parse(availabilityRefreshAt) - Date.now();
    if (!Number.isFinite(remaining)) return;
    const refreshAt = performance.now() + Math.max(0, remaining);
    const maxDelay = 2 ** 31 - 1;
    let timeout: number;
    function scheduleRefresh() {
      const delay = Math.max(0, Math.ceil(refreshAt - performance.now()));
      timeout = window.setTimeout(delay > maxDelay ? scheduleRefresh : () => router.refresh(), Math.min(delay, maxDelay));
    }
    scheduleRefresh();
    return () => window.clearTimeout(timeout);
  }, [localStatus, router, availabilityRefreshAt, availabilityRefreshDelayMs]);

  useEffect(() => {
    if (localStatus !== "ACTIVE" ||
        (localCheckStatus !== "QUEUED" && localCheckStatus !== "CHECKING")) {
      return;
    }

    const interval = window.setInterval(() => router.refresh(), 2500);
    return () => window.clearInterval(interval);
  }, [localStatus, localCheckStatus, router]);

  async function checkNow() {
    setPending(true);
    setError(null);
    const response = await fetch(`/api/searches/${searchId}/check`, {
      method: "POST"
    });

    if (response.ok) {
      setOptimisticCheckStatus({ serverStateKey, value: "CHECKING" });
      router.refresh();
    } else {
      setError(await readError(response, "Could not check this search."));
    }
    setPending(false);
  }

  async function update(status: SearchStatus) {
    setPending(true);
    setError(null);
    const response = await fetch(`/api/searches/${searchId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status })
    });

    if (response.ok) {
      setOptimisticStatus({ serverStateKey, value: status });
      if (status === "ACTIVE") {
        setOptimisticCheckStatus({ serverStateKey, value: "QUEUED" });
      }
      router.refresh();
    } else {
      setError(await readError(response, "Could not update search."));
    }
    setPending(false);
  }

  async function saveDetails() {
    setPending(true);
    setError(null);
    const response = await fetch(`/api/searches/${searchId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...form,
        ...(mode === "SIMULATOR" ? { mode, requestedLayoutHoles: null } : {}),
        additionalEmails: parseAdditionalEmails(form.additionalEmails),
        coursePreferences: form.coursePreferences.map((preference, index) => ({
          id: preference.id,
          rank: index + 1
        }))
      })
    });

    if (response.ok) {
      setEditing(false);
      router.refresh();
    } else {
      setError(await readError(response, "Could not save changes."));
    }
    setPending(false);
  }

  async function removeSearch() {
    if (!removalRequested || pending) return;

    setPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/searches/${searchId}`, { method: "DELETE" });
      if (response.ok) {
        setRemovalRequested(false);
        router.refresh();
      } else {
        setError(await readError(response, "Could not remove search."));
      }
    } catch {
      setError("Could not remove search. Please try again.");
    } finally {
      setPending(false);
    }
  }

  function moveCoursePreference(index: number, direction: -1 | 1) {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= form.coursePreferences.length) {
      return;
    }

    setForm((currentForm) => ({
      ...currentForm,
      coursePreferences: reorderCoursePreferences(
        currentForm.coursePreferences,
        index,
        nextIndex
      )
    }));
  }

  function startCourseDrag(
    event: DragEvent<HTMLDivElement>,
    preference: CoursePreferenceFormValue
  ) {
    if (pending) {
      event.preventDefault();
      return;
    }

    setDraggedPreferenceId(preference.id);
    setDropTargetPreferenceId(preference.id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", preference.id);
  }

  function updateCourseDropTarget(
    event: DragEvent<HTMLDivElement>,
    preference: CoursePreferenceFormValue
  ) {
    if (!draggedPreferenceId) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dropTargetPreferenceId !== preference.id) {
      setDropTargetPreferenceId(preference.id);
    }
  }

  function dropCoursePreference(
    event: DragEvent<HTMLDivElement>,
    toPreference: CoursePreferenceFormValue
  ) {
    event.preventDefault();
    const fromPreferenceId = event.dataTransfer.getData("text/plain") || draggedPreferenceId;
    setDraggedPreferenceId(null);
    setDropTargetPreferenceId(null);

    if (!fromPreferenceId || fromPreferenceId === toPreference.id) {
      return;
    }

    setForm((currentForm) => {
      const fromIndex = currentForm.coursePreferences.findIndex(
        (preference) => preference.id === fromPreferenceId
      );
      const toIndex = currentForm.coursePreferences.findIndex(
        (preference) => preference.id === toPreference.id
      );

      if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) {
        return currentForm;
      }

      return {
        ...currentForm,
        coursePreferences: reorderCoursePreferences(
          currentForm.coursePreferences,
          fromIndex,
          toIndex
        )
      };
    });
  }

  const checkStatusDisplay = getCheckStatusDisplay(
    localCheckStatus,
    initialLastCheckedAt,
    initialNextCheckAt,
    initialUserTimeZone,
    localStatus,
    mode
  );

  return (
    <div className={`search-actions${editing ? " is-editing" : ""}`}>
      {editing ? (
        <div className={`queue-edit-form${mode === "SIMULATOR" ? " is-simulator" : ""}`}>
          <div>
            <label htmlFor={dateId}>Date</label>
            <AlertDatePicker
              id={dateId}
              min={getMinimumSearchDateInputValue(new Date(), courseTimeZones, mode === "SIMULATOR")}
              value={form.date}
              dates={form.dates}
              onChange={date => setForm({ ...form, date, dates: initialDates ? [date] : undefined })}
              onDatesChange={dates => setForm({ ...form, date: dates[0], dates })}
            />
            {form.dates && form.dates.length > 1 && <span className="field-hint">{formatAlertDates(form.dates)}</span>}
          </div>
          <label>
            Start
            <input
              type="time"
              value={form.startTime}
              onChange={(event) => setForm({ ...form, startTime: event.target.value })}
            />
          </label>
          <label>
            End
            <input
              type="time"
              value={mode === "SIMULATOR" && form.endTime === "24:00" ? "00:00" : form.endTime}
              onChange={(event) => setForm({ ...form, endTime: mode === "SIMULATOR" && event.target.value === "00:00" ? "24:00" : event.target.value })}
              aria-describedby={mode === "SIMULATOR" ? midnightHelpId : undefined}
            />
            {mode === "SIMULATOR" ? <span className="field-hint" id={midnightHelpId}>00:00 means midnight at end of selected date.</span> : null}
          </label>
          <label>
            Players
            <select
              value={form.players}
              onChange={(event) => setForm({ ...form, players: Number(event.target.value) })}
            >
              {Array.from({ length: MAX_PLAYERS_PER_SEARCH }, (_, index) => index + 1).map((count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </select>
          </label>
          {mode === "OUTDOOR" ? <label>
            Course layout
            <select
              value={form.requestedLayoutHoles ?? "any"}
              onChange={(event) =>
                setForm({
                  ...form,
                  requestedLayoutHoles:
                    event.target.value === "any"
                      ? null
                      : Number(event.target.value) as 9 | 18
                })
              }
            >
              <option value="any">Any layout</option>
              <option value="9">9-hole</option>
              <option value="18">18-hole</option>
            </select>
          </label> : null}
          {form.coursePreferences.length > 1 ? (
            <div className="queue-priority-editor">
              <div>
                <strong>Course priority</strong>
                <span className="field-hint">
                  Put the courses you care about most at the top.
                </span>
              </div>
              <div className="queue-priority-list" role="list">
                {form.coursePreferences.map((preference, index) => (
                  <div
                    aria-label={`Priority ${index + 1}: ${preference.courseName}`}
                    className={[
                      "queue-priority-row",
                      draggedPreferenceId === preference.id ? "is-dragging" : "",
                      dropTargetPreferenceId === preference.id ? "is-drop-target" : ""
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    draggable={!pending}
                    key={preference.id}
                    onDragEnd={() => {
                      setDraggedPreferenceId(null);
                      setDropTargetPreferenceId(null);
                    }}
                    onDragOver={(event) => updateCourseDropTarget(event, preference)}
                    onDragStart={(event) => startCourseDrag(event, preference)}
                    onDrop={(event) => dropCoursePreference(event, preference)}
                    role="listitem"
                    title="Drag to reorder"
                  >
                    <span className="queue-priority-drag-handle" aria-hidden="true">
                      <GripVertical size={16} />
                    </span>
                    <span className="course-rank-number">{index + 1}</span>
                    <span className="queue-priority-name">{preference.courseName}</span>
                    <div className="queue-priority-controls">
                      <button
                        aria-label={`Move ${preference.courseName} up`}
                        className="button button-ghost dashboard-icon-button"
                        disabled={pending || index === 0}
                        onClick={() => moveCoursePreference(index, -1)}
                        title={`Move ${preference.courseName} up`}
                        type="button"
                      >
                        <ArrowUp size={16} />
                      </button>
                      <button
                        aria-label={`Move ${preference.courseName} down`}
                        className="button button-ghost dashboard-icon-button"
                        disabled={pending || index === form.coursePreferences.length - 1}
                        onClick={() => moveCoursePreference(index, 1)}
                        title={`Move ${preference.courseName} down`}
                        type="button"
                      >
                        <ArrowDown size={16} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {mode === "OUTDOOR" ? (
            <label className="queue-edit-repeats">
              <input type="checkbox" checked={form.muteReopenedTimes ?? false}
                onChange={event => setForm({ ...form, muteReopenedTimes: event.target.checked })} />
              <span>Skip repeat emails for times we already sent
                <small>Everyone on this alert still gets new tee times. Reopened times stay on the dashboard.</small>
              </span>
            </label>
          ) : null}
          <label className="queue-edit-emails">
            Extra emails
            <textarea
              rows={3}
              value={form.additionalEmails}
              placeholder="friend@example.com"
              onChange={(event) =>
                setForm({ ...form, additionalEmails: event.target.value })
              }
            />
            <span className="field-hint">
              Up to {MAX_ADDITIONAL_ALERT_EMAILS} more recipients, one per line or comma.
            </span>
          </label>
          <div className="inline-actions queue-edit-actions">
            <button
              className="button button-dark"
              type="button"
              onClick={saveDetails}
              disabled={pending}
              title="Save search changes"
            >
              <Save size={16} />
              Save
            </button>
            <button
              className="button button-ghost"
              type="button"
              onClick={() => setEditing(false)}
              disabled={pending}
              title="Cancel editing"
            >
              <X size={16} />
              Close
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="inline-actions dashboard-action-row">
            {(!initialDates || localStatus === "ACTIVE" || localStatus === "PAUSED") && <button
              className="button button-ghost dashboard-edit-button"
              type="button"
              onClick={() => {
                setForm(getSavedForm());
                setEditing(true);
              }}
              disabled={pending}
              title="Edit search"
            >
              <Pencil size={16} />
              Edit
            </button>}
            {localStatus === "ACTIVE" ? (
              <button
                className="button button-ghost dashboard-check-button"
                type="button"
                onClick={checkNow}
                disabled={
                  pending || localCheckStatus === "QUEUED" || localCheckStatus === "CHECKING"
                }
                title="Check these courses now"
              >
                <RefreshCw
                  className={
                    localCheckStatus === "QUEUED" || localCheckStatus === "CHECKING"
                      ? "is-spinning"
                      : ""
                  }
                  size={16}
                />
                {localCheckStatus === "QUEUED" || localCheckStatus === "CHECKING"
                  ? "Checking"
                  : "Check now"}
              </button>
            ) : null}
            {localStatus === "ACTIVE" ? (
              <button
                className="button button-ghost dashboard-icon-button"
                type="button"
                onClick={() => update("PAUSED")}
                disabled={pending}
                aria-label="Pause notifications"
                title="Pause notifications"
              >
                <CirclePause size={16} />
                Pause
              </button>
            ) : localStatus === "PAUSED" ? (
              <button
                className="button button-ghost dashboard-icon-button"
                type="button"
                onClick={() => update("ACTIVE")}
                disabled={pending || windowEnded}
                aria-label="Resume notifications"
                title={windowEnded ? "Edit the date before resuming" : "Resume notifications"}
              >
                <Play size={16} />
                Resume
              </button>
            ) : null}
            <button
              className="button button-ghost dashboard-icon-button"
              type="button"
              onClick={() => setRemovalRequested(true)}
              disabled={pending}
              ref={removeButtonRef}
              aria-label="Remove alert"
              title="Remove alert"
            >
              <Trash2 size={16} />
            </button>
          </div>
          {removalRequested ? (
            <div className="search-check-status" role="group" aria-label="Confirm alert removal">
              <div>
                <strong>{mode === "SIMULATOR" ? "Remove this simulator alert?" : "Remove this tee-time alert?"}</strong>
                <p>{initialDates && initialDates.length > 1
                  ? "This removes all dates and stops every notification for this alert."
                  : "Checks and notifications for this alert will stop."}</p>
                <div className="inline-actions">
                  <button className="button button-ghost" type="button" disabled={pending} ref={keepButtonRef}
                    onClick={() => { setRemovalRequested(false); removeButtonRef.current?.focus(); }}>
                    Keep alert
                  </button>
                  <button className="button button-dark" type="button" disabled={pending} onClick={removeSearch}>
                    {pending ? "Removing…" : "Confirm removal"}
                  </button>
                </div>
              </div>
            </div>
          ) : null}
          {initialAdditionalEmails.length > 0 ? (
            <p className="meta recipient-count">
              {initialAdditionalEmails.length} extra recipient
              {initialAdditionalEmails.length === 1 ? "" : "s"}
            </p>
          ) : null}
          <div
            aria-live="polite"
            className={`search-check-status is-${checkStatusDisplay.tone}`}
            role="status"
          >
            <span className="search-check-status-icon" aria-hidden="true">
              {checkStatusDisplay.tone === "checking" ? (
                <RefreshCw className="is-spinning" size={18} />
              ) : checkStatusDisplay.tone === "updated" ? (
                <CheckCircle2 size={18} />
              ) : checkStatusDisplay.tone === "error" ? (
                <CircleAlert size={18} />
              ) : (
                <Clock3 size={18} />
              )}
            </span>
            <span className="search-check-status-copy">
              <strong>{windowEnded && localStatus === "PAUSED" ? "This date has passed" : checkStatusDisplay.title}</strong>
              <span>{windowEnded && localStatus === "PAUSED" ? "Edit this alert to choose a future date before resuming notifications, or remove it to free an alert slot." : checkStatusDisplay.detail}</span>
              {checkStatusDisplay.timing ? (
                <span className="search-check-status-timing">
                  {checkStatusDisplay.timing}
                </span>
              ) : null}
            </span>
          </div>
        </>
      )}
      {error ? <p className="meta queue-action-error">{error}</p> : null}
    </div>
  );
}

function getCheckStatusDisplay(
  status: SearchCheckStatus,
  lastCheckedAt: string | null,
  nextCheckAt: string | null,
  timeZone: string,
  lifecycleStatus: SearchStatus,
  mode: SearchMode
) {
  if (lifecycleStatus !== "ACTIVE" || status === "STOPPED") {
    return {
      tone: "paused",
      title: lifecycleStatus === "PAUSED"
        ? "Automatic checks are paused"
        : "Automatic checks have stopped",
      detail: lifecycleStatus === "PAUSED"
        ? "Resume this search whenever you want us to start checking again."
        : lifecycleStatus === "COMPLETED"
          ? "This alert is completed and is no longer checking for tee times."
          : lifecycleStatus === "CANCELLED"
            ? "This alert is cancelled and is no longer checking for tee times."
            : "This alert is not checking for tee times right now.",
      timing: lastCheckedAt
        ? `Last checked: ${formatCheckTimestamp(lastCheckedAt, timeZone)}`
        : null
    } as const;
  }
  if (status === "QUEUED" || status === "CHECKING") {
    return {
      tone: "checking",
      title: "We’re checking for tee times",
      detail:
        "We’re checking the official course sites now. This page will update automatically when we finish.",
      timing: lastCheckedAt
        ? `Previous check: ${formatCheckTimestamp(lastCheckedAt, timeZone)}`
        : null
    } as const;
  }
  if (status === "FAILED") {
    return {
      tone: "error",
      title: "We couldn’t finish the latest check",
      detail: "Your search is still active and we’ll try the official course sites again.",
      timing: nextCheckAt
        ? `Next attempt: ${formatCheckTimestamp(nextCheckAt, timeZone)}`
        : lastCheckedAt
          ? `Last attempt: ${formatCheckTimestamp(lastCheckedAt, timeZone)}`
          : null
    } as const;
  }
  if (lastCheckedAt) {
    return {
      tone: "updated",
      title: mode === "SIMULATOR" ? "Check complete" : "Tee times updated",
      detail: `Last checked ${formatCheckTimestamp(lastCheckedAt, timeZone)}.`,
      timing: nextCheckAt
        ? `Next check: ${formatCheckTimestamp(nextCheckAt, timeZone)}`
        : null
    } as const;
  }
  return {
    tone: "waiting",
    title: "We’re getting your tee-time search ready",
    detail: "The first availability check will start shortly.",
    timing: nextCheckAt
      ? `First check: ${formatCheckTimestamp(nextCheckAt, timeZone)}`
      : null
  } as const;
}

function formatCheckTimestamp(value: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
    timeZoneName: "short"
  }).format(new Date(value));
}

function parseAdditionalEmails(value: string) {
  return value
    .split(/[\n,]+/)
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean)
    .slice(0, MAX_ADDITIONAL_ALERT_EMAILS);
}

function reorderCoursePreferences(
  preferences: CoursePreferenceFormValue[],
  fromIndex: number,
  toIndex: number
) {
  const nextPreferences = [...preferences];
  const [movedPreference] = nextPreferences.splice(fromIndex, 1);
  if (!movedPreference) {
    return preferences;
  }

  nextPreferences.splice(toIndex, 0, movedPreference);
  return nextPreferences.map((preference, preferenceIndex) => ({
    ...preference,
    rank: preferenceIndex + 1
  }));
}

async function readError(response: Response, fallback: string) {
  try {
    const body = (await response.json()) as { error?: string };
    return body.error ?? fallback;
  } catch {
    return fallback;
  }
}
