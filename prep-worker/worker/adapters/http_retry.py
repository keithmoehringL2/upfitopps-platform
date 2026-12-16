"""Retry wrapper for calls to paid APIs (Google Places, Smarty).

One dropped connection or slow TLS handshake to an API used to fail the whole
run job, which then started over from the top and paid for every lookup again.
A network error, a 429 or a 5xx is now tried again a few times with a short
wait before it is allowed to fail the job. Other 4xx (a bad key, a bad request)
fail at once: trying again would not help.
"""

from __future__ import annotations

import logging
import time
from typing import Callable, Sequence

log = logging.getLogger(__name__)

DEFAULT_WAITS: tuple[float, ...] = (2.0, 5.0, 15.0)


def should_retry(exc: BaseException) -> bool:
    import httpx  # lazy

    if isinstance(exc, httpx.HTTPStatusError):
        code = exc.response.status_code
        return code == 429 or code >= 500
    return isinstance(exc, httpx.TransportError)


def call_with_retry(
    fn: Callable[[], "object"],
    what: str,
    waits: Sequence[float] = DEFAULT_WAITS,
    sleep: Callable[[float], None] = time.sleep,
):
    """Run fn(); on a retryable error wait waits[i] seconds and try again.
    After len(waits) retries the last error is raised."""
    for attempt in range(len(waits) + 1):
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001
            if attempt >= len(waits) or not should_retry(exc):
                raise
            log.warning("%s failed (%r); retrying in %.0fs", what, exc, waits[attempt])
            sleep(waits[attempt])
