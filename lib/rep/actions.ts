"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { user as userTable } from "@/lib/db/schema";
import { createRepLoginToken } from "@/lib/auth/rep-token";
import { deleteSession } from "@/lib/auth/session";
import { getAuthContext } from "@/lib/auth/dal";
import { data } from "@/lib/db/gateway";
import { isOutcome } from "@/lib/rep/outcomes";

const IS_DEV = process.env.NODE_ENV !== "production";

/**
 * Who may work a company record (log outcomes, notes, contacts, opportunities).
 * Reps are limited to companies they own by the gateway; managers can work any
 * company in their distributor.
 */
function canWorkCompanies(ctx: { role: string }): boolean {
  return ctx.role === "rep" || ctx.role === "manager";
}

export type RepLinkState = { error?: string; sent?: boolean; devLink?: string };

/**
 * Passwordless rep login. In production this would email the magic link and
 * always return a generic "sent" message (no account enumeration). In dev, with
 * no mail provider wired up, it surfaces the link right on the page so you can
 * click through — the real token flow, minus the email hop.
 */
export async function requestRepLink(
  _prev: RepLinkState | undefined,
  formData: FormData,
): Promise<RepLinkState> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  if (!email) return { error: "Enter your email." };

  const rows = await getDb()
    .select()
    .from(userTable)
    .where(eq(userTable.email, email))
    .limit(1);
  const u = rows[0];
  const isActiveRep = u && u.role === "rep" && u.status === "active";

  if (isActiveRep) {
    const token = await createRepLoginToken(u.id);
    const h = await headers();
    const host =
      h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
    const proto = h.get("x-forwarded-proto") ?? (IS_DEV ? "http" : "https");
    const link = `${proto}://${host}/rep/auth?token=${token}`;
    console.log(`[rep-login] magic link for ${email}: ${link}`);
    // In production: await sendRepLoginEmail(email, link); then fall through.
    return IS_DEV ? { sent: true, devLink: link } : { sent: true };
  }

  // Unknown or non-rep address. Dev gets a helpful hint; prod stays generic.
  if (IS_DEV) {
    return {
      error: "No active rep with that email. Try rep1@truckcolors.test.",
    };
  }
  return { sent: true };
}

export type LogState = { error?: string; ok?: boolean; toast?: string };

