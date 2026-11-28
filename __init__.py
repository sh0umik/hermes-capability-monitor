"""Capability Monitor: records tool activity per profile.

pre_tool_call / post_tool_call write a small JSON state file in the active
profile's home (cache/capabilities_monitor.json). The dashboard API in
dashboard/plugin_api.py reads it together with the profile's config.
"""
import json
import logging
import os
import threading
import time
from pathlib import Path

log = logging.getLogger(__name__)
_LOCK = threading.Lock()
_RECENT = 60
_ACTIVE_TTL = 1800  # drop "running" entries older than 30 min (crashed turns)


def _home():
    """The active profile's Hermes home (profile-aware), with an env fallback for tests."""
    try:
        from hermes_constants import get_hermes_home
        return Path(get_hermes_home())
    except ImportError:
        return Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")


def _profile(home):
    return home.name if home.parent.name == "profiles" else "default"


def _norm(s):
    return str(s or "").lower().replace("-", "_")



def _load_yaml(text):
    """PyYAML, or ruamel.yaml when the plugin host's environment has no PyYAML."""
    try:
        import yaml
    except ImportError:
        from ruamel.yaml import YAML
        return YAML(typ="safe").load(text)
    return yaml.safe_load(text)


def _mcp_servers(home):
    try:
        cfg = _load_yaml((home / "config.yaml").read_text()) or {}
        return list((cfg.get("mcp_servers") or {}).keys())
    except Exception:
        return []


def _resolve(tool_name, args, home):
    """Return (real_tool_name, mcp_server_or_None). Unwraps tool_call meta-calls."""
    name = tool_name or "?"
    if name in ("tool_call", "tool_describe") and isinstance(args, dict):
        inner = args.get("name") or args.get("tool") or args.get("tool_name")
        if inner:
            name = str(inner)
    low = _norm(name)
    for srv in _mcp_servers(home):
        n = _norm(srv)
        for pre in (f"mcp__{n}__", f"mcp_{n}_", f"{n}__", f"{n}."):
            if low.startswith(pre):
                return name, srv
    if low.startswith("mcp__"):
        parts = name.split("__")
        if len(parts) >= 3:
            return name, parts[1]
    if low.startswith("connectors__"):
        parts = name.split("__")
        if len(parts) >= 3:
            return name, "connector:" + parts[1]
    return name, None


def _load(path):
    try:
        return json.loads(path.read_text())
    except Exception:
        return {}


def _save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, separators=(",", ":")))
    os.replace(tmp, path)


def _update(fn):
    home = _home()
    path = home / "cache" / "capabilities_monitor.json"
    with _LOCK:
        st = _load(path)
        st.setdefault("tools", {})
        st.setdefault("mcp", {})
        st.setdefault("active", {})
        st.setdefault("recent", [])
        fn(st, home)
        now = time.time()
        st["active"] = {k: v for k, v in st["active"].items() if now - v.get("started_at", now) < _ACTIVE_TTL}
        st["profile"] = _profile(home)
        st["updated_at"] = now
        _save(path, st)


def _key(kw):
    return str(kw.get("tool_call_id") or f"{kw.get('session_id')}:{kw.get('tool_name')}")


def on_pre_tool_call(**kw):
    try:
        def fn(st, home):
            real, srv = _resolve(kw.get("tool_name"), kw.get("args"), home)
            st["active"][_key(kw)] = {"tool": real, "server": srv, "started_at": time.time(),
                                      "session_id": kw.get("session_id")}
        _update(fn)
    except Exception as e:  # never break a tool call
        log.debug("capabilities-monitor pre hook: %s", e)
    return None


def on_post_tool_call(**kw):
    try:
        def fn(st, home):
            real, srv = _resolve(kw.get("tool_name"), kw.get("args"), home)
            st["active"].pop(_key(kw), None)
            now = time.time()
            status = kw.get("status") or "ok"
            ms = kw.get("duration_ms")
            t = st["tools"].setdefault(real, {"calls": 0, "errors": 0})
            t.update(calls=t["calls"] + 1, last_at=now, last_status=status, last_ms=ms, server=srv)
            if status != "ok":
                t["errors"] += 1
                t["last_error"] = str(kw.get("error_message") or kw.get("error_type") or status)[:200]
            if srv:
                m = st["mcp"].setdefault(srv, {"calls": 0, "errors": 0})
                m.update(calls=m["calls"] + 1, last_tool=real, last_at=now, last_status=status, last_ms=ms)
                if status != "ok":
                    m["errors"] += 1
                    m["last_error"] = str(kw.get("error_message") or status)[:200]
            skill = None
            args = kw.get("args") if isinstance(kw.get("args"), dict) else {}
            if real in ("skill_view", "skill_manage", "skills_view") and status == "ok":
                skill = args.get("name") or args.get("skill")
                if skill:
                    sk = st.setdefault("skills", {}).setdefault(str(skill), {"loads": 0})
                    sk.update(loads=sk["loads"] + 1, last_at=now, last_session=kw.get("session_id"),
                              last_action=args.get("action") or ("view" if real != "skill_manage" else "manage"))
            st["recent"] = ([{"tool": real, "server": srv, "status": status, "ms": ms, "at": now, "skill": skill,
                              "session_id": kw.get("session_id")}] + st["recent"])[:_RECENT]
            st["last"] = st["recent"][0]
        _update(fn)
    except Exception as e:
        log.debug("capabilities-monitor post hook: %s", e)
    return None


def register(ctx):
    ctx.register_hook("pre_tool_call", on_pre_tool_call)
    ctx.register_hook("post_tool_call", on_post_tool_call)
