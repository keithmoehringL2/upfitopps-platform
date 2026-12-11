"""AI adapters. Stub (offline) + Anthropic (real)."""

from __future__ import annotations

import json
import os

from .base import AiProvider, AiRequest, AiResult

# Default (Pass A / cheaper) model and the stronger Pass B model, overridable per
# request or via env. The pilot sets the final models in the settings version.
DEFAULT_AI_MODEL = os.environ.get("PREP_AI_MODEL", "claude-sonnet-5-5")
STRONG_AI_MODEL = os.environ.get("PREP_AI_MODEL_STRONG", "claude-opus-4-8")


def _stub_people() -> list[dict]:
    return [
        {
            "first_name": "Jane", "last_name": "Doe", "title_as_written": "President",
            "role_category": "owner", "current_status": "current",
            "evidence_quote": "Jane Doe, President", "evidence_url": "",
        },
        {
            "first_name": "John", "last_name": "Senior", "title_as_written": "Founder (1975–2001)",
            "role_category": "owner", "current_status": "historical",
            "evidence_quote": "founded by John Senior", "evidence_url": "",
        },
    ]


class StubAi:
    """Deterministic, offline. Returns purpose-shaped JSON so the name-band and
    contact-extraction flows run without an API key. name_check → unsure (routes
    to review); contacts_* → a canned current owner + a historical founder."""

    def complete(self, request: AiRequest) -> AiResult:
        purpose = request.purpose or ""
        if purpose == "name_check":
            payload: dict = {
                "same_business": "unsure", "relationship": "division",
                "name": "", "evidence": "", "evidence_url": "",
            }
        elif purpose.startswith("contacts"):
            payload = {"people": _stub_people()}
            if purpose.endswith("pass_a"):
                payload.update({"services": [], "locations": [], "areas_served": []})
        elif purpose == "site_location":
            # Offline no-op: report no usable site location so the record keeps
            # its Google values (never fabricate an address). Real matching needs
            # the Anthropic adapter.
            payload = {"locations_on_site": False, "match_found": False, "matched": {}}
        else:
            payload = {"stub": True, "purpose": purpose}
        return AiResult(
            text=json.dumps(payload),
            model="stub",
            input_tokens=0,
            output_tokens=0,
            raw={"adapter": "stub"},
        )


class AnthropicAi:
    """Real adapter — Anthropic Messages API. Reads ANTHROPIC_API_KEY from the
    environment. Token counts are returned for the ai_calls cost ledger."""

    def __init__(self) -> None:
        self._api_key = os.environ.get("ANTHROPIC_API_KEY", "")

    def complete(self, request: AiRequest) -> AiResult:
        from anthropic import Anthropic  # lazy so stub-only runs need no SDK

        client = Anthropic(api_key=self._api_key)
        model = request.model or DEFAULT_AI_MODEL
        message = client.messages.create(
            model=model,
            max_tokens=request.max_tokens,
            system=request.system or None,
            messages=[{"role": "user", "content": request.prompt}],
        )
        text = "".join(block.text for block in message.content if getattr(block, "type", "") == "text")
        usage = message.usage
        return AiResult(
            text=text,
            model=model,
            input_tokens=getattr(usage, "input_tokens", 0),
            output_tokens=getattr(usage, "output_tokens", 0),
            raw={"adapter": "anthropic", "id": message.id},
        )


def _assert_impl() -> None:
    _a: AiProvider = StubAi()
    _b: AiProvider = AnthropicAi()
    del _a, _b
