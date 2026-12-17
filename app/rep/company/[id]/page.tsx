import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRep } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { outcomeMeta, EVENT_ICONS } from "@/lib/rep/outcomes";
import { brandRampVars } from "@/lib/brand/ramp";
import { LogOutcomeForm } from "./log-form";
import { ActivityTimeline, CompanyActions, CompanyDetailsEditor, ContactsSection, OpportunitiesSection, PriorityPicker } from "./detail-extras";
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
  // teammate, helping out); the owner is set in Edit company.
  const company = await data.getCompanyForView(ctx, id);
  if (!company) notFound();

  const [outreach, queue, distributor, contacts, opps, messages, teamReps, oppEvents] = await Promise.all([
    data.listInteractions(ctx, id, 500),
    data.listRepQueue(ctx),
    data.getDistributorById(ctx.distributorId!),
    data.listContacts(ctx, id),
    data.listOpportunities(ctx, id, { limit: 3, offset: 0 }),
    data.listActiveMessages(ctx),
    data.listTeamReps(ctx),
    data.listOpportunityEvents(ctx, id),
  ]);

  // Activity feed: call outcomes plus an "Opportunity identified" entry for each
  // opportunity, newest first.
  const interactions = [
    ...outreach,
    ...oppEvents.map((o) => ({
      id: `opp-${o.id}`,
      outcome: "opp",
      note: [o.name, fmtMoney(o.amount)].filter(Boolean).join(" · ") || null,
      createdAt: o.createdAt,
      repEmail: o.creatorEmail ?? "",
    })),
  ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const qIndex = queue.findIndex((c) => c.id === id);
  const position = qIndex >= 0 ? `${qIndex + 1} of ${queue.length} today` : "";

  const total = company.totalVehicles ?? (company.truckCount ?? 0) + (company.vanCount ?? 0);

  // Header status is just Prospect or Customer (a company with an open
  // opportunity is still a prospect until it's won).
  const stateLabel = company.lifecycleState === "customer" ? "Customer" : "Prospect";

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
          {/* Industry tag in the distributor's secondary (accent) color, status as plain text beside it */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            {company.industryPrimary && (
              <span className="tag" style={{ fontSize: 13, fontWeight: 600, letterSpacing: "0.04em", textTransform: "uppercase", padding: "4px 10px", background: "var(--color-accent-2)", color: "#fff", border: "1px solid transparent" }}>
                {company.industryPrimary}
              </span>
            )}
            <span style={{ fontSize: 14, fontWeight: 600, color: "var(--neutral-800)" }}>{stateLabel}</span>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start" }}>
            <h2 style={{ margin: 0, fontSize: 27, fontWeight: 600, lineHeight: 1.12, textWrap: "pretty" }}>
              {company.name}
            </h2>
            <PriorityPicker companyId={company.id} score={company.priorityScore} />
          </div>
          {company.notes?.trim() && (
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: "var(--neutral-800)", whiteSpace: "pre-wrap", padding: "10px 12px", background: "color-mix(in srgb, var(--accent-700) 6%, transparent)", borderRadius: "var(--radius-md)" }}>
              {company.notes}
            </p>
          )}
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
          {/* Latest activities: the newest 3, with a "Show full timeline" link
              when there are more */}
          <div style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 6 }}>
            <span style={{ fontSize: 11, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--neutral-700)" }}>
              Latest Activities
            </span>
            {interactions.length === 0 ? (
              <span style={{ fontSize: 14, color: "var(--neutral-700)" }}>No recorded outreach yet.</span>
            ) : (
              <ActivityTimeline
                total={interactions.length}
                preview={interactions.slice(0, 3).map(activityRow)}
                rest={interactions.slice(3).map(activityRow)}
              />
            )}
          </div>
        </div>

        <ContactsSection companyId={company.id} contacts={contacts} />

        {/* Call actions (extra space after Contacts) */}
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}>
          {company.phone ? (
            <a href={tel} className="btn btn-primary" style={{ minHeight: 56, fontSize: 18 }}>
              <i className="ph-duotone ph-phone" style={{ fontSize: 22 }} />
              <span>Call {company.phone}</span>
            </a>
          ) : (
            // No phone: the editor's "Add phone number" button takes the call button's place.
            <CompanyDetailsEditor companyId={company.id} details={pickCompanyDetails(company)} addPhoneProminent owner={owner} />
          )}
          <CompanyActions
            companyId={company.id}
            details={pickCompanyDetails(company)}
            notes={company.notes}
            owner={owner}
            mapUrl={mapUrl}
            webUrl={webUrl}
          />
        </div>

        <SectionDivider />

        {/* Log outcome */}
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <h3 style={{ margin: 0, color: "var(--accent-700)", display: "flex", alignItems: "center", gap: 8, fontSize: 25, fontWeight: 600 }}>
            <i className="ph-duotone ph-phone-call" style={{ fontSize: 26 }} />
            <span>Log Outcome</span>
          </h3>
          <LogOutcomeForm companyId={company.id} />
        </div>


        <SectionDivider />

        <OpportunitiesSection companyId={company.id} opportunities={opps.rows} total={opps.total} />
      </div>
    </div>
  );
}

function activityRow(i: { id: string; outcome: string; note: string | null; createdAt: Date | string; repEmail: string }) {
  const def = outcomeMeta(i.outcome) ?? EVENT_ICONS[i.outcome];
  // "Opportunity identified" stands out in the distributor's secondary (accent) color.
  const isOpp = i.outcome === "opp";
  return (
    <div key={i.id} style={{ display: "grid", gridTemplateColumns: "22px 1fr", gap: 10 }}>
      <i className={`ph-duotone ${def?.icon ?? "ph-circle"}`} style={{ fontSize: 18, color: isOpp ? "var(--color-accent-2)" : "var(--accent-700)", paddingTop: 2 }} />
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 15, fontWeight: 600, color: isOpp ? "var(--color-accent-2)" : undefined }}>{def?.label ?? i.outcome}</span>
        <span style={{ fontSize: 12, color: "var(--neutral-700)" }}>
          {[fmtDate(i.createdAt), i.repEmail].filter(Boolean).join(" · ")}
        </span>
        {i.note && <span style={{ fontSize: 14, color: "var(--neutral-800)" }}>{i.note}</span>}
      </div>
    </div>
  );
}

/** A divider between page sections; the page's 32px gap sits on both sides of it. */
function SectionDivider() {
  return <hr style={{ margin: 0, border: "none", borderTop: "1px solid var(--divider)" }} />;
}

function fmtMoney(a: string | null): string | null {
  return a && Number.isFinite(Number(a)) ? `$${Number(a).toLocaleString("en-US", { maximumFractionDigits: 0 })}` : null;
}

function fmtDate(d: Date | string): string {
  const date = new Date(d);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  return date.toLocaleDateString("en-US", date.getFullYear() === today.getFullYear() ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}
