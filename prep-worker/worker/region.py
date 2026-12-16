"""Keep Google Places hits inside the region being researched.

A Places text search for "Roman Roofing, Conroe, TX" can rank a Roman Roofing
in Florida first. Every Places hit is now checked against the run's target
states (1-2, picked on New run). A run without target states falls back to the
record's own state. A hit outside the allowed states is never used.
"""

from __future__ import annotations

import re
from typing import Iterable, Optional

from . import cleanup

# "…, Houston, TX 77080, USA" / "…, Houston, TX, USA"
_STATE_IN_ADDR = re.compile(r",\s*([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?\s*,\s*(?:USA|United States)\s*$")


def valid_state(raw: Optional[str]) -> str:
    """The 2-letter code for raw if it is a real US state, else ""."""
    s = cleanup.normalize_state(raw)
    return s if s in cleanup._STATE_ABBRS else ""


def target_states(raw: Optional[Iterable]) -> set[str]:
    """The run's target states (prep_runs.target_states), cleaned."""
    if not raw or isinstance(raw, str):
        return set()
    return {s for s in (valid_state(str(v)) for v in raw) if s}


def allowed_states(run_states: set[str], record_state: Optional[str]) -> set[str]:
    """Run's states when set; else the record's own state; else empty (no check)."""
    if run_states:
        return set(run_states)
    s = valid_state(record_state)
    return {s} if s else set()


def address_state(formatted_address: Optional[str]) -> str:
    """The state code in a Google formatted address, or ""."""
    m = _STATE_IN_ADDR.search((formatted_address or "").strip())
    return m.group(1) if m else ""


def in_region(formatted_address: Optional[str], allowed: set[str]) -> bool:
    """True when the hit may be used: no region to check, or its state is allowed.
    A hit with no readable state is rejected when a region is set."""
    if not allowed:
        return True
    return address_state(formatted_address) in allowed
