import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import Sidebar from '../components/Sidebar'
import TopbarActions from '../components/TopbarActions'
import { useAppData } from '../store/AppDataContext'
import { loadCuttingChanges, markCuttingChangesDone } from '../lib/cuttingList'
import { CUTTING_FIELDS, FIELD_LABELS } from '../lib/cuttingListCore'
import { Check, RotateCcw, Plus, Minus, Pencil, Loader2 } from 'lucide-react'

// Cutting Changes — every cutting-list edit made in the app, so it can be
// typed into Access at the end of the day. Tick a change once Access has it.
// A product with unticked changes is skipped by the cutting-list import.

const styles = `
:root {
  --bg: #f4f2ee; --bg-2: #ece8e0;
  --surface: #ffffff; --surface-2: #fbf9f5; --surface-3: #f1eee7;
  --ink: #1a1d24; --ink-2: #4a4e5a; --ink-3: #8a8e99;
  --hairline: rgba(26,29,36,0.07); --hairline-2: rgba(26,29,36,0.12);
  --navy: #1f2a44; --navy-soft: rgba(31,42,68,0.08);
  --amber: #e89a3c; --amber-soft: rgba(232,154,60,0.14);
  --red: #d2533a; --red-soft: rgba(210,83,58,0.10);
  --green: #34c759; --green-soft: rgba(52,199,89,0.14);
  --shadow-card: 0 1px 0 rgba(255,255,255,0.6) inset, 0 1px 2px rgba(26,29,36,0.04), 0 8px 22px rgba(26,29,36,0.05);
}
[data-theme="dark"] {
  --bg: #0e1118; --bg-2: #131722;
  --surface: #1a1f2c; --surface-2: #20263488; --surface-3: #232938;
  --ink: #f1f2f5; --ink-2: #b8bcc8; --ink-3: #7c8090;
  --hairline: rgba(255,255,255,0.07); --hairline-2: rgba(255,255,255,0.12);
}
* { box-sizing: border-box; }
html, body { margin:0; padding:0; min-height:100vh; font-family:'Inter',-apple-system,system-ui,sans-serif; color:var(--ink); letter-spacing:-0.01em; -webkit-font-smoothing:antialiased; background: radial-gradient(120% 80% at 50% 0%, var(--surface-2) 0%, var(--bg) 40%, var(--bg-2) 100%); }
.main { padding: 18px 22px 30px; min-width: 0; }
.topbar { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; margin-bottom:14px; }
.topbar h1 { font-size:24px; font-weight:600; letter-spacing:-0.025em; margin:0; line-height:1.1; }
.topbar .sub { font-size:12px; color:var(--ink-2); margin-top:3px; max-width: 640px; }
.topbar-actions { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
.controls { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:14px; }
.seg { display:flex; gap:4px; padding:3px; background:var(--surface-2); border:1px solid var(--hairline); border-radius:12px; }
.seg button { appearance:none; border:0; background:transparent; color:var(--ink-2); font:inherit; font-size:12px; font-weight:500; padding:7px 13px; border-radius:9px; cursor:pointer; }
.seg button[aria-pressed="true"] { background:var(--surface); color:var(--ink); font-weight:600; box-shadow:0 2px 4px rgba(26,29,36,0.05); }
.state { padding:48px 16px; text-align:center; color:var(--ink-3); font-size:13px; background:var(--surface); border:1px solid var(--hairline); border-radius:18px; }
.state.err { color:var(--red); }
.grp { background:var(--surface); border:1px solid var(--hairline); border-radius:16px; margin-bottom:10px; box-shadow:var(--shadow-card); overflow:hidden; }
.grp-head { display:flex; align-items:center; gap:12px; padding:12px 16px; border-bottom:1px solid var(--hairline); }
.grp-head .code { font-size:11px; font-weight:700; color:var(--navy); letter-spacing:0.02em; }
.grp-head .name { font-size:14px; font-weight:600; }
.grp-head .sp { flex:1; }
.btn { appearance:none; border:1px solid var(--hairline-2); background:var(--surface); color:var(--ink-2); font:inherit; font-size:12px; font-weight:600; padding:6px 11px; border-radius:9px; cursor:pointer; display:inline-flex; align-items:center; gap:5px; white-space:nowrap; }
.btn:hover { color:var(--ink); border-color:var(--navy); }
.btn:disabled { opacity:0.5; cursor:default; }
.chg { display:grid; grid-template-columns: 26px 1fr auto; gap:10px; align-items:flex-start; padding:10px 16px; border-bottom:1px solid var(--hairline); font-size:13px; }
.chg:last-child { border-bottom:0; }
.chg.done { opacity:0.55; }
.ico { width:22px; height:22px; border-radius:7px; display:inline-flex; align-items:center; justify-content:center; }
.ico.added { background:var(--green-soft); color:#1f8a3c; }
.ico.removed { background:var(--red-soft); color:var(--red); }
.ico.changed { background:var(--amber-soft); color:#b5701f; }
.what { font-weight:600; color:var(--ink); }
.what .act { font-weight:500; color:var(--ink-3); }
.fields { margin-top:3px; display:flex; flex-wrap:wrap; gap:4px 14px; font-size:12px; color:var(--ink-2); }
.fields b { color:var(--ink-3); font-weight:600; font-size:10px; text-transform:uppercase; letter-spacing:0.05em; margin-right:4px; }
.fields .old { text-decoration:line-through; color:var(--ink-3); }
.fields .new { color:var(--ink); font-weight:600; }
.who { font-size:11px; color:var(--ink-3); margin-top:3px; }
.tick { appearance:none; width:20px; height:20px; border:1.5px solid var(--hairline-2); border-radius:6px; background:var(--surface); cursor:pointer; display:inline-flex; align-items:center; justify-content:center; margin-top:1px; }
.tick:checked { background:var(--navy); border-color:var(--navy); }
.tick:checked::after { content:''; width:5px; height:9px; border:solid #fff; border-width:0 2px 2px 0; transform:rotate(45deg) translate(-1px,-1px); }
@media (max-width: 700px) { .chg { grid-template-columns: 22px 1fr; } .chg .tickcell { grid-column: 1; grid-row: 1; } }
`

