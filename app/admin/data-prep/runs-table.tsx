"use client";

import { useCallback, useEffect, useState, useTransition } from "react";

import { listRunsPageAction, type RunPageRow } from "@/lib/prep/panel-actions";

// The paginated runs table shared by "Runs & export" and "Review": newest first,
// 10 a page, loaded a page at a time from the server. Clicking a row selects it.

interface Distributor { id: string; name: string; }

export const RUNS_PAGE_SIZE = 10;

export const RUN_STATUS_TAG: Record<string, { label: string; cls: string }> = {
  pending: { label: "Pending", cls: "tag-neutral" },
  running: { label: "Running", cls: "tag-outline" },
  review: { label: "Needs review", cls: "tag-accent-2" },
  complete: { label: "Complete", cls: "tag-accent" },
  failed: { label: "Failed", cls: "tag-neutral" },
  canceled: { label: "Canceled", cls: "tag-neutral" },
};

export function runStatusTag(status: string): { label: string; cls: string } {
  return RUN_STATUS_TAG[status] ?? { label: status, cls: "tag-neutral" };
}

export function fmtRunTime(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
}

export function RunsTable({
  distributors,
  distributorId,
  tool,
  selectedId,
  onSelect,
  reloadKey = 0,
}: {
  distributors: Distributor[];
  distributorId: string; // "" = all
  tool?: string;
  selectedId?: string | null;
  onSelect: (run: RunPageRow) => void;
  reloadKey?: number; // bump to re-fetch the current page (e.g. after a status change)
}) {
  const [page, setPage] = useState(0);
  const [runs, setRuns] = useState<RunPageRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, start] = useTransition();
  const distName = new Map(distributors.map((d) => [d.id, d.name]));

  const load = useCallback((p: number) => {
    start(async () => {
      const r = await listRunsPageAction({ distributorId: distributorId || undefined, tool, page: p, pageSize: RUNS_PAGE_SIZE });
      setRuns(r.runs); setTotal(r.total);
    });
  }, [distributorId, tool]);

  // New filter → back to page 1.
  useEffect(() => { setPage(0); load(0); }, [load]);
  // Refresh in place when the parent asks.
  useEffect(() => { if (reloadKey) load(page); }, [reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const pages = Math.max(1, Math.ceil(total / RUNS_PAGE_SIZE));
  const goTo = (p: number) => { setPage(p); load(p); };
  const first = total ? page * RUNS_PAGE_SIZE + 1 : 0;
  const last = Math.min(total, (page + 1) * RUNS_PAGE_SIZE);
  const cols = 4 + (distributorId ? 0 : 1) + (tool ? 0 : 1);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ overflowX: "auto" }}>
        <table className="table" style={{ minWidth: 640 }}>
          <thead>
            <tr>
              <th>Run</th>
              {!distributorId && <th>Distributor</th>}
              {!tool && <th>Tool</th>}
              <th>Status</th>
              <th>Started</th>
              <th>Finished</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => {
              const st = runStatusTag(r.status);
              const active = selectedId === r.id;
              return (
                <tr
                  key={r.id}
                  onClick={() => onSelect(r)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(r); } }}
                  tabIndex={0}
                  aria-selected={active}
                  style={{ cursor: "pointer", background: active ? "var(--accent-100)" : undefined }}
                >
                  <td style={{ fontWeight: 600 }}>{r.name || <span style={{ color: "var(--neutral-600)", fontWeight: 400 }}>Untitled run</span>}</td>
                  {!distributorId && <td>{distName.get(r.distributorId) ?? "—"}</td>}
                  {!tool && <td>{r.tool}</td>}
                  <td><span className={`tag ${st.cls}`}>{st.label}</span></td>
                  <td style={{ whiteSpace: "nowrap" }}>{fmtRunTime(r.startedAt)}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{fmtRunTime(r.finishedAt)}</td>
                </tr>
              );
            })}
            {!loading && runs.length === 0 && (
              <tr><td colSpan={cols} style={{ color: "var(--neutral-600)" }}>No runs yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13, color: "var(--neutral-700)" }}>
        <span>{loading ? "Loading…" : total ? `${first}–${last} of ${total}` : ""}</span>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={() => goTo(page - 1)} disabled={loading || page === 0}>← Previous</button>
        <span>Page {page + 1} of {pages}</span>
        <button className="btn" onClick={() => goTo(page + 1)} disabled={loading || page + 1 >= pages}>Next →</button>
      </div>
    </div>
  );
}
