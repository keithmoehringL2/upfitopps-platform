import { requireRole } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { requestTimeZone } from "@/lib/manager/request-tz";
import { parseRange } from "@/lib/manager/timezone";
import { WeeklyChart } from "../dashboard/weekly-chart";
import { DashboardShell } from "../dashboard/shell";
import { H3, KpiRow, MiniColumns, ModuleHeader, RangeToggle, SegmentedBar } from "../dashboard/ui";
import { companiesHref, type CarriedFilters } from "@/lib/manager/report-views";
import { ModuleFilters } from "../dashboard/module-filters";
import { OpenOpportunities, parseOppListParams } from "../dashboard/open-opportunities";

// Customers module: past customers plus those won through the program,
// narrowed by the Industry / Sales rep filters in the URL query.
export default async function CustomersModulePage({
  searchParams,
}: {
  searchParams: Promise<{ industry?: string; rep?: string; page?: string; sort?: string; dir?: string; range?: string }>;
}) {
  const sp = await searchParams;
  const current = { industry: sp.industry ?? "", rep: sp.rep ?? "" };
  // Carried to the Companies tab when a report is clicked.
  const carry: CarriedFilters = current;
  const ctx = await requireRole("manager");
  const filters = { industry: current.industry || undefined, ownerUserId: current.rep || undefined };
  const { page, sort } = parseOppListParams(sp);
  const range = parseRange(sp.range);
  const [{ customers: c, range: r }, options, openOpps] = await Promise.all([
    data.getManagerDashboardData(ctx, filters, await requestTimeZone(), {}, range),
    data.getFilterOptions(ctx),
    data.listModuleOpenOpportunities(ctx, "customers", filters, page, sort),
  ]);

  return (
    <DashboardShell ctx={ctx}>
      <ModuleHeader module="customers" />
      <ModuleFilters fields={["industry", "rep"]} industries={options.industries} reps={options.reps} current={current} />
      <RangeToggle basePath="/manager/customers" query={sp} range={range} />
      <KpiRow
        items={[
          { label: "Total past customers", value: c.total, sub: `${c.wonThroughProgram} won through the program` },
          {
            label: `Contacted, ${r.label}`,
            value: c.contactedInRange,
            sub: c.total ? `${Math.round((c.contactedInRange / c.total) * 100)}% of customers had activity logged` : "No customers yet",
          },
          { label: `Sales activity, ${r.label}`, value: c.activityInRange, sub: "Activities logged on customers" },
          { label: `New opportunities, ${r.label}`, value: c.newOppCustomersInRange, sub: "Customers with an opportunity created" },
        ]}
      />

      {/* Shade runs strong → faded → gray: on track → overdue → no cadence. */}
      <SegmentedBar
        title="Customer cadence"
        note="Check-ins against each customer's cadence"
        totalLabel="Total customers"
        total={c.total}
        totalHref={companiesHref("customers", carry)}
        segments={[
          { label: "Within cadence", n: c.inCadence, sub: "Contacted within their check-in window", color: "var(--accent-500)", href: companiesHref("cust-in-cadence", carry) },
          { label: "Past cadence", n: c.pastCadence, sub: "Check-in window has passed", color: "var(--accent-300)", href: companiesHref("cust-overdue", carry) },
          { label: "No cadence", n: c.noCadence, sub: "No check-in interval set", color: "var(--neutral-300)", href: companiesHref("cust-no-cadence", carry) },
        ]}
      />

      <WeeklyChart
        days={c.dailyActivity}
        totals={c.weekActivity}
        copy={{
          title: "Customer activity, last 7 days",
          totalLabel: "Activities",
          companiesLabel: "Customers contacted",
          totalNoun: ["activity", "activities"],
          companiesNoun: ["unique customer contacted", "unique customers contacted"],
          note: "Activities = any outcome logged on a customer. A customer contacted on two different days counts on each day, but once in the weekly total.",
        }}
      />

      <section style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 24 }}>
        <h3 style={H3}><i className="ph-duotone ph-chart-bar" style={{ fontSize: 26 }} /><span>New customers by month</span></h3>
        <MiniColumns detailed height={180} points={c.newByMonth.map((m) => ({ label: m.label, value: m.n, title: `${m.label}: ${m.n} new` }))} />
      </section>

      <OpenOpportunities basePath="/manager/customers" list={openOpps} query={sp} sort={sort} emptyText="No open opportunities for these customers." />
    </DashboardShell>
  );
}
