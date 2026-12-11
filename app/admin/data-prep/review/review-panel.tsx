"use client";

import { useEffect, useState, useTransition } from "react";

import {
  addContactAction,
  deleteContactAction,
  ensureContactSpotCheckAction,
  listReviewItemsAction,
  listRunsAction,
  resolveReviewItemAction,
  updateCompanyFieldsAction,
  updateContactAction,
  type ReviewCompanyField,
  type ReviewContact,
  type ReviewItem,
  type RunSummary,
} from "@/lib/prep/panel-actions";

interface Distributor { id: string; name: string; }

const QUEUE_LABELS: Record<string, string> = {
  M1: "Match review", M2: "List confirmations", M3: "VIO entity check",
  M4: "Identity & name", M5: "Contact spot-check", M6: "Preview errors",
};

// A friendlier "type" than the raw queue — M4 splits into three real cases.
function itemType(it: ReviewItem): string {
  const kind = ((it.payload ?? {}) as Payload).kind as string | undefined;
  if (it.queue === "M1") return "duplicate";
  if (it.queue === "M4") {
    if (kind === "site_blocked") return "site_blocked";
    if (kind === "site_location") return "site_location";
    return "identity";
  }
  if (it.queue === "M5") return "contact";
  return it.queue;
}
const TYPE_LABELS: Record<string, string> = {
  duplicate: "Possible duplicate",
  site_blocked: "Website blocked",
  site_location: "Address differs (site vs Google)",
  identity: "Name / identity",
  contact: "Contact spot-check",
  M2: "List confirmations", M3: "VIO entity check", M6: "Preview errors",
};
const REASON_CODES = ["confirmed_match", "not_a_match", "keep_separate", "corrected", "excluded", "verified"];
const COMPANY_FIELDS: [ReviewCompanyField, string][] = [
  ["name", "Company name"], ["address", "Street"], ["city", "City"],
  ["state", "State"], ["zip5", "ZIP"], ["phone", "Phone"],
];

type Payload = Record<string, unknown>;

function itemTitle(it: ReviewItem): string {
  const p = (it.payload ?? {}) as Payload;
  const kind = p.kind as string | undefined;
  const reason = p.reason as string | undefined;
  if (kind === "site_location") {
    if (reason === "site_diff_city") return "Website address is in a different city than the Google listing";
    if (reason === "site_nearest_no_match") return "No site location clearly matched the listing — nearest one used";
    return "Website location differs from the Google listing";
  }
  if (kind === "site_blocked") return "Website couldn't be read (blocked) — verify in a browser";
  if (it.queue === "M1") return "Possible duplicate — two records may be the same company";
  if (it.queue === "M4") return "Business name / identity needs confirming";
  if (it.queue === "M5") return "Contact spot-check";
  return QUEUE_LABELS[it.queue] ?? it.queue;
}

function fmtAddr(a: unknown): string {
  if (!a || typeof a !== "object") return "—";
  const o = a as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
  const line1 = [s("street"), s("unit")].filter(Boolean).join(" ");
  const line2 = [s("city"), s("state"), s("zip5")].filter(Boolean).join(", ");
  const parts = [line1, line2].filter(Boolean).join(" · ");
  const phone = s("phone");
  return [parts, phone].filter(Boolean).join(" — ") || "—";
}

const detailLabel: React.CSSProperties = { fontSize: 11, textTransform: "uppercase", letterSpacing: 0.4, color: "var(--neutral-600)" };

function ItemDetails({ payload }: { payload: unknown }) {
  const p = (payload ?? {}) as Payload;
  // Site-location: show Google listing vs the website value side by side.
  if (p.google && p.chosen) {
    return (
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 240px", padding: "8px 10px", borderRadius: 8, background: "var(--neutral-100, #f5f5f4)" }}>
          <div style={detailLabel}>Google listing</div>
          <div style={{ fontSize: 13 }}>{fmtAddr(p.google)}</div>
        </div>
        <div style={{ flex: "1 1 240px", padding: "8px 10px", borderRadius: 8, background: "var(--accent-100, #eef2ff)" }}>
          <div style={detailLabel}>Website (chosen)</div>
          <div style={{ fontSize: 13 }}>{fmtAddr(p.chosen)}</div>
        </div>
      </div>
    );
  }
  // Otherwise show a few known fields, readably.
  const rows: [string, string][] = [];
  if (typeof p.root_domain === "string") rows.push(["Domain", p.root_domain]);
  if (typeof p.score === "number") rows.push(["Match score", String(p.score)]);
  if (Array.isArray(p.site_names) && p.site_names.length) rows.push(["Names on site", (p.site_names as unknown[]).join(", ")]);
  if (p.has_signal === false) rows.push(["Site signal", "no phone/address found on the site"]);
  if (typeof p.reason === "string") rows.push(["Reason", p.reason]);
  if (!rows.length) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
      {rows.map(([k, v]) => (
        <div key={k} style={{ fontSize: 13 }}><span style={detailLabel}>{k}:</span> {v}</div>
      ))}
    </div>
  );
}

