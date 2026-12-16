import { cookies } from "next/headers";
import { TZ_COOKIE, safeTimeZone } from "./timezone";

/** The manager's time zone for this request (from the browser cookie), or UTC. */
export async function requestTimeZone(): Promise<string> {
  const jar = await cookies();
  return safeTimeZone(jar.get(TZ_COOKIE)?.value);
}
