import Link from "next/link";
import { requireRole } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { requestTimeZone } from "@/lib/manager/request-tz";
import { DashboardShell } from "../dashboard/shell";
import { H3, KpiRow, ModuleHeader, PeriodToggle, parsePeriod } from "../dashboard/ui";
import { ModuleFilters } from "../dashboard/module-filters";
import { WeeklyChart } from "../dashboard/weekly-chart";
import { ByRepChart } from "../by-rep-chart";

// Team activity module: team totals for the period, daily attempts, the by-rep
// chart and the rep performance table.
export default async function ActivityModulePage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; rep?: string; type?: string }>;
}) {
  const sp = await searchParams;
  const period = parsePeriod(sp.period);
  const ctx = await requireRole("manager");
  const tz = await requestTimeZone();
  const options = await data.getFilterOptions(ctx);
  // Only real reps / known types reach the query.
  const repId = options.reps.some((r) => r.id === sp.rep) ? sp.rep : undefined;
  const type = sp.type === "customer" || sp.type === "prospect" ? sp.type : undefined;
  const ov = await data.getManagerOverview(ctx, period, { repId, type }, tz);

  const totals = [
    { label: "Recorded attempts", value: ov.team.attempts, sub: ov.team.attainment != null ? `${ov.team.attainment}% of team target` : "—" },
    { label: "Decision-makers identified", value: ov.team.pdm, sub: "Confirmed by a rep" },
    { label: "DM conversations", value: ov.team.dm, sub: "Spoke to Decision-Maker" },
    { label: "Opportunities", value: ov.team.opportunities, sub: ov.team.oppYield != null ? `Yield ${ov.team.oppYield}%` : "—" },
    { label: "Companies won", value: ov.team.won, sub: "At least one won opportunity" },
  ];

  return (
    <DashboardShell ctx={ctx}>
      <ModuleHeader module="activity" right={<PeriodToggle basePath="/manager/activity" period={period} query={sp} />} />
      <ModuleFilters
        fields={["rep", "type"]}
        industries={[]}
        reps={options.reps}
        current={{ rep: repId ?? "", type: type ?? "" }}
        allowUnassigned={false}
      />

      <section style={{ display: "flex", flexDirection: "column", gap: 24, marginTop: 12 }}>
        <h3 style={H3}><i className="ph-duotone ph-chart-line-up" style={{ fontSize: 26 }} /><span>Team performance</span></h3>
        <KpiRow items={totals} />
      </section>

      <WeeklyChart
        days={ov.daily.days}
        totals={ov.daily.totals}
        copy={{
          title: "Daily attempts, last 14 days",
          totalLabel: "Attempts",
          companiesLabel: "Unique companies",
          totalNoun: ["attempt", "attempts"],
          companiesNoun: ["unique company attempted", "unique companies attempted"],
          periodText: "in the last 14 days",
          note: "Attempts = no answer, voicemail, gatekeeper, decision-maker, texted or emailed outcomes. A company attempted on two different days counts on each day, but once in the 14-day total.",
        }}
      />

      <ByRepChart perRep={ov.perRep} />

      <section style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 24 }}>
        <h3 style={H3}><i className="ph-duotone ph-users-three" style={{ fontSize: 26 }} /><span>Rep performance</span></h3>
        <div style={{ overflowX: "auto" }}>
          <table className="table" style={{ fontSize: 15, minWidth: 980 }}>
            <thead>
              <tr>
                <th>Rep</th>
                <th style={{ textAlign: "right" }}>Daily target</th>
                <th style={{ textAlign: "right" }}>Attempts</th>
                <th style={{ textAlign: "right" }}>Target attainment</th>
                <th style={{ textAlign: "right" }}>DMs identified</th>
                <th style={{ textAlign: "right" }}>DM conversations</th>
                <th style={{ textAlign: "right" }}>Opportunities</th>
                <th style={{ textAlign: "right" }}>Companies won</th>
                <th style={{ textAlign: "right" }}>Opp yield</th>
              </tr>
            </thead>
            <tbody>
              {ov.perRep.map((r) => (
                <tr key={r.id}>
                  <td style={{ fontWeight: 600 }}>
                    <Link href={`/manager/companies?owner=${r.id}`} style={{ color: "var(--accent-700)", textDecoration: "none" }}>{r.email}</Link>
                  </td>
                  <td style={{ textAlign: "right" }}>{r.target || "—"}</td>
                  <td style={{ textAlign: "right" }}>{r.attempts}</td>
                  <td style={{ textAlign: "right" }}>{r.attainment != null ? `${r.attainment}%` : "—"}</td>
                  <td style={{ textAlign: "right" }}>{r.pdm}</td>
                  <td style={{ textAlign: "right" }}>{r.dm}</td>
                  <td style={{ textAlign: "right" }}>{r.opportunities}</td>
                  <td style={{ textAlign: "right" }}>{r.won}</td>
                  <td style={{ textAlign: "right" }}>{r.oppYield != null ? `${r.oppYield}%` : "—"}</td>
                </tr>
              ))}
              <tr style={{ fontWeight: 600 }}>
                <td>Team</td>
                <td style={{ textAlign: "right" }}>{ov.team.target || "—"}</td>
                <td style={{ textAlign: "right" }}>{ov.team.attempts}</td>
                <td style={{ textAlign: "right" }}>{ov.team.attainment != null ? `${ov.team.attainment}%` : "—"}</td>
                <td style={{ textAlign: "right" }}>{ov.team.pdm}</td>
                <td style={{ textAlign: "right" }}>{ov.team.dm}</td>
                <td style={{ textAlign: "right" }}>{ov.team.opportunities}</td>
                <td style={{ textAlign: "right" }}>{ov.team.won}</td>
                <td style={{ textAlign: "right" }}>{ov.team.oppYield != null ? `${ov.team.oppYield}%` : "—"}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <span style={{ fontSize: 13, color: "var(--neutral-700)" }}>
          Counts are unique companies except Attempts. Target attainment = recorded cold attempts ÷ (daily
          target × working days). Opp yield = opportunities ÷ decision-maker conversations. Activity reflects
          what reps recorded. Click a rep to see their companies.
        </span>
      </section>
    </DashboardShell>
  );
}
