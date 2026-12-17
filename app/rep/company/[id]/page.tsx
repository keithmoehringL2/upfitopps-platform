import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRep } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { outcomeMeta, EVENT_ICONS } from "@/lib/rep/outcomes";
import { brandRampVars } from "@/lib/brand/ramp";
import { LogOutcomeForm } from "./log-form";
import { CompanyHeaderEdits, CompanyDetailsEditor, ContactsSection, OpportunitiesSection, PriorityPicker } from "./detail-extras";
import { pickCompanyDetails } from "@/lib/rep/company-details";
import { MessageBubbles } from "../../message-bubbles";

export default async function RepCompanyPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const ctx = await requireRep();

  // Any rep can open and work any company in their distributor (covering for a
  // teammate, helping out); the owner tag just shows whose queue it's in.
  const company = await data.getCompanyForView(ctx, id);
  if (!company) notFound();
  const isMine = company.ownerUserId === ctx.userId;
  const ownerLabel = isMine ? "You" : company.ownerUserId ? company.ownerName?.trim() || company.ownerEmail || "Another rep" : "Unassigned";

  const [interactions, queue, distributor, contacts, opps, messages, teamReps] = await Promise.all([
    data.listInteractions(ctx, id),
    data.listRepQueue(ctx),
    data.getDistributorById(ctx.distributorId!),
    data.listContacts(ctx, id),
    data.listOpportunities(ctx, id, { limit: 3, offset: 0 }),
    data.listActiveMessages(ctx),
    data.listTeamReps(ctx),
  ]);

  const today = new Date().toISOString().slice(0, 10);
  const qIndex = queue.findIndex((c) => c.id === id);
  const position = qIndex >= 0 ? `${qIndex + 1} of ${queue.length} today` : "";

  const total = company.totalVehicles ?? (company.truckCount ?? 0) + (company.vanCount ?? 0);
  const last = interactions[0];
  const lastLabel = last
    ? `${outcomeMeta(last.outcome)?.label ?? last.outcome}, ${fmtDate(last.createdAt)}`
    : "None yet";
  const nextLabel = company.suppressed
    ? "—"
    : !company.nextEligibleDate || company.nextEligibleDate <= today
      ? "Eligible now"
      : company.nextEligibleDate >= "3000-01-01"
        ? "No follow-up"
        : company.nextEligibleDate;

  const [stateLabel, stateClass] = company.suppressed
    ? [company.suppressed === "dnc" ? "Do not contact" : "Removed from outreach", "tag-accent-2"]
    : company.lifecycleState === "opp"
      ? ["Opportunity identified", "tag-accent-2"]
      : company.lifecycleState === "customer"
        ? ["Existing customer", "tag-neutral"]
        : ["Prospect", "tag-accent"];

  const owner = {
    current: company.ownerUserId,
    reps: teamReps.map((r) => ({ id: r.id, label: r.id === ctx.userId ? `${r.name?.trim() || r.email} (you)` : r.name?.trim() || r.email })),
  };

  const tel = company.phone ? "tel:" + company.phone.replace(/\D/g, "") : undefined;
  const mapUrl = company.address
    ? "https://maps.google.com/?q=" +
      encodeURIComponent([company.address, company.city, company.state, company.zip].filter(Boolean).join(", "))
    : undefined;
  const webUrl = company.website
    ? company.website.startsWith("http")
      ? company.website
      : "https://" + company.website
    : undefined;

  return (
    <div
      style={{
        ...brandRampVars(distributor?.primaryColor, distributor?.secondaryColor),
        minHeight: "100dvh",
        maxWidth: 480,
        margin: "0 auto",
        background: "var(--bg)",
        fontFamily: "var(--font-serif)",
        color: "var(--text)",
      }}
    >
      <div style={{ padding: "16px 20px calc(96px + env(safe-area-inset-bottom))", display: "flex", flexDirection: "column", gap: 32 }}>
        {/* Header */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <Link href="/rep" className="btn btn-ghost" style={{ fontSize: 15, paddingLeft: 0, minHeight: 44 }}>
            <i className="ph-duotone ph-caret-left" />
            <span>Queue</span>
          </Link>
          {position && <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>{position}</span>}
        </div>

        {/* Manager messages (F-3) */}
        <MessageBubbles messages={messages} />

        {/* Identity */}
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: -16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start" }}>
            <h2 style={{ margin: 0, fontSize: 27, fontWeight: 600, lineHeight: 1.12, textWrap: "pretty" }}>
              {company.name}
            </h2>
            <PriorityPicker companyId={company.id} score={company.priorityScore} />
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: -2 }}>
            <span className={`tag ${stateClass}`}>{stateLabel}</span>
            {company.industryPrimary && <span className="tag tag-neutral">{company.industryPrimary}</span>}
            <span className="tag tag-neutral">Owner: {ownerLabel}</span>
          </div>
          <div style={{ fontSize: 14, color: "var(--neutral-800)" }}>
            {[company.address, company.city, company.state, company.zip].filter(Boolean).join(", ")}
          </div>
          <CompanyHeaderEdits companyId={company.id} details={pickCompanyDetails(company)} notes={company.notes} owner={owner} />
          {(total > 0 || company.fleetMix != null) && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingTop: 4 }}>
              <div style={{ display: "flex", gap: 20, alignItems: "baseline" }}>
                <div><span style={{ fontSize: 22, fontWeight: 600 }}>{total}</span> <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>vehicles</span></div>
                {company.truckCount != null && (
                  <div><span style={{ fontSize: 17, fontWeight: 600 }}>{company.truckCount}</span> <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>trucks</span></div>
                )}
                {company.vanCount != null && (
                  <div><span style={{ fontSize: 17, fontWeight: 600 }}>{company.vanCount}</span> <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>vans</span></div>
                )}
              </div>
              {company.fleetMix != null && (
                <div style={{ fontSize: 13, color: "var(--neutral-800)" }}>{String(company.fleetMix)}</div>
              )}
            </div>
          )}
        </div>

        {/* Call actions */}
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: -8 }}>
          {company.phone ? (
            <a href={tel} className="btn btn-primary" style={{ minHeight: 56, fontSize: 18 }}>
              <i className="ph-duotone ph-phone" style={{ fontSize: 22 }} />
              <span>Call {company.phone}</span>
            </a>
          ) : (
            // No phone: the editor's "Add phone number" button takes the call button's place.
            <CompanyDetailsEditor companyId={company.id} details={pickCompanyDetails(company)} addPhoneProminent owner={owner} />
          )}
          <div style={{ display: "flex", gap: 10 }}>
            <a href={mapUrl} target="_blank" rel="noopener noreferrer" className="btn btn-secondary" style={{ flex: 1, minHeight: 44 }}>
              <i className="ph-duotone ph-map-pin" />
              Directions
            </a>
            <a href={webUrl} target="_blank" rel="noopener noreferrer" className="btn btn-secondary" style={{ flex: 1, minHeight: 44 }}>
              <i className="ph-duotone ph-globe" />
              Website
            </a>
          </div>
        </div>

        {/* Log outcome */}
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <h3 style={{ margin: 0, color: "var(--accent-700)", display: "flex", alignItems: "center", gap: 8, fontSize: 25, fontWeight: 600 }}>
            <i className="ph-duotone ph-phone-call" style={{ fontSize: 26 }} />
            <span>Log Outcome</span>
          </h3>
          <LogOutcomeForm companyId={company.id} />
        </div>

        {/* Activity: attempts / last / next, then the outreach history */}
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <h3 style={{ margin: 0, color: "var(--accent-700)", display: "flex", alignItems: "center", gap: 8, fontSize: 25, fontWeight: 600 }}>
            <i className="ph-duotone ph-clock-counter-clockwise" style={{ fontSize: 26 }} />
            <span>Activity</span>
          </h3>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3,minmax(0,1fr))", gap: 12 }}>
            <Stat label="Attempts" value={String(interactions.length)} />
            <Stat label="Last" value={lastLabel} small />
            <Stat label="Next" value={nextLabel} small />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {interactions.length === 0 && (
              <span style={{ fontSize: 14, color: "var(--neutral-700)" }}>No recorded outreach yet.</span>
            )}
            {interactions.map((i) => {
              const def = outcomeMeta(i.outcome) ?? EVENT_ICONS[i.outcome];
              return (
                <div key={i.id} style={{ display: "grid", gridTemplateColumns: "22px 1fr", gap: 10 }}>
                  <i className={`ph-duotone ${def?.icon ?? "ph-circle"}`} style={{ fontSize: 18, color: "var(--accent-700)", paddingTop: 2 }} />
                  <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span style={{ fontSize: 15, fontWeight: 600 }}>{def?.label ?? i.outcome}</span>
                    <span style={{ fontSize: 12, color: "var(--neutral-700)" }}>
                      {fmtDate(i.createdAt)} · {i.repEmail}
                    </span>
                    {i.note && <span style={{ fontSize: 14, color: "var(--neutral-800)" }}>{i.note}</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <ContactsSection companyId={company.id} contacts={contacts} />

        <OpportunitiesSection companyId={company.id} opportunities={opps.rows} total={opps.total} />
      </div>
    </div>
  );
}

function Stat({ label, value, small }: { label: string; value: string; small?: boolean }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <span style={{ fontSize: 11, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--neutral-700)" }}>
        {label}
      </span>
      <span style={{ fontSize: small ? 14 : 22, fontWeight: small ? 400 : 600, lineHeight: 1.3 }}>{value}</span>
    </div>
  );
}

function fmtDate(d: Date | string): string {
  const date = new Date(d);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
