import Link from "next/link";
import { DEFAULT_RANGE, REPORT_RANGES, type ReportRange } from "@/lib/manager/timezone";

// Shared building blocks for the manager dashboard: the module hub on
// /manager and the four module pages (/manager/prospects, /customers,
// /opportunities, /activity).

export type ModuleKey = "prospects" | "customers" | "opportunities" | "activity";

export const MODULES: Record<ModuleKey, { title: string; icon: string; href: string; blurb: string }> = {
  prospects: { title: "Prospects", icon: "ph-funnel", href: "/manager/prospects", blurb: "Prospect pool and how far each lead has progressed" },
  customers: { title: "Customers", icon: "ph-handshake", href: "/manager/customers", blurb: "Past customers and new customers won through the program" },
  opportunities: { title: "Opportunities", icon: "ph-target", href: "/manager/opportunities", blurb: "Open pipeline and recently closed opportunities" },
  activity: { title: "Team activity", icon: "ph-users-three", href: "/manager/activity", blurb: "How actively reps are contacting and following up" },
};

export const H3: React.CSSProperties = {
  margin: 0,
  color: "var(--accent-700)",
  display: "flex",
  alignItems: "center",
  gap: 8,
  fontSize: 25,
  fontWeight: 600,
};

export const EYEBROW: React.CSSProperties = {
  fontSize: 12,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  color: "var(--neutral-700)",
};

export function money(n: number) {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

export function shortDate(d: string | Date | null) {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(`${d}T00:00:00Z`) : d;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** Title row for a module page, with a way back to the dashboard. */
export function ModuleHeader({ module, right }: { module: ModuleKey; right?: React.ReactNode }) {
  const m = MODULES[module];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <Link href="/manager" style={{ fontSize: 14, color: "var(--neutral-800)", textDecoration: "none", display: "inline-flex", alignItems: "center", gap: 6 }}>
        <i className="ph-duotone ph-arrow-left" />
        <span>Dashboard</span>
      </Link>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 24, flexWrap: "wrap" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <h2 style={{ ...H3, fontSize: 32 }}>
            <i className={`ph-duotone ${m.icon}`} style={{ fontSize: 32 }} />
            <span>{m.title}</span>
          </h2>
          <span style={{ fontSize: 15, color: "var(--neutral-800)" }}>{m.blurb}</span>
        </div>
        {right}
      </div>
    </div>
  );
}

/** Row of headline numbers. */
export function KpiRow({ items }: { items: { label: string; value: React.ReactNode; sub?: React.ReactNode }[] }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 32 }}>
      {items.map((t) => (
        <div key={t.label} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={EYEBROW}>{t.label}</span>
          <span style={{ fontSize: 44, fontWeight: 600, lineHeight: 1, letterSpacing: "-0.02em" }}>{t.value}</span>
          {t.sub != null && <span style={{ fontSize: 14, color: "var(--neutral-800)" }}>{t.sub}</span>}
        </div>
      ))}
    </div>
  );
}

/**
 * Single-series column chart (one hue; hover shows the value). Compact by
 * default (first/last labels only). `detailed` labels every column and prints
 * each non-zero count inside its bar (above it when the bar is too short to
 * hold the number), with bars capped in width so few columns stay readable.
 */
