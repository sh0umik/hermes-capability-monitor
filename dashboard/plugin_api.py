"""HTTP API for the Capability Monitor: /api/plugins/capabilities-monitor/...

Read endpoints work for any profile (``?p=<profile>``). Write endpoints only act
on the profile whose plugin host serves the request (send ``?profile=<name>`` so
Hermes routes the call there); they use Hermes' own config writers.
"""
import json
import os
import sqlite3
import time
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException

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
STUCK_AFTER_S = 300


def _load_yaml(text):
    """PyYAML, or ruamel.yaml when the plugin host's environment has no PyYAML."""
    try:
        import yaml
    except ImportError:
        from ruamel.yaml import YAML
        return YAML(typ="safe").load(text)
    return yaml.safe_load(text)


def _home(profile):
    if not profile or profile == "default":
        return ROOT
    if "/" in profile or ".." in profile:
        raise HTTPException(400, "bad profile")
    p = ROOT / "profiles" / profile
    if not (p / "config.yaml").exists():
        raise HTTPException(404, "unknown profile")
    return p


def _yaml(path):
    try:
        return _load_yaml(path.read_text()) or {}
    except Exception:
        return {}


def _config(profile, home):
    """Hermes' own loader when this host serves that profile, else the YAML file."""
    if profile == HOST_PROFILE:
        try:
            from hermes_cli.config import load_config
            return load_config()
        except Exception:
            pass
    return _yaml(home / "config.yaml")


def _platform_on(cfg):
    """Toolsets Hermes turns on for the CLI/desktop platform, before agent.disabled_toolsets."""
    try:
        from hermes_cli.tools_config import _get_platform_tools
        return set(_get_platform_tools(cfg, "cli", include_default_mcp_servers=False))
    except Exception:
        return {n for n in TOOLSETS if n not in OFF_BY_DEFAULT}


def _toolsets(cfg):
    blocked = set((cfg.get("agent") or {}).get("disabled_toolsets") or [])
    plat = _platform_on(cfg)
    out = []
    for name, tools in TOOLSETS.items():
        if name in blocked:
            state = "blocked"
        elif name in plat:
            state = "on"
        else:
            state = "off_in_hermes"  # off in Hermes' Tools settings, not by this profile's block list
        out.append({"name": name, "tools": tools, "enabled": state == "on", "state": state})
    return out


def _platform_ok(platforms):
    if not platforms:
        return True
    import sys
    here = {"darwin": {"macos", "darwin", "mac", "osx"}, "linux": {"linux"}, "win32": {"windows", "win32", "win"}}.get(sys.platform, {sys.platform})
    items = [platforms] if isinstance(platforms, str) else list(platforms)
    return any(str(x).lower() in here for x in items)


def _skills(cfg, home):
    try:
        from hermes_cli.skills_config import get_disabled_skills
        disabled = set(get_disabled_skills(cfg))
    except Exception:
        disabled = set((cfg.get("skills") or {}).get("disabled") or [])
    found = []
    base = home / "skills"
    try:
        usage = json.loads((base / ".usage.json").read_text())
    except Exception:
        usage = {}
    if base.is_dir():
        for md in base.glob("**/SKILL.md"):
            name, desc = md.parent.name, ""
            try:
                head = md.read_text()[:1500]
                if head.startswith("---"):
                    meta = _load_yaml(head.split("---", 2)[1]) or {}
                    name = str(meta.get("name") or name)
                    desc = str(meta.get("description") or "")[:160]
                    if not _platform_ok(meta.get("platforms")):
                        continue  # Hermes hides skills for other operating systems
            except Exception:
                pass
            category = md.parent.parent.name if md.parent.parent != base else ""
            u = usage.get(name) or usage.get(md.parent.name) or {}
            found.append({"name": name, "category": category, "description": desc, "enabled": name not in disabled,
                          "use_count": u.get("use_count", 0), "last_used_at": u.get("last_used_at"),
                          "patch_count": u.get("patch_count", 0), "pinned": bool(u.get("pinned") or u.get("locked")),
                          "hermes_state": u.get("state")})
    found.sort(key=lambda s: (not s["enabled"], -(s["use_count"] or 0), s["category"], s["name"].lower()))
    return found


