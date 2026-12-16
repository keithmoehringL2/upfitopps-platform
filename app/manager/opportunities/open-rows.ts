import { localDay } from "@/lib/manager/timezone";

export type OpenSort = { by: "age" | "opened"; dir: "asc" | "desc" };

/**
 * Open-opportunities table rows: adds days open (whole local days since
 * created; 0 = opened today), optionally keeps only those open more than 30
 * days, and sorts by days open or opened date.
 */
export function openRowsView<T extends { id: string; createdAt: Date }>(
  rows: T[],
  tz: string,
  sort: OpenSort,
  staleOnly: boolean,
  now = new Date(),
): (T & { daysOpen: number })[] {
  const today = Date.parse(`${localDay(now, tz)}T00:00:00Z`);
  return rows
    .map((row) => ({
      ...row,
      daysOpen: Math.round((today - Date.parse(`${localDay(row.createdAt, tz)}T00:00:00Z`)) / 86_400_000),
    }))
    .filter((row) => !staleOnly || row.daysOpen > 30)
    .sort((a, b) => {
      // Days open and opened date are the same order, mirrored. Same-day ties
      // fall back to exact created time, then id.
      const older = a.createdAt.getTime() - b.createdAt.getTime(); // < 0: a is older
      const d = sort.by === "age" ? -older : older;
      return (sort.dir === "asc" ? d : -d) || a.id.localeCompare(b.id);
    });
}
