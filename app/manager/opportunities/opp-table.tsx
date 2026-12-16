import Link from "next/link";
import type { data } from "@/lib/db/gateway";
import { H3, money, shortDate } from "../dashboard/ui";
import type { OpenSort } from "./open-rows";

type Opp = Awaited<ReturnType<typeof data.getManagerDashboardData>>["opportunities"]["open"][number];

const PAGE_SIZE = 10;

// One opportunities table, 10 rows per page. Each table pages on its own
// query param (opage / cpage) so paging one leaves the other where it is.
export function OppTable({
  title,
  icon,
  rows: allRows,
  mode,
  pageParam,
  query,
  controls,
  emptyText = "None yet.",
  sort,
}: {
  title: string;
  icon: string;
  rows: (Opp & { daysOpen?: number })[];
  mode: "open" | "closed";
  pageParam: "opage" | "cpage";
  query: Record<string, string | undefined>;
  controls?: React.ReactNode;
  emptyText?: string;
  sort?: OpenSort; // open table: sortable Days open / Opened headers
}) {
  const total = allRows.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(pageCount, Math.max(1, parseInt(query[pageParam] ?? "1", 10) || 1));
  const rows = allRows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const anchor = mode === "open" ? "open-opps" : "closed-opps";
  const href = (n: number) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v && k !== pageParam) p.set(k, v);
    if (n > 1) p.set(pageParam, String(n));
    const qs = p.toString();
    return `/manager/opportunities${qs ? `?${qs}` : ""}#${anchor}`;
  };
  const pageBtn = (disabled: boolean): React.CSSProperties => ({
    minHeight: 40,
    textDecoration: "none",
    pointerEvents: disabled ? "none" : undefined,
    opacity: disabled ? 0.4 : 1,
  });
  return (
    <section id={anchor} style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 24, scrollMarginTop: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 16, flexWrap: "wrap" }}>
        <h3 style={H3}><i className={`ph-duotone ${icon}`} style={{ fontSize: 26 }} /><span>{title}</span><span style={{ fontSize: 16, color: "var(--neutral-700)", fontWeight: 400 }}>({total})</span></h3>
        {pageCount > 1 && (
          <span style={{ fontSize: 14, color: "var(--neutral-700)" }}>
            Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}
          </span>
        )}
      </div>
      {controls}
      {rows.length === 0 ? (
        <p style={{ margin: 0, color: "var(--neutral-700)" }}>{emptyText}</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="table" style={{ fontSize: 15, minWidth: 760 }}>
            <thead>
              <tr>
                <th>Company</th>
                <th>Opportunity</th>
                <th>Owner</th>
                {mode === "closed" && <th>Result</th>}
                <th style={{ textAlign: "right" }}>Amount</th>
                {mode === "open" && sort ? (
                  <>
                    <SortTh label="Days open" by="age" sort={sort} query={query} />
                    <SortTh label="Opened" by="opened" sort={sort} query={query} />
                  </>
                ) : (
                  <th style={{ textAlign: "right" }}>{mode === "open" ? "Opened" : "Closed"}</th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td style={{ fontWeight: 600 }}>
                    <Link href={`/manager/companies/${r.companyId}`} style={{ color: "var(--accent-700)", textDecoration: "none" }}>{r.companyName}</Link>
                  </td>
                  <td>{r.name ?? "—"}</td>
                  <td>{r.ownerEmail ?? "Unassigned"}</td>
                  {mode === "closed" && (
                    <td>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <i className={`ph-fill ${r.status === "won" ? "ph-check-circle" : "ph-x-circle"}`} style={{ color: r.status === "won" ? "var(--accent-700)" : "var(--neutral-600)" }} />
                        {r.status === "won" ? "Won" : "Lost"}
                      </span>
                    </td>
                  )}
                  <td style={{ textAlign: "right" }}>{r.amount != null ? money(r.amount) : "—"}</td>
                  {mode === "open" && sort && (
                    <td style={{ textAlign: "right", fontWeight: (r.daysOpen ?? 0) > 30 ? 600 : undefined }}>
                      {r.daysOpen === 0 ? "Today" : `${r.daysOpen} ${r.daysOpen === 1 ? "day" : "days"}`}
                    </td>
                  )}
                  <td style={{ textAlign: "right" }}>{mode === "open" ? shortDate(r.createdAt) : shortDate(r.closeDate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pageCount > 1 && (
        <nav aria-label={`${title} pages`} style={{ display: "flex", alignItems: "center", gap: 12, justifyContent: "flex-end" }}>
          <Link href={href(page - 1)} className="btn btn-secondary" aria-disabled={page <= 1} style={pageBtn(page <= 1)}>
            Previous
          </Link>
          <span style={{ fontSize: 14, color: "var(--neutral-800)" }}>Page {page} of {pageCount}</span>
          <Link href={href(page + 1)} className="btn btn-secondary" aria-disabled={page >= pageCount} style={pageBtn(page >= pageCount)}>
            Next
          </Link>
        </nav>
      )}
    </section>
  );
}

// Link to the open table with some params changed; paging resets.
function openHref(query: Record<string, string | undefined>, changes: Record<string, string | undefined>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...query, ...changes })) if (v && k !== "opage") p.set(k, v);
  const qs = p.toString();
  return `/manager/opportunities${qs ? `?${qs}` : ""}#open-opps`;
}

// Sortable header for the open table. First click sorts descending (longest
// open / newest first); clicking the active column flips the direction.
function SortTh({ label, by, sort, query }: { label: string; by: OpenSort["by"]; sort: OpenSort; query: Record<string, string | undefined> }) {
  const active = sort.by === by;
  const nextDir = active && sort.dir === "desc" ? "asc" : "desc";
  const icon = !active ? "ph-caret-up-down" : sort.dir === "asc" ? "ph-caret-up" : "ph-caret-down";
  return (
    <th style={{ textAlign: "right" }} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <Link
        href={openHref(query, { osort: by === "opened" ? undefined : by, odir: nextDir === "desc" ? undefined : nextDir })}
        scroll={false}
        style={{ display: "inline-flex", alignItems: "center", gap: 4, color: active ? "var(--accent-700)" : "inherit", textDecoration: "none" }}
      >
        {label}
        <i className={`ph-duotone ${icon}`} style={{ opacity: active ? 1 : 0.45 }} />
      </Link>
    </th>
  );
}

// On/off switch: show only opportunities open more than 30 days.
export function StaleToggle({ on, query }: { on: boolean; query: Record<string, string | undefined> }) {
  return (
    <Link
      href={openHref(query, { ostale: on ? undefined : "1" })}
      scroll={false}
      role="switch"
      aria-checked={on}
      style={{ display: "inline-flex", alignItems: "center", gap: 8, alignSelf: "flex-start", fontSize: 15, color: "var(--text)", textDecoration: "none" }}
    >
      <i
        className={`ph-duotone ${on ? "ph-toggle-right" : "ph-toggle-left"}`}
        style={{ fontSize: 32, color: on ? "var(--accent-500)" : "var(--neutral-600)" }}
      />
      Open more than 30 days only
    </Link>
  );
}