export function MiniColumns({
  points,
  height = 72,
  detailed = false,
}: {
  points: { label: string; value: number; title: string }[];
  height?: number;
  detailed?: boolean;
}) {
  const max = Math.max(1, ...points.map((p) => p.value));
  const VALUE_FITS_PX = 26; // a bar at least this tall holds its number inside
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "flex-end", gap: detailed ? 12 : 2, height, borderBottom: "1px solid var(--divider)" }}>
        {points.map((p, i) => {
          const barPx = (p.value / max) * height;
          const inside = detailed && p.value > 0 && barPx >= VALUE_FITS_PX;
          const above = detailed && p.value > 0 && !inside;
          return (
            <div key={i} title={p.title} style={{ flex: 1, height: "100%", display: "flex", flexDirection: "column", justifyContent: "flex-end", alignItems: "center" }}>
              {above && <span style={{ fontSize: 13, fontWeight: 600, lineHeight: 1, marginBottom: 4 }}>{p.value}</span>}
              <div
                style={{
                  width: "100%",
                  maxWidth: detailed ? 72 : undefined,
                  height: `${(p.value / max) * 100}%`,
                  minHeight: p.value ? 2 : 0,
                  background: "var(--accent-500)",
                  borderRadius: "4px 4px 0 0",
                  display: "flex",
                  justifyContent: "center",
                  alignItems: "flex-start",
                }}
              >
                {inside && (
                  <span style={{ fontSize: 14, fontWeight: 600, lineHeight: 1, color: "var(--bg)", paddingTop: 7 }}>{p.value}</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {detailed ? (
        <div style={{ display: "flex", gap: 12, fontSize: 13, color: "var(--neutral-800)" }}>
          {points.map((p, i) => (
            <span key={i} style={{ flex: 1, textAlign: "center" }}>{p.label}</span>
          ))}
        </div>
      ) : (
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--neutral-700)" }}>
          <span>{points[0]?.label}</span>
          <span>{points[points.length - 1]?.label}</span>
        </div>
      )}
    </div>
  );
}

/** Thin labelled horizontal bars, each a share of `total`. */
export function MiniBars({ rows, total }: { rows: { label: string; value: number }[]; total: number }) {
  const t = total || 1;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {rows.map((r) => (
        <div key={r.label} title={`${r.label}: ${r.value}`} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 44px", gap: 10, alignItems: "center" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ fontSize: 13, color: "var(--neutral-800)" }}>{r.label}</span>
            <div style={{ height: 6, background: "var(--neutral-100)", borderRadius: 4 }}>
              <div style={{ height: "100%", width: `${Math.round((r.value / t) * 100)}%`, background: "var(--accent-500)", borderRadius: 4 }} />
            </div>
          </div>
          <span style={{ textAlign: "right", fontSize: 15, fontWeight: 600 }}>{r.value}</span>
        </div>
      ))}
    </div>
  );
}

/** One card on the dashboard hub: headline KPI, a small graphic, and the Action link. */
export function ModuleCard({
  module,
  value,
  valueLabel,
  sub,
  children,
}: {
  module: ModuleKey;
  value: React.ReactNode;
  valueLabel: string;
  sub?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const m = MODULES[module];
  return (
    <Link
      href={m.href}
      className="manager-module-card"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 18,
        padding: 24,
        border: "1px solid var(--divider)",
        borderRadius: "var(--radius-md)",
        textDecoration: "none",
        color: "inherit",
        background: "var(--bg)",
      }}
    >
      <h3 style={H3}>
        <i className={`ph-duotone ${m.icon}`} style={{ fontSize: 26 }} />
        <span>{m.title}</span>
      </h3>
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span style={EYEBROW}>{valueLabel}</span>
        <span style={{ fontSize: 48, fontWeight: 600, lineHeight: 1, letterSpacing: "-0.02em" }}>{value}</span>
        {sub != null && <span style={{ fontSize: 14, color: "var(--neutral-800)" }}>{sub}</span>}
      </div>
      <div style={{ flex: 1 }}>{children}</div>
      <span
        style={{
          alignSelf: "flex-start",
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          fontSize: 15,
          fontWeight: 600,
          color: "var(--accent-700)",
          paddingTop: 14,
          borderTop: "1px solid var(--divider)",
          width: "100%",
        }}
      >
        <span>View more reports</span>
        <i className="ph-duotone ph-arrow-right" />
      </span>
    </Link>
  );
}

export type Period = "today" | "week" | "month";
export const PERIODS: { key: Period; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "week", label: "Week to date" },
  { key: "month", label: "Month" },
];
export function parsePeriod(p?: string): Period {
  return (["today", "week", "month"] as const).includes(p as Period) ? (p as Period) : "week";
}

