// Local-day helpers for manager reports. The manager's browser reports its IANA
// time zone in the `tz` cookie (app/manager/timezone-sync.tsx); daily charts
// group activity by calendar day in that zone. Falls back to UTC when unset or
// invalid (e.g. the scheduled summary email, which has no browser).

export const TZ_COOKIE = "tz";

/** A usable IANA time zone, or "UTC". */
export function safeTimeZone(tz: string | undefined | null): string {
  if (!tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

/** Calendar day (YYYY-MM-DD) of an instant in the given time zone. */
export function localDay(d: Date, tz: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** The last `n` local days, oldest first, ending today in `tz`. */
export function lastLocalDays(n: number, tz: string): string[] {
  const today = new Date(`${localDay(new Date(), tz)}T00:00:00Z`);
  return Array.from({ length: n }, (_, i) =>
    new Date(today.getTime() - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10),
  );
}

/** A lower bound safely before the start of the oldest of the last `n` local
 *  days in any zone (UTC±14), for the DB query; rows are then bucketed by day. */
export function sinceForLastDays(n: number): Date {
  return new Date(Date.now() - (n + 1) * 86_400_000);
}

// ---------------------------------------------------------------------------
// Report ranges for headline numbers: rolling 30 days, this calendar month, or
// last calendar month — all in the manager's time zone.

export type ReportRange = "30d" | "month" | "lastmonth";
export const REPORT_RANGES: { key: ReportRange; label: string }[] = [
  { key: "30d", label: "Last 30 days" },
  { key: "month", label: "This month" },
  { key: "lastmonth", label: "Last month" },
];
export const DEFAULT_RANGE: ReportRange = "month";

export function parseRange(v?: string): ReportRange {
  return REPORT_RANGES.some((r) => r.key === v) ? (v as ReportRange) : DEFAULT_RANGE;
}

/** Offset (ms) of `tz` from UTC at instant `t`. */
function tzOffset(t: number, tz: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(t)).map((x) => [x.type, x.value]),
  );
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUTC - Math.floor(t / 1000) * 1000;
}

/** The instant local midnight starts on `day` (YYYY-MM-DD) in `tz`. */
export function startOfLocalDay(day: string, tz: string): Date {
  const guess = Date.parse(`${day}T00:00:00Z`);
  let t = guess - tzOffset(guess, tz);
  t = guess - tzOffset(t, tz); // second pass settles DST edges
  return new Date(t);
}

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Bounds for a report range. `fromDay`/`toDay` are local calendar days
 * (inclusive from, exclusive to) for date columns like close_date; `start`/
 * `end` are the matching instants for timestamp columns. `label` reads
 * naturally after a metric name ("last 30 days", "this month", "November").
 */
export function rangeBounds(range: ReportRange, tz: string, now = new Date()) {
  const today = localDay(now, tz);
  const firstOfMonth = `${today.slice(0, 8)}01`;
  let fromDay: string;
  let toDay: string;
  let label: string;
  if (range === "30d") {
    fromDay = addDays(today, -29);
    toDay = addDays(today, 1);
    label = "last 30 days";
  } else if (range === "month") {
    fromDay = firstOfMonth;
    toDay = addDays(today, 1);
    label = "this month";
  } else {
    const d = new Date(Date.parse(`${firstOfMonth}T00:00:00Z`));
    d.setUTCMonth(d.getUTCMonth() - 1);
    fromDay = d.toISOString().slice(0, 10);
    toDay = firstOfMonth;
    label = d.toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
  }
  return { fromDay, toDay, start: startOfLocalDay(fromDay, tz), end: startOfLocalDay(toDay, tz), label };
}

// ---------------------------------------------------------------------------
// Date-closed filter for the Closed opportunities table.

export type ClosedPreset = "" | "30d" | "month" | "lastmonth" | "3m" | "year" | "custom";
export const CLOSED_PRESETS: { key: ClosedPreset; label: string }[] = [
  { key: "", label: "Any time" },
  { key: "30d", label: "Last 30 days" },
  { key: "month", label: "This month" },
  { key: "lastmonth", label: "Last month" },
  { key: "3m", label: "Last 3 months" },
  { key: "year", label: "This year" },
  { key: "custom", label: "Custom dates…" },
];

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Local-day bounds for a closed-date preset: `fromDay` inclusive, `toDay`
 * exclusive; either may be absent (open-ended). "Last 3 months" is the same
 * day three months ago through today. Custom takes inclusive from/to days.
 */
export function closedDateBounds(
  preset: string | undefined,
  tz: string,
  from?: string,
  to?: string,
  now = new Date(),
): { fromDay?: string; toDay?: string } {
  const today = localDay(now, tz);
  const tomorrow = addDays(today, 1);
  switch (preset) {
    case "30d":
    case "month":
    case "lastmonth": {
      const b = rangeBounds(preset, tz, now);
      return { fromDay: b.fromDay, toDay: b.toDay };
    }
    case "3m": {
      const d = new Date(Date.parse(`${today}T00:00:00Z`));
      d.setUTCMonth(d.getUTCMonth() - 3);
      return { fromDay: d.toISOString().slice(0, 10), toDay: tomorrow };
    }
    case "year":
      return { fromDay: `${today.slice(0, 4)}-01-01`, toDay: tomorrow };
    case "custom":
      return {
        fromDay: from && ISO_DAY.test(from) ? from : undefined,
        toDay: to && ISO_DAY.test(to) ? addDays(to, 1) : undefined,
      };
    default:
      return {};
  }
}
