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
    assert client.get("/profiles").json()["profiles"] == ["default", "demo-bot"]


@pytest.mark.parametrize("bad", ["../etc", "a/b", "nope"])
def test_rejects_bad_profile(env, bad):
    _, client, _ = env
    assert client.get("/state", params={"p": bad}).status_code in (400, 404)


def test_hooks_never_raise(env, monkeypatch):
    hooks, _, _ = env
    monkeypatch.setattr(hooks, "_update", lambda fn: (_ for _ in ()).throw(OSError("disk full")))
    assert hooks.on_pre_tool_call(tool_name="x") is None
    assert hooks.on_post_tool_call(tool_name="x") is None


# ---------------- v0.2 ----------------
import json as _json
import sqlite3
import time as _time
import types


def _fake_hermes(monkeypatch, home):
    """Stand-ins for the Hermes config helpers the plugin calls, writing home/config.yaml."""
    import yaml

    def load_config():
        return yaml.safe_load((home / "config.yaml").read_text()) or {}

    def save_config(cfg, **_):
        (home / "config.yaml").write_text(yaml.safe_dump(cfg))

    def get_disabled_skills(cfg):
        return set((cfg.get("skills") or {}).get("disabled") or [])

    def save_disabled_skills(cfg, disabled):
        cfg.setdefault("skills", {})["disabled"] = sorted(disabled)
        save_config(cfg)

    def write_mcp_server_enabled(server, on):
        server["enabled"] = bool(on)

    mods = {"hermes_cli": types.ModuleType("hermes_cli"), "hermes_cli.config": types.ModuleType("hermes_cli.config"),
            "hermes_cli.skills_config": types.ModuleType("hermes_cli.skills_config"),
            "tools": types.ModuleType("tools"), "tools.mcp_tool_common": types.ModuleType("tools.mcp_tool_common")}
    mods["hermes_cli.config"].load_config = load_config
    mods["hermes_cli.config"].save_config = save_config
    mods["hermes_cli.skills_config"].get_disabled_skills = get_disabled_skills
    mods["hermes_cli.skills_config"].save_disabled_skills = save_disabled_skills
    mods["tools.mcp_tool_common"].write_mcp_server_enabled = write_mcp_server_enabled
    for k, v in mods.items():
        monkeypatch.setitem(sys.modules, k, v)


@pytest.fixture()
def bot_host(tmp_path, monkeypatch):
    """API module loaded as the demo bot's own plugin host (editable)."""
    bot = tmp_path / "profiles" / "demo-bot"
    (bot / "skills" / "writing" / "copy").mkdir(parents=True)
    (bot / "skills" / "writing" / "copy" / "SKILL.md").write_text("---\nname: copywriting\ndescription: Write copy\n---\nbody")
    (bot / "skills" / "apple" / "notes").mkdir(parents=True)
    (bot / "skills" / "apple" / "notes" / "SKILL.md").write_text("---\nname: apple-notes\nplatforms: [plan9]\n---\n")
    (bot / "skills" / ".usage.json").write_text(_json.dumps({"copywriting": {"use_count": 4, "last_used_at": "2026-11-27T10:00:00+00:00", "patch_count": 1, "pinned": True, "state": "active"}}))
    (bot / "skills" / ".curator_ledger.jsonl").write_text(_json.dumps({"ts": "2026-11-27T11:00:00+00:00", "actor": "curator", "action": "patch", "skill": "copywriting"}) + "\n")
    (bot / "config.yaml").write_text("model: m\nagent:\n  disabled_toolsets: [terminal]\nmcp_servers:\n  notion:\n    url: https://example.invalid\n")
    (tmp_path / "config.yaml").write_text("model: root\n")
    (bot / "cron").mkdir()
    (bot / "cron" / "jobs.json").write_text(_json.dumps({"jobs": [{"name": "daily", "state": "scheduled", "schedule": {"display": "0 9 * * *"}, "last_status": "error", "failure_streak": 2}]}))
    (bot / "pending" / "skills").mkdir(parents=True)
    (bot / "pending" / "skills" / "a.json").write_text("{}")
    now = _time.time()
    con = sqlite3.connect(bot / "state.db")
    con.execute("CREATE TABLE sessions (id TEXT, started_at REAL, model TEXT, input_tokens INT, output_tokens INT, cache_read_tokens INT, api_call_count INT, estimated_cost_usd REAL)")
    con.executemany("INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?)", [("a", now - 60, "big", 1000, 200, 3000, 4, 0.0), ("b", now - 86400 * 2, "small", 500, 50, 0, 2, 0.0)])
    con.commit(); con.close()
    _fake_hermes(monkeypatch, bot)
    monkeypatch.setenv("HERMES_HOME", str(bot))
    sys.modules.pop("hermes_constants", None)
    api = load("capmon_api_bot", "dashboard/plugin_api.py")
    app = FastAPI(); app.include_router(api.router)
    return TestClient(app), bot


