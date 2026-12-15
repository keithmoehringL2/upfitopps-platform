"""SH-11 priority score: seven yes/no signals → 1..5, with a one-line reason.

Pure (no DB, no network). The handler supplies whatever signals it has; the
merger re-scores on the combined signals later.
"""

from __future__ import annotations

# Signal key → human label for the explanation line.
SIGNAL_LABELS = {
    "vio_fleet": "VIO fleet record",
    "commercial_address": "commercial address",
    "website_fresh_mobile": "website updated <12mo and mobile-ready",
    "team_3plus": "3+ named team members",
    "services_5plus": "5+ services",
    "areas_3plus": "3+ areas served",
    "reviews_20plus": "20+ Google reviews",
}


def priority_signals(
    *,
    vio_fleet: bool = False,
    commercial_address: bool = False,
    website_fresh_mobile: bool = False,
    team_count: int = 0,
    services_count: int = 0,
    areas_count: int = 0,
    review_count: int = 0,
) -> tuple[int, dict, str]:
    """Return (score 1..5, signals dict, one-line explanation)."""
    signals = {
        "vio_fleet": bool(vio_fleet),
        "commercial_address": bool(commercial_address),
        "website_fresh_mobile": bool(website_fresh_mobile),
        "team_3plus": team_count >= 3,
        "services_5plus": services_count >= 5,
        "areas_3plus": areas_count >= 3,
        "reviews_20plus": review_count >= 20,
    }
    n = sum(1 for v in signals.values() if v)
    if n == 0:
        score = 1
    elif n == 1:
        score = 2
    elif n == 2:
        score = 3
    elif n <= 4:  # 3 or 4
        score = 4
    else:  # 5+
        score = 5
    present = [SIGNAL_LABELS[k] for k, v in signals.items() if v]
    explanation = f"{n} signal{'s' if n != 1 else ''}: " + (", ".join(present) if present else "none")
    return score, signals, explanation
