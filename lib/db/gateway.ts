import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, notExists, notInArray, or, sql } from "drizzle-orm";
import { getDb } from "./client";
import {
  auditLog,
  company,
  contact,
  distributor,
  emailVerificationToken,
  importBatch,
  importChange,
  interaction,
  opportunity,
  managerMessage,
  managerMessageDismissal,
  manufacturer,
  manufacturerProgram,
  programDistributor,
  session,
  user,
} from "./schema";
import { RESERVED_SUBDOMAINS } from "../tenancy/reserved-slugs";
import {
  DEFAULT_RANGE,
  lastLocalDays,
  localDay,
  rangeBounds,
  startOfLocalDay,
  sinceForLastDays,
  type ReportRange,
} from "../manager/timezone";
import { parseCsv } from "../import/csv";
import {
  runDryRun,
  higherSource,
  runContactsDryRun,
  type DryRunContext,
  type ExistingCompany,
  type MappedRecord,
  type ImportDecisions,
  type ContactRecord,
} from "../import/engine";
import { addrKey, suggestMatches, type MatchTarget } from "../match/suggest";
import { parseAddressType, type AddressType } from "../address-type";
import { rootDomain } from "../util/domain";
import type { AuthContext } from "../auth/context";
import { isManufacturerRole } from "../auth/context";
import { ATTEMPT_OUTCOMES, isAttemptOutcome, outcomeMeta, type OutcomeValue } from "../rep/outcomes";
import { sendWrongNumberAlert } from "../email/alerts";
import {
  mergeSettings,
  type CadenceKey,
  type ManagerSettings,
} from "../manager/settings";

function requireManager(ctx: AuthContext): string {
  const distributorId = requireDistributorScope(ctx);
  if (ctx.role !== "manager") {
    throw new ForbiddenError("Managers only");
  }
  return distributorId;
}

/**
 * L2 admin gate. Unlike the distributor/manager guards, the admin is
 * deliberately CROSS-TENANT (it provisions and oversees every distributor), so
 * it has no distributor scope — each admin method is responsible for returning
 * only aggregate/administrative data, never rep-level prospect content.
 */
function requireAdmin(ctx: AuthContext): void {
  if (ctx.role !== "l2_admin") {
    throw new ForbiddenError("L2 admin only");
  }
}

/**
 * Manufacturer portal gate. Manufacturer users get an aggregate-only read model
 * scoped to their programs — never company records. Returns the scope keys.
 */
function requireManufacturer(ctx: AuthContext): {
  userId: string;
  manufacturerId: string;
  role: "mfr_regional" | "mfr_leadership";
} {
  if (ctx.role !== "mfr_regional" && ctx.role !== "mfr_leadership") {
    throw new ForbiddenError("Manufacturer portal only");
  }
  if (!ctx.manufacturerId) throw new ForbiddenError("No manufacturer in context");
  return { userId: ctx.userId, manufacturerId: ctx.manufacturerId, role: ctx.role };
}

/** Slug validation shared by the availability check and provisioning. */
export type SlugState = "ok" | "bad_format" | "reserved" | "taken";
function slugShapeOk(slug: string): boolean {
  return (
    slug.length >= 3 &&
    slug.length <= 30 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug)
  );
}

/** Append an audit-log entry. High-impact admin writes go through here. */
async function writeAudit(
  db: ReturnType<typeof getDb>,
  entry: {
    distributorId?: string | null;
    actorUserId: string;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    before?: unknown;
    after?: unknown;
  },
): Promise<void> {
  await db.insert(auditLog).values({
    distributorId: entry.distributorId ?? null,
    actorUserId: entry.actorUserId,
    action: entry.action,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    before: (entry.before ?? null) as never,
    after: (entry.after ?? null) as never,
  });
}

// A company "has a decision-maker" when it has at least one contact flagged as
// one — replaces the old `company.decision_maker is not null` check. Correlates
// to the outer `company` row, so use it inside a select/where over `company`.
//
// Columns are written fully qualified on purpose: in a single-table select
// Drizzle renders `${company.id}` as a bare "id", which inside the subquery
// resolves to the inner table's id and the exists() is never true.
const COMPANY_ID = sql.raw(`"company"."id"`);
const hasDecisionMakerSql = sql<boolean>`exists (select 1 from "contact" where "contact"."company_id" = ${COMPANY_ID} and "contact"."is_decision_maker")`;

// A company has "won" (converted) when it has at least one won opportunity. Used
// for the manufacturer conversion KPI — a count only, never an amount.
const hasWonOpportunitySql = sql<boolean>`exists (select 1 from "opportunity" where "opportunity"."company_id" = ${COMPANY_ID} and "opportunity"."status" = 'won')`;

/** Fetch the distributor's current data the import dry-run validates against. */
async function buildImportContext(distributorId: string): Promise<DryRunContext> {
  const db = getDb();
  const [existing, reps, progs] = await Promise.all([
    // All companies — the domain map keys the exact-dedupe; every row (domain or
    // not) is also a candidate for fuzzy look-alike matching on websiteless rows.
    db
      .select({ id: company.id, domain: company.rootDomain, name: company.name, address: company.address, city: company.city, phone: company.phone, zip: company.zip, ownerUserId: company.ownerUserId, hasDm: hasDecisionMakerSql, followUpDate: company.followUpDate })
      .from(company)
      .where(eq(company.distributorId, distributorId)),
    db
      .select({ email: user.email, id: user.id })
      .from(user)
      .where(and(eq(user.distributorId, distributorId), eq(user.role, "rep"), eq(user.status, "active"))),
    db
      .select({ code: manufacturerProgram.code, id: manufacturerProgram.id })
      .from(programDistributor)
      .innerJoin(manufacturerProgram, eq(programDistributor.programId, manufacturerProgram.id))
      .where(and(eq(programDistributor.distributorId, distributorId), isNotNull(manufacturerProgram.code))),
  ]);

  const existingCompanies: ExistingCompany[] = [];
  const existingForMatch: MatchTarget[] = [];
  for (const c of existing) {
    existingForMatch.push({ id: c.id, name: c.name, phone: c.phone, zip: c.zip, address: c.address });
    existingCompanies.push({ id: c.id, name: c.name, address: c.address, city: c.city, domain: c.domain, ownerUserId: c.ownerUserId, hasDm: c.hasDm, hasFollowUp: c.followUpDate != null });
  }
  return {
    existing: existingCompanies,
    existingForMatch,
    repEmailToId: new Map(reps.map((r) => [r.email.toLowerCase(), r.id])),
    programCodeToId: new Map(progs.filter((p) => p.code).map((p) => [p.code as string, p.id])),
  };
}

/** The company columns an import writes (and a rollback restores). */
function descriptiveFields(f: {
  name: string; address: string | null; city: string | null; state: string | null; zip: string | null;
  addressType: AddressType | null;
  phone: string | null; website: string | null; industryPrimary: string | null;
  totalVehicles: number | null; truckCount: number | null; vanCount: number | null; fleetMix: unknown;
  priorityScore: string | null; priorityExplanation: string | null; touchIntervalDays: number | null;
  placeId: string | null; latitude: number | null; longitude: number | null;
}) {
  return {
    name: f.name, address: f.address, city: f.city, state: f.state, zip: f.zip, addressType: f.addressType,
    phone: f.phone, website: f.website, industryPrimary: f.industryPrimary,
    totalVehicles: f.totalVehicles, truckCount: f.truckCount, vanCount: f.vanCount, fleetMix: f.fleetMix,
    priorityScore: f.priorityScore, priorityExplanation: f.priorityExplanation, touchIntervalDays: f.touchIntervalDays,
    placeId: f.placeId, latitude: f.latitude, longitude: f.longitude,
  };
}

// ── Manufacturer aggregate-only read model helpers ────────────────────────
// A recorded "attempt" is a saved call, text or email outcome (skips the
// data-quality wrong_number). "DM reached" is specifically a decision_maker outcome.
const MFR_ATTEMPT = new Set<string>(ATTEMPT_OUTCOMES);
const ATTEMPT_OUTCOMES_SQL = sql.raw(ATTEMPT_OUTCOMES.map((o) => `'${o}'`).join(","));

type CohortCompany = {
  id: string;
  distributorId: string;
  sourceProgramId: string | null;
  industryPrimary: string | null;
  lifecycleState: string;
  hasDm: boolean;
  won: boolean;
  totalVehicles: number | null;
};
type CohortInteraction = { companyId: string; outcome: string; createdAt: Date };

/** The 7 program KPIs for a set of cohort companies + their interactions. */
function mfrMetrics(companies: CohortCompany[], ints: CohortInteraction[]) {
  const byCompany = new Map<string, CohortInteraction[]>();
  for (const i of ints) {
    const arr = byCompany.get(i.companyId) ?? [];
    arr.push(i);
    byCompany.set(i.companyId, arr);
  }
  const N = companies.length;
  const A = companies.filter((c) => (byCompany.get(c.id) ?? []).some((i) => MFR_ATTEMPT.has(i.outcome))).length;
  const E = ints.filter((i) => MFR_ATTEMPT.has(i.outcome)).length;
  const pdm = companies.filter((c) => c.hasDm).length;
  const dmr = companies.filter((c) => (byCompany.get(c.id) ?? []).some((i) => i.outcome === "decision_maker")).length;
  const opp = companies.filter((c) => c.lifecycleState === "opp").length;
  const w = companies.filter((c) => c.won).length;
  return { N, A, E, pdm, dmr, opp, w, mor: N ? A / N : 0 };
}

/** 12 weekly buckets ending today: weekly attempts + cumulative outreach rate. */
function mfrTrend(N: number, ints: CohortInteraction[]) {
  const now = Date.now();
  const WEEK = 7 * 86_400_000;
  const firstAttempt = new Map<string, number>();
  for (const i of ints) {
    if (!MFR_ATTEMPT.has(i.outcome)) continue;
    const t = new Date(i.createdAt).getTime();
    const prev = firstAttempt.get(i.companyId);
    if (prev == null || t < prev) firstAttempt.set(i.companyId, t);
  }
  const firsts = [...firstAttempt.values()];
  const series: { week: string; attempts: number; rate: number }[] = [];
  for (let k = 0; k < 12; k++) {
    const end = now - (11 - k) * WEEK;
    const start = end - WEEK;
    const attempts = ints.filter((i) => {
      if (!MFR_ATTEMPT.has(i.outcome)) return false;
      const t = new Date(i.createdAt).getTime();
      return t >= start && t < end;
    }).length;
    const reached = firsts.filter((t) => t <= end).length;
    series.push({
      week: new Date(start).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
      attempts,
      rate: N ? Math.round((reached / N) * 100) : 0,
    });
  }
  return series;
}

/** The program↔distributor rows a manufacturer user may see (regional = own
 *  assignments; leadership = all of the manufacturer's), optionally filtered to
 *  one regional rep. */
async function fetchMfrScope(ctx: AuthContext, repFilter?: string | null) {
  const { userId, manufacturerId, role } = requireManufacturer(ctx);
  const db = getDb();
  const rows = await db
    .select({
      pdId: programDistributor.id,
      programId: programDistributor.programId,
      distributorId: programDistributor.distributorId,
      cohort: programDistributor.cohort,
      regionalRepUserId: programDistributor.regionalRepUserId,
      pdCreatedAt: programDistributor.createdAt,
      distributorName: distributor.name,
      regionalRepName: user.name,
      regionalRepEmail: user.email,
    })
    .from(programDistributor)
    .innerJoin(manufacturerProgram, eq(programDistributor.programId, manufacturerProgram.id))
    .innerJoin(distributor, eq(programDistributor.distributorId, distributor.id))
    .leftJoin(user, eq(programDistributor.regionalRepUserId, user.id))
    .where(eq(manufacturerProgram.manufacturerId, manufacturerId));
  let scoped = role === "mfr_regional" ? rows.filter((r) => r.regionalRepUserId === userId) : rows;
  if (repFilter) scoped = scoped.filter((r) => r.regionalRepUserId === repFilter);
  return { role, manufacturerId, scoped };
}

/** Cohort companies (aggregate-only columns) + their interactions for a set of
 *  scoped program↔distributor rows. Never selects names/contacts/notes. */
async function fetchCohort(scoped: Awaited<ReturnType<typeof fetchMfrScope>>["scoped"]) {
  const db = getDb();
  const programIds = [...new Set(scoped.map((s) => s.programId))];
  const distributorIds = [...new Set(scoped.map((s) => s.distributorId))];
  const pairKey = new Set(scoped.map((s) => `${s.programId}|${s.distributorId}`));
  if (programIds.length === 0 || distributorIds.length === 0) {
    return { companies: [] as CohortCompany[], ints: [] as CohortInteraction[] };
  }
  const comps = await db
    .select({
      id: company.id,
      distributorId: company.distributorId,
      sourceProgramId: company.sourceProgramId,
      industryPrimary: company.industryPrimary,
      lifecycleState: company.lifecycleState,
      hasDm: hasDecisionMakerSql,
      won: hasWonOpportunitySql,
      totalVehicles: company.totalVehicles,
    })
    .from(company)
    .where(and(inArray(company.sourceProgramId, programIds), inArray(company.distributorId, distributorIds)));
  const companies = comps.filter((c) => c.sourceProgramId && pairKey.has(`${c.sourceProgramId}|${c.distributorId}`));
  const ids = companies.map((c) => c.id);
  const ints = ids.length
    ? await db
        .select({ companyId: interaction.companyId, outcome: interaction.outcome, createdAt: interaction.createdAt })
        .from(interaction)
        .where(inArray(interaction.companyId, ids))
    : [];
  return { companies, ints };
}

/**
 * The ONLY sanctioned way to read or mutate tenant data.
 *
 * Every method takes an AuthContext and injects the tenant predicate into the
 * query itself (default-deny). There is deliberately no exported raw-query
 * helper — new code must go through here so a tenant scope can never be
 * forgotten. See BUILD_PLAN_architecture_and_security.md §7–§8.
 */

export class ForbiddenError extends Error {}
export class NotFoundError extends Error {}

function requireDistributorScope(ctx: AuthContext): string {
  if (isManufacturerRole(ctx.role)) {
    // Manufacturers get aggregate-only reporting from a separate read model and
    // must never reach company records.
    throw new ForbiddenError("Manufacturer users cannot read company records");
  }
  if (ctx.role === "l2_admin") {
    throw new ForbiddenError(
      "L2 admin must target a specific distributor explicitly",
    );
  }
  if (!ctx.distributorId) {
    throw new ForbiddenError("No distributor in auth context");
  }
  return ctx.distributorId;
}

