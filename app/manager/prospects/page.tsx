import Link from "next/link";
import { requireRole } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { requestTimeZone } from "@/lib/manager/request-tz";
import { DashboardShell } from "../dashboard/shell";
import { EYEBROW, H3, ModuleHeader, SegmentedBar } from "../dashboard/ui";
import { ModuleFilters } from "../dashboard/module-filters";
import { WeeklyChart } from "../dashboard/weekly-chart";
import { OpenOpportunities, parseOppListParams } from "../dashboard/open-opportunities";
import { companiesHref, type CarriedFilters, type ReportViewKey } from "@/lib/manager/report-views";

// Prospects module: the lead breakdown (funnel) for every non-customer company,
// narrowed by the Industry / Sales rep / Priority filters in the URL query.
export default async function ProspectsModulePage({
  searchParams,
}: {
  searchParams: Promise<{ industry?: string; rep?: string; priority?: string; source?: string; page?: string; sort?: string; dir?: string }>;
}) {
  const sp = await searchParams;
  const current = {
    industry: sp.industry ?? "",
    rep: sp.rep ?? "",
    source: sp.source ?? "",
    priority: (["hi", "mid", "lo"] as const).includes(sp.priority as "hi") ? (sp.priority as string) : "",
  };
  const ctx = await requireRole("manager");
  const filters = {
    industry: current.industry || undefined,
    ownerUserId: current.rep || undefined,
    priority: (current.priority || undefined) as "hi" | "mid" | "lo" | undefined,
    source: current.source || undefined,
  };
  const { page, sort } = parseOppListParams(sp);
  const [{ funnel: f, activityStatus, rates, industries, reps, programs, dailyAttempts, weekTotals }, openOpps] = await Promise.all([
    data.getProspectFunnel(ctx, filters, await requestTimeZone()),
    data.listModuleOpenOpportunities(ctx, "prospects", filters, page, sort),
  ]);
  const pool = f.poolTotal || 1;
  // Every report below links to the Companies tab with its companies selected
  // and these filters carried over.
  const carry: CarriedFilters = current;
  const funnel: { view: ReportViewKey; label: string; n: number; sub: string }[] = [
    { view: "prospects", label: "Total prospects", n: f.poolTotal, sub: `${f.assigned} assigned · ${f.unassigned} unassigned` },
    { view: "attempted", label: "Outreach attempted", n: f.attempted, sub: "At least one recorded attempt" },
    { view: "contacted", label: "Contacted", n: f.contacted, sub: "Spoke with a gatekeeper or decision-maker" },
    { view: "dm", label: "Decision-makers identified", n: f.decisionMakers, sub: "Primary confirmed by a rep" },
    { view: "opps", label: "Opportunities", n: f.opportunities, sub: f.contacted ? `${Math.round((f.opportunities / f.contacted) * 100)}% of contacted` : "None yet" },
  ];

  return (
    <DashboardShell ctx={ctx}>
      <ModuleHeader
        module="prospects"
        right={
          <Link href="/manager/companies" className="btn btn-secondary" style={{ textDecoration: "none" }}>
            View all companies
          </Link>
        }
      />
      <ModuleFilters industries={industries} reps={reps} programs={programs} current={current} />
      <section style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 16, flexWrap: "wrap" }}>
          <h3 style={H3}>Lead breakdown</h3>
          <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>{current.industry || current.rep || current.priority || current.source ? "Filtered prospects" : "All prospects to date"} · share of total</span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 28 }}>
          {funnel.map((l) => {
            const pct = Math.round((l.n / pool) * 100);
            return (
              <Link key={l.label} href={companiesHref(l.view, carry)} className="report-link" title={`View these ${l.n} companies`} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={EYEBROW}>{l.label}</span>
                <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
                  <span style={{ fontSize: 44, fontWeight: 600, lineHeight: 1, letterSpacing: "-0.02em" }}>{l.n}</span>
                  <span style={{ fontSize: 18, fontWeight: 600, color: "var(--accent-700)" }}>{pct}%</span>
                </div>
                <div style={{ height: 8, background: "var(--neutral-100)", borderRadius: "var(--radius-md)" }}>
                  <div style={{ height: "100%", width: `${pct}%`, background: "var(--accent-500)", borderRadius: "var(--radius-md)" }} />
                </div>
                <span style={{ fontSize: 13, color: "var(--neutral-800)" }}>{l.sub}</span>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Shade runs strong → faded → gray: recent → stale → never. */}
      <SegmentedBar
        title="Prospect activity"
        note="By most recent logged activity"
        totalLabel="Total prospects"
        total={f.poolTotal}
        totalHref={companiesHref("prospects", carry)}
        segments={[
          { label: "Active", n: activityStatus.active, sub: "Activity in the last 60 days", color: "var(--accent-500)", href: companiesHref("active", carry) },
          { label: "Inactive", n: activityStatus.inactive, sub: "Last activity over 60 days ago", color: "var(--accent-300)", href: companiesHref("inactive", carry) },
          { label: "Never contacted", n: activityStatus.never, sub: "No activity logged", color: "var(--neutral-300)", href: companiesHref("never", carry) },
        ]}
      />

      <WeeklyChart
        days={dailyAttempts}
        totals={weekTotals}
        copy={{
          title: "Outreach attempts, last 7 days",
          totalLabel: "Attempts",
          companiesLabel: "Companies attempted",
          totalNoun: ["attempt", "attempts"],
          companiesNoun: ["unique company attempted", "unique companies attempted"],
          note: "Attempts = no answer, voicemail, gatekeeper, decision-maker, texted or emailed outcomes on prospects. A company attempted on two different days counts on each day, but once in the weekly total.",
        }}
      />

      <section style={{ display: "flex", flexDirection: "column", gap: 18, marginTop: 24 }}>
        <h3 style={H3}>Prospect rates</h3>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: 32 }}>
          <RateRing href={companiesHref("dm", carry)} label="Decision-makers identified" sub="Prospects with a contact marked as decision-maker" rate={rates.decisionMakers} />
          <RateRing href={companiesHref("never", carry)} label="Never contacted" sub="Prospects with no activity logged" rate={rates.neverContacted} />
          <RateRing href={companiesHref("has-opp", carry)} label="Opportunities created" sub="Prospects with at least one sales opportunity" rate={rates.withOpportunity} />
          <RateRing href={companiesHref("converted", carry)} label="Prospects converted" sub="Prospects that became customers" rate={rates.converted} />
        </div>
      </section>

      <OpenOpportunities basePath="/manager/prospects" list={openOpps} query={sp} sort={sort} emptyText="No open opportunities for these prospects." />
    </DashboardShell>
  );
}

