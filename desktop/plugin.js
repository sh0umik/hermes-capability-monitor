/** Capability Monitor: what the current profile may do, what it is running now, and one row per MCP server.
 * Data: /api/plugins/capabilities-monitor/state (backend hooks pre/post_tool_call). Official SDK only.
 */
import { atom, host, useValue, Switch, PANES_AREA, ROUTES_AREA, SIDEBAR_NAV_AREA, STATUSBAR_AREAS } from '@hermes/plugin-sdk'
import { jsx, jsxs } from 'react/jsx-runtime'
import { useEffect, useState } from 'react'

const ID = 'capabilities-monitor'
const PATH = '/capability-monitor'
let CTX = null

async function api(path) {
  if (!CTX || typeof CTX.rest !== 'function') throw new Error('plugin not ready')
  const r = await CTX.rest(path)
  if (r && typeof r.json === 'function') {
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return r.json()
  }
  return r
}

// ---- settings (ctx.storage + atoms), same pattern as the Quota plugin ----
const PANE_KEY = 'showDockedPane'
const CHIP_KEY = 'showStatusChip'
const paneAtom = atom(true)
const pickAtom = atom(null)
const chipAtom = atom(true)
let paneDisposer = null
function readStored(key, fallback) { try { const v = CTX.storage.get(key); return v == null ? fallback : v } catch { return fallback } }
function writeStored(key, v) { try { CTX.storage.set(key, v) } catch { /* noop */ } }
function clearPane() { try { paneDisposer && paneDisposer() } catch { /* noop */ } paneDisposer = null }
function registerPane() {
  clearPane()
  if (!CTX || !paneAtom.get()) return
  try {
    paneDisposer = CTX.register({ id: 'pane', area: PANES_AREA, title: 'Capability Monitor',
      data: { placement: 'right', dock: { pane: 'workspace', pos: 'right' }, width: '340px' },
      render: () => jsx(Pane, {}) })
  } catch { paneDisposer = null }
}
function setShowPane(v) { paneAtom.set(!!v); writeStored(PANE_KEY, !!v); paneAtom.get() ? registerPane() : clearPane() }
function setShowChip(v) { chipAtom.set(!!v); writeStored(CHIP_KEY, !!v) }

function ago(ts, now) {
  if (!ts) return '—'
  const s = Math.max(0, Math.round(now - ts))
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`
}
const ms = v => (typeof v === 'number' ? (v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(1)} s`) : '—')
const C = { ok: 'var(--ui-green, #3fb950)', bad: 'var(--dt-destructive, #f85149)', warn: 'var(--ui-yellow, #d29922)', dim: 'var(--ui-text-tertiary)', faint: 'var(--ui-text-quaternary)', line: 'var(--ui-stroke-secondary)', text: 'var(--ui-text-secondary)', accent: 'var(--ui-accent)' }
const statusColor = s => (!s ? C.dim : s === 'ok' ? C.ok : s === 'blocked' || s === 'cancelled' ? C.warn : C.bad)

function useMonitor(profile, everyMs) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    let alive = true
    const load = () => api(`/state?p=${encodeURIComponent(profile || 'default')}`)
      .then(d => { if (alive) { setData(d); setError(null) } })
      .catch(e => { if (alive) setError(String(e?.message || e)) })
    load()
    const t = setInterval(load, everyMs)
    return () => { alive = false; clearInterval(t) }
  }, [profile, everyMs])
  return [data, error]
}

function Section({ title, right, children }) {
  return jsxs('section', { style: { border: `1px solid ${C.line}`, borderRadius: 8, padding: 12 }, children: [
    jsxs('div', { style: { display: 'flex', justifyContent: 'space-between', marginBottom: 8 }, children: [
      jsx('div', { style: { fontSize: 12, fontWeight: 600, color: C.text, textTransform: 'uppercase', letterSpacing: 0.4 }, children: title }),
      right ? jsx('div', { style: { fontSize: 11, color: C.dim }, children: right }) : null] }),
    children] })
}