/** Date helpers for the cadence engine (date-only columns, UTC day). */
function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}
function addDaysISO(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function addDaysFromISO(dateISO: string, days: number): string {
  const d = new Date(dateISO + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
// Normalize a free-text opportunity amount ("$12,500" / "12500") to a numeric
// string for the numeric column, or null when blank/invalid.
function cleanAmount(v: string | number | null | undefined): string | null {
  if (v == null || v === "") return null;
  const n = parseFloat(String(v).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n.toFixed(2) : null;
}
/** Manager Prospects-module filters (see prospectFilterConds). */
export type ProspectFilters = {
  industry?: string;
  ownerUserId?: string;
  priority?: "hi" | "mid" | "lo";
  source?: string;
};

/**
 * Company-level WHERE conditions for the Prospects module filters, scoped to the
 * distributor. `ownerUserId` "none" = unassigned; `priority` bands match the
 * Companies table (hi ≥ 4.0, mid 3.0–3.9, lo < 3.0 or unscored); `source` is
 * "distributor" (no program), "vio" (any program) or a program id. Malformed
 * ids from the URL are ignored rather than allowed to error the uuid cast.
 */
function prospectFilterConds(distributorId: string, filters: ProspectFilters) {
  const isUuid = (v: string) => /^[0-9a-f-]{36}$/i.test(v);
  const conds = [eq(company.distributorId, distributorId)];
  if (filters.industry) conds.push(eq(company.industryPrimary, filters.industry));
  if (filters.ownerUserId === "none") conds.push(isNull(company.ownerUserId));
  else if (filters.ownerUserId && isUuid(filters.ownerUserId)) conds.push(eq(company.ownerUserId, filters.ownerUserId));
  if (filters.priority === "hi") conds.push(gte(company.priorityScore, "4"));
  if (filters.priority === "mid") conds.push(and(gte(company.priorityScore, "3"), lt(company.priorityScore, "4"))!);
  if (filters.priority === "lo") conds.push(or(isNull(company.priorityScore), lt(company.priorityScore, "3"))!);
  if (filters.source === "distributor") conds.push(isNull(company.sourceProgramId));
  else if (filters.source === "vio") conds.push(isNotNull(company.sourceProgramId));
  else if (filters.source && isUuid(filters.source)) conds.push(eq(company.sourceProgramId, filters.source));
  return conds;
}

function startOfTodayUTC(): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

export const data = {
  /** Lookup used by host routing to render a tenant's brand. */
  async getDistributorBySlug(slug: string) {
    const db = getDb();
    const rows = await db
      .select()
      .from(distributor)
      .where(eq(distributor.slug, slug))
      .limit(1);
    return rows[0] ?? null;
  },

  async getDistributorById(id: string) {
    const db = getDb();
    const rows = await db
      .select()
      .from(distributor)
      .where(eq(distributor.id, id))
      .limit(1);
    return rows[0] ?? null;
  },

  // ───────────────────────── L2 Admin (cross-tenant) ───────────────────────

  /**
   * The Distributors list for the L2 admin portal: every distributor with its
   * company/rep counts, manager, programs and status. Cross-tenant and
   * admin-only; returns aggregate/administrative data, never prospect content.
   */
  async listDistributorsOverview(ctx: AuthContext) {
    requireAdmin(ctx);
    const db = getDb();
    const [dists, companyCounts, users, progs] = await Promise.all([
      db
        .select({
          id: distributor.id,
          name: distributor.name,
          slug: distributor.slug,
          primaryColor: distributor.primaryColor,
          status: distributor.status,
          createdAt: distributor.createdAt,
        })
        .from(distributor)
        .orderBy(distributor.name),
      db
        .select({ distributorId: company.distributorId, n: sql<number>`count(*)::int` })
        .from(company)
        .groupBy(company.distributorId),
      db
        .select({
          distributorId: user.distributorId,
          role: user.role,
          name: user.name,
          email: user.email,
        })
        .from(user)
        .where(and(inArray(user.role, ["manager", "rep"]), eq(user.status, "active"))),
      db
        .select({
          distributorId: programDistributor.distributorId,
          manufacturerName: manufacturer.name,
        })
        .from(programDistributor)
        .innerJoin(
          manufacturerProgram,
          eq(programDistributor.programId, manufacturerProgram.id),
        )
        .innerJoin(manufacturer, eq(manufacturerProgram.manufacturerId, manufacturer.id)),
    ]);

    const companyMap = new Map(companyCounts.map((c) => [c.distributorId, c.n]));
    return dists.map((d) => {
      const du = users.filter((u) => u.distributorId === d.id);
      const manager = du.find((u) => u.role === "manager");
      const programs = [
        ...new Set(
          progs.filter((p) => p.distributorId === d.id).map((p) => p.manufacturerName),
        ),
      ];
      return {
        id: d.id,
        name: d.name,
        slug: d.slug,
        primaryColor: d.primaryColor,
        status: d.status,
        createdAt: d.createdAt,
        companyCount: companyMap.get(d.id) ?? 0,
        repCount: du.filter((u) => u.role === "rep").length,
        managerName: manager?.name ?? manager?.email ?? null,
        programs,
        lastImport: null as string | null, // import batches arrive in a later phase
      };
    });
  },

  /** Manufacturers list for the L2 admin (names + user counts). Admin-only. */
  async listManufacturersOverview(ctx: AuthContext) {
    requireAdmin(ctx);
    const db = getDb();
    const [mfrs, mfrUsers] = await Promise.all([
      db
        .select({ id: manufacturer.id, name: manufacturer.name, status: manufacturer.status })
        .from(manufacturer)
        .orderBy(manufacturer.name),
      db
        .select({ manufacturerId: user.manufacturerId })
        .from(user)
        .where(inArray(user.role, ["mfr_regional", "mfr_leadership"])),
    ]);
    return mfrs.map((m) => ({
      ...m,
      userCount: mfrUsers.filter((u) => u.manufacturerId === m.id).length,
    }));
  },

  /**
   * Every platform user across all accounts, for the admin's All users page:
   * role, the account they belong to (distributor or manufacturer), status,
   * whether they've set a password, and when they were last active. Admin-only;
   * no prospect content.
   */
  async listAllUsers(ctx: AuthContext) {
    requireAdmin(ctx);
    const db = getDb();
    const lastActive = db
      .select({ userId: session.userId, at: sql<Date>`max(${session.lastSeenAt})`.as("at") })
      .from(session)
      .groupBy(session.userId)
      .as("last_active");
    const rows = await db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        hasPassword: sql<boolean>`${user.passwordHash} is not null`,
        createdAt: user.createdAt,
        distributorId: user.distributorId,
        distributorName: distributor.name,
        manufacturerId: user.manufacturerId,
        manufacturerName: manufacturer.name,
        lastActiveAt: lastActive.at,
      })
      .from(user)
      .leftJoin(distributor, eq(user.distributorId, distributor.id))
      .leftJoin(manufacturer, eq(user.manufacturerId, manufacturer.id))
      .leftJoin(lastActive, eq(lastActive.userId, user.id))
      .orderBy(user.email);
    return rows.map((r) => ({
      ...r,
      lastActiveAt: r.lastActiveAt ? new Date(r.lastActiveAt).toISOString() : null,
      createdAt: r.createdAt.toISOString(),
    }));
  },

  /**
   * Full manufacturer management data for the admin: each manufacturer with its
   * portal users, its regional users (for assignment pickers), and the
   * distributor program assignments under it. Admin-only.
   */
  async getManufacturersDetail(ctx: AuthContext) {
    requireAdmin(ctx);
    const db = getDb();
    const [mfrs, mUsers, assigns, progs] = await Promise.all([
      db.select({ id: manufacturer.id, name: manufacturer.name, status: manufacturer.status }).from(manufacturer).orderBy(manufacturer.name),
      db
        .select({ id: user.id, name: user.name, email: user.email, role: user.role, manufacturerId: user.manufacturerId })
        .from(user)
        .where(inArray(user.role, ["mfr_regional", "mfr_leadership"]))
        .orderBy(user.email),
      db
        .select({
          pdId: programDistributor.id,
          distributorId: programDistributor.distributorId,
          distributorName: distributor.name,
          cohort: programDistributor.cohort,
          regionalRepUserId: programDistributor.regionalRepUserId,
          programName: manufacturerProgram.name,
          manufacturerId: manufacturerProgram.manufacturerId,
        })
        .from(programDistributor)
        .innerJoin(manufacturerProgram, eq(programDistributor.programId, manufacturerProgram.id))
        .innerJoin(distributor, eq(programDistributor.distributorId, distributor.id))
        .orderBy(distributor.name),
      db
        .select({ id: manufacturerProgram.id, name: manufacturerProgram.name, code: manufacturerProgram.code, manufacturerId: manufacturerProgram.manufacturerId })
        .from(manufacturerProgram)
        .orderBy(manufacturerProgram.name),
    ]);

    return mfrs.map((m) => {
      const users = mUsers.filter((u) => u.manufacturerId === m.id);
      return {
        id: m.id,
        name: m.name,
        status: m.status,
        users: users.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role })),
        regionals: users.filter((u) => u.role === "mfr_regional").map((u) => ({ id: u.id, name: u.name, email: u.email })),
        programs: progs.filter((p) => p.manufacturerId === m.id).map((p) => ({ id: p.id, name: p.name, code: p.code })),
        assignments: assigns
          .filter((a) => a.manufacturerId === m.id)
          .map((a) => ({ pdId: a.pdId, distributorId: a.distributorId, distributorName: a.distributorName, cohort: a.cohort, programName: a.programName, regionalRepUserId: a.regionalRepUserId })),
      };
    });
  },

  /** Create a manufacturer and its default VIO program. Admin-only. */
  async createManufacturer(ctx: AuthContext, name: string) {
    requireAdmin(ctx);
    const n = name.trim();
    if (!n) throw new ForbiddenError("A manufacturer name is required");
    const db = getDb();
    return db.transaction(async (tx) => {
      const [m] = await tx.insert(manufacturer).values({ name: n }).returning({ id: manufacturer.id });
      // A default program so the manufacturer can be attached to distributors.
      // (Its import source code is set up separately.)
      await tx.insert(manufacturerProgram).values({ manufacturerId: m.id, name: `${n} VIO` });
      await writeAudit(tx as unknown as ReturnType<typeof getDb>, {
        actorUserId: ctx.userId,
        action: "manufacturer.created",
        targetType: "manufacturer",
        targetId: m.id,
        after: { name: n },
      });
      return { id: m.id };
    });
  },

  /** Add a portal user (regional or leadership) to a manufacturer. Admin-only. */
  async createManufacturerUser(
    ctx: AuthContext,
    manufacturerId: string,
    input: { name: string; email: string; role: "mfr_regional" | "mfr_leadership" },
  ) {
    requireAdmin(ctx);
    const email = input.email.trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new ForbiddenError("A valid email is required");
    if (input.role !== "mfr_regional" && input.role !== "mfr_leadership") throw new ForbiddenError("Invalid role");
    const db = getDb();
    const [m] = await db.select({ id: manufacturer.id }).from(manufacturer).where(eq(manufacturer.id, manufacturerId)).limit(1);
    if (!m) throw new NotFoundError("Manufacturer not found");
    await db.insert(user).values({ email, name: input.name.trim() || null, role: input.role, manufacturerId, status: "active" });
    await writeAudit(db, {
      actorUserId: ctx.userId,
      action: "manufacturer.user_added",
      targetType: "manufacturer",
      targetId: manufacturerId,
      after: { email, role: input.role },
    });
  },

  /** Set (or clear) the regional rep on a program↔distributor assignment. */
  async setProgramAssignmentRep(ctx: AuthContext, programDistributorId: string, regionalRepUserId: string | null) {
    requireAdmin(ctx);
    const db = getDb();
    const [row] = await db.select({ distributorId: programDistributor.distributorId }).from(programDistributor).where(eq(programDistributor.id, programDistributorId)).limit(1);
    if (!row) throw new NotFoundError("Assignment not found");
    await db.update(programDistributor).set({ regionalRepUserId: regionalRepUserId || null }).where(eq(programDistributor.id, programDistributorId));
    await writeAudit(db, {
      distributorId: row.distributorId,
      actorUserId: ctx.userId,
      action: "program.rep_assigned",
      targetType: "program_distributor",
      targetId: programDistributorId,
      after: { regionalRepUserId: regionalRepUserId || null },
    });
  },

  /** One manufacturer with its portal users and program assignments. Admin-only. */
  async getManufacturerDetail(ctx: AuthContext, manufacturerId: string) {
    const all = await this.getManufacturersDetail(ctx);
    return all.find((m) => m.id === manufacturerId) ?? null;
  },

  /**
   * Permanently delete a manufacturer portal user. Admin-only. Clears every
   * reference first: unassigns them as regional rep on program assignments,
   * ends their sessions, drops their sign-in/setup tokens, and keeps audit
   * history (actor set to null) — then removes the user and logs it.
   */
  async deleteManufacturerUser(ctx: AuthContext, userId: string) {
    requireAdmin(ctx);
    const db = getDb();
    const [u] = await db
      .select({ id: user.id, email: user.email, role: user.role, manufacturerId: user.manufacturerId })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    if (!u || (u.role !== "mfr_regional" && u.role !== "mfr_leadership")) throw new NotFoundError("Portal user not found");

    await db.transaction(async (tx) => {
      await tx.update(programDistributor).set({ regionalRepUserId: null }).where(eq(programDistributor.regionalRepUserId, userId));
      await tx.delete(session).where(eq(session.userId, userId));
      await tx.delete(emailVerificationToken).where(eq(emailVerificationToken.userId, userId));
      await tx.delete(managerMessageDismissal).where(eq(managerMessageDismissal.userId, userId));
      await tx.update(auditLog).set({ actorUserId: null }).where(eq(auditLog.actorUserId, userId));
      await tx.delete(user).where(eq(user.id, userId));
      await writeAudit(tx as unknown as ReturnType<typeof getDb>, {
        actorUserId: ctx.userId,
        action: "manufacturer.user_deleted",
        targetType: "manufacturer",
        targetId: u.manufacturerId ?? userId,
        before: { email: u.email, role: u.role },
      });
    });
    return { manufacturerId: u.manufacturerId };
  },

  /** Admin lookup of a manufacturer portal user (for issuing a setup link). */
  async getPortalUser(ctx: AuthContext, userId: string) {
    requireAdmin(ctx);
    const db = getDb();
    const [u] = await db
      .select({ id: user.id, email: user.email, name: user.name, role: user.role, manufacturerId: user.manufacturerId })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    if (!u || (u.role !== "mfr_regional" && u.role !== "mfr_leadership")) return null;
    return u;
  },

  /** Admin lookup of a distributor manager/rep (for issuing an access link):
   *  returns the role and the distributor's slug. Null if not such a user. */
  async getDistributorUserForLink(ctx: AuthContext, userId: string) {
    requireAdmin(ctx);
    const db = getDb();
    const [row] = await db
      .select({ id: user.id, role: user.role, slug: distributor.slug })
      .from(user)
      .innerJoin(distributor, eq(user.distributorId, distributor.id))
      .where(eq(user.id, userId))
      .limit(1);
    if (!row || (row.role !== "manager" && row.role !== "rep")) return null;
    return { role: row.role as "manager" | "rep", slug: row.slug };
  },

  // ───────────────────── Manufacturer portal (aggregate-only) ───────────────

  /**
   * Program reporting Overview for a manufacturer user. Aggregate-only: returns
   * KPI totals, a 12-week trend, per-regional-rep rollups (leadership) and
   * per-distributor rows (distributor partner name + the manufacturer's OWN
   * regional-rep name only). Never returns prospect names, contacts, distributor
   * rep identities or quote amounts. Scoped to the user's programs.
   */
  async getManufacturerOverview(ctx: AuthContext, repFilter?: string | null) {
    const { role, manufacturerId, scoped } = await fetchMfrScope(ctx, repFilter);
    const db = getDb();
    const [mfr] = await db.select({ name: manufacturer.name }).from(manufacturer).where(eq(manufacturer.id, manufacturerId)).limit(1);
    const { companies, ints } = await fetchCohort(scoped);

    const intsByCompany = new Map<string, CohortInteraction[]>();
    for (const i of ints) { const a = intsByCompany.get(i.companyId) ?? []; a.push(i); intsByCompany.set(i.companyId, a); }
    const compsByDist = new Map<string, CohortCompany[]>();
    for (const c of companies) { const a = compsByDist.get(c.distributorId) ?? []; a.push(c); compsByDist.set(c.distributorId, a); }

    const distMeta = new Map<string, { name: string; repName: string | null; repId: string | null }>();
    for (const s of scoped) if (!distMeta.has(s.distributorId)) distMeta.set(s.distributorId, { name: s.distributorName, repName: s.regionalRepName, repId: s.regionalRepUserId });

    const distributors = [...distMeta.entries()].map(([id, meta]) => {
      const cs = compsByDist.get(id) ?? [];
      const is = cs.flatMap((c) => intsByCompany.get(c.id) ?? []);
      return { id, name: meta.name, regionalRepName: meta.repName, ...mfrMetrics(cs, is) };
    }).sort((a, b) => b.mor - a.mor);

    const totals = mfrMetrics(companies, ints);
    const trend = mfrTrend(totals.N, ints);

    const repMap = new Map<string, string>();
    for (const s of scoped) if (s.regionalRepUserId) repMap.set(s.regionalRepUserId, s.regionalRepName ?? s.regionalRepEmail ?? "Regional rep");
    const regionalReps = [...repMap.entries()].map(([id, name]) => ({ id, name }));

    let byRep: { repName: string; distributors: number; N: number; mor: number; dmr: number; opp: number; w: number }[] | null = null;
    if (role === "mfr_leadership" && !repFilter) {
      const groups = new Map<string, { name: string; distIds: Set<string> }>();
      for (const s of scoped) {
        const key = s.regionalRepUserId ?? "none";
        const g = groups.get(key) ?? { name: s.regionalRepUserId ? (s.regionalRepName ?? s.regionalRepEmail ?? "Regional rep") : "Unassigned", distIds: new Set<string>() };
        g.distIds.add(s.distributorId); groups.set(key, g);
      }
      byRep = [...groups.values()].map((g) => {
        const cs = [...g.distIds].flatMap((d) => compsByDist.get(d) ?? []);
        const is = cs.flatMap((c) => intsByCompany.get(c.id) ?? []);
        const m = mfrMetrics(cs, is);
        return { repName: g.name, distributors: g.distIds.size, N: m.N, mor: m.mor, dmr: m.dmr, opp: m.opp, w: m.w };
      }).sort((a, b) => b.N - a.N);
    }

    const nDist = distMeta.size;
    const scopeLabel =
      role === "mfr_leadership"
        ? repFilter
          ? `${repMap.get(repFilter) ?? "Rep"} · ${nDist} distributor${nDist === 1 ? "" : "s"}`
          : `All regions · ${nDist} distributor${nDist === 1 ? "" : "s"}`
        : `${nDist} assigned distributor${nDist === 1 ? "" : "s"}`;

    return { manufacturerName: mfr?.name ?? "", role, scopeLabel, regionalReps, activeRepFilter: repFilter ?? null, totals, trend, byRep, distributors };
  },

  /** Program reporting drill-in for one distributor. Verifies the distributor is
   *  in the user's scope. Aggregate-only (KPIs, funnel, trend, industry mix). */
  async getManufacturerDistributor(ctx: AuthContext, distributorId: string) {
    const { manufacturerId, scoped } = await fetchMfrScope(ctx);
    const mine = scoped.filter((s) => s.distributorId === distributorId);
    if (mine.length === 0) throw new ForbiddenError("Distributor not in your programs");
    const db = getDb();
    const { companies, ints } = await fetchCohort(mine);
    const totals = mfrMetrics(companies, ints);
    const trend = mfrTrend(totals.N, ints);

    const funnel = [
      { label: "VIO companies", value: totals.N },
      { label: "Outreach attempted", value: totals.A },
      { label: "DMs identified", value: totals.pdm },
      { label: "DMs reached", value: totals.dmr },
      { label: "Opportunities", value: totals.opp },
      { label: "Companies won", value: totals.w },
    ].map((s) => ({ ...s, pct: totals.N ? Math.round((s.value / totals.N) * 100) : 0 }));

    const intsByCompany = new Map<string, CohortInteraction[]>();
    for (const i of ints) { const a = intsByCompany.get(i.companyId) ?? []; a.push(i); intsByCompany.set(i.companyId, a); }
    const indMap = new Map<string, CohortCompany[]>();
    for (const c of companies) { const key = c.industryPrimary ?? "Unspecified"; const a = indMap.get(key) ?? []; a.push(c); indMap.set(key, a); }
    const byIndustry = [...indMap.entries()].map(([industry, cs]) => {
      const is = cs.flatMap((c) => intsByCompany.get(c.id) ?? []);
      const m = mfrMetrics(cs, is);
      const fleet = cs.map((c) => c.totalVehicles).filter((v): v is number => v != null);
      const avgFleet = fleet.length ? Math.round(fleet.reduce((a, b) => a + b, 0) / fleet.length) : 0;
      return { industry, N: m.N, avgFleet, mor: m.mor, dmr: m.dmr, opp: m.opp, w: m.w };
    }).sort((a, b) => b.N - a.N);

    const meta = mine[0];
    const weeksActive = Math.max(1, Math.round((Date.now() - new Date(meta.pdCreatedAt).getTime()) / (7 * 86_400_000)));
    const [mfr] = await db.select({ name: manufacturer.name }).from(manufacturer).where(eq(manufacturer.id, manufacturerId)).limit(1);

    return {
      manufacturerName: mfr?.name ?? "",
      distributorName: meta.distributorName,
      regionalRepName: meta.regionalRepName,
      cohort: meta.cohort,
      weeksActive,
      totals,
      funnel,
      trend,
      byIndustry,
    };
  },

  /** Live subdomain availability for the New Distributor wizard. Admin-only. */
  async checkSlug(ctx: AuthContext, slugRaw: string): Promise<{ state: SlugState }> {
    requireAdmin(ctx);
    const slug = slugRaw.trim().toLowerCase();
    if (!slugShapeOk(slug)) return { state: "bad_format" };
    if (RESERVED_SUBDOMAINS.has(slug)) return { state: "reserved" };
    const db = getDb();
    const [exists] = await db
      .select({ id: distributor.id })
      .from(distributor)
      .where(eq(distributor.slug, slug))
      .limit(1);
    return { state: exists ? "taken" : "ok" };
  },

  /**
   * The manufacturer programs an admin can attach to a distributor, each with
   * its regional users (for the Program step's "Regional rep" picker). Admin-only.
   */
  async listProgramCatalog(ctx: AuthContext) {
    requireAdmin(ctx);
    const db = getDb();
    const [progs, regionals] = await Promise.all([
      db
        .select({
          id: manufacturerProgram.id,
          name: manufacturerProgram.name,
          code: manufacturerProgram.code,
          manufacturerId: manufacturerProgram.manufacturerId,
          manufacturerName: manufacturer.name,
        })
        .from(manufacturerProgram)
        .innerJoin(manufacturer, eq(manufacturerProgram.manufacturerId, manufacturer.id))
        .orderBy(manufacturer.name, manufacturerProgram.name),
      db
        .select({ id: user.id, name: user.name, email: user.email, manufacturerId: user.manufacturerId })
        .from(user)
        .where(and(eq(user.role, "mfr_regional"), eq(user.status, "active"))),
    ]);
    return progs.map((p) => ({
      ...p,
      regionals: regionals
        .filter((r) => r.manufacturerId === p.manufacturerId)
        .map((r) => ({ id: r.id, name: r.name ?? r.email, email: r.email })),
    }));
  },

  /**
   * Provision a distributor: the tenant row, its manager, reps and program
   * assignments, in one transaction, with an audit entry. Admin-only. Returns
   * the new ids so the caller can mint a manager password-setup link.
   */
  async createDistributor(
    ctx: AuthContext,
    input: {
      name: string;
      slug: string;
      primaryColor: string;
      secondaryColor?: string | null;
      logoUrl?: string | null;
      manager: { name: string; email: string };
      reps: { name: string; email: string; dailyTarget: number }[];
      programs: { programId: string; regionalRepUserId?: string | null }[];
    },
  ): Promise<{ id: string; slug: string; managerId: string; managerEmail: string; repCount: number; repUsers: { userId: string; email: string; name: string | null }[] }> {
    requireAdmin(ctx);
    const name = input.name.trim();
    const slug = input.slug.trim().toLowerCase();
    const managerEmail = input.manager.email.trim().toLowerCase();
    if (!name) throw new ForbiddenError("A distributor name is required");
    if (!slugShapeOk(slug) || RESERVED_SUBDOMAINS.has(slug)) {
      throw new ForbiddenError("That subdomain is not allowed");
    }
    if (!/^\S+@\S+\.\S+$/.test(managerEmail)) {
      throw new ForbiddenError("A valid manager email is required");
    }

    const reps = input.reps
      .map((r) => ({ name: r.name.trim(), email: r.email.trim().toLowerCase(), dailyTarget: Math.max(1, r.dailyTarget || 1) }))
      .filter((r) => r.email && /^\S+@\S+\.\S+$/.test(r.email));

    const db = getDb();
    const [taken] = await db
      .select({ id: distributor.id })
      .from(distributor)
      .where(eq(distributor.slug, slug))
      .limit(1);
    if (taken) throw new ForbiddenError("That subdomain is already taken");

    return db.transaction(async (tx) => {
      const [dist] = await tx
        .insert(distributor)
        .values({
          name,
          slug,
          primaryColor: input.primaryColor,
          secondaryColor: input.secondaryColor ?? null,
          logoUrl: input.logoUrl ?? null,
          status: "onboarding",
        })
        .returning({ id: distributor.id });

      const [mgr] = await tx
        .insert(user)
        .values({
          email: managerEmail,
          name: input.manager.name.trim() || null,
          role: "manager",
          distributorId: dist.id,
          status: "active",
        })
        .returning({ id: user.id });

      let repUsers: { userId: string; email: string; name: string | null }[] = [];
      if (reps.length > 0) {
        const ins = await tx.insert(user).values(
          reps.map((r) => ({
            email: r.email,
            name: r.name || null,
            role: "rep" as const,
            distributorId: dist.id,
            dailyTarget: r.dailyTarget,
            status: "active" as const,
          })),
        ).returning({ id: user.id, email: user.email, name: user.name });
        repUsers = ins.map((u) => ({ userId: u.id, email: u.email, name: u.name }));
      }

      if (input.programs.length > 0) {
        await tx.insert(programDistributor).values(
          input.programs.map((p) => ({
            programId: p.programId,
            distributorId: dist.id,
            regionalRepUserId: p.regionalRepUserId || null,
          })),
        );
      }

      await writeAudit(tx as unknown as ReturnType<typeof getDb>, {
        distributorId: dist.id,
        actorUserId: ctx.userId,
        action: "distributor.created",
        targetType: "distributor",
        targetId: dist.id,
        after: { name, slug, reps: reps.length, programs: input.programs.length },
      });

      return { id: dist.id, slug, managerId: mgr.id, managerEmail, repCount: reps.length, repUsers };
    });
  },

  /**
   * Everything the distributor account page needs: the tenant, its manager and
   * reps, program assignments, the program catalog (for the Programs editor),
   * headline stats, and the recent audit trail. Admin-only.
   */
  async getDistributorAccount(ctx: AuthContext, id: string) {
    requireAdmin(ctx);
    const db = getDb();
    const [dist] = await db.select().from(distributor).where(eq(distributor.id, id)).limit(1);
    if (!dist) throw new NotFoundError("Distributor not found");

    const [users, assignments, companyCount, audit, catalog, imports] = await Promise.all([
      db
        .select({ id: user.id, name: user.name, email: user.email, role: user.role, dailyTarget: user.dailyTarget, status: user.status })
        .from(user)
        .where(and(eq(user.distributorId, id), inArray(user.role, ["manager", "rep"])))
        .orderBy(user.role, user.email),
      db
        .select({ programId: programDistributor.programId, cohort: programDistributor.cohort, regionalRepUserId: programDistributor.regionalRepUserId })
        .from(programDistributor)
        .where(eq(programDistributor.distributorId, id)),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(company)
        .where(eq(company.distributorId, id)),
      db
        .select({ action: auditLog.action, createdAt: auditLog.createdAt, actorName: user.name, actorEmail: user.email })
        .from(auditLog)
        .leftJoin(user, eq(auditLog.actorUserId, user.id))
        .where(eq(auditLog.distributorId, id))
        .orderBy(desc(auditLog.createdAt))
        .limit(10),
      this.listProgramCatalog(ctx),
      this.listImports(ctx, id),
    ]);

    const manager = users.find((u) => u.role === "manager") ?? null;
    const reps = users.filter((u) => u.role === "rep");
    return {
      distributor: {
        id: dist.id, name: dist.name, slug: dist.slug, status: dist.status,
        primaryColor: dist.primaryColor, secondaryColor: dist.secondaryColor, logoUrl: dist.logoUrl,
      },
      manager,
      reps,
      assignments,
      catalog,
      imports,
      stats: {
        companyCount: companyCount[0]?.n ?? 0,
        repCount: reps.length,
        programCount: assignments.length,
        lastImport: imports[0]?.createdAt ?? null,
      },
      audit: audit.map((a) => ({
        action: a.action,
        createdAt: a.createdAt,
        actor: a.actorName ?? a.actorEmail ?? "System",
      })),
    };
  },

  /** Change a distributor's lifecycle status (immediate), with an audit entry. */
  async updateDistributorStatus(
    ctx: AuthContext,
    id: string,
    status: "onboarding" | "active" | "paused" | "disabled",
  ) {
    requireAdmin(ctx);
    const db = getDb();
    const [before] = await db.select({ status: distributor.status }).from(distributor).where(eq(distributor.id, id)).limit(1);
    if (!before) throw new NotFoundError("Distributor not found");
    await db.update(distributor).set({ status, updatedAt: new Date() }).where(eq(distributor.id, id));
    await writeAudit(db, {
      distributorId: id,
      actorUserId: ctx.userId,
      action: "distributor.status_changed",
      targetType: "distributor",
      targetId: id,
      before: { status: before.status },
      after: { status },
    });
  },

  /**
   * Permanently delete a distributor and everything scoped to it — its manager
   * and reps, all companies, interactions, imports and audit history — in one
   * transaction. Child rows are removed before the rows they reference.
   * Manufacturers and their programs are untouched (only this distributor's
   * program participation is removed). Irreversible. Admin-only.
   */
  async deleteDistributor(ctx: AuthContext, id: string) {
    requireAdmin(ctx);
    const db = getDb();
    const [dist] = await db
      .select({ id: distributor.id, name: distributor.name, slug: distributor.slug })
      .from(distributor)
      .where(eq(distributor.id, id))
      .limit(1);
    if (!dist) throw new NotFoundError("Distributor not found");

    // Subqueries scoped to this distributor — resolved inside each DELETE.
    const userIds = db.select({ id: user.id }).from(user).where(eq(user.distributorId, id));
    const companyIds = db.select({ id: company.id }).from(company).where(eq(company.distributorId, id));
    const batchIds = db.select({ id: importBatch.id }).from(importBatch).where(eq(importBatch.distributorId, id));

    await db.transaction(async (tx) => {
      // 1. import_change → references import_batch + company
      await tx.delete(importChange).where(
        or(inArray(importChange.importBatchId, batchIds), inArray(importChange.companyId, companyIds)),
      );
      // 2. import_batch → references distributor + user
      await tx.delete(importBatch).where(eq(importBatch.distributorId, id));
      // 3. interaction → references company + distributor + user
      await tx.delete(interaction).where(eq(interaction.distributorId, id));
      // 3b. contact → references company + distributor + user
      await tx.delete(contact).where(eq(contact.distributorId, id));
      // 3c. opportunity → references company + distributor + user
      await tx.delete(opportunity).where(eq(opportunity.distributorId, id));
      // 3d. manager messages (+ their dismissals) → reference distributor + user
      await tx.delete(managerMessageDismissal).where(
        inArray(managerMessageDismissal.messageId, tx.select({ id: managerMessage.id }).from(managerMessage).where(eq(managerMessage.distributorId, id))),
      );
      await tx.delete(managerMessage).where(eq(managerMessage.distributorId, id));
      // 4. company → references distributor + user + program
      await tx.delete(company).where(eq(company.distributorId, id));
      // 5. program_distributor → the distributor's program participation
      await tx.delete(programDistributor).where(eq(programDistributor.distributorId, id));
      // 6–7. per-user auth rows → reference user
      await tx.delete(session).where(inArray(session.userId, userIds));
      await tx.delete(emailVerificationToken).where(inArray(emailVerificationToken.userId, userIds));
      // 8. audit_log → references distributor + user (drop by either)
      await tx.delete(auditLog).where(
        or(eq(auditLog.distributorId, id), inArray(auditLog.actorUserId, userIds)),
      );
      // 9. app_user → the manager + reps (manufacturer users are not scoped here)
      await tx.delete(user).where(eq(user.distributorId, id));
      // 10. distributor
      await tx.delete(distributor).where(eq(distributor.id, id));
    });

    // Record the deletion itself (the distributor is gone, so no distributorId).
    await writeAudit(db, {
      distributorId: null,
      actorUserId: ctx.userId,
      action: "distributor.deleted",
      targetType: "distributor",
      targetId: dist.id,
      before: { name: dist.name, slug: dist.slug },
    });

    return { name: dist.name, slug: dist.slug };
  },

  /**
   * Save the account draft (branding + manager + reps + program assignments) in
   * one transaction, with an audit entry. Reps with an id are updated (status
   * included, so a removed rep is soft-disabled); reps without an id are
   * created. Program assignments are replaced with the desired set. Admin-only.
   */
  async saveDistributorAccount(
    ctx: AuthContext,
    id: string,
    payload: {
      name?: string;
      primaryColor: string;
      secondaryColor?: string | null;
      logoUrl?: string | null;
      manager: { id: string; name: string; email: string } | null;
      reps: { id?: string; name: string; email: string; dailyTarget: number; status: "active" | "paused" | "disabled" }[];
      programs: { programId: string; regionalRepUserId?: string | null }[];
    },
  ) {
    requireAdmin(ctx);
    const db = getDb();
    const [exists] = await db.select({ id: distributor.id }).from(distributor).where(eq(distributor.id, id)).limit(1);
    if (!exists) throw new NotFoundError("Distributor not found");
    // Display name only — the subdomain (slug) never changes here.
    const name = payload.name?.trim();
    if (payload.name !== undefined && !name) throw new ForbiddenError("Enter a distributor name.");
    if (name && name.length > 120) throw new ForbiddenError("Keep the distributor name under 120 characters.");

    const newReps: { userId: string; email: string; name: string | null }[] = [];
    await db.transaction(async (tx) => {
      await tx
        .update(distributor)
        .set({
          ...(name ? { name } : {}),
          primaryColor: payload.primaryColor,
          secondaryColor: payload.secondaryColor ?? null,
          logoUrl: payload.logoUrl ?? null,
          updatedAt: new Date(),
        })
        .where(eq(distributor.id, id));

      if (payload.manager?.id) {
        await tx
          .update(user)
          .set({ name: payload.manager.name.trim() || null, email: payload.manager.email.trim().toLowerCase(), updatedAt: new Date() })
          .where(and(eq(user.id, payload.manager.id), eq(user.distributorId, id), eq(user.role, "manager")));
      }

      for (const r of payload.reps) {
        const email = r.email.trim().toLowerCase();
        if (r.id) {
          await tx
            .update(user)
            .set({ name: r.name.trim() || null, email, dailyTarget: Math.max(1, r.dailyTarget || 1), status: r.status, updatedAt: new Date() })
            .where(and(eq(user.id, r.id), eq(user.distributorId, id), eq(user.role, "rep")));
        } else if (email && /^\S+@\S+\.\S+$/.test(email)) {
          const [ins] = await tx
            .insert(user)
            .values({ email, name: r.name.trim() || null, role: "rep", distributorId: id, dailyTarget: Math.max(1, r.dailyTarget || 1), status: "active" })
            .returning({ id: user.id });
          newReps.push({ userId: ins.id, email, name: r.name.trim() || null });
        }
      }

      const keepProgramIds = payload.programs.map((p) => p.programId);
      if (keepProgramIds.length > 0) {
        await tx
          .delete(programDistributor)
          .where(and(eq(programDistributor.distributorId, id), notInArray(programDistributor.programId, keepProgramIds)));
        for (const p of payload.programs) {
          await tx
            .insert(programDistributor)
            .values({ programId: p.programId, distributorId: id, regionalRepUserId: p.regionalRepUserId || null })
            .onConflictDoUpdate({
              target: [programDistributor.programId, programDistributor.distributorId],
              set: { regionalRepUserId: p.regionalRepUserId || null },
            });
        }
      } else {
        await tx.delete(programDistributor).where(eq(programDistributor.distributorId, id));
      }

      await writeAudit(tx as unknown as ReturnType<typeof getDb>, {
        distributorId: id,
        actorUserId: ctx.userId,
        action: "distributor.updated",
        targetType: "distributor",
        targetId: id,
        after: { ...(name ? { name } : {}), reps: payload.reps.length, programs: payload.programs.length },
      });
    });

    // New reps get a welcome email (sent by the caller); the full rep list lets
    // the account page pick up the new ids without a reload.
    const [d] = await db.select({ name: distributor.name, slug: distributor.slug }).from(distributor).where(eq(distributor.id, id)).limit(1);
    const reps = await db
      .select({ id: user.id, name: user.name, email: user.email, dailyTarget: user.dailyTarget, status: user.status })
      .from(user)
      .where(and(eq(user.distributorId, id), eq(user.role, "rep")))
      .orderBy(user.createdAt);
    return { newReps, reps, distributor: d };
  },

  // ───────────────────────── L2 Admin: CSV import ──────────────────────────

  /** Dry-run: validate a mapped CSV (and optional contacts CSV) against the distributor's current data. */
  async previewImport(
    ctx: AuthContext,
    distributorId: string,
    csvText: string,
    columnMap: Record<string, string>,
    contactsInput?: { csvText: string; columnMap: Record<string, string> },
  ) {
    requireAdmin(ctx);
    const dctx = await buildImportContext(distributorId);
    const dry = runDryRun(parseCsv(csvText), columnMap, dctx);
    // Rows needing human review (streetless look-alikes), with their incoming
    // details and suggested existing companies, so the wizard can render them.
    const reviews = dry.records
      .filter((r) => r.status === "review")
      .map((r) => ({
        row: r.row,
        name: r.label,
        city: r.fields.city,
        zip: r.fields.zip,
        phone: r.fields.phone,
        address: r.fields.address,
        suggestions: r.suggestions,
      }));

    // Optional contacts file: validate + check each row links to a company in
    // this import (by company_ref) or an existing company (by company_id).
    let contacts: { rows: number; willAttach: number; errors: typeof cErrors } | undefined;
    const cErrors: ReturnType<typeof runContactsDryRun>["errors"] = [];
    if (contactsInput) {
      const cdry = runContactsDryRun(parseCsv(contactsInput.csvText), contactsInput.columnMap);
      cErrors.push(...cdry.errors);
      const refSet = new Set(dry.records.map((r) => r.companyRef).filter(Boolean) as string[]);
      const idSet = new Set(dctx.existing.map((e) => e.id));
      let willAttach = 0;
      for (const c of cdry.records) {
        const linked = (!!c.companyId && idSet.has(c.companyId)) || (!!c.companyRef && refSet.has(c.companyRef));
        if (linked) { willAttach++; continue; }
        cErrors.push({
          row: c.row,
          label: [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email || "",
          code: "contact_unlinked",
          issue: "No company to link to",
          detail: c.companyRef ? `company_ref "${c.companyRef}" isn't in the companies file` : "no matching company",
        });
      }
      contacts = { rows: cdry.counts.rows, willAttach, errors: cErrors };
    }

    return { counts: dry.counts, errors: dry.errors, protectedCounts: dry.protectedCounts, reviews, renamed: dry.existingRenames.length, contacts };
  },

  /**
   * Commit a mapped CSV: insert new companies and update matching ones (by
   * external_id, scoped to the distributor). Error rows are skipped. Protected
   * local fields are preserved — owner is overwritten from the file only when
   * `overrides.owner` is set; confirmed DM, follow-ups, suppression/DNC,
   * activity, opportunities and quotes are never touched; source program
   * attribution is immutable. Records an import batch (with pre-import snapshots)
   * for rollback, and an audit entry.
   */
  async commitImport(
    ctx: AuthContext,
    distributorId: string,
    csvText: string,
    columnMap: Record<string, string>,
    overrides: { owner?: boolean },
    filename: string,
    decisions: ImportDecisions = {},
    contactsInput?: { csvText: string; columnMap: Record<string, string> },
  ) {
    requireAdmin(ctx);
    const db = getDb();
    const dctx = await buildImportContext(distributorId);
    const dry = runDryRun(parseCsv(csvText), columnMap, dctx);
    const cdry = contactsInput ? runContactsDryRun(parseCsv(contactsInput.csvText), contactsInput.columnMap) : null;

    // Provenance / hints that don't map to a contact column go into notes.
    const contactNotes = (c: ContactRecord): string | null => {
      const parts: string[] = [];
      if (c.isSuggestedDecisionMaker) parts.push("Suggested decision-maker");
      if (c.roleCategory) parts.push(`Role: ${c.roleCategory}`);
      if (c.currentStatus) parts.push(`Status: ${c.currentStatus}`);
      if (c.source) parts.push(`Source: ${c.source}`);
      if (c.evidenceUrl) parts.push(`Evidence: ${c.evidenceUrl}`);
      return parts.length ? parts.join(" · ") : null;
    };
    // Dedupe key for re-import: same email (case-insensitive), else same name.
    const contactKey = (email: string | null, first: string, last: string | null): string => {
      const e = (email ?? "").trim().toLowerCase();
      if (e) return `e:${e}`;
      return `n:${[first, last].map((x) => (x ?? "").trim().toLowerCase()).join(" ")}`;
    };

    // Resolve each row to a concrete operation. Domain matches update; clean
    // rows insert; review rows follow the admin's decision (default: create).
    type Op =
      | { kind: "insert"; rec: MappedRecord }
      | { kind: "update"; rec: MappedRecord; targetId: string; merge: boolean }
      | { kind: "skip" };
    const ops: Op[] = dry.records.map((rec): Op => {
      if (rec.status === "update") return { kind: "update", rec, targetId: rec.matchCompanyId!, merge: false };
      if (rec.status === "create") return { kind: "insert", rec };
      const d = decisions[rec.row] ?? { action: "create" as const };
      // A merge target must be one of this row's own suggestions (never an
      // arbitrary id); otherwise fall back to creating a new company.
      if (d.action === "merge" && d.mergeTargetId && rec.suggestions.some((s) => s.id === d.mergeTargetId)) {
        return { kind: "update", rec, targetId: d.mergeTargetId, merge: true };
      }
      if (d.action === "skip") return { kind: "skip" };
      return { kind: "insert", rec };
    });

    const targetIds = [...new Set(ops.flatMap((o) => (o.kind === "update" ? [o.targetId] : [])))];
    const existingFull = new Map<string, typeof company.$inferSelect>();
    if (targetIds.length > 0) {
      const fulls = await db.select().from(company).where(and(eq(company.distributorId, distributorId), inArray(company.id, targetIds)));
      for (const f of fulls) existingFull.set(f.id, f);
    }

    // Keep only descriptive fields the file actually carried — a merge of a
    // websiteless row must not blank out the existing company's data with nulls.
    const nonNull = (f: ReturnType<typeof descriptiveFields>) =>
      Object.fromEntries(Object.entries(f).filter(([, v]) => v != null));

    let created = 0;
    let updated = 0;
    let skipped = dry.errors.length;
    let contactCreated = 0;
    let contactUpdated = 0;
    let contactSkipped = 0;

    const batchId = await db.transaction(async (tx) => {
      const [batch] = await tx
        .insert(importBatch)
        .values({ distributorId, uploadedByUserId: ctx.userId, filename, columnMap, counts: dry.counts, overrides })
        .returning({ id: importBatch.id });

      const changeRows: (typeof importChange.$inferInsert)[] = [];
      const refToId = new Map<string, string>(); // company_ref → resolved company id, for contacts
      for (const op of ops) {
        if (op.kind === "skip") { skipped++; continue; }

        const ex = op.kind === "update" ? existingFull.get(op.targetId) : undefined;
        if (op.kind === "insert" || !ex) {
          // Clean insert (or a merge/update whose target vanished → insert).
          const { rec } = op;
          const [ins] = await tx
            .insert(company)
            .values({
              distributorId, rootDomain: rec.rootDomain, ...descriptiveFields(rec.fields),
              ownerUserId: rec.ownerUserId, sourceProgramId: rec.sourceProgramId,
              lifecycleState: rec.lifecycleState ?? "prospect",
              leadSource: rec.leadSource ?? "customer_data",
            })
            .returning({ id: company.id });
          changeRows.push({ importBatchId: batch.id, companyId: ins.id, contactId: null, wasInsert: true, before: null });
          if (rec.companyRef) refToId.set(rec.companyRef, ins.id);
          created++;
          continue;
        }

        const { rec, merge } = op;
        const before: Record<string, unknown> = { ...descriptiveFields(ex), rootDomain: ex.rootDomain, ownerUserId: ex.ownerUserId };
        const set: Partial<typeof company.$inferInsert> = merge
          ? { ...nonNull(descriptiveFields(rec.fields)), updatedAt: new Date() } // coalesce on merge
          : { ...descriptiveFields(rec.fields), rootDomain: rec.rootDomain, updatedAt: new Date() };
        // Never blank geocoding a file didn't carry (older files lack these columns).
        if (set.placeId == null) delete set.placeId;
        if (set.latitude == null) delete set.latitude;
        if (set.longitude == null) delete set.longitude;
        // Same for the address type, unless the street changed (the old type
        // says nothing about the new address).
        const sameStreet = set.address === undefined || addrKey(set.address) === addrKey(ex.address);
        if (set.addressType == null) {
          if (sameStreet) delete set.addressType;
          else set.addressType = null;
        }
        // Type only moves prospect → customer on update: a rep's opp or customer
        // is never knocked back to prospect by a re-import.
        if (rec.lifecycleState === "customer" && ex.lifecycleState === "prospect") {
          set.lifecycleState = "customer";
          before.lifecycleState = ex.lifecycleState;
        }
        // Lead source only moves up (Local Search < VIO < Customer Data). A file
        // with no source column is the distributor's own data.
        const incomingSource = rec.leadSource ?? "customer_data";
        if (higherSource(ex.leadSource, incomingSource) !== ex.leadSource) {
          set.leadSource = incomingSource;
          before.leadSource = ex.leadSource;
        }
        if (merge && rec.rootDomain) set.rootDomain = rec.rootDomain; // fill domain if the match had one
        if (overrides.owner) set.ownerUserId = rec.ownerUserId;
        await tx.update(company).set(set).where(eq(company.id, ex.id));
        changeRows.push({ importBatchId: batch.id, companyId: ex.id, contactId: null, wasInsert: false, before: before as never });
        if (rec.companyRef) refToId.set(rec.companyRef, ex.id);
        updated++;
      }

      // Collision renames for existing companies not otherwise updated by a row:
      // append city so no bare name sits beside a city-specific one. Recorded for
      // rollback (restores the prior name).
      const updatedIds = new Set(ops.flatMap((o) => (o.kind === "update" ? [o.targetId] : [])));
      for (const ren of dry.existingRenames) {
        if (updatedIds.has(ren.companyId)) continue;
        await tx.update(company).set({ name: ren.newName, updatedAt: new Date() }).where(and(eq(company.distributorId, distributorId), eq(company.id, ren.companyId)));
        changeRows.push({ importBatchId: batch.id, companyId: ren.companyId, contactId: null, wasInsert: false, before: { name: ren.beforeName } as never });
        updated++;
      }

      // ── Contacts: attach to their company, with re-import protection ───────
      // A possible contact (not reviewed in data prep) has createdByUserId = null; a
      // reviewed one carries the importing user. A contact someone entered or
      // confirmed (createdByUserId set) is never modified. Match by email, else by name.
      if (cdry) {
        contactSkipped += cdry.errors.length; // bad rows (missing name / unlinked)
        const existingIdSet = new Set(dctx.existing.map((e) => e.id));
        const resolved = cdry.records.map((c) => {
          const target = c.companyId && existingIdSet.has(c.companyId)
            ? c.companyId
            : c.companyRef ? refToId.get(c.companyRef) ?? null : null;
          return { c, target };
        });
        const targets = [...new Set(resolved.map((r) => r.target).filter(Boolean) as string[])];
        const siblingsByCompany = new Map<string, { id: string; firstName: string; lastName: string | null; email: string | null; createdByUserId: string | null }[]>();
        if (targets.length > 0) {
          const rows = await tx
            .select({ id: contact.id, companyId: contact.companyId, firstName: contact.firstName, lastName: contact.lastName, email: contact.email, createdByUserId: contact.createdByUserId })
            .from(contact)
            .where(and(eq(contact.distributorId, distributorId), inArray(contact.companyId, targets)));
          for (const row of rows) {
            const arr = siblingsByCompany.get(row.companyId) ?? [];
            arr.push(row);
            siblingsByCompany.set(row.companyId, arr);
          }
        }
        for (const { c, target } of resolved) {
          if (!target) { contactSkipped++; continue; } // ref/id didn't resolve to a company
          const key = contactKey(c.email, c.firstName, c.lastName);
          const sibs = siblingsByCompany.get(target) ?? [];
          const match = sibs.find((s) => contactKey(s.email, s.firstName, s.lastName) === key);
          if (match) {
            if (match.createdByUserId != null) { contactSkipped++; continue; } // protect entered / confirmed
            const before = { firstName: match.firstName, lastName: match.lastName, email: match.email, createdByUserId: null };
            await tx.update(contact).set({ firstName: c.firstName, lastName: c.lastName, email: c.email, phone: c.phone, title: c.title, isDecisionMaker: false, notes: contactNotes(c), createdByUserId: c.isPossible ? null : ctx.userId, updatedAt: new Date() }).where(eq(contact.id, match.id));
            changeRows.push({ importBatchId: batch.id, companyId: target, contactId: match.id, wasInsert: false, before: before as never });
            contactUpdated++;
          } else {
            const [ins] = await tx
              .insert(contact)
              .values({ distributorId, companyId: target, firstName: c.firstName, lastName: c.lastName, email: c.email, phone: c.phone, title: c.title, isDecisionMaker: false, notes: contactNotes(c), createdByUserId: c.isPossible ? null : ctx.userId })
              .returning({ id: contact.id });
            changeRows.push({ importBatchId: batch.id, companyId: target, contactId: ins.id, wasInsert: true, before: null });
            sibs.push({ id: ins.id, firstName: c.firstName, lastName: c.lastName, email: c.email, createdByUserId: null });
            siblingsByCompany.set(target, sibs);
            contactCreated++;
          }
        }
      }

      if (changeRows.length > 0) await tx.insert(importChange).values(changeRows);

      const finalCounts = { rows: dry.counts.rows, created, updated, skipped, contactCreated, contactUpdated, contactSkipped };
      await writeAudit(tx as unknown as ReturnType<typeof getDb>, {
        distributorId,
        actorUserId: ctx.userId,
        action: "import.committed",
        targetType: "import_batch",
        targetId: batch.id,
        after: { filename, ...finalCounts, overrides },
      });
      return batch.id;
    });

    return { batchId, counts: { rows: dry.counts.rows, created, updated, skipped, contactCreated, contactUpdated, contactSkipped } };
  },

  /** Reverse a committed import: delete created companies, restore updated ones. */
  async rollbackImport(ctx: AuthContext, batchId: string) {
    requireAdmin(ctx);
    const db = getDb();
    const [batch] = await db.select().from(importBatch).where(eq(importBatch.id, batchId)).limit(1);
    if (!batch) throw new NotFoundError("Import not found");
    if (batch.status !== "committed") throw new ForbiddenError("This import was already rolled back");
    const changes = await db.select().from(importChange).where(eq(importChange.importBatchId, batchId));

    // Contact changes first: a company insert can't be deleted while an imported
    // contact still references it (FK), so undo contacts before companies.
    const contactChanges = changes.filter((ch) => ch.contactId != null);
    const companyChanges = changes.filter((ch) => ch.contactId == null);

    await db.transaction(async (tx) => {
      // Remove change rows first so inserted rows can be deleted (FK).
      await tx.delete(importChange).where(eq(importChange.importBatchId, batchId));
      for (const ch of contactChanges) {
        if (ch.wasInsert) {
          await tx.delete(contact).where(eq(contact.id, ch.contactId!));
        } else if (ch.before) {
          await tx.update(contact).set({ ...(ch.before as Record<string, unknown>), updatedAt: new Date() }).where(eq(contact.id, ch.contactId!));
        }
      }
      for (const ch of companyChanges) {
        if (ch.wasInsert) {
          await tx.delete(company).where(eq(company.id, ch.companyId));
        } else if (ch.before) {
          await tx.update(company).set({ ...(ch.before as Record<string, unknown>), updatedAt: new Date() }).where(eq(company.id, ch.companyId));
        }
      }
      await tx.update(importBatch).set({ status: "rolled_back", updatedAt: new Date() }).where(eq(importBatch.id, batchId));
      await writeAudit(tx as unknown as ReturnType<typeof getDb>, {
        distributorId: batch.distributorId,
        actorUserId: ctx.userId,
        action: "import.rolled_back",
        targetType: "import_batch",
        targetId: batchId,
        before: batch.counts,
      });
    });
    return { ok: true as const };
  },

  /** Import history for a distributor's account Imports tab. */
  async listImports(ctx: AuthContext, distributorId: string) {
    requireAdmin(ctx);
    const db = getDb();
    const rows = await db
      .select({ id: importBatch.id, filename: importBatch.filename, counts: importBatch.counts, status: importBatch.status, createdAt: importBatch.createdAt, byName: user.name, byEmail: user.email })
      .from(importBatch)
      .leftJoin(user, eq(importBatch.uploadedByUserId, user.id))
      .where(eq(importBatch.distributorId, distributorId))
      .orderBy(desc(importBatch.createdAt));
    return rows.map((r) => ({
      id: r.id,
      filename: r.filename,
      counts: r.counts as { rows: number; created: number; updated: number; skipped: number },
      status: r.status,
      createdAt: r.createdAt,
      by: r.byName ?? r.byEmail ?? "L2 Admin",
    }));
  },

  /**
   * Manager: every company in their distributor.
   * Rep: only companies they own.
   * Manufacturer / L2: denied here (wrong read model).
   */
  async listCompanies(ctx: AuthContext) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    const where =
      ctx.role === "rep"
        ? and(
            eq(company.distributorId, distributorId),
            eq(company.ownerUserId, ctx.userId),
          )
        : eq(company.distributorId, distributorId);
    return db.select().from(company).where(where);
  },

  /**
   * Rep Companies tab: every company in the rep's distributor, whoever owns it,
   * with the owner's name so the list can filter by owner. Any rep can open and
   * work any of them.
   */
  async listCompanyDirectoryForRep(ctx: AuthContext) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    return db
      .select({
        id: company.id,
        name: company.name,
        city: company.city,
        zip: company.zip,
        industryPrimary: company.industryPrimary,
        priorityScore: company.priorityScore,
        lifecycleState: company.lifecycleState,
        suppressed: company.suppressed,
        ownerUserId: company.ownerUserId,
        ownerName: user.name,
        ownerEmail: user.email,
      })
      .from(company)
      .leftJoin(user, eq(company.ownerUserId, user.id))
      .where(eq(company.distributorId, distributorId));
  },

  /** A company in the caller's distributor for read-only viewing, with its owner. */
  async getCompanyForView(ctx: AuthContext, companyId: string) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    const [row] = await db
      .select({ c: company, ownerName: user.name, ownerEmail: user.email })
      .from(company)
      .leftJoin(user, eq(company.ownerUserId, user.id))
      .where(and(eq(company.id, companyId), eq(company.distributorId, distributorId)))
      .limit(1);
    return row ? { ...row.c, ownerName: row.ownerName, ownerEmail: row.ownerEmail } : null;
  },

  /**
   * Manager Companies tab: per-company facts the Prospects reports filter on,
   * so a report can open the Companies list with the same companies selected.
   * Definitions match getProspectFunnel.
   */
  async listCompanyReportFacts(ctx: AuthContext) {
    const distributorId = requireManager(ctx);
    const db = getDb();
    return db
      .select({
        id: company.id,
        sourceProgramId: company.sourceProgramId,
        convertedAt: company.convertedAt,
        hasDm: hasDecisionMakerSql,
        hasOpp: sql<boolean>`exists (select 1 from "opportunity" where "opportunity"."company_id" = ${COMPANY_ID})`,
        attempted: sql<boolean>`exists (select 1 from "interaction" where "interaction"."company_id" = ${COMPANY_ID} and "interaction"."outcome" in (${ATTEMPT_OUTCOMES_SQL}))`,
        contacted: sql<boolean>`exists (select 1 from "interaction" where "interaction"."company_id" = ${COMPANY_ID} and "interaction"."outcome" in ('gatekeeper','decision_maker'))`,
        lastActivityAt: sql<string | null>`(select max("interaction"."created_at") from "interaction" where "interaction"."company_id" = ${COMPANY_ID})`,
      })
      .from(company)
      .where(eq(company.distributorId, distributorId));
  },

  /**
   * A rep's cold prospecting queue: companies they own that aren't scheduled
   * elsewhere — never-contacted, plus parked prospects whose cooldown has
   * expired. Rep-set promises and pending No-Contact Retries live in the
   * Follow-up Queue instead.
   *
   * Order: priority first (5 → 1, blanks last), so a rep or manager can pull a
   * company to the top by raising its priority. Within a priority level the
   * order is stable by queue position (`queuedAt`), then name: the position is
   * stamped on entry and only reset when a company is parked/rested, so within
   * a level new arrivals and re-entrants queue behind what's already there.
   */
  async listRepQueue(ctx: AuthContext) {
    const distributorId = requireDistributorScope(ctx);
    if (ctx.role !== "rep") {
      throw new ForbiddenError("listRepQueue is for reps");
    }
    const db = getDb();
    const today = todayISO();
    return db
      .select()
      .from(company)
      .where(
        and(
          eq(company.distributorId, distributorId),
          eq(company.ownerUserId, ctx.userId),
          eq(company.lifecycleState, "prospect"), // opportunities/customers leave the prospect queue
          isNull(company.suppressed),
          // Companies with a follow-up date belong to the Follow-up Queue, not
          // the Prospects queue.
          isNull(company.followUpDate),
          // Parked/resting prospects re-enter automatically once the date passes.
          sql`(${company.nextEligibleDate} is null or ${company.nextEligibleDate} <= ${today})`,
        ),
      )
      .orderBy(
        sql`${company.priorityScore} desc nulls last`,
        company.queuedAt,
        company.name,
      );
  },

  /**
   * The rep's Follow-up Queue: every company with a follow-up date (rep-set or
   * system-assigned), plus customer touch-base reminders. Each row carries its
   * `source` ("rep" | "system") and, for system rows, the triggering outcome as
   * `reason` so the UI can tag it. Due today/overdue rows go to `due`; future
   * ones to `upcoming`. These never count toward the daily prospecting goal.
   * Reps only; scoped to companies they own.
   */
  async listFollowUps(ctx: AuthContext) {
    const distributorId = requireDistributorScope(ctx);
    if (ctx.role !== "rep") {
      throw new ForbiddenError("listFollowUps is for reps");
    }
    const db = getDb();
    const today = todayISO();

    const cols = {
      id: company.id,
      name: company.name,
      city: company.city,
      industryPrimary: company.industryPrimary,
      priorityScore: company.priorityScore,
      lastTouchDate: company.lastTouchDate,
      followUpDate: company.followUpDate,
      followUpNote: company.followUpNote,
      followUpSource: company.followUpSource,
      touchIntervalDays: company.touchIntervalDays,
      lifecycleState: company.lifecycleState,
    };

    const base = and(
      eq(company.distributorId, distributorId),
      eq(company.ownerUserId, ctx.userId),
      isNull(company.suppressed),
    );

    const [followUps, customers] = await Promise.all([
      db
        .select(cols)
        .from(company)
        .where(and(base, isNotNull(company.followUpDate)))
        .orderBy(company.followUpDate),
      db
        .select(cols)
        .from(company)
        .where(
          and(
            base,
            eq(company.lifecycleState, "customer"),
            isNotNull(company.touchIntervalDays),
          ),
        ),
    ]);

    // Latest logged outcome per follow-up company — the reason on system rows.
    const fuIds = followUps.map((c) => c.id);
    const lastOutcome = new Map<string, string>();
    if (fuIds.length > 0) {
      const ints = await db
        .select({
          companyId: interaction.companyId,
          outcome: interaction.outcome,
          createdAt: interaction.createdAt,
        })
        .from(interaction)
        .where(
          and(
            eq(interaction.distributorId, distributorId),
            inArray(interaction.companyId, fuIds),
          ),
        )
        .orderBy(desc(interaction.createdAt));
      for (const it of ints) {
        if (!lastOutcome.has(it.companyId)) lastOutcome.set(it.companyId, it.outcome);
      }
    }

    type Reminder = {
      id: string;
      name: string;
      city: string | null;
      industryPrimary: string | null;
      priorityScore: string | null;
      lastTouchDate: string | null;
      dueDate: string;
      note: string | null;
      source: "rep" | "system" | null;
      reason: string | null;
      intervalDays: number | null;
      kind: "follow_up" | "touch_base";
    };

    const due: Reminder[] = [];
    const upcoming: Reminder[] = [];

    for (const c of followUps) {
      const dueDate = c.followUpDate as string;
      const source = (c.followUpSource as "rep" | "system" | null) ?? null;
      const last = lastOutcome.get(c.id);
      const row: Reminder = {
        id: c.id,
        name: c.name,
        city: c.city,
        industryPrimary: c.industryPrimary,
        priorityScore: c.priorityScore,
        lastTouchDate: c.lastTouchDate,
        dueDate,
        note: c.followUpNote,
        source,
        reason: source === "system" && last ? (outcomeMeta(last)?.label ?? null) : null,
        intervalDays: null,
        kind: "follow_up",
      };
      if (dueDate <= today) due.push(row);
      else upcoming.push(row);
    }

    // Customer touch-base: due when the interval has elapsed since last touch
    // (or there has never been one).
    for (const c of customers) {
      const interval = c.touchIntervalDays as number;
      const nextTouch = c.lastTouchDate
        ? addDaysFromISO(c.lastTouchDate, interval)
        : today;
      if (nextTouch <= today) {
        due.push({
          id: c.id,
          name: c.name,
          city: c.city,
          industryPrimary: c.industryPrimary,
          priorityScore: c.priorityScore,
          lastTouchDate: c.lastTouchDate,
          dueDate: nextTouch,
          note: `Customer check-in every ${interval} days`,
          source: null,
          reason: null,
          intervalDays: interval,
          kind: "touch_base",
        });
      }
    }

    // Rep-set follow-ups first, then system-assigned, then customer check-ins;
    // by due date within each group.
    const rank = (r: Reminder) =>
      r.kind === "touch_base" ? 2 : r.source === "rep" ? 0 : 1;
    const order = (a: Reminder, b: Reminder) =>
      rank(a) - rank(b) || a.dueDate.localeCompare(b.dueDate);
    due.sort(order);
    upcoming.sort(order);
    return { due, upcoming };
  },

  /**
   * One company, only if it is in the caller's distributor. Any rep may work any
   * company in their distributor (covering for a teammate, helping out), so
   * ownership is not checked here; it only decides whose queue a company is in.
   */
  async getCompanyInScope(ctx: AuthContext, companyId: string) {
    return this.getCompanyInDistributor(ctx, companyId);
  },

  /** Recent interactions for a company the caller can see. */
  async listInteractions(ctx: AuthContext, companyId: string, limit = 20) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    return db
      .select({
        id: interaction.id,
        channel: interaction.channel,
        outcome: interaction.outcome,
        note: interaction.note,
        createdAt: interaction.createdAt,
        repEmail: user.email,
      })
      .from(interaction)
      .innerJoin(user, eq(interaction.repUserId, user.id))
      .where(
        and(
          eq(interaction.companyId, companyId),
          eq(interaction.distributorId, distributorId),
        ),
      )
      .orderBy(desc(interaction.createdAt))
      .limit(limit);
  },

  /**
   * Log an outcome against a company the caller owns, then apply the outcome's
   * cadence/lifecycle/suppression effects to that company in the same request.
   * Throws NotFoundError if the company is not in the caller's scope — so a rep
   * can never log against a company they do not own.
   */
  async logInteraction(
    ctx: AuthContext,
    input: {
      companyId: string;
      outcome: OutcomeValue;
      note?: string | null;
      /** Decision-Maker only: "not interested now" uses the longer cadence. */
      notInterested?: boolean;
      /** Explicit follow-up in days from today; overrides the outcome cadence. */
      followUpDays?: number | null;
      /** Remove from outreach (reversible) or mark do-not-contact (permanent). */
      remove?: "remove" | "dnc" | null;
    },
  ) {
    const distributorId = requireDistributorScope(ctx);
    const target = await this.getCompanyInScope(ctx, input.companyId);
    if (!target) {
      throw new NotFoundError("Company not found in scope");
    }

    const meta = outcomeMeta(input.outcome);
    if (!meta) throw new ForbiddenError(`Unknown outcome ${input.outcome}`);

    // Compose the note the way the prototype does (prefix special cases).
    let note = input.note?.trim() || "";
    if (input.outcome === "decision_maker" && input.notInterested) {
      note = `Not interested now. ${note}`.trim();
    }

    const db = getDb();
    const [row] = await db
      .insert(interaction)
      .values({
        distributorId,
        companyId: input.companyId,
        repUserId: ctx.userId,
        channel: input.outcome === "texted" ? "text" : input.outcome === "emailed" ? "email" : "call",
        outcome: input.outcome,
        note: note || null,
      })
      .returning({ id: interaction.id });

    const [distRow] = await db
      .select({ settings: distributor.settings, name: distributor.name })
      .from(distributor)
      .where(eq(distributor.id, distributorId))
      .limit(1);
    const settings = mergeSettings(distRow?.settings);
    const cadences = settings.cadence;

    // Unified follow-up model. Every non-terminal outcome either:
    //  · rep set a date  → follow-up (source "rep"), never parks
    //  · no rep date, under the parking threshold → system-default follow-up
    //    (source "system") at the outcome's cadence
    //  · no rep date, threshold reached → PARK for parkDays, then re-enter the
    //    Prospects queue at the back; the attempt counter resets.
    // Terminal: opportunity leaves the queue; remove suppresses; wrong_number
    // parks far out, creates no follow-up and alerts L2 Digital.
    const prev = target.attemptCount ?? 0;
    const parkThreshold = settings.parking.attemptsBeforeParking;

    let nextEligibleDate: string | null = null; // null ⇒ eligible now (Prospects)
    let attemptCount = prev;
    let followUpDate: string | null = null;
    let followUpNote: string | null = null;
    let followUpSource: "rep" | "system" | null = null;
    let bumpQueue = false; // reset queue position → send to the back on park
    let parked = false;
    let wrongNumber = false;

    if (input.remove) {
      attemptCount = 0;
    } else if (input.outcome === "wrong_number") {
      // Data-quality — parked far out until corrected; not an attempt. Alerted.
      nextEligibleDate = addDaysISO(3650);
      bumpQueue = true;
      wrongNumber = true;
    } else {
      // Normal non-terminal outcome — counts toward parking.
      attemptCount = prev + 1;
      if (input.followUpDays != null) {
        // Rep-set date overrides parking — always stays in the Follow-up Queue.
        followUpDate = addDaysISO(input.followUpDays);
        followUpNote = note || null;
        followUpSource = "rep";
      } else if (attemptCount >= parkThreshold) {
        // Threshold reached on a system-default log → park, reset the counter.
        nextEligibleDate = addDaysISO(settings.parking.parkDays);
        attemptCount = 0;
        bumpQueue = true;
        parked = true;
      } else {
        // System-assigned follow-up at the outcome's cadence.
        const cadKey: CadenceKey =
          input.outcome === "decision_maker" && input.notInterested
            ? "not_interested"
            : (input.outcome as CadenceKey);
        const cadence = cadences[cadKey];
        followUpDate = addDaysISO(cadence == null ? 3 : cadence);
        followUpNote = note || null;
        followUpSource = "system";
      }
    }

    const patch: Partial<typeof company.$inferInsert> = {
      lastTouchDate: todayISO(),
      nextEligibleDate,
      retryDate: null, // deprecated column — clear any legacy value
      attemptCount,
      followUpDate,
      followUpNote,
      followUpSource,
      updatedAt: new Date(),
    };
    if (bumpQueue) patch.queuedAt = new Date();
    if (input.remove) patch.suppressed = input.remove;

    await db.update(company).set(patch).where(eq(company.id, input.companyId));

    // Wrong-number alert (best-effort — never fails the log).
    if (wrongNumber) {
      try {
        await sendWrongNumberAlert({
          distributorName: distRow?.name ?? "Distributor",
          companyName: target.name,
          city: target.city ?? null,
          phone: target.phone ?? null,
          repEmail: null,
        });
      } catch {
        /* swallow — the outcome is already logged */
      }
    }

    return {
      interactionId: row.id,
      followUpDate,
      followUpSource,
      parked,
      parkedUntil: parked ? nextEligibleDate : null,
      wrongNumber,
    };
  },

  /** How many interactions the rep has logged today vs their daily target. */
  async getRepDayProgress(ctx: AuthContext) {
    requireDistributorScope(ctx);
    const db = getDb();
    const [{ worked }] = await db
      .select({ worked: sql<number>`count(*)::int` })
      .from(interaction)
      .where(
        and(
          eq(interaction.repUserId, ctx.userId),
          gte(interaction.createdAt, startOfTodayUTC()),
        ),
      );
    const [u] = await db
      .select({ target: user.dailyTarget })
      .from(user)
      .where(eq(user.id, ctx.userId))
      .limit(1);
    return { worked: worked ?? 0, target: u?.target ?? null };
  },

  /** Distinct companies this rep has logged an outcome against today — used to
   *  mark queue rows "done" for the day's session. */
  async listCompaniesWorkedToday(ctx: AuthContext): Promise<string[]> {
    requireDistributorScope(ctx);
    const db = getDb();
    const rows = await db
      .selectDistinct({ companyId: interaction.companyId })
      .from(interaction)
      .where(
        and(
          eq(interaction.repUserId, ctx.userId),
          gte(interaction.createdAt, startOfTodayUTC()),
        ),
      );
    return rows.map((r) => r.companyId);
  },

  /**
   * System/scheduled-job read (no AuthContext): the roster for the daily email
   * — active distributors and their active, email-enabled reps. Deliberately
   * cross-tenant because the cron serves every tenant; it returns only roster
   * data (names, emails, settings). Each rep's actual prospect data is still
   * read through the tenant-scoped methods with that rep's own context.
   */
  async listDailyEmailRoster() {
    const db = getDb();
    const [dists, reps] = await Promise.all([
      db
        .select({
          id: distributor.id,
          slug: distributor.slug,
          name: distributor.name,
          primaryColor: distributor.primaryColor,
          settings: distributor.settings,
        })
        .from(distributor)
        .where(eq(distributor.status, "active")),
      db
        .select({
          id: user.id,
          email: user.email,
          distributorId: user.distributorId,
          dailyTarget: user.dailyTarget,
        })
        .from(user)
        .where(
          and(
            eq(user.role, "rep"),
            eq(user.status, "active"),
            eq(user.dailyEmailEnabled, true),
          ),
        ),
    ]);
    return dists
      .map((ds) => ({ ...ds, reps: reps.filter((r) => r.distributorId === ds.id) }))
      .filter((ds) => ds.reps.length > 0);
  },

  // ── Contacts (people at a company) ──────────────────────────────────────
  // Contacts are company-owned child records (no orphans). Scoped to the
  // caller's distributor — a rep may read/add contacts for any company in the
  // tenant, which the "add contact" flow needs when it attaches to a company
  // another rep owns. `contact.distributorId` makes the tenant check one-table.

  /** A company in the caller's distributor (any owner), or null. */
  async getCompanyInDistributor(ctx: AuthContext, companyId: string) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    const rows = await db
      .select()
      .from(company)
      .where(and(eq(company.id, companyId), eq(company.distributorId, distributorId)))
      .limit(1);
    return rows[0] ?? null;
  },

  /** Save the rep's free-text notes on a company in their distributor. */
  async updateCompanyNotes(ctx: AuthContext, companyId: string, notes: string) {
    const target = await this.getCompanyInScope(ctx, companyId);
    if (!target) throw new NotFoundError("Company not found in scope");
    const db = getDb();
    await db
      .update(company)
      .set({ notes: notes.trim() || null, updatedAt: new Date() })
      .where(eq(company.id, companyId));
  },

  /**
   * Edit a company's own details (phone, website, address, industry, fleet) from
   * the company record. Any rep or manager may edit any company in
   * their distributor. Blank values clear the field. A website change re-derives
   * the root domain (used for de-duplication) and is refused if another company
   * in the distributor already has that domain.
   */
  async updateCompanyDetails(
    ctx: AuthContext,
    companyId: string,
    fields: {
      phone?: string; email?: string; website?: string; address?: string; city?: string; state?: string; zip?: string;
      addressType?: string;
      industryPrimary?: string; totalVehicles?: number | null; truckCount?: number | null; vanCount?: number | null;
    },
  ) {
    const target = await this.getCompanyInScope(ctx, companyId);
    if (!target) throw new NotFoundError("Company not found in scope");
    const db = getDb();
    const t = (v?: string) => v?.trim() || null;
    const n = (v?: number | null) => (v == null || !Number.isFinite(v) || v < 0 ? null : Math.round(v));
    const website = t(fields.website);
    const rd = rootDomain(website);
    if (rd && rd !== target.rootDomain) {
      const [dup] = await db
        .select({ id: company.id })
        .from(company)
        .where(and(eq(company.distributorId, target.distributorId), eq(company.rootDomain, rd)))
        .limit(1);
      if (dup && dup.id !== companyId) throw new ForbiddenError("Another company already has this website.");
    }
    const email = t(fields.email)?.toLowerCase() ?? null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ForbiddenError("Enter a valid company email address.");
    const after = {
      phone: t(fields.phone), email, website, address: t(fields.address), city: t(fields.city),
      state: t(fields.state), zip: t(fields.zip), addressType: parseAddressType(fields.addressType), industryPrimary: t(fields.industryPrimary),
      totalVehicles: n(fields.totalVehicles), truckCount: n(fields.truckCount), vanCount: n(fields.vanCount),
    };
    const before = {
      phone: target.phone, email: target.email, website: target.website, address: target.address, city: target.city,
      state: target.state, zip: target.zip, addressType: target.addressType, industryPrimary: target.industryPrimary,
      totalVehicles: target.totalVehicles, truckCount: target.truckCount, vanCount: target.vanCount,
    };
    await db
      .update(company)
      .set({ ...after, rootDomain: rd ?? target.rootDomain, updatedAt: new Date() })
      .where(eq(company.id, companyId));
    await writeAudit(db, {
      distributorId: target.distributorId, actorUserId: ctx.userId, action: "company.details_edited",
      targetType: "company", targetId: companyId, before, after,
    });
  },

  /**
   * Manually set a company's priority score: a whole number 1–5, or null to
   * clear it. Any rep or manager may set it on any company in
   * their distributor. The Prospects queue orders by this within an intake.
   */
  async setCompanyPriority(ctx: AuthContext, companyId: string, score: number | null) {
    if (score !== null && !(Number.isInteger(score) && score >= 1 && score <= 5)) {
      throw new ForbiddenError("Priority must be blank or a whole number from 1 to 5.");
    }
    const target = await this.getCompanyInScope(ctx, companyId);
    if (!target) throw new NotFoundError("Company not found in scope");
    const db = getDb();
    const value = score === null ? null : score.toFixed(1);
    await db.update(company).set({ priorityScore: value, updatedAt: new Date() }).where(eq(company.id, companyId));
    await writeAudit(db, {
      distributorId: target.distributorId, actorUserId: ctx.userId, action: "company.priority_set",
      targetType: "company", targetId: companyId,
      before: { priorityScore: target.priorityScore }, after: { priorityScore: value },
    });
  },

  /** A contact in the caller's distributor, or null. */
  async getContactInScope(ctx: AuthContext, contactId: string) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    const rows = await db
      .select()
      .from(contact)
      .where(and(eq(contact.id, contactId), eq(contact.distributorId, distributorId)))
      .limit(1);
    return rows[0] ?? null;
  },

  /** Contacts for a company in scope — decision-makers first, then confirmed
   *  before possible contacts, then newest. */
  async listContacts(ctx: AuthContext, companyId: string) {
    const target = await this.getCompanyInDistributor(ctx, companyId);
    if (!target) throw new NotFoundError("Company not found in scope");
    const db = getDb();
    return db
      .select()
      .from(contact)
      .where(eq(contact.companyId, companyId))
      .orderBy(desc(contact.isDecisionMaker), sql`(${contact.createdByUserId} is null)`, desc(contact.createdAt));
  },

  async addContact(
    ctx: AuthContext,
    companyId: string,
    fields: { firstName: string; lastName?: string; email?: string; phone?: string; title?: string; isDecisionMaker?: boolean; notes?: string },
  ) {
    const target = await this.getCompanyInDistributor(ctx, companyId);
    if (!target) throw new NotFoundError("Company not found in scope");
    if (!fields.firstName.trim()) throw new ForbiddenError("A first name is required");
    const db = getDb();
    const [row] = await db
      .insert(contact)
      .values({
        distributorId: target.distributorId,
        companyId,
        firstName: fields.firstName.trim(),
        lastName: fields.lastName?.trim() || null,
        email: fields.email?.trim() || null,
        phone: fields.phone?.trim() || null,
        title: fields.title?.trim() || null,
        isDecisionMaker: fields.isDecisionMaker ?? false,
        notes: fields.notes?.trim() || null,
        createdByUserId: ctx.userId,
      })
      .returning({ id: contact.id });
    return { id: row.id };
  },

  async updateContact(
    ctx: AuthContext,
    contactId: string,
    fields: { firstName?: string; lastName?: string; email?: string; phone?: string; title?: string; isDecisionMaker?: boolean; notes?: string },
  ) {
    const existing = await this.getContactInScope(ctx, contactId);
    if (!existing) throw new NotFoundError("Contact not found in scope");
    if (fields.firstName !== undefined && !fields.firstName.trim()) throw new ForbiddenError("A first name is required");
    // Whoever edits a possible contact is vouching for it.
    const set: Partial<typeof contact.$inferInsert> = { updatedAt: new Date(), createdByUserId: existing.createdByUserId ?? ctx.userId };
    if (fields.firstName !== undefined) set.firstName = fields.firstName.trim();
    if (fields.lastName !== undefined) set.lastName = fields.lastName.trim() || null;
    if (fields.email !== undefined) set.email = fields.email.trim() || null;
    if (fields.phone !== undefined) set.phone = fields.phone.trim() || null;
    if (fields.title !== undefined) set.title = fields.title.trim() || null;
    if (fields.isDecisionMaker !== undefined) set.isDecisionMaker = fields.isDecisionMaker;
    if (fields.notes !== undefined) set.notes = fields.notes.trim() || null;
    const db = getDb();
    await db.update(contact).set(set).where(eq(contact.id, contactId));
  },

  async setContactDecisionMaker(ctx: AuthContext, contactId: string, isDecisionMaker: boolean) {
    const existing = await this.getContactInScope(ctx, contactId);
    if (!existing) throw new NotFoundError("Contact not found in scope");
    const db = getDb();
    await db.update(contact).set({ isDecisionMaker, createdByUserId: existing.createdByUserId ?? ctx.userId, updatedAt: new Date() }).where(eq(contact.id, contactId));
  },

  /** Someone confirms a possible contact really works at the company. */
  async confirmContact(ctx: AuthContext, contactId: string) {
    const existing = await this.getContactInScope(ctx, contactId);
    if (!existing) throw new NotFoundError("Contact not found in scope");
    if (existing.createdByUserId) return;
    const db = getDb();
    await db.update(contact).set({ createdByUserId: ctx.userId, updatedAt: new Date() }).where(eq(contact.id, contactId));
  },

  async removeContact(ctx: AuthContext, contactId: string) {
    const existing = await this.getContactInScope(ctx, contactId);
    if (!existing) throw new NotFoundError("Contact not found in scope");
    const db = getDb();
    await db.delete(contact).where(eq(contact.id, contactId));
  },

  // ── Rep "Add company" ─────────────────────────────────────────────────────
  // A rep enters a company; we look for it among ALL the distributor's companies
  // (website domain first, then name/phone/address look-alikes) so nobody
  // creates a duplicate. A match can be opened, or (re)assigned to the chosen
  // owner; otherwise a new company is created for that owner. Contacts are then
  // added on the company record. Existing company details are never overwritten.

  /** Active reps on the caller's team — for the Add company "Owner" picker. */
  async listTeamReps(ctx: AuthContext) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    return db
      .select({ id: user.id, name: user.name, email: user.email })
      .from(user)
      .where(and(eq(user.distributorId, distributorId), eq(user.role, "rep"), eq(user.status, "active")))
      .orderBy(user.email);
  },

  /** Existing companies that look like the one being added, with their owner. */
  async findCompanyMatches(
    ctx: AuthContext,
    input: { name: string; website?: string; phone?: string; address?: string; zip?: string },
  ) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    const companies = await db
      .select({
        id: company.id, name: company.name, rootDomain: company.rootDomain, city: company.city,
        phone: company.phone, zip: company.zip, address: company.address, lifecycleState: company.lifecycleState,
        ownerUserId: company.ownerUserId, ownerName: user.name, ownerEmail: user.email,
      })
      .from(company)
      .leftJoin(user, eq(company.ownerUserId, user.id))
      .where(eq(company.distributorId, distributorId));

    const owner = (c: (typeof companies)[number]) =>
      c.ownerUserId ? { id: c.ownerUserId, name: c.ownerName ?? c.ownerEmail ?? "Another rep" } : null;

    const domain = rootDomain(input.website ?? null);
    const hit = domain ? companies.find((c) => c.rootDomain === domain) : undefined;
    const matches: { id: string; name: string; city: string | null; lifecycleState: string; reasons: string[]; exactDomain: boolean; owner: { id: string; name: string } | null }[] = [];
    if (hit) matches.push({ id: hit.id, name: hit.name, city: hit.city, lifecycleState: hit.lifecycleState, reasons: ["Same website"], exactDomain: true, owner: owner(hit) });

    if (input.name.trim()) {
      const targets: MatchTarget[] = companies.map((c) => ({ id: c.id, name: c.name, phone: c.phone, zip: c.zip, address: c.address }));
      for (const m of suggestMatches({ name: input.name.trim(), phone: input.phone || null, zip: input.zip || null, address: input.address || null }, targets)) {
        if (m.id === hit?.id) continue;
        const c = companies.find((x) => x.id === m.id)!;
        matches.push({ id: c.id, name: c.name, city: c.city, lifecycleState: c.lifecycleState, reasons: m.reasons, exactDomain: false, owner: owner(c) });
      }
    }
    return { domain, matches };
  },

  /** Throws unless `ownerUserId` is an active rep in the caller's distributor. */
  async requireTeamRep(ctx: AuthContext, ownerUserId: string) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    const [r] = await db
      .select({ id: user.id })
      .from(user)
      .where(and(eq(user.id, ownerUserId), eq(user.distributorId, distributorId), eq(user.role, "rep"), eq(user.status, "active")))
      .limit(1);
    if (!r) throw new ForbiddenError("Pick an active rep on your team as the owner.");
    return distributorId;
  },

  /** Create a company added by a rep, owned by `ownerUserId`. No duplicate domains. */
  async createCompanyByRep(
    ctx: AuthContext,
    fields: {
      name: string; website?: string; phone?: string; address?: string; city?: string; state?: string; zip?: string;
      industryPrimary?: string; totalVehicles?: number | null; truckCount?: number | null;
      vanCount?: number | null; fleetMix?: string;
    },
    ownerUserId: string,
  ) {
    const distributorId = await this.requireTeamRep(ctx, ownerUserId);
    const name = fields.name.trim();
    if (!name) throw new ForbiddenError("A company name is required");
    const db = getDb();
    const rd = rootDomain(fields.website ?? null);
    if (rd) {
      const [dup] = await db.select({ id: company.id }).from(company).where(and(eq(company.distributorId, distributorId), eq(company.rootDomain, rd))).limit(1);
      if (dup) throw new ForbiddenError("A company with this website already exists.");
    }
    const t = (v?: string) => v?.trim() || null;
    const [row] = await db
      .insert(company)
      .values({
        distributorId, name, rootDomain: rd, ownerUserId,
        website: t(fields.website), phone: t(fields.phone), address: t(fields.address), city: t(fields.city),
        state: t(fields.state), zip: t(fields.zip), industryPrimary: t(fields.industryPrimary),
        totalVehicles: fields.totalVehicles ?? null, truckCount: fields.truckCount ?? null, vanCount: fields.vanCount ?? null,
        fleetMix: t(fields.fleetMix),
        leadSource: "customer_data", // anything entered by hand is the distributor's own data
      })
      .returning({ id: company.id });
    await writeAudit(db, {
      distributorId, actorUserId: ctx.userId, action: "company.created_by_rep",
      targetType: "company", targetId: row.id, after: { name, ownerUserId },
    });
    return { id: row.id };
  },

  /**
   * Save a scanned business card: create the company (owned by the scanning rep,
   * as the customer / prospect they chose) and its contact in one transaction,
   * or add the contact to `existingCompanyId`. On an existing company only blank
   * fields are filled from the card and its lifecycle state is left alone; a
   * contact with the same email there is updated instead of duplicated.
   */
  async createFromBusinessCard(
    ctx: AuthContext,
    input: {
      company: { name: string; website?: string; phone?: string; email?: string; address?: string; city?: string; state?: string; zip?: string };
      contact: { firstName: string; lastName?: string; title?: string; phone?: string; email?: string };
      lifecycleState?: "customer" | "prospect";
      existingCompanyId?: string;
      metNote?: string;
    },
  ): Promise<{ companyId: string; contactId: string; createdCompany: boolean; updatedContact: boolean }> {
    const distributorId = await this.requireTeamRep(ctx, ctx.userId);
    const t = (v?: string) => v?.trim() || null;
    const c = input.company;
    const p = input.contact;
    const firstName = p.firstName.trim();
    if (!firstName) throw new ForbiddenError("A first name is required");
    const contactValues = {
      firstName, lastName: t(p.lastName), title: t(p.title), phone: t(p.phone), email: t(p.email),
    };
    const db = getDb();

    let existing: typeof company.$inferSelect | null = null;
    if (input.existingCompanyId) {
      existing = await this.getCompanyInDistributor(ctx, input.existingCompanyId);
      if (!existing) throw new NotFoundError("Company not found");
    } else {
      if (!c.name.trim()) throw new ForbiddenError("A company name is required");
      if (input.lifecycleState !== "customer" && input.lifecycleState !== "prospect") {
        throw new ForbiddenError("Choose Customer or Prospect.");
      }
    }
    const rd = rootDomain(c.website ?? null);
    if (!existing && rd) {
      const [dup] = await db.select({ id: company.id }).from(company).where(and(eq(company.distributorId, distributorId), eq(company.rootDomain, rd))).limit(1);
      if (dup) throw new ForbiddenError("A company with this website already exists.");
    }

    return db.transaction(async (tx) => {
      const txDb = tx as unknown as ReturnType<typeof getDb>;
      let companyId: string;
      if (existing) {
        companyId = existing.id;
        // Fill only what the record is missing; never overwrite existing data.
        const fill: Partial<typeof company.$inferInsert> = {};
        const take = <K extends "website" | "phone" | "email" | "address" | "city" | "state" | "zip">(k: K) => {
          if (!existing![k] && t(c[k])) fill[k] = t(c[k]);
        };
        (["website", "phone", "email", "address", "city", "state", "zip"] as const).forEach(take);
        if (fill.website && !existing.rootDomain) fill.rootDomain = rd;
        if (Object.keys(fill).length) {
          await tx.update(company).set({ ...fill, updatedAt: new Date() }).where(eq(company.id, companyId));
        }
      } else {
        const [row] = await tx
          .insert(company)
          .values({
            distributorId, name: c.name.trim(), rootDomain: rd, ownerUserId: ctx.userId,
            website: t(c.website), phone: t(c.phone), email: t(c.email), address: t(c.address),
            city: t(c.city), state: t(c.state), zip: t(c.zip),
            lifecycleState: input.lifecycleState!,
            leadSource: "customer_data", // entered by the distributor's own rep
          })
          .returning({ id: company.id });
        companyId = row.id;
        await writeAudit(txDb, {
          distributorId, actorUserId: ctx.userId, action: "company.created_from_card",
          targetType: "company", targetId: companyId,
          after: { name: c.name.trim(), lifecycleState: input.lifecycleState, ownerUserId: ctx.userId },
        });
      }

      // Same email on this company → update that contact rather than duplicate it.
      let match: { id: string; createdByUserId: string | null } | undefined;
      if (contactValues.email) {
        [match] = await tx
          .select({ id: contact.id, createdByUserId: contact.createdByUserId })
          .from(contact)
          .where(and(eq(contact.companyId, companyId), sql`lower(${contact.email}) = ${contactValues.email.toLowerCase()}`))
          .limit(1);
      }
      let contactId: string;
      if (match) {
        const set: Partial<typeof contact.$inferInsert> = { firstName, createdByUserId: match.createdByUserId ?? ctx.userId, updatedAt: new Date() };
        if (contactValues.lastName) set.lastName = contactValues.lastName;
        if (contactValues.title) set.title = contactValues.title;
        if (contactValues.phone) set.phone = contactValues.phone;
        await tx.update(contact).set(set).where(eq(contact.id, match.id));
        contactId = match.id;
      } else {
        const [row] = await tx
          .insert(contact)
          .values({
            distributorId, companyId, ...contactValues,
            notes: t(input.metNote), createdByUserId: ctx.userId,
          })
          .returning({ id: contact.id });
        contactId = row.id;
      }
      await writeAudit(txDb, {
        distributorId, actorUserId: ctx.userId,
        action: match ? "contact.updated_from_card" : "contact.created_from_card",
        targetType: "contact", targetId: contactId,
        after: { companyId, ...contactValues },
      });
      return { companyId, contactId, createdCompany: !existing, updatedContact: !!match };
    });
  },

  /** A rep (re)assigns an existing company in their distributor to `ownerUserId`. */
  async assignCompanyByRep(ctx: AuthContext, companyId: string, ownerUserId: string) {
    const distributorId = await this.requireTeamRep(ctx, ownerUserId);
    const target = await this.getCompanyInDistributor(ctx, companyId);
    if (!target) throw new NotFoundError("Company not found");
    const db = getDb();
    await db.update(company).set({ ownerUserId, updatedAt: new Date() }).where(eq(company.id, companyId));
    await writeAudit(db, {
      distributorId, actorUserId: ctx.userId, action: "company.reassigned_by_rep",
      targetType: "company", targetId: companyId,
      before: { ownerUserId: target.ownerUserId }, after: { ownerUserId },
    });
  },

  // ── Opportunities (sales opportunities at a company) ────────────────────────
  // Company-owned child records. Their statuses drive the company lifecycle via
  // recomputeCompanyLifecycle: an open opp pulls the company out of the Prospects
  // queue; a won opp makes it a customer; all-closed-none-won returns it to
  // Prospects after the manager's re-entry delay. Amounts are internal — never
  // surfaced in the manufacturer aggregate read model.

  async getOpportunityInScope(ctx: AuthContext, opportunityId: string) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    const rows = await db
      .select()
      .from(opportunity)
      .where(and(eq(opportunity.id, opportunityId), eq(opportunity.distributorId, distributorId)))
      .limit(1);
    return rows[0] ?? null;
  },

  /** Opportunities for a company in scope (newest first), paginated + total. */
  async listOpportunities(ctx: AuthContext, companyId: string, opts?: { limit?: number; offset?: number }) {
    const target = await this.getCompanyInDistributor(ctx, companyId);
    if (!target) throw new NotFoundError("Company not found in scope");
    const db = getDb();
    const limit = Math.min(Math.max(opts?.limit ?? 3, 1), 50);
    const offset = Math.max(opts?.offset ?? 0, 0);
    const [rows, [{ total }]] = await Promise.all([
      db.select().from(opportunity).where(eq(opportunity.companyId, companyId)).orderBy(desc(opportunity.createdAt)).limit(limit).offset(offset),
      db.select({ total: sql<number>`count(*)::int` }).from(opportunity).where(eq(opportunity.companyId, companyId)),
    ]);
    return { rows, total };
  },

  /**
   * "Opportunity identified" events for a company's activity feed: one per
   * opportunity, at its creation time, with who added it. Built from the
   * opportunity records, so existing opportunities appear too.
   */
  async listOpportunityEvents(ctx: AuthContext, companyId: string) {
    const target = await this.getCompanyInDistributor(ctx, companyId);
    if (!target) throw new NotFoundError("Company not found in scope");
    const db = getDb();
    return db
      .select({
        id: opportunity.id,
        name: opportunity.name,
        amount: opportunity.amount,
        createdAt: opportunity.createdAt,
        creatorEmail: user.email,
      })
      .from(opportunity)
      .leftJoin(user, eq(opportunity.createdByUserId, user.id))
      .where(eq(opportunity.companyId, companyId))
      .orderBy(desc(opportunity.createdAt));
  },

  async addOpportunity(
    ctx: AuthContext,
    companyId: string,
    fields: { name?: string; amount?: string | null; status?: "open" | "won" | "lost"; notes?: string },
  ) {
    const target = await this.getCompanyInDistributor(ctx, companyId);
    if (!target) throw new NotFoundError("Company not found in scope");
    const db = getDb();
    const status = fields.status ?? "open";
    const [row] = await db
      .insert(opportunity)
      .values({
        distributorId: target.distributorId,
        companyId,
        ownerUserId: target.ownerUserId ?? ctx.userId,
        name: fields.name?.trim() || null,
        amount: cleanAmount(fields.amount),
        status,
        closeDate: status === "open" ? null : todayISO(),
        notes: fields.notes?.trim() || null,
        createdByUserId: ctx.userId,
      })
      .returning({ id: opportunity.id });
    await this.recomputeCompanyLifecycle(companyId);
    return { id: row.id };
  },

  async updateOpportunity(
    ctx: AuthContext,
    opportunityId: string,
    fields: { name?: string; amount?: string | null; notes?: string },
  ) {
    const existing = await this.getOpportunityInScope(ctx, opportunityId);
    if (!existing) throw new NotFoundError("Opportunity not found in scope");
    const set: Partial<typeof opportunity.$inferInsert> = { updatedAt: new Date() };
    if (fields.name !== undefined) set.name = fields.name.trim() || null;
    if (fields.amount !== undefined) set.amount = cleanAmount(fields.amount);
    if (fields.notes !== undefined) set.notes = fields.notes.trim() || null;
    const db = getDb();
    await db.update(opportunity).set(set).where(eq(opportunity.id, opportunityId));
  },

  /** Move an opportunity to open/won/lost; sets/clears closeDate, recomputes lifecycle. */
  async setOpportunityStatus(ctx: AuthContext, opportunityId: string, status: "open" | "won" | "lost") {
    const existing = await this.getOpportunityInScope(ctx, opportunityId);
    if (!existing) throw new NotFoundError("Opportunity not found in scope");
    const db = getDb();
    await db
      .update(opportunity)
      .set({ status, closeDate: status === "open" ? null : todayISO(), updatedAt: new Date() })
      .where(eq(opportunity.id, opportunityId));
    await this.recomputeCompanyLifecycle(existing.companyId);
  },

  async removeOpportunity(ctx: AuthContext, opportunityId: string) {
    const existing = await this.getOpportunityInScope(ctx, opportunityId);
    if (!existing) throw new NotFoundError("Opportunity not found in scope");
    const db = getDb();
    await db.delete(opportunity).where(eq(opportunity.id, opportunityId));
    await this.recomputeCompanyLifecycle(existing.companyId);
  },

  /**
   * Derive a company's lifecycle from its opportunities. Any won → customer;
   * else any open → opp (out of the Prospects queue); else (all closed, none won)
   * → cold, re-entering the queue `prospectReentryDays` after the most recent
   * close. Never downgrades an existing customer, and never touches suppression.
   */
  async recomputeCompanyLifecycle(companyId: string) {
    const db = getDb();
    const [co] = await db
      .select({ distributorId: company.distributorId, lifecycleState: company.lifecycleState, touchIntervalDays: company.touchIntervalDays, settings: distributor.settings })
      .from(company)
      .innerJoin(distributor, eq(company.distributorId, distributor.id))
      .where(eq(company.id, companyId))
      .limit(1);
    if (!co) return;
    const opps = await db.select({ status: opportunity.status, closeDate: opportunity.closeDate }).from(opportunity).where(eq(opportunity.companyId, companyId));

    const patch: Partial<typeof company.$inferInsert> = { updatedAt: new Date() };
    if (opps.some((o) => o.status === "won")) {
      // A prospect/opp winning its first deal is a conversion; an existing
      // (e.g. imported) customer winning another is not.
      if (co.lifecycleState !== "customer") patch.convertedAt = new Date();
      patch.lifecycleState = "customer";
      patch.nextEligibleDate = null;
      if (co.touchIntervalDays == null) { patch.touchIntervalDays = 90; patch.lastTouchDate = todayISO(); }
    } else if (co.lifecycleState === "customer") {
      // Already a customer by other means (import, prior won) — leave it be,
      // even with a new open opportunity: a past customer with an open deal is
      // still a customer, not an "opp" (which would later drop to prospect if
      // the deal is lost, or count as a new conversion if it's won).
      return;
    } else if (opps.some((o) => o.status === "open")) {
      patch.lifecycleState = "opp";
      patch.nextEligibleDate = null;
    } else {
      // No open/won: all lost, or the last opp was deleted. Back to Prospects.
      patch.lifecycleState = "prospect";
      const closes = opps.map((o) => o.closeDate).filter((d): d is string => !!d).sort();
      if (closes.length > 0) {
        const settings = mergeSettings(co.settings);
        patch.nextEligibleDate = addDaysFromISO(closes[closes.length - 1], settings.opportunity.prospectReentryDays);
        patch.queuedAt = new Date();
      } else {
        patch.nextEligibleDate = null;
      }
    }
    await db.update(company).set(patch).where(eq(company.id, companyId));
  },

  /** A rep's open opportunities (manager: all open in the distributor), newest
   *  first, with the company name for the dashboard Opportunities queue. */
  async listOpenOpportunities(ctx: AuthContext) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    const where =
      ctx.role === "rep"
        ? and(eq(opportunity.distributorId, distributorId), eq(opportunity.status, "open"), eq(opportunity.ownerUserId, ctx.userId))
        : and(eq(opportunity.distributorId, distributorId), eq(opportunity.status, "open"));
    return db
      .select({ id: opportunity.id, companyId: opportunity.companyId, companyName: company.name, city: company.city, name: opportunity.name, amount: opportunity.amount, createdAt: opportunity.createdAt })
      .from(opportunity)
      .innerJoin(company, eq(opportunity.companyId, company.id))
      .where(where)
      .orderBy(desc(opportunity.createdAt));
  },

  // ── Manager → rep messages (F-3) ────────────────────────────────────────────

  /** Active messages for the signed-in rep: live window, not yet dismissed. */
  async listActiveMessages(ctx: AuthContext) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    const today = todayISO();
    return db
      .select({ id: managerMessage.id, title: managerMessage.title, body: managerMessage.body, createdAt: managerMessage.createdAt })
      .from(managerMessage)
      .where(
        and(
          eq(managerMessage.distributorId, distributorId),
          eq(managerMessage.active, true),
          or(isNull(managerMessage.startDate), lte(managerMessage.startDate, today)),
          or(isNull(managerMessage.endDate), gte(managerMessage.endDate, today)),
          notExists(
            db
              .select({ one: sql`1` })
              .from(managerMessageDismissal)
              .where(and(eq(managerMessageDismissal.messageId, managerMessage.id), eq(managerMessageDismissal.userId, ctx.userId))),
          ),
        ),
      )
      .orderBy(desc(managerMessage.createdAt));
  },

  /** A rep dismisses a message (idempotent). Must be in their distributor. */
  async dismissMessage(ctx: AuthContext, messageId: string) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    const [m] = await db
      .select({ id: managerMessage.id })
      .from(managerMessage)
      .where(and(eq(managerMessage.id, messageId), eq(managerMessage.distributorId, distributorId)))
      .limit(1);
    if (!m) throw new NotFoundError("Message not found");
    await db.insert(managerMessageDismissal).values({ messageId, userId: ctx.userId }).onConflictDoNothing();
  },

  /** All of the manager's messages with a dismissal count, plus team size. */
  async listManagerMessages(ctx: AuthContext) {
    const distributorId = requireManager(ctx);
    const db = getDb();
    const [messages, [teamRow]] = await Promise.all([
      db
        .select({
          id: managerMessage.id,
          title: managerMessage.title,
          body: managerMessage.body,
          startDate: managerMessage.startDate,
          endDate: managerMessage.endDate,
          active: managerMessage.active,
          createdAt: managerMessage.createdAt,
          dismissals: sql<number>`(select count(*)::int from ${managerMessageDismissal} d where d.message_id = ${managerMessage.id})`,
        })
        .from(managerMessage)
        .where(eq(managerMessage.distributorId, distributorId))
        .orderBy(desc(managerMessage.createdAt)),
      db
        .select({ reps: sql<number>`count(*)::int` })
        .from(user)
        .where(and(eq(user.distributorId, distributorId), eq(user.role, "rep"), eq(user.status, "active"))),
    ]);
    return { messages, repCount: teamRow?.reps ?? 0 };
  },

  async createMessage(ctx: AuthContext, input: { title?: string; body: string; startDate?: string | null; endDate?: string | null }) {
    const distributorId = requireManager(ctx);
    if (!input.body.trim()) throw new ForbiddenError("A message is required");
    const db = getDb();
    const [row] = await db
      .insert(managerMessage)
      .values({
        distributorId,
        createdByUserId: ctx.userId,
        title: input.title?.trim() || null,
        body: input.body.trim(),
        startDate: input.startDate || null,
        endDate: input.endDate || null,
      })
      .returning({ id: managerMessage.id });
    return { id: row.id };
  },

  async getManagerMessageInScope(ctx: AuthContext, id: string) {
    const distributorId = requireManager(ctx);
    const db = getDb();
    const [row] = await db.select().from(managerMessage).where(and(eq(managerMessage.id, id), eq(managerMessage.distributorId, distributorId))).limit(1);
    return row ?? null;
  },

  async updateMessage(ctx: AuthContext, id: string, input: { title?: string; body?: string; startDate?: string | null; endDate?: string | null }) {
    const existing = await this.getManagerMessageInScope(ctx, id);
    if (!existing) throw new NotFoundError("Message not found");
    if (input.body !== undefined && !input.body.trim()) throw new ForbiddenError("A message is required");
    const set: Partial<typeof managerMessage.$inferInsert> = { updatedAt: new Date() };
    if (input.title !== undefined) set.title = input.title.trim() || null;
    if (input.body !== undefined) set.body = input.body.trim();
    if (input.startDate !== undefined) set.startDate = input.startDate || null;
    if (input.endDate !== undefined) set.endDate = input.endDate || null;
    const db = getDb();
    await db.update(managerMessage).set(set).where(eq(managerMessage.id, id));
  },

  async setMessageActive(ctx: AuthContext, id: string, active: boolean) {
    const existing = await this.getManagerMessageInScope(ctx, id);
    if (!existing) throw new NotFoundError("Message not found");
    const db = getDb();
    await db.update(managerMessage).set({ active, updatedAt: new Date() }).where(eq(managerMessage.id, id));
  },

  async deleteMessage(ctx: AuthContext, id: string) {
    const existing = await this.getManagerMessageInScope(ctx, id);
    if (!existing) throw new NotFoundError("Message not found");
    const db = getDb();
    await db.delete(managerMessageDismissal).where(eq(managerMessageDismissal.messageId, id));
    await db.delete(managerMessage).where(eq(managerMessage.id, id));
  },

  /**
   * Team leaderboard for the rep's own queue — aggregate per-rep rankings only
   * (no company names or contacts), gated by the distributor's leaderboard
   * setting. Returns null when the manager has turned it off.
   */
  async getLeaderboard(ctx: AuthContext, period: "today" | "week" | "month") {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    const [distRow] = await db
      .select({ settings: distributor.settings })
      .from(distributor)
      .where(eq(distributor.id, distributorId))
      .limit(1);
    if (!mergeSettings(distRow?.settings).leaderboard.enabled) return null;

    const workingDays = { today: 1, week: 5, month: 22 }[period];
    const since =
      period === "today"
        ? startOfTodayUTC()
        : new Date(Date.now() - (period === "week" ? 7 : 30) * 86_400_000);

    const [reps, acts, comps] = await Promise.all([
      db
        .select({ id: user.id, email: user.email, dailyTarget: user.dailyTarget })
        .from(user)
        .where(and(eq(user.distributorId, distributorId), eq(user.role, "rep"), eq(user.status, "active"))),
      db
        .select({ repUserId: interaction.repUserId, outcome: interaction.outcome, createdAt: interaction.createdAt })
        .from(interaction)
        .where(eq(interaction.distributorId, distributorId)),
      db
        .select({ ownerUserId: company.ownerUserId, lifecycleState: company.lifecycleState })
        .from(company)
        .where(eq(company.distributorId, distributorId)),
    ]);

    const isAttempt = isAttemptOutcome;
    const periodActs = acts.filter((a) => a.createdAt >= since);

    const rows = reps
      .map((r) => {
        const ra = periodActs.filter((a) => a.repUserId === r.id);
        const calls = ra.filter((a) => isAttempt(a.outcome)).length;
        const dm = ra.filter((a) => a.outcome === "decision_maker").length;
        const opp = comps.filter((c) => c.ownerUserId === r.id && c.lifecycleState === "opp").length;
        const target = r.dailyTarget ?? 0;
        const denom = target * workingDays;
        return {
          id: r.id,
          email: r.email,
          calls,
          goalPct: denom ? Math.round((calls / denom) * 100) : null,
          dm,
          opp,
          conv: dm ? Math.round((opp / dm) * 100) : null,
          isMe: r.id === ctx.userId,
        };
      })
      .sort((a, b) => b.calls - a.calls)
      .map((r, i) => ({ ...r, rank: i + 1 }));

    return { rows, period };
  },

  /**
   * Find-by-ZIP for reps. Cross-owner by design: every company in the ZIP —
   * prospects, opportunities and customers, with its status and owner (never
   * changes ownership), scoped to the distributor. Do-not-contact / removed
   * companies are left out. Matches the first five digits, so a stored ZIP+4
   * still matches. Includes coordinates/place id for the map pins.
   */
  async searchCompaniesByZip(ctx: AuthContext, zip: string) {
    const distributorId = requireDistributorScope(ctx);
    const db = getDb();
    return db
      .select({
        id: company.id,
        name: company.name,
        address: company.address,
        city: company.city,
        state: company.state,
        zip: company.zip,
        phone: company.phone,
        industryPrimary: company.industryPrimary,
        priorityScore: company.priorityScore,
        lastTouchDate: company.lastTouchDate,
        lifecycleState: company.lifecycleState,
        ownerUserId: company.ownerUserId,
        ownerEmail: user.email,
        placeId: company.placeId,
        latitude: company.latitude,
        longitude: company.longitude,
      })
      .from(company)
      .leftJoin(user, eq(company.ownerUserId, user.id))
      .where(
        and(
          eq(company.distributorId, distributorId),
          sql`left(${company.zip}, 5) = ${zip}`,
          isNull(company.suppressed),
        ),
      )
      .orderBy(sql`${company.priorityScore} desc nulls last`);
  },

  // ───────────────────────── Manager: reps, assignment, import ─────────────

  /** Active reps in the manager's distributor (for the assignment picker). */
  async listReps(ctx: AuthContext) {
    const distributorId = requireManager(ctx);
    const db = getDb();
    return db
      .select({ id: user.id, email: user.email, dailyTarget: user.dailyTarget })
      .from(user)
      .where(
        and(
          eq(user.distributorId, distributorId),
          eq(user.role, "rep"),
          eq(user.status, "active"),
        ),
      )
      .orderBy(user.email);
  },

  /**
   * Assign (or, with ownerUserId null, unassign) companies to a rep. Scoped to
   * the manager's distributor; the target must be a rep in that distributor.
   * Returns the number of companies changed.
   */
  async assignCompanies(
    ctx: AuthContext,
    companyIds: string[],
    ownerUserId: string | null,
  ) {
    const distributorId = requireManager(ctx);
    if (companyIds.length === 0) return 0;
    const db = getDb();

    if (ownerUserId) {
      const [rep] = await db
        .select({ id: user.id })
        .from(user)
        .where(
          and(
            eq(user.id, ownerUserId),
            eq(user.distributorId, distributorId),
            eq(user.role, "rep"),
          ),
        )
        .limit(1);
      if (!rep) throw new ForbiddenError("Target is not a rep in your distributor");
    }

    const changed = await db
      .update(company)
      .set({ ownerUserId: ownerUserId ?? null, updatedAt: new Date() })
      .where(
        and(
          eq(company.distributorId, distributorId),
          inArray(company.id, companyIds),
        ),
      )
      .returning({ id: company.id });
    return changed.length;
  },

  // ───────────────────────── Manager: overview, team, settings ─────────────

  /**
   * Lead funnel + team/per-rep performance for the manager dashboard and the
   * Team activity module. Team activity can narrow it to one rep and/or to
   * activity on prospects vs past customers; "Today" and the daily series use
   * the manager's local days (`tz`). With no filters the funnel is unchanged.
   */
  async getManagerOverview(
    ctx: AuthContext,
    period: "today" | "week" | "month",
    filters: { repId?: string; type?: "prospect" | "customer" } = {},
    tz = "UTC",
  ) {
    const distributorId = requireManager(ctx);
    const db = getDb();
    const workingDays = { today: 1, week: 5, month: 22 }[period];
    const since =
      period === "today"
        ? startOfLocalDay(localDay(new Date(), tz), tz)
        : new Date(Date.now() - (period === "week" ? 7 : 30) * 86_400_000);

    const [allCompanies, allActs, allReps] = await Promise.all([
      db
        .select({
          id: company.id,
          ownerUserId: company.ownerUserId,
          lifecycleState: company.lifecycleState,
          hasDm: hasDecisionMakerSql,
          won: hasWonOpportunitySql,
        })
        .from(company)
        .where(eq(company.distributorId, distributorId)),
      db
        .select({
          companyId: interaction.companyId,
          repUserId: interaction.repUserId,
          outcome: interaction.outcome,
          createdAt: interaction.createdAt,
        })
        .from(interaction)
        .where(eq(interaction.distributorId, distributorId)),
      this.listReps(ctx),
    ]);

    // Type filter: past customers vs everything else (prospects, incl. those
    // with an open opportunity). Rep filter: that rep's activity & companies.
    const companies = filters.type
      ? allCompanies.filter((c) => (c.lifecycleState === "customer") === (filters.type === "customer"))
      : allCompanies;
    const inType = new Set(companies.map((c) => c.id));
    const acts = allActs.filter(
      (a) => (!filters.type || inType.has(a.companyId)) && (!filters.repId || a.repUserId === filters.repId),
    );
    const reps = filters.repId ? allReps.filter((r) => r.id === filters.repId) : allReps;

    const isAttempt = isAttemptOutcome;
    const isContact = (o: string) => ["gatekeeper", "decision_maker"].includes(o);

    // Daily attempts, last 14 local days: total attempts and unique companies.
    const fortnight = lastLocalDays(14, tz);
    const recentAttempts = acts
      .filter((a) => isAttempt(a.outcome))
      .map((a) => ({ ...a, day: localDay(a.createdAt, tz) }))
      .filter((a) => fortnight.includes(a.day));
    const daily = {
      days: fortnight.map((date) => {
        const d = recentAttempts.filter((a) => a.day === date);
        return { date, attempts: d.length, companies: new Set(d.map((a) => a.companyId)).size };
      }),
      totals: { attempts: recentAttempts.length, companies: new Set(recentAttempts.map((a) => a.companyId)).size },
    };

    const byCompany = new Map<string, typeof acts>();
    for (const a of acts) {
      const arr = byCompany.get(a.companyId) ?? [];
      arr.push(a);
      byCompany.set(a.companyId, arr);
    }

    const pool = companies.filter((c) => c.lifecycleState !== "customer");
    const poolTotal = pool.length;
    const unassigned = pool.filter((c) => !c.ownerUserId).length;
    const attempted = pool.filter((c) =>
      (byCompany.get(c.id) ?? []).some((a) => isAttempt(a.outcome)),
    ).length;
    const contacted = pool.filter((c) =>
      (byCompany.get(c.id) ?? []).some((a) => isContact(a.outcome)),
    ).length;
    const opportunities = pool.filter((c) => c.lifecycleState === "opp").length;
    const decisionMakers = pool.filter((c) => c.hasDm).length;

    const periodActs = acts.filter((a) => a.createdAt >= since);
    const perRep = reps.map((r) => {
      const ra = periodActs.filter((a) => a.repUserId === r.id);
      const mine = companies.filter((c) => c.ownerUserId === r.id);
      const attempts = ra.filter((a) => isAttempt(a.outcome)).length;
      const dm = ra.filter((a) => a.outcome === "decision_maker").length;
      const opp = mine.filter((c) => c.lifecycleState === "opp").length;
      const pdm = mine.filter((c) => c.hasDm).length;
      const won = mine.filter((c) => c.won).length;
      const target = r.dailyTarget ?? 0;
      const denom = target * workingDays;
      return {
        id: r.id,
        email: r.email,
        target,
        goal: target * workingDays,
        attempts,
        pdm,
        dm,
        opportunities: opp,
        won,
        attainment: denom ? Math.round((attempts / denom) * 100) : null,
        oppYield: dm ? Math.round((opp / dm) * 100) : null,
      };
    });
    const team = {
      target: perRep.reduce((t, r) => t + r.target, 0),
      attempts: perRep.reduce((t, r) => t + r.attempts, 0),
      pdm: perRep.reduce((t, r) => t + r.pdm, 0),
      dm: perRep.reduce((t, r) => t + r.dm, 0),
      opportunities: perRep.reduce((t, r) => t + r.opportunities, 0),
      won: perRep.reduce((t, r) => t + r.won, 0),
    };
    const teamDenom = team.target * workingDays;

    return {
      funnel: {
        poolTotal,
        assigned: poolTotal - unassigned,
        unassigned,
        attempted,
        contacted,
        decisionMakers,
        opportunities,
      },
      perRep,
      daily,
      team: {
        ...team,
        attainment: teamDenom ? Math.round((team.attempts / teamDenom) * 100) : null,
        oppYield: team.dm ? Math.round((team.opportunities / team.dm) * 100) : null,
      },
      period,
      workingDays,
    };
  },

  /**
   * Prospects module: the lead-breakdown funnel, narrowed by optional filters.
   * `ownerUserId` "none" means unassigned; `priority` uses the same bands as the
   * Companies table (hi ≥ 4.0, mid 3.0–3.9, lo < 3.0 or unscored). Also returns
   * the distributor's industries and reps to populate the filter controls.
   */
  async getProspectFunnel(
    ctx: AuthContext,
    filters: ProspectFilters,
    tz = "UTC", // daily chart buckets by calendar day in this zone
  ) {
    const distributorId = requireManager(ctx);
    const db = getDb();

    // No lifecycle condition here: customers are fetched too so converted
    // prospects can be counted; the funnel itself uses only non-customers.
    const conds = prospectFilterConds(distributorId, filters);

    const attemptedSql = sql<boolean>`exists (select 1 from "interaction" where "interaction"."company_id" = ${COMPANY_ID} and "interaction"."outcome" in (${ATTEMPT_OUTCOMES_SQL}))`;
    const contactedSql = sql<boolean>`exists (select 1 from "interaction" where "interaction"."company_id" = ${COMPANY_ID} and "interaction"."outcome" in ('gatekeeper','decision_maker'))`;

    // Last 7 local days, today included.
    const week = lastLocalDays(7, tz);
    const since7 = sinceForLastDays(7);
    const [allRows, industries, reps, programs, weekAttempts] = await Promise.all([
      db
        .select({
          ownerUserId: company.ownerUserId,
          lifecycleState: company.lifecycleState,
          convertedAt: company.convertedAt,
          hasOpp: sql<boolean>`exists (select 1 from "opportunity" where "opportunity"."company_id" = ${COMPANY_ID})`,
          hasDm: hasDecisionMakerSql,
          attempted: attemptedSql,
          contacted: contactedSql,
          lastActivityAt: sql<string | null>`(select max("interaction"."created_at") from "interaction" where "interaction"."company_id" = ${COMPANY_ID})`,
        })
        .from(company)
        .where(and(...conds)),
      db
        .selectDistinct({ industry: company.industryPrimary })
        .from(company)
        .where(and(eq(company.distributorId, distributorId), isNotNull(company.industryPrimary)))
        .orderBy(company.industryPrimary),
      this.listReps(ctx),
      // Programs that actually sourced companies for this distributor.
      db
        .selectDistinct({ id: manufacturerProgram.id, name: manufacturerProgram.name })
        .from(company)
        .innerJoin(manufacturerProgram, eq(manufacturerProgram.id, company.sourceProgramId))
        .where(eq(company.distributorId, distributorId))
        .orderBy(manufacturerProgram.name),
      // Attempts this week on prospects matching the filters.
      db
        .select({ companyId: interaction.companyId, createdAt: interaction.createdAt })
        .from(interaction)
        .innerJoin(company, eq(company.id, interaction.companyId))
        .where(
          and(
            ...conds,
            sql`${company.lifecycleState} <> 'customer'`,
            gte(interaction.createdAt, since7),
            inArray(interaction.outcome, [...ATTEMPT_OUTCOMES]),
          ),
        ),
    ]);

    // Per day: total attempts, and unique companies attempted that day.
    const inWeek = weekAttempts
      .map((a) => ({ ...a, day: localDay(a.createdAt, tz) }))
      .filter((a) => week.includes(a.day));
    const dailyAttempts = week.map((date) => {
      const today = inWeek.filter((a) => a.day === date);
      return { date, attempts: today.length, companies: new Set(today.map((a) => a.companyId)).size };
    });
    const weekTotals = { attempts: inWeek.length, companies: new Set(inWeek.map((a) => a.companyId)).size };

    const rows = allRows.filter((c) => c.lifecycleState !== "customer");
    const converted = allRows.filter((c) => c.convertedAt != null).length;
    const poolTotal = rows.length;
    const unassigned = rows.filter((c) => !c.ownerUserId).length;
    return {
      funnel: {
        poolTotal,
        assigned: poolTotal - unassigned,
        unassigned,
        attempted: rows.filter((c) => c.attempted).length,
        contacted: rows.filter((c) => c.contacted).length,
        decisionMakers: rows.filter((c) => c.hasDm).length,
        opportunities: rows.filter((c) => c.lifecycleState === "opp").length,
      },
      // Recency of any logged activity: active < 60 days, inactive ≥ 60 days,
      // never = no interaction on the company at all.
      activityStatus: (() => {
        const cutoff = Date.now() - 60 * 86_400_000;
        let active = 0, inactive = 0, never = 0;
        for (const c of rows) {
          if (!c.lastActivityAt) never++;
          else if (new Date(c.lastActivityAt).getTime() >= cutoff) active++;
          else inactive++;
        }
        return { active, inactive, never };
      })(),
      // Share-of-base figures for the circle charts. The first three are out of
      // current prospects; "converted" is out of everyone who entered as a
      // prospect (current prospects + those since converted to customers).
      rates: {
        decisionMakers: { n: rows.filter((c) => c.hasDm).length, of: poolTotal },
        neverContacted: { n: rows.filter((c) => !c.lastActivityAt).length, of: poolTotal },
        withOpportunity: { n: rows.filter((c) => c.hasOpp).length, of: poolTotal },
        converted: { n: converted, of: poolTotal + converted },
      },
      industries: industries.map((i) => i.industry!).filter(Boolean),
      reps: reps.map((r) => ({ id: r.id, email: r.email })),
      programs,
      dailyAttempts,
      weekTotals,
    };
  },

  /** Options for the module filter bars: industries and active reps. */
  async getFilterOptions(ctx: AuthContext) {
    const distributorId = requireManager(ctx);
    const db = getDb();
    const [industries, reps] = await Promise.all([
      db
        .selectDistinct({ industry: company.industryPrimary })
        .from(company)
        .where(and(eq(company.distributorId, distributorId), isNotNull(company.industryPrimary)))
        .orderBy(company.industryPrimary),
      this.listReps(ctx),
    ]);
    return {
      industries: industries.map((i) => i.industry!).filter(Boolean),
      reps: reps.map((r) => ({ id: r.id, email: r.email })),
    };
  },

  /**
   * Open opportunities for a manager module list, one page at a time: on
   * prospect companies (Prospects module) or customers (Customers module),
   * narrowed by the module's filters and sorted by company, amount or opened.
   */
  async listModuleOpenOpportunities(
    ctx: AuthContext,
    scope: "prospects" | "customers",
    filters: ProspectFilters,
    page: number,
    sort: { by: "company" | "amount" | "opened"; dir: "asc" | "desc" } = { by: "opened", dir: "desc" },
    pageSize = 25,
  ) {
    const distributorId = requireManager(ctx);
    const db = getDb();
    const where = and(
      ...prospectFilterConds(distributorId, filters),
      scope === "customers"
        ? eq(company.lifecycleState, "customer")
        : sql`${company.lifecycleState} <> 'customer'`,
      eq(opportunity.distributorId, distributorId),
      eq(opportunity.status, "open"),
    );
    const [{ total }] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(opportunity)
      .innerJoin(company, eq(company.id, opportunity.companyId))
      .where(where);
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    page = Math.min(Math.max(1, page), pageCount); // clamp a stale/out-of-range page
    const rows = await db
        .select({
          id: opportunity.id,
          name: opportunity.name,
          amount: opportunity.amount,
          createdAt: opportunity.createdAt,
          companyId: company.id,
          companyName: company.name,
          ownerEmail: user.email,
        })
        .from(opportunity)
        .innerJoin(company, eq(company.id, opportunity.companyId))
        .leftJoin(user, eq(user.id, opportunity.ownerUserId))
        .where(where)
        .orderBy(
          // Blank amounts always sort last; id breaks ties so pages are stable.
          sort.by === "company"
            ? sql`lower(${company.name}) ${sql.raw(sort.dir)}`
            : sort.by === "amount"
              ? sql`${opportunity.amount} ${sql.raw(sort.dir)} nulls last`
              : sql`${opportunity.createdAt} ${sql.raw(sort.dir)}`,
          opportunity.id,
        )
        .limit(pageSize)
        .offset((page - 1) * pageSize);
    return {
      rows: rows.map((r) => ({ ...r, amount: r.amount == null ? null : Number(r.amount) })),
      total,
      page,
      pageSize,
      pageCount,
    };
  },

  /**
   * Data for the manager dashboard's Customers and Opportunities modules (the
   * Prospects and Team activity modules read getManagerOverview). One pass over
   * the distributor's opportunities, customers and the last 14 days of activity.
   */
  async getManagerDashboardData(
    ctx: AuthContext,
    customerFilters: ProspectFilters = {},
    tz = "UTC",
    // Opportunities-module filters: past customers vs prospects, and the
    // opportunity's owner ("none" = unassigned).
    oppFilters: { type?: "customer" | "prospect"; ownerUserId?: string } = {},
    // Window for the "in range" headline numbers (Customers + Opportunities).
    range: ReportRange = DEFAULT_RANGE,
  ) {
    const distributorId = requireManager(ctx);
    const db = getDb();
    // Team activity daily chart: last 14 calendar days in the manager's zone.
    const fortnight = lastLocalDays(14, tz);
    const since14 = sinceForLastDays(14);

    const bounds = rangeBounds(range, tz);
    const inRange = (t: Date) => t >= bounds.start && t < bounds.end;
    // Activity is fetched back far enough for both the range and the 7-day chart.
    const actsSince = new Date(Math.min(bounds.start.getTime(), sinceForLastDays(7).getTime()));
    const [opps, customers, recentActs, reps, actsRecent] = await Promise.all([
      db
        .select({
          id: opportunity.id,
          name: opportunity.name,
          amount: opportunity.amount,
          status: opportunity.status,
          closeDate: opportunity.closeDate,
          createdAt: opportunity.createdAt,
          ownerUserId: opportunity.ownerUserId,
          companyId: opportunity.companyId,
          companyName: company.name,
          lifecycleState: company.lifecycleState,
          convertedAt: company.convertedAt,
        })
        .from(opportunity)
        .innerJoin(company, eq(company.id, opportunity.companyId))
        .where(eq(opportunity.distributorId, distributorId))
        .orderBy(desc(opportunity.createdAt)),
      db
        .select({
          id: company.id,
          name: company.name,
          city: company.city,
          ownerUserId: company.ownerUserId,
          lastTouchDate: company.lastTouchDate,
          touchIntervalDays: company.touchIntervalDays,
          lifecycleState: company.lifecycleState,
          won: hasWonOpportunitySql,
        })
        .from(company)
        .where(
          and(
            // Customers-module filters (industry / sales rep) narrow every
            // customer figure below; opportunities & activity are unaffected.
            ...prospectFilterConds(distributorId, customerFilters),
            or(eq(company.lifecycleState, "customer"), hasWonOpportunitySql),
          ),
        )
        .orderBy(company.name),
      db
        .select({ outcome: interaction.outcome, createdAt: interaction.createdAt })
        .from(interaction)
        .where(and(eq(interaction.distributorId, distributorId), gte(interaction.createdAt, since14))),
      this.listReps(ctx),
      // Logged activity for the range / 7-day chart (narrowed to customers below).
      db
        .select({ companyId: interaction.companyId, createdAt: interaction.createdAt })
        .from(interaction)
        .where(and(eq(interaction.distributorId, distributorId), gte(interaction.createdAt, actsSince))),
    ]);

    const repEmail = new Map(reps.map((r) => [r.id, r.email]));

    // Opportunities
    // Type: a past-customer opportunity is one opened while the company was
    // already a customer; everything else (incl. the deal that converted a
    // prospect) is a prospect opportunity.
    const oppRows = opps
      .map(({ lifecycleState, convertedAt, ...o }) => ({
        ...o,
        type: (lifecycleState === "customer" && (!convertedAt || o.createdAt >= convertedAt)
          ? "customer"
          : "prospect") as "customer" | "prospect",
        amount: o.amount == null ? null : Number(o.amount),
        ownerEmail: o.ownerUserId ? repEmail.get(o.ownerUserId) ?? null : null,
      }))
      .filter((o) => !oppFilters.type || o.type === oppFilters.type)
      .filter((o) =>
        !oppFilters.ownerUserId
          ? true
          : oppFilters.ownerUserId === "none"
            ? !o.ownerUserId
            : o.ownerUserId === oppFilters.ownerUserId,
      );
    const open = oppRows.filter((o) => o.status === "open");
    const closed = oppRows
      .filter((o) => o.status !== "open")
      .sort((a, b) => (b.closeDate ?? "").localeCompare(a.closeDate ?? ""));
    const won = closed.filter((o) => o.status === "won");
    const lost = closed.filter((o) => o.status === "lost");

    // First won date per (filtered) customer → "new customers" by month.
    const customerIdSet = new Set(customers.map((c) => c.id));
    const firstWon = new Map<string, string>();
    for (const o of won) {
      if (!o.closeDate || !customerIdSet.has(o.companyId)) continue;
      const prev = firstWon.get(o.companyId);
      if (!prev || o.closeDate < prev) firstWon.set(o.companyId, o.closeDate);
    }
    const months: { key: string; label: string; n: number }[] = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      months.push({
        key: d.toISOString().slice(0, 7),
        label: d.toLocaleString("en-US", { month: "short", timeZone: "UTC" }),
        n: 0,
      });
    }
    for (const date of firstWon.values()) {
      const m = months.find((x) => x.key === date.slice(0, 7));
      if (m) m.n++;
    }

    // Customers metrics.
    // In cadence: last touch within the customer's check-in interval — the
    // complement of the rep app's "check-in due" list (listFollowUps). Only
    // customers with an interval have a cadence.
    const todayStr = new Date().toISOString().slice(0, 10);
    const withCadence = customers.filter((c) => c.touchIntervalDays != null);
    const inCadence = withCadence.filter(
      (c) => c.lastTouchDate != null && addDaysFromISO(c.lastTouchDate, c.touchIntervalDays as number) > todayStr,
    ).length;
    // Customers with an opportunity created in the range (any status).
    const newOppCustomersInRange = new Set(
      opps.filter((o) => customerIdSet.has(o.companyId) && inRange(o.createdAt)).map((o) => o.companyId),
    ).size;
    // Logged activity on (filtered) customers in the range: how many were
    // contacted at all, and how many activities were logged in total.
    const customerActs = actsRecent.filter((a) => customerIdSet.has(a.companyId));
    const customerActsInRange = customerActs.filter((a) => inRange(a.createdAt));
    const contactedInRange = new Set(customerActsInRange.map((a) => a.companyId)).size;
    const activityInRange = customerActsInRange.length;
    // Customers 7-day chart: activities per local day, and unique customers
    // contacted that day (any logged activity, like the figures above).
    const week = lastLocalDays(7, tz);
    // Per local day over the last 7: activities logged, and unique companies.
    const weekSeries = (acts: { companyId: string; createdAt: Date }[]) => {
      const inWeek = acts
        .map((a) => ({ ...a, day: localDay(a.createdAt, tz) }))
        .filter((a) => week.includes(a.day));
      return {
        days: week.map((date) => {
          const day = inWeek.filter((a) => a.day === date);
          return { date, attempts: day.length, companies: new Set(day.map((a) => a.companyId)).size };
        }),
        totals: { attempts: inWeek.length, companies: new Set(inWeek.map((a) => a.companyId)).size },
      };
    };
    const customerWeek = weekSeries(customerActs);
    const dailyActivity = customerWeek.days;
    const weekActivity = customerWeek.totals;
    // Opportunities 7-day chart: activity on companies that currently have an
    // open opportunity (matching the Opportunities filters).
    const openCompanyIds = new Set(open.map((o) => o.companyId));
    const openOppWeek = weekSeries(actsRecent.filter((a) => openCompanyIds.has(a.companyId)));

    // Team activity: attempts per day for the last 14 days.
    const isAttempt = isAttemptOutcome;
    const days = fortnight.map((date) => ({ date, attempts: 0 }));
    for (const a of recentActs) {
      if (!isAttempt(a.outcome)) continue;
      const d = days.find((x) => x.date === localDay(a.createdAt, tz));
      if (d) d.attempts++;
    }

    return {
      opportunities: {
        open,
        closed,
        openCount: open.length,
        openAmount: open.reduce((t, o) => t + (o.amount ?? 0), 0),
        wonCount: won.length,
        wonAmount: won.reduce((t, o) => t + (o.amount ?? 0), 0),
        lostCount: lost.length,
        // Closed in the range (by close date, a local calendar day).
        ...(() => {
          const recent = (list: typeof won) =>
            list.filter((o) => o.closeDate != null && o.closeDate >= bounds.fromDay && o.closeDate < bounds.toDay);
          const wonIn = recent(won);
          return {
            wonCountInRange: wonIn.length,
            wonAmountInRange: wonIn.reduce((t, o) => t + (o.amount ?? 0), 0),
            lostCountInRange: recent(lost).length,
            // Opportunities created in the range (any status), after filters.
            newCountInRange: oppRows.filter((o) => inRange(o.createdAt)).length,
          };
        })(),
        weekActivity: openOppWeek,
        winRate: won.length + lost.length ? Math.round((won.length / (won.length + lost.length)) * 100) : null,
      },
      range: { key: range, label: bounds.label },
      customers: {
        rows: customers.map((c) => ({
          ...c,
          ownerEmail: c.ownerUserId ? repEmail.get(c.ownerUserId) ?? null : null,
          firstWonDate: firstWon.get(c.id) ?? null,
        })),
        total: customers.length,
        wonThroughProgram: customers.filter((c) => c.won).length,
        newByMonth: months,
        withCadence: withCadence.length,
        inCadence,
        pastCadence: withCadence.length - inCadence,
        noCadence: customers.length - withCadence.length,
        newOppCustomersInRange,
        contactedInRange,
        activityInRange,
        dailyActivity,
        weekActivity,
      },
      activity: { days },
    };
  },

  /**
   * The manager overview plus, when requested, a prior-period comparison of the
   * two time-bounded activity metrics (attempts and DM conversations) — used by
   * the manager summary email. The snapshot metrics (opportunities, quoted,
   * DMs identified) are current-state counts, so they carry no period trend.
   */
  async getManagerSummary(
    ctx: AuthContext,
    period: "today" | "week" | "month",
    compareTrend: boolean,
  ) {
    const overview = await this.getManagerOverview(ctx, period);
    if (!compareTrend) return { ...overview, trend: null };

    const distributorId = requireManager(ctx);
    const db = getDb();
    const windowDays = period === "today" ? 1 : period === "week" ? 7 : 30;
    const now = Date.now();
    const curStart = new Date(now - windowDays * 86_400_000);
    const prevStart = new Date(now - 2 * windowDays * 86_400_000);
    const prevActs = await db
      .select({ outcome: interaction.outcome })
      .from(interaction)
      .where(
        and(
          eq(interaction.distributorId, distributorId),
          gte(interaction.createdAt, prevStart),
          lt(interaction.createdAt, curStart),
        ),
      );
    const isAttempt = isAttemptOutcome;
    const trend = {
      prevAttempts: prevActs.filter((a) => isAttempt(a.outcome)).length,
      prevDm: prevActs.filter((a) => a.outcome === "decision_maker").length,
    };
    return { ...overview, trend };
  },

  /**
   * System/scheduled-job read (no AuthContext): active distributors, their
   * summary settings, and their active managers — for the manager summary
   * email. Like listDailyEmailRoster, deliberately cross-tenant for the cron.
   */
  async listManagerSummaryRoster() {
    const db = getDb();
    const [dists, managers] = await Promise.all([
      db
        .select({
          id: distributor.id,
          slug: distributor.slug,
          name: distributor.name,
          primaryColor: distributor.primaryColor,
          settings: distributor.settings,
        })
        .from(distributor)
        .where(eq(distributor.status, "active")),
      db
        .select({ id: user.id, email: user.email, distributorId: user.distributorId })
        .from(user)
        .where(and(eq(user.role, "manager"), eq(user.status, "active"))),
    ]);
    return dists.map((ds) => ({
      ...ds,
      managers: managers.filter((m) => m.distributorId === ds.id),
    }));
  },

  /** Reps (any status) with company counts and last-active timestamp. */
  async listTeam(ctx: AuthContext) {
    const distributorId = requireManager(ctx);
    const db = getDb();
    const [reps, counts, last] = await Promise.all([
      db
        .select({
          id: user.id,
          email: user.email,
          dailyTarget: user.dailyTarget,
          status: user.status,
          dailyEmailEnabled: user.dailyEmailEnabled,
        })
        .from(user)
        .where(and(eq(user.distributorId, distributorId), eq(user.role, "rep")))
        .orderBy(user.email),
      db
        .select({ ownerUserId: company.ownerUserId, n: sql<number>`count(*)::int` })
        .from(company)
        .where(eq(company.distributorId, distributorId))
        .groupBy(company.ownerUserId),
      db
        .select({
          repUserId: interaction.repUserId,
          last: sql<string>`max(${interaction.createdAt})`,
        })
        .from(interaction)
        .where(eq(interaction.distributorId, distributorId))
        .groupBy(interaction.repUserId),
    ]);
    const countMap = new Map(counts.map((c) => [c.ownerUserId, c.n]));
    const lastMap = new Map(last.map((l) => [l.repUserId, l.last]));
    return reps.map((r) => ({
      ...r,
      companyCount: countMap.get(r.id) ?? 0,
      lastActive: lastMap.get(r.id) ?? null,
    }));
  },

  async updateRep(
    ctx: AuthContext,
    repId: string,
    patch: { dailyTarget?: number; status?: "active" | "paused" | "disabled"; dailyEmailEnabled?: boolean },
  ) {
    const distributorId = requireManager(ctx);
    const db = getDb();
    const set: Partial<typeof user.$inferInsert> = { updatedAt: new Date() };
    if (patch.dailyTarget !== undefined) set.dailyTarget = patch.dailyTarget;
    if (patch.status !== undefined) set.status = patch.status;
    if (patch.dailyEmailEnabled !== undefined) set.dailyEmailEnabled = patch.dailyEmailEnabled;
    const res = await db
      .update(user)
      .set(set)
      .where(and(eq(user.id, repId), eq(user.distributorId, distributorId), eq(user.role, "rep")))
      .returning({ id: user.id });
    if (!res[0]) throw new NotFoundError("Rep not found");
  },

  async createRep(ctx: AuthContext, input: { email: string; dailyTarget: number }) {
    const distributorId = requireManager(ctx);
    const db = getDb();
    await db.insert(user).values({
      email: input.email.trim().toLowerCase(),
      role: "rep",
      distributorId,
      dailyTarget: input.dailyTarget,
      status: "active",
    });
  },

  async revokeRepSessions(ctx: AuthContext, repId: string) {
    const distributorId = requireManager(ctx);
    const db = getDb();
    const [r] = await db
      .select({ id: user.id })
      .from(user)
      .where(and(eq(user.id, repId), eq(user.distributorId, distributorId)))
      .limit(1);
    if (!r) throw new NotFoundError("Rep not found");
    await db
      .update(session)
      .set({ revokedAt: new Date() })
      .where(and(eq(session.userId, repId), isNull(session.revokedAt)));
  },

  /** Move every company owned by one rep to another rep (or unassign). */
  async reassignCompanies(ctx: AuthContext, fromRepId: string, toRepId: string | null) {
    const distributorId = requireManager(ctx);
    const db = getDb();
    if (toRepId) {
      const [t] = await db
        .select({ id: user.id })
        .from(user)
        .where(and(eq(user.id, toRepId), eq(user.distributorId, distributorId), eq(user.role, "rep")))
        .limit(1);
      if (!t) throw new ForbiddenError("Target is not a rep in your distributor");
    }
    const res = await db
      .update(company)
      .set({ ownerUserId: toRepId ?? null, updatedAt: new Date() })
      .where(and(eq(company.distributorId, distributorId), eq(company.ownerUserId, fromRepId)))
      .returning({ id: company.id });
    return res.length;
  },

  /** Full manager settings (merged over defaults). */
  async getSettings(ctx: AuthContext): Promise<ManagerSettings> {
    const distributorId = requireManager(ctx);
    const db = getDb();
    const [d] = await db
      .select({ settings: distributor.settings })
      .from(distributor)
      .where(eq(distributor.id, distributorId))
      .limit(1);
    return mergeSettings(d?.settings);
  },

  /**
   * Save the whole settings section at once: update existing reps, create new
   * ones, and write the distributor-level settings. Returns the fresh team and
   * settings so the client can reset its baseline.
   */
  async saveManagerSettings(
    ctx: AuthContext,
    payload: {
      reps: { id: string; dailyTarget: number; status: "active" | "paused" | "disabled"; dailyEmailEnabled: boolean }[];
      newReps: { email: string; dailyTarget: number }[];
      settings: ManagerSettings;
    },
  ) {
    const distributorId = requireManager(ctx);
    const db = getDb();

    for (const r of payload.reps) {
      await db
        .update(user)
        .set({
          dailyTarget: r.dailyTarget,
          status: r.status,
          dailyEmailEnabled: r.dailyEmailEnabled,
          updatedAt: new Date(),
        })
        .where(and(eq(user.id, r.id), eq(user.distributorId, distributorId), eq(user.role, "rep")));
    }

    const newReps: { userId: string; email: string; name: string | null }[] = [];
    for (const nr of payload.newReps) {
      const email = nr.email.trim().toLowerCase();
      if (!email.includes("@")) continue;
      const [ins] = await db
        .insert(user)
        .values({ email, role: "rep", distributorId, dailyTarget: nr.dailyTarget, status: "active" })
        .onConflictDoNothing()
        .returning({ id: user.id });
      if (ins) newReps.push({ userId: ins.id, email, name: null });
    }

    await db
      .update(distributor)
      .set({ settings: mergeSettings(payload.settings), updatedAt: new Date() })
      .where(eq(distributor.id, distributorId));

    const [d] = await db.select({ name: distributor.name, slug: distributor.slug }).from(distributor).where(eq(distributor.id, distributorId)).limit(1);
    return { team: await this.listTeam(ctx), settings: await this.getSettings(ctx), newReps, distributor: d };
  },
};
