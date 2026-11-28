/** Capability Monitor: one look at a Hermes profile — health, what it may do (editable), what it is running,
 * token use, context window, MCP servers, routines — plus an all-bots overview.
 * Data: /api/plugins/capabilities-monitor/* (this plugin's backend) and the gateway's
 * mcp.servers.status / session.context_breakdown. Desktop plugin SDK only.
 */
import { atom, host, useValue, Switch, PANES_AREA, ROUTES_AREA, SIDEBAR_NAV_AREA, STATUSBAR_AREAS } from '@hermes/plugin-sdk'
import { jsx, jsxs } from 'react/jsx-runtime'
import { useEffect, useMemo, useState } from 'react'

const ID = 'capabilities-monitor'
const PATH = '/capability-monitor'
let CTX = null

// ---------- data ----------
async function api(path, opts) {
  if (!CTX || typeof CTX.rest !== 'function') throw new Error('plugin not ready')
  const r = await CTX.rest(path, opts)
  if (r && typeof r.json === 'function') {
    if (!r.ok) { let d = ''; try { d = (await r.json()).detail } catch { /* noop */ } throw new Error(d || `HTTP ${r.status}`) }
    return r.json()
  }
  return r
}
const q = p => `profile=${encodeURIComponent(p)}&p=${encodeURIComponent(p)}`
const post = (path, p, body) => api(`${path}?${q(p)}`, { method: 'POST', body: body || {} })

function usePoll(fn, deps, everyMs) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    const load = () => fn().then(d => { if (alive) { setData(d); setError(null) } }).catch(e => { if (alive) setError(String(e?.message || e)) })
    load()
    const t = setInterval(load, everyMs)
    return () => { alive = false; clearInterval(t) }
  }, [...deps, tick])
  return [data, error, () => setTick(x => x + 1)]
}
const useMonitor = (profile, everyMs) => usePoll(() => api(`/state?${q(profile || 'default')}`), [profile], everyMs)
const useMcpLive = profile => usePoll(async () => {
  try { return (await host.request('mcp.servers.status', { profile })) || { servers: [] } } catch { return { servers: [] } }
}, [profile], 30000)

function useNow() {
  const [now, setNow] = useState(Date.now() / 1000)
  useEffect(() => { const t = setInterval(() => setNow(Date.now() / 1000), 1000); return () => clearInterval(t) }, [])
  return now
}

// ---------- formatting ----------
function ago(ts, now) {
  if (!ts) return '—'
  const t = typeof ts === 'string' ? Date.parse(ts) / 1000 : ts
  const s = Math.round(now - t)
  if (s < 0) { const f = -s; return f < 3600 ? `in ${Math.round(f / 60)}m` : f < 86400 ? `in ${Math.round(f / 3600)}h` : `in ${Math.round(f / 86400)}d` }
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`
}
const ms = v => (typeof v === 'number' ? (v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(1)} s`) : '—')
const num = n => (typeof n !== 'number' ? '—' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n)))
const C = { ok: 'var(--ui-green, #3fb950)', bad: 'var(--dt-destructive, #f85149)', warn: 'var(--ui-yellow, #d29922)', dim: 'var(--ui-text-tertiary)', faint: 'var(--ui-text-quaternary)', line: 'var(--ui-stroke-secondary)', text: 'var(--ui-text-secondary)', accent: 'var(--ui-accent)' }
const statusColor = s => (!s ? C.dim : s === 'ok' ? C.ok : s === 'blocked' || s === 'cancelled' ? C.warn : C.bad)
const mcpLive = (live, name) => (live?.servers || []).find(s => s.name === name)
const mcpLabel = (row, l, running) => running ? ['running now', C.accent] : !row.enabled || l?.disabled ? ['disabled', C.faint]
  : l?.needs_auth ? ['needs sign-in', C.warn] : l?.status === 'failed' ? ['failed to connect', C.bad]
  : l?.connected ? [`connected · ${l.tools} tools`, C.ok] : l ? [l.status || 'unknown', C.dim] : ['status unknown', C.dim]

// ---------- health ----------
function health(d, live) {
  if (!d) return { level: 'dim', parts: [] }
  const parts = []
  let level = 'ok'
  const bump = l => { if (l === 'bad' || (l === 'warn' && level === 'ok')) level = l }
  const stuck = (d.active || []).filter(a => a.stuck).length
  if (stuck) { parts.push([`${stuck} tool call stuck`, 'running']); bump('bad') }
  const failing = (d.routines || []).filter(r => r.failure_streak || ['error', 'failed', 'blocked_config'].includes(r.last_status)).length
  if (failing) { parts.push([`${failing} routine${failing > 1 ? 's' : ''} failing`, 'routines']); bump('bad') }
  const auth = (d.mcp || []).filter(m => m.enabled && mcpLive(live, m.name)?.needs_auth).length
  if (auth) { parts.push([`${auth} MCP server${auth > 1 ? 's' : ''} need sign-in`, 'mcp']); bump('warn') }
  const pend = (d.pending?.memory || 0) + (d.pending?.skills || 0)
  if (pend) { parts.push([`${pend} memory/skill change${pend > 1 ? 's' : ''} waiting for approval`, 'pending']); bump('warn') }
  if ((d.activity?.errors_24h || 0) > 3) { parts.push([`${d.activity.errors_24h} tool errors today`, 'recent']); bump('warn') }
  const tk = d.usage?.today
  if (tk && (tk.input_tokens || tk.output_tokens)) parts.push([`${num((tk.input_tokens || 0) + (tk.output_tokens || 0))} tokens today${tk.cache_hit_pct != null ? ` (${tk.cache_hit_pct}% cached)` : ''}`, 'usage'])
  if (!parts.length) parts.push(['All good', null])
  return { level, parts }
}
const levelColor = l => (l === 'bad' ? C.bad : l === 'warn' ? C.warn : l === 'ok' ? C.ok : C.dim)
const levelText = l => (l === 'bad' ? 'Needs attention' : l === 'warn' ? 'Check' : l === 'ok' ? 'Healthy' : '…')

