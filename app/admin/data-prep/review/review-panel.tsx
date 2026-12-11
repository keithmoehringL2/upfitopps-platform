"use client";

import { useEffect, useState, useTransition } from "react";

import {
  ensureContactSpotCheckAction,
  holdbackReviewItemAction,
  listReviewItemsAction,
  listRunsAction,
  resolveReviewItemAction,
  type ReviewItem,
  type RunSummary,
} from "@/lib/prep/panel-actions";

interface Distributor { id: string; name: string; }

const QUEUE_LABELS: Record<string, string> = {
  M1: "Match review", M2: "List confirmations", M3: "VIO entity check",
  M4: "Identity & name", M5: "Contact spot-check", M6: "Preview errors",
};
const REASON_CODES = ["confirmed_match", "not_a_match", "keep_separate", "corrected", "excluded", "verified"];

type Payload = Record<string, unknown>;

function itemTitle(it: ReviewItem): string {
  const p = (it.payload ?? {}) as Payload;
  const kind = p.kind as string | undefined;
  const reason = p.reason as string | undefined;
  if (kind === "site_location") {
    if (reason === "site_diff_city") return "Website address is in a different city than the Google listing";
    if (reason === "site_nearest_no_match") return "No site location clearly matched the listing — nearest one used";
    return "Website location differs from the Google listing";
  }
  if (kind === "site_blocked") return "Website couldn't be read (blocked) — verify in a browser";
  if (it.queue === "M1") return "Possible duplicate — two records may be the same company";
  if (it.queue === "M4") return "Business name / identity needs confirming";
  if (it.queue === "M5") return "Contact spot-check";
  return QUEUE_LABELS[it.queue] ?? it.queue;
}

function fmtAddr(a: unknown): string {
  if (!a || typeof a !== "object") return "—";
  const o = a as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
  const line1 = [s("street"), s("unit")].filter(Boolean).join(" ");
  const line2 = [s("city"), s("state"), s("zip5")].filter(Boolean).join(", ");
  const parts = [line1, line2].filter(Boolean).join(" · ");
  const phone = s("phone");
  return [parts, phone].filter(Boolean).join(" — ") || "—";
}

const detailLabel: React.CSSProperties = { fontSize: 11, textTransform: "uppercase", letterSpacing: 0.4, color: "var(--neutral-600)" };

function ItemDetails({ payload }: { payload: unknown }) {
  const p = (payload ?? {}) as Payload;
  // Site-location: show Google listing vs the website value side by side.
  if (p.google && p.chosen) {
    return (
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 240px", padding: "8px 10px", borderRadius: 8, background: "var(--neutral-100, #f5f5f4)" }}>
          <div style={detailLabel}>Google listing</div>
          <div style={{ fontSize: 13 }}>{fmtAddr(p.google)}</div>
        </div>
        <div style={{ flex: "1 1 240px", padding: "8px 10px", borderRadius: 8, background: "var(--accent-100, #eef2ff)" }}>
          <div style={detailLabel}>Website (chosen)</div>
          <div style={{ fontSize: 13 }}>{fmtAddr(p.chosen)}</div>
        </div>
      </div>
    );
  }
  // Otherwise show a few known fields, readably.
  const rows: [string, string][] = [];
  if (typeof p.root_domain === "string") rows.push(["Domain", p.root_domain]);
  if (typeof p.score === "number") rows.push(["Match score", String(p.score)]);
  if (Array.isArray(p.site_names) && p.site_names.length) rows.push(["Names on site", (p.site_names as unknown[]).join(", ")]);
  if (p.has_signal === false) rows.push(["Site signal", "no phone/address found on the site"]);
  if (typeof p.reason === "string") rows.push(["Reason", p.reason]);
  if (!rows.length) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
      {rows.map(([k, v]) => (
        <div key={k} style={{ fontSize: 13 }}><span style={detailLabel}>{k}:</span> {v}</div>
      ))}
    </div>
  );
}

