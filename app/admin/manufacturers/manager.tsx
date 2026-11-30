"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createManufacturerAction } from "@/lib/admin/actions";

export interface ManufacturerRow {
  id: string;
  name: string;
  status: string;
  userCount: number;
  programs: string[];
  distributorCount: number;
}

const STATUS: Record<string, { label: string; cls: string }> = {
  active: { label: "Active", cls: "tag-accent" },
  paused: { label: "Paused", cls: "tag-neutral" },
  disabled: { label: "Disabled", cls: "tag-accent-2" },
};

// L2 Admin — the Manufacturers list. Each row opens that manufacturer's page
// (users + program assignments), mirroring the Distributors list.
export function ManufacturersList({ rows }: { rows: ManufacturerRow[] }) {
  const router = useRouter();
  const [busy, startBusy] = useTransition();
  const [note, setNote] = useState("");
  const [newName, setNewName] = useState("");
  const [q, setQ] = useState("");

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? rows.filter((m) => m.name.toLowerCase().includes(needle)) : rows;
  }, [q, rows]);

  function addManufacturer() {
    const name = newName.trim();
    if (!name) return;
    startBusy(async () => {
      const res = await createManufacturerAction(name);
      if (res.ok) { setNewName(""); setNote(`${name} added · its data stays separate from other manufacturers.`); router.refresh(); }
      else setNote(res.error);
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 24, flexWrap: "wrap" }}>
        <div>
          <div style={{ fontSize: 12, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--neutral-700)" }}>
            {rows.length} manufacturer{rows.length === 1 ? "" : "s"} · each sees only its own program data
          </div>
          <h1 style={{ margin: "6px 0 0", fontSize: 34, fontWeight: 600 }}>Manufacturers</h1>
        </div>
        <div className="field" style={{ gap: 4 }}>
          <label htmlFor="new-mfr">New manufacturer</label>
          <div style={{ display: "flex", gap: 10 }}>
            <input id="new-mfr" className="input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Manufacturer name" style={{ minHeight: 44, width: 240 }} />
            <button type="button" className="btn btn-primary" style={{ minHeight: 44 }} disabled={busy || !newName.trim()} onClick={addManufacturer}>
              <i className="ph-duotone ph-plus" /><span>Add</span>
            </button>
          </div>
        </div>
      </div>

      {note && <div style={{ fontSize: 14, color: "var(--accent-700)" }}>{note}</div>}

      {rows.length > 0 && (
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search manufacturers" style={{ maxWidth: 420, minHeight: 44 }} />
      )}

      {rows.length === 0 ? (
        <p style={{ fontSize: 14, color: "var(--neutral-700)" }}>No manufacturers yet.</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="table" style={{ minWidth: 860 }}>
            <thead>
              <tr>
                <th>Manufacturer</th>
                <th>Status</th>
                <th style={{ textAlign: "right" }}>Portal users</th>
                <th>Programs</th>
                <th style={{ textAlign: "right" }}>Distributors</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((m) => {
                const st = STATUS[m.status] ?? STATUS.active;
                return (
                  <tr key={m.id} style={{ cursor: "pointer" }}>
                    <td>
                      <Link href={`/manufacturers/${m.id}`} style={{ display: "flex", alignItems: "center", gap: 12, textDecoration: "none", color: "inherit" }}>
                        <span aria-hidden style={{ width: 34, height: 34, borderRadius: 8, background: "var(--accent-700)", color: "#fff", display: "grid", placeItems: "center", fontSize: 15, fontWeight: 600, flex: "none" }}>
                          {m.name.slice(0, 1).toUpperCase()}
                        </span>
                        <span style={{ fontWeight: 600 }}>{m.name}</span>
                      </Link>
                    </td>
                    <td><span className={`tag ${st.cls}`}>{st.label}</span></td>
                    <td style={{ textAlign: "right" }}>{m.userCount}</td>
                    <td>{m.programs.length ? m.programs.join(", ") : "—"}</td>
                    <td style={{ textAlign: "right" }}>{m.distributorCount}</td>
                    <td>
                      <Link href={`/manufacturers/${m.id}`} aria-label={`Open ${m.name}`} style={{ color: "var(--neutral-600)" }}>
                        <i className="ph-duotone ph-caret-right" />
                      </Link>
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={6} style={{ fontSize: 14, color: "var(--neutral-700)", padding: "20px 0" }}>No manufacturers match “{q}”.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
