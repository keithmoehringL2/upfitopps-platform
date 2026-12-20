"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  scanBusinessCardAction,
  saveBusinessCardAction,
  findCompanyMatchesAction,
  type CardScan,
  type CompanyMatch,
} from "@/lib/rep/actions";
import { showToast } from "@/lib/rep/toast";

// Business card scanner (rep only). The toolbar's Scan button opens the camera
// and hands the photo here; we shrink it on the phone, have the server read it,
// and show an editable review. The rep must tap Customer or Prospect, then we
// check for an existing company before saving and land on the company record.

type Lifecycle = "customer" | "prospect";
type Step = "capture" | "reading" | "review" | "matches";
type CompanyDraft = CardScan["company"];
type ContactDraft = CardScan["contact"];

const EMPTY_COMPANY: CompanyDraft = { name: "", website: "", phone: "", email: "", address: "", city: "", state: "", zip: "" };
const EMPTY_CONTACT: ContactDraft = { firstName: "", lastName: "", title: "", phone: "", email: "" };

/** Shrink a photo to ~1568px on the long edge as JPEG, the size Claude reads best. */
async function prepareImage(file: File): Promise<{ base64: string; preview: string }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Couldn't open that photo."));
      el.src = url;
    });
    const MAX = 1568;
    const scale = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    return { base64: dataUrl.slice(dataUrl.indexOf(",") + 1), preview: dataUrl };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Hidden camera input. `capture` opens the rear camera on phones. */
export function CardCameraInput({ inputRef, onFile }: { inputRef: React.RefObject<HTMLInputElement | null>; onFile: (f: File) => void }) {
  return (
    <input
      ref={inputRef}
      type="file"
      accept="image/*"
      capture="environment"
      hidden
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = ""; // allow the same photo to be picked again
        if (f) onFile(f);
      }}
    />
  );
}

