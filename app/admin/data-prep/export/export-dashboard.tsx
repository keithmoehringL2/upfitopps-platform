"use client";

import { useEffect, useState, useTransition } from "react";

import {
  auditCsvAction,
  exportRunAction,
  getRunDashboardAction,
  listRunsAction,
  previewExportAction,
  type ExportFilter,
  type RunDashboard,
  type RunSummary,
} from "@/lib/prep/panel-actions";

interface Distributor { id: string; name: string; }

const STATE_LABELS: Record<string, string> = {
  ready: "Ready", in_progress: "Needs review", held: "Held back", exported: "Exported",
};
const QUEUE_LABELS: Record<string, string> = {
  M1: "Match review", M2: "List confirmations", M3: "VIO entity check",
  M4: "Identity & name", M5: "Contact spot-check", M6: "Preview errors",
};

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

export function ExportDashboard({ distributors, tool }: { distributors: Distributor[]; tool?: string }) {
  const [distId, setDistId] = useState<string>("");
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [runId, setRunId] = useState<string>("");
  const [dash, setDash] = useState<RunDashboard | null>(null);
  const [minPriority, setMinPriority] = useState<number>(0);
  const [scope, setScope] = useState<"confirmed" | "review">("confirmed");
  const [preview, setPreview] = useState<{ companies: number; contacts: number } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    start(async () => {
      const r = await listRunsAction(distId || undefined, tool);
      setRuns(r); setRunId(""); setDash(null); setPreview(null);
    });
  }, [distId, tool]);

  function loadDash(id: string) {
    setRunId(id); setPreview(null); setMsg(null);
    start(async () => {
      const d = await getRunDashboardAction(id);
      setDash("error" in d ? null : d);
    });
  }

  const filter: ExportFilter = { minPriority: minPriority || undefined, reviewScope: scope };

  function doPreview() {
    start(async () => {
      const p = await previewExportAction(runId, filter);
      setPreview("error" in p ? null : p);
    });
  }
  function doExport() {
    start(async () => {
      const r = await exportRunAction(runId, filter);
      if ("error" in r) { setMsg(r.error); return; }
      download("companies.csv", r.companiesCsv);
      download("contacts.csv", r.contactsCsv);
      setMsg(`Exported ${r.companies} companies + ${r.contacts} contacts (downloaded). Records locked.`);
      loadDash(runId);
    });
  }
  function doAudit() {
    start(async () => {
      const r = await auditCsvAction(runId);
      if ("error" in r) { setMsg(r.error); return; }
      download("audit.csv", r.csv);
    });
  }

  const cell: React.CSSProperties = { padding: "6px 10px", borderBottom: "1px solid var(--divider)" };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 900 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <h1 style={{ margin: 0, fontSize: 30, fontWeight: 600 }}>Export &amp; dashboard</h1>
        <p style={{ margin: 0, fontSize: 14, color: "var(--neutral-800)" }}>
          A run&apos;s stage counts and record states, then select ready records, preview and export the
          import-ready companies.csv + contacts.csv. Records in match review aren&apos;t ready (EX-2).
        </p>
      </div>

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
          Distributor
          <select className="input" value={distId} onChange={(e) => setDistId(e.target.value)}>
            <option value="">All</option>
            {distributors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, minWidth: 320 }}>
          Run
          <select className="input" value={runId} onChange={(e) => e.target.value && loadDash(e.target.value)}>
            <option value="">Select a run…</option>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name ? `${r.name} · ` : ""}{r.tool} · {r.status} · {r.startedAt ? new Date(r.startedAt).toLocaleString() : "—"}
              </option>
            ))}
          </select>
        </label>
      </div>

      {pending && <div style={{ fontSize: 13, color: "var(--neutral-700)" }}>Loading…</div>}

      {dash && (
        <>
          {dash.existingPlatformCompanies > 0 && (
            <div style={{ padding: "10px 14px", borderRadius: 8, background: "var(--warning-100, #fff7ed)", border: "1px solid var(--warning-300, #fed7aa)", fontSize: 13 }}>
              <strong>Heads up (EX-5):</strong> this distributor already has {dash.existingPlatformCompanies} companies
              in the platform. Consider merging with the platform export before exporting a processor file on its own.
            </div>
          )}

          <section style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <div style={{ flex: "1 1 180px", padding: "12px 16px", borderRadius: 10, border: "1px solid var(--success-300, #bbf7d0)", background: "var(--success-100, #f0fdf4)" }}>
              <div style={{ fontSize: 13, color: "var(--neutral-700)" }}>Confirmed · ready to export</div>
              <div style={{ fontSize: 26, fontWeight: 600 }}>{dash.confirmedCount}</div>
              <div style={{ fontSize: 12, color: "var(--neutral-600)" }}>No open review — export these now</div>
            </div>
            <div style={{ flex: "1 1 180px", padding: "12px 16px", borderRadius: 10, border: "1px solid var(--warning-300, #fed7aa)", background: "var(--warning-100, #fff7ed)" }}>
              <div style={{ fontSize: 13, color: "var(--neutral-700)" }}>Needs review</div>
              <div style={{ fontSize: 26, fontWeight: 600 }}>{dash.needsReviewCount}</div>
              <div style={{ fontSize: 12, color: "var(--neutral-600)" }}>Held or flagged — work in Review first</div>
            </div>
          </section>

          <section style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
            <div>
              <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>Records by state</h3>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                {["ready", "in_progress", "held", "exported"].map((k) => (
                  <span key={k} className="tag" style={{ fontSize: 13 }}>
                    {STATE_LABELS[k]}: <strong>{dash.stateCounts[k] ?? 0}</strong>
                  </span>
                ))}
                <span className="tag" style={{ fontSize: 13 }}>Source records: <strong>{dash.sourceRecordCount}</strong></span>
              </div>
            </div>
            <div>
              <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>Open review items</h3>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                {Object.keys(QUEUE_LABELS).map((q) => (
                  <span key={q} className="tag" style={{ fontSize: 13 }}>
                    {q} {QUEUE_LABELS[q]}: <strong>{dash.reviewOpenByQueue[q] ?? 0}</strong>
                  </span>
                ))}
              </div>
            </div>
          </section>

          {dash.searchRounds.length > 0 && (
            <div>
              <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>Search coverage</h3>
              <table className="table" style={{ fontSize: 13 }}>
                <thead><tr><th style={cell}>Round</th><th style={cell}>Searches</th><th style={cell}>New places</th></tr></thead>
                <tbody>
                  {dash.searchRounds.map((r) => (
                    <tr key={r.round}><td style={cell}>{r.round}</td><td style={cell}>{r.searches}</td><td style={cell}>{r.newPlaceIds}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {dash.stageTimings.length > 0 && (
            <div>
              <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>Stage timings</h3>
              <table className="table" style={{ fontSize: 13 }}>
                <thead><tr><th style={cell}>Stage</th><th style={cell}>Records</th><th style={cell}>Seconds</th></tr></thead>
                <tbody>
                  {dash.stageTimings.map((t, i) => (
                    <tr key={i}><td style={cell}>{t.stage}</td><td style={cell}>{t.records ?? "—"}</td><td style={cell}>{t.seconds ?? "—"}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <section style={{ display: "flex", flexDirection: "column", gap: 12, padding: "16px 18px", border: "1px solid var(--divider)", borderRadius: 10 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>Export records (EX-3)</h3>
            <div style={{ display: "flex", gap: 6 }} role="tablist">
              {([["confirmed", `Confirmed (${dash.confirmedCount})`], ["review", `Needs review (${dash.needsReviewCount})`]] as const).map(([k, label]) => {
                const active = scope === k;
                return (
                  <button
                    key={k}
                    role="tab"
                    aria-selected={active}
                    className="btn"
                    onClick={() => { setScope(k); setPreview(null); }}
                    style={{
                      padding: "6px 14px", borderRadius: 999,
                      border: `1px solid ${active ? "var(--accent-500)" : "var(--neutral-300)"}`,
                      background: active ? "var(--accent-500)" : "#fff",
                      color: active ? "#fff" : "var(--neutral-800)", fontWeight: active ? 600 : 500,
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <p style={{ margin: 0, fontSize: 12, color: "var(--neutral-600)" }}>
              {scope === "confirmed"
                ? "Confident records with no open review — the quick batch to import."
                : "Records with an open review item (held or flagged) — isolate and process these separately."}
            </p>
            <div style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
                Min priority
                <select className="input" value={minPriority} onChange={(e) => { setMinPriority(Number(e.target.value)); setPreview(null); }}>
                  {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 0 ? "Any" : `${n}+`}</option>)}
                </select>
              </label>
              <button className="btn" onClick={doPreview} disabled={pending}>Preview</button>
              <button className="btn btn-primary" onClick={doExport} disabled={pending}>Export + download</button>
              <button className="btn" onClick={doAudit} disabled={pending}>Audit CSV (AU-1)</button>
            </div>
            {preview && (
              <div style={{ fontSize: 13, color: "var(--neutral-800)" }}>
                Would export <strong>{preview.companies}</strong> companies and <strong>{preview.contacts}</strong> contacts.
              </div>
            )}
            {msg && <div style={{ fontSize: 13, color: "var(--accent-700)" }}>{msg}</div>}
          </section>
        </>
      )}
    </div>
  );
}
