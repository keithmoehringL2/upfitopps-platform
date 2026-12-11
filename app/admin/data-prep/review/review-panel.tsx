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

export function ReviewPanel({ distributors }: { distributors: Distributor[] }) {
  const [distId, setDistId] = useState<string>("");
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [runId, setRunId] = useState<string>("");
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    start(async () => {
      const r = await listRunsAction(distId || undefined);
      setRuns(r); setRunId(""); setItems([]);
    });
  }, [distId]);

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
              <pre style={{ margin: 0, fontSize: 12, whiteSpace: "pre-wrap", wordBreak: "break-word", color: "var(--neutral-800)" }}>
                {JSON.stringify(it.payload, null, 2)}
              </pre>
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
