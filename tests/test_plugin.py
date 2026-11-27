"""Run with: pytest tests  (needs fastapi, httpx, pyyaml)"""
import importlib.util
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent


def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture()
def env(tmp_path, monkeypatch):
    sys.modules.pop("hermes_constants", None)
    bot = tmp_path / "profiles" / "demo-bot"
    bot.mkdir(parents=True)
    cfg = "model: demo-model\nagent:\n  max_turns: 25\n  disabled_toolsets: [terminal]\nmcp_servers:\n  notion:\n    url: https://example.invalid/mcp\n  github:\n    command: npx\n"
    (tmp_path / "config.yaml").write_text("model: root-model\n")
    (bot / "config.yaml").write_text(cfg)
    (bot / "SOUL.md").write_text("# Demo Bot\n")
    monkeypatch.setenv("HERMES_HOME", str(bot))
    hooks = load("capmon_hooks", "__init__.py")
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    api = load("capmon_api", "dashboard/plugin_api.py")
    app = FastAPI()
    app.include_router(api.router)
    monkeypatch.setenv("HERMES_HOME", str(bot))
    return hooks, TestClient(app), bot


def test_register_registers_both_hooks(env):
    hooks, _, _ = env
    seen = []

    class Ctx:
        def register_hook(self, name, fn):
            seen.append(name)

    hooks.register(Ctx())
    assert seen == ["pre_tool_call", "post_tool_call"]


def test_running_then_recorded_per_mcp_server(env):
    hooks, client, _ = env
    call = dict(tool_name="mcp__notion__search", args={}, tool_call_id="1", session_id="s")
    assert hooks.on_pre_tool_call(**call) is None
    state = client.get("/state", params={"p": "demo-bot"}).json()
    assert [a["server"] for a in state["active"]] == ["notion"]
    hooks.on_post_tool_call(**call, status="ok", duration_ms=120)
    hooks.on_post_tool_call(tool_name="web_search", tool_call_id="2", status="error", error_message="boom")
    state = client.get("/state", params={"p": "demo-bot"}).json()
    rows = {m["name"]: m for m in state["mcp"]}
    assert state["active"] == []
    assert rows["notion"]["calls"] == 1 and rows["notion"]["last_tool"] == "mcp__notion__search"
    assert rows["github"].get("calls", 0) == 0
    assert [r["status"] for r in state["recent"]] == ["error", "ok"]


def test_wrapped_tool_call_counts_for_its_server(env):
    hooks, client, _ = env
    hooks.on_post_tool_call(tool_name="tool_call", args={"name": "mcp__github__list_issues"}, tool_call_id="3", status="ok")
    rows = {m["name"]: m for m in client.get("/state", params={"p": "demo-bot"}).json()["mcp"]}
    assert rows["github"]["calls"] == 1


def test_capabilities_and_profile_facts(env):
    _, client, _ = env
    state = client.get("/state", params={"p": "demo-bot"}).json()
    tools = {t["name"]: t["enabled"] for t in state["toolsets"]}
    assert tools["terminal"] is False and tools["web"] is True
    assert state["title"] == "Demo Bot" and state["model"] == "demo-model" and state["max_turns"] == 25
    assert client.get("/profiles").json() == {"profiles": ["default", "demo-bot"]}


@pytest.mark.parametrize("bad", ["../etc", "a/b", "nope"])
def test_rejects_bad_profile(env, bad):
    _, client, _ = env
    assert client.get("/state", params={"p": bad}).status_code in (400, 404)


def test_hooks_never_raise(env, monkeypatch):
    hooks, _, _ = env
    monkeypatch.setattr(hooks, "_update", lambda fn: (_ for _ in ()).throw(OSError("disk full")))
    assert hooks.on_pre_tool_call(tool_name="x") is None
    assert hooks.on_post_tool_call(tool_name="x") is None