export function ReviewPanel({ distributors, tool }: { distributors: Distributor[]; tool?: string }) {
  const [distId, setDistId] = useState<string>("");
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [runId, setRunId] = useState<string>("");
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    start(async () => {
      const r = await listRunsAction(distId || undefined, tool);
      setRuns(r); setRunId(""); setItems([]);
    });
  }, [distId, tool]);

  function loadItems(id: string) {
    setRunId(id); setMsg(null);
    start(async () => {
      await ensureContactSpotCheckAction(id); // M5: top 10% by priority with contacts
      setItems(await listReviewItemsAction(id));
    });
  }

  function resolve(item: ReviewItem, decision: "resolved" | "skipped", act?: "exclude" | "keep_separate" | "merge") {
    const reason = reasons[item.id] || (decision === "skipped" ? "skipped" : "");
    if (decision === "resolved" && !reason) { setMsg("Pick a reason code first."); return; }
    start(async () => {
      const r = act === "exclude" && reason === "unresolved review"
        ? await holdbackReviewItemAction(item.id)
        : await resolveReviewItemAction(item.id, decision, reason, act);
      if ("error" in r) { setMsg(r.error); return; }
      setItems(await listReviewItemsAction(runId));
      setMsg(null);
    });
  }

  const byQueue = items.reduce<Record<string, ReviewItem[]>>((acc, it) => {
    (acc[it.queue] ??= []).push(it); return acc;
  }, {});

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 900 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <h1 style={{ margin: 0, fontSize: 30, fontWeight: 600 }}>Review panel</h1>
        <p style={{ margin: 0, fontSize: 14, color: "var(--neutral-800)" }}>
          Work the open review queues. Each decision needs a reason code (RV-2); resolving a match-review
          item clears the hold so the records can export, excluding sends them to holdback (RV-4).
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
          <select className="input" value={runId} onChange={(e) => e.target.value && loadItems(e.target.value)}>
            <option value="">Select a run…</option>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>{r.name ? `${r.name} · ` : ""}{r.tool} · {r.status} · {r.startedAt ? new Date(r.startedAt).toLocaleString() : "—"}</option>
            ))}
          </select>
        </label>
      </div>

      {pending && <div style={{ fontSize: 13, color: "var(--neutral-700)" }}>Loading…</div>}
      {msg && <div style={{ fontSize: 13, color: "var(--accent-700)" }}>{msg}</div>}

      {runId && !pending && items.length === 0 && (
        <div style={{ fontSize: 14, color: "var(--neutral-700)" }}>No open review items for this run. 🎉</div>
      )}

      {Object.keys(byQueue).sort().map((q) => (
        <section key={q} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>{q} · {QUEUE_LABELS[q]} <span style={{ color: "var(--neutral-600)", fontWeight: 400 }}>({byQueue[q].length})</span></h3>
          {byQueue[q].map((it) => (
            <div key={it.id} style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px 14px", border: "1px solid var(--divider)", borderRadius: 10 }}>
              <div style={{ display: "flex", gap: 10, alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap" }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{itemTitle(it)}</div>
                {it.link && (
                  <a
                    href={it.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn"
                    style={{ fontSize: 13, textDecoration: "none", whiteSpace: "nowrap" }}
                  >
                    Open website ↗
                  </a>
                )}
              </div>
              {typeof (it.payload as Payload)?.record_name === "string" && (
                <div style={{ fontSize: 13, color: "var(--neutral-800)" }}>
                  <span style={detailLabel}>Record:</span> {(it.payload as Payload).record_name as string}
                </div>
              )}
              <ItemDetails payload={it.payload} />
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <select className="input" value={reasons[it.id] ?? ""} onChange={(e) => setReasons((p) => ({ ...p, [it.id]: e.target.value }))} style={{ fontSize: 13 }}>
                  <option value="">Reason code…</option>
                  {REASON_CODES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
                {q === "M1" ? (
                  <button className="btn btn-primary" onClick={() => resolve(it, "resolved", "keep_separate")} disabled={pending}>Keep separate</button>
                ) : (
                  <button className="btn btn-primary" onClick={() => resolve(it, "resolved")} disabled={pending}>Resolve</button>
                )}
                <button className="btn" onClick={() => resolve(it, "resolved", "exclude")} disabled={pending}>Exclude → holdback</button>
                <button className="btn" onClick={() => resolve(it, "skipped")} disabled={pending}>Skip</button>
              </div>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