const fmtDate = (iso: string) =>
  new Date(iso + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** Log an outcome against a prospect, then advance the rep back to their queue. */
export async function logOutcome(
  _prev: LogState | undefined,
  formData: FormData,
): Promise<LogState> {
  const ctx = await getAuthContext();
  if (!ctx || !canWorkCompanies(ctx)) {
    return { error: "You are not signed in." };
  }

  const companyId = String(formData.get("companyId") ?? "");
  const outcome = String(formData.get("outcome") ?? "");
  const note = String(formData.get("note") ?? "");
  const notInterested = formData.get("notInterested") === "1";
  const removeRaw = String(formData.get("remove") ?? "");
  const remove =
    removeRaw === "remove" || removeRaw === "dnc" ? removeRaw : null;
  const fuRaw = String(formData.get("followUpDays") ?? "");
  const followUpDays = fuRaw && Number.isFinite(Number(fuRaw)) ? Number(fuRaw) : null;

  if (!companyId || !isOutcome(outcome)) {
    return { error: "Pick an outcome." };
  }

  let result: Awaited<ReturnType<typeof data.logInteraction>>;
  try {
    result = await data.logInteraction(ctx, {
      companyId,
      outcome,
      note,
      notInterested,
      followUpDays,
      remove,
    });
  } catch {
    return {
      error: "Could not log that — the company may not be in your scope.",
    };
  }

  // Build the confirmation toast from what the log actually did.
  let toast = "Outcome logged.";
  if (remove === "dnc") toast = "Marked do-not-contact.";
  else if (remove === "remove") toast = "Removed from outreach.";
  else if (result.wrongNumber) toast = "Flagged — L2 Digital will review the number.";
  else if (result.parked && result.parkedUntil)
    toast = `Parked until ${fmtDate(result.parkedUntil)} — back in Prospects then.`;
  else if (result.followUpDate && result.followUpSource === "system")
    toast = `Default follow-up ${fmtDate(result.followUpDate)}.`;
  else if (result.followUpDate)
    toast = `Follow-up set for ${fmtDate(result.followUpDate)}.`;

  // The client toasts and navigates back to the queue on success (so the toast
  // survives the transition); revalidate so the queue shows the row as worked.
  revalidatePath("/rep");
  revalidatePath(`/manager/companies/${companyId}`);
  revalidatePath("/manager/companies");
  return { ok: true, toast };
}

export async function repLogout(): Promise<void> {
  await deleteSession();
  redirect("/rep/login");
}

/** Leaderboard for the Leaders panel — re-fetched client-side on period change. */
export async function getLeaderboardAction(
  period: "today" | "week" | "month",
): Promise<Awaited<ReturnType<typeof data.getLeaderboard>>> {
  const ctx = await getAuthContext();
  if (!ctx || ctx.role !== "rep") return null;
  return data.getLeaderboard(ctx, period);
}

// ───────────────────────── Company notes, contacts, opps ─────────────────

type RepResult = { ok?: true; error?: string };

export async function dismissMessageAction(messageId: string): Promise<RepResult> {
  const ctx = await getAuthContext();
  if (!ctx || ctx.role !== "rep") return { error: "You are not signed in as a rep." };
  try {
    await data.dismissMessage(ctx, messageId);
    revalidatePath("/rep");
    return { ok: true };
  } catch {
    return { error: "Could not dismiss the message." };
  }
}

export async function saveCompanyNotesAction(companyId: string, notes: string): Promise<RepResult> {
  const ctx = await getAuthContext();
  if (!ctx || !canWorkCompanies(ctx)) return { error: "You are not signed in." };
  try {
    await data.updateCompanyNotes(ctx, companyId, notes);
    revalidatePath(`/rep/company/${companyId}`);
    revalidatePath(`/manager/companies/${companyId}`);
    return { ok: true };
  } catch {
    return { error: "Could not save notes." };
  }
}

export type ContactFields = {
  firstName: string;
  lastName?: string;
  email?: string;
  phone?: string;
  title?: string;
  isDecisionMaker?: boolean;
  notes?: string;
};

export async function addContactAction(companyId: string, fields: ContactFields): Promise<RepResult & { id?: string }> {
  const ctx = await getAuthContext();
  if (!ctx || !canWorkCompanies(ctx)) return { error: "You are not signed in." };
  if (!fields.firstName.trim()) return { error: "Enter a first name." };
  try {
    const { id } = await data.addContact(ctx, companyId, fields);
    revalidatePath(`/rep/company/${companyId}`);
    revalidatePath(`/manager/companies/${companyId}`);
    revalidatePath("/manager");
    return { ok: true, id };
  } catch {
    return { error: "Could not add the contact." };
  }
}

export async function updateContactAction(contactId: string, companyId: string, fields: ContactFields): Promise<RepResult> {
  const ctx = await getAuthContext();
  if (!ctx || !canWorkCompanies(ctx)) return { error: "You are not signed in." };
  if (fields.firstName !== undefined && !fields.firstName.trim()) return { error: "Enter a first name." };
  try {
    await data.updateContact(ctx, contactId, fields);
    revalidatePath(`/rep/company/${companyId}`);
    revalidatePath(`/manager/companies/${companyId}`);
    revalidatePath("/manager");
    return { ok: true };
  } catch {
    return { error: "Could not save the contact." };
  }
}

export async function setContactDecisionMakerAction(contactId: string, companyId: string, isDecisionMaker: boolean): Promise<RepResult> {
  const ctx = await getAuthContext();
  if (!ctx || !canWorkCompanies(ctx)) return { error: "You are not signed in." };
  try {
    await data.setContactDecisionMaker(ctx, contactId, isDecisionMaker);
    revalidatePath(`/rep/company/${companyId}`);
    revalidatePath(`/manager/companies/${companyId}`);
    revalidatePath("/manager");
    return { ok: true };
  } catch {
    return { error: "Could not update the contact." };
  }
}

export async function removeContactAction(contactId: string, companyId: string): Promise<RepResult> {
  const ctx = await getAuthContext();
  if (!ctx || !canWorkCompanies(ctx)) return { error: "You are not signed in." };
  try {
    await data.removeContact(ctx, contactId);
    revalidatePath(`/rep/company/${companyId}`);
    revalidatePath(`/manager/companies/${companyId}`);
    revalidatePath("/manager");
    return { ok: true };
  } catch {
    return { error: "Could not remove the contact." };
  }
}

// ── "Add company": find an existing match, or create one for an owner ────────

export type NewCompanyFields = {
  name: string; website?: string; phone?: string; address?: string; city?: string; state?: string; zip?: string;
  industryPrimary?: string; totalVehicles?: number | null; truckCount?: number | null;
  vanCount?: number | null; fleetMix?: string;
};
export type CompanyMatch = Awaited<ReturnType<typeof data.findCompanyMatches>>["matches"][number];

export async function findCompanyMatchesAction(
  fields: NewCompanyFields,
): Promise<{ ok: true; matches: CompanyMatch[] } | { ok: false; error: string }> {
  const ctx = await getAuthContext();
  if (!ctx || ctx.role !== "rep") return { ok: false, error: "You are not signed in as a rep." };
  if (!fields.name.trim()) return { ok: false, error: "Enter a company name." };
  try {
    const { matches } = await data.findCompanyMatches(ctx, fields);
    return { ok: true, matches };
  } catch {
    return { ok: false, error: "Could not check for existing companies." };
  }
}

export async function createCompanyAction(
  fields: NewCompanyFields,
  ownerUserId: string,
): Promise<RepResult & { companyId?: string }> {
  const ctx = await getAuthContext();
  if (!ctx || ctx.role !== "rep") return { error: "You are not signed in as a rep." };
  if (!fields.name.trim()) return { error: "Enter a company name." };
  try {
    const { id } = await data.createCompanyByRep(ctx, fields, ownerUserId);
    revalidatePath("/rep");
    revalidatePath("/rep/companies");
    return { ok: true, companyId: id };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not create the company." };
  }
}

export async function assignCompanyAction(companyId: string, ownerUserId: string): Promise<RepResult> {
  const ctx = await getAuthContext();
  if (!ctx || ctx.role !== "rep") return { error: "You are not signed in as a rep." };
  try {
    await data.assignCompanyByRep(ctx, companyId, ownerUserId);
    revalidatePath("/rep");
    revalidatePath("/rep/companies");
    return { ok: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not assign the company." };
  }
}

// ───────────────────────── Opportunities ─────────────────────────────────

export type OpportunityFields = { name?: string; amount?: string | null; status?: "open" | "won" | "lost"; notes?: string };

export async function addOpportunityAction(companyId: string, fields: OpportunityFields): Promise<RepResult & { id?: string }> {
  const ctx = await getAuthContext();
  if (!ctx || !canWorkCompanies(ctx)) return { error: "You are not signed in." };
  try {
    const { id } = await data.addOpportunity(ctx, companyId, fields);
    revalidatePath(`/rep/company/${companyId}`);
    revalidatePath(`/manager/companies/${companyId}`);
    revalidatePath("/rep");
    revalidatePath("/manager");
    return { ok: true, id };
  } catch {
    return { error: "Could not add the opportunity." };
  }
}

export async function updateOpportunityAction(opportunityId: string, companyId: string, fields: OpportunityFields): Promise<RepResult> {
  const ctx = await getAuthContext();
  if (!ctx || !canWorkCompanies(ctx)) return { error: "You are not signed in." };
  try {
    await data.updateOpportunity(ctx, opportunityId, fields);
    revalidatePath(`/rep/company/${companyId}`);
    revalidatePath(`/manager/companies/${companyId}`);
    return { ok: true };
  } catch {
    return { error: "Could not save the opportunity." };
  }
}

export async function setOpportunityStatusAction(opportunityId: string, companyId: string, status: "open" | "won" | "lost"): Promise<RepResult> {
  const ctx = await getAuthContext();
  if (!ctx || !canWorkCompanies(ctx)) return { error: "You are not signed in." };
  try {
    await data.setOpportunityStatus(ctx, opportunityId, status);
    revalidatePath(`/rep/company/${companyId}`);
    revalidatePath(`/manager/companies/${companyId}`);
    revalidatePath("/rep");
    revalidatePath("/manager");
    return { ok: true };
  } catch {
    return { error: "Could not update the opportunity." };
  }
}

export async function removeOpportunityAction(opportunityId: string, companyId: string): Promise<RepResult> {
  const ctx = await getAuthContext();
  if (!ctx || !canWorkCompanies(ctx)) return { error: "You are not signed in." };
  try {
    await data.removeOpportunity(ctx, opportunityId);
    revalidatePath(`/rep/company/${companyId}`);
    revalidatePath(`/manager/companies/${companyId}`);
    revalidatePath("/rep");
    revalidatePath("/manager");
    return { ok: true };
  } catch {
    return { error: "Could not remove the opportunity." };
  }
}

export type OpportunityRow = Awaited<ReturnType<typeof data.listOpportunities>>["rows"][number];

export async function listOpportunitiesPageAction(companyId: string, offset: number): Promise<{ ok: true; rows: OpportunityRow[]; total: number } | { ok: false; error: string }> {
  const ctx = await getAuthContext();
  if (!ctx || !canWorkCompanies(ctx)) return { ok: false, error: "You are not signed in." };
  try {
    const { rows, total } = await data.listOpportunities(ctx, companyId, { limit: 10, offset });
    return { ok: true, rows, total };
  } catch {
    return { ok: false, error: "Could not load opportunities." };
  }
}

// ───────────────────────── Find by ZIP ───────────────────────────────────

export type ZipRow = Awaited<ReturnType<typeof data.searchCompaniesByZip>>[number];
type ZipResult = { ok: true; zip: string; results: ZipRow[] } | { ok: false; error: string };

export async function searchZipAction(zip: string): Promise<ZipResult> {
  const ctx = await getAuthContext();
  if (!ctx || ctx.role !== "rep") return { ok: false, error: "You are not signed in as a rep." };
  const z = zip.replace(/\D/g, "").slice(0, 5);
  if (z.length !== 5) return { ok: false, error: "Enter all five digits." };
  try {
    const results = await data.searchCompaniesByZip(ctx, z);
    return { ok: true, zip: z, results };
  } catch {
    return { ok: false, error: "Could not search that ZIP." };
  }
}