const CONTACT_FIELDS: [keyof ReviewContact, string][] = [
  ["firstName", "First"], ["lastName", "Last"], ["title", "Title"], ["email", "Email"], ["phone", "Phone"],
];

// Editable contact list for the M5 spot-check: fix a name/title, toggle
// decision-maker, remove a testimonial/review name, or add a missing person.
function ContactsEditor({ companyId, initial }: { companyId: string | null; initial: ReviewContact[] }) {
  const [list, setList] = useState<ReviewContact[]>(initial);
  const [drafts, setDrafts] = useState<Record<string, Partial<Record<keyof ReviewContact, string>>>>({});
  const [savedId, setSavedId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const val = (k: ReviewContact, f: keyof ReviewContact) => drafts[k.id]?.[f] ?? (k[f] == null ? "" : String(k[f]));
  function set(id: string, f: keyof ReviewContact, v: string) {
    setDrafts((p) => ({ ...p, [id]: { ...p[id], [f]: v } })); setSavedId(null);
  }
  function save(k: ReviewContact) {
    const d = drafts[k.id];
    start(async () => {
      const r = await updateContactAction(k.id, {
        firstName: val(k, "firstName"), lastName: val(k, "lastName"), title: val(k, "title"),
        email: val(k, "email"), phone: val(k, "phone"),
        isSuggestedDecisionMaker: (d?.isSuggestedDecisionMaker ?? String(k.isSuggestedDecisionMaker)) === "true",
      });
      if ("error" in r) { setErr(r.error); return; }
      setList((cur) => cur.map((x) => (x.id === k.id ? r.contact : x)));
      setDrafts((p) => { const n = { ...p }; delete n[k.id]; return n; });
      setSavedId(k.id); setErr(null);
    });
  }
  function toggleDm(k: ReviewContact) {
    start(async () => {
      const r = await updateContactAction(k.id, { isSuggestedDecisionMaker: !k.isSuggestedDecisionMaker });
      if ("error" in r) { setErr(r.error); return; }
      setList((cur) => cur.map((x) => (x.id === k.id ? r.contact : x)));
    });
  }
  function remove(k: ReviewContact) {
    start(async () => {
      const r = await deleteContactAction(k.id);
      if ("error" in r) { setErr(r.error); return; }
      setList((cur) => cur.filter((x) => x.id !== k.id));
    });
  }
  function add() {
    if (!companyId) return;
    start(async () => {
      const r = await addContactAction(companyId, {});
      if ("error" in r) { setErr(r.error); return; }
      setList((cur) => [...cur, r.contact]);
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "8px 10px", borderRadius: 8, background: "var(--neutral-100, #f5f5f4)" }}>
      <div style={detailLabel}>Contacts to confirm — fix, confirm a decision-maker, or remove testimonial names</div>
      {list.length === 0 && <div style={{ fontSize: 13, color: "var(--neutral-600)" }}>No contacts. Add one if you found a real person.</div>}
      {list.map((k) => (
        <div key={k.id} style={{ display: "flex", flexDirection: "column", gap: 6, padding: "8px", borderRadius: 6, background: "#fff", border: "1px solid var(--divider)" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 6 }}>
            {CONTACT_FIELDS.map(([f, label]) => (
              <label key={f} style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11, color: "var(--neutral-700)" }}>
                {label}
                <input className="input" style={{ fontSize: 13, background: "#fff" }} value={val(k, f)} onChange={(e) => set(k.id, f, e.target.value)} />
              </label>
            ))}
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <label style={{ display: "flex", gap: 5, alignItems: "center", fontSize: 13 }}>
              <input type="checkbox" checked={k.isSuggestedDecisionMaker} onChange={() => toggleDm(k)} disabled={pending} />
              Decision-maker
            </label>
            <button className="btn btn-primary" style={{ fontSize: 12 }} onClick={() => save(k)} disabled={pending}>Save</button>
            <button className="btn" style={{ fontSize: 12 }} onClick={() => remove(k)} disabled={pending}>Remove</button>
            {savedId === k.id && !drafts[k.id] && <span style={{ fontSize: 12, color: "var(--success-700, #15803d)" }}>Saved ✓</span>}
            {k.currentStatus && k.currentStatus !== "current" && <span style={{ fontSize: 12, color: "var(--neutral-600)" }}>status: {k.currentStatus}</span>}
          </div>
        </div>
      ))}
      {companyId && <button className="btn" style={{ fontSize: 12, alignSelf: "flex-start" }} onClick={add} disabled={pending}>+ Add contact</button>}
      {err && <span style={{ fontSize: 12, color: "var(--danger-600, #dc2626)" }}>Couldn&apos;t save: {err}</span>}
    </div>
  );
}