export function ScanCard({ initialFile }: { initialFile: File | null }) {
  const router = useRouter();
  const cameraRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>(initialFile ? "reading" : "capture");
  const [preview, setPreview] = useState<string | null>(null);
  const [co, setCo] = useState<CompanyDraft>(EMPTY_COMPANY);
  const [ct, setCt] = useState<ContactDraft>(EMPTY_CONTACT);
  const [unsure, setUnsure] = useState<Set<string>>(new Set());
  const [lifecycle, setLifecycle] = useState<Lifecycle | null>(null);
  const [metNote, setMetNote] = useState("");
  const [matches, setMatches] = useState<CompanyMatch[]>([]);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  async function read(file: File) {
    setError("");
    setStep("reading");
    let img;
    try {
      img = await prepareImage(file);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't open that photo.");
      setStep("capture");
      return;
    }
    setPreview(img.preview);
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setError("Scanning needs a connection. Try again when you're back online.");
      setStep("capture");
      return;
    }
    const res = await scanBusinessCardAction(img.base64, "image/jpeg").catch(() => ({ ok: false as const, error: "Couldn't reach the card reader. Try again." }));
    if (!res.ok) {
      setError(res.error);
      setStep("capture");
      return;
    }
    setCo(res.scan.company);
    setCt(res.scan.contact);
    setUnsure(new Set(res.scan.lowConfidence));
    setLifecycle(null); // required every time, never preselected
    setMatches([]);
    setStep("review");
  }

  // Photo taken from the toolbar: read it as soon as the panel opens.
  const started = useRef(false);
  useEffect(() => {
    if (initialFile && !started.current) {
      started.current = true;
      void read(initialFile);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);

  const retake = () => cameraRef.current?.click();

  function saved(res: Awaited<ReturnType<typeof saveBusinessCardAction>>, companyName: string) {
    if (res.error || !res.companyId) { setError(res.error ?? "Could not save the card."); return; }
    const who = [ct.firstName, ct.lastName].filter(Boolean).join(" ");
    showToast(
      res.createdCompany
        ? `${companyName} added — ${who} saved as a contact.`
        : res.updatedContact
          ? `${who} updated on ${companyName}.`
          : `${who} added to ${companyName}.`,
    );
    router.push(`/rep/company/${res.companyId}?back=${encodeURIComponent("/rep")}`);
  }

  const payload = () => ({
    company: co,
    contact: ct,
    metNote: metNote.trim() || undefined,
  });

  function saveNew() {
    setError("");
    if (!lifecycle) { setError("Tap Customer or Prospect."); return; }
    start(async () => {
      const res = await saveBusinessCardAction({ ...payload(), lifecycleState: lifecycle });
      saved(res, co.name);
    });
  }

  function saveTo(m: CompanyMatch) {
    setError("");
    start(async () => {
      const res = await saveBusinessCardAction({ ...payload(), existingCompanyId: m.id });
      saved(res, m.name);
    });
  }

  function check() {
    setError("");
    if (!co.name.trim()) { setError("Enter the company name."); return; }
    if (!ct.firstName.trim()) { setError("Enter the contact's first name."); return; }
    if (!lifecycle) { setError("Tap Customer or Prospect."); return; }
    start(async () => {
      const res = await findCompanyMatchesAction({ name: co.name, website: co.website, phone: co.phone, address: co.address, zip: co.zip });
      if (!res.ok) { setError(res.error); return; }
      if (res.matches.length === 0) {
        const save = await saveBusinessCardAction({ ...payload(), lifecycleState: lifecycle });
        saved(save, co.name);
      } else {
        setMatches(res.matches);
        setStep("matches");
      }
    });
  }

  const camera = <CardCameraInput inputRef={cameraRef} onFile={read} />;
  const errorLine = error && <span role="alert" style={{ fontSize: 14, color: "var(--color-accent-2-700, #aa0b56)" }}>{error}</span>;

  if (step === "capture") {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {camera}
        {preview && <img src={preview} alt="Card photo" style={{ width: "100%", borderRadius: "var(--radius-sm)", border: "1px solid var(--divider)" }} />}
        {errorLine}
        <button type="button" className="btn btn-primary" style={{ minHeight: 56, fontSize: 18 }} onClick={retake}>
          <i className="ph-duotone ph-camera" style={{ fontSize: 22 }} />
          <span>{preview ? "Retake photo" : "Take a photo of the card"}</span>
        </button>
        <p style={{ margin: 0, fontSize: 13, color: "var(--neutral-700)" }}>Lay the card flat in good light and fill the frame.</p>
      </div>
    );
  }

  if (step === "reading") {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 14, alignItems: "center", paddingTop: 12 }}>
        {camera}
        {preview && <img src={preview} alt="Card photo" style={{ width: "100%", borderRadius: "var(--radius-sm)", border: "1px solid var(--divider)", opacity: 0.7 }} />}
        <style>{`@keyframes repSpin { to { transform: rotate(360deg) } }`}</style>
        <i className="ph-duotone ph-circle-notch" style={{ fontSize: 34, color: "var(--accent-500)", animation: "repSpin 0.9s linear infinite" }} />
        <span style={{ fontSize: 16 }}>Reading card…</span>
      </div>
    );
  }

  if (step === "matches") {
    const domainTaken = matches.some((m) => m.exactDomain);
    const who = ct.firstName || "this contact";
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h3 style={{ margin: 0, fontSize: 18, fontWeight: 600, color: "var(--accent-700)" }}>
          {matches.length === 1 ? "This company may already be in the system" : "These companies may already be in the system"}
        </h3>
        {matches.map((m) => (
          <div key={m.id} style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px 14px", border: "1px solid var(--divider)", borderRadius: "var(--radius-lg)" }}>
            <span style={{ fontSize: 16, fontWeight: 600 }}>{m.name}{m.city ? ` · ${m.city}` : ""}</span>
            <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {m.reasons.map((r) => <span key={r} className="tag tag-accent" style={{ fontSize: 11 }}>{r}</span>)}
              <span className="tag tag-neutral" style={{ fontSize: 11 }}>{m.lifecycleState === "customer" ? "Customer" : m.lifecycleState === "opp" ? "Open opportunity" : "Prospect"}</span>
              <span className="tag tag-neutral" style={{ fontSize: 11 }}>{m.owner ? `Owner: ${m.owner.name}` : "Unassigned"}</span>
            </span>
            <button type="button" className="btn btn-primary" style={{ minHeight: 44, alignSelf: "flex-start" }} disabled={pending} onClick={() => saveTo(m)}>
              Add {who} to {m.name}
            </button>
          </div>
        ))}
        {domainTaken ? (
          <p style={{ margin: 0, fontSize: 13, color: "var(--neutral-700)" }}>That website already belongs to a company above, so a new company can’t be created for it.</p>
        ) : (
          <button type="button" className="btn btn-secondary" style={{ minHeight: 44, alignSelf: "flex-start" }} disabled={pending} onClick={saveNew}>
            None of these — create {co.name} as a {lifecycle === "customer" ? "customer" : "prospect"}
          </button>
        )}
        {errorLine}
        <button type="button" className="btn btn-ghost" style={{ alignSelf: "flex-start", paddingLeft: 0 }} disabled={pending} onClick={() => setStep("review")}>
          <i className="ph-duotone ph-caret-left" /> <span>Back to the card details</span>
        </button>
      </div>
    );
  }

  // Review
  const clearUnsure = (key: string) => { if (unsure.has(key)) setUnsure((prev) => { const n = new Set(prev); n.delete(key); return n; }); };
  const setC = (k: keyof CompanyDraft) => (e: React.ChangeEvent<HTMLInputElement>) => { setCo({ ...co, [k]: e.target.value }); clearUnsure(`company.${k}`); };
  const setP = (k: keyof ContactDraft) => (e: React.ChangeEvent<HTMLInputElement>) => { setCt({ ...ct, [k]: e.target.value }); clearUnsure(`contact.${k}`); };
  const flag = (key: string) => unsure.has(key);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {camera}
      {preview && (
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <img src={preview} alt="Card photo" style={{ width: 96, borderRadius: 6, border: "1px solid var(--divider)" }} />
          <button type="button" className="btn btn-ghost" style={{ minHeight: 40 }} onClick={retake} disabled={pending}>
            <i className="ph-duotone ph-camera-rotate" /> <span>Retake</span>
          </button>
        </div>
      )}
      {unsure.size > 0 && (
        <p style={{ margin: 0, fontSize: 13, color: "var(--neutral-700)" }}>Check the highlighted fields — the card was hard to read there.</p>
      )}

      <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <span style={{ fontSize: 13, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--neutral-700)" }}>This company is a…</span>
        <div role="radiogroup" aria-label="Customer or prospect" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          {(["customer", "prospect"] as const).map((v) => {
            const on = lifecycle === v;
            return (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => { setLifecycle(v); setError(""); }}
                style={{
                  minHeight: 56, fontSize: 17, fontWeight: 600, font: "inherit", cursor: "pointer",
                  borderRadius: "var(--radius-sm)",
                  border: on ? "2px solid var(--accent-500)" : "1px solid var(--neutral-300)",
                  background: on ? "var(--accent-500)" : "#fff",
                  color: on ? "#fff" : "var(--text)",
                  display: "flex", alignItems: "center", justifyContent: "center", gap: 8,
                }}
              >
                <i className={`ph-duotone ${v === "customer" ? "ph-handshake" : "ph-binoculars"}`} style={{ fontSize: 20 }} />
                <span style={{ fontWeight: 600 }}>{v === "customer" ? "Customer" : "Prospect"}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <h3 style={sectionHead}>Contact</h3>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <Field label="First name *" unsure={flag("contact.firstName")}><input className="input" value={ct.firstName} onChange={setP("firstName")} style={inp(flag("contact.firstName"))} /></Field>
          <Field label="Last name" unsure={flag("contact.lastName")}><input className="input" value={ct.lastName} onChange={setP("lastName")} style={inp(flag("contact.lastName"))} /></Field>
        </div>
        <Field label="Title" unsure={flag("contact.title")}><input className="input" value={ct.title} onChange={setP("title")} style={inp(flag("contact.title"))} /></Field>
        <Field label="Phone" unsure={flag("contact.phone")}><input className="input" value={ct.phone} onChange={setP("phone")} inputMode="tel" style={inp(flag("contact.phone"))} /></Field>
        <Field label="Email" unsure={flag("contact.email")}><input className="input" value={ct.email} onChange={setP("email")} inputMode="email" autoCapitalize="none" style={inp(flag("contact.email"))} /></Field>
        <Field label="Where we met"><input className="input" value={metNote} onChange={(e) => setMetNote(e.target.value)} placeholder="e.g. Work Truck Show booth" style={inp(false)} /></Field>
      </section>

      <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <h3 style={sectionHead}>Company</h3>
        <Field label="Company name *" unsure={flag("company.name")}><input className="input" value={co.name} onChange={setC("name")} style={{ ...inp(flag("company.name")), fontWeight: 600 }} /></Field>
        <Field label="Website" unsure={flag("company.website")}><input className="input" value={co.website} onChange={setC("website")} inputMode="url" autoCapitalize="none" style={inp(flag("company.website"))} /></Field>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <Field label="Main phone" unsure={flag("company.phone")}><input className="input" value={co.phone} onChange={setC("phone")} inputMode="tel" style={inp(flag("company.phone"))} /></Field>
          <Field label="General email" unsure={flag("company.email")}><input className="input" value={co.email} onChange={setC("email")} inputMode="email" autoCapitalize="none" style={inp(flag("company.email"))} /></Field>
        </div>
        <Field label="Street address" unsure={flag("company.address")}><input className="input" value={co.address} onChange={setC("address")} style={inp(flag("company.address"))} /></Field>
        <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", gap: 10 }}>
          <Field label="City" unsure={flag("company.city")}><input className="input" value={co.city} onChange={setC("city")} style={inp(flag("company.city"))} /></Field>
          <Field label="State" unsure={flag("company.state")}><input className="input" value={co.state} onChange={setC("state")} maxLength={2} style={inp(flag("company.state"))} /></Field>
          <Field label="ZIP" unsure={flag("company.zip")}><input className="input" value={co.zip} onChange={setC("zip")} inputMode="numeric" style={inp(flag("company.zip"))} /></Field>
        </div>
      </section>

      {errorLine}
      <button
        type="button"
        className="btn btn-primary"
        style={{ minHeight: 56, fontSize: 18 }}
        disabled={pending || !lifecycle || !co.name.trim() || !ct.firstName.trim()}
        onClick={check}
      >
        {pending ? "Saving…" : "Save and open company"}
      </button>
      {!lifecycle && <span style={{ fontSize: 13, color: "var(--neutral-700)", marginTop: -12 }}>Tap Customer or Prospect to save.</span>}
    </div>
  );
}

const sectionHead: React.CSSProperties = { margin: 0, fontSize: 18, fontWeight: 600, color: "var(--accent-700)" };
const inp = (unsure: boolean): React.CSSProperties => ({
  minHeight: 44, fontSize: 15,
  ...(unsure ? { borderColor: "var(--color-accent-2-500, #d6336c)", background: "var(--color-accent-2-50, #fff5f8)" } : {}),
});

function Field({ label, unsure, children }: { label: string; unsure?: boolean; children: React.ReactNode }) {
  return (
    <div className="field">
      <label>
        {label}
        {unsure && <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 600, color: "var(--color-accent-2-700, #aa0b56)" }}>check</span>}
      </label>
      {children}
    </div>
  );
}
