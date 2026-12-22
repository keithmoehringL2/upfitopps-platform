import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  emailVerificationToken as tokenTable,
  session as sessionTable,
  user as userTable,
} from "@/lib/db/schema";
import { hashPassword } from "./password";

// Password setup / reset tokens, for every role. A random token travels in the
// emailed link; only its SHA-256 hash is stored, with purpose "password_reset".
// Single-use and time-limited.
const SETUP_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours for first-time setup

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Mint a password-setup token for a user; returns the raw token for the link. */
export async function createPasswordSetupToken(userId: string, ttlMs = SETUP_TTL_MS): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await getDb()
    .insert(tokenTable)
    .values({
      userId,
      tokenHash: hashToken(token),
      purpose: "password_reset",
      expiresAt: new Date(Date.now() + ttlMs),
    });
  return token;
}

/**
 * Use a setup/reset token to set a password. In one transaction: consume the
 * token (the single UPDATE matches only an unused, unexpired one), save the
 * password, void the user's other outstanding links, and sign out every
 * existing session. Returns the user, or null when the link is no good.
 */
export async function setPasswordWithToken(
  token: string,
  password: string,
): Promise<{ id: string; role: (typeof userTable.$inferSelect)["role"] } | null> {
  if (!token) return null;
  const passwordHash = await hashPassword(password);
  return getDb().transaction(async (tx) => {
    const now = new Date();
    const [used] = await tx
      .update(tokenTable)
      .set({ consumedAt: now })
      .where(
        and(
          eq(tokenTable.tokenHash, hashToken(token)),
          eq(tokenTable.purpose, "password_reset"),
          isNull(tokenTable.consumedAt),
          gt(tokenTable.expiresAt, now),
        ),
      )
      .returning({ userId: tokenTable.userId });
    if (!used) return null;

    const [u] = await tx
      .update(userTable)
      .set({ passwordHash, updatedAt: now })
      .where(eq(userTable.id, used.userId))
      .returning({ id: userTable.id, role: userTable.role });
    await tx
      .update(tokenTable)
      .set({ consumedAt: now })
      .where(
        and(
          eq(tokenTable.userId, used.userId),
          eq(tokenTable.purpose, "password_reset"),
          isNull(tokenTable.consumedAt),
        ),
      );
    await tx
      .update(sessionTable)
      .set({ revokedAt: now })
      .where(and(eq(sessionTable.userId, used.userId), isNull(sessionTable.revokedAt)));
    return u ?? null;
  });
}
