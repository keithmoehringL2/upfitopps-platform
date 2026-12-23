"use server";

// Piece 19 server actions: the run dashboard (EX-1), the review panel (RV-1..4),
// and the export + audit surfaces (EX-3/4/5, AU-1). All L2-gated, all against the
// prep DB, except the EX-5 existing-companies check which reads the platform DB.
// Nothing here runs the pipeline; resolving a review item records a decision and
// updates state (re-running the affected companies is the worker's job).

import { and, asc, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";

import { getAuthContext, getCurrentUser } from "@/lib/auth/dal";
import { getDb } from "@/lib/db/client";
import { getPrepDb } from "@/lib/db/prep-client";
import { company } from "@/lib/db/schema";
import {
  prepCompanies,
  prepCompanyLinks,
  prepContacts,
  prepExportBatches,
  prepExportRows,
  prepIndustries,
  prepJobTimings,
  prepReviewItems,
  prepRuns,
  prepSearchLog,
  prepSourceRecords,
  prepDecisions,
} from "@/lib/db/prep-schema";
import { listIndustriesAction } from "@/lib/prep/actions";
import { CLIENT_COMPANY_COLUMNS, COMPANY_COLUMNS, CONTACT_COLUMNS, type ExportVariant, companyToRow, contactToRow, toCsv } from "@/lib/prep/of-columns";
import { companyWebsite } from "@/lib/prep/company-website";
import { stripPoBox } from "@/lib/prep/po-box";
import { addrKey } from "@/lib/match/suggest";
import { parseAddressType, type AddressType } from "@/lib/address-type";

async function requireL2(): Promise<boolean> {
  const ctx = await getAuthContext();
  return !!ctx && ctx.role === "l2_admin";
}

export interface RunSummary {
  id: string;
  name: string | null;
  tool: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** Runs for a distributor (newest first), or all recent runs when none given. */
export async function listRunsAction(distributorId?: string, tool?: string): Promise<RunSummary[]> {
  if (!(await requireL2())) return [];
  const prep = getPrepDb();
  const conds = [
    distributorId ? eq(prepRuns.distributorId, distributorId) : undefined,
    tool ? eq(prepRuns.tool, tool as "client" | "vio" | "merge" | "local_search") : undefined,
  ].filter(Boolean);
  const rows = await prep
    .select({
      id: prepRuns.id, name: prepRuns.name, tool: prepRuns.tool, status: prepRuns.status,
      startedAt: prepRuns.startedAt, finishedAt: prepRuns.finishedAt,
    })
    .from(prepRuns)
    .where(conds.length ? and(...conds) : sql`true`)
    .orderBy(desc(prepRuns.updatedAt))
    .limit(50);
  return rows.map((r) => ({
    id: r.id, name: r.name ?? null, tool: r.tool, status: r.status,
    startedAt: r.startedAt ? r.startedAt.toISOString() : null,
    finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
  }));
}

export interface RunPageRow extends RunSummary {
  distributorId: string;
}

/** One run's current summary (e.g. to refresh its status after a review decision). */
export async function getRunSummaryAction(runId: string): Promise<RunPageRow | null> {
  if (!(await requireL2())) return null;
  const r = (await getPrepDb()
    .select({
      id: prepRuns.id, name: prepRuns.name, tool: prepRuns.tool, status: prepRuns.status,
      distributorId: prepRuns.distributorId, startedAt: prepRuns.startedAt, finishedAt: prepRuns.finishedAt,
    })
    .from(prepRuns).where(eq(prepRuns.id, runId)).limit(1))[0];
  if (!r) return null;
  return {
    id: r.id, name: r.name ?? null, tool: r.tool, status: r.status, distributorId: r.distributorId,
    startedAt: r.startedAt ? r.startedAt.toISOString() : null,
    finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
  };
}

/** One page of runs (newest first) for the runs table, with the total count. */
export async function listRunsPageAction(input: {
  distributorId?: string;
  tool?: string;
  page: number; // 0-based
  pageSize: number;
}): Promise<{ runs: RunPageRow[]; total: number }> {
  if (!(await requireL2())) return { runs: [], total: 0 };
  const prep = getPrepDb();
  const conds = [
    input.distributorId ? eq(prepRuns.distributorId, input.distributorId) : undefined,
    input.tool ? eq(prepRuns.tool, input.tool as "client" | "vio" | "merge" | "local_search") : undefined,
  ].filter(Boolean);
  const where = conds.length ? and(...conds) : sql`true`;
  const size = Math.min(Math.max(1, Math.floor(input.pageSize) || 10), 100);
  const page = Math.max(0, Math.floor(input.page) || 0);
  const [rows, [{ n }]] = await Promise.all([
    prep
      .select({
        id: prepRuns.id, name: prepRuns.name, tool: prepRuns.tool, status: prepRuns.status,
        distributorId: prepRuns.distributorId, startedAt: prepRuns.startedAt, finishedAt: prepRuns.finishedAt,
      })
      .from(prepRuns)
      .where(where)
      .orderBy(desc(prepRuns.createdAt))
      .limit(size)
      .offset(page * size),
    prep.select({ n: sql<number>`count(*)::int` }).from(prepRuns).where(where),
  ]);
  return {
    total: n,
    runs: rows.map((r) => ({
      id: r.id, name: r.name ?? null, tool: r.tool, status: r.status, distributorId: r.distributorId,
      startedAt: r.startedAt ? r.startedAt.toISOString() : null,
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
    })),
  };
}

export interface RunDashboard {
  runId: string;
  distributorId: string;
  status: string;
  stateCounts: Record<string, number>; // pipeline_state → count
  confirmedCount: number; // exportable, no open review
  needsReviewCount: number; // has an open review item (held or flagged)
  reviewOpenByQueue: Record<string, number>;
  sourceRecordCount: number;
  searchRounds: { round: number; searches: number; newPlaceIds: number }[];
  stageTimings: { stage: string; records: number | null; seconds: number | null }[];
  existingPlatformCompanies: number; // EX-5
  staleScan: boolean; // EX-1 placeholder (no cached-scan age wired yet)
}

/** EX-1 dashboard: state counts, open review items, search rounds, stage timings,
 * plus the EX-5 existing-platform-companies count. */
export async function getRunDashboardAction(runId: string): Promise<RunDashboard | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const prep = getPrepDb();
  const run = (await prep.select().from(prepRuns).where(eq(prepRuns.id, runId)).limit(1))[0];
  if (!run) return { error: "run_not_found" };

  const states = await prep
    .select({ st: prepCompanies.pipelineState, n: sql<number>`count(*)::int` })
    .from(prepCompanies)
    .where(eq(prepCompanies.runId, runId))
    .groupBy(prepCompanies.pipelineState);
  const stateCounts: Record<string, number> = {};
  for (const r of states) stateCounts[r.st] = r.n;

  // Confirmed vs needs-review, by REVIEW status (not pipeline_state): any company
  // carrying an open review item needs work; every other company this run produced
  // is confirmed. Keyed off reviews so the split stays correct even after a company
  // has been exported (an exported company can still have an open review item).
  const total = Object.values(stateCounts).reduce((a, b) => a + b, 0);
  const flagged = await flaggedCompanyIds(runId);
  const needsReviewCount = flagged.size;
  const confirmedCount = Math.max(0, total - flagged.size);

  const reviews = await prep
    .select({ q: prepReviewItems.queue, n: sql<number>`count(*)::int` })
    .from(prepReviewItems)
    .where(and(eq(prepReviewItems.runId, runId), eq(prepReviewItems.status, "open")))
    .groupBy(prepReviewItems.queue);
  const reviewOpenByQueue: Record<string, number> = {};
  for (const r of reviews) reviewOpenByQueue[r.q] = r.n;

  const srCount = (await prep
    .select({ n: sql<number>`count(*)::int` })
    .from(prepSourceRecords)
    .where(eq(prepSourceRecords.runId, runId)))[0]?.n ?? 0;

  const rounds = await prep
    .select({
      round: prepSearchLog.round,
      searches: sql<number>`count(*)::int`,
      newPlaceIds: sql<number>`coalesce(sum(${prepSearchLog.newPlaceIds}),0)::int`,
    })
    .from(prepSearchLog)
    .where(eq(prepSearchLog.runId, runId))
    .groupBy(prepSearchLog.round)
    .orderBy(asc(prepSearchLog.round));

  const timings = await prep
    .select({
      stage: prepJobTimings.stage, records: prepJobTimings.recordCount,
      startedAt: prepJobTimings.startedAt, finishedAt: prepJobTimings.finishedAt,
    })
    .from(prepJobTimings)
    .where(eq(prepJobTimings.runId, runId))
    .orderBy(asc(prepJobTimings.startedAt));

  const existing = (await getDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(company)
    .where(eq(company.distributorId, run.distributorId)))[0]?.n ?? 0;

  return {
    runId,
    distributorId: run.distributorId,
    status: run.status,
    stateCounts,
    confirmedCount,
    needsReviewCount,
    reviewOpenByQueue,
    sourceRecordCount: srCount,
    searchRounds: rounds.map((r) => ({ round: r.round ?? 0, searches: r.searches, newPlaceIds: r.newPlaceIds })),
    stageTimings: timings.map((t) => ({
      stage: t.stage,
      records: t.records,
      seconds: t.startedAt && t.finishedAt
        ? Math.round((t.finishedAt.getTime() - t.startedAt.getTime()) / 1000)
        : null,
    })),
    existingPlatformCompanies: existing,
    staleScan: false,
  };
}

export interface ReviewCompany {
  id: string;
  name: string | null;
  website: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip5: string | null;
  phone: string | null;
  email: string | null;
  industry: string | null;
  priority: string | null; // priority_score 1–5, as a string for the form
}
export type ReviewCompanyField = "name" | "website" | "address" | "city" | "state" | "zip5" | "phone" | "email" | "industry" | "priority";

/** A reviewer's priority (1–5) overrides the calculated score. The note keeps
 * the calculated score and its reason so the export's priority_note stays true. */
function priorityUpdate(
  current: { priorityScore: number | null; priorityExplanation: string | null },
  raw: string | undefined,
): { priorityScore: number; priorityExplanation: string } | null {
  const n = Number((raw ?? "").trim());
  if (!Number.isInteger(n) || n < 1 || n > 5 || n === current.priorityScore) return null;
  const prev = current.priorityExplanation ?? "";
  if (prev.startsWith("Set by reviewer")) return { priorityScore: n, priorityExplanation: prev }; // already notes the calculated score
  const calc = current.priorityScore != null ? ` (calculated ${current.priorityScore})` : "";
  return { priorityScore: n, priorityExplanation: `Set by reviewer${calc}.${prev ? " " + prev : ""}` };
}

export interface ReviewContact {
  id: string;
  firstName: string | null;
  lastName: string | null;
  title: string | null;
  email: string | null;
  phone: string | null;
  roleCategory: string | null;
  currentStatus: string | null;
  isSuggestedDecisionMaker: boolean;
}

export interface ReviewItem {
  id: string;
  queue: string;
  payload: unknown;
  companyIds: string[] | null;
  link: string | null; // website to open (new tab) to confirm the record
  company: ReviewCompany | null; // the company this item concerns, editable inline
  contacts: ReviewContact[]; // the company's contacts, reviewed on the same card
}

const QUEUE_LABELS: Record<string, string> = {
  M1: "Match review",
  M2: "List confirmations",
  M3: "VIO entity check",
  M4: "Identity & name",
  M6: "Preview errors",
};

export async function queueLabelsAction(): Promise<Record<string, string>> {
  return QUEUE_LABELS;
}

// M5 was a contact spot-check. Contacts are no longer reviewed on their own, so
// items left open on older runs are ignored everywhere.
const NOT_RETIRED = ne(prepReviewItems.queue, "M5");

/** Keep a reviewed run's status in step with its review queue: a run in review
 * with nothing left open becomes complete, and a complete run that gains an open
 * item (e.g. an unknown industry, found when the panel opens it) goes back
 * to review. The hidden "unknown abbreviations" list doesn't count. Runs that are
 * pending, running, failed or canceled are left alone. */
async function syncRunReviewStatus(runId: string): Promise<void> {
  const prep = getPrepDb();
  const run = (await prep.select({ status: prepRuns.status }).from(prepRuns).where(eq(prepRuns.id, runId)).limit(1))[0];
  if (!run || (run.status !== "review" && run.status !== "complete")) return;
  const open = ((await prep
    .select({ n: sql<number>`count(*)::int` })
    .from(prepReviewItems)
    .where(and(
      eq(prepReviewItems.runId, runId),
      eq(prepReviewItems.status, "open"),
      NOT_RETIRED,
      sql`coalesce(${prepReviewItems.payload}->>'kind', '') <> 'vio_abbreviations'`,
    )))[0]?.n ?? 0) + (await unknownIndustryCompanies(runId)).length;
  const next = open > 0 ? "review" : "complete";
  if (next === run.status) return;
  await prep.update(prepRuns)
    .set({ status: next, finishedAt: next === "complete" ? new Date() : null, updatedAt: new Date() })
    .where(eq(prepRuns.id, runId));
}

/** Is this an industry on L2's list? With no list loaded, any label passes. */
async function industryChecker(): Promise<(label: string | null | undefined) => boolean> {
  const known = new Set((await listIndustriesAction()).map((n) => n.toLowerCase()));
  return (label) => {
    const v = (label ?? "").trim().toLowerCase();
    return Boolean(v) && (known.size === 0 || known.has(v));
  };
}

/** Companies whose industry is blank or not on L2's list. They always count as
 * needing review, whatever was decided on their cards, until someone picks an
 * industry or excludes them. */
async function unknownIndustryCompanies(runId: string) {
  const isKnown = await industryChecker();
  const rows = await getPrepDb()
    .select({ id: prepCompanies.id, distributorId: prepCompanies.distributorId, name: prepCompanies.name, industry: prepCompanies.industry })
    .from(prepCompanies)
    .where(and(eq(prepCompanies.runId, runId), eq(prepCompanies.excludedFromCohort, false), sql`${prepCompanies.pipelineState} <> 'held'`));
  return rows.filter((r) => !isKnown(r.industry));
}

/** Give every company with an unknown industry an open review item, so it shows
 * in the panel. Covers runs made before the worker did this, and cards skipped
 * without an industry. */
async function ensureIndustryItems(runId: string): Promise<number> {
  const prep = getPrepDb();
  const unknown = await unknownIndustryCompanies(runId);
  if (!unknown.length) return 0;
  const open = new Set((await prep
    .select({ ids: prepReviewItems.companyIds })
    .from(prepReviewItems)
    .where(and(
      eq(prepReviewItems.runId, runId), eq(prepReviewItems.status, "open"),
      sql`${prepReviewItems.payload}->>'reason' = 'industry_unknown'`,
    ))).flatMap((r) => (r.ids as string[] | null) ?? []));
  const missing = unknown.filter((c) => !open.has(c.id));
  if (missing.length) {
    await prep.insert(prepReviewItems).values(missing.map((c) => ({
      runId, distributorId: c.distributorId, queue: "M4" as const, companyIds: [c.id],
      payload: { kind: "industry", reason: "industry_unknown", value: c.industry || null, record_name: c.name },
    })));
  }
  return missing.length;
}

/** Run when the panel opens a run: give every company with an unknown industry
 * its review item, and bring the run's status up to date. */
export async function openRunForReviewAction(runId: string): Promise<{ created: number } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const created = await ensureIndustryItems(runId);
  await syncRunReviewStatus(runId);
  return { created };
}

