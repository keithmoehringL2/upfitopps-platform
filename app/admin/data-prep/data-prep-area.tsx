import Link from "next/link";
import { DATA_PREP_SECTIONS, sectionByKey } from "./sections";

// Sub-nav shared by every Data prep page. `active` is "overview" on the landing
// page or a section key on a tool page.
export function DataPrepArea({ active, children }: { active: string; children: React.ReactNode }) {
  const tabs = [{ key: "overview", label: "Overview", href: "/data-prep" }, ...DATA_PREP_SECTIONS];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
      <nav style={{ display: "flex", gap: 20, flexWrap: "wrap", borderBottom: "1px solid var(--divider)", paddingBottom: 10 }}>
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={t.href}
            style={{
              fontSize: 14,
              padding: "4px 0",
              textDecoration: "none",
              color: active === t.key ? "var(--accent-700)" : "var(--neutral-700)",
              fontWeight: active === t.key ? 600 : 400,
              boxShadow: active === t.key ? "inset 0 -2px 0 var(--accent-500)" : "none",
            }}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}

// Standard scaffold body for a not-yet-built tool page.
export function ToolScaffold({ sectionKey }: { sectionKey: string }) {
  const s = sectionByKey(sectionKey);
  if (!s) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 760 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <i className={`ph-duotone ${s.icon}`} style={{ fontSize: 34, color: "var(--accent-700)" }} />
          <h1 style={{ margin: 0, fontSize: 32, fontWeight: 600 }}>{s.label}</h1>
        </div>
        <p style={{ margin: 0, fontSize: 15, color: "var(--neutral-800)", lineHeight: 1.5 }}>{s.blurb}</p>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: "20px 22px", border: "1px dashed var(--neutral-300)", borderRadius: "var(--radius-lg)", background: "var(--neutral-100)" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600, color: "var(--neutral-700)" }}>
          <i className="ph-duotone ph-wrench" /> Not built yet · {s.piece}
        </span>
        <ul style={{ margin: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 6, fontSize: 14, color: "var(--neutral-800)" }}>
          {s.upcoming.map((u) => (
            <li key={u}>{u}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