export function PeriodToggle({
  basePath,
  period,
  query = {},
}: {
  basePath: string;
  period: Period;
  query?: Record<string, string | undefined>; // other params (filters) to keep
}) {
  const href = (key: Period) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v && k !== "period") p.set(k, v);
    p.set("period", key);
    return `${basePath}?${p.toString()}`;
  };
  return (
    <div style={{ display: "inline-flex", border: "1px solid var(--divider)", borderRadius: "var(--radius-md)", overflow: "hidden" }}>
      {PERIODS.map((p) => {
        const active = period === p.key;
        return (
          <Link
            key={p.key}
            href={href(p.key)}
            scroll={false}
            style={{
              padding: "9px 15px",
              fontSize: 14,
              textDecoration: "none",
              color: active ? "var(--bg)" : "var(--text)",
              background: active ? "var(--accent-500)" : "transparent",
            }}
          >
            {p.label}
          </Link>
        );
      })}
    </div>
  );
}

/**
 * One full-length bar = the whole population, split into sections sized by
 * share, with a legend below (name, count, %, definition). Every section and
 * legend entry links to the Companies tab filtered to those companies.
 */
export function SegmentedBar({
  title,
  note,
  totalLabel,
  total,
  totalHref,
  segments,
}: {
  title: string;
  note: string;
  totalLabel: string;
  total: number;
  totalHref: string;
  segments: { label: string; n: number; sub: string; color: string; href: string }[];
}) {
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 16, flexWrap: "wrap" }}>
        <h3 style={H3}>{title}</h3>
        <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>{note}</span>
      </div>
      <Link href={totalHref} className="report-link" style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <span style={{ fontSize: 15, fontWeight: 600 }}>{totalLabel}</span>
        <span style={{ fontSize: 15, fontWeight: 600 }}>{total}</span>
      </Link>
      <div
        role="img"
        aria-label={segments.map((g) => `${g.label} ${g.n}`).join(", ")}
        style={{ display: "flex", gap: 2, height: 40, background: "var(--neutral-100)", borderRadius: 4, overflow: "hidden" }}
      >
        {segments
          .filter((g) => g.n > 0)
          .map((g) => (
            <Link
              key={g.label}
              href={g.href}
              className="report-segment"
              title={`${g.label}: ${g.n} (${pct(g.n)}%) — view these companies`}
              aria-label={`${g.label}: ${g.n} companies`}
              style={{ flex: `${g.n} 0 0`, background: g.color }}
            />
          ))}
      </div>
      <div style={{ display: "flex", gap: 40, flexWrap: "wrap" }}>
        {segments.map((g) => (
          <Link key={g.label} href={g.href} className="report-link" style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
            <span style={{ width: 12, height: 12, borderRadius: 3, background: g.color, marginTop: 5, flexShrink: 0 }} />
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ fontSize: 15 }}>
                <strong>{g.label}</strong> · {g.n} <span style={{ color: "var(--neutral-700)" }}>({pct(g.n)}%)</span>
              </span>
              <span style={{ fontSize: 13, color: "var(--neutral-800)" }}>{g.sub}</span>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}

/**
 * Last 30 days / This month / Last month switch for a module's headline
 * numbers. Links keep the page's other query params (filters, sort); paging
 * resets. Sits above the numbers it controls.
 */
export function RangeToggle({
  basePath,
  query,
  range,
}: {
  basePath: string;
  query: Record<string, string | undefined>;
  range: ReportRange;
}) {
  const href = (key: ReportRange) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v && k !== "range" && k !== "page") p.set(k, v);
    if (key !== DEFAULT_RANGE) p.set("range", key);
    const qs = p.toString();
    return `${basePath}${qs ? `?${qs}` : ""}`;
  };
  return (
    <div role="group" aria-label="Time range" style={{ display: "inline-flex", border: "1px solid var(--divider)", borderRadius: "var(--radius-md)", overflow: "hidden", alignSelf: "flex-start" }}>
      {REPORT_RANGES.map((r) => {
        const active = range === r.key;
        return (
          <Link
            key={r.key}
            href={href(r.key)}
            scroll={false}
            aria-current={active ? "true" : undefined}
            style={{
              padding: "9px 15px",
              fontSize: 14,
              textDecoration: "none",
              color: active ? "var(--bg)" : "var(--text)",
              background: active ? "var(--accent-500)" : "transparent",
            }}
          >
            {r.label}
          </Link>
        );
      })}
    </div>
  );
}