/** List open review items for a run (optionally one queue). */
export async function listReviewItemsAction(runId: string, queue?: string): Promise<ReviewItem[]> {
  if (!(await requireL2())) return [];
  const prep = getPrepDb();
  const where = queue
    ? and(eq(prepReviewItems.runId, runId), eq(prepReviewItems.status, "open"), NOT_RETIRED, eq(prepReviewItems.queue, queue as "M1"))
    : and(eq(prepReviewItems.runId, runId), eq(prepReviewItems.status, "open"), NOT_RETIRED);
  const rows = await prep
    .select({ id: prepReviewItems.id, queue: prepReviewItems.queue, payload: prepReviewItems.payload, companyIds: prepReviewItems.companyIds })
    .from(prepReviewItems)
    .where(where)
    .orderBy(asc(prepReviewItems.queue));

  // For each item resolve (a) the website to open and (b) the company it concerns
  // (so the operator can edit its fields inline). A flagged source record maps to a
  // company via the company links; a match-review item lists its company_ids.
  const srIds = [...new Set(rows.map((r) => (r.payload as { source_record_id?: unknown } | null)?.source_record_id).filter((v): v is string => typeof v === "string"))];
  const srSite = new Map<string, string>();
  const srToCompany = new Map<string, string>();
  if (srIds.length) {
    for (const s of await prep.select({ id: prepSourceRecords.id, website: prepSourceRecords.website, rootDomain: prepSourceRecords.rootDomain }).from(prepSourceRecords).where(inArray(prepSourceRecords.id, srIds))) {
      const url = s.website || (s.rootDomain ? `https://${s.rootDomain}` : "");
      if (url) srSite.set(s.id, url);
    }
    for (const l of await prep.select({ companyId: prepCompanyLinks.companyId, sourceRecordId: prepCompanyLinks.sourceRecordId }).from(prepCompanyLinks).where(inArray(prepCompanyLinks.sourceRecordId, srIds))) {
      if (!srToCompany.has(l.sourceRecordId)) srToCompany.set(l.sourceRecordId, l.companyId);
    }
  }
  const compIds = [...new Set([
    ...rows.flatMap((r) => (r.companyIds as string[] | null) ?? []),
    ...srToCompany.values(),
  ])];
  const compMap = new Map<string, Omit<ReviewCompany, "priority"> & { priorityScore: number | null; website: string | null; rootDomain: string | null }>();
  const contactsByCompany = new Map<string, ReviewContact[]>();
  if (compIds.length) {
    for (const c of await prep
      .select({ id: prepCompanies.id, name: prepCompanies.name, address: prepCompanies.address, city: prepCompanies.city, state: prepCompanies.state, zip5: prepCompanies.zip5, phone: prepCompanies.phone, email: prepCompanies.email, industry: prepCompanies.industry, priorityScore: prepCompanies.priorityScore, website: prepCompanies.website, rootDomain: prepCompanies.rootDomain })
      .from(prepCompanies).where(inArray(prepCompanies.id, compIds))) {
      compMap.set(c.id, c);
    }
    for (const k of await prep
      .select({ id: prepContacts.id, companyId: prepContacts.companyId, firstName: prepContacts.firstName, lastName: prepContacts.lastName, title: prepContacts.title, email: prepContacts.email, phone: prepContacts.phone, roleCategory: prepContacts.roleCategory, currentStatus: prepContacts.currentStatus, isSuggestedDecisionMaker: prepContacts.isSuggestedDecisionMaker })
      .from(prepContacts)
      .where(inArray(prepContacts.companyId, compIds))
      .orderBy(desc(prepContacts.isSuggestedDecisionMaker), asc(prepContacts.lastName))) {
      const cid = k.companyId as string;
      const arr = contactsByCompany.get(cid) ?? [];
      arr.push({ id: k.id, firstName: k.firstName, lastName: k.lastName, title: k.title, email: k.email, phone: k.phone, roleCategory: k.roleCategory, currentStatus: k.currentStatus, isSuggestedDecisionMaker: k.isSuggestedDecisionMaker });
      contactsByCompany.set(cid, arr);
    }
  }

  return rows.map((r) => {
    const sr = (r.payload as { source_record_id?: unknown } | null)?.source_record_id;
    const srId = typeof sr === "string" ? sr : undefined;
    const companyId = (srId && srToCompany.get(srId)) || ((r.companyIds as string[] | null) ?? [])[0] || undefined;
    const c = companyId ? compMap.get(companyId) : undefined;
    const link = (srId && srSite.get(srId)) || (c && (c.website || (c.rootDomain ? `https://${c.rootDomain}` : ""))) || null;
    const company: ReviewCompany | null = c
      ? { id: c.id, name: c.name, website: c.website, address: c.address, city: c.city, state: c.state, zip5: c.zip5, phone: c.phone, email: c.email, industry: c.industry, priority: c.priorityScore != null ? String(c.priorityScore) : null }
      : null;
    const contacts = companyId ? (contactsByCompany.get(companyId) ?? []) : [];
    return { id: r.id, queue: r.queue, payload: r.payload, companyIds: (r.companyIds as string[] | null), link, company, contacts };
  });
}

