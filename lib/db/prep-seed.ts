// Seed loader for the prep pipeline's versioned settings + reference lists (ST-1).
//
// A settings version bundles (a) tunable thresholds in prep_settings_versions.data
// and (b) the reference-list rows tied to that version via settings_version_id.
// A run points at one version; each company stores the version it ran under, so a
// later settings change only affects later runs (ST-2).
//
// `parseSeedData` is pure (fs + CSV only) so it can be validated without a DB;
// `seedPrep` writes one new version + its reference rows in a transaction.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseCsv } from "@/lib/import/csv";
import type { PrepDb } from "./prep-client";
import {
  prepFreeMailDomains,
  prepIndustries,
  prepNameWords,
  prepPageKeywords,
  prepSettingsVersions,
  prepSicMappings,
} from "./prep-schema";

// Starting thresholds. These are deliberate placeholders — the real values are
// set from real data during the pilot (Piece 20). Shape is what the worker reads.
// Starting thresholds for the pilot (ST-1): versioned, and tuned once the pilot
// runs on real data. Values follow PRD appendix B/C/F. The worker reads
// website.rescanIntervalDays directly; the match + name-check bands here mirror
// the constants the Python matcher/name-check use (wiring them to read per-version
// is a small follow-up), and are recorded so each company's settings version
// captures the thresholds it ran under.
export const SETTINGS_DEFAULTS = {
  schemaVersion: 2 as const,
  // Record-linkage score bands on the 0–100 MG-3 scale (appendix B): ≥ autoMergeMin
  // WITH an exact key merges; [reviewMin, autoMergeMin) — or ≥ autoMergeMin with no
  // exact key — goes to review; < reviewMin is no-match.
  match: { autoMergeMin: 80, reviewMin: 50 },
  // Name check (SH-7, appendix C) confidence bands, 0–1: ≥ passMin accepts;
  // [aiMin, passMin) goes to the AI judgment call; < aiMin fails.
  nameCheck: { passMin: 0.9, aiMin: 0.6 },
  // Website crawl (SH-5/6): how stale a cached page may be before a re-crawl
  // (12 months), and the per-domain page cap.
  website: { rescanIntervalDays: 365, maxPages: 15 },
  // Local search (LS-1): cell radius (m), small enough to stay under Google's
  // ~60-result cap, and the coverage-round cap (LS-3).
  localSearch: { cellRadiusMeters: 3000, maxCoverageRounds: 3 },
  // Priority score (SH-11): the yes/no signal thresholds. The score maps the
  // signal COUNT (not a weighted sum): 0→1, 1→2, 2→3, 3–4→4, 5+→5.
  priority: { websiteFreshMonths: 12, minTeam: 3, minServices: 5, minAreas: 3, minReviews: 20 },
  // Match distance bands (m): within near → +10, beyond far → −20 (appendix B).
  distance: { nearMeters: 150, farMeters: 25000 },
  // VIO name truncation flag (VP-6): a name at exactly this length is treated as cut off.
  vioNameTruncationLen: 30,
  // Treat free / ISP mail domains as non-business when judging contacts.
  freeMail: { treatAsNonBusiness: true },
} as const;

// Standard public free / ISP email domains. Stable, public knowledge — not
// distributor data. Extendable per version later.
export const FREE_MAIL_DOMAINS: string[] = [
  "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "rocketmail.com",
  "hotmail.com", "outlook.com", "live.com", "msn.com", "aol.com",
  "icloud.com", "me.com", "mac.com", "protonmail.com", "proton.me",
  "gmx.com", "gmx.net", "zoho.com", "yandex.com", "mail.com",
  "comcast.net", "verizon.net", "att.net", "sbcglobal.net", "bellsouth.net",
  "cox.net", "charter.net", "earthlink.net", "frontier.com", "windstream.net",
];

// Page-type link/URL keywords for the website crawl (SH-5, PRD appendix E). Fixed
// config, not distributor data; mirrored by DEFAULT_PAGE_KEYWORDS in the worker's
// crawl.py (the worker falls back to that when a version has no rows).
export const PAGE_KEYWORDS: { pageType: string; keyword: string }[] = [
  ...["contact", "contact-us", "get-in-touch", "reach-us"].map((keyword) => ({ pageType: "contact", keyword })),
  ...["about", "our-story", "history", "who-we-are"].map((keyword) => ({ pageType: "about", keyword })),
  ...["team", "staff", "our-people", "meet-the-team", "leadership"].map((keyword) => ({ pageType: "team", keyword })),
  ...["services", "what-we-do"].map((keyword) => ({ pageType: "services", keyword })),
  ...["locations", "offices", "branches", "find-us"].map((keyword) => ({ pageType: "locations", keyword })),
  ...["service-area", "areas-we-serve", "communities", "cities"].map((keyword) => ({ pageType: "areas_served", keyword })),
];

