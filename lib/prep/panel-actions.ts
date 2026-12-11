"use server";

// Piece 19 server actions: the run dashboard (EX-1), the review panel (RV-1..4),
// and the export + audit surfaces (EX-3/4/5, AU-1). All L2-gated, all against the
// prep DB, except the EX-5 existing-companies check which reads the platform DB.
// Nothing here runs the pipeline; resolving a review item records a decision and
// updates state (re-running the affected companies is the worker's job).

import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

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
  prepJobTimings,
  prepReviewItems,
  prepRuns,
  prepSearchLog,
  prepSourceRecords,
  prepDecisions,
} from "@/lib/db/prep-schema";
import { COMPANY_COLUMNS, CONTACT_COLUMNS, companyToRow, contactToRow, toCsv } from "@/lib/prep/of-columns";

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

  // Confirmed vs needs-review: exportable (ready) companies with no open review are
  // confirmed; everything carrying an open review item (held or flagged) needs work.
  const flagged = await flaggedCompanyIds(runId);
  const readyRows = await prep
    .select({ id: prepCompanies.id })
    .from(prepCompanies)
    .where(and(eq(prepCompanies.runId, runId), eq(prepCompanies.pipelineState, "ready")));
  const confirmedCount = readyRows.filter((r) => !flagged.has(r.id)).length;
  const needsReviewCount = (stateCounts["in_progress"] ?? 0) + readyRows.filter((r) => flagged.has(r.id)).length;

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

export interface ReviewItem {
  id: string;
  queue: string;
  payload: unknown;
  companyIds: string[] | null;
  link: string | null; // website to open (new tab) to confirm the record
}

const QUEUE_LABELS: Record<string, string> = {
  M1: "Match review",
  M2: "List confirmations",
  M3: "VIO entity check",
  M4: "Identity & name",
  M5: "Contact spot-check",
  M6: "Preview errors",
};

export async function queueLabelsAction(): Promise<Record<string, string>> {
  return QUEUE_LABELS;
}

/** M5 (RV-1): a contact spot-check of the top 10% of companies by priority that
 * have at least one contact. Idempotent — only creates items that don't exist. */
export async function ensureContactSpotCheckAction(runId: string): Promise<{ created: number } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const prep = getPrepDb();
  const run = (await prep.select({ d: prepRuns.distributorId }).from(prepRuns).where(eq(prepRuns.id, runId)).limit(1))[0];
  if (!run) return { error: "run_not_found" };

  const ranked = await prep
    .select({ id: prepCompanies.id, score: prepCompanies.priorityScore })
    .from(prepCompanies)
    .where(eq(prepCompanies.runId, runId))
    .orderBy(desc(prepCompanies.priorityScore));
  if (ranked.length === 0) return { created: 0 };

  const topN = Math.max(1, Math.ceil(ranked.length * 0.1));
  const candidates = ranked.slice(0, topN).map((r) => r.id);
  const withContacts = new Set(
    (await prep
      .select({ cid: prepContacts.companyId })
      .from(prepContacts)
      .where(inArray(prepContacts.companyId, candidates))).map((r) => r.cid as string),
  );
  const existing = new Set(
    (await prep
      .select({ ids: prepReviewItems.companyIds })
      .from(prepReviewItems)
      .where(and(eq(prepReviewItems.runId, runId), eq(prepReviewItems.queue, "M5"))))
      .flatMap((r) => (r.ids as string[] | null) ?? []),
  );

  let created = 0;
  for (const cid of candidates) {
    if (!withContacts.has(cid) || existing.has(cid)) continue;
    await prep.insert(prepReviewItems).values({
      runId, distributorId: run.d, queue: "M5",
      companyIds: [cid], payload: { reason: "contact_spot_check" },
    });
    created++;
  }
  return { created };
}