/** Operator correction (RV): overwrite a company's contact fields from the review
 * panel — e.g. after verifying a blocked site by hand, or settling a site-vs-Google
 * difference. Records a `correction` decision per changed field. */
export async function updateCompanyFieldsAction(
  companyId: string,
  fields: Partial<Record<ReviewCompanyField, string>>,
): Promise<{ ok: true; company: ReviewCompany } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const prep = getPrepDb();
  const me = await getCurrentUser();
  const current = (await prep.select().from(prepCompanies).where(eq(prepCompanies.id, companyId)).limit(1))[0];
  if (!current) return { error: "company_not_found" };

  const allowed: ReviewCompanyField[] = ["name", "website", "address", "city", "state", "zip5", "phone", "email", "industry"];
  const changed: { field: string; value: string }[] = [];
  const update: Record<string, string | number> = {};
  for (const f of allowed) {
    if (f in fields) {
      const v = f === "address" ? stripPoBox(fields[f]) : f === "website" ? companyWebsite(fields[f]) : (fields[f] ?? "").trim();
      if (v !== ((current as Record<string, unknown>)[f] ?? "")) {
        update[f] = v;
        changed.push({ field: f, value: v });
      }
    }
  }
  const pr = "priority" in fields ? priorityUpdate(current, fields.priority) : null;
  if (pr) { Object.assign(update, pr); changed.push({ field: "priority_score", value: String(pr.priorityScore) }); }
  if (!changed.length) {
    return { ok: true, company: { id: current.id, name: current.name, website: current.website, address: current.address, city: current.city, state: current.state, zip5: current.zip5, phone: current.phone, email: current.email, industry: current.industry, priority: current.priorityScore != null ? String(current.priorityScore) : null } };
  }

  await prep.update(prepCompanies).set({ ...update, updatedAt: new Date() }).where(eq(prepCompanies.id, companyId));
  await prep.insert(prepDecisions).values(
    changed.map((c) => ({
      distributorId: current.distributorId,
      type: "correction" as const,
      subjectIds: [companyId],
      field: c.field,
      value: c.value,
      reasonCode: "manual_edit",
      decidedBy: me?.id ?? null,
    })),
  );
  const after = (await prep.select().from(prepCompanies).where(eq(prepCompanies.id, companyId)).limit(1))[0];
  return { ok: true, company: { id: after.id, name: after.name, website: after.website, address: after.address, city: after.city, state: after.state, zip5: after.zip5, phone: after.phone, email: after.email, industry: after.industry, priority: after.priorityScore != null ? String(after.priorityScore) : null } };
}

