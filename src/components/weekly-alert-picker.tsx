"use client";

import { useEffect, useId, useRef, useState } from "react";

import {
  expandWeeklyAlertDates,
  type WeeklyAlertRule,
  type WeeklyAlertSelection
} from "@/lib/dates/weekly-alert-dates";
import { isValidSearchCalendarDate } from "@/lib/validation/search-date";

import styles from "./weekly-alert-picker.module.css";

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const previewDate = new Intl.DateTimeFormat("en-US", {
  weekday: "short", month: "short", day: "numeric", timeZone: "UTC"
});

function initialRule(dates: readonly string[], min: string, maxDates: number): WeeklyAlertRule {
  const selected = dates.filter(isValidSearchCalendarDate).sort();
  const startDate = selected[0] ?? min;
  // Suggest four weeks for a new rule. Reopen existing dates at their actual bounds.
  const end = new Date(startDate);
  end.setUTCDate(end.getUTCDate() + Math.min(maxDates, 4) * 7 - 1);
  const suggestedEnd = end.getUTCFullYear() > 9999 ? "9999-12-31" : end.toISOString().slice(0, 10);
  const days = (selected.length ? selected : [startDate]).map(date => new Date(date).getUTCDay());
  return {
    startDate,
    endDate: selected.length > 1 ? selected[selected.length - 1] : suggestedEnd,
    weekdays: [...new Set(days)]
  };
}

/** Mount for a single edit. Only Apply replaces the parent's explicit date selection. */
export function WeeklyAlertPicker({
  initialDates, min, maxDates, onApply, onCancel
}: {
  initialDates: readonly string[];
  min: string;
  maxDates: number;
  onApply: (selection: WeeklyAlertSelection) => void;
  onCancel: () => void;
}) {
  const [rule, setRule] = useState(() => initialRule(initialDates, min, maxDates));
  const firstDay = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    firstDay.current?.focus();
  }, []);
  const feedbackId = useId();
  const result = expandWeeklyAlertDates(rule, { min, maxDates });
  const invalid = result.ok ? undefined : result.field;
  const count = result.ok ? result.selection.dates.length : 0;

  return (
    <div className={styles.picker} role="group" aria-label="Weekly alert dates">
      <fieldset aria-describedby={feedbackId} aria-invalid={invalid === "weekdays"}>
        <legend>Repeat every</legend>
        <div className={styles.days}>
          {weekdays.map((name, day) => {
            const selected = rule.weekdays.includes(day);
            return (
              <button
                key={name}
                ref={day === rule.weekdays[0] ? firstDay : undefined}
                type="button"
                aria-label={name}
                aria-pressed={selected}
                onClick={() => setRule({
                  ...rule,
                  weekdays: selected ? rule.weekdays.filter(value => value !== day) : [...rule.weekdays, day]
                })}
              >
                {name.slice(0, 2)}
              </button>
            );
          })}
        </div>
      </fieldset>
      {(["startDate", "endDate"] as const).map(field => (
        <label key={field}>
          {field === "startDate" ? "Start date" : "End date"}
          <input
            type="date"
            min={field === "endDate" && rule.startDate > min ? rule.startDate : min}
            max="9999-12-31"
            value={rule[field]}
            aria-invalid={invalid === field}
            aria-describedby={feedbackId}
            onChange={event => setRule({ ...rule, [field]: event.currentTarget.value })}
          />
        </label>
      ))}
      <div role="status" id={feedbackId} className={result.ok ? styles.preview : styles.error}>
        {result.ok ? (
          <>
            <strong>{count} of {maxDates} dates</strong>
            <ul>
              {result.selection.dates.map(date => (
                <li key={date}><time dateTime={date}>{previewDate.format(new Date(date))}</time></li>
              ))}
            </ul>
          </>
        ) : result.error}
      </div>
      <div className={styles.actions}>
        <button type="button" onClick={onCancel}>Cancel</button>
        <button
          type="button"
          className={styles.apply}
          disabled={!result.ok}
          onClick={() => { if (result.ok) onApply(result.selection); }}
        >
          {result.ok ? `Use ${count} ${count === 1 ? "date" : "dates"}` : "Use dates"}
        </button>
      </div>
    </div>
  );
}
