import { requireRole, getCurrentUser } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { requestTimeZone } from "@/lib/manager/request-tz";
import { ManagerShell } from "./manager-shell";
import { EYEBROW, MiniBars, ModuleCard, money } from "./dashboard/ui";

// Manager dashboard hub: four modules, each showing its headline KPI and a
// small graphic. Clicking a card (or its "Action" link) opens that module's
// full report page.
export default async function ManagerDashboardPage() {
  const ctx = await requireRole("manager");
  const tz = await requestTimeZone();
  const [ov, dash, distributor, user] = await Promise.all([
    data.getManagerOverview(ctx, "week"),
    data.getManagerDashboardData(ctx, {}, tz),
    data.getDistributorById(ctx.distributorId!),
    getCurrentUser(),
  ]);

  const f = ov.funnel;
  const o = dash.opportunities;
  const c = dash.customers;
  const days = dash.activity.days;
  const last7 = days.slice(-7).reduce((t, d) => t + d.attempts, 0);
  const prev7 = days.slice(0, 7).reduce((t, d) => t + d.attempts, 0);

  return (
    <ManagerShell
      brandName={distributor?.name ?? "Distributor"}
      primaryColor={distributor?.primaryColor}
      secondaryColor={distributor?.secondaryColor}
      logoUrl={distributor?.logoUrl}
      userEmail={user?.email}
      active="overview"
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <h1 style={{ margin: 0, fontSize: 36, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--text)" }}>Manager Dashboard</h1>
        <p style={{ margin: 0, fontSize: 16, color: "var(--neutral-800)" }}>Click any of the reports below to see further data.</p>
      </div>
      <div className="manager-module-grid">
        <ModuleCard
          module="prospects"
          valueLabel="Total prospects"
          value={f.poolTotal}
          sub={`${f.assigned} assigned · ${f.unassigned} unassigned`}
        >
          <MiniBars
            total={f.poolTotal}
            rows={[
              { label: "Outreach attempted", value: f.attempted },
              { label: "Contacted", value: f.contacted },
              { label: "Decision-makers identified", value: f.decisionMakers },
            ]}
          />
        </ModuleCard>

        <ModuleCard
          module="customers"
          valueLabel="Customers contacted, last 7 days"
          value={c.weekActivity.companies}
          sub="Unique customers with activity logged"
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={EYEBROW}>Activities, last 7 days</span>
            <span style={{ fontSize: 48, fontWeight: 600, lineHeight: 1, letterSpacing: "-0.02em" }}>{c.weekActivity.attempts}</span>
            <span style={{ fontSize: 14, color: "var(--neutral-800)" }}>Logged on customers</span>
          </div>
        </ModuleCard>

        <ModuleCard
          module="opportunities"
          valueLabel="Open opportunities"
          value={o.openCount}
          sub={o.openAmount ? `${money(o.openAmount)} open pipeline` : "No amounts entered"}
        />

        <ModuleCard
          module="activity"
          valueLabel="Attempts, last 7 days"
          value={last7}
          sub={
            prev7
              ? `${last7 >= prev7 ? "+" : ""}${Math.round(((last7 - prev7) / prev7) * 100)}% vs prior 7 days`
              : ov.team.attainment != null
                ? `${ov.team.attainment}% of weekly target`
                : "No prior activity to compare"
          }
        />
      </div>
    </ManagerShell>
  );
}
