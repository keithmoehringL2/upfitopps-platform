"use client";

import { useEffect, useMemo, useState, useTransition } from "react";

import { createLocalSearchRunAction, listIndustriesAction } from "@/lib/prep/actions";

interface Distributor {
  id: string;
  name: string;
}

const card: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 16,
  padding: 20,
  border: "1px solid var(--neutral-300)",
  borderRadius: 12,
  background: "var(--surface, #fff)",
};

export function LocalSearchProcessor({ distributors }: { distributors: Distributor[] }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const [distributorId, setDistributorId] = useState("");
  const [runName, setRunName] = useState("");
  const [industries, setIndustries] = useState<string[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [radiusKm, setRadiusKm] = useState("8");

  useEffect(() => {
    listIndustriesAction().then(setIndustries).catch(() => setIndustries([]));
  }, []);

  const canStart = useMemo(
    () =>
      !!distributorId &&
      picked.size > 0 &&
      Number.isFinite(parseFloat(lat)) &&
      Number.isFinite(parseFloat(lng)) &&
      parseFloat(radiusKm) > 0,
    [distributorId, picked, lat, lng, radiusKm],
  );

  function toggle(name: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  function start() {
    setError(null);
    setResult(null);
    startTransition(async () => {
      const res = await createLocalSearchRunAction({
        distributorId,
        name: runName,
        industries: [...picked],
        centerLat: parseFloat(lat),
        centerLng: parseFloat(lng),
        radiusMeters: Math.round(parseFloat(radiusKm) * 1000),
      });
      if ("error" in res) return setError(res.error);
      setResult(res.runId);
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, maxWidth: 760 }}>
      <header>
        <h1 style={{ margin: 0, fontSize: 30, fontWeight: 600 }}>Local search processor</h1>
        <p style={{ margin: "6px 0 0", color: "var(--neutral-700)" }}>
          Discover businesses in a territory via Google Places, then run the full pipeline
          (clean-up, website + name checks, contacts, address check, dedupe) and export an
          import-ready file. The worker processes the run in the background.
        </p>
      </header>

      {error && (
        <div className="tag tag-outline" style={{ color: "var(--color-danger, #b00)", padding: "10px 14px" }}>
          {error}
        </div>
      )}

      {result ? (
        <section style={card}>
          <strong>Run started.</strong>
          <p style={{ margin: 0, color: "var(--neutral-700)" }}>
            The worker will pick it up and process the stages. Track progress and export on the{" "}
            <a href={`/data-prep/export`}>Export &amp; dashboard</a> tab, and work any flagged items on{" "}
            <a href={`/data-prep/review`}>Review</a>.
          </p>
          <div style={{ fontSize: 12, color: "var(--neutral-600)" }}>Run id: {result}</div>
          <div>
            <button className="btn btn-secondary" onClick={() => { setResult(null); setPicked(new Set()); setRunName(""); }}>
              Start another
            </button>
          </div>
        </section>
      ) : (
        <section style={card}>
          <Field label="Distributor">
            <select className="input" value={distributorId} onChange={(e) => setDistributorId(e.target.value)}>
              <option value="">Select a distributor…</option>
              {distributors.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </Field>

          <Field label="Run name">
            <input
              className="input"
              type="text"
              placeholder="e.g. PTC Discovery"
              value={runName}
              onChange={(e) => setRunName(e.target.value)}
            />
            <span style={{ fontSize: 12, color: "var(--neutral-600)" }}>
              A label to tell this run apart from others (optional).
            </span>
          </Field>

          <Field label={`Industries${picked.size ? ` (${picked.size} selected)` : ""}`}>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
                gap: 6,
                maxHeight: 220,
                overflowY: "auto",
                border: "1px solid var(--neutral-300)",
                borderRadius: 8,
                padding: 10,
              }}
            >
              {industries.length === 0 && (
                <span style={{ fontSize: 13, color: "var(--neutral-600)" }}>No industries seeded.</span>
              )}
              {industries.map((name) => (
                <label key={name} style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}>
                  <input type="checkbox" checked={picked.has(name)} onChange={() => toggle(name)} />
                  {name}
                </label>
              ))}
            </div>
          </Field>

          <Field label="Territory center">
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <input
                className="input"
                style={{ maxWidth: 200 }}
                type="text"
                inputMode="decimal"
                placeholder="Latitude (e.g. 41.4993)"
                value={lat}
                onChange={(e) => setLat(e.target.value)}
              />
              <input
                className="input"
                style={{ maxWidth: 200 }}
                type="text"
                inputMode="decimal"
                placeholder="Longitude (e.g. -81.6944)"
                value={lng}
                onChange={(e) => setLng(e.target.value)}
              />
            </div>
            <span style={{ fontSize: 12, color: "var(--neutral-600)" }}>
              Right-click a spot in Google Maps to copy its lat/long.
            </span>
          </Field>

          <Field label="Radius (km)">
            <input
              className="input"
              style={{ maxWidth: 140 }}
              type="text"
              inputMode="decimal"
              value={radiusKm}
              onChange={(e) => setRadiusKm(e.target.value)}
            />
            <span style={{ fontSize: 12, color: "var(--neutral-600)" }}>
              Start small (a few km) to keep Places cost low while you shake things out.
            </span>
          </Field>

          <div>
            <button className="btn btn-primary" disabled={pending || !canStart} onClick={start}>
              {pending ? "Starting…" : "Start run"}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ fontSize: 13, fontWeight: 600, color: "var(--neutral-800)" }}>{label}</span>
      {children}
    </label>
  );
}
