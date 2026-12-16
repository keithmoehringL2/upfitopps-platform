// Dev-only: create (or reset) a local manager login for the seeded Truck Colors
// distributor, so the manager portal at localhost:3000/login can be opened
// without knowing anyone's real password. Safe to re-run; it only touches this
// one test user. Never point this at production.
//
//   npm run dev:manager
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db/client";
import { user } from "../lib/db/schema";
import { hashPassword } from "../lib/auth/password";
import { SEED_IDS as ID } from "./seed-ids";

const EMAIL = "manager@truckcolors.test";
// Same dev-only password the seed gives its demo users (see scripts/seed.ts).
const PASSWORD = "upfit1234";

(async () => {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to run in production");
  const db = getDb();
  const passwordHash = await hashPassword(PASSWORD);
  const [existing] = await db
    .select({ id: user.id })
    .from(user)
    .where(and(eq(user.email, EMAIL), eq(user.distributorId, ID.distTruck)))
    .limit(1);
  if (existing) {
    await db
      .update(user)
      .set({ passwordHash, role: "manager", status: "active", updatedAt: new Date() })
      .where(eq(user.id, existing.id));
    console.log(`Reset password for ${EMAIL}`);
  } else {
    await db.insert(user).values({
      email: EMAIL,
      name: "Dev Manager",
      role: "manager",
      distributorId: ID.distTruck,
      passwordHash,
      status: "active",
    });
    console.log(`Created ${EMAIL} (manager, Truck Colors)`);
  }
  process.exit(0);
})();