export interface ReviewContactInput {
  firstName?: string;
  lastName?: string;
  title?: string;
  email?: string;
  phone?: string;
  isSuggestedDecisionMaker?: boolean;
}

function toReviewContact(k: Record<string, unknown>): ReviewContact {
  return {
    id: k.id as string,
    firstName: (k.firstName ?? null) as string | null,
    lastName: (k.lastName ?? null) as string | null,
    title: (k.title ?? null) as string | null,
    email: (k.email ?? null) as string | null,
    phone: (k.phone ?? null) as string | null,
    roleCategory: (k.roleCategory ?? null) as string | null,
    currentStatus: (k.currentStatus ?? null) as string | null,
    isSuggestedDecisionMaker: Boolean(k.isSuggestedDecisionMaker),
  };
}

/** Operator edit of a single contact (name, title, email,
 * phone, decision-maker flag). */
export async function updateContactAction(contactId: string, input: ReviewContactInput): Promise<{ ok: true; contact: ReviewContact } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const prep = getPrepDb();
  const cur = (await prep.select().from(prepContacts).where(eq(prepContacts.id, contactId)).limit(1))[0];
  if (!cur) return { error: "contact_not_found" };
  const set: Record<string, unknown> = {};
  if ("firstName" in input) set.firstName = (input.firstName ?? "").trim() || null;
  if ("lastName" in input) set.lastName = (input.lastName ?? "").trim() || null;
  if ("title" in input) set.title = (input.title ?? "").trim() || null;
  if ("email" in input) set.email = (input.email ?? "").trim() || null;
  if ("phone" in input) set.phone = (input.phone ?? "").trim() || null;
  if ("isSuggestedDecisionMaker" in input) set.isSuggestedDecisionMaker = Boolean(input.isSuggestedDecisionMaker);
  if (Object.keys(set).length) await prep.update(prepContacts).set(set).where(eq(prepContacts.id, contactId));
  const after = (await prep.select().from(prepContacts).where(eq(prepContacts.id, contactId)).limit(1))[0];
  return { ok: true, contact: toReviewContact(after as unknown as Record<string, unknown>) };
}

