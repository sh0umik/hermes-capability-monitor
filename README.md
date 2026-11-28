# Capability Monitor for Hermes Agent

One look at a Hermes profile: is it healthy, what may it do, what is it running, how many tokens does it use, and which skills and MCP servers does it actually use. Change its capabilities from the same page.

![Capability Monitor page](docs/images/page.png)

## What it shows

**Health line**: one sentence with a green, yellow or red dot, e.g. *Check · 4 MCP servers need sign-in · 10 memory/skill changes waiting for approval*. Each part jumps to its section.

| Section | What you see |
|---|---|
| Running now | Tool in flight with a live timer; calls running over 5 minutes are flagged as stuck |
| Waiting for your approval | Memory saves and skill changes queued by `write_approval` |
| Tools | Most-used tools, errors, last duration; the last 15 calls (skill loads show the skill name) |
| Token use | Input, output, cache read, cache-hit %, model calls and sessions for today and 7 days, a 7-day chart, and use per model. Read from Hermes' own session records, so it works with any provider or router. Cost shows *unknown* when Hermes has no price for the model |
| Context window | For the open chat: % used, compressions, and what fills it (`session.context_breakdown`) |
| MCP servers | One fixed row per server: live status from the gateway (connected · N tools / **needs sign-in** / failed / disabled), calls, last tool, last call, duration, result |
| Capabilities | Every toolset with an on/off switch |
| Skills | Every skill with an on/off switch, use count, last used, number of edits, pinned state; plus *Recently applied or changed* (loads seen by the hooks and edits from Hermes' skill ledger) |
| Routines | Schedule, state, next run, last run and result, failure streak |
| Parallel Chat | Shown when [Parallel Chat](https://github.com/sh0umik/hermes-parallel-chat) is installed: the bot's on/off switch and its recent side threads (question, state, time, whether the answer went to the main chat) |
| All bots | One row per profile: health, model, running, last active, tokens today, cache %, routines, failing, approvals, errors. Click a row to open that bot |

| Token use | MCP servers |
|---|---|
| ![Token use](docs/images/usage.png) | ![MCP servers](docs/images/mcp.png) |

![All bots](docs/images/fleet.png)

![Parallel Chat section](docs/images/parallel.png)

## Change capabilities

Flip any toolset, MCP server or skill switch. A save bar lists the pending changes:

![Save bar](docs/images/editor.png)

- **Save — applies to new chats**: writes the profile's config through Hermes' own config writers (`hermes_cli.config.save_config`, `hermes_cli.skills_config.save_disabled_skills`, `tools.mcp_tool_common.write_mcp_server_enabled`).
- **Save & restart now**: saves, then tells you to run **⌘K → Restart gateway** so running chats pick it up. A plugin cannot restart the gateway itself.
- **Undo last save** restores the previous values.

Toolset switches edit `agent.disabled_toolsets`. Toolsets that Hermes keeps off by default (`x_search`, `kanban`, `a2a`) show as *Hermes off*; turn those on in Hermes' own Tools settings.

![Skills](docs/images/skills.png)

## Where it appears

| Where | What |
|---|---|
| Sidebar → **Capability Monitor** | Full page: *This bot* (with a profile picker) and *All bots* |
| Right sidebar | A **Capability Monitor** tab for the bot you have open (on by default): health, running now, tools used, today's tokens, MCP servers, capabilities, skills used. Drag the tab to another zone like any Hermes pane, and drag its edge to resize |
| Status bar | Chip with the running tool, or `idle` |

<p><img src="docs/images/pane.png" width="300" alt="Docked pane"> <img src="docs/images/sidebar.png" width="300" alt="Sidebar entry"></p>

The page has two switches: **Show docked capability pane** and **Show status bar chip**.

## Install

Requires Hermes Agent 0.23.0 or newer.

```bash
hermes plugins install sh0umik/hermes-capability-monitor --enable
```

Hermes loads plugins per profile. Install and enable it in every profile you want to watch or edit:

```bash
hermes -p my-bot plugins install sh0umik/hermes-capability-monitor --enable
```

Restart the gateway so the hooks and API routes load. In Hermes Desktop or the web panel, turn on the plugin's desktop half under **Capabilities → Plugins**, then run **⌘K → Reload desktop plugins**.

## How it works

| Part | File | Job |
|---|---|---|
| Hooks | `__init__.py` | `pre_tool_call` / `post_tool_call` write `cache/capabilities_monitor.json` in the active profile's home |
| API | `dashboard/plugin_api.py` | `GET /state`, `/profiles`, `/fleet`; `POST /save`, `/reset` under `/api/plugins/capabilities-monitor/` |
| UI | `desktop/plugin.js` | Page, docked pane and status chip, using the Desktop plugin SDK only |

Reads take `?p=<profile>`. Writes act only on the profile whose plugin host serves the request, so the UI sends `?profile=<name>` and Hermes routes the call there.

## What it reads and writes

- **Reads** (per profile): `config.yaml`, the first `# ` heading of `SOUL.md`, skill front matter and `skills/.usage.json`, `skills/.curator_ledger.jsonl`, `cron/jobs.json`, the file count in `pending/memory` and `pending/skills`, and token totals from `state.db` (read-only). From the gateway: `mcp.servers.status` and `session.context_breakdown`.
- **Writes**: `cache/capabilities_monitor.json` (tool names, MCP server names, skill names, status, timing; never arguments or results). When you press Save: the profile's config via Hermes' writers, plus `cache/capabilities_monitor.backup.json` for Undo.
- **No network calls, no credentials, no shell commands, no telemetry.**

## Develop

```bash
python -m venv .venv && .venv/bin/pip install fastapi httpx pyyaml pytest
.venv/bin/pytest tests
```

## License

MIT