export function ReviewPanel({ distributors, tool }: { distributors: Distributor[]; tool?: string }) {
  const [distId, setDistId] = useState<string>("");
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [runId, setRunId] = useState<string>("");
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [typeFilter, setTypeFilter] = useState<string>("");
  const [errId, setErrId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState<Record<string, boolean>>({}); // by item id
  const [drafts, setDrafts] = useState<Record<string, Partial<Record<ReviewCompanyField, string>>>>({}); // by company id
  const [savedCo, setSavedCo] = useState<Record<string, boolean>>({}); // by company id
  const [pending, start] = useTransition();

  useEffect(() => {
    start(async () => {
      const r = await listRunsAction(distId || undefined, tool);
      setRuns(r); setRunId(""); setItems([]);
    });
  }, [distId, tool]);

  function loadItems(id: string) {
    setRunId(id); setMsg(null); setTypeFilter("");
    start(async () => {
      await ensureContactSpotCheckAction(id); // M5: top 10% by priority with contacts
      setItems(await listReviewItemsAction(id));
    });
  }

  function resolve(item: ReviewItem, decision: "resolved" | "skipped", act?: "exclude" | "keep_separate" | "merge") {
    // Skip and Exclude carry their own implicit reason; resolve / keep-separate need a code.
    let reason = reasons[item.id] || "";
    if (!reason && decision === "skipped") reason = "skipped";
    if (!reason && act === "exclude") reason = "excluded";
    if (decision === "resolved" && act !== "exclude" && !reason) {
      setErrId(item.id);
      return;
    }
    start(async () => {
      const r = await resolveReviewItemAction(item.id, decision, reason, act);
      if ("error" in r) { setMsg(`Couldn't save: ${r.error}`); return; }
      setItems(await listReviewItemsAction(runId));
      setMsg(null); setErrId(null);
    });
  }

  function toggleEditor(it: ReviewItem) {
    if (!it.company) return;
    const cid = it.company.id;
    setEditOpen((p) => ({ ...p, [it.id]: !p[it.id] }));
    setDrafts((p) => p[cid] ? p : ({
      ...p,
      [cid]: {
        name: it.company!.name ?? "", address: it.company!.address ?? "", city: it.company!.city ?? "",
        state: it.company!.state ?? "", zip5: it.company!.zip5 ?? "", phone: it.company!.phone ?? "",
      },
    }));
  }
  function setField(cid: string, f: ReviewCompanyField, v: string) {
    setDrafts((p) => ({ ...p, [cid]: { ...p[cid], [f]: v } }));
    setSavedCo((p) => ({ ...p, [cid]: false }));
  }
  function fillFrom(cid: string, src: unknown) {
    const o = (src ?? {}) as Record<string, string>;
    const addr = [o.street, o.unit].filter(Boolean).join(" ");
    setDrafts((p) => ({ ...p, [cid]: { ...p[cid], address: addr || p[cid]?.address || "", city: o.city ?? "", state: o.state ?? "", zip5: o.zip5 ?? "", phone: o.phone ?? "" } }));
    setSavedCo((p) => ({ ...p, [cid]: false }));
  }
  function saveCompany(cid: string) {
    const d = drafts[cid];
    if (!d) return;
    start(async () => {
      const r = await updateCompanyFieldsAction(cid, d);
      if ("error" in r) { setMsg(`Couldn't save: ${r.error}`); return; }
      setItems((cur) => cur.map((it) => (it.company?.id === cid ? { ...it, company: r.company } : it)));
      setSavedCo((p) => ({ ...p, [cid]: true }));
      setMsg(null);
    });
  }

  // Counts per type (across all loaded items) for the filter; then the filtered view.
  const typeCounts = items.reduce<Record<string, number>>((acc, it) => {
    const t = itemType(it); acc[t] = (acc[t] ?? 0) + 1; return acc;
  }, {});
  const shown = typeFilter ? items.filter((it) => itemType(it) === typeFilter) : items;
  const byQueue = shown.reduce<Record<string, ReviewItem[]>>((acc, it) => {
    (acc[it.queue] ??= []).push(it); return acc;
  }, {});

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 900 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <h1 style={{ margin: 0, fontSize: 30, fontWeight: 600 }}>Review panel</h1>
        <p style={{ margin: 0, fontSize: 14, color: "var(--neutral-800)" }}>
          Work the open review queues. Each decision needs a reason code (RV-2); resolving a match-review
          item clears the hold so the records can export, excluding sends them to holdback (RV-4).
        </p>
      </div>

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
          Distributor
          <select className="input" value={distId} onChange={(e) => setDistId(e.target.value)}>
            <option value="">All</option>
            {distributors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, minWidth: 320 }}>
          Run
          <select className="input" value={runId} onChange={(e) => e.target.value && loadItems(e.target.value)}>
            <option value="">Select a run…</option>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>{r.name ? `${r.name} · ` : ""}{r.tool} · {r.status} · {r.startedAt ? new Date(r.startedAt).toLocaleString() : "—"}</option>
            ))}
          </select>
        </label>
        {runId && items.length > 0 && (
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, minWidth: 220 }}>
            Type
            <select className="input" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
              <option value="">All types ({items.length})</option>
              {Object.keys(typeCounts).sort().map((t) => (
                <option key={t} value={t}>{TYPE_LABELS[t] ?? t} ({typeCounts[t]})</option>
              ))}
            </select>
          </label>
        )}
      </div>

      {pending && <div style={{ fontSize: 13, color: "var(--neutral-700)" }}>Loading…</div>}
      {msg && <div style={{ fontSize: 13, color: "var(--accent-700)" }}>{msg}</div>}

      {runId && !pending && items.length === 0 && (
        <div style={{ fontSize: 14, color: "var(--neutral-700)" }}>No open review items for this run. 🎉</div>
      )}
      {runId && !pending && items.length > 0 && shown.length === 0 && (
        <div style={{ fontSize: 14, color: "var(--neutral-700)" }}>No items of this type. <button className="btn" style={{ fontSize: 12 }} onClick={() => setTypeFilter("")}>Show all</button></div>
      )}

      {Object.keys(byQueue).sort().map((q) => (
        <section key={q} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>{q} · {QUEUE_LABELS[q]} <span style={{ color: "var(--neutral-600)", fontWeight: 400 }}>({byQueue[q].length})</span></h3>
          {byQueue[q].map((it) => (
            <div key={it.id} style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px 14px", border: "1px solid var(--divider)", borderRadius: 10 }}>
              <div style={{ display: "flex", gap: 10, alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap" }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{itemTitle(it)}</div>
                {it.link && (
                  <a
                    href={it.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn"
                    style={{ fontSize: 13, textDecoration: "none", whiteSpace: "nowrap" }}
                  >
                    Open website ↗
                  </a>
                )}
              </div>
              {(() => {
                const rn = (it.payload as Payload)?.record_name;
                const name = typeof rn === "string" ? rn : it.company?.name ?? null;
                return name ? (
                  <div style={{ fontSize: 13, color: "var(--neutral-800)" }}>
                    <span style={detailLabel}>Company:</span> {name}
                  </div>
                ) : null;
              })()}
              <ItemDetails payload={it.payload} />

              {it.queue === "M5" ? (
                <ContactsEditor key={it.company?.id ?? it.id} companyId={it.company?.id ?? null} initial={it.contacts} />
              ) : it.contacts.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "8px 10px", borderRadius: 8, background: "var(--neutral-100, #f5f5f4)" }}>
                  <div style={detailLabel}>Contacts</div>
                  {it.contacts.map((k) => {
                    const nm = [k.firstName, k.lastName].filter(Boolean).join(" ") || "(no name)";
                    const meta = [k.title, k.email, k.phone].filter(Boolean).join(" · ");
                    return (
                      <div key={k.id} style={{ fontSize: 13 }}>
                        <strong>{nm}</strong>
                        {k.isSuggestedDecisionMaker && (
                          <span style={{ marginLeft: 6, fontSize: 11, padding: "1px 6px", borderRadius: 999, background: "var(--accent-100, #eef2ff)", color: "var(--accent-700)" }}>decision-maker</span>
                        )}
                        {k.currentStatus && k.currentStatus !== "current" && (
                          <span style={{ marginLeft: 6, fontSize: 11, color: "var(--neutral-600)" }}>({k.currentStatus})</span>
                        )}
                        {meta && <div style={{ color: "var(--neutral-700)" }}>{meta}</div>}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {it.company && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <button
                    className="btn"
                    style={{ fontSize: 13, alignSelf: "flex-start" }}
                    onClick={() => toggleEditor(it)}
                    disabled={pending}
                  >
                    {editOpen[it.id] ? "Hide company fields" : "Edit company fields"}
                  </button>
                  {editOpen[it.id] && drafts[it.company.id] && (() => {
                    const cid = it.company.id;
                    const p = (it.payload ?? {}) as Payload;
                    return (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "10px 12px", borderRadius: 8, background: "var(--neutral-100, #f5f5f4)" }}>
                        {Boolean(p.google) && Boolean(p.chosen) && (
                          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12 }}>
                            <span style={detailLabel}>Fill from:</span>
                            <button className="btn" style={{ fontSize: 12 }} onClick={() => fillFrom(cid, p.google)} disabled={pending}>Google listing</button>
                            <button className="btn" style={{ fontSize: 12 }} onClick={() => fillFrom(cid, p.chosen)} disabled={pending}>Website</button>
                          </div>
                        )}
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
                          {COMPANY_FIELDS.map(([f, label]) => (
                            <label key={f} style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
                              {label}
                              <input
                                className="input"
                                style={{ fontSize: 13, background: "#fff" }}
                                value={drafts[cid]?.[f] ?? ""}
                                onChange={(e) => setField(cid, f, e.target.value)}
                              />
                            </label>
                          ))}
                        </div>
                        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                          <button className="btn btn-primary" style={{ fontSize: 13 }} onClick={() => saveCompany(cid)} disabled={pending}>Save fields</button>
                          {savedCo[cid] && <span style={{ fontSize: 12, color: "var(--success-700, #15803d)" }}>Saved ✓</span>}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}

              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <select
                  className="input"
                  value={reasons[it.id] ?? ""}
                  onChange={(e) => { setReasons((p) => ({ ...p, [it.id]: e.target.value })); if (errId === it.id) setErrId(null); }}
                  style={{ fontSize: 13, borderColor: errId === it.id ? "var(--danger-500, #dc2626)" : undefined }}
                >
                  <option value="">Reason code…</option>
                  {REASON_CODES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
                {q === "M1" ? (
                  <button className="btn btn-primary" onClick={() => resolve(it, "resolved", "keep_separate")} disabled={pending || !reasons[it.id]}>Keep separate</button>
                ) : (
                  <button className="btn btn-primary" onClick={() => resolve(it, "resolved")} disabled={pending || !reasons[it.id]}>Resolve</button>
                )}
                <button className="btn" onClick={() => resolve(it, "resolved", "exclude")} disabled={pending}>Exclude → holdback</button>
                <button className="btn" onClick={() => resolve(it, "skipped")} disabled={pending}>Skip</button>
                {errId === it.id && (
                  <span style={{ fontSize: 12, color: "var(--danger-600, #dc2626)" }}>← pick a reason code first</span>
                )}
                {!reasons[it.id] && errId !== it.id && (
                  <span style={{ fontSize: 12, color: "var(--neutral-600)" }}>Pick a reason code to resolve</span>
                )}
              </div>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
