// The Data prep area (platform change #4): the four L2-only pipeline tools plus
// the review panel and export. Phase 1 scaffolds the routes; later pieces fill
// each one in. One source of truth for the sub-nav, the Overview cards, and each
// tool page's scaffold copy.

export interface DataPrepSection {
  key: string;
  label: string;
  href: string;
  icon: string; // Phosphor icon class suffix
  blurb: string; // one-line description for cards + page intro
  upcoming: string[]; // what later pieces will add here
  piece: string; // which build piece delivers it
}

export const DATA_PREP_SECTIONS: DataPrepSection[] = [
  {
    key: "client",
    label: "Client data processor",
    href: "/data-prep/client",
    icon: "ph-user-list",
    blurb: "Clean a distributor's hand-prepared CRM export. Client values always win; website, Google and VIO only fill blanks.",
    upcoming: [
      "Upload + column mapping with saved templates",
      "Clean-up, address check and website discovery",
      "Emits the standard companies.csv + contacts.csv",
    ],
    piece: "Later phase",
  },
  {
    key: "local-search",
    label: "Local search processor",
    href: "/data-prep/local-search",
    icon: "ph-map-trifold",
    blurb: "Build a territory from Google Places: keyword × area search, 3-round coverage check, holdback of closed/excluded places.",
    upcoming: [
      "Search-list builder and Places discovery (deduped by Place ID)",
      "Website crawl, name check and AI contact extraction",
      "Within-source dedupe, priority score and unverified handling",
    ],
    piece: "Piece 18",
  },
  {
    key: "vio",
    label: "VIO processor",
    href: "/data-prep/vio",
    icon: "ph-truck",
    blurb: "Roll up vehicles-in-operation into companies, resolve truncated/abbreviated VIO names, and attribute industry via SIC mapping.",
    upcoming: [
      "VIO roll-up (name + address + ZIP) and SIC → industry mapping",
      "Official-name resolution (Places → website) for truncated names",
      "Standard-format output",
    ],
    piece: "Later phase",
  },
  {
    key: "merge",
    label: "Data merger",
    href: "/data-prep/merge",
    icon: "ph-git-merge",
    blurb: "Combine cleaned sources into one record per company — the heavy cross-source matching, with shared-identifier guards.",
    upcoming: [
      "Record-linkage across sources (library chosen in the pilot)",
      "Shared-domain / shared-phone guards (MG-4)",
      "Company-ID resync carry-through for platform export",
    ],
    piece: "Later phase",
  },
  {
    key: "review",
    label: "Review panel",
    href: "/data-prep/review",
    icon: "ph-clipboard-text",
    blurb: "Work the review queues: list confirmations, identity/name checks, contact spot-checks and preview errors.",
    upcoming: [
      "M2 list confirmations · M4 identity/name",
      "M5 contact spot-check · M6 preview errors",
      "Per-queue decisions feed back into a run",
    ],
    piece: "Piece 19",
  },
  {
    key: "export",
    label: "Export",
    href: "/data-prep/export",
    icon: "ph-export",
    blurb: "Download the import-ready companies.csv + contacts.csv for a run, plus the CSV audit export.",
    upcoming: [
      "Dashboard of runs with their status + timings",
      "Standard-format export (companies.csv + contacts.csv)",
      "CSV audit export (AU-1)",
    ],
    piece: "Piece 19",
  },
];

export const sectionByKey = (key: string): DataPrepSection | undefined =>
  DATA_PREP_SECTIONS.find((s) => s.key === key);
