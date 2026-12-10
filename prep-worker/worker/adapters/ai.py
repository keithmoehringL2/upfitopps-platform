"""AI adapters. Stub (offline) + Anthropic (real)."""

from __future__ import annotations

import json
import os

from .base import AiProvider, AiRequest, AiResult

# Default model; overridable per request or via PREP_AI_MODEL. A capable,
# cost-reasonable default for extraction; the pilot sets the final model in the
# settings version.
DEFAULT_AI_MODEL = os.environ.get("PREP_AI_MODEL", "claude-sonnet-5-5")


class StubAi:
    """Deterministic, offline. Returns an empty-but-valid JSON object so callers
    that expect JSON (name band, contact extraction) can run without an API key."""

    def complete(self, request: AiRequest) -> AiResult:
        return AiResult(
            text=json.dumps({"stub": True, "purpose": request.purpose}),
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
