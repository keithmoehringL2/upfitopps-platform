"use client";

import { useCallback, useEffect, useState, useTransition } from "react";

import {
  auditCsvAction,
  exportRunAction,
  getRunDashboardAction,
  previewExportAction,
  type ExportFilter,
  type RunDashboard,
  type RunPageRow,
} from "@/lib/prep/panel-actions";
import { PREP_ONLY_COMPANY_COLUMNS, type ExportVariant } from "@/lib/prep/of-columns";

import { fmtRunTime as fmt, runStatusTag, RunsTable } from "../runs-table";

interface Distributor { id: string; name: string; }

const PANEL_WIDTH = "min(480px, 92vw)";

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}


export function ExportDashboard({ distributors, tool }: { distributors: Distributor[]; tool?: string }) {
  const [distId, setDistId] = useState<string>("");
  const [selected, setSelected] = useState<RunPageRow | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const distName = new Map(distributors.map((d) => [d.id, d.name]));

  return (
    <>
      {selected && (
        <RunPanel
          run={selected}
          distributorName={distName.get(selected.distributorId)}
          onClose={() => setSelected(null)}
          onExported={() => setReloadKey((k) => k + 1)}
        />
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 20, maxWidth: 960, marginRight: selected ? PANEL_WIDTH : undefined }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <h1 style={{ margin: 0, fontSize: 30, fontWeight: 600 }}>Export</h1>
          <p style={{ margin: 0, fontSize: 14, color: "var(--neutral-800)" }}>
            Click a run to see what&apos;s confirmed and what needs review, then preview and export the
            import-ready companies.csv + contacts.csv. Records with an open review aren&apos;t confirmed yet (EX-2).
          </p>
        </div>

        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, maxWidth: 320 }}>
          Distributor
          <select className="input" value={distId} onChange={(e) => { setDistId(e.target.value); setSelected(null); }}>
            <option value="">All</option>
            {distributors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>

        <RunsTable
          distributors={distributors}
          distributorId={distId}
          tool={tool}
          selectedId={selected?.id}
          onSelect={setSelected}
          reloadKey={reloadKey}
        />
      </div>
    </>
  );
}

