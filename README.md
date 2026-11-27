# Capability Monitor for Hermes Agent

See what each Hermes profile is allowed to do, what it is running right now, and when each MCP server was last used.

![Capability Monitor page](docs/images/page.png)

## What it shows

- **Profile:** model, memory provider, step limit, and whether memory and skill writes need approval.
- **Running now:** the tool the bot is running, with a live timer.
- **MCP servers:** one fixed row per configured server, with call count, last tool, last call time, duration and result. A call to one server never overwrites another server's row.
- **Capabilities:** every toolset, allowed or blocked for this profile. Hover a toolset to see its tools.
- **Recent tool calls:** the last 25, with duration and result.

It appears in three places:

| Where | What |
|---|---|
| Sidebar → **Capability Monitor** | Full page with a profile picker |
| Right sidebar | Docked pane that follows the bot you have open (on by default) |
| Status bar | Chip with the running tool, or `idle` |

<p>
<img src="docs/images/pane.png" width="300" alt="Docked pane">
<img src="docs/images/sidebar.png" width="300" alt="Sidebar entry">
</p>

The page has two switches: **Show docked capability pane** and **Show status bar chip**.

## Install

Requires Hermes Agent 0.23.0 or newer.

```bash
hermes plugins install sh0umik/hermes-capability-monitor --enable
```

Hermes loads plugins per profile, so install and enable it in every profile you want to watch:

```bash
hermes -p my-bot plugins install sh0umik/hermes-capability-monitor --enable
```

Restart the gateway so the hooks and the API route load. In Hermes Desktop or the web panel, turn on the plugin's desktop half under **Capabilities → Plugins**, then run **⌘K → Reload desktop plugins**.

## How it works

| Part | File | Job |
|---|---|---|
| Hooks | `__init__.py` | `pre_tool_call` and `post_tool_call` write `cache/capabilities_monitor.json` in the active profile's home |
| API | `dashboard/plugin_api.py` | `GET /api/plugins/capabilities-monitor/state?p=<profile>` and `/profiles` |
| UI | `desktop/plugin.js` | Page, docked pane and status chip, using the Desktop plugin SDK only |

The profile is chosen with `p=`, because Hermes uses the `profile` query parameter for its own routing.

## What it reads and writes

- **Reads:** each profile's `config.yaml` (model, memory, toolsets, MCP server names, plugin list) and the first `# ` heading of `SOUL.md`.
- **Writes:** `cache/capabilities_monitor.json` in each profile's home. It keeps tool names, MCP server names, status, duration and timestamps, and never stores arguments or results.
- **No network calls, no credentials, no shell commands, no telemetry.**

## Develop

```bash
python -m venv .venv && .venv/bin/pip install fastapi httpx pyyaml pytest
.venv/bin/pytest tests
```

## License

MIT
