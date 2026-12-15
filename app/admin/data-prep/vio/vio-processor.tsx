"use client";

import { useEffect, useMemo, useState, useTransition } from "react";

import { createVioRunAction, listIndustriesAction } from "@/lib/prep/actions";

interface Distributor {
  id: string;
  name: string;
}

const card: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 16,
  padding: 20,
  border: "1px solid var(--neutral-300)",
  borderRadius: 12,
  background: "#fff",
};

const whiteField: React.CSSProperties = { background: "#fff" };

async function fileToBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    bin += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function VioProcessor({ distributors }: { distributors: Distributor[] }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const [distributorId, setDistributorId] = useState("");
  const [runName, setRunName] = useState("");
  const [industries, setIndustries] = useState<string[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [file, setFile] = useState<File | null>(null);

  useEffect(() => {
    listIndustriesAction().then(setIndustries).catch(() => setIndustries([]));
  }, []);

  const canStart = useMemo(
    () => !!distributorId && !!file && file.name.toLowerCase().endsWith(".xlsx"),
    [distributorId, file],
  );

  function toggle(name: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  function start() {
    if (!file) return;
    setError(null);
    setResult(null);
    startTransition(async () => {
      const contentBase64 = await fileToBase64(file);
      const res = await createVioRunAction({
        distributorId,
        name: runName,
        industries: [...picked],
        filename: file.name,
        contentBase64,
      });
      if ("error" in res) return setError(res.error);
      setResult(res.runId);
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, maxWidth: 760 }}>
      <p style={{ margin: 0, color: "var(--neutral-700)" }}>
        Upload an Adrian Steel VIO workbook (.xlsx). The worker rolls it up to one record per
        company and address, maps SIC codes to industries, runs the entity check (lessors,
        dealers, individuals), then the full pipeline (website + name checks, contacts, address
        check) and exports an import-ready file.
      </p>

      {error && (
        <div className="tag tag-outline" style={{ color: "var(--color-danger, #b00)", padding: "10px 14px" }}>
          {error}
        </div>
      )}

      {result ? (
        <section style={card}>
          <strong>Run started.</strong>
          <p style={{ margin: 0, color: "var(--neutral-700)" }}>
            The worker will ingest the workbook and process the stages in the background. Track
            progress and export on <strong>Runs &amp; export</strong>, and work any flagged items
            (entity check, unmapped SICs, abbreviations) on <strong>Review</strong>.
          </p>
          <div style={{ fontSize: 12, color: "var(--neutral-600)" }}>Run id: {result}</div>
          <div>
            <button
              className="btn btn-secondary"
              onClick={() => { setResult(null); setPicked(new Set()); setRunName(""); setFile(null); }}
            >
              Start another
            </button>
          </div>
        </section>
      ) : (
        <section style={card}>
          <Field label="Distributor">
            <select className="input" style={whiteField} value={distributorId} onChange={(e) => setDistributorId(e.target.value)}>
              <option value="">Select a distributor…</option>
              {distributors.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </Field>

          <Field label="Run name">
            <input
              className="input"
              style={whiteField}
              type="text"
              placeholder="e.g. Houston VIO Dec 2025"
              value={runName}
              onChange={(e) => setRunName(e.target.value)}
            />
            <span style={{ fontSize: 12, color: "var(--neutral-600)" }}>
              A label to tell this run apart from others (optional).
            </span>
          </Field>

          <Field label="VIO workbook (.xlsx)">
            <input
              className="input"
              style={whiteField}
              type="file"
              accept=".xlsx"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            <span style={{ fontSize: 12, color: "var(--neutral-600)" }}>
              Only the two full-detail tabs (&ldquo;Pickups VIO&rdquo; and &ldquo;Van VIO&rdquo;) are processed.
            </span>
          </Field>

          <Field label={`Industries${picked.size ? ` (${picked.size} selected)` : " (none = include all)"}`}>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
                gap: 6,
                maxHeight: 220,
                overflowY: "auto",
                border: "1px solid var(--neutral-300)",
                borderRadius: 8,
                padding: 10,
                background: "#fff",
              }}
            >
              {industries.length === 0 && (
                <span style={{ fontSize: 13, color: "var(--neutral-600)" }}>No industries seeded.</span>
              )}
              {industries.map((name) => (
                <label key={name} style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}>
                  <input type="checkbox" checked={picked.has(name)} onChange={() => toggle(name)} />
                  {name}
                </label>
              ))}
            </div>
            <span style={{ fontSize: 12, color: "var(--neutral-600)" }}>
              Only records whose SIC maps to a selected industry are processed; the rest are set
              aside. Leaving all unchecked includes everything. Enrichment cost scales with the
              number of records, so narrow the selection for large files.
            </span>
          </Field>

          <div>
            <button className="btn btn-primary" disabled={pending || !canStart} onClick={start}>
              {pending ? "Uploading…" : "Start run"}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ fontSize: 13, fontWeight: 600, color: "var(--neutral-800)" }}>{label}</span>
      {children}
    </label>
  );
}
