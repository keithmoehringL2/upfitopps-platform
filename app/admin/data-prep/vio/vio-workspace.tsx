"use client";

import { useState } from "react";

import { ExportDashboard } from "../export/export-dashboard";
import { ReviewPanel } from "../review/review-panel";
import { VioProcessor } from "./vio-processor";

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

// Everything for the VIO processor lives in this one tab: upload a workbook and
// start a run, track/export its runs, and work its review queues — all scoped to
// the vio tool so the tab stays self-contained.
export function VioWorkspace({ distributors }: { distributors: Distributor[] }) {
  const [tab, setTab] = useState<SubTab>("run");
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <i className="ph-duotone ph-truck" style={{ fontSize: 30, color: "var(--accent-700)" }} />
        <h1 style={{ margin: 0, fontSize: 30, fontWeight: 600 }}>VIO processor</h1>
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

      {tab === "run" && <VioProcessor distributors={distributors} />}
      {tab === "runs" && <ExportDashboard distributors={distributors} tool="vio" />}
      {tab === "review" && <ReviewPanel distributors={distributors} tool="vio" />}
    </div>
  );
}
