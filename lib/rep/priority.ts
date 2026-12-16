/** Display a priority score: "4.0" → "4", "3.4" stays "3.4", null → "—". */
export function fmtPriority(score: string | null | undefined): string {
  if (score == null) return "—";
  const n = parseFloat(score);
  return Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(1)) : score;
}