// Circle percentage chart: share of a base, with the count underneath.
function RateRing({ href, label, sub, rate }: { href: string; label: string; sub: string; rate: { n: number; of: number } }) {
  const pct = rate.of ? Math.round((rate.n / rate.of) * 100) : 0;
  const r = 52;
  const c = 2 * Math.PI * r;
  return (
    <Link href={href} className="report-link" title={`${label}: ${rate.n} of ${rate.of} (${pct}%) — view these companies`} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10, textAlign: "center" }}>
      <svg width={132} height={132} viewBox="0 0 132 132" role="img" aria-label={`${label} ${pct}%`}>
        <circle cx={66} cy={66} r={r} fill="none" stroke="var(--neutral-100)" strokeWidth={12} />
        {rate.n > 0 && (
          <circle
            cx={66}
            cy={66}
            r={r}
            fill="none"
            stroke="var(--accent-500)"
            strokeWidth={12}
            strokeLinecap="round"
            strokeDasharray={`${(Math.max(pct, 1) / 100) * c} ${c}`}
            transform="rotate(-90 66 66)"
          />
        )}
        <text x={66} y={66} textAnchor="middle" dominantBaseline="central" style={{ fontSize: 28, fontWeight: 600, fill: "var(--text)", fontFamily: "inherit" }}>
          {pct}%
        </text>
      </svg>
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 15, fontWeight: 600 }}>{label}</span>
        <span style={{ fontSize: 13, color: "var(--neutral-800)" }}>{rate.n} of {rate.of}</span>
        <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>{sub}</span>
      </div>
    </Link>
  );
}