function Dot({ color, pulse }) {
  return jsx('span', { style: { display: 'inline-block', width: 8, height: 8, borderRadius: 8, background: color, marginRight: 6, boxShadow: pulse ? `0 0 0 3px color-mix(in srgb, ${color} 30%, transparent)` : 'none' } })
}

function Table({ cols, rows, empty }) {
  if (!rows.length) return jsx('div', { style: { fontSize: 12, color: C.dim }, children: empty })
  return jsx('div', { style: { overflowX: 'auto' }, children: jsxs('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: 12 }, children: [
    jsx('thead', { children: jsx('tr', { children: cols.map(c => jsx('th', { style: { textAlign: 'left', fontWeight: 500, color: C.dim, padding: '4px 8px', borderBottom: `1px solid ${C.line}`, whiteSpace: 'nowrap' }, children: c }, c)) }) }),
    jsx('tbody', { children: rows.map((r, i) => jsx('tr', { children: r.map((cell, j) => jsx('td', { style: { padding: '5px 8px', borderBottom: `1px solid ${C.line}`, color: C.text, verticalAlign: 'top' }, children: cell }, j)) }, i)) })] }) })
}

function Page() {
  const focused = useValue(host.state.focusedSessionProfile)
  const [profiles, setProfiles] = useState(['default'])
  const picked = useValue(pickAtom)
  const [chosen, setChosenState] = useState(null)
  const setChosen = v => { setChosenState(v); pickAtom.set(null) }
  useEffect(() => { if (picked) setChosenState(picked) }, [picked])
  const profile = chosen || focused || 'default'
  const [d, err] = useMonitor(profile, 3000)
  const [now, setNow] = useState(Date.now() / 1000)
  useEffect(() => { const t = setInterval(() => setNow(Date.now() / 1000), 1000); return () => clearInterval(t) }, [])
  useEffect(() => { api('/profiles').then(r => setProfiles(r.profiles || ['default'])).catch(() => {}) }, [])

  const on = (d?.toolsets || []).filter(t => t.enabled)
  const off = (d?.toolsets || []).filter(t => !t.enabled)
  const active = d?.active || []
  const pill = (t, ok) => jsx('span', { title: t.tools.join(', ') || t.name, style: { display: 'inline-block', margin: '0 6px 6px 0', padding: '2px 8px', borderRadius: 12, fontSize: 11, border: `1px solid ${C.line}`, color: ok ? C.text : C.dim, textDecoration: ok ? 'none' : 'line-through' }, children: t.name }, t.name)

  return jsxs('div', { style: { height: '100%', overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }, children: [
    jsxs('div', { style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }, children: [
      jsx('div', { style: { fontSize: 18, fontWeight: 600 }, children: 'Capability Monitor' }),
      jsx('select', { value: profile, onChange: e => setChosen(e.target.value), style: { fontSize: 12, padding: '3px 6px', background: 'transparent', color: 'inherit', border: `1px solid ${C.line}`, borderRadius: 6 },
        children: profiles.map(p => jsx('option', { value: p, children: p }, p)) }),
      chosen && chosen !== focused ? jsx('button', { type: 'button', onClick: () => setChosen(null), style: { fontSize: 11, color: C.accent, background: 'none', border: 'none', cursor: 'pointer' }, children: 'follow current chat' }) : null,
      jsx('div', { style: { marginLeft: 'auto', fontSize: 11, color: err ? C.bad : C.dim }, children: err ? `Error: ${err}` : d ? `updated ${ago(d.updated_at, now)} · refresh 3s` : 'loading…' })] }),

    d ? jsx(Section, { title: d.title || d.profile, right: d.profile, children: jsxs('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(170px,1fr))', gap: 8, fontSize: 12 }, children: [
      ['Model', d.model], ['Memory', d.memory_provider], ['Max steps per reply', d.max_turns ?? '—'],
      ['Memory writes', d.approvals?.memory ? 'need approval' : 'automatic'], ['Skill writes', d.approvals?.skills ? 'need approval' : 'automatic'],
      ['Command approvals', d.approvals?.mode || '—']
    ].map(([k, v]) => jsxs('div', { children: [jsx('div', { style: { color: C.dim, fontSize: 11 }, children: k }), jsx('div', { children: String(v ?? '—') })] }, k)) }) }) : null,

    jsx(Section, { title: 'Running now', right: active.length ? `${active.length} active` : 'idle', children: active.length
      ? jsx('div', { children: active.map((a, i) => jsxs('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' }, children: [
          jsx(Dot, { color: C.accent, pulse: true }), jsx('strong', { children: a.tool }),
          a.server ? jsx('span', { style: { color: C.dim }, children: `MCP: ${a.server}` }) : null,
          jsx('span', { style: { marginLeft: 'auto', color: C.dim, fontVariantNumeric: 'tabular-nums' }, children: `${Math.max(0, Math.round(now - a.started_at))}s` })] }, i)) })
      : jsx('div', { style: { fontSize: 12, color: C.dim }, children: d?.recent?.[0] ? `Last: ${d.recent[0].tool} · ${d.recent[0].status} · ${ago(d.recent[0].at, now)}` : 'No tool calls recorded yet.' }) }),

    jsx(Section, { title: 'MCP servers', right: `${(d?.mcp || []).length} configured`, children: jsx(Table, {
      cols: ['Server', 'State', 'Calls', 'Last tool', 'Last call', 'Took', 'Result'],
      empty: 'This profile has no MCP servers.',
      rows: (d?.mcp || []).map(m => {
        const running = active.some(a => a.server === m.name)
        return [
          jsxs('span', { children: [jsx(Dot, { color: running ? C.accent : !m.enabled ? C.faint : m.last_status && m.last_status !== 'ok' ? C.bad : m.calls ? C.ok : C.dim, pulse: running }), m.name] }),
          running ? 'running' : !m.enabled ? 'disabled' : m.calls ? 'used' : 'not used yet',
          m.calls || 0, m.last_tool || '—', ago(m.last_at, now), ms(m.last_ms),
          m.last_status ? jsx('span', { title: m.last_error || '', style: { color: statusColor(m.last_status) }, children: m.last_status + (m.errors ? ` (${m.errors} errors)` : '') }) : '—']
      }) }) }),

    jsx(Section, { title: 'Capabilities', right: `${on.length} on · ${off.length} off`, children: jsxs('div', { children: [
      jsx('div', { style: { fontSize: 11, color: C.dim, marginBottom: 4 }, children: 'Allowed (hover for tools)' }), jsx('div', { children: on.map(t => pill(t, true)) }),
      jsx('div', { style: { fontSize: 11, color: C.dim, margin: '6px 0 4px' }, children: 'Blocked for this profile' }), jsx('div', { children: off.map(t => pill(t, false)) }),
      d?.plugins_enabled?.length ? jsx('div', { style: { fontSize: 11, color: C.dim, marginTop: 6 }, children: `Plugins: ${d.plugins_enabled.join(', ')}` }) : null] }) }),

    jsx(Settings, {}),
    jsx(Section, { title: 'Recent tool calls', right: 'last 25', children: jsx(Table, {
      cols: ['When', 'Tool', 'MCP', 'Took', 'Result'], empty: 'Nothing yet. Ask this bot to do something.',
      rows: (d?.recent || []).map(r => [ago(r.at, now), r.tool, r.server || '—', ms(r.ms), jsx('span', { style: { color: statusColor(r.status) }, children: r.status })]) }) })
  ] })
}