// Run details, docked to the right: the confirmed / needs-review counts and the
// export controls for the clicked run.
function RunPanel({ run, distributorName, onClose, onExported }: {
  run: RunPageRow;
  distributorName?: string;
  onClose: () => void;
  onExported: () => void;
}) {
  const [dash, setDash] = useState<RunDashboard | null>(null);
  const [minPriority, setMinPriority] = useState<number>(0);
  const [scope, setScope] = useState<"confirmed" | "review">("confirmed");
  const [variant, setVariant] = useState<ExportVariant>("client");
  const [preview, setPreview] = useState<{ companies: number; contacts: number } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const loadDash = useCallback(() => {
    start(async () => {
      const d = await getRunDashboardAction(run.id);
      setDash("error" in d ? null : d);
    });
  }, [run.id]);

  useEffect(() => {
    setDash(null); setPreview(null); setMsg(null); setScope("confirmed"); setMinPriority(0);
    loadDash();
  }, [loadDash]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const filter: ExportFilter = { minPriority: minPriority || undefined, reviewScope: scope };

  function doPreview() {
    start(async () => {
      const p = await previewExportAction(run.id, filter);
      setPreview("error" in p ? null : p);
    });
  }
  function doExport() {
    start(async () => {
      const r = await exportRunAction(run.id, filter, variant);
      if ("error" in r) { setMsg(r.error); return; }
      download("companies.csv", r.companiesCsv);
      download("contacts.csv", r.contactsCsv);
      setMsg(`Exported ${r.companies} companies + ${r.contacts} contacts (${variant === "client" ? "client" : "audit"} columns, downloaded). Records locked.`);
      loadDash();
      onExported();
    });
  }
  function doAudit() {
    start(async () => {
      const r = await auditCsvAction(run.id);
      if ("error" in r) { setMsg(r.error); return; }
      download("audit.csv", r.csv);
    });
  }

  const st = runStatusTag(run.status);

  return (
    <aside
      aria-label="Run details"
      style={{
        position: "fixed", top: 0, right: 0, bottom: 0, width: PANEL_WIDTH, zIndex: 50,
        display: "flex", flexDirection: "column", background: "#fff", overflowY: "auto",
        borderLeft: "1px solid var(--divider)", boxShadow: "-8px 0 24px rgba(0,0,0,0.12)",
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "14px 16px", borderBottom: "1px solid var(--divider)", position: "sticky", top: 0, background: "#fff" }}>
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ fontSize: 17, fontWeight: 600 }}>{run.name || "Untitled run"}</div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12, color: "var(--neutral-700)" }}>
            <span className={`tag ${st.cls}`}>{st.label}</span>
            {distributorName && <span>{distributorName}</span>}
            <span>· {run.tool}</span>
          </div>
          <div style={{ fontSize: 12, color: "var(--neutral-600)" }}>
            Started {fmt(run.startedAt)}{run.finishedAt ? ` · Finished ${fmt(run.finishedAt)}` : ""}
          </div>
        </div>
        <button className="btn" style={{ fontSize: 12 }} onClick={onClose} aria-label="Close run details">Close ✕</button>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 16, padding: 16 }}>
        {pending && !dash && <div style={{ fontSize: 13, color: "var(--neutral-700)" }}>Loading…</div>}

        {dash && (
          <>
            <section style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <div style={{ flex: "1 1 160px", padding: "12px 16px", borderRadius: 10, border: "1px solid var(--success-300, #bbf7d0)", background: "var(--success-100, #f0fdf4)" }}>
                <div style={{ fontSize: 13, color: "var(--neutral-700)" }}>Confirmed · ready to export</div>
                <div style={{ fontSize: 26, fontWeight: 600 }}>{dash.confirmedCount}</div>
                <div style={{ fontSize: 12, color: "var(--neutral-600)" }}>No open review — export these now</div>
              </div>
              <div style={{ flex: "1 1 160px", padding: "12px 16px", borderRadius: 10, border: "1px solid var(--warning-300, #fed7aa)", background: "var(--warning-100, #fff7ed)" }}>
                <div style={{ fontSize: 13, color: "var(--neutral-700)" }}>Needs review</div>
                <div style={{ fontSize: 26, fontWeight: 600 }}>{dash.needsReviewCount}</div>
                <div style={{ fontSize: 12, color: "var(--neutral-600)" }}>Held or flagged — work in Review first</div>
              </div>
            </section>

            <section style={{ display: "flex", flexDirection: "column", gap: 12, padding: "16px 18px", border: "1px solid var(--divider)", borderRadius: 10 }}>
              <h3 style={{ margin: 0, fontSize: 15 }}>Export records (EX-3)</h3>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }} role="tablist">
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
              <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
                <span>Columns</span>
                <div role="radiogroup" aria-label="Export columns" style={{ display: "inline-flex", alignSelf: "flex-start", border: "1px solid var(--neutral-300)", borderRadius: 8, overflow: "hidden" }}>
                  {([["client", "Client export"], ["audit", "Audit export"]] as const).map(([k, label]) => {
                    const active = variant === k;
                    return (
                      <button
                        key={k}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setVariant(k)}
                        style={{
                          padding: "6px 14px", border: "none", cursor: "pointer", fontSize: 13,
                          background: active ? "var(--neutral-800)" : "#fff",
                          color: active ? "#fff" : "var(--neutral-800)", fontWeight: active ? 600 : 500,
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <span style={{ fontSize: 12, color: "var(--neutral-600)" }}>
                  {variant === "client"
                    ? "The columns the platform import takes in, plus company email. Use this to share with a client or to import."
                    : `Every column, including prep-only data (${PREP_ONLY_COMPANY_COLUMNS.join(", ")}).`}
                </span>
              </div>
              <div style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
                  Min priority
                  <select className="input" value={minPriority} onChange={(e) => { setMinPriority(Number(e.target.value)); setPreview(null); }}>
                    {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 0 ? "Any" : `${n}+`}</option>)}
                  </select>
                </label>
                <button className="btn" onClick={doPreview} disabled={pending}>Preview</button>
                <button className="btn btn-primary" onClick={doExport} disabled={pending}>Export + download</button>
                <button className="btn" onClick={doAudit} disabled={pending}title="Every company in the run, exported or not, with pipeline state and hold reason">Whole-run audit CSV (AU-1)</button>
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
    </aside>
  );
}
