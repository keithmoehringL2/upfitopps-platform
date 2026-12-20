"use client";

import { useMemo, useState } from "react";
import Link from "next/link";

export interface UserRow {
  id: string;
  name: string | null;
  email: string;
  role: string;
  status: string;
  hasPassword: boolean;
  createdAt: string;
  distributorId: string | null;
  distributorName: string | null;
  manufacturerId: string | null;
  manufacturerName: string | null;
  lastActiveAt: string | null;
}

const ROLE_LABEL: Record<string, string> = {
  l2_admin: "L2 admin",
  manager: "Manager",
  rep: "Rep",
  mfr_regional: "Mfr regional",
  mfr_leadership: "Mfr leadership",
};
const ROLE_ORDER = ["l2_admin", "manager", "rep", "mfr_regional", "mfr_leadership"];

const STATUS: Record<string, { label: string; cls: string }> = {
  active: { label: "Active", cls: "tag-accent" },
  paused: { label: "Paused", cls: "tag-neutral" },
  disabled: { label: "Disabled", cls: "tag-accent-2" },
};

function fmtDate(iso: string | null): string {
  if (!iso) return "Never";
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function account(u: UserRow): { key: string; name: string; href: string | null; kind: string } {
  if (u.distributorId) return { key: `d:${u.distributorId}`, name: u.distributorName ?? "Distributor", href: `/distributors/${u.distributorId}?tab=users`, kind: "Distributor" };
  if (u.manufacturerId) return { key: `m:${u.manufacturerId}`, name: u.manufacturerName ?? "Manufacturer", href: `/manufacturers/${u.manufacturerId}`, kind: "Manufacturer" };
  return { key: "l2", name: "L2 Digital", href: null, kind: "L2" };
}

export function UsersList({ rows }: { rows: UserRow[] }) {
  const [q, setQ] = useState("");
  const [role, setRole] = useState<string>("");
  const [acct, setAcct] = useState<string>("");

  // Account options, grouped by kind, each with its user count.
  const accounts = useMemo(() => {
    const m = new Map<string, { key: string; name: string; kind: string; n: number }>();
    for (const u of rows) {
      const a = account(u);
      const e = m.get(a.key) ?? { key: a.key, name: a.name, kind: a.kind, n: 0 };
      e.n++;
      m.set(a.key, e);
    }
    const list = [...m.values()].sort((x, y) => x.name.localeCompare(y.name));
    return {
      l2: list.filter((a) => a.kind === "L2"),
      distributors: list.filter((a) => a.kind === "Distributor"),
      manufacturers: list.filter((a) => a.kind === "Manufacturer"),
    };
  }, [rows]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const r of rows) c[r.role] = (c[r.role] ?? 0) + 1;
    return c;
  }, [rows]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return rows.filter((u) => {
      if (role && u.role !== role) return false;
      const a = account(u);
      if (acct && a.key !== acct) return false;
      if (!needle) return true;
      return [u.name ?? "", u.email, a.name].some((v) => v.toLowerCase().includes(needle));
    });
  }, [q, role, acct, rows]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div>
        <div style={{ fontSize: 12, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--neutral-700)" }}>
          {rows.length} user{rows.length === 1 ? "" : "s"} across every account · edit them on each account’s Users tab
        </div>
        <h1 style={{ margin: "6px 0 0", fontSize: 34, fontWeight: 600 }}>All users</h1>
      </div>

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <input
          className="input"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search name, email or account"
          aria-label="Search users"
          style={{ flex: "1 1 280px", maxWidth: 420, minHeight: 44 }}
        />
        <select className="input" value={role} onChange={(e) => setRole(e.target.value)} aria-label="Filter by role" style={{ minHeight: 44, width: 220 }}>
          <option value="">All roles ({rows.length})</option>
          {ROLE_ORDER.filter((r) => counts[r]).map((r) => (
            <option key={r} value={r}>{ROLE_LABEL[r]} ({counts[r]})</option>
          ))}
        </select>
        <select className="input" value={acct} onChange={(e) => setAcct(e.target.value)} aria-label="Filter by account" style={{ minHeight: 44, width: 260 }}>
          <option value="">All accounts</option>
          {accounts.l2.map((a) => <option key={a.key} value={a.key}>{a.name} ({a.n})</option>)}
          {accounts.distributors.length > 0 && (
            <optgroup label="Distributors">
              {accounts.distributors.map((a) => <option key={a.key} value={a.key}>{a.name} ({a.n})</option>)}
            </optgroup>
          )}
          {accounts.manufacturers.length > 0 && (
            <optgroup label="Manufacturers">
              {accounts.manufacturers.map((a) => <option key={a.key} value={a.key}>{a.name} ({a.n})</option>)}
            </optgroup>
          )}
        </select>
        {(q || role || acct) && (
          <>
            <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>{filtered.length} of {rows.length}</span>
            <button type="button" className="btn btn-ghost" style={{ minHeight: 36, fontSize: 13 }} onClick={() => { setQ(""); setRole(""); setAcct(""); }}>Clear</button>
          </>
        )}
      </div>

      <div style={{ overflowX: "auto" }}>
        <table className="table" style={{ minWidth: 900 }}>
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Account</th>
              <th>Status</th>
              <th>Last active</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((u) => {
              const a = account(u);
              const st = STATUS[u.status] ?? STATUS.active;
              return (
                <tr key={u.id}>
                  <td style={{ fontWeight: 600 }}>{u.name || <span style={{ color: "var(--neutral-600)", fontWeight: 400 }}>—</span>}</td>
                  <td>{u.email}</td>
                  <td>{ROLE_LABEL[u.role] ?? u.role}</td>
                  <td>
                    {a.href ? (
                      <Link href={a.href} style={{ color: "inherit" }}>{a.name}</Link>
                    ) : (
                      a.name
                    )}
                    <div style={{ fontSize: 12, color: "var(--neutral-600)" }}>{a.kind}</div>
                  </td>
                  <td>
                    <span className={`tag ${st.cls}`}>{st.label}</span>
                    {!u.hasPassword && u.role !== "l2_admin" && (
                      <div style={{ fontSize: 12, color: "var(--neutral-600)", marginTop: 4 }} title="Hasn't set a password from the setup link yet">Password not set</div>
                    )}
                  </td>
                  <td title={u.lastActiveAt ?? undefined}>{fmtDate(u.lastActiveAt)}</td>
                  <td>
                    {a.href && (
                      <Link href={a.href} aria-label={`Open ${a.name} users`} style={{ color: "var(--neutral-600)" }}>
                        <i className="ph-duotone ph-caret-right" />
                      </Link>
                    )}
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={7} style={{ fontSize: 14, color: "var(--neutral-700)", padding: "20px 0" }}>No users match.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