def _skill_events(home, st, limit=15):
    """When skills were applied (this plugin's hooks) and changed (Hermes' skill ledger)."""
    events = [{"kind": "used", "skill": r["skill"], "at": r.get("at"), "session_id": r.get("session_id")}
              for r in (st.get("recent") or []) if r.get("skill")]
    try:
        lines = (home / "skills" / ".curator_ledger.jsonl").read_text().splitlines()[-limit:]
        for line in lines:
            e = json.loads(line)
            ts = e.get("ts")
            try:
                import datetime
                at = datetime.datetime.fromisoformat(ts).timestamp()
            except Exception:
                at = None
            events.append({"kind": e.get("action") or "changed", "skill": e.get("skill"), "at": at, "actor": e.get("actor")})
    except Exception:
        pass
    events.sort(key=lambda e: -(e.get("at") or 0))
    return events[:limit]


def _state(home):
    try:
        return json.loads((home / "cache" / "capabilities_monitor.json").read_text())
    except Exception:
        return {}


def _usage(home, days=7):
    """Token use from Hermes' own session database. Provider- and router-independent."""
    db = home / "state.db"
    empty = {"available": False, "days": [], "today": {}, "week": {}, "by_model": []}
    if not db.exists():
        return empty
    try:
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=2)
        cols = {r[1] for r in con.execute("PRAGMA table_info(sessions)")}
        want = ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "reasoning_tokens",
                "api_call_count", "tool_call_count", "estimated_cost_usd"]
        have = [c for c in want if c in cols]
        if "started_at" not in cols or not have:
            return empty
        since = time.time() - days * 86400
        sums = ", ".join(f"COALESCE(SUM({c}),0)" for c in have)
        rows = con.execute(
            f"SELECT date(started_at,'unixepoch','localtime') d, COUNT(*), {sums} FROM sessions WHERE started_at >= ? GROUP BY d ORDER BY d",
            (since,)).fetchall()
        by_model = []
        if "model" in cols:
            by_model = [{"model": m or "?", "sessions": n, "input_tokens": i or 0, "output_tokens": o or 0}
                        for m, n, i, o in con.execute(
                            "SELECT model, COUNT(*), SUM(input_tokens), SUM(output_tokens) FROM sessions "
                            "WHERE started_at >= ? GROUP BY model ORDER BY SUM(input_tokens) DESC LIMIT 8", (since,))]
        con.close()
    except Exception:
        return empty

    def pack(r):
        d = {"sessions": r[1]}
        d.update({c: r[2 + i] for i, c in enumerate(have)})
        inp, cached = d.get("input_tokens", 0), d.get("cache_read_tokens", 0)
        d["cache_hit_pct"] = round(100 * cached / (inp + cached), 1) if (inp + cached) else None
        return d

    day_rows = [{"day": r[0], **pack(r)} for r in rows]
    week = {}
    for r in day_rows:
        for k, v in r.items():
            if isinstance(v, (int, float)) and k != "cache_hit_pct":
                week[k] = week.get(k, 0) + v
    inp, cached = week.get("input_tokens", 0), week.get("cache_read_tokens", 0)
    week["cache_hit_pct"] = round(100 * cached / (inp + cached), 1) if (inp + cached) else None
    today = time.strftime("%Y-%m-%d")
    return {"available": True, "days": day_rows, "today": next((r for r in day_rows if r["day"] == today), {}),
            "week": week, "by_model": by_model}


