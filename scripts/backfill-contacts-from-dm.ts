// One-off migration: turn each company's single legacy decision-maker
// (company.decision_maker jsonb) into a real contact row (isDecisionMaker=true).
// Idempotent — skips when a matching contact already exists. Run once after the
// contact-table migration:
//
//   npx tsx --env-file=.env.local scripts/backfill-contacts-from-dm.ts
import { getDb } from "../lib/db/client";
import { company, contact } from "../lib/db/schema";
import { and, eq, isNotNull } from "drizzle-orm";

type LegacyDm = { name?: string; title?: string | null; phone?: string | null; email?: string | null; notes?: string | null };

function splitName(name: string): { first: string; last: string | null } {
  const parts = name.trim().split(/\s+/);
  if (parts.length <= 1) return { first: parts[0] ?? name.trim(), last: null };
  return { first: parts[0], last: parts.slice(1).join(" ") };
}

async function main() {
  const db = getDb();
  const rows = await db
    .select({ id: company.id, distributorId: company.distributorId, ownerUserId: company.ownerUserId, dm: company.decisionMaker })
    .from(company)
    .where(isNotNull(company.decisionMaker));

  let created = 0;
  let skipped = 0;
  for (const r of rows) {
    const dm = (r.dm ?? {}) as LegacyDm;
    const name = (dm.name ?? "").trim();
    if (!name) { skipped++; continue; }

    // Idempotency: skip if this company already has a contact with the same
    // email (when present) or the same full name.
    const existing = await db.select({ id: contact.id, firstName: contact.firstName, lastName: contact.lastName, email: contact.email })
      .from(contact).where(eq(contact.companyId, r.id));
    const { first, last } = splitName(name);
    const dupe = existing.some((c) =>
      (dm.email && c.email && c.email.toLowerCase() === dm.email.toLowerCase()) ||
      (`${c.firstName} ${c.lastName ?? ""}`.trim().toLowerCase() === `${first} ${last ?? ""}`.trim().toLowerCase()),
    );
    if (dupe) { skipped++; continue; }

    await db.insert(contact).values({
      distributorId: r.distributorId,
      companyId: r.id,
      firstName: first,
      lastName: last,
      email: dm.email?.trim() || null,
      phone: dm.phone?.trim() || null,
      title: dm.title?.trim() || null,
      isDecisionMaker: true,
      notes: dm.notes?.trim() || null,
      createdByUserId: r.ownerUserId,
    });
    created++;
  }

  console.log(`Backfill complete: ${rows.length} companies with a legacy decision-maker · ${created} contacts created · ${skipped} skipped (blank or already present)`);
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