const show = (v) => (v == null || v === '' ? '—' : String(v))
const when = (iso) => new Date(iso).toLocaleString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function ChangeFields({ c }) {
  if (c.action === 'changed') {
    return (
      <div className="fields">
        {Object.keys(c.after || {}).map((f) => (
          <span key={f}><b>{FIELD_LABELS[f] || f}</b><span className="old">{show(c.before?.[f])}</span> → <span className="new">{show(c.after[f])}</span></span>
        ))}
      </div>
    )
  }
  const row = c.action === 'added' ? c.after : c.before
  return (
    <div className="fields">
      {CUTTING_FIELDS.filter((f) => f !== 'part_description' && row?.[f] != null && row[f] !== '').map((f) => (
        <span key={f}><b>{FIELD_LABELS[f]}</b>{show(row[f])}</span>
      ))}
    </div>
  )
}

const ICONS = { added: Plus, removed: Minus, changed: Pencil }
const VERB = { added: 'added', removed: 'removed', changed: 'changed' }

export default function CuttingChangesScreen() {
  const { user } = useAppData()
  const [view, setView] = useState('open')
  const [changes, setChanges] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(null)

  useEffect(() => {
    let live = true
    loadCuttingChanges({ openOnly: view === 'open' })
      .then((data) => { if (live) { setChanges(data); setError(null) } })
      .catch((e) => { if (live) setError(e.message || String(e)) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [view])
  const switchView = (v) => {
    if (v === view) return
    setLoading(true)
    setView(v)
  }

  // Group by product, oldest change first inside a product (the order to type them in).
  const groups = useMemo(() => {
    const m = new Map()
    for (const c of changes) {
      const k = c.product_id || c.product_code
      if (!m.has(k)) m.set(k, { key: k, code: c.product_code, name: c.product_name, items: [] })
      m.get(k).items.push(c)
    }
    for (const g of m.values()) g.items.sort((a, b) => a.changed_at.localeCompare(b.changed_at))
    return [...m.values()]
  }, [changes])

  const setDone = async (ids, done, busyKey) => {
    setBusy(busyKey); setError(null)
    try {
      await markCuttingChangesDone(ids, done, user?.name)
      const now = new Date().toISOString()
      setChanges((list) => (view === 'open' && done
        ? list.filter((c) => !ids.includes(c.id))
        : list.map((c) => (ids.includes(c.id) ? { ...c, done_at: done ? now : null, done_by: done ? user?.name : null } : c))))
    } catch (e) {
      setError(e.message || String(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <style>{styles}</style>
      <div className="app">
        <Sidebar />
        <main className="main">
          <div className="topbar">
            <div>
              <h1>Cutting Changes</h1>
              <div className="sub">
                Cutting-list edits made in the app. Copy them into Access, then tick them off.
                The cutting-list import skips a product until its changes are ticked off, so an
                import never wipes out a fix made in the factory.
              </div>
            </div>
            <div className="topbar-actions"><TopbarActions /></div>
          </div>

          <div className="controls">
            <div className="seg">
              <button aria-pressed={view === 'open'} onClick={() => switchView('open')}>Still to do in Access</button>
              <button aria-pressed={view === 'all'} onClick={() => switchView('all')}>All (last 1000)</button>
            </div>
          </div>

          {error && <div className="state err">{error}</div>}
          {loading && <div className="state">Loading changes…</div>}
          {!loading && !error && groups.length === 0 && (
            <div className="state">
              {view === 'open' ? 'Nothing to copy into Access. Access is up to date.' : 'No cutting-list changes yet.'}
            </div>
          )}

          {!loading && groups.map((g) => {
            const openIds = g.items.filter((c) => !c.done_at).map((c) => c.id)
            return (
              <div key={g.key} className="grp">
                <div className="grp-head">
                  <div>
                    <div className="code">{g.code}</div>
                    <div className="name">{g.name || g.code}</div>
                  </div>
                  <span className="sp" />
                  <Link className="btn" to="/products">Open products</Link>
                  {openIds.length > 0 && (
                    <button className="btn" disabled={busy != null} onClick={() => setDone(openIds, true, g.key)}>
                      {busy === g.key ? <Loader2 size={12} /> : <Check size={12} />} All done in Access
                    </button>
                  )}
                </div>
                {g.items.map((c) => {
                  const Icon = ICONS[c.action] || Pencil
                  return (
                    <div key={c.id} className={`chg ${c.done_at ? 'done' : ''}`}>
                      <span className={`ico ${c.action}`}><Icon size={13} /></span>
                      <div>
                        <div className="what">{c.part_description || '—'} <span className="act">{VERB[c.action]}</span></div>
                        <ChangeFields c={c} />
                        <div className="who">
                          {c.changed_by || 'Someone'} · {when(c.changed_at)}
                          {c.done_at && <> · in Access ({c.done_by || '—'}, {when(c.done_at)})</>}
                        </div>
                      </div>
                      <span className="tickcell">
                        {c.done_at ? (
                          <button className="btn" disabled={busy != null} title="Not in Access after all" onClick={() => setDone([c.id], false, c.id)}>
                            <RotateCcw size={12} /> Undo
                          </button>
                        ) : (
                          <input type="checkbox" className="tick" title="Done in Access" disabled={busy != null}
                            onChange={() => setDone([c.id], true, c.id)} />
                        )}
                      </span>
                    </div>
                  )
                })}
              </div>
            )
          })}
        </main>
      </div>
    </>
  )
}
