"""HTTP API for the Capability Monitor: /api/plugins/capabilities-monitor/..."""
import json
import os
import time
from pathlib import Path

from fastapi import APIRouter, HTTPException

router = APIRouter()
def _hermes_home():
    try:
        from hermes_constants import get_hermes_home
        return Path(get_hermes_home())
    except ImportError:
        return Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")


HOME_ENV = _hermes_home()
ROOT = HOME_ENV.parent.parent if HOME_ENV.parent.name == "profiles" else HOME_ENV
HOST_PROFILE = HOME_ENV.name if HOME_ENV.parent.name == "profiles" else "default"

# Toolset -> tools, as listed by Hermes 0.23 (/api/tools/toolsets). Display only.
TOOLSETS = {
    "web": ["web_search", "web_extract"], "browser": ["browser_cdp", "browser_dialog", "browser_exec", "browser_vault"],
    "terminal": ["terminal", "process_manage"], "file": ["read_file", "write_file", "patch", "search_files"],
    "code_execution": ["execute_code"], "vision": ["vision_analyze"], "video": ["video_analyze"],
    "image_gen": ["image_generate"], "video_gen": ["video_generate", "xai_video_edit", "xai_video_extend"],
    "x_search": ["x_search"], "tts": ["text_to_speech"], "stt": [], "skills": ["skills_list", "skill_view", "skill_manage"],
    "todo": ["todo_list"], "kanban": ["kanban_create", "kanban_list", "kanban_show", "kanban_comment", "kanban_complete"],
    "memory": ["memory"], "session_search": ["session_search"], "connections": ["manage_connections"],
    "clarify": ["clarify"], "delegation": ["delegate_task"], "cronjob": ["cronjob_manage"],
    "discord": ["discord"], "discord_admin": ["discord_admin"], "computer_use": ["computer_use"],
    "a2a": ["a2a_call", "a2a_discover", "a2a_list"],
}
OFF_BY_DEFAULT = {"x_search", "kanban", "context_engine", "a2a"}


def _home(profile):
    if not profile or profile == "default":
        return ROOT
    if "/" in profile or ".." in profile:
        raise HTTPException(400, "bad profile")
    p = ROOT / "profiles" / profile
    if not (p / "config.yaml").exists():
        raise HTTPException(404, "unknown profile")
    return p



def _load_yaml(text):
    """PyYAML, or ruamel.yaml when the plugin host's environment has no PyYAML."""
    try:
        import yaml
    except ImportError:
        from ruamel.yaml import YAML
        return YAML(typ="safe").load(text)
    return yaml.safe_load(text)


def _yaml(path):
    try:
        return _load_yaml(path.read_text()) or {}
    except Exception:
        return {}


@router.get("/profiles")
def profiles():
    base = ROOT / "profiles"
    names = ["default"] + (sorted(p.name for p in base.iterdir() if (p / "config.yaml").exists()) if base.is_dir() else [])
    return {"profiles": names}


@router.get("/state")
def state(p: str = ""):
    # "profile" is consumed by Hermes' profile routing, so the explicit choice is "p".
    profile = p or HOST_PROFILE
    home = _home(profile)
    cfg = _yaml(home / "config.yaml")
    agent = cfg.get("agent") or {}
    disabled = set(agent.get("disabled_toolsets") or [])
    toolsets = [{"name": n, "tools": t, "enabled": n not in disabled and n not in OFF_BY_DEFAULT}
                for n, t in TOOLSETS.items()]
    st = {}
    try:
        st = json.loads((home / "cache" / "capabilities_monitor.json").read_text())
    except Exception:
        pass
    mcp_cfg = cfg.get("mcp_servers") or {}
    mcp = []
    for name, c in mcp_cfg.items():
        c = c or {}
        row = {"name": name, "enabled": c.get("enabled", True) is not False,
               "transport": "http" if c.get("url") else "stdio", "auth": c.get("auth")}
        row.update((st.get("mcp") or {}).get(name, {}))
        mcp.append(row)
    for name, row in (st.get("mcp") or {}).items():
        if name not in mcp_cfg:
            mcp.append({"name": name, "enabled": True, "transport": "plugin/connector", **row})
    model = cfg.get("model")
    plugins = cfg.get("plugins") or {}
    soul = ""
    try:
        for line in (home / "SOUL.md").read_text().splitlines():
            if line.startswith("# "):
                soul = line[2:].strip()
                break
    except Exception:
        pass
    soul = (soul or ("Hermes" if profile == "default" else profile))[:80]
    return {
        "profile": profile, "title": soul, "now": time.time(),
        "model": model if isinstance(model, str) else (model or {}).get("default"),
        "memory_provider": (cfg.get("memory") or {}).get("provider") or "built-in",
        "max_turns": agent.get("max_turns"),
        "approvals": {"memory": (cfg.get("memory") or {}).get("write_approval"),
                      "skills": (cfg.get("skills") or {}).get("write_approval"),
                      "mode": (cfg.get("approvals") or {}).get("mode")},
        "plugins_enabled": plugins.get("enabled") or [],
        "toolsets": toolsets, "mcp": mcp,
        "active": list((st.get("active") or {}).values()),
        "recent": (st.get("recent") or [])[:25],
        "tools": st.get("tools") or {},
        "updated_at": st.get("updated_at"),
    }
