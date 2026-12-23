"""BYOK AI proxy: OpenAI-compatible endpoints and local Ollama.

The key lives in the local SQLite settings table and never leaves the machine
except in the request to the endpoint the user configured.
"""
from __future__ import annotations

from typing import Any

import httpx

from app.local.store import LocalStore, get_store


class AIError(Exception):
    pass


class AIService:
    def __init__(self, store: LocalStore | None = None, client: httpx.Client | None = None):
        self.store = store or get_store()
        self._client = client

    def _http(self) -> httpx.Client:
        return self._client or httpx.Client(timeout=120.0)

    def _ollama_base(self, base_url: str) -> str:
        base = base_url.rstrip("/")
        if base.endswith("/v1"):
            base = base[: -len("/v1")]
        return base

    def status(self) -> dict[str, Any]:
        cfg = self.store.get_ai_config()
        return {
            "provider": cfg["provider"],
            "base_url": cfg["base_url"],
            "model": cfg["model"],
            "api_key_set": bool(cfg["api_key"]),
        }

    def list_models(self) -> list[str]:
        cfg = self.store.get_ai_config()
        client = self._http()
        own = self._client is None
        try:
            if cfg["provider"] == "ollama":
                url = self._ollama_base(cfg["base_url"]) + "/api/tags"
                r = client.get(url)
                r.raise_for_status()
                return [m.get("name", "") for m in r.json().get("models", []) if m.get("name")]
            url = cfg["base_url"].rstrip("/") + "/models"
            headers = {"Authorization": f"Bearer {cfg['api_key']}"} if cfg["api_key"] else {}
            r = client.get(url, headers=headers)
            r.raise_for_status()
            return [m.get("id", "") for m in r.json().get("data", []) if m.get("id")]
        except Exception as exc:
            raise AIError(f"Could not list models from {cfg['base_url']}: {exc}") from exc
        finally:
            if own:
                client.close()

    def chat(self, messages: list[dict[str, str]], system: str | None = None) -> dict[str, Any]:
        cfg = self.store.get_ai_config()
        if not cfg["base_url"]:
            raise AIError("No AI endpoint configured. Open Settings in the Local panel.")
        msgs = ([{"role": "system", "content": system}] if system else []) + list(messages)
        client = self._http()
        own = self._client is None
        try:
            if cfg["provider"] == "ollama":
                url = self._ollama_base(cfg["base_url"]) + "/api/chat"
                r = client.post(url, json={"model": cfg["model"], "messages": msgs, "stream": False})
                r.raise_for_status()
                data = r.json()
                content = (data.get("message") or {}).get("content", "")
                return {"content": content, "model": cfg["model"], "provider": "ollama"}
            url = cfg["base_url"].rstrip("/") + "/chat/completions"
            headers = {"Content-Type": "application/json"}
            if cfg["api_key"]:
                headers["Authorization"] = f"Bearer {cfg['api_key']}"
            r = client.post(url, headers=headers, json={"model": cfg["model"], "messages": msgs})
            r.raise_for_status()
            data = r.json()
            choices = data.get("choices") or []
            content = ""
            if choices:
                content = ((choices[0].get("message") or {}).get("content")) or ""
            return {"content": content, "model": data.get("model", cfg["model"]), "provider": cfg["provider"]}
        except httpx.HTTPStatusError as exc:
            detail = exc.response.text[:400] if exc.response is not None else ""
            raise AIError(f"AI endpoint returned {exc.response.status_code}: {detail}") from exc
        except Exception as exc:
            raise AIError(f"AI request failed: {exc}") from exc
        finally:
            if own:
                client.close()
