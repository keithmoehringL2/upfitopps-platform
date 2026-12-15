"use server";

// SH-1 server actions for the prep pipeline's upload + column mapping.
//
// These run in the admin portal and write to the prep DB (runs, source files,
// raw rows, mapping templates). They never run processing — that is the worker's
// job. Reps for owner-mapping come from the PLATFORM DB (user table); everything
// else is prep DB. All gated to L2 admins.
//
// Nothing here runs until the prep DB is provisioned and migrated
// (PREP_DATABASE_URL + npm run db:migrate:prep); getPrepDb() throws otherwise.

import { and, desc, eq } from "drizzle-orm";

import { getAuthContext, getCurrentUser } from "@/lib/auth/dal";
import { getDb } from "@/lib/db/client";
import { getPrepDb } from "@/lib/db/prep-client";
import { user } from "@/lib/db/schema";
import {
  prepIndustries,
  prepJobs,
  prepMappingTemplates,
  prepRawRows,
  prepRuns,
  prepSettingsVersions,
  prepSourceFiles,
} from "@/lib/db/prep-schema";
import { parseCsv } from "@/lib/import/csv";
import {
  applyMapping,
  autoMapHeaders,
  validateMapping,
  type MappingSpec,
  type Rep,
} from "@/lib/prep/source-mapping";

type SourceKind = "client" | "vio" | "platform_export" | "import_ready";

async function requireL2(): Promise<boolean> {
  const ctx = await getAuthContext();
  return !!ctx && ctx.role === "l2_admin";
}

async function fetchReps(distributorId: string): Promise<Rep[]> {
  const db = getDb();
  const rows = await db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(and(eq(user.distributorId, distributorId), eq(user.role, "rep"), eq(user.status, "active")));
  return rows.map((r) => ({ id: r.id, name: r.name ?? "", email: r.email }));
}

/** Reps available for owner-mapping. */
export async function listRepsAction(distributorId: string): Promise<Rep[]> {
  if (!(await requireL2())) return [];
  return fetchReps(distributorId);
}

/** Create a client-processor run (pending). Returns its id. */
export async function createClientRunAction(
  distributorId: string,
  name?: string,
): Promise<{ runId: string } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const me = await getCurrentUser();
  const prep = getPrepDb();
  const [run] = await prep
    .insert(prepRuns)
    .values({
      distributorId,
      tool: "client",
      name: name?.trim() || null,
      status: "pending",
      startedBy: me?.id ?? null,
      startedAt: new Date(),
    })
    .returning({ id: prepRuns.id });
  return { runId: run.id };
}

/** The seeded industry list (latest settings version) for the LS launcher. */
export async function listIndustriesAction(): Promise<string[]> {
  if (!(await requireL2())) return [];
  const prep = getPrepDb();
  const [sv] = await prep
    .select({ id: prepSettingsVersions.id })
    .from(prepSettingsVersions)
    .orderBy(desc(prepSettingsVersions.version))
    .limit(1);
  if (!sv) return [];
  const rows = await prep
    .select({ name: prepIndustries.name })
    .from(prepIndustries)
    .where(eq(prepIndustries.settingsVersionId, sv.id))
    .orderBy(prepIndustries.name);
  return rows.map((r) => r.name);
}

export interface LocalSearchRunInput {
  distributorId: string;
  name?: string;
  industries: string[];
  city: string;
  radiusMiles: number;
}

const METERS_PER_MILE = 1609.344;

/**
 * Create a local-search run and enqueue the `local_search` job for the worker.
 * The operator gives a city name + radius in miles; the worker geocodes the city
 * to a center, then runs the full staged pipeline.
 */
