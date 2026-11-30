"use client";

import { useEffect } from "react";

// Full browser navigation (not a client-side route change). On the admin and
// portal subdomains, paths only resolve correctly when the request goes through
// proxy.ts, which a server-action redirect skips — see lib/auth/actions.ts.
export function useHardNavWhen(done: boolean | undefined, to: string) {
  useEffect(() => {
    if (done) window.location.assign(to);
  }, [done, to]);
}

/** A sign-out button: runs the server action, then fully loads `to`. */
export function SignOutButton({
  action,
  to = "/login",
  className,
  style,
  children = "Sign out",
}: {
  action: () => Promise<void>;
  to?: string;
  className?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}) {
  return (
    <form
      action={async () => {
        await action();
        window.location.assign(to);
      }}
    >
      <button type="submit" className={className} style={style}>
        {children}
      </button>
    </form>
  );
}