/** Add a contact to a company from the review panel. */
export async function addContactAction(companyId: string, input: ReviewContactInput): Promise<{ ok: true; contact: ReviewContact } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const prep = getPrepDb();
  const co = (await prep.select({ id: prepCompanies.id }).from(prepCompanies).where(eq(prepCompanies.id, companyId)).limit(1))[0];
  if (!co) return { error: "company_not_found" };
  const [row] = await prep.insert(prepContacts).values({
    companyId,
    firstName: (input.firstName ?? "").trim() || null,
    lastName: (input.lastName ?? "").trim() || null,
    title: (input.title ?? "").trim() || null,
    email: (input.email ?? "").trim() || null,
    phone: (input.phone ?? "").trim() || null,
    source: "manual",
    isSuggestedDecisionMaker: Boolean(input.isSuggestedDecisionMaker),
  }).returning();
  return { ok: true, contact: toReviewContact(row as unknown as Record<string, unknown>) };
}

/** Remove a contact from consideration (e.g. a testimonial/review name the scrape
 * picked up). Records an `exclude` decision for the audit trail, then deletes it.
 * Idempotent: a contact that's already gone (removed on another card for the same
 * company, or by an earlier save that stopped partway) counts as removed. */
export async function deleteContactAction(contactId: string): Promise<{ ok: true } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const prep = getPrepDb();
  const me = await getCurrentUser();
  const cur = (await prep.select().from(prepContacts).where(eq(prepContacts.id, contactId)).limit(1))[0];
  if (!cur) return { ok: true };
  const companyId = cur.companyId as string | null;
  if (companyId) {
    const co = (await prep.select({ distributorId: prepCompanies.distributorId }).from(prepCompanies).where(eq(prepCompanies.id, companyId)).limit(1))[0];
    if (co) {
      await prep.insert(prepDecisions).values({
        distributorId: co.distributorId,
        type: "exclude" as const,
        subjectIds: [companyId],
        field: "contact",
        value: [cur.firstName, cur.lastName].filter(Boolean).join(" ") || cur.email || "(unnamed)",
        reasonCode: "removed_from_review",
        decidedBy: me?.id ?? null,
      });
    }
  }
  await prep.delete(prepContacts).where(eq(prepContacts.id, contactId));
  return { ok: true };
}

/** RV-2/RV-3: resolve a review item with a required reason code, recording a
 * decision. On an exclude/hold decision the item's companies are held back. */
export async function resolveReviewItemAction(
  itemId: string,
  decision: "resolved" | "skipped",
  reasonCode: string,
  action?: "exclude" | "keep_separate" | "merge",
): Promise<{ ok: true } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  if (decision === "resolved" && !reasonCode) return { error: "reason_required" };
  const prep = getPrepDb();
  const me = await getCurrentUser();
  const item = (await prep.select().from(prepReviewItems).where(eq(prepReviewItems.id, itemId)).limit(1))[0];
  if (!item) return { error: "item_not_found" };

  await prep.update(prepReviewItems)
    .set({ status: decision, resolvedBy: me?.id ?? null, resolvedAt: new Date() })
    .where(eq(prepReviewItems.id, itemId));

  const companyIds = (item.companyIds as string[] | null) ?? [];
  await prep.insert(prepDecisions).values({
    distributorId: item.distributorId,
    type: action === "exclude" ? "exclude" : action === "merge" ? "match" : "no_match",
    subjectIds: companyIds,
    reasonCode: reasonCode || null,
    decidedBy: me?.id ?? null,
  });

  if (action === "exclude" && companyIds.length) {
    // M3 entity-check exclude also blocks the records from manufacturer views.
    await prep.update(prepCompanies)
      .set({
        pipelineState: "held",
        holdReason: reasonCode || "excluded",
        ...(item.queue === "M3" ? { excludedFromCohort: true } : {}),
      })
      .where(inArray(prepCompanies.id, companyIds));
  } else if (decision === "resolved" && companyIds.length) {
    // match / keep_separate: clear the match-review hold so the records can export
    await prep.update(prepCompanies)
      .set({ pipelineState: "ready", holdReason: null })
      .where(and(inArray(prepCompanies.id, companyIds), eq(prepCompanies.pipelineState, "in_progress")));
  }
  if (item.runId) await syncRunReviewStatus(item.runId);
  return { ok: true };
}

