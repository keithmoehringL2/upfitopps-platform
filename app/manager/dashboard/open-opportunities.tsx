import Link from "next/link";
import type { data } from "@/lib/db/gateway";
import { H3, money, shortDate } from "./ui";

type OpenOppPage = Awaited<ReturnType<typeof data.listModuleOpenOpportunities>>;

type SortKey = "company" | "amount" | "opened";

/**
 * Page + sort for an open-opportunities list from the URL query. Only
 * whitelisted values come through (the direction is used as raw SQL).
 */
export function parseOppListParams(sp: { page?: string; sort?: string; dir?: string }) {
  const page = Math.max(1, parseInt(sp.page ?? "1", 10) || 1);
  const by: SortKey = (["company", "amount", "opened"] as const).find((k) => k === sp.sort) ?? "opened";
  const dir: "asc" | "desc" = sp.dir === "asc" || sp.dir === "desc" ? sp.dir : by === "company" ? "asc" : "desc";
  return { page, sort: { by, dir } };
}

// Open opportunities list for a manager module page, 25 per page, sortable by
// company / amount / opened. Page and sort links keep the page's filters.
export function OpenOpportunities({
  basePath,
  list,
  query,
  sort,
  emptyText = "No open opportunities.",
}: {
  basePath: string;
  list: OpenOppPage;
  query: Record<string, string | undefined>;
  sort: { by: SortKey; dir: "asc" | "desc" };
  emptyText?: string;
}) {
  const build = (changes: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...query, ...changes })) if (v) q.set(k, v);
    const qs = q.toString();
    return `${basePath}${qs ? `?${qs}` : ""}`;
  };
  const href = (p: number) => build({ page: p > 1 ? String(p) : undefined });
  // Clicking the active column flips direction; a new column starts A→Z for
  // company and high→low / newest-first for amount and opened. Resets to page 1.
  const sortHref = (key: SortKey) => {
    const dir = sort.by === key ? (sort.dir === "asc" ? "desc" : "asc") : key === "company" ? "asc" : "desc";
    return build({ sort: key, dir, page: undefined });
  };
  const SortTh = ({ k, label, right }: { k: SortKey; label: string; right?: boolean }) => {
    const active = sort.by === k;
    return (
      <th style={{ textAlign: right ? "right" : "left" }} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
        <Link
          href={sortHref(k)}
          scroll={false}
          style={{ color: active ? "var(--accent-700)" : "inherit", textDecoration: "none", display: "inline-flex", alignItems: "center", gap: 4 }}
        >
          {label}
          <i
            className={`ph-duotone ${active ? (sort.dir === "asc" ? "ph-caret-up" : "ph-caret-down") : "ph-caret-up-down"}`}
            style={{ opacity: active ? 1 : 0.45 }}
          />
        </Link>
      </th>
    );
  };
  const first = list.total ? (list.page - 1) * list.pageSize + 1 : 0;
  const last = Math.min(list.page * list.pageSize, list.total);
  const pageBtn = (disabled: boolean): React.CSSProperties => ({
    minHeight: 40,
    textDecoration: "none",
    pointerEvents: disabled ? "none" : undefined,
    opacity: disabled ? 0.4 : 1,
  });

  return (
    <section id="open-opportunities" style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 16, flexWrap: "wrap" }}>
        <h3 style={H3}>
          Open opportunities <span style={{ fontSize: 16, color: "var(--neutral-700)", fontWeight: 400 }}>({list.total})</span>
        </h3>
        {list.total > 0 && (
          <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>Showing {first}–{last} of {list.total}</span>
        )}
      </div>
      {list.total === 0 ? (
        <p style={{ margin: 0, color: "var(--neutral-700)" }}>{emptyText}</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="table" style={{ fontSize: 15, minWidth: 720 }}>
            <thead>
              <tr>
                <SortTh k="company" label="Company" />
                <th>Opportunity</th>
                <th>Owner</th>
                <SortTh k="amount" label="Amount" right />
                <SortTh k="opened" label="Opened" right />
              </tr>
            </thead>
            <tbody>
              {list.rows.map((r) => (
                <tr key={r.id}>
                  <td style={{ fontWeight: 600 }}>
                    <Link href={`/manager/companies/${r.companyId}`} style={{ color: "var(--accent-700)", textDecoration: "none" }}>{r.companyName}</Link>
                  </td>
                  <td>{r.name ?? "—"}</td>
                  <td>{r.ownerEmail ?? "Unassigned"}</td>
                  <td style={{ textAlign: "right" }}>{r.amount != null ? money(r.amount) : "—"}</td>
                  <td style={{ textAlign: "right" }}>{shortDate(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.pageCount > 1 && (
        <nav aria-label="Open opportunities pages" style={{ display: "flex", alignItems: "center", gap: 12, justifyContent: "flex-end" }}>
          <Link href={href(list.page - 1)} scroll={false} className="btn btn-secondary" aria-disabled={list.page <= 1} style={pageBtn(list.page <= 1)}>
            Previous
          </Link>
          <span style={{ fontSize: 14, color: "var(--neutral-800)" }}>Page {list.page} of {list.pageCount}</span>
          <Link href={href(list.page + 1)} scroll={false} className="btn btn-secondary" aria-disabled={list.page >= list.pageCount} style={pageBtn(list.page >= list.pageCount)}>
            Next
          </Link>
        </nav>
      )}
    </section>
  );
}