export async function createLocalSearchRunAction(
  input: LocalSearchRunInput,
): Promise<{ runId: string } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  if (!input.industries.length) return { error: "no_industries" };
  if (!input.city?.trim()) return { error: "no_city" };
  if (!(input.radiusMiles > 0)) return { error: "bad_radius" };
  const me = await getCurrentUser();
  const prep = getPrepDb();
  const [sv] = await prep
    .select({ id: prepSettingsVersions.id })
    .from(prepSettingsVersions)
    .orderBy(desc(prepSettingsVersions.version))
    .limit(1);

  const [run] = await prep
    .insert(prepRuns)
    .values({
      distributorId: input.distributorId,
      tool: "local_search",
      name: input.name?.trim() || null,
      status: "pending",
      selectedIndustries: input.industries,
      centerCity: input.city.trim(),
      radiusMeters: Math.round(input.radiusMiles * METERS_PER_MILE),
      settingsVersionId: sv?.id ?? null,
      startedBy: me?.id ?? null,
      startedAt: new Date(),
    })
    .returning({ id: prepRuns.id });

  await prep.insert(prepJobs).values({
    runId: run.id,
    stage: "local_search",
    status: "pending",
    payload: { run_id: run.id },
  });

  return { runId: run.id };
}

export type VioRunInput = {
  distributorId: string;
  name?: string;
  industries: string[]; // selected industries (checkbox list); [] = include all
  filename: string;
  contentBase64: string; // raw .xlsx bytes, base64 (worker rolls it up)
};

export async function createVioRunAction(
  input: VioRunInput,
): Promise<{ runId: string } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  if (!input.distributorId) return { error: "no_distributor" };
  if (!input.filename?.toLowerCase().endsWith(".xlsx")) return { error: "not_xlsx" };
  if (!input.contentBase64) return { error: "no_file" };
  const me = await getCurrentUser();
  const prep = getPrepDb();
  const [sv] = await prep
    .select({ id: prepSettingsVersions.id })
    .from(prepSettingsVersions)
    .orderBy(desc(prepSettingsVersions.version))
    .limit(1);

  const [run] = await prep
    .insert(prepRuns)
    .values({
      distributorId: input.distributorId,
      tool: "vio",
      name: input.name?.trim() || null,
      status: "pending",
      selectedIndustries: input.industries,
      settingsVersionId: sv?.id ?? null,
      startedBy: me?.id ?? null,
      startedAt: new Date(),
    })
    .returning({ id: prepRuns.id });

  await prep.insert(prepSourceFiles).values({
    runId: run.id,
    distributorId: input.distributorId,
    kind: "vio",
    content: input.contentBase64,
    filename: input.filename,
  });

  await prep.insert(prepJobs).values({
    runId: run.id,
    stage: "vio",
    status: "pending",
    payload: { run_id: run.id },
  });

  return { runId: run.id };
}

export interface UploadResult {
  sourceFileId: string;
  headers: string[];
  rowCount: number;
  sample: Record<string, string>[];
  autoMap: Record<string, string>;
}

/** Parse an uploaded CSV, store the source file + raw rows, return a preview. */
export async function uploadSourceFileAction(input: {
  runId: string;
  distributorId: string;
  kind: SourceKind;
  filename: string;
  csvText: string;
}): Promise<UploadResult | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };

  const grid = parseCsv(input.csvText);
  if (grid.length < 2) return { error: "The file has no data rows." };

  const headers = grid[0].map((h) => h.trim());
  const dataRows = grid.slice(1).map((cells) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      obj[h] = cells[i] ?? "";
    });
    return obj;
  });

  const prep = getPrepDb();
  const [sf] = await prep
    .insert(prepSourceFiles)
    .values({
      runId: input.runId,
      distributorId: input.distributorId,
      kind: input.kind,
      filename: input.filename,
      headers,
      rowCount: dataRows.length,
    })
    .returning({ id: prepSourceFiles.id });

  // Chunk raw-row inserts to stay well under parameter limits.
  const CHUNK = 500;
  for (let i = 0; i < dataRows.length; i += CHUNK) {
    const slice = dataRows.slice(i, i + CHUNK);
    await prep.insert(prepRawRows).values(
      slice.map((data, j) => ({ sourceFileId: sf.id, rowNumber: i + j + 1, data })),
    );
  }

  return {
    sourceFileId: sf.id,
    headers,
    rowCount: dataRows.length,
    sample: dataRows.slice(0, 20),
    autoMap: autoMapHeaders(headers),
  };
}

/** Distinct non-empty values of one source column across ALL rows (for building
 * status / owner value maps, which the 20-row sample can't cover). */
