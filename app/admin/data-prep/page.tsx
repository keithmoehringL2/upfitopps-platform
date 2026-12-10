import Link from "next/link";
import { requireAdmin, getCurrentUser } from "@/lib/auth/dal";
import { AdminShell } from "../admin-shell";
import { DataPrepArea } from "./data-prep-area";
import { DATA_PREP_SECTIONS } from "./sections";

// Data prep area landing (platform change #4). L2-only. Scaffolded in Phase 1;
// each tool/surface is filled in by a later piece.
export default async function DataPrepOverviewPage() {
  await requireAdmin();
  const me = await getCurrentUser();
  return (
    <AdminShell active="data-prep" userName={me?.name ?? me?.email}>
      <DataPrepArea active="overview">
        <div style={{ display: "flex", flexDirection: "column", gap: 10, maxWidth: 820 }}>
          <h1 style={{ margin: 0, fontSize: 34, fontWeight: 600 }}>Data prep pipeline</h1>
          <p style={{ margin: 0, fontSize: 15, color: "var(--neutral-800)", lineHeight: 1.5 }}>
            L2-only tools that turn raw source data into one standard import-ready file
            (<code>companies.csv</code> + <code>contacts.csv</code>). Each tool runs on its own; its output
            drops into the company importer on a distributor&rsquo;s account.
          </p>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: 18 }}>
          {DATA_PREP_SECTIONS.map((s) => (
            <Link
              key={s.key}
              href={s.href}
              className="card"
              style={{ display: "flex", flexDirection: "column", gap: 10, padding: 20, border: "1px solid var(--divider)", borderRadius: "var(--radius-lg)", textDecoration: "none", color: "var(--text)" }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <i className={`ph-duotone ${s.icon}`} style={{ fontSize: 28, color: "var(--accent-700)" }} />
                <span className="tag tag-neutral" style={{ fontSize: 11 }}>{s.piece}</span>
              </div>
              <span style={{ fontSize: 17, fontWeight: 600 }}>{s.label}</span>
              <span style={{ fontSize: 13, color: "var(--neutral-700)", lineHeight: 1.45 }}>{s.blurb}</span>
            </Link>
          ))}
        </div>
      </DataPrepArea>
    </AdminShell>
  );
}