// ---------- small components ----------
function Section({ id, title, right, children }) {
  return jsxs('section', { id: id ? `capmon-${id}` : undefined, style: { border: `1px solid ${C.line}`, borderRadius: 8, padding: 12 }, children: [
    jsxs('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 8 }, children: [
      jsx('div', { style: { fontSize: 12, fontWeight: 600, color: C.text, textTransform: 'uppercase', letterSpacing: 0.4 }, children: title }),
      right ? jsx('div', { style: { fontSize: 11, color: C.dim, textAlign: 'right' }, children: right }) : null] }),
    children] })
}
function Dot({ color, pulse }) {
  return jsx('span', { style: { display: 'inline-block', flex: '0 0 auto', width: 8, height: 8, borderRadius: 8, background: color, marginRight: 6, boxShadow: pulse ? `0 0 0 3px color-mix(in srgb, ${color} 30%, transparent)` : 'none' } })
}
function Table({ cols, rows, empty, onRow }) {
  if (!rows.length) return jsx('div', { style: { fontSize: 12, color: C.dim }, children: empty })
  return jsx('div', { style: { overflowX: 'auto' }, children: jsxs('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: 12 }, children: [
    jsx('thead', { children: jsx('tr', { children: cols.map(c => jsx('th', { style: { textAlign: 'left', fontWeight: 500, color: C.dim, padding: '4px 8px', borderBottom: `1px solid ${C.line}`, whiteSpace: 'nowrap' }, children: c }, c)) }) }),
    jsx('tbody', { children: rows.map((r, i) => jsx('tr', { onClick: onRow ? () => onRow(i) : undefined, style: { cursor: onRow ? 'pointer' : 'default' }, children: r.map((cell, j) => jsx('td', { style: { padding: '5px 8px', borderBottom: `1px solid ${C.line}`, color: C.text, verticalAlign: 'top', overflowWrap: 'anywhere' }, children: cell }, j)) }, i)) })] }) })
}
function Toggle({ value, onChange, disabled }) {
  return typeof Switch === 'function' ? jsx(Switch, { checked: !!value, disabled, onCheckedChange: onChange })
    : jsx('input', { type: 'checkbox', checked: !!value, disabled, onChange: e => onChange(e.target.checked) })
}
function Btn({ children, onClick, primary, disabled, title }) {
  return jsx('button', { type: 'button', title, disabled, onClick, style: { fontSize: 12, padding: '5px 10px', borderRadius: 6, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1,
    border: `1px solid ${primary ? C.accent : C.line}`, background: primary ? C.accent : 'transparent', color: primary ? '#fff' : C.text, fontWeight: primary ? 600 : 400 }, children })
}
function Stat({ label, value, sub }) {
  return jsxs('div', { style: { minWidth: 92 }, children: [jsx('div', { style: { fontSize: 11, color: C.dim }, children: label }),
    jsx('div', { style: { fontSize: 16, fontVariantNumeric: 'tabular-nums' }, children: value }), sub ? jsx('div', { style: { fontSize: 10, color: C.faint }, children: sub }) : null] })
}
function Bar({ pct, color }) {
  return jsx('div', { style: { height: 6, borderRadius: 4, background: C.line, overflow: 'hidden' }, children: jsx('div', { style: { width: `${Math.max(0, Math.min(100, pct || 0))}%`, height: '100%', background: color || C.accent } }) })
}
const jump = id => { try { document.getElementById(`capmon-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }) } catch { /* noop */ } }

function HealthLine({ d, live, compact }) {
  const h = health(d, live)
  return jsxs('div', { 'data-capmon-health': h.level, style: { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '2px 8px', fontSize: compact ? 12 : 13 }, children: [
    jsxs('span', { style: { display: 'inline-flex', alignItems: 'center', fontWeight: 600, color: levelColor(h.level) }, children: [jsx(Dot, { color: levelColor(h.level) }), levelText(h.level)] }),
    ...h.parts.map(([text, target], i) => jsxs('span', { key: i, style: { color: C.text }, children: [jsx('span', { style: { color: C.faint, marginRight: 6 }, children: '·' }),
      target && !compact ? jsx('a', { onClick: () => jump(target), style: { cursor: 'pointer', textDecoration: 'underline dotted' }, children: text }) : text] }))] })
}

// ---------- sections ----------
function UsageSection({ u }) {
  if (!u?.available) return jsx(Section, { id: 'usage', title: 'Token use', children: jsx('div', { style: { fontSize: 12, color: C.dim }, children: 'No session data yet.' }) })
  const t = u.today || {}, w = u.week || {}
  const maxDay = Math.max(1, ...u.days.map(d => (d.input_tokens || 0) + (d.cache_read_tokens || 0) + (d.output_tokens || 0)))
  const noCost = !(w.estimated_cost_usd > 0)
  return jsx(Section, { id: 'usage', title: 'Token use', right: 'from Hermes session records · works with any provider', children: jsxs('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [
    jsxs('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 18 }, children: [
      jsx(Stat, { label: 'Input today', value: num(t.input_tokens), sub: `7d ${num(w.input_tokens)}` }),
      jsx(Stat, { label: 'Output today', value: num(t.output_tokens), sub: `7d ${num(w.output_tokens)}` }),
      jsx(Stat, { label: 'Cache read today', value: num(t.cache_read_tokens), sub: `7d ${num(w.cache_read_tokens)}` }),
      jsx(Stat, { label: 'Cache hit', value: t.cache_hit_pct != null ? `${t.cache_hit_pct}%` : '—', sub: w.cache_hit_pct != null ? `7d ${w.cache_hit_pct}%` : null }),
      jsx(Stat, { label: 'Model calls today', value: num(t.api_call_count), sub: `7d ${num(w.api_call_count)}` }),
      jsx(Stat, { label: 'Sessions today', value: num(t.sessions), sub: `7d ${num(w.sessions)}` }),
      jsx(Stat, { label: 'Cost (7d)', value: noCost ? 'unknown' : `$${w.estimated_cost_usd.toFixed(2)}`, sub: noCost ? 'provider prices not known to Hermes' : 'Hermes estimate' })] }),
    jsxs('div', { children: [jsx('div', { style: { fontSize: 11, color: C.dim, marginBottom: 4 }, children: 'Last 7 days (input · cache read · output)' }),
      jsx('div', { style: { display: 'flex', alignItems: 'flex-end', gap: 6, height: 70 }, children: u.days.map(d => {
        const tot = (d.input_tokens || 0) + (d.cache_read_tokens || 0) + (d.output_tokens || 0)
        const hpx = v => `${Math.round(60 * (v || 0) / maxDay)}px`
        return jsxs('div', { title: `${d.day}: input ${num(d.input_tokens)}, cache ${num(d.cache_read_tokens)}, output ${num(d.output_tokens)}`, style: { flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 1 }, children: [
          jsx('div', { style: { height: hpx(d.output_tokens), background: C.warn, borderRadius: 2 } }),
          jsx('div', { style: { height: hpx(d.cache_read_tokens), background: C.ok, opacity: 0.7, borderRadius: 2 } }),
          jsx('div', { style: { height: hpx(d.input_tokens), background: C.accent, borderRadius: 2 } }),
          jsx('div', { style: { fontSize: 9, color: C.faint, textAlign: 'center' }, children: `${d.day.slice(5)} · ${num(tot)}` })] }, d.day) }) })] }),
    u.by_model?.length ? jsx(Table, { cols: ['Model', 'Sessions', 'Input', 'Output'], empty: '', rows: u.by_model.map(m => [m.model, m.sessions, num(m.input_tokens), num(m.output_tokens)]) }) : null] }) })
}

function ContextSection({ profile }) {
  const focused = useValue(host.state.focusedSessionProfile) || 'default'
  const sid = useValue(host.state.focusedSessionId)
  const usage = useValue(host.state.focusedUsage)
  const mine = focused === profile && sid
  const [bd] = usePoll(async () => (mine ? host.request('session.context_breakdown', { session_id: sid }) : null), [mine, sid], 30000)
  if (!mine) return jsx(Section, { id: 'context', title: 'Context window', children: jsx('div', { style: { fontSize: 12, color: C.dim }, children: 'Open a chat with this bot to see how full its context is and what fills it.' }) })
  const pct = usage?.context_percent ?? (usage?.context_used && usage?.context_max ? 100 * usage.context_used / usage.context_max : null)
  const items = breakdownItems(bd)
  const total = items.reduce((a, [, v]) => a + v, 0) || 1
  return jsx(Section, { id: 'context', title: 'Context window (open chat)', right: usage?.compressions ? `${usage.compressions} compressions` : null, children: jsxs('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 }, children: [
    jsxs('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 12 }, children: [jsx('span', { children: pct != null ? `${pct.toFixed(0)}% used` : 'usage unknown' }),
      jsx('span', { style: { color: C.dim }, children: usage?.context_used ? `${num(usage.context_used)} / ${num(usage.context_max)} tokens` : '' })] }),
    jsx(Bar, { pct, color: pct > 80 ? C.bad : pct > 50 ? C.warn : C.accent }),
    items.length ? jsx('div', { children: items.map(([k, v]) => jsxs('div', { style: { display: 'grid', gridTemplateColumns: '150px 1fr 60px', alignItems: 'center', gap: 8, fontSize: 11, padding: '2px 0' }, children: [
      jsx('span', { style: { color: C.dim }, children: k }), jsx(Bar, { pct: 100 * v / total, color: C.accent }), jsx('span', { style: { textAlign: 'right' }, children: num(v) })] }, k)) }) : null] }) })
}
function breakdownItems(bd) {
  if (!bd || typeof bd !== 'object') return []
  const src = Array.isArray(bd) ? bd : Array.isArray(bd.items) ? bd.items : Array.isArray(bd.sections) ? bd.sections : Array.isArray(bd.breakdown) ? bd.breakdown : null
  if (src) return src.map(x => [String(x.label || x.name || x.kind || '?'), Number(x.tokens ?? x.estimated_tokens ?? x.value ?? 0)]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 10)
  return Object.entries(bd).filter(([, v]) => typeof v === 'number' && v > 0 && v < 1e8).sort((a, b) => b[1] - a[1]).slice(0, 10)
}

function Editor({ d, live, reload }) {
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const [filter, setFilter] = useState('')
  const base = useMemo(() => d && {
    blocked: new Set(d.toolsets.filter(t => t.state === 'blocked').map(t => t.name)),
    mcp: Object.fromEntries(d.mcp.filter(m => m.transport !== 'plugin/connector').map(m => [m.name, m.enabled])),
    skillsOff: new Set(d.skills.filter(s => !s.enabled).map(s => s.name))
  }, [d?.profile, d && JSON.stringify([d.toolsets.map(t => t.state), d.mcp.map(m => m.enabled), d.skills.map(s => s.enabled)])])
  useEffect(() => { setDraft(null); setMsg(null) }, [d?.profile])
  if (!d || !base) return null
  const cur = draft || { blocked: new Set(base.blocked), mcp: { ...base.mcp }, skillsOff: new Set(base.skillsOff) }
  const edit = fn => { const n = { blocked: new Set(cur.blocked), mcp: { ...cur.mcp }, skillsOff: new Set(cur.skillsOff) }; fn(n); setDraft(n); setMsg(null) }
  const changes = []
  d.toolsets.forEach(t => { const a = base.blocked.has(t.name), b = cur.blocked.has(t.name); if (a !== b) changes.push(`${t.name}: ${b ? 'on → off' : 'off → on'}`) })
  Object.keys(base.mcp).forEach(n => { if (base.mcp[n] !== cur.mcp[n]) changes.push(`MCP ${n}: ${cur.mcp[n] ? 'off → on' : 'on → off'}`) })
  d.skills.forEach(s => { const a = base.skillsOff.has(s.name), b = cur.skillsOff.has(s.name); if (a !== b) changes.push(`skill ${s.name}: ${b ? 'on → off' : 'off → on'}`) })
  const editable = d.editable
  const doSave = async restart => {
    setBusy(true); setMsg(null)
    try {
      const body = { disabled_toolsets: [...cur.blocked], mcp_enabled: cur.mcp, skills_disabled: [...cur.skillsOff] }
      await post('/save', d.profile, body)
      setDraft(null)
      setMsg(restart ? ['ok', 'Saved. To apply now, run ⌘K → Restart gateway (restarts all bots; wait until none is busy). Otherwise new chats pick it up.'] : ['ok', 'Saved. New chats with this bot use the new settings.'])
      reload()
    } catch (e) { setMsg(['bad', `Not saved: ${e.message || e}`]) } finally { setBusy(false) }
  }
  const doUndo = async () => {
    setBusy(true)
    try { await post('/reset', d.profile); setMsg(['ok', 'Restored the settings from before the last save.']); setDraft(null); reload() }
    catch (e) { setMsg(['bad', `Undo failed: ${e.message || e}`]) } finally { setBusy(false) }
  }
  const skills = d.skills.filter(s => !filter || `${s.name} ${s.category} ${s.description}`.toLowerCase().includes(filter.toLowerCase()))
  const onCount = d.toolsets.filter(t => t.state !== 'off_in_hermes' && !cur.blocked.has(t.name)).length
  return jsxs('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [
    jsx(Section, { id: 'mcp', title: 'MCP servers', right: `${d.mcp.length} configured · live status from the gateway`, children: jsx(Table, {
      cols: ['On', 'Server', 'Status', 'Calls', 'Last tool', 'Last call', 'Took', 'Result'], empty: 'This profile has no MCP servers.',
      rows: d.mcp.map(m => {
        const l = mcpLive(live, m.name), running = (d.active || []).some(a => a.server === m.name)
        const [label, color] = mcpLabel(m, l, running)
        const plugin = m.transport === 'plugin/connector'
        return [plugin ? '—' : jsx(Toggle, { value: cur.mcp[m.name], disabled: !editable || busy, onChange: v => edit(n => { n.mcp[m.name] = v }) }),
          jsxs('span', { style: { display: 'inline-flex', alignItems: 'center' }, children: [jsx(Dot, { color, pulse: running }), m.name] }),
          jsx('span', { style: { color }, children: label }), m.calls || 0, m.last_tool || '—', ago(m.last_at, d.now), ms(m.last_ms),
          m.last_status ? jsx('span', { title: m.last_error || '', style: { color: statusColor(m.last_status) }, children: m.last_status + (m.errors ? ` (${m.errors} errors)` : '') }) : '—']
      }) }) }),
    jsx(Section, { id: 'capabilities', title: 'Capabilities', right: `${onCount} on · switch to change`, children: jsxs('div', { children: [
      jsx('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(190px,1fr))', gap: '6px 16px' }, children: d.toolsets.map(t => {
        const hermesOff = t.state === 'off_in_hermes'
        return jsxs('div', { title: hermesOff ? 'Off in Hermes Tools settings (Capabilities → Tools), not by this bot' : (t.tools.join(', ') || t.name), style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12, padding: '3px 0', color: hermesOff ? C.faint : C.text }, children: [
          jsx('span', { children: hermesOff ? `${t.name} (Hermes off)` : t.name }),
          jsx(Toggle, { value: !hermesOff && !cur.blocked.has(t.name), disabled: hermesOff || !editable || busy, onChange: v => edit(n => { v ? n.blocked.delete(t.name) : n.blocked.add(t.name) }) })] }, t.name)
      }) }),
      jsx('div', { style: { fontSize: 11, color: C.dim, marginTop: 6 }, children: `Plugins: ${(d.plugins_enabled || []).join(', ') || '—'}` })] }) }),
    jsx(Section, { id: 'skills', title: 'Skills', right: `${d.skills.filter(s => !cur.skillsOff.has(s.name)).length} of ${d.skills.length} on · each enabled skill costs tokens on every message`, children: jsxs('div', { children: [
      jsx('input', { value: filter, placeholder: 'Filter skills…', onChange: e => setFilter(e.target.value), style: { width: '100%', marginBottom: 6, fontSize: 12, padding: '4px 8px', background: 'transparent', color: 'inherit', border: `1px solid ${C.line}`, borderRadius: 6 } }),
      jsx('div', { style: { display: 'grid', gridTemplateColumns: '44px 1fr 110px 60px 90px 60px', gap: 8, fontSize: 11, color: C.dim, padding: '2px 0', borderBottom: `1px solid ${C.line}` }, children: ['On', 'Skill', 'Category', 'Uses', 'Last used', 'Edits'].map(h => jsx('span', { children: h }, h)) }),
      jsx('div', { style: { maxHeight: 300, overflowY: 'auto' }, children: skills.map(s => jsxs('div', { title: s.description, style: { display: 'grid', gridTemplateColumns: '44px 1fr 110px 60px 90px 60px', gap: 8, alignItems: 'center', fontSize: 12, padding: '3px 0', borderBottom: `1px solid ${C.line}` }, children: [
        jsx(Toggle, { value: !cur.skillsOff.has(s.name), disabled: !editable || busy, onChange: v => edit(n => { v ? n.skillsOff.delete(s.name) : n.skillsOff.add(s.name) }) }),
        jsxs('span', { style: { overflowWrap: 'anywhere' }, children: [s.name, s.pinned ? jsx('span', { title: 'Pinned: the curator will not archive it', style: { color: C.faint, marginLeft: 6 }, children: '📌' }) : null] }),
        jsx('span', { style: { color: C.faint, overflowWrap: 'anywhere' }, children: s.category }),
        jsx('span', { style: { fontVariantNumeric: 'tabular-nums' }, children: s.use_count || 0 }),
        jsx('span', { style: { color: s.last_used_at ? C.text : C.faint }, children: s.last_used_at ? ago(s.last_used_at, d.now) : 'never' }),
        jsx('span', { style: { color: s.patch_count ? C.warn : C.faint }, children: s.patch_count || 0 })] }, s.category + s.name)) }),
      (d.skill_events || []).length ? jsxs('div', { style: { marginTop: 10 }, children: [jsx('div', { style: { fontSize: 11, color: C.dim, marginBottom: 4 }, children: 'Recently applied or changed' }),
        ...d.skill_events.map((e, i) => jsxs('div', { style: { display: 'flex', gap: 8, fontSize: 12, padding: '1px 0' }, children: [
          jsx('span', { style: { color: e.kind === 'used' ? C.ok : C.warn, minWidth: 60 }, children: e.kind }), jsx('span', { children: e.skill }),
          e.actor ? jsx('span', { style: { color: C.faint }, children: `by ${e.actor}` }) : null,
          jsx('span', { style: { marginLeft: 'auto', color: C.dim }, children: ago(e.at, d.now) })] }, i))] }) : null] }) }),
    (changes.length || msg || d.backup_available) ? jsxs('div', { 'data-capmon-savebar': 'true', style: { position: 'sticky', bottom: 0, zIndex: 2, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: 10, borderRadius: 8, border: `1px solid ${changes.length ? C.accent : C.line}`, background: 'Canvas', boxShadow: '0 -6px 16px rgba(0,0,0,0.35)' }, children: [
      changes.length ? jsx('span', { title: changes.join('\n'), style: { fontSize: 12 }, children: `${changes.length} unsaved change${changes.length > 1 ? 's' : ''}: ${changes.slice(0, 3).join(', ')}${changes.length > 3 ? '…' : ''}` }) : null,
      msg ? jsx('span', { style: { fontSize: 12, color: msg[0] === 'ok' ? C.ok : C.bad }, children: msg[1] }) : null,
      jsx('span', { style: { flex: 1 } }),
      changes.length ? jsx(Btn, { onClick: () => setDraft(null), disabled: busy, children: 'Discard' }) : null,
      !changes.length && d.backup_available ? jsx(Btn, { onClick: doUndo, disabled: busy || !editable, title: 'Restore what was there before the last save', children: 'Undo last save' }) : null,
      changes.length ? jsx(Btn, { onClick: () => doSave(true), disabled: busy || !editable, title: 'Saves, then use ⌘K → Restart gateway to apply to running chats', children: 'Save & restart now' }) : null,
      changes.length ? jsx(Btn, { primary: true, onClick: () => doSave(false), disabled: busy || !editable, children: busy ? 'Saving…' : 'Save — applies to new chats' }) : null] }) : null,
    !editable ? jsx('div', { style: { fontSize: 11, color: C.warn }, children: 'Editing needs this plugin enabled in this profile (hermes -p <profile> plugins enable capabilities-monitor).' }) : null] })
}

function RoutinesSection({ d }) {
  return jsx(Section, { id: 'routines', title: 'Routines', right: `${(d.routines || []).length} scheduled`, children: jsx(Table, {
    cols: ['Routine', 'Schedule', 'State', 'Next run', 'Last run', 'Result'], empty: 'No routines for this bot.',
    rows: (d.routines || []).map(r => [r.name, r.schedule || '—', r.state || '—', r.next_run_at ? ago(r.next_run_at, d.now) : '—', r.last_run_at ? ago(r.last_run_at, d.now) : 'never',
      r.last_status ? jsx('span', { title: r.last_error || '', style: { color: statusColor(r.last_status === 'ok' ? 'ok' : r.last_status) }, children: r.last_status + (r.failure_streak ? ` · ${r.failure_streak} failures in a row` : '') }) : '—']) }) })
}

// Shown only when the Parallel Chat plugin is installed (it publishes globalThis.hermesParallelChat).
function ParallelSection({ profile, now }) {
  const pc = globalThis.hermesParallelChat
  const [s, , reload] = usePoll(async () => (pc ? pc.state(profile) : null), [profile], 5000)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  if (!pc) return null
  const forks = pc.forks(profile)
  const running = forks.filter(f => f.status === 'running' || f.status === 'starting')
  const flip = async v => { setBusy(true); setMsg(null); try { await pc.setOn(profile, v); reload() } catch (e) { setMsg(`Could not change: ${e?.message || e}`) } finally { setBusy(false) } }
  return jsx(Section, { id: 'parallel', title: 'Parallel Chat', right: s?.on ? `on · ${running.length} side thread${running.length === 1 ? '' : 's'} running` : 'off', children: jsxs('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }, children: [
    jsxs('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 8 }, children: [jsx(Toggle, { value: !!s?.on, disabled: busy || !s, onChange: flip }),
      s?.on ? 'Messages sent while this bot is busy run at once in side threads.' : 'Off. Messages sent while this bot is busy wait their turn.'] }),
    jsx('div', { style: { color: C.dim }, children: 'The switch also turns on background workers for this bot and sets busy messages to queue; turning it off restores the previous settings.' }),
    msg ? jsx('div', { style: { color: C.bad }, children: msg }) : null,
    forks.length ? jsx(Table, { cols: ['Side thread', 'State', 'Took', 'Answer'], empty: '',
      rows: forks.slice(0, 10).map(f => [f.question.length > 70 ? `${f.question.slice(0, 70)}…` : f.question,
        jsx('span', { style: { color: f.status === 'done' ? C.ok : f.status === 'error' ? C.bad : f.status.startsWith('stop') ? C.warn : C.accent }, children: f.status }),
        `${Math.max(0, Math.round(((f.ended || now * 1000) - f.started) / 1000))}s`,
        f.merged ? 'sent to main chat' : f.keptHere ? 'kept in side thread' : '—']) }) : null] }) })
}

function ActivitySection({ d, now }) {
  const active = d.active || []
  const a = d.activity || {}
  return jsxs('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [
    jsx(Section, { id: 'running', title: 'Running now', right: active.length ? `${active.length} active` : 'idle', children: active.length
      ? jsx('div', { children: active.map((x, i) => jsxs('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' }, children: [
          jsx(Dot, { color: x.stuck ? C.bad : C.accent, pulse: true }), jsx('strong', { children: x.tool }), x.server ? jsx('span', { style: { color: C.dim }, children: `MCP: ${x.server}` }) : null,
          x.stuck ? jsx('span', { style: { color: C.bad }, children: 'stuck?' }) : null,
          jsx('span', { style: { marginLeft: 'auto', color: C.dim, fontVariantNumeric: 'tabular-nums' }, children: `${Math.max(0, Math.round(now - x.started_at))}s` })] }, i)) })
      : jsx('div', { style: { fontSize: 12, color: C.dim }, children: d.recent?.[0] ? `Last: ${d.recent[0].tool} · ${d.recent[0].status} · ${ago(d.recent[0].at, now)}` : 'No tool calls recorded yet.' }) }),
    jsx(Section, { id: 'pending', title: 'Waiting for your approval', right: 'review in a chat with this bot', children: jsx('div', { style: { fontSize: 12, color: (d.pending?.memory || d.pending?.skills) ? C.warn : C.dim }, children:
      `${d.pending?.memory || 0} memory save(s) · ${d.pending?.skills || 0} skill change(s)` }) }),
    jsx(Section, { id: 'recent', title: 'Tools', right: `${a.calls_24h || 0} calls · ${a.errors_24h || 0} errors in the last 24h`, children: jsxs('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 }, children: [
      a.top_tools?.length ? jsx(Table, { cols: ['Most used', 'Calls', 'Errors', 'Last took', 'Last result'], empty: '', rows: a.top_tools.map(t => [t.tool, t.calls, t.errors || 0, ms(t.last_ms), jsx('span', { style: { color: statusColor(t.last_status) }, children: t.last_status || '—' })]) }) : null,
      jsx(Table, { cols: ['When', 'Tool', 'MCP', 'Took', 'Result'], empty: 'Nothing yet. Ask this bot to do something.',
        rows: (d.recent || []).slice(0, 15).map(r => [ago(r.at, now), r.skill ? `${r.tool} → ${r.skill}` : r.tool, r.server || '—', ms(r.ms), jsx('span', { style: { color: statusColor(r.status) }, children: r.status })]) })] }) })] })
}

function Settings() {
  const pane = useValue(paneAtom), chip = useValue(chipAtom)
  const row = (label, hint, value, onChange) => jsxs('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, padding: '6px 0' }, children: [
    jsxs('div', { children: [jsx('div', { style: { fontSize: 13 }, children: label }), jsx('div', { style: { fontSize: 11, color: C.dim }, children: hint })] }), jsx(Toggle, { value, onChange })] })
  return jsx(Section, { title: 'Capability Monitor view', children: jsxs('div', { children: [
    row('Show docked capability pane', 'Right-side pane that follows the bot you have open.', pane, setShowPane),
    row('Show status bar chip', 'Shows the tool the open bot is running right now.', chip, setShowChip)] }) })
}

function Fleet({ onPick }) {
  const [f, err] = usePoll(() => api('/fleet'), [], 15000)
  const now = useNow()
  const rows = (f?.rows || []).slice().sort((a, b) => (b.running - a.running) || ((b.last_at || 0) - (a.last_at || 0)))
  return jsx(Section, { title: 'All bots', right: err ? `Error: ${err}` : `${rows.length} profiles · click a row`, children: jsx(Table, {
    cols: ['', 'Bot', 'Model', 'Now', 'Last active', 'Tokens today', 'Cache', 'Routines', 'Failing', 'Approvals', 'Errors 24h'], empty: f ? 'No profiles.' : 'Loading…',
    onRow: i => onPick(rows[i].profile),
    rows: rows.map(r => {
      const level = r.stuck || r.routines_failing ? 'bad' : (r.pending || r.errors_24h > 3) ? 'warn' : 'ok'
      return [jsx(Dot, { color: levelColor(level), pulse: r.running > 0 }), jsxs('span', { children: [jsx('div', { children: r.title }), jsx('div', { style: { fontSize: 10, color: C.faint }, children: r.profile })] }),
        r.model || '—', r.running ? jsx('span', { style: { color: C.accent }, children: `${r.running} running` }) : 'idle', ago(r.last_at, now), num(r.tokens_today), r.cache_hit_pct != null ? `${r.cache_hit_pct}%` : '—',
        r.routines || 0, r.routines_failing ? jsx('span', { style: { color: C.bad }, children: r.routines_failing }) : 0, r.pending ? jsx('span', { style: { color: C.warn }, children: r.pending }) : 0, r.errors_24h || 0]
    }) }) })
}

function Page() {
  const focused = useValue(host.state.focusedSessionProfile)
  const picked = useValue(pickAtom)
  const [chosen, setChosenState] = useState(null)
  const [tab, setTab] = useState('bot')
  const [profiles, setProfiles] = useState(['default'])
  useEffect(() => { if (picked) { setChosenState(picked); setTab('bot') } }, [picked])
  useEffect(() => { api('/profiles').then(r => setProfiles(r.profiles || ['default'])).catch(() => {}) }, [])
  const setChosen = v => { setChosenState(v); pickAtom.set(null) }
  const profile = chosen || focused || 'default'
  const [d, err, reload] = useMonitor(profile, 4000)
  const [live] = useMcpLive(profile)
  const now = useNow()
  const tabBtn = (k, label) => jsx('button', { type: 'button', onClick: () => setTab(k), style: { fontSize: 12, padding: '4px 10px', borderRadius: 6, cursor: 'pointer', border: `1px solid ${tab === k ? C.accent : C.line}`, background: 'transparent', color: tab === k ? C.accent : C.text }, children: label })
  return jsxs('div', { style: { height: '100%', overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }, children: [
    jsxs('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }, children: [
      jsx('div', { style: { fontSize: 18, fontWeight: 600 }, children: 'Capability Monitor' }), tabBtn('bot', 'This bot'), tabBtn('all', 'All bots'),
      tab === 'bot' ? jsx('select', { value: profile, onChange: e => setChosen(e.target.value), style: { fontSize: 12, padding: '3px 6px', background: 'transparent', color: 'inherit', border: `1px solid ${C.line}`, borderRadius: 6 },
        children: profiles.map(p => jsx('option', { value: p, children: p }, p)) }) : null,
      tab === 'bot' && chosen && chosen !== focused ? jsx('button', { type: 'button', onClick: () => setChosen(null), style: { fontSize: 11, color: C.accent, background: 'none', border: 'none', cursor: 'pointer' }, children: 'follow current chat' }) : null,
      jsx('div', { style: { marginLeft: 'auto', fontSize: 11, color: err ? C.bad : C.dim }, children: err ? `Error: ${err}` : d ? `last tool activity ${ago(d.updated_at, now)} · refresh 4s` : 'loading…' })] }),
    tab === 'all' ? jsx(Fleet, { onPick: p => { setChosen(p); setTab('bot') } }) : null,
    tab === 'bot' && d ? jsx(Section, { title: d.title, right: d.profile, children: jsxs('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 }, children: [
      jsx(HealthLine, { d, live }),
      jsx('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(150px,1fr))', gap: 8, fontSize: 12 }, children: [
        ['Model', d.model], ['Memory', d.memory_provider], ['Max steps per reply', d.max_turns ?? '—'],
        ['Memory writes', d.approvals?.memory ? 'need approval' : 'automatic'], ['Skill writes', d.approvals?.skills ? 'need approval' : 'automatic'], ['Command approvals', d.approvals?.mode || '—']
      ].map(([k, v]) => jsxs('div', { children: [jsx('div', { style: { color: C.dim, fontSize: 11 }, children: k }), jsx('div', { children: String(v ?? '—') })] }, k)) })] }) }) : null,
    tab === 'bot' && d ? jsx(ActivitySection, { d, now }) : null,
    tab === 'bot' && d ? jsx(ParallelSection, { profile: d.profile, now }) : null,
    tab === 'bot' && d ? jsx(UsageSection, { u: d.usage }) : null,
    tab === 'bot' && d ? jsx(ContextSection, { profile: d.profile }) : null,
    tab === 'bot' && d ? jsx(Editor, { d, live, reload }) : null,
    tab === 'bot' && d ? jsx(RoutinesSection, { d }) : null,
    jsx(Settings, {})] })
}

function Pane() {
  const focused = useValue(host.state.focusedSessionProfile) || 'default'
  const [d, err] = useMonitor(focused, 4000)
  const [live] = useMcpLive(focused)
  const usage = useValue(host.state.focusedUsage)
  const now = useNow()
  const active = d?.active || []
  const pct = usage?.context_percent ?? (usage?.context_used && usage?.context_max ? 100 * usage.context_used / usage.context_max : null)
  const t = d?.usage?.today || {}
  const row = (k, v, color) => jsxs('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, padding: '2px 0' }, children: [jsx('span', { style: { color: C.dim }, children: k }), jsx('span', { style: { textAlign: 'right', color }, children: v })] })
  return jsxs('div', { 'data-capmon-pane': 'true', style: { height: '100%', overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }, children: [
    jsxs('div', { style: { display: 'flex', alignItems: 'center', gap: 6 }, children: [
      jsx('strong', { style: { fontSize: 13 }, children: d?.title || focused }),
      jsx('button', { type: 'button', 'data-capmon-open': 'true', onClick: () => openFull(focused), style: { marginLeft: 'auto', fontSize: 11, color: C.accent, background: 'none', border: 'none', cursor: 'pointer' }, children: 'Open full view' })] }),
    err ? jsx('div', { style: { color: C.bad }, children: `Error: ${err}` }) : !d ? jsx('div', { style: { color: C.dim }, children: 'Loading…' }) : jsx(HealthLine, { d, live, compact: true }),
    d ? jsx(Section, { title: 'Running now', children: active.length
      ? jsx('div', { children: active.map((a, i) => jsxs('div', { style: { display: 'flex', alignItems: 'center', gap: 6, padding: '2px 0' }, children: [jsx(Dot, { color: a.stuck ? C.bad : C.accent, pulse: true }), jsx('strong', { children: a.tool }), a.server ? jsx('span', { style: { color: C.dim }, children: a.server }) : null, jsx('span', { style: { marginLeft: 'auto', color: C.dim }, children: `${Math.max(0, Math.round(now - a.started_at))}s` })] }, i)) })
      : jsx('div', { style: { color: C.dim, overflowWrap: 'anywhere' }, children: d.recent?.[0] ? `Idle · last ${d.recent[0].tool} (${d.recent[0].status}) ${ago(d.recent[0].at, now)}` : 'Idle' }) }) : null,
    d && (d.activity?.top_tools || []).length ? jsx(Section, { title: 'Tools used', right: `${d.activity.calls_24h || 0} calls · ${d.activity.errors_24h || 0} errors in 24h`, children: jsx('div', { children:
      [...d.activity.top_tools].sort((a, b) => (b.last_at || 0) - (a.last_at || 0)).map(t => jsxs('div', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '2px 0' }, children: [
        jsx(Dot, { color: t.last_status === 'ok' ? C.ok : t.last_status ? C.bad : C.dim }),
        jsx('span', { title: t.server ? `MCP: ${t.server}` : '', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, children: t.tool }),
        jsx('span', { style: { marginLeft: 'auto', color: C.dim, whiteSpace: 'nowrap' }, children: `${t.calls}×${t.errors ? ` · ${t.errors} err` : ''}${t.last_at ? ` · ${ago(t.last_at, now)}` : ''}` })] }, t.tool)) }) }) : null,
    d ? jsx(Section, { title: 'This chat & today', children: jsxs('div', { children: [
      pct != null ? jsxs('div', { style: { marginBottom: 6 }, children: [row('Context', `${pct.toFixed(0)}%${usage?.context_max ? ` of ${num(usage.context_max)}` : ''}`), jsx(Bar, { pct, color: pct > 80 ? C.bad : pct > 50 ? C.warn : C.accent })] }) : null,
      row('Tokens today', num((t.input_tokens || 0) + (t.output_tokens || 0))), row('Cache hit today', t.cache_hit_pct != null ? `${t.cache_hit_pct}%` : '—'),
      row('Model calls today', num(t.api_call_count)), row('Waiting approvals', String((d.pending?.memory || 0) + (d.pending?.skills || 0)), (d.pending?.memory || d.pending?.skills) ? C.warn : undefined)] }) }) : null,
    d ? jsx(Section, { title: 'MCP servers', right: String((d.mcp || []).length), children: (d.mcp || []).length
      ? jsx('div', { children: d.mcp.map(m => { const running = active.some(a => a.server === m.name); const [label, color] = mcpLabel(m, mcpLive(live, m.name), running); return jsxs('div', { style: { padding: '4px 0', borderBottom: `1px solid ${C.line}` }, children: [
          jsxs('div', { style: { display: 'flex', alignItems: 'center' }, children: [jsx(Dot, { color, pulse: running }), jsx('span', { children: m.name }), jsx('span', { style: { marginLeft: 'auto', color: C.dim }, children: `${m.calls || 0} calls` })] }),
          jsx('div', { style: { color: C.dim, fontSize: 11, paddingLeft: 14, overflowWrap: 'anywhere' }, children: m.last_tool ? `${label} · last ${m.last_tool} ${ago(m.last_at, now)}` : label })] }, m.name) }) })
      : jsx('div', { style: { color: C.dim }, children: 'No MCP servers' }) }) : null,
    d ? jsx(Section, { title: 'Capabilities', right: `${d.toolsets.filter(x => x.enabled).length} on`, children: jsxs('div', { children: [
      jsx('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '2px 10px', marginBottom: 4 }, children: d.toolsets.filter(x => x.enabled).map(x => jsx('span', { title: x.tools.join(', '), style: { whiteSpace: 'nowrap' }, children: `✓ ${x.name}` }, x.name)) }),
      jsx('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '2px 10px', color: C.dim }, children: d.toolsets.filter(x => !x.enabled).map(x => jsx('span', { title: x.tools.join(', '), style: { whiteSpace: 'nowrap', textDecoration: 'line-through' }, children: x.name }, x.name)) })] }) }) : null,
    d && (d.skills || []).some(s => s.last_used_at) ? jsx(Section, { title: 'Skills used', right: `${d.skills.filter(s => s.enabled).length} on`, children: jsx('div', { children:
      d.skills.filter(s => s.last_used_at).sort((a, b) => Date.parse(b.last_used_at) - Date.parse(a.last_used_at)).slice(0, 5).map(s => row(s.name, `${s.use_count}× · ${ago(s.last_used_at, now)}`)) }) }) : null,
    d ? row('Model', d.model || '—') : null] })
}

function Chip() {
  const show = useValue(chipAtom)
  const focused = useValue(host.state.focusedSessionProfile) || 'default'
  const [d] = useMonitor(focused, 4000)
  const now = useNow()
  const a = d?.active?.[0]
  if (!show) return null
  const label = a ? `${a.server ? a.server + ' · ' : ''}${a.tool} ${Math.max(0, Math.round(now - a.started_at))}s` : 'idle'
  return jsxs('button', { type: 'button', title: 'Capability Monitor', onClick: () => openFull(focused),
    style: { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0 6px', height: '100%', fontSize: '0.6875rem', color: C.dim, background: 'none', border: 'none', cursor: 'pointer', whiteSpace: 'nowrap' },
    children: [jsx(Dot, { color: a ? (a.stuck ? C.bad : C.accent) : C.faint, pulse: !!a }), label] })
}

// ---------- settings (ctx.storage + atoms) and registration ----------
const PANE_KEY = 'showDockedPane'
const CHIP_KEY = 'showStatusChip'
const paneAtom = atom(true)
const chipAtom = atom(true)
const pickAtom = atom(null)
let paneDisposer = null
function readStored(key, fallback) { try { const v = CTX.storage.get(key); return v == null ? fallback : v } catch { return fallback } }
function writeStored(key, v) { try { CTX.storage.set(key, v) } catch { /* noop */ } }
function clearPane() { try { paneDisposer && paneDisposer() } catch { /* noop */ } paneDisposer = null }
function registerPane() {
  clearPane()
  if (!CTX || !paneAtom.get()) return
  try {
    paneDisposer = CTX.register({ id: 'pane', area: PANES_AREA, title: 'Capability Monitor',
      // Same shape as Hermes' own Scheduled jobs pane: a tab you can drag to another zone, and a width you
      // can drag with the sash (min/max bound it).
      data: { placement: 'main', dock: { pane: 'workspace', pos: 'right' }, width: '340px', minWidth: '260px', maxWidth: '60vw',
        tabTitle: () => 'Capability Monitor', tabTitleText: () => 'Capability Monitor' }, render: () => jsx(Pane, {}) })
  } catch { paneDisposer = null }
}
function setShowPane(v) { paneAtom.set(!!v); writeStored(PANE_KEY, !!v); paneAtom.get() ? registerPane() : clearPane() }
function setShowChip(v) { chipAtom.set(!!v); writeStored(CHIP_KEY, !!v) }
function openFull(profile) { pickAtom.set(profile || null); host.navigate(PATH) }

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
