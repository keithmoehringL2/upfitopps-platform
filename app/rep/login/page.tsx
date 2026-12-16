import { redirect } from "next/navigation";

// Reps now sign in with a password on the shared /login page. Keep this path
// as a redirect so old bookmarks and links still work.
export default async function RepLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  redirect(error === "link" ? "/login?error=link" : "/login");
}
