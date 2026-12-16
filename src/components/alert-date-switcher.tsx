"use client";

import { type ReactNode, useState } from "react";
import styles from "./alert-date-switcher.module.css";

export function AlertDateSwitcher({ panels }: {
  panels: { id: string; label: string; hasMatches: boolean; card: ReactNode }[];
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const selected = panels.find(panel => panel.id === selectedId) ?? panels[0];
  return (
    <section className={styles.group}>
      <div className={styles.dates} role="group" aria-label="View results by date">
        {panels.map(panel => (
          <button type="button" key={panel.id} aria-pressed={panel === selected}
            onClick={() => setSelectedId(panel.id)}>
            {panel.label}{panel.hasMatches && " · Openings"}
          </button>
        ))}
      </div>
      <p>Viewing one date. Alert controls apply to all {panels.length} dates.</p>
      {selected.card}
    </section>
  );
}
