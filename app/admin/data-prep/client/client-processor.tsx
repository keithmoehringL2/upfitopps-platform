"use client";

import { useMemo, useState, useTransition } from "react";

import {
  distinctValuesAction,
  listMappingTemplatesAction,
  listRepsAction,
  previewSourceMappingAction,
  saveMappingTemplateAction,
  startClientRunAction,
  uploadClientFileAction,
  type ClientStartResult,
  type MappingTemplateRow,
  type PreviewResult,
} from "@/lib/prep/actions";
import {
  DONT_IMPORT,
  OWNER_UNASSIGNED,
  SOURCE_FIELDS,
  suggestOwnerMap,
  suggestStatusMap,
  validateMapping,
  type ColumnMap,
  type MappingSpec,
  type OwnerMap,
  type Rep,
  type StatusMap,
} from "@/lib/prep/source-mapping";

type Phase = "upload" | "map" | "preview" | "started";
interface Distributor {
  id: string;
  name: string;
}

export function ClientProcessor({ distributors }: { distributors: Distributor[] }) {
  const [phase, setPhase] = useState<Phase>("upload");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  // upload state
  const [distributorId, setDistributorId] = useState("");
  const [runName, setRunName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [runId, setRunId] = useState("");

  // mapping state
  const [sourceFileId, setSourceFileId] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rowCount, setRowCount] = useState(0);
  const [sample, setSample] = useState<Record<string, string>[]>([]);
  const [columnMap, setColumnMap] = useState<ColumnMap>({});
  const [statusMap, setStatusMap] = useState<StatusMap>({});
  const [ownerMap, setOwnerMap] = useState<OwnerMap>({});
  const [statusValues, setStatusValues] = useState<string[]>([]);
  const [ownerValues, setOwnerValues] = useState<string[]>([]);
  const [reps, setReps] = useState<Rep[]>([]);
  const [templates, setTemplates] = useState<MappingTemplateRow[]>([]);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  // preview state
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [started, setStarted] = useState<ClientStartResult | null>(null);

  const headerFor = (field: string) => headers.find((h) => columnMap[h] === field);
  const validation = useMemo(() => validateMapping(columnMap), [columnMap]);

  // ── upload ─────────────────────────────────────────────────────────────────
  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    setFile(e.target.files?.[0] ?? null);
  }

  function doUpload() {
    if (!file) return;
    setError(null);
    startTransition(async () => {
      // Multipart upload: a large CSV as a string argument breaks the Server Action parser.
      const fd = new FormData();
      fd.append("file", file);
      fd.append("distributorId", distributorId);
      fd.append("name", runName);
      const res = await uploadClientFileAction(fd);
      if ("error" in res) return setError(res.error);

      setRunId(res.runId);
      setSourceFileId(res.sourceFileId);
      setHeaders(res.headers);
      setRowCount(res.rowCount);
      setSample(res.sample);
      setColumnMap(res.autoMap);

      const [repList, tmpls] = await Promise.all([
        listRepsAction(distributorId),
        listMappingTemplatesAction(distributorId, "client"),
      ]);
      setReps(repList);
      setTemplates(tmpls);
      await refreshValueLists(res.sourceFileId, res.autoMap, repList);
      setPhase("map");
    });
  }

  // ── mapping ────────────────────────────────────────────────────────────────
  async function refreshValueLists(sfId: string, cmap: ColumnMap, repList: Rep[]) {
    const statusHeader = Object.keys(cmap).find((h) => cmap[h] === "status");
    const ownerHeader = Object.keys(cmap).find((h) => cmap[h] === "owner");
    if (statusHeader) {
      const vals = await distinctValuesAction({ sourceFileId: sfId, header: statusHeader });
      setStatusValues(vals);
      setStatusMap((prev) => ({ ...suggestStatusMap(vals), ...prev }));
    } else {
      setStatusValues([]);
    }
    if (ownerHeader) {
      const vals = await distinctValuesAction({ sourceFileId: sfId, header: ownerHeader });
      setOwnerValues(vals);
      setOwnerMap((prev) => ({ ...suggestOwnerMap(vals, repList), ...prev }));
    } else {
      setOwnerValues([]);
    }
  }

  function setColumn(header: string, field: string) {
    const next = { ...columnMap, [header]: field };
    setColumnMap(next);
    if (field === "status" || field === "owner") {
      startTransition(async () => {
        await refreshValueLists(sourceFileId, next, reps);
      });
    }
  }

  function applyTemplate(id: string) {
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    setColumnMap(t.columnMap);
    setStatusMap(t.statusMap as StatusMap);
    setOwnerMap(t.ownerMap as OwnerMap);
    startTransition(async () => {
      await refreshValueLists(sourceFileId, t.columnMap, reps);
    });
  }

  function spec(): MappingSpec {
    return { columnMap, statusMap, ownerMap };
  }

  function saveTemplate() {
    setSavedMsg(null);
    startTransition(async () => {
      const res = await saveMappingTemplateAction({ distributorId, kind: "client", spec: spec() });
      if ("error" in res) return setError(res.error);
      setSavedMsg(`Saved as template v${res.version}`);
      setTemplates(await listMappingTemplatesAction(distributorId, "client"));
    });
  }

  function doPreview() {
    setError(null);
    startTransition(async () => {
      const res = await previewSourceMappingAction({ sourceFileId, distributorId, spec: spec() });
      if ("error" in res) return setError(res.error);
      setPreview(res);
      setPhase("preview");
    });
  }

  function doStart() {
    setError(null);
    startTransition(async () => {
      const res = await startClientRunAction({ runId, sourceFileId, distributorId, spec: spec() });
      if ("error" in res) return setError(res.error);
      setStarted(res);
      setPhase("started");
    });
  }

  function reset() {
    setPhase("upload");
    setError(null);
    setFile(null);
    setRunName("");
    setRunId("");
    setSourceFileId("");
    setHeaders([]);
    setColumnMap({});
    setStatusMap({});
    setOwnerMap({});
    setPreview(null);
    setStarted(null);
    setSavedMsg(null);
  }

  // ── render ─────────────────────────────────────────────────────────────────
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 1100 }}>
      <Steps phase={phase} />

      {error && (
        <div className="tag tag-outline" style={{ color: "var(--color-danger, #b00)", padding: "10px 14px" }}>
          {error}
        </div>
      )}

      {phase === "upload" && (
        <section style={card}>
          <p style={{ margin: "0 0 4px", color: "var(--neutral-800)" }}>
            Upload a distributor&rsquo;s hand-cleaned CRM export (CSV). You&rsquo;ll map its columns
            next. Client values always win: Google and the company&rsquo;s website only fill empty
            fields, and status and owner come only from this file.
          </p>
          <Field label="Distributor">
            <select className="input" value={distributorId} onChange={(e) => setDistributorId(e.target.value)}>
              <option value="">Select a distributor…</option>
              {distributors.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Import name">
            <input
              className="input"
              type="text"
              placeholder="e.g. PTC customer data"
              value={runName}
              onChange={(e) => setRunName(e.target.value)}
            />
            <span style={{ fontSize: 12, color: "var(--neutral-600)" }}>
              A label to tell this import apart from others (optional).
            </span>
          </Field>
          <Field label="CSV file">
            <input type="file" accept=".csv,text/csv" onChange={onFile} />
          </Field>
          <div>
            <button
              className="btn btn-primary"
              disabled={pending || !distributorId || !file}
              onClick={doUpload}
            >
              {pending ? "Uploading…" : "Upload & continue"}
            </button>
          </div>
        </section>
      )}

      {phase === "map" && (
        <section style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
            <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>
              {rowCount.toLocaleString()} rows · {headers.length} columns
            </span>
            {templates.length > 0 && (
              <label style={{ fontSize: 13, display: "flex", gap: 8, alignItems: "center" }}>
                Apply saved mapping:
                <select className="input" defaultValue="" onChange={(e) => e.target.value && applyTemplate(e.target.value)}>
                  <option value="">—</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>v{t.version}</option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {!validation.ok && (
            <div className="tag tag-outline" style={{ padding: "8px 12px", width: "fit-content" }}>
              Map required fields: {validation.missing.join(", ")}
            </div>
          )}

          <ColumnGrid headers={headers} sample={sample} columnMap={columnMap} onSet={setColumn} />

          {statusValues.length > 0 && (
            <ValueMap
              title="Status values → customer / prospect"
              values={statusValues}
              render={(v) => (
                <select
                  className="input"
                  value={statusMap[v] ?? ""}
                  onChange={(e) =>
                    setStatusMap((m) => ({ ...m, [v]: e.target.value as StatusMap[string] }))
                  }
                >
                  <option value="">Unmapped</option>
                  <option value="customer">customer</option>
                  <option value="prospect">prospect</option>
                </select>
              )}
            />
          )}

          {ownerValues.length > 0 && (
            <ValueMap
              title="Owner values → rep"
              values={ownerValues}
              render={(v) => (
                <select
                  className="input"
                  value={ownerMap[v] ?? ""}
                  onChange={(e) => setOwnerMap((m) => ({ ...m, [v]: e.target.value }))}
                >
                  <option value="">Unmapped</option>
                  <option value={OWNER_UNASSIGNED}>Unassigned</option>
                  {reps.map((r) => (
                    <option key={r.id} value={r.id}>{r.name || r.email}</option>
                  ))}
                </select>
              )}
            />
          )}

          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <button className="btn btn-primary" disabled={pending || !validation.ok} onClick={doPreview}>
              {pending ? "Working…" : "Preview"}
            </button>
            <button className="btn btn-secondary" disabled={pending} onClick={saveTemplate}>
              Save mapping
            </button>
            {savedMsg && <span style={{ fontSize: 13, color: "var(--accent-700)" }}>{savedMsg}</span>}
          </div>
        </section>
      )}

      {phase === "preview" && preview && (
        <PreviewPane
          preview={preview}
          pending={pending}
          onBack={() => setPhase("map")}
          onStart={doStart}
        />
      )}

      {phase === "started" && started && (
        <section style={card}>
          <strong>Run started.</strong>
          <p style={{ margin: 0, color: "var(--neutral-700)" }}>
            {started.records.toLocaleString()} companies and {started.contacts.toLocaleString()} contacts
            staged. The worker now runs clean-up, address check, Places, website check and crawl,
            contacts, fills empty fields, dedupes and scores priority in the background. Track
            progress and export on <strong>Runs &amp; export</strong>, and work flagged items
            (possible duplicates, website name checks, unmapped industries) on <strong>Review</strong>.
          </p>
          {started.skipped.length > 0 && (
            <p style={{ margin: 0, fontSize: 13, color: "var(--color-danger, #b00)" }}>
              Skipped {started.skipped.length} row(s) with no company name (rows{" "}
              {started.skipped.slice(0, 10).map((s) => s.rowNumber).join(", ")}
              {started.skipped.length > 10 ? ", …" : ""}).
            </p>
          )}
          <div style={{ fontSize: 12, color: "var(--neutral-600)" }}>Run id: {started.runId}</div>
          <div>
            <button className="btn btn-secondary" onClick={reset}>Start another</button>
          </div>
        </section>
      )}
    </div>
  );
}

// ── small building blocks ────────────────────────────────────────────────────
const card: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 16,
  padding: 22,
  border: "1px solid var(--divider)",
  borderRadius: "var(--radius-lg)",
  maxWidth: 560,
};