/** List open review items for a run (optionally one queue). */
export async function listReviewItemsAction(runId: string, queue?: string): Promise<ReviewItem[]> {
  if (!(await requireL2())) return [];
  const prep = getPrepDb();
  const where = queue
    ? and(eq(prepReviewItems.runId, runId), eq(prepReviewItems.status, "open"), eq(prepReviewItems.queue, queue as "M1"))
    : and(eq(prepReviewItems.runId, runId), eq(prepReviewItems.status, "open"));
  const rows = await prep
    .select({ id: prepReviewItems.id, queue: prepReviewItems.queue, payload: prepReviewItems.payload, companyIds: prepReviewItems.companyIds })
    .from(prepReviewItems)
    .where(where)
    .orderBy(asc(prepReviewItems.queue));

  // Resolve a website to open for each item: the flagged source record's website
  // (or its domain), else a linked company's website.
  const srIds = [...new Set(rows.map((r) => (r.payload as { source_record_id?: unknown } | null)?.source_record_id).filter((v): v is string => typeof v === "string"))];
  const compIds = [...new Set(rows.flatMap((r) => (r.companyIds as string[] | null) ?? []))];
  const srSite = new Map<string, string>();
  const compSite = new Map<string, string>();
  if (srIds.length) {
    for (const s of await prep.select({ id: prepSourceRecords.id, website: prepSourceRecords.website, rootDomain: prepSourceRecords.rootDomain }).from(prepSourceRecords).where(inArray(prepSourceRecords.id, srIds))) {
      const url = s.website || (s.rootDomain ? `https://${s.rootDomain}` : "");
      if (url) srSite.set(s.id, url);
    }
  }
  if (compIds.length) {
    for (const c of await prep.select({ id: prepCompanies.id, website: prepCompanies.website, rootDomain: prepCompanies.rootDomain }).from(prepCompanies).where(inArray(prepCompanies.id, compIds))) {
      const url = c.website || (c.rootDomain ? `https://${c.rootDomain}` : "");
      if (url) compSite.set(c.id, url);
    }
  }

  return rows.map((r) => {
    const sr = (r.payload as { source_record_id?: unknown } | null)?.source_record_id;
    const firstComp = ((r.companyIds as string[] | null) ?? [])[0];
    const link = (typeof sr === "string" && srSite.get(sr)) || (firstComp && compSite.get(firstComp)) || null;
    return { id: r.id, queue: r.queue, payload: r.payload, companyIds: (r.companyIds as string[] | null), link };
  });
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
    await prep.update(prepCompanies)
      .set({ pipelineState: "held", holdReason: reasonCode || "excluded" })
      .where(inArray(prepCompanies.id, companyIds));
  } else if (decision === "resolved" && companyIds.length) {
    // match / keep_separate: clear the match-review hold so the records can export
    await prep.update(prepCompanies)
      .set({ pipelineState: "ready", holdReason: null })
      .where(and(inArray(prepCompanies.id, companyIds), eq(prepCompanies.pipelineState, "in_progress")));
  }
  return { ok: true };
}

/** RV-4: move an unresolved item's companies to holdback. */
export async function holdbackReviewItemAction(itemId: string): Promise<{ ok: true } | { error: string }> {
  return resolveReviewItemAction(itemId, "resolved", "unresolved review", "exclude");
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
async function flaggedCompanyIds(runId: string): Promise<Set<string>> {
  const prep = getPrepDb();
  const items = await prep
    .select({ companyIds: prepReviewItems.companyIds, payload: prepReviewItems.payload })
    .from(prepReviewItems)
    .where(and(eq(prepReviewItems.runId, runId), eq(prepReviewItems.status, "open")));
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
export async function exportRunAction(runId: string, filter: ExportFilter): Promise<ExportResult | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const prep = getPrepDb();
  const me = await getCurrentUser();
  const run = (await prep.select({ d: prepRuns.distributorId }).from(prepRuns).where(eq(prepRuns.id, runId)).limit(1))[0];
  if (!run) return { error: "run_not_found" };

  const comps = await readyCompanies(runId, filter);
  const companyRows = comps.map((c) => companyToRow(c as unknown as Record<string, unknown>));
  const contactRows: ReturnType<typeof contactToRow>[] = [];
  for (const c of comps) {
    const ks = await prep.select().from(prepContacts).where(eq(prepContacts.companyId, c.id)).orderBy(asc(prepContacts.lastName));
    for (const k of ks) contactRows.push(contactToRow(k as unknown as Record<string, unknown>, c.id));
  }
  const companiesCsv = toCsv(COMPANY_COLUMNS, companyRows);
  const contactsCsv = toCsv(CONTACT_COLUMNS, contactRows);

  const [batch] = await prep.insert(prepExportBatches).values({
    runId, distributorId: run.d, filter: filter as Record<string, unknown>,
    recordCount: comps.length, exportedBy: me?.id ?? null,
    files: { companies_count: comps.length, contacts_count: contactRows.length },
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
  const rows = comps.map((c) => ({
    ...companyToRow(c as unknown as Record<string, unknown>),
    pipeline_state: c.pipelineState,
    hold_reason: c.holdReason ?? "",
  }));
  return { csv: toCsv(cols, rows) };
}
