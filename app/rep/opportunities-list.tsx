import Link from "next/link";

export interface OpenOpportunityRow {
  id: string;
  companyId: string;
  companyName: string;
  city: string | null;
  name: string | null;
  amount: string | null;
  createdAt: string | Date;
}

const fmtAmount = (a: string | null) => (a && Number.isFinite(Number(a)) ? `$${Number(a).toLocaleString(undefined, { maximumFractionDigits: 0 })}` : null);
const fmtDay = (d: string | Date) => new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric" });

// The rep's open opportunities. Each row links to its company record — the hub
// where the opportunity is managed (company-centric model).
export function OpportunitiesList({ rows }: { rows: OpenOpportunityRow[] }) {
  if (rows.length === 0) {
    return <p style={{ fontSize: 14, color: "var(--neutral-700)" }}>No open opportunities. Add one from a company record when there&rsquo;s a live deal.</p>;
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {rows.map((o) => {
        const amount = fmtAmount(o.amount);
        return (
          <Link
            key={o.id}
            href={`/rep/company/${o.companyId}`}
            style={{
              display: "flex", alignItems: "center", gap: 12, padding: "14px 16px",
              border: "1px solid var(--divider)", borderRadius: "var(--radius-lg)",
              textDecoration: "none", color: "var(--text)",
            }}
          >
            <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ fontSize: 16, fontWeight: 600 }}>{o.companyName}</span>
              <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>
                {o.name || "Opportunity"}{o.city ? ` · ${o.city}` : ""} · opened {fmtDay(o.createdAt)}
              </span>
            </div>
            {amount && <span style={{ fontSize: 17, fontWeight: 700, flex: "none" }}>{amount}</span>}
            <i className="ph-duotone ph-caret-right" style={{ fontSize: 18, color: "var(--neutral-700)", flex: "none" }} />
          </Link>
        );
      })}
    </div>
  );
}
