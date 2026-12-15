"""LS-1…LS-4 search helpers: pure geometry + classification (no DB, no network).

build_area_cells splits a territory (center + radius) into a grid of smaller
cells, each searched at cell_radius so Google's ~60-result cap is not hit.
build_search_list crosses the industry keywords with the cells. classify_place
decides keep vs holdback (permanently closed, or an excluded place type).
"""

from __future__ import annotations

import math

# A permanently-closed business is held back (LS-4). Temporarily closed is kept.
CLOSED_STATUSES = {"CLOSED_PERMANENTLY"}

_M_PER_DEG_LAT = 111_320.0


def meters_to_lat_deg(m: float) -> float:
    return m / _M_PER_DEG_LAT


def meters_to_lng_deg(m: float, lat: float) -> float:
    return m / (_M_PER_DEG_LAT * max(0.01, math.cos(math.radians(lat))))


def build_area_cells(center_lat: float, center_lng: float, radius_m: float, cell_radius_m: float) -> list[tuple[float, float]]:
    """Grid of cell centers covering the disc. Cells are spaced one cell-radius
    apart (so neighbours overlap and leave no gap) and kept when the cell centre
    is within the territory radius. Always returns at least the centre."""
    if cell_radius_m <= 0:
        return [(round(center_lat, 6), round(center_lng, 6))]
    step = cell_radius_m
    n = int(math.ceil(radius_m / step)) if radius_m > 0 else 0
    cells: list[tuple[float, float]] = []
    for i in range(-n, n + 1):
        for j in range(-n, n + 1):
            dx, dy = i * step, j * step
            if math.hypot(dx, dy) <= radius_m:
                lat = center_lat + meters_to_lat_deg(dy)
                lng = center_lng + meters_to_lng_deg(dx, center_lat)
                cells.append((round(lat, 6), round(lng, 6)))
    return cells or [(round(center_lat, 6), round(center_lng, 6))]


def build_search_list(keywords: list[str], cells: list[tuple[float, float]]) -> list[tuple[str, float, float]]:
    """Each keyword × each cell → (keyword, lat, lng)."""
    out: list[tuple[str, float, float]] = []
    for kw in keywords:
        for (lat, lng) in cells:
            out.append((kw, lat, lng))
    return out


def classify_place(types, business_status: str, excluded_types: set) -> tuple[str, str]:
    """Return ("keep", "") or ("hold", reason). Permanently closed and excluded
    place types are held back (LS-4)."""
    if (business_status or "").upper() in CLOSED_STATUSES:
        return ("hold", "closed")
    for t in (types or ()):
        if t in excluded_types:
            return ("hold", "excluded_place_type")
    return ("keep", "")