def _routines(home):
    try:
        data = json.loads((home / "cron" / "jobs.json").read_text())
    except Exception:
        return []
    jobs = data if isinstance(data, list) else data.get("jobs", [])
    out = []
    for j in jobs:
        if not isinstance(j, dict):
            continue
        sched = j.get("schedule") or {}
        out.append({"name": j.get("name") or j.get("id"), "state": j.get("state") or ("active" if j.get("enabled") else "paused"),
                    "schedule": sched.get("display") if isinstance(sched, dict) else str(sched),
                    "next_run_at": j.get("next_run_at"), "last_run_at": j.get("last_run_at"),
                    "last_status": j.get("last_status"), "last_error": (str(j.get("last_error") or "")[:200] or None),
                    "failure_streak": j.get("failure_streak") or 0})
    return out


def _pending(home):
    out = {}
    for kind in ("memory", "skills"):
        d = home / "pending" / kind
        out[kind] = len(list(d.glob("*.json"))) if d.is_dir() else 0
    return out


def _title(home, profile):
    try:
        for line in (home / "SOUL.md").read_text().splitlines():
            if line.startswith("# "):
                return line[2:].strip()[:80]
    except Exception:
        pass
    return "Hermes" if profile == "default" else profile


def _activity(st, now):
    active = list((st.get("active") or {}).values())
    for a in active:
        a["stuck"] = now - (a.get("started_at") or now) > STUCK_AFTER_S
    tools = st.get("tools") or {}
    calls = sum(t.get("calls", 0) for t in tools.values())
    errors = sum(t.get("errors", 0) for t in tools.values())
    day_ago = now - 86400
    recent_day = [r for r in (st.get("recent") or []) if (r.get("at") or 0) >= day_ago]
    top = sorted(({"tool": k, **v} for k, v in tools.items()), key=lambda t: -t.get("calls", 0))[:8]
    slow = sorted((t for t in top if t.get("last_ms")), key=lambda t: -(t.get("last_ms") or 0))[:3]
    return {"active": active, "calls": calls, "errors": errors,
            "errors_24h": sum(1 for r in recent_day if r.get("status") not in ("ok", None)),
            "calls_24h": len(recent_day), "top_tools": top, "slowest": slow}


@router.get("/profiles")
def profiles():
    base = ROOT / "profiles"
    names = ["default"] + (sorted(p.name for p in base.iterdir() if (p / "config.yaml").exists()) if base.is_dir() else [])
    return {"profiles": names, "host_profile": HOST_PROFILE}


@router.get("/state")
def state(p: str = ""):
    # "profile" is consumed by Hermes' profile routing, so the explicit choice is "p".
    profile = p or HOST_PROFILE
    home = _home(profile)
    cfg = _config(profile, home)
    agent = cfg.get("agent") or {}
    st = _state(home)
    now = time.time()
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
    act = _activity(st, now)
    return {
        "profile": profile, "title": _title(home, profile), "now": now, "editable": profile == HOST_PROFILE,
        "model": model if isinstance(model, str) else (model or {}).get("default"),
        "memory_provider": (cfg.get("memory") or {}).get("provider") or "built-in",
        "max_turns": agent.get("max_turns"),
        "approvals": {"memory": (cfg.get("memory") or {}).get("write_approval"),
                      "skills": (cfg.get("skills") or {}).get("write_approval"),
                      "mode": (cfg.get("approvals") or {}).get("mode")},
        "plugins_enabled": (cfg.get("plugins") or {}).get("enabled") or [],
        "toolsets": _toolsets(cfg), "mcp": mcp, "skills": _skills(cfg, home),
        "active": act["active"], "activity": {k: v for k, v in act.items() if k != "active"},
        "recent": (st.get("recent") or [])[:25],
        "skill_events": _skill_events(home, st), "skills_loaded": st.get("skills") or {},
        "usage": _usage(home), "routines": _routines(home), "pending": _pending(home),
        "updated_at": st.get("updated_at"),
        "backup_available": (home / "cache" / "capabilities_monitor.backup.json").exists(),
    }