/** RV-4: move an unresolved item's companies to holdback. */
export async function holdbackReviewItemAction(itemId: string): Promise<{ ok: true } | { error: string }> {
  return resolveReviewItemAction(itemId, "resolved", "unresolved review", "exclude");
}

export interface ReviewedCompanyInput {
  name?: string;
  website?: string;
  address?: string;
  city?: string;
  state?: string;
  zip5?: string;
  phone?: string;
  email?: string;
  industry?: string;
  priority?: string;
}
export interface ReviewedContactInput {
  id?: string; // omitted = a new contact to insert
  firstName?: string;
  lastName?: string;
  title?: string;
  isSuggestedDecisionMaker?: boolean;
}

interface ListingPayload {
  kind?: string;
  listing?: { place_id?: string; website?: string; lat?: number | null; lng?: number | null; review_count?: number } | null;
}

function hostOf(url: string | undefined): string | null {
  try { return url ? new URL(url).hostname.replace(/^www\./, "").toLowerCase() : null; } catch { return null; }
}

/** The reviewer's call on a flagged Google listing. "google": it is this
 * company, so attach it. "vio": it isn't, so remove its Place ID, location and
 * the priority its reviews and website earned. (Name, address, phone and website come from
 * the card itself.) The listing is read from the review item, never the browser. */
async function listingUpdate(
  choice: { itemId: string; use: "google" | "vio" },
  current: typeof prepCompanies.$inferSelect,
): Promise<Partial<typeof prepCompanies.$inferInsert>> {
  const item = (await getPrepDb().select({ payload: prepReviewItems.payload }).from(prepReviewItems).where(eq(prepReviewItems.id, choice.itemId)).limit(1))[0];
  const payload = (item?.payload ?? {}) as ListingPayload;
  if (payload.kind !== "listing") return {};
  const g = choice.use === "google" ? payload.listing : null;
  if (choice.use === "google" && !g?.place_id) return {};
  const update: Partial<typeof prepCompanies.$inferInsert> = {
    placeId: g?.place_id ?? null, lat: g?.lat ?? null, lng: g?.lng ?? null,
    identityStatus: g ? "confirmed" : "unverified",
    rootDomain: hostOf(companyWebsite(g?.website)),
  };
  // Re-score the signals that came from the listing (the scale and labels are
  // worker/priority.py's). A reviewer's own priority is left alone.
  const note = current.priorityExplanation ?? "";
  if (note.startsWith("Set by reviewer")) return update;
  const signals = { ...((current.prioritySignals ?? {}) as Record<string, boolean>) };
  let labels = note.replace(/^\d+ signals?: /, "").split(", ").filter((l) => l && l !== "none");
  const set = (key: string, label: string, on: boolean) => {
    signals[key] = on;
    labels = labels.filter((l) => l !== label);
    if (on) labels.push(label);
  };
  set("reviews_20plus", "20+ Google reviews", (g?.review_count ?? 0) >= 20);
  if (!g) set("website_fresh_mobile", "website updated <12mo and mobile-ready", false);
  const n = Object.values(signals).filter(Boolean).length;
  update.prioritySignals = signals;
  update.priorityScore = n >= 5 ? 5 : n >= 3 ? 4 : n + 1;
  update.priorityExplanation = `${n} signal${n === 1 ? "" : "s"}: ${labels.join(", ") || "none"}`;
  return update;
}

/** website_status for the export, by company: the check on the website the
 * company still carries. A website a reviewer typed in has no check, so blank. */
async function websiteStatuses(comps: { id: string; website: string | null }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!comps.length) return out;
  const site = new Map(comps.map((c) => [c.id, c.website]));
  const rows = await getPrepDb()
    .select({ companyId: prepCompanyLinks.companyId, website: prepSourceRecords.website, status: prepSourceRecords.websiteStatus })
    .from(prepCompanyLinks)
    .innerJoin(prepSourceRecords, eq(prepSourceRecords.id, prepCompanyLinks.sourceRecordId))
    .where(inArray(prepCompanyLinks.companyId, comps.map((c) => c.id)));
  for (const r of rows) {
    if (r.status && (r.website || null) === (site.get(r.companyId) || null)) out.set(r.companyId, r.status);
  }
  return out;
}

/** Residential / commercial for the export, by company: the USPS result for the
 * street the company still carries. An address a reviewer typed in has no USPS
 * result, and records that disagree settle nothing, so both are left out. */
async function addressTypes(comps: { id: string; address: string | null }[]): Promise<Map<string, AddressType>> {
  const out = new Map<string, AddressType>();
  if (!comps.length) return out;
  const street = new Map(comps.map((c) => [c.id, addrKey(stripPoBox(c.address))]));
  const rows = await getPrepDb()
    .select({ companyId: prepCompanyLinks.companyId, street: prepSourceRecords.street, rdi: prepSourceRecords.rdi })
    .from(prepCompanyLinks)
    .innerJoin(prepSourceRecords, eq(prepSourceRecords.id, prepCompanyLinks.sourceRecordId))
    .where(inArray(prepCompanyLinks.companyId, comps.map((c) => c.id)));
  const conflicts = new Set<string>();
  for (const r of rows) {
    const type = parseAddressType(r.rdi);
    const key = street.get(r.companyId);
    if (!type || !key || addrKey(r.street) !== key) continue;
    if (out.has(r.companyId) && out.get(r.companyId) !== type) conflicts.add(r.companyId);
    out.set(r.companyId, type);
  }
  for (const id of conflicts) out.delete(id);
  return out;
}

/** Commit a company's whole review card at once, then resolve it: write the
 * edited company fields + each contact (update existing, insert new, delete
 * removed), all against the company/contact records, and record the resolve
 * decision. Nothing is written until the operator hits Resolve. */
