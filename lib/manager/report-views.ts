// Report "views": named subsets of companies behind each Prospects-module report
// (a funnel stage, an activity bucket, a rate). Each report links to the
// Companies tab with ?view=<key> plus the report's filters, and the Companies
// table uses the same tests here to show exactly the companies counted.
// Definitions mirror data.getProspectFunnel in lib/db/gateway.ts.

export interface ReportFacts {
  lifecycleState: string;
  attempted: boolean;
  contacted: boolean;
  hasDm: boolean;
  hasOpp: boolean;
  lastActivityAt: string | null;
  convertedAt: string | Date | null;
  // Customer check-in cadence: interval in days and the last touch it runs from.
  touchIntervalDays: number | null;
  lastTouchDate: string | null;
}

const ACTIVE_DAYS = 60;
const isProspect = (c: ReportFacts) => c.lifecycleState !== "customer";
const activeSince = () => Date.now() - ACTIVE_DAYS * 86_400_000;

const isCustomer = (c: ReportFacts) => c.lifecycleState === "customer";
/** Within cadence: last touch + interval is still in the future (not due) —
 *  the complement of the rep app's "check-in due" list. */
const inCadence = (c: ReportFacts) => {
  if (c.touchIntervalDays == null || !c.lastTouchDate) return false;
  const next = new Date(`${c.lastTouchDate}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + c.touchIntervalDays);
  return next.toISOString().slice(0, 10) > new Date().toISOString().slice(0, 10);
};

export const REPORT_VIEWS = {
  prospects: { label: "All prospects", test: isProspect },
  attempted: { label: "Outreach attempted", test: (c: ReportFacts) => isProspect(c) && c.attempted },
  contacted: { label: "Contacted", test: (c: ReportFacts) => isProspect(c) && c.contacted },
  dm: { label: "Decision-makers identified", test: (c: ReportFacts) => isProspect(c) && c.hasDm },
  opps: { label: "Prospects with an open opportunity", test: (c: ReportFacts) => c.lifecycleState === "opp" },
  active: {
    label: `Active prospects (activity in the last ${ACTIVE_DAYS} days)`,
    test: (c: ReportFacts) => isProspect(c) && !!c.lastActivityAt && new Date(c.lastActivityAt).getTime() >= activeSince(),
  },
  inactive: {
    label: `Inactive prospects (last activity over ${ACTIVE_DAYS} days ago)`,
    test: (c: ReportFacts) => isProspect(c) && !!c.lastActivityAt && new Date(c.lastActivityAt).getTime() < activeSince(),
  },
  never: { label: "Never contacted (no activity logged)", test: (c: ReportFacts) => isProspect(c) && !c.lastActivityAt },
  "has-opp": { label: "Opportunities created (at least one opportunity)", test: (c: ReportFacts) => isProspect(c) && c.hasOpp },
  converted: { label: "Prospects converted to customers", test: (c: ReportFacts) => c.convertedAt != null },
  customers: { label: "All past customers", test: isCustomer },
  "cust-in-cadence": { label: "Customers contacted within their cadence", test: (c: ReportFacts) => isCustomer(c) && inCadence(c) },
  "cust-overdue": {
    label: "Customers past their cadence (check-in due)",
    test: (c: ReportFacts) => isCustomer(c) && c.touchIntervalDays != null && !inCadence(c),
  },
  "cust-no-cadence": { label: "Customers with no cadence set", test: (c: ReportFacts) => isCustomer(c) && c.touchIntervalDays == null },
} as const;

export type ReportViewKey = keyof typeof REPORT_VIEWS;

export function isReportView(v: string | undefined): v is ReportViewKey {
  return !!v && Object.prototype.hasOwnProperty.call(REPORT_VIEWS, v);
}

/** Filters a Prospects report carries over to the Companies tab. */
export interface CarriedFilters {
  industry?: string;
  rep?: string; // Prospects' "rep" = Companies' "owner"
  priority?: string;
  source?: string;
}

/** Link to the Companies tab showing a report view with the given filters. */
export function companiesHref(view: ReportViewKey, f: CarriedFilters) {
  const q = new URLSearchParams({ view });
  if (f.industry) q.set("industry", f.industry);
  if (f.rep) q.set("owner", f.rep);
  if (f.priority) q.set("priority", f.priority);
  if (f.source) q.set("source", f.source);
  return `/manager/companies?${q.toString()}`;
}
