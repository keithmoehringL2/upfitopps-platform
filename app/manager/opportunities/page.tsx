import { requireRole } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { requestTimeZone } from "@/lib/manager/request-tz";
import { CLOSED_PRESETS, closedDateBounds, parseRange } from "@/lib/manager/timezone";
import { openRowsView, type OpenSort } from "./open-rows";
import { OppTable, StaleToggle } from "./opp-table";
import { ClosedFilters } from "./closed-filters";
import { DashboardShell } from "../dashboard/shell";
import { ModuleFilters } from "../dashboard/module-filters";
import { WeeklyChart } from "../dashboard/weekly-chart";
import { KpiRow, ModuleHeader, RangeToggle, money } from "../dashboard/ui";


// Opportunities module: open pipeline and closed (won/lost) opportunities.
export default async function OpportunitiesModulePage({
  searchParams,
}: {
  searchParams: Promise<{
    type?: string;
    rep?: string;
    range?: string;
    opage?: string;
    cpage?: string;
    cresult?: string;
    cclosed?: string;
    cfrom?: string;
    cto?: string;
    osort?: string;
    odir?: string;
    ostale?: string;
  }>;
}) {
  const ctx = await requireRole("manager");
  const sp = await searchParams;
  const type = sp.type === "customer" || sp.type === "prospect" ? sp.type : undefined;
  const current = { type: type ?? "", rep: sp.rep ?? "" };
  const range = parseRange(sp.range);
  const tz = await requestTimeZone();
  // Closed-table filters: result and date closed (local days).
  const closedF = {
    result: sp.cresult === "won" || sp.cresult === "lost" ? sp.cresult : "",
    closed: CLOSED_PRESETS.some((p) => p.key === sp.cclosed) ? (sp.cclosed as string) : "",
    from: sp.cfrom ?? "",
    to: sp.cto ?? "",
  };
  const closedBounds = closedDateBounds(closedF.closed, tz, closedF.from, closedF.to);
  // Open-table sort (days open / opened) and the "open more than 30 days" toggle.
  const openSort: OpenSort = {
    by: sp.osort === "age" ? "age" : "opened",
    dir: sp.odir === "asc" ? "asc" : "desc",
  };
  const staleOnly = sp.ostale === "1";
  const [{ opportunities: o, range: r }, options] = await Promise.all([
    data.getManagerDashboardData(ctx, {}, tz, { type, ownerUserId: sp.rep || undefined }, range),
    data.getFilterOptions(ctx),
  ]);

  return (
    <DashboardShell ctx={ctx}>
      <ModuleHeader module="opportunities" />
      <ModuleFilters fields={["type", "rep"]} industries={options.industries} reps={options.reps} current={current} />
      <RangeToggle basePath="/manager/opportunities" query={sp} range={range} />
      <KpiRow
        items={[
          { label: "Open opportunities", value: o.openCount, sub: o.openAmount ? `${money(o.openAmount)} pipeline` : "No amounts entered" },
          { label: `New opportunities, ${r.label}`, value: o.newCountInRange, sub: "Created, any status" },
          { label: `Closed won, ${r.label}`, value: o.wonCountInRange, sub: o.wonAmountInRange ? money(o.wonAmountInRange) : "—" },
          { label: `Closed lost, ${r.label}`, value: o.lostCountInRange },
          { label: "Win rate", value: o.winRate != null ? `${o.winRate}%` : "—", sub: "Won ÷ all closed" },
        ]}
      />
      <WeeklyChart
        days={o.weekActivity.days}
        totals={o.weekActivity.totals}
        copy={{
          title: "Open opportunity activity, last 7 days",
          totalLabel: "Activities",
          companiesLabel: "Companies contacted",
          totalNoun: ["activity", "activities"],
          companiesNoun: ["unique company contacted", "unique companies contacted"],
          note: "Activities = any outcome logged on a company that has an open opportunity. A company contacted on two different days counts on each day, but once in the weekly total.",
        }}
      />
      <OppTable
        title="Open opportunities"
        icon="ph-hourglass-medium"
        rows={openRowsView(o.open, tz, openSort, staleOnly)}
        mode="open"
        pageParam="opage"
        query={sp}
        sort={openSort}
        controls={<StaleToggle on={staleOnly} query={sp} />}
        emptyText={staleOnly ? "No opportunities have been open more than 30 days." : undefined}
      />
      <OppTable
        title="Closed opportunities"
        icon="ph-flag-checkered"
        rows={o.closed.filter(
          (r) =>
            (!closedF.result || r.status === closedF.result) &&
            (!closedBounds.fromDay || (r.closeDate != null && r.closeDate >= closedBounds.fromDay)) &&
            (!closedBounds.toDay || (r.closeDate != null && r.closeDate < closedBounds.toDay)),
        )}
        mode="closed"
        pageParam="cpage"
        query={sp}
        controls={<ClosedFilters current={closedF} />}
        emptyText={closedF.result || closedF.closed ? "No closed opportunities match these filters." : undefined}
      />
    </DashboardShell>
  );
}