export async function commitCompanyReviewAction(
  itemId: string | string[], // one item, or every open issue on one company's card
  data: {
    companyId: string | null;
    company: ReviewedCompanyInput;
    contacts: ReviewedContactInput[];
    removedContactIds: string[];
    listing?: { itemId: string; use: "google" | "vio" }; // which side of a flagged Google listing the reviewer picked
  },
  reasonCode: string,
): Promise<{ ok: true } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  if (!reasonCode) return { error: "reason_required" };
  const prep = getPrepDb();
  const me = await getCurrentUser();
  const { companyId, company, contacts, removedContactIds } = data;

  if (companyId) {
    const current = (await prep.select().from(prepCompanies).where(eq(prepCompanies.id, companyId)).limit(1))[0];
    // Nothing is saved until the industry is known: resolving is what confirms a company.
    if (current && !(await industryChecker())("industry" in company ? company.industry : current.industry)) {
      return { error: "industry_required" };
    }
    if (current) {
      const cols: [keyof ReviewedCompanyInput, string][] = [
        ["name", "name"], ["website", "website"], ["address", "address"],
        ["city", "city"], ["state", "state"], ["zip5", "zip5"], ["phone", "phone"], ["email", "email"], ["industry", "industry"],
      ];
      const update: Record<string, unknown> = {};
      const changed: { field: string; value: string }[] = [];
      if (data.listing) {
        Object.assign(update, await listingUpdate(data.listing, current));
        if ("placeId" in update) changed.push({ field: "place_id", value: String(update.placeId ?? "") });
      }
      for (const [f, col] of cols) {
        if (f in company) {
          const v = f === "address" ? stripPoBox(company[f]) : f === "website" ? companyWebsite(company[f]) : (company[f] ?? "").trim();
          if (v !== ((current as Record<string, unknown>)[col] ?? "")) { update[col] = v; changed.push({ field: col, value: v }); }
        }
      }
      const pr = "priority" in company ? priorityUpdate(current, company.priority) : null;
      if (pr) { Object.assign(update, pr); changed.push({ field: "priority_score", value: String(pr.priorityScore) }); }
      if (changed.length) {
        await prep.update(prepCompanies).set({ ...update, updatedAt: new Date() }).where(eq(prepCompanies.id, companyId));
        await prep.insert(prepDecisions).values(changed.map((c) => ({
          distributorId: current.distributorId, type: "correction" as const, subjectIds: [companyId],
          field: c.field, value: c.value, reasonCode: "manual_edit", decidedBy: me?.id ?? null,
        })));
      }
    }
  }

  for (const k of contacts) {
    if (k.id) {
      await prep.update(prepContacts).set({
        firstName: (k.firstName ?? "").trim() || null,
        lastName: (k.lastName ?? "").trim() || null,
        title: (k.title ?? "").trim() || null,
        isSuggestedDecisionMaker: Boolean(k.isSuggestedDecisionMaker),
      }).where(eq(prepContacts.id, k.id));
    } else if (companyId) {
      await prep.insert(prepContacts).values({
        companyId,
        firstName: (k.firstName ?? "").trim() || null,
        lastName: (k.lastName ?? "").trim() || null,
        title: (k.title ?? "").trim() || null,
        source: "manual",
        isSuggestedDecisionMaker: Boolean(k.isSuggestedDecisionMaker),
      });
    }
  }

  for (const cid of new Set(removedContactIds)) {
    const r = await deleteContactAction(cid);
    if ("error" in r) return r;
  }

  for (const id of Array.isArray(itemId) ? itemId : [itemId]) {
    const r = await resolveReviewItemAction(id, "resolved", reasonCode);
    if ("error" in r) return r;
  }
  return { ok: true };
}

/** Exclude or Skip every open issue on one company's review card at once. Each
 * issue gets its own decision; Exclude also holds the company back from export
 * (issues flagged per source record carry no company id of their own). */
export async function resolveCompanyIssuesAction(
  itemIds: string[],
  companyId: string | null,
  decision: "resolved" | "skipped",
  reasonCode: string,
  action?: "exclude",
): Promise<{ ok: true } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  for (const id of itemIds) {
    const r = await resolveReviewItemAction(id, decision, reasonCode, action);
    if ("error" in r) return r;
  }
  if (action === "exclude" && companyId) {
    await getPrepDb().update(prepCompanies)
      .set({ pipelineState: "held", holdReason: reasonCode || "excluded" })
      .where(eq(prepCompanies.id, companyId));
  }
  return { ok: true };
}

export interface ExportFilter {
  minPriority?: number;
  source?: string;
  reviewScope?: "confirmed" | "review"; // confirmed = no open review; review = flagged
}

export interface ExportPreview {
  companies: number;
  contacts: number;
}

// Company ids in a run that have an OPEN review item — listed directly in a review
// item's company_ids (match review) or via a source record flagged by a
// site-location / site-blocked / name item (resolved through the company links).
// A company with an unknown industry is always in the set, item or not.
async function flaggedCompanyIds(runId: string): Promise<Set<string>> {
  const companyIds = await companyIdsOfItems(and(eq(prepReviewItems.runId, runId), eq(prepReviewItems.status, "open"), NOT_RETIRED));
  for (const c of await unknownIndustryCompanies(runId)) companyIds.add(c.id);
  return companyIds;
}

/** Companies a person has reviewed: someone resolved a card that shows the
 * company with its contacts (M4, and M5 on older runs). Skipping doesn't count. */
async function reviewedCompanyIds(runId: string): Promise<Set<string>> {
  return companyIdsOfItems(and(eq(prepReviewItems.runId, runId), eq(prepReviewItems.status, "resolved"), inArray(prepReviewItems.queue, ["M4", "M5"])));
}

