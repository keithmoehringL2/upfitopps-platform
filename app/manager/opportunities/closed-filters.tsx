"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { CLOSED_PRESETS } from "@/lib/manager/timezone";

const LABEL: React.CSSProperties = {
  fontSize: 12,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  color: "var(--neutral-700)",
};

// Result + Date closed filters for the Closed opportunities table. They live
// in the URL (cresult, cclosed, cfrom, cto) alongside the page filters and
// only narrow this table; any change returns it to page 1.
export function ClosedFilters({
  current,
}: {
  current: { result: string; closed: string; from: string; to: string };
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();

  function set(changes: Record<string, string>) {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    next.delete("cpage");
    const qs = next.toString();
    startTransition(() => router.replace(`${pathname}${qs ? `?${qs}` : ""}#closed-opps`, { scroll: false }));
  }

  const active = !!(current.result || current.closed);

  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 16, flexWrap: "wrap", opacity: pending ? 0.6 : 1, transition: "opacity .15s" }}>
      <div className="field" style={{ minWidth: 160 }}>
        <label style={LABEL} htmlFor="closed-result">Result</label>
        <select id="closed-result" className="input" value={current.result} onChange={(e) => set({ cresult: e.target.value })} style={{ minHeight: 44 }}>
          <option value="">Won and lost</option>
          <option value="won">Won</option>
          <option value="lost">Lost</option>
        </select>
      </div>
      <div className="field" style={{ minWidth: 180 }}>
        <label style={LABEL} htmlFor="closed-date">Date closed</label>
        <select
          id="closed-date"
          className="input"
          value={current.closed}
          // Leaving "Custom" drops its dates so they don't linger in the URL.
          onChange={(e) => set(e.target.value === "custom" ? { cclosed: "custom" } : { cclosed: e.target.value, cfrom: "", cto: "" })}
          style={{ minHeight: 44 }}
        >
          {CLOSED_PRESETS.map((p) => (
            <option key={p.key} value={p.key}>{p.label}</option>
          ))}
        </select>
      </div>
      {current.closed === "custom" && (
        <>
          <div className="field">
            <label style={LABEL} htmlFor="closed-from">From</label>
            <input id="closed-from" type="date" className="input" value={current.from} max={current.to || undefined} onChange={(e) => set({ cfrom: e.target.value })} style={{ minHeight: 44 }} />
          </div>
          <div className="field">
            <label style={LABEL} htmlFor="closed-to">To</label>
            <input id="closed-to" type="date" className="input" value={current.to} min={current.from || undefined} onChange={(e) => set({ cto: e.target.value })} style={{ minHeight: 44 }} />
          </div>
        </>
      )}
      {active && (
        <button type="button" className="btn btn-secondary" style={{ minHeight: 44 }} onClick={() => set({ cresult: "", cclosed: "", cfrom: "", cto: "" })}>
          Reset
        </button>
      )}
    </div>
  );
}
