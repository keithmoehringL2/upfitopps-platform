"use client";

import { useState } from "react";

import { ExportDashboard } from "../export/export-dashboard";
import { ReviewPanel } from "../review/review-panel";
import { LocalSearchProcessor } from "./local-search-processor";

interface Distributor {
  id: string;
  name: string;
}

type SubTab = "run" | "runs" | "review";

const SUBTABS: { key: SubTab; label: string }[] = [
  { key: "run", label: "New run" },
  { key: "runs", label: "Runs & export" },
  { key: "review", label: "Review" },
];

// Everything for the Local search processor lives in this one tab: start a run,
// track/export its runs, and work its review queues — all scoped to local_search
// so each tool stays self-contained.
export function LocalSearchWorkspace({ distributors }: { distributors: Distributor[] }) {
  const [tab, setTab] = useState<SubTab>("run");
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <i className="ph-duotone ph-map-trifold" style={{ fontSize: 30, color: "var(--accent-700)" }} />
        <h1 style={{ margin: 0, fontSize: 30, fontWeight: 600 }}>Local search processor</h1>
      </div>

      <div style={{ display: "flex", gap: 6 }} role="tablist">
        {SUBTABS.map((t) => {
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.key)}
              className="btn"
              style={{
                padding: "6px 14px",
                borderRadius: 999,
                border: `1px solid ${active ? "var(--accent-500)" : "var(--neutral-300)"}`,
                background: active ? "var(--accent-500)" : "#fff",
                color: active ? "#fff" : "var(--neutral-800)",
                fontWeight: active ? 600 : 500,
              }}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {tab === "run" && <LocalSearchProcessor distributors={distributors} />}
      {tab === "runs" && <ExportDashboard distributors={distributors} tool="local_search" />}
      {tab === "review" && <ReviewPanel distributors={distributors} tool="local_search" />}
    </div>
  );
}
