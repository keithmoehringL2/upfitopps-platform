"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";

const LABEL: React.CSSProperties = {
  fontSize: 12,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  color: "var(--neutral-700)",
};

// Source type filter is built and works (?source=distributor | vio | <program id>)
// but is hidden for now; flip to true to show the dropdown again.
const SHOW_SOURCE_FILTER = false;

export type FilterField = "type" | "industry" | "rep" | "priority" | "source";

// Filter bar for the manager module pages (Prospects, Customers, …). `fields`
// picks which filters the page offers. Each change rewrites the URL query, so
// the server re-renders every report on the page for the new selection (and
// the filtered view can be bookmarked or shared).
export function ModuleFilters({
  fields = ["industry", "rep", "priority", "source"],
  industries,
  reps,
  programs = [],
  current,
  allowUnassigned = true,
}: {
  fields?: FilterField[];
  industries: string[];
  reps: { id: string; email: string }[];
  programs?: { id: string; name: string }[];
  current: { type?: string; industry?: string; rep?: string; priority?: string; source?: string };
  allowUnassigned?: boolean; // offer "Unassigned" in Sales rep (not meaningful for activity)
}) {
  const show = (f: FilterField) => fields.includes(f);
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();

  function set(key: string, value: string) {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    // A new filter starts every paged list back at page 1.
    for (const k of ["page", "opage", "cpage"]) next.delete(k);
    const qs = next.toString();
    startTransition(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  }

  const hasFilters = !!(current.type || current.industry || current.rep || current.priority || current.source);

  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 16, flexWrap: "wrap", opacity: pending ? 0.6 : 1, transition: "opacity .15s" }}>
      {show("type") && (
      <div className="field" style={{ minWidth: 200 }}>
        <label style={LABEL}>Type</label>
        <select className="input" value={current.type ?? ""} onChange={(e) => set("type", e.target.value)} style={{ minHeight: 44 }}>
          <option value="">All types</option>
          <option value="customer">Past customers</option>
          <option value="prospect">Prospects</option>
        </select>
      </div>
      )}
      {show("industry") && (
      <div className="field" style={{ minWidth: 200 }}>
        <label style={LABEL}>Industry</label>
        <select className="input" value={current.industry ?? ""} onChange={(e) => set("industry", e.target.value)} style={{ minHeight: 44 }}>
          <option value="">All industries</option>
          {industries.map((o) => (
            <option key={o} value={o}>{o}</option>
          ))}
        </select>
      </div>
      )}
      {show("rep") && (
      <div className="field" style={{ minWidth: 220 }}>
        <label style={LABEL}>Sales rep</label>
        <select className="input" value={current.rep ?? ""} onChange={(e) => set("rep", e.target.value)} style={{ minHeight: 44 }}>
          <option value="">All reps</option>
          {allowUnassigned && <option value="none">Unassigned</option>}
          {reps.map((r) => (
            <option key={r.id} value={r.id}>{r.email}</option>
          ))}
        </select>
      </div>
      )}
      {show("priority") && (
      <div className="field" style={{ minWidth: 180 }}>
        <label style={LABEL}>Priority rating</label>
        <select className="input" value={current.priority ?? ""} onChange={(e) => set("priority", e.target.value)} style={{ minHeight: 44 }}>
          <option value="">Any priority</option>
          <option value="hi">4.0 and up</option>
          <option value="mid">3.0–3.9</option>
          <option value="lo">Under 3.0 / unscored</option>
        </select>
      </div>
      )}
      {SHOW_SOURCE_FILTER && show("source") && (
      <div className="field" style={{ minWidth: 220 }}>
        <label style={LABEL}>Source type</label>
        <select className="input" value={current.source ?? ""} onChange={(e) => set("source", e.target.value)} style={{ minHeight: 44 }}>
          <option value="">All sources</option>
          <option value="distributor">Distributor list</option>
          <option value="vio">Manufacturer VIO (all programs)</option>
          {programs.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
      </div>
      )}
      {hasFilters && (
        <button
          type="button"
          className="btn btn-secondary"
          style={{ minHeight: 44 }}
          onClick={() => startTransition(() => router.replace(pathname, { scroll: false }))}
        >
          Clear filters
        </button>
      )}
    </div>
  );
}