async function companyIdsOfItems(where: SQL | undefined): Promise<Set<string>> {
  const prep = getPrepDb();
  const items = await prep
    .select({ companyIds: prepReviewItems.companyIds, payload: prepReviewItems.payload })
    .from(prepReviewItems)
    .where(where);
  const companyIds = new Set<string>();
  const srIds = new Set<string>();
  for (const it of items) {
    for (const cid of ((it.companyIds as string[] | null) ?? [])) companyIds.add(cid);
    const sr = (it.payload as { source_record_id?: unknown } | null)?.source_record_id;
    if (typeof sr === "string") srIds.add(sr);
  }
  if (srIds.size) {
    const links = await prep
      .select({ companyId: prepCompanyLinks.companyId })
      .from(prepCompanyLinks)
      .where(inArray(prepCompanyLinks.sourceRecordId, [...srIds]));
    for (const l of links) companyIds.add(l.companyId);
  }
  return companyIds;
}

async function readyCompanies(runId: string, filter: ExportFilter) {
  const prep = getPrepDb();
  const conds = [eq(prepCompanies.runId, runId), inArray(prepCompanies.pipelineState, ["ready", "exported"])];
  if (filter.minPriority) conds.push(sql`${prepCompanies.priorityScore} >= ${filter.minPriority}`);
  const rows = await prep.select().from(prepCompanies).where(and(...conds)).orderBy(asc(prepCompanies.name));
  if (!filter.reviewScope) return rows;
  const flagged = await flaggedCompanyIds(runId);
  return filter.reviewScope === "review"
    ? rows.filter((r) => flagged.has(r.id))
    : rows.filter((r) => !flagged.has(r.id));
}

/** EX-3: preview how many ready records (and contacts) a filter would export. */
export async function previewExportAction(runId: string, filter: ExportFilter): Promise<ExportPreview | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const prep = getPrepDb();
  const comps = await readyCompanies(runId, filter);
  const ids = comps.map((c) => c.id);
  const contacts = ids.length
    ? (await prep.select({ n: sql<number>`count(*)::int` }).from(prepContacts).where(inArray(prepContacts.companyId, ids)))[0]?.n ?? 0
    : 0;
  return { companies: comps.length, contacts };
}

export interface ExportResult {
  companiesCsv: string;
  contactsCsv: string;
  companies: number;
  contacts: number;
}

/** EX-3/EX-4: build companies.csv + contacts.csv from the filtered ready records,
 * write a prep_export_batch + rows, and lock the exported companies. */
export async function exportRunAction(
  runId: string,
  filter: ExportFilter,
  variant: ExportVariant = "audit",
): Promise<ExportResult | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const prep = getPrepDb();
  const me = await getCurrentUser();
  const run = (await prep.select({ d: prepRuns.distributorId, tool: prepRuns.tool }).from(prepRuns).where(eq(prepRuns.id, runId)).limit(1))[0];
  if (!run) return { error: "run_not_found" };

  const comps = await readyCompanies(runId, filter);
  // The run's tool is the OF `source`; owner email (client runs, CP-3) is on the company.
  const siteStatus = await websiteStatuses(comps);
  const addrType = await addressTypes(comps);
  const companyRows = comps.map((c) =>
    companyToRow(c as unknown as Record<string, unknown>, { source: run.tool, ownerEmail: c.ownerEmail ?? "", websiteStatus: siteStatus.get(c.id), addressType: addrType.get(c.id) }),
  );
  // Contacts nobody has looked at go out as possible contacts. A resolved card, a
  // contact added by hand, or the distributor's own list (client run) settles it.
  const reviewed = await reviewedCompanyIds(runId);
  const contactRows: ReturnType<typeof contactToRow>[] = [];
  for (const c of comps) {
    const ks = await prep.select().from(prepContacts).where(eq(prepContacts.companyId, c.id)).orderBy(asc(prepContacts.lastName));
    for (const k of ks) {
      const known = reviewed.has(c.id) || k.source === "manual" || (run.tool === "client" && k.source === "source");
      contactRows.push(contactToRow(k as unknown as Record<string, unknown>, c.id, !known));
    }
  }
  // Client = import-ready columns only (to share for review); Audit = everything.
  // The stored export rows always keep the full row either way.
  const companiesCsv = toCsv(variant === "client" ? CLIENT_COMPANY_COLUMNS : COMPANY_COLUMNS, companyRows);
  const contactsCsv = toCsv(CONTACT_COLUMNS, contactRows);

  const [batch] = await prep.insert(prepExportBatches).values({
    runId, distributorId: run.d, filter: filter as Record<string, unknown>,
    recordCount: comps.length, exportedBy: me?.id ?? null,
    files: { companies_count: comps.length, contacts_count: contactRows.length, variant },
  }).returning({ id: prepExportBatches.id });
  if (comps.length) {
    await prep.insert(prepExportRows).values(
      comps.map((c, i) => ({ batchId: batch.id, companyId: c.id, row: companyRows[i] as Record<string, unknown> })),
    );
    // Only flip the companies in THIS export (so a Confirmed-only export doesn't
    // lock the review-flagged records that weren't part of it).
    const readyIds = comps.filter((c) => c.pipelineState === "ready").map((c) => c.id);
    if (readyIds.length) {
      await prep.update(prepCompanies)
        .set({ pipelineState: "exported", locked: true })
        .where(inArray(prepCompanies.id, readyIds));
    }
  }
  return { companiesCsv, contactsCsv, companies: comps.length, contacts: contactRows.length };
}

/** AU-1: an audit CSV of every company in the run with its final values (CSV now;
 * the Google-Sheet variant needs the L2 service account, a later addition). */
export async function auditCsvAction(runId: string): Promise<{ csv: string } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const prep = getPrepDb();
  const comps = await prep.select().from(prepCompanies).where(eq(prepCompanies.runId, runId)).orderBy(asc(prepCompanies.name));
  const cols = [...COMPANY_COLUMNS, "pipeline_state", "hold_reason"];
  const siteStatus = await websiteStatuses(comps);
  const addrType = await addressTypes(comps);
  const rows = comps.map((c) => ({
    ...companyToRow(c as unknown as Record<string, unknown>, { websiteStatus: siteStatus.get(c.id), addressType: addrType.get(c.id) }),
    pipeline_state: c.pipelineState,
    hold_reason: c.holdReason ?? "",
  }));
  return { csv: toCsv(cols, rows) };
}