@router.get("/fleet")
def fleet():
    """One summary row per profile for the all-bots view."""
    rows = []
    now = time.time()
    for name in profiles()["profiles"]:
        try:
            home = _home(name)
            cfg = _yaml(home / "config.yaml")
            st = _state(home)
            u = _usage(home, days=1)
            act = _activity(st, now)
            routines = _routines(home)
            model = cfg.get("model")
            rows.append({
                "profile": name, "title": _title(home, name),
                "model": model if isinstance(model, str) else (model or {}).get("default"),
                "running": len(act["active"]), "stuck": sum(1 for a in act["active"] if a.get("stuck")),
                "last_at": ((st.get("recent") or [{}])[0]).get("at"),
                "errors_24h": act["errors_24h"], "calls_24h": act["calls_24h"],
                "tokens_today": (u["today"] or {}).get("input_tokens", 0) + (u["today"] or {}).get("output_tokens", 0),
                "cache_hit_pct": (u["today"] or {}).get("cache_hit_pct"),
                "routines": len(routines), "routines_failing": sum(1 for r in routines if r["failure_streak"] or r["last_status"] in ("error", "failed", "blocked_config")),
                "pending": sum(_pending(home).values()),
                "mcp_servers": len(cfg.get("mcp_servers") or {}),
            })
        except HTTPException:
            continue
    return {"rows": rows, "now": now}


# ---------------- editing (this host's profile only) ----------------

BACKUP = "capabilities_monitor.backup.json"


def _require_host(profile):
    if (profile or HOST_PROFILE) != HOST_PROFILE:
        raise HTTPException(409, f"Send this request with ?profile={profile} so Hermes routes it to that profile")


def _snapshot(cfg):
    from hermes_cli.skills_config import get_disabled_skills
    return {"disabled_toolsets": sorted((cfg.get("agent") or {}).get("disabled_toolsets") or []),
            "mcp_enabled": {n: (c or {}).get("enabled", True) is not False for n, c in (cfg.get("mcp_servers") or {}).items()},
            "skills_disabled": sorted(get_disabled_skills(cfg))}


def _apply(cfg, change):
    from hermes_cli.skills_config import save_disabled_skills
    from tools.mcp_tool_common import write_mcp_server_enabled
    from hermes_cli.config import save_config
    if "disabled_toolsets" in change:
        names = [n for n in change["disabled_toolsets"] if n in TOOLSETS]
        cfg.setdefault("agent", {})["disabled_toolsets"] = sorted(set(names))
    for name, on in (change.get("mcp_enabled") or {}).items():
        server = (cfg.get("mcp_servers") or {}).get(name)
        if isinstance(server, dict):
            write_mcp_server_enabled(server, bool(on))
    if "skills_disabled" in change:
        save_disabled_skills(cfg, set(change["skills_disabled"]))  # saves the config itself
    else:
        save_config(cfg)


@router.post("/save")
def save(change: dict = Body(...), p: str = ""):
    _require_host(p)
    from hermes_cli.config import load_config
    cfg = load_config()
    before = _snapshot(cfg)
    (HOME_ENV / "cache").mkdir(parents=True, exist_ok=True)
    (HOME_ENV / "cache" / BACKUP).write_text(json.dumps({"saved_at": time.time(), "before": before}))
    _apply(cfg, change)
    after = _snapshot(load_config())
    return {"ok": True, "profile": HOST_PROFILE, "before": before, "after": after}


@router.post("/reset")
def reset(p: str = ""):
    _require_host(p)
    path = HOME_ENV / "cache" / BACKUP
    if not path.exists():
        raise HTTPException(404, "Nothing to undo")
    before = json.loads(path.read_text())["before"]
    from hermes_cli.config import load_config
    _apply(load_config(), before)
    path.unlink()
    return {"ok": True, "restored": before}