def test_usage_routines_pending_and_skills(bot_host):
    client, _ = bot_host
    s = client.get("/state").json()
    assert s["editable"] is True and s["profile"] == "demo-bot"
    assert s["usage"]["today"]["input_tokens"] == 1000 and s["usage"]["today"]["cache_hit_pct"] == 75.0
    assert s["usage"]["week"]["input_tokens"] == 1500 and len(s["usage"]["days"]) == 2
    assert s["routines"][0]["failure_streak"] == 2 and s["pending"] == {"memory": 0, "skills": 1}
    assert [x["name"] for x in s["skills"]] == ["copywriting"]  # other-OS skill hidden
    sk = s["skills"][0]
    assert (sk["name"], sk["use_count"], sk["patch_count"], sk["pinned"]) == ("copywriting", 4, 1, True)
    assert s["skill_events"][0]["skill"] == "copywriting" and s["skill_events"][0]["kind"] == "patch"
    assert {t["name"]: t["state"] for t in s["toolsets"]}["terminal"] == "blocked"


def test_save_and_undo_use_hermes_writers(bot_host):
    client, bot = bot_host
    r = client.post("/save", json={"disabled_toolsets": ["terminal", "browser", "not-a-toolset"], "mcp_enabled": {"notion": False}, "skills_disabled": ["copywriting"]})
    assert r.status_code == 200, r.text
    cfg = bot.joinpath("config.yaml").read_text()
    assert "browser" in cfg and "not-a-toolset" not in cfg and "enabled: false" in cfg and "copywriting" in cfg
    s = client.get("/state").json()
    assert s["backup_available"] and not s["skills"][0]["enabled"]
    assert client.post("/reset").status_code == 200
    cfg = bot.joinpath("config.yaml").read_text()
    assert "browser" not in cfg and "copywriting" not in cfg and "enabled: true" in cfg
    assert client.post("/reset").status_code == 404


def test_save_refuses_other_profile(bot_host):
    client, _ = bot_host
    assert client.post("/save", params={"p": "someone-else"}, json={}).status_code == 409


def test_fleet_lists_every_profile(bot_host):
    client, _ = bot_host
    rows = {r["profile"]: r for r in client.get("/fleet").json()["rows"]}
    assert set(rows) == {"default", "demo-bot"}
    assert rows["demo-bot"]["routines_failing"] == 1 and rows["demo-bot"]["pending"] == 1
    assert rows["demo-bot"]["tokens_today"] == 1200


def test_skill_loads_are_recorded(env):
    hooks, client, _ = env
    hooks.on_post_tool_call(tool_name="skill_view", args={"name": "copywriting"}, tool_call_id="9", status="ok")
    s = client.get("/state", params={"p": "demo-bot"}).json()
    assert s["skills_loaded"]["copywriting"]["loads"] == 1
    assert s["recent"][0]["skill"] == "copywriting"
    assert any(e["kind"] == "used" and e["skill"] == "copywriting" for e in s["skill_events"])
