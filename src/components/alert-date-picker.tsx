"use client";

import { parseDate } from "@internationalized/date";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Button } from "react-aria-components/Button";
import {
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell
} from "react-aria-components/Calendar";
import { Dialog, DialogTrigger } from "react-aria-components/Dialog";
import { Heading } from "react-aria-components/Heading";
import { Popover } from "react-aria-components/Popover";
import { MAX_ALERT_DATES } from "@/lib/searches/alert-dates";
import { WeeklyAlertPicker } from "./weekly-alert-picker";

import styles from "./alert-date-picker.module.css";

function calendarDate(value: string) {
  try {
    return parseDate(value);
  } catch {
    return null;
  }
}

export function AlertDatePicker({
  id,
  ariaLabel,
  value,
  dates,
  onDatesChange,
  min,
  isInvalid,
  describedBy,
  onChange
}: {
  id: string;
  ariaLabel?: string;
  value: string;
  dates?: string[];
  onDatesChange?: (dates: string[]) => void;
  min: string;
  isInvalid?: boolean;
  describedBy?: string;
  onChange: (value: string) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [weekly, setWeekly] = useState(false);
  const [draft, setDraft] = useState<string[] | null>(null);
  const grouped = dates && dates.length > 1;
  const selected = calendarDate(value);
  const minimum = calendarDate(min) ?? undefined;
  function openCalendar(open: boolean) {
    setWeekly(false);
    setDraft(open && grouped ? dates : null);
    setIsOpen(open);
  }
  function applyDates(next: string[]) {
    onDatesChange?.(next);
    openCalendar(false);
  }
  const initialDates = draft ?? (selected && value >= min ? [value] : []);

  return (
    <DialogTrigger isOpen={isOpen} onOpenChange={openCalendar}>
      <div className={styles.control}>
        {grouped ? (
          <button aria-label={`${dates.length} dates`} className={styles.count} id={id} type="button" onClick={() => openCalendar(true)}>
            {dates.length} dates
          </button>
        ) : <input
          aria-label={ariaLabel}
          aria-describedby={describedBy}
          aria-invalid={isInvalid}
          id={id}
          min={min}
          onBlur={(event) => onChange(event.currentTarget.value)}
          onChange={(event) => onChange(event.currentTarget.value)}
          onInput={(event) => onChange(event.currentTarget.value)}
          type="date"
          value={value}
        />}
        <Button
          aria-label="Choose alert date"
          className={styles.trigger}
          type="button"
        >
          <CalendarDays aria-hidden="true" size={19} />
        </Button>
      </div>
      <Popover className={styles.popover} offset={12} placement="bottom end">
        <Dialog aria-label="Choose alert date" className={styles.dialog}>
          {weekly ? (
            <WeeklyAlertPicker
              initialDates={initialDates}
              min={min}
              maxDates={MAX_ALERT_DATES}
              onApply={selection => applyDates(selection.dates)}
              onCancel={() => setWeekly(false)}
            />
          ) : (
            <>
              <Calendar
                aria-label="Alert date"
                selectionMode={draft ? "multiple" : "single"}
                autoFocus
                className={styles.calendar}
                defaultFocusedValue={
                  selected && (!minimum || selected.compare(minimum) >= 0)
                    ? selected
                    : minimum
                }
                minValue={minimum}
                isDateUnavailable={day => !!draft && draft.length >= MAX_ALERT_DATES && !draft.includes(day.toString())}
                onChange={(date) => {
                  // A calendar date stays YYYY-MM-DD; never convert it through UTC.
                  if (Array.isArray(date)) {
                    if (date.length <= MAX_ALERT_DATES) setDraft(date.map(day => day.toString()).sort());
                    return;
                  }
                  onChange(date.toString());
                  setIsOpen(false);
                }}
                value={draft ? draft.map(day => parseDate(day)) : selected}
              >
                <header className={styles.header}>
                  <Button className={styles.navigation} slot="previous" type="button">
                    <ChevronLeft aria-hidden="true" size={19} />
                  </Button>
                  <Heading className={styles.heading} />
                  <Button className={styles.navigation} slot="next" type="button">
                    <ChevronRight aria-hidden="true" size={19} />
                  </Button>
                </header>
                <CalendarGrid className={styles.grid} weekdayStyle="short">
                  <CalendarGridHeader>
                    {(day) => (
                      <CalendarHeaderCell className={styles.weekday}>
                        {day}
                      </CalendarHeaderCell>
                    )}
                  </CalendarGridHeader>
                  <CalendarGridBody>
                    {(date) => <CalendarCell className={styles.day} date={date} />}
                  </CalendarGridBody>
                </CalendarGrid>
              </Calendar>
              {draft && (
                <p className={styles.help} aria-live="polite">
                  {draft.length} of {MAX_ALERT_DATES} dates selected. Tap a date again to remove it.
                </p>
              )}
              {onDatesChange && (
                <div className={styles.actions}>
                  <button type="button" onClick={() => setWeekly(true)}>Repeat weekly</button>
                  {draft ? (
                    <>
                      <button type="button" onClick={() => setDraft([])}>Clear</button>
                      <button type="button" disabled={!draft.length || draft[0] < min}
                        onClick={() => applyDates(draft)}>Apply dates</button>
                    </>
                  ) : (
                    <button type="button" onClick={() => setDraft(initialDates)}>Choose multiple dates</button>
                  )}
                </div>
              )}
            </>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
