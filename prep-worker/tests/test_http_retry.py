"""Pure unit tests for worker.adapters.http_retry. Run: python3 -m tests.test_http_retry"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx  # noqa: E402

from worker.adapters.http_retry import call_with_retry, should_retry  # noqa: E402

passed = 0
failed = 0


def check(name, got, want):
    global passed, failed
    if got == want:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {name}\n   got:  {got!r}\n   want: {want!r}")


def status_error(code):
    req = httpx.Request("POST", "https://example.test/")
    return httpx.HTTPStatusError("x", request=req, response=httpx.Response(code, request=req))


check("connect timeout retries", should_retry(httpx.ConnectTimeout("handshake")), True)
check("read timeout retries", should_retry(httpx.ReadTimeout("slow")), True)
check("429 retries", should_retry(status_error(429)), True)
check("503 retries", should_retry(status_error(503)), True)
check("403 does not retry", should_retry(status_error(403)), False)
check("400 does not retry", should_retry(status_error(400)), False)
check("other error does not retry", should_retry(ValueError("x")), False)

# a timeout then success: one wait, result returned
sleeps = []
calls = {"n": 0}


def flaky():
    calls["n"] += 1
    if calls["n"] == 1:
        raise httpx.ConnectTimeout("handshake")
    return "ok"


check("recovers after timeout", call_with_retry(flaky, "t", waits=(2, 5), sleep=sleeps.append), "ok")
check("waited once", sleeps, [2])

# always failing: retries every wait, then raises the last error
sleeps = []


def down():
    raise httpx.ConnectTimeout("down")


try:
    call_with_retry(down, "t", waits=(2, 5), sleep=sleeps.append)
    check("gives up", "no raise", "raise")
except httpx.ConnectTimeout:
    check("gives up", "raise", "raise")
check("waited each time", sleeps, [2, 5])

# a 403 fails at once with no wait
sleeps = []
try:
    call_with_retry(lambda: (_ for _ in ()).throw(status_error(403)), "t", waits=(2, 5), sleep=sleeps.append)
except httpx.HTTPStatusError:
    pass
check("403 no wait", sleeps, [])

print(f"\n{passed} passed, {failed} failed")
sys.exit(0 if failed == 0 else 1)
