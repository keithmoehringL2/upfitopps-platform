"use client";

import { useState } from "react";
import { H3, MiniColumns } from "./ui";

type Day = { date: string; attempts: number; companies: number };
type Mode = "attempts" | "companies";

/** Wording for one use of the chart (Prospects attempts, Customers activity…). */
export interface WeeklyChartCopy {
  title: string;
  totalLabel: string; // toggle button for the per-day total, e.g. "Attempts"
  companiesLabel: string; // toggle button for unique companies, e.g. "Companies attempted"
  totalNoun: [string, string]; // singular/plural, e.g. ["attempt", "attempts"]
  companiesNoun: [string, string]; // e.g. ["unique company attempted", "unique companies attempted"]
  note: string;
  periodText?: string; // after the total, e.g. "in the last 14 days"; default "this week"
}

// "Thu 12/16" from a YYYY-MM-DD (UTC) date.
function dayLabel(iso: string) {
  const d = new Date(`${iso}T00:00:00Z`);
  const wd = d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  return `${wd} ${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

// Last-7-days column chart for a manager module, toggling between the day's
// total (attempts / activities) and the unique companies touched that day.
// Both series arrive with the page, so the toggle switches in place.
export function WeeklyChart({
  days,
  totals,
  copy,
}: {
  days: Day[];
  totals: { attempts: number; companies: number };
  copy: WeeklyChartCopy;
}) {
  const [mode, setMode] = useState<Mode>("attempts");
  const MODES: { key: Mode; label: string }[] = [
    { key: "attempts", label: copy.totalLabel },
    { key: "companies", label: copy.companiesLabel },
  ];
  const pick = (n: number, [one, many]: [string, string]) => (n === 1 ? one : many);
  const noun = (n: number) => (mode === "attempts" ? pick(n, copy.totalNoun) : pick(n, copy.companiesNoun));

  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <h3 style={H3}>{copy.title}</h3>
        <div style={{ display: "inline-flex", border: "1px solid var(--divider)", borderRadius: "var(--radius-md)", overflow: "hidden" }}>
          {MODES.map((m) => {
            const active = mode === m.key;
            return (
              <button
                key={m.key}
                type="button"
                aria-pressed={active}
                onClick={() => setMode(m.key)}
                style={{
                  padding: "9px 15px",
                  fontSize: 14,
                  fontFamily: "inherit",
                  border: "none",
                  cursor: "pointer",
                  color: active ? "var(--bg)" : "var(--text)",
                  background: active ? "var(--accent-500)" : "transparent",
                }}
              >
                {m.label}
              </button>
            );
          })}
        </div>
      </div>
      <span style={{ fontSize: 15 }}>
        <strong>{mode === "attempts" ? totals.attempts : totals.companies}</strong>{" "}
        {noun(mode === "attempts" ? totals.attempts : totals.companies)} {copy.periodText ?? "this week"}
      </span>
      <MiniColumns
        detailed
        height={180}
        points={days.map((d) => {
          const v = mode === "attempts" ? d.attempts : d.companies;
          return { label: dayLabel(d.date), value: v, title: `${dayLabel(d.date)}: ${v} ${noun(v)}` };
        })}
      />
      <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>{copy.note}</span>
    </section>
  );
}