function Steps({ phase }: { phase: Phase }) {
  const steps: Phase[] = ["upload", "map", "preview", "started"];
  const names: Record<Phase, string> = { upload: "Upload", map: "Map", preview: "Preview", started: "Run" };
  return (
    <div style={{ display: "flex", gap: 8, fontSize: 13 }}>
      {steps.map((s, i) => (
        <span key={s} style={{ color: phase === s ? "var(--accent-700)" : "var(--neutral-700)", fontWeight: phase === s ? 600 : 400 }}>
          {i + 1}. {names[s]}
        </span>
      ))}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, fontWeight: 600 }}>
      {label}
      <div style={{ display: "flex", gap: 10, alignItems: "center", fontWeight: 400 }}>{children}</div>
    </label>
  );
}

function ColumnGrid({
  headers,
  sample,
  columnMap,
  onSet,
}: {
  headers: string[];
  sample: Record<string, string>[];
  columnMap: ColumnMap;
  onSet: (header: string, field: string) => void;
}) {
  const example = (h: string) => sample.find((r) => (r[h] ?? "").trim())?.[h] ?? "";
  return (
    <table className="table" style={{ width: "100%", borderCollapse: "collapse" }}>
      <thead>
        <tr style={{ textAlign: "left", fontSize: 12, color: "var(--neutral-700)" }}>
          <th style={th}>Source column</th>
          <th style={th}>Example</th>
          <th style={th}>Maps to</th>
        </tr>
      </thead>
      <tbody>
        {headers.map((h) => (
          <tr key={h} style={{ borderTop: "1px solid var(--divider)" }}>
            <td style={td}><strong>{h}</strong></td>
            <td style={{ ...td, color: "var(--neutral-700)", maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{example(h)}</td>
            <td style={td}>
              <select className="input" value={columnMap[h] ?? ""} onChange={(e) => onSet(h, e.target.value)}>
                <option value="">— choose —</option>
                <option value={DONT_IMPORT}>Don&rsquo;t import</option>
                {SOURCE_FIELDS.map((f) => (
                  <option key={f.key} value={f.key}>{f.label}</option>
                ))}
              </select>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ValueMap({ title, values, render }: { title: string; values: string[]; render: (v: string) => React.ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{title}</h3>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 10 }}>
        {values.map((v) => (
          <div key={v} style={{ display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between", border: "1px solid var(--divider)", borderRadius: 8, padding: "6px 10px" }}>
            <span style={{ fontSize: 13 }}>{v}</span>
            {render(v)}
          </div>
        ))}
      </div>
    </div>
  );
}

function PreviewPane({
  preview,
  pending,
  onBack,
  onStart,
}: {
  preview: PreviewResult;
  pending: boolean;
  onBack: () => void;
  onStart: () => void;
}) {
  const { counts, validation, preview: rows } = preview;
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
        <Stat label="Rows" value={counts.rows.toLocaleString()} />
        <Stat label="Customers" value={counts.customers.toLocaleString()} />
        <Stat label="Prospects" value={counts.prospects.toLocaleString()} />
        <Stat label="With issues" value={counts.withIssues.toLocaleString()} tone={counts.withIssues ? "warn" : "ok"} />
      </div>
      {!validation.ok && (
        <div className="tag tag-outline" style={{ padding: "8px 12px", width: "fit-content" }}>
          Required fields not mapped: {validation.missing.join(", ")}
        </div>
      )}
      <div style={{ overflowX: "auto" }}>
        <table className="table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: "left", color: "var(--neutral-700)" }}>
              {["#", "Company", "Address", "City", "ST", "ZIP", "Phone", "Status", "Owner", "Contact", "Issues"].map((h) => (
                <th key={h} style={th}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.rowNumber} style={{ borderTop: "1px solid var(--divider)", background: r.issues.length ? "color-mix(in srgb, orange 8%, transparent)" : undefined }}>
                <td style={td}>{r.rowNumber}</td>
                <td style={td}>{r.values.company_name ?? ""}</td>
                <td style={td}>{r.values.address ?? ""}</td>
                <td style={td}>{r.values.city ?? ""}</td>
                <td style={td}>{r.values.state ?? ""}</td>
                <td style={td}>{r.values.zip ?? ""}</td>
                <td style={td}>{r.values.phone ?? ""}</td>
                <td style={td}>{r.status ?? ""}</td>
                <td style={td}>{r.ownerEmail ?? ""}</td>
                <td style={td}>{contactLabel(r.values)}</td>
                <td style={{ ...td, color: "var(--color-danger, #b00)" }}>{r.issues.map((i) => i.detail).join("; ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <button
          className="btn btn-primary"
          disabled={pending || !validation.ok || counts.withIssues > 0}
          onClick={onStart}
        >
          {pending ? "Starting…" : "Confirm & start run"}
        </button>
        <button className="btn btn-secondary" disabled={pending} onClick={onBack}>Back to mapping</button>
        {counts.withIssues > 0 && (
          <span style={{ fontSize: 13, color: "var(--color-danger, #b00)" }}>
            Map every status and owner value before starting.
          </span>
        )}
      </div>
      <p style={{ fontSize: 12, color: "var(--neutral-700)", margin: 0 }}>
        Showing up to 50 rows. Starting saves this mapping for the distributor and runs the full
        pipeline in the background.
      </p>
    </section>
  );
}

function contactLabel(v: Record<string, string>): string {
  const name = v.contact_name || [v.contact_first_name, v.contact_last_name].filter(Boolean).join(" ");
  return [name, v.contact_email].filter(Boolean).join(" · ");
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "ok" | "warn" }) {
  return (
    <div style={{ border: "1px solid var(--divider)", borderRadius: 10, padding: "12px 18px", minWidth: 110 }}>
      <div style={{ fontSize: 12, color: "var(--neutral-700)" }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 600, color: tone === "warn" ? "var(--color-danger, #b00)" : "var(--text)" }}>{value}</div>
    </div>
  );
}

const th: React.CSSProperties = { padding: "6px 10px", fontWeight: 600 };
const td: React.CSSProperties = { padding: "6px 10px", verticalAlign: "top" };