export async function distinctValuesAction(input: { sourceFileId: string; header: string }): Promise<string[]> {
  if (!(await requireL2())) return [];
  const prep = getPrepDb();
  const raw = await prep
    .select({ data: prepRawRows.data })
    .from(prepRawRows)
    .where(eq(prepRawRows.sourceFileId, input.sourceFileId));
  const seen = new Set<string>();
  for (const r of raw) {
    const v = ((r.data ?? {}) as Record<string, string>)[input.header];
    if (v && v.trim()) seen.add(v.trim());
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

export interface MappingTemplateRow {
  id: string;
  version: number;
  columnMap: Record<string, string>;
  statusMap: Record<string, string>;
  ownerMap: Record<string, string>;
}

/** Saved mapping templates for a distributor + source kind, newest first. */
export async function listMappingTemplatesAction(distributorId: string, kind: SourceKind): Promise<MappingTemplateRow[]> {
  if (!(await requireL2())) return [];
  const prep = getPrepDb();
  const rows = await prep
    .select()
    .from(prepMappingTemplates)
    .where(and(eq(prepMappingTemplates.distributorId, distributorId), eq(prepMappingTemplates.kind, kind)))
    .orderBy(desc(prepMappingTemplates.version));
  return rows.map((r) => ({
    id: r.id,
    version: r.version,
    columnMap: (r.columnMap ?? {}) as Record<string, string>,
    statusMap: (r.statusMap ?? {}) as Record<string, string>,
    ownerMap: (r.ownerMap ?? {}) as Record<string, string>,
  }));
}

/** Save a mapping as the next template version for this distributor + kind. */
export async function saveMappingTemplateAction(input: {
  distributorId: string;
  kind: SourceKind;
  spec: MappingSpec;
}): Promise<{ id: string; version: number } | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const prep = getPrepDb();
  const existing = await prep
    .select({ version: prepMappingTemplates.version })
    .from(prepMappingTemplates)
    .where(and(eq(prepMappingTemplates.distributorId, input.distributorId), eq(prepMappingTemplates.kind, input.kind)));
  const nextVersion = existing.reduce((max, r) => Math.max(max, r.version), 0) + 1;
  const [t] = await prep
    .insert(prepMappingTemplates)
    .values({
      distributorId: input.distributorId,
      kind: input.kind,
      version: nextVersion,
      columnMap: input.spec.columnMap,
      statusMap: input.spec.statusMap,
      ownerMap: input.spec.ownerMap,
    })
    .returning({ id: prepMappingTemplates.id });
  return { id: t.id, version: nextVersion };
}

export interface PreviewResult {
  validation: { ok: boolean; missing: string[] };
  headers: string[];
  preview: ReturnType<typeof applyMapping>;
  counts: { rows: number; withIssues: number; customers: number; prospects: number };
}

/** Apply a mapping to the stored raw rows and return a preview + validation. */
export async function previewSourceMappingAction(input: {
  sourceFileId: string;
  distributorId: string;
  spec: MappingSpec;
}): Promise<PreviewResult | { error: string }> {
  if (!(await requireL2())) return { error: "not_authorized" };
  const prep = getPrepDb();

  const [sf] = await prep.select().from(prepSourceFiles).where(eq(prepSourceFiles.id, input.sourceFileId));
  if (!sf) return { error: "source_file_not_found" };
  const headers = (sf.headers ?? []) as string[];

  const raw = await prep
    .select({ data: prepRawRows.data })
    .from(prepRawRows)
    .where(eq(prepRawRows.sourceFileId, input.sourceFileId))
    .orderBy(prepRawRows.rowNumber);
  const rows = raw.map((r) => (r.data ?? {}) as Record<string, string>);

  const reps = await fetchReps(input.distributorId);
  const canonical = applyMapping(headers, rows, input.spec, reps);

  return {
    validation: validateMapping(input.spec.columnMap),
    headers,
    preview: canonical.slice(0, 50),
    counts: {
      rows: canonical.length,
      withIssues: canonical.filter((c) => c.issues.length > 0).length,
      customers: canonical.filter((c) => c.status === "customer").length,
      prospects: canonical.filter((c) => c.status === "prospect").length,
    },
  };
}
