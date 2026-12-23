import Link from "next/link";
import { LEAD_SOURCE_LABEL } from "@/lib/import/engine";
import { notFound } from "next/navigation";
import { requireRole, getCurrentUser } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { outcomeMeta, EVENT_ICONS } from "@/lib/rep/outcomes";
import { ManagerShell } from "../../manager-shell";
import { LogOutcomeForm } from "@/app/rep/company/[id]/log-form";
import { CompanyNotes, CompanyDetailsEditor, ContactsSection, OpportunitiesSection, PriorityPicker } from "@/app/rep/company/[id]/detail-extras";
import { pickCompanyDetails } from "@/lib/rep/company-details";
import { AddressTypeTag } from "@/app/address-type-tag";
import { ToastHost } from "@/app/rep/toast-host";

// Manager company profile: the full company record for any company in the
// manager's distributor. Managers can do everything a rep does here — log
// outcomes, edit notes, and add/edit contacts and opportunities — using the
// same components as /rep/company/[id].
export default async function ManagerCompanyPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const ctx = await requireRole("manager");

  const company = await data.getCompanyInDistributor(ctx, id);
  if (!company) notFound();

  const [interactions, contacts, opps, reps, distributor, user] = await Promise.all([
    data.listInteractions(ctx, id, 100),
    data.listContacts(ctx, id),
    data.listOpportunities(ctx, id, { limit: 3, offset: 0 }),
    data.listReps(ctx),
    data.getDistributorById(ctx.distributorId!),
    getCurrentUser(),
  ]);

  const ownerEmail = company.ownerUserId
    ? reps.find((r) => r.id === company.ownerUserId)?.email ?? "Assigned"
    : null;

  const today = new Date().toISOString().slice(0, 10);
  const total = company.totalVehicles ?? (company.truckCount ?? 0) + (company.vanCount ?? 0);
  const last = interactions[0];
  const lastLabel = last
    ? `${outcomeMeta(last.outcome)?.label ?? last.outcome}, ${fmtDate(last.createdAt)}`
    : "None yet";
  const followUp = company.followUpDate ?? company.nextEligibleDate;
  const nextLabel = company.suppressed
    ? "—"
    : !followUp || followUp <= today
      ? "Eligible now"
      : followUp >= "3000-01-01"
        ? "No follow-up"
        : followUp;

  const [stateLabel, stateClass] = company.suppressed
    ? [company.suppressed === "dnc" ? "Do not contact" : "Removed from outreach", "tag-accent-2"]
    : company.lifecycleState === "opp"
      ? ["Opportunity identified", "tag-accent-2"]
      : company.lifecycleState === "customer"
        ? ["Existing customer", "tag-neutral"]
        : ["Prospect", "tag-accent"];

  const webUrl = company.website
    ? company.website.startsWith("http")
      ? company.website
      : "https://" + company.website
    : undefined;
  const address = [company.address, company.city, company.state, company.zip].filter(Boolean).join(", ");

  return (
    <ManagerShell
      brandName={distributor?.name ?? "Distributor"}
      primaryColor={distributor?.primaryColor}
      secondaryColor={distributor?.secondaryColor}
      logoUrl={distributor?.logoUrl}
      userEmail={user?.email}
      active="companies"
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 32, maxWidth: 1200 }}>
        <Link href="/manager/companies" className="btn btn-ghost" style={{ alignSelf: "flex-start", paddingLeft: 0 }}>
          <i className="ph-duotone ph-caret-left" />
          <span>Companies</span>
        </Link>

        {/* Identity */}
        <div style={{ display: "flex", justifyContent: "space-between", gap: 24, alignItems: "flex-start", marginTop: -20 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <h1 style={{ margin: 0, fontSize: 34, fontWeight: 600, lineHeight: 1.1 }}>{company.name}</h1>
            {company.industryPrimary && (
              <div style={{ fontSize: 15, color: "var(--neutral-800)" }}>{company.industryPrimary}</div>
            )}
            {address && (
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 15, color: "var(--neutral-800)" }}>
                <span>{address}</span>
                <AddressTypeTag type={company.addressType} />
              </div>
            )}
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", paddingTop: 4 }}>
              <span className={`tag ${stateClass}`}>{stateLabel}</span>
              <span className="tag tag-neutral">Owner: {ownerEmail ?? "Unassigned"}</span>
              <span className="tag tag-neutral" title="Where this record came from (Local Search < VIO < Customer Data)">Source: {LEAD_SOURCE_LABEL[company.leadSource]}</span>
            </div>
          </div>
          <PriorityPicker companyId={company.id} score={company.priorityScore} size={34} />
        </div>

        {/* Key facts */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 20 }}>
          <Stat label="Phone" value={company.phone ?? "—"} />
          <Stat label="Website" value={company.website ?? "—"} href={webUrl} />
          <Stat
            label="Fleet"
            value={
              total > 0
                ? `${total} vehicles${company.truckCount != null ? ` · ${company.truckCount} trucks` : ""}${company.vanCount != null ? ` · ${company.vanCount} vans` : ""}`
                : "—"
            }
          />
          <Stat label="Attempts" value={String(interactions.length)} />
          <Stat label="Last outreach" value={lastLabel} />
          <Stat label="Next" value={nextLabel} />
        </div>
        <div style={{ marginTop: -16, maxWidth: 560 }}>
          <CompanyDetailsEditor companyId={company.id} details={pickCompanyDetails(company)} />
        </div>

        {company.priorityExplanation && (
          <Section title="Why this priority">
            <p style={{ margin: 0, fontSize: 15, color: "var(--neutral-800)" }}>{company.priorityExplanation}</p>
          </Section>
        )}

        {company.description && (
          <Section title="About">
            <p style={{ margin: 0, fontSize: 15, color: "var(--neutral-800)" }}>{company.description}</p>
          </Section>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(340px,1fr))", gap: 48, alignItems: "start" }}>
          {/* Left: the record */}
          <div style={{ display: "flex", flexDirection: "column", gap: 32, minWidth: 0 }}>
            <CompanyNotes companyId={company.id} initial={company.notes} />
            <ContactsSection companyId={company.id} contacts={contacts} />
            <OpportunitiesSection companyId={company.id} opportunities={opps.rows} total={opps.total} />
          </div>

          {/* Right: log an outcome, then the activity it adds to */}
          <div style={{ display: "flex", flexDirection: "column", gap: 32, minWidth: 0 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <h2 style={{ margin: 0, color: "var(--accent-700)", display: "flex", alignItems: "center", gap: 8, fontSize: 22, fontWeight: 600 }}>
                <i className="ph-duotone ph-phone-call" style={{ fontSize: 24 }} />
                <span>Log Outcome</span>
              </h2>
              <LogOutcomeForm companyId={company.id} variant="manager" />
            </div>

            <Section title="Activity">
              {interactions.length === 0 ? (
                <Empty>No recorded outreach yet.</Empty>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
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
              )}
            </Section>
          </div>
        </div>
      </div>
      <ToastHost />
    </ManagerShell>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>{title}</h2>
      {children}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <span style={{ fontSize: 14, color: "var(--neutral-700)" }}>{children}</span>;
}

function Stat({ label, value, href }: { label: string; value: string; href?: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
      <span style={{ fontSize: 11, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--neutral-700)" }}>
        {label}
      </span>
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" style={{ fontSize: 15, color: "var(--accent-700)", overflowWrap: "anywhere" }}>
          {value}
        </a>
      ) : (
        <span style={{ fontSize: 15, lineHeight: 1.3 }}>{value}</span>
      )}
    </div>
  );
}

function fmtDate(d: Date | string): string {
  const date = new Date(d);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