function openFull(profile) {
  pickAtom.set(profile || null)
  host.navigate(PATH)
}

function SettingRow({ label, hint, children }) {
  return jsxs('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, padding: '6px 0' }, children: [
    jsxs('div', { children: [jsx('div', { style: { fontSize: 13 }, children: label }), hint ? jsx('div', { style: { fontSize: 11, color: C.dim }, children: hint }) : null] }),
    children] })
}
function Toggle({ value, onChange }) {
  return typeof Switch === 'function' ? jsx(Switch, { checked: !!value, onCheckedChange: onChange })
    : jsx('input', { type: 'checkbox', checked: !!value, onChange: e => onChange(e.target.checked) })
}
function Settings() {
  const pane = useValue(paneAtom), chip = useValue(chipAtom)
  return jsx(Section, { title: 'Capability Monitor view', children: jsxs('div', { children: [
    jsx(SettingRow, { label: 'Show docked capability pane', hint: 'Right-side pane that follows the bot you have open.', children: jsx(Toggle, { value: pane, onChange: setShowPane }) }),
    jsx(SettingRow, { label: 'Show status bar chip', hint: 'Shows the tool the open bot is running right now.', children: jsx(Toggle, { value: chip, onChange: setShowChip }) })] }) })
}

function Pane() {
  const focused = useValue(host.state.focusedSessionProfile) || 'default'
  const [d, err] = useMonitor(focused, 3000)
  const [now, setNow] = useState(Date.now() / 1000)
  useEffect(() => { const t = setInterval(() => setNow(Date.now() / 1000), 1000); return () => clearInterval(t) }, [])
  const active = d?.active || []
  const on = (d?.toolsets || []).filter(t => t.enabled), off = (d?.toolsets || []).filter(t => !t.enabled)
  const row = (k, v) => jsxs('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, padding: '2px 0' }, children: [jsx('span', { style: { color: C.dim }, children: k }), jsx('span', { style: { textAlign: 'right' }, children: v })] })
  return jsxs('div', { 'data-capmon-pane': 'true', style: { height: '100%', overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }, children: [
    jsxs('div', { style: { display: 'flex', alignItems: 'center', gap: 6 }, children: [
      jsx(Dot, { color: active.length ? C.accent : C.ok, pulse: !!active.length }),
      jsx('strong', { style: { fontSize: 13 }, children: focused }),
      jsx('button', { type: 'button', 'data-capmon-open': 'true', onClick: () => openFull(focused), style: { marginLeft: 'auto', fontSize: 11, color: C.accent, background: 'none', border: 'none', cursor: 'pointer' }, children: 'Open full view' })] }),
    err ? jsx('div', { style: { color: C.bad }, children: `Error: ${err}` }) : !d ? jsx('div', { style: { color: C.dim }, children: 'Loading…' }) : null,
    d ? jsx(Section, { title: 'Running now', children: active.length
      ? jsx('div', { children: active.map((a, i) => jsxs('div', { style: { display: 'flex', gap: 6, padding: '2px 0' }, children: [jsx(Dot, { color: C.accent, pulse: true }), jsx('strong', { children: a.tool }), a.server ? jsx('span', { style: { color: C.dim }, children: a.server }) : null, jsx('span', { style: { marginLeft: 'auto', color: C.dim }, children: `${Math.max(0, Math.round(now - a.started_at))}s` })] }, i)) })
      : jsx('div', { style: { color: C.dim }, children: d.recent?.[0] ? `Idle · last ${d.recent[0].tool} (${d.recent[0].status}) ${ago(d.recent[0].at, now)}` : 'Idle' }) }) : null,
    d ? jsx(Section, { title: 'MCP servers', right: String((d.mcp || []).length), children: (d.mcp || []).length
      ? jsx('div', { children: d.mcp.map(m => { const running = active.some(a => a.server === m.name); return jsxs('div', { style: { padding: '4px 0', borderBottom: `1px solid ${C.line}` }, children: [
          jsxs('div', { style: { display: 'flex', alignItems: 'center' }, children: [jsx(Dot, { color: running ? C.accent : !m.enabled ? C.faint : m.last_status && m.last_status !== 'ok' ? C.bad : m.calls ? C.ok : C.dim, pulse: running }), jsx('span', { children: m.name }), jsx('span', { style: { marginLeft: 'auto', color: C.dim }, children: `${m.calls || 0} calls` })] }),
          jsx('div', { style: { color: C.dim, fontSize: 11, paddingLeft: 14, overflowWrap: 'anywhere' }, children: running ? 'running now' : m.last_tool ? `${m.last_tool} · ${m.last_status} · ${ago(m.last_at, now)}` : (m.enabled ? 'not used yet' : 'disabled') })] }, m.name) }) })
      : jsx('div', { style: { color: C.dim }, children: 'No MCP servers' }) }) : null,
    d ? jsx(Section, { title: 'Capabilities', right: `${on.length} on · ${off.length} off`, children: jsxs('div', { children: [
      jsx('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '2px 10px', marginBottom: 4 }, children: on.map(t => jsx('span', { title: t.tools.join(', '), style: { whiteSpace: 'nowrap' }, children: `✓ ${t.name}` }, t.name)) }),
      jsx('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '2px 10px', color: C.dim }, children: off.map(t => jsx('span', { title: t.tools.join(', '), style: { whiteSpace: 'nowrap', textDecoration: 'line-through' }, children: t.name }, t.name)) })] }) }) : null,
    d ? jsx(Section, { title: 'Profile', children: jsxs('div', { children: [row('Model', d.model || '—'), row('Memory', d.memory_provider), row('Max steps', String(d.max_turns ?? '—')), row('Memory writes', d.approvals?.memory ? 'need approval' : 'automatic')] }) }) : null,
    d ? jsx(Section, { title: 'Recent', children: jsx('div', { children: (d.recent || []).slice(0, 8).map((r, i) => jsxs('div', { style: { display: 'flex', gap: 6, padding: '1px 0' }, children: [jsx('span', { style: { color: statusColor(r.status) }, children: '●' }), jsx('span', { children: r.tool }), jsx('span', { style: { marginLeft: 'auto', color: C.dim }, children: ago(r.at, now) })] }, i)) }) }) : null
  ] })
}

function Chip() {
  const show = useValue(chipAtom)
  const focused = useValue(host.state.focusedSessionProfile) || 'default'
  const [d] = useMonitor(focused, 4000)
  const [now, setNow] = useState(Date.now() / 1000)
  useEffect(() => { const t = setInterval(() => setNow(Date.now() / 1000), 1000); return () => clearInterval(t) }, [])
  const a = d?.active?.[0]
  if (!show) return null
  const label = a ? `${a.server ? a.server + ' · ' : ''}${a.tool} ${Math.max(0, Math.round(now - a.started_at))}s` : 'idle'
  return jsxs('button', { type: 'button', title: 'Capability Monitor', onClick: () => openFull(focused),
    style: { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0 6px', height: '100%', fontSize: '0.6875rem', color: C.dim, background: 'none', border: 'none', cursor: 'pointer', whiteSpace: 'nowrap' },
    children: [jsx(Dot, { color: a ? C.accent : C.faint, pulse: !!a }), label] })
}

export default {
  id: ID,
  name: 'Capability Monitor',
  register(ctx) {
    CTX = ctx
    paneAtom.set(readStored(PANE_KEY, true) !== false)
    chipAtom.set(readStored(CHIP_KEY, true) !== false)
    registerPane()
    ctx.onDispose?.(clearPane)
    ctx.registerMany([
      { id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => jsx(Page, {}) },
      { id: 'nav', area: SIDEBAR_NAV_AREA, order: 75, data: { path: PATH, label: 'Capability Monitor', codicon: 'shield' } },
      { id: 'chip', area: STATUSBAR_AREAS.right, order: 70, title: 'Capability Monitor', render: () => jsx(Chip, {}) }
    ])
  }
}
