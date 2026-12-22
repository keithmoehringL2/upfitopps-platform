import { ForgotPasswordScreen } from "@/app/forgot-password/screen";

// Served at admin.<root>/forgot-password (rewritten by proxy.ts).
export default function Page() {
  return <ForgotPasswordScreen area="admin" />;
}