export interface SeedData {
  industries: string[];
  sicMappings: { sic: string; industry: string }[];
  nameWords: { word: string; expansion: string }[];
  freeMailDomains: string[];
  pageKeywords: { pageType: string; keyword: string }[];
}

/** Read and parse the seed CSVs from a directory (default prep-worker/seed). Pure. */
export function parseSeedData(seedDir: string): SeedData {
  const read = (name: string) => parseCsv(readFileSync(join(seedDir, name), "utf8"));

  // industries.csv: header "industry", one per row.
  const industriesRows = read("industries.csv");
  const industries = industriesRows
    .slice(1)
    .map((r) => (r[0] ?? "").trim())
    .filter(Boolean);

  // sic_mappings.csv: sic2_desc, sic4_desc, industry. Key on the 4-digit desc.
  const sicRows = read("sic_mappings.csv");
  const sicMappings = sicRows
    .slice(1)
    .map((r) => ({ sic: (r[1] ?? "").trim(), industry: (r[2] ?? "").trim() }))
    .filter((m) => m.sic && m.industry);

  // vio_name_abbreviations.csv: Shortened word, Full word, Most common industry.
  const abbrevRows = read("vio_name_abbreviations.csv");
  const nameWords = abbrevRows
    .slice(1)
    .map((r) => ({ word: (r[0] ?? "").trim(), expansion: (r[1] ?? "").trim() }))
    .filter((w) => w.word);

  return { industries, sicMappings, nameWords, freeMailDomains: FREE_MAIL_DOMAINS, pageKeywords: PAGE_KEYWORDS };
}

export interface SeedResult {
  versionId: string;
  version: number;
  counts: { industries: number; sicMappings: number; nameWords: number; freeMailDomains: number; pageKeywords: number };
}

/**
 * Create a new settings version and populate its reference lists.
 *
 * Idempotent by default: if any settings version already exists it is left
 * alone and null is returned, unless `force` is set, which always creates the
 * next version number.
 */
export async function seedPrep(
  db: PrepDb,
  data: SeedData,
  opts: { force?: boolean; label?: string } = {},
): Promise<SeedResult | null> {
  return db.transaction(async (tx) => {
    const existing = await tx
      .select({ version: prepSettingsVersions.version })
      .from(prepSettingsVersions);

    if (existing.length > 0 && !opts.force) return null;

    const nextVersion = existing.reduce((max, r) => Math.max(max, r.version), 0) + 1;

    const [version] = await tx
      .insert(prepSettingsVersions)
      .values({
        version: nextVersion,
        label: opts.label ?? `seed v${nextVersion}`,
        data: SETTINGS_DEFAULTS,
      })
      .returning({ id: prepSettingsVersions.id, version: prepSettingsVersions.version });

    const versionId = version.id;

    if (data.industries.length) {
      await tx.insert(prepIndustries).values(
        data.industries.map((name) => ({ settingsVersionId: versionId, name })),
      );
    }
    if (data.sicMappings.length) {
      await tx.insert(prepSicMappings).values(
        data.sicMappings.map((m) => ({ settingsVersionId: versionId, sic: m.sic, industry: m.industry })),
      );
    }
    if (data.nameWords.length) {
      await tx.insert(prepNameWords).values(
        data.nameWords.map((w) => ({
          settingsVersionId: versionId,
          word: w.word,
          expansion: w.expansion || null,
        })),
      );
    }
    if (data.freeMailDomains.length) {
      await tx.insert(prepFreeMailDomains).values(
        data.freeMailDomains.map((domain) => ({ settingsVersionId: versionId, domain })),
      );
    }
    if (data.pageKeywords.length) {
      await tx.insert(prepPageKeywords).values(
        data.pageKeywords.map((k) => ({ settingsVersionId: versionId, pageType: k.pageType, keyword: k.keyword })),
      );
    }

    return {
      versionId,
      version: version.version,
      counts: {
        industries: data.industries.length,
        sicMappings: data.sicMappings.length,
        nameWords: data.nameWords.length,
        freeMailDomains: data.freeMailDomains.length,
        pageKeywords: data.pageKeywords.length,
      },
    };
  });
}
