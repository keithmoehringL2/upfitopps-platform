// Seed the prep database's settings version 1 + reference lists from
// prep-worker/seed/. Run with: npm run db:seed:prep   (add -- --force to create
// the next version even if one exists).
//
// Needs PREP_DATABASE_URL (the separate prep Neon DB) and the prep migration
// applied (npm run db:migrate:prep).

import { join } from "node:path";

import { getPrepDb } from "@/lib/db/prep-client";
import { parseSeedData, seedPrep } from "@/lib/db/prep-seed";

async function main() {
  const force = process.argv.includes("--force");
  const seedDir = join(process.cwd(), "prep-worker", "seed");

  const data = parseSeedData(seedDir);
  console.log(
    `Parsed seed: ${data.industries.length} industries, ${data.sicMappings.length} SIC mappings, ` +
      `${data.nameWords.length} name words, ${data.freeMailDomains.length} free-mail domains.`,
  );

  const db = getPrepDb();
  const result = await seedPrep(db, data, { force });

  if (result === null) {
    console.log("A settings version already exists; nothing seeded. Use -- --force to add a new version.");
    return;
  }
  console.log(
    `Seeded settings version ${result.version} (${result.versionId}):`,
    JSON.stringify(result.counts),
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
