import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Scissors, Edit2, Plus, X, Check, Loader2, AlertTriangle, ChevronDown, Printer } from 'lucide-react'
import { useAppData } from '../store/AppDataContext'
import { useCuttingData } from '../store/useCuttingData'
import { saveCuttingList } from '../lib/cuttingList'
import { computeProductSteel } from '../lib/cuttingListCore'
import { formatRand } from '../lib/costing'
import { cuttingListPrintHtml, cuttingPlans } from '../lib/printCuttingList'

// The cutting list of one product, on the Products screen (expanded card and
// Edit Product form). Mostly edited in Access and imported; Boss / Manager can
// fix a row here, and every edit is logged on the Cutting Changes page for
// Access. Process and PriorityS come in with the import and are kept as they
// are, but not shown. Uses the Products screen's .section-hd / .ibtn styles.

const styles = `
.cl { margin-top: 4px; }
.cl .section-hd .label { display: inline-flex; align-items: center; gap: 7px; }
.cl-sum { font-size: 12px; color: var(--ink-3); font-weight: 500; letter-spacing: 0; text-transform: none; }
.cl-sum b { color: var(--ink); font-weight: 600; }
.cl-box { border: 1px solid var(--hairline); border-radius: 14px; background: var(--surface); box-shadow: 0 2px 8px rgba(0,0,0,0.06); }
.cl-scroll { overflow-x: auto; overflow-y: visible; }
.cl-grid { display: grid; align-items: center; column-gap: 10px; padding: 0 14px; min-width: 640px; }
.cl-grid.view { grid-template-columns: minmax(130px, 1.5fr) minmax(150px, 1.6fr) 52px 76px 76px minmax(90px, 1fr); }
.cl-grid.view.boss { grid-template-columns: minmax(130px, 1.5fr) minmax(150px, 1.6fr) 52px 76px 76px minmax(90px, 1fr) 84px 84px; min-width: 820px; }
.cl-grid.edit { grid-template-columns: minmax(150px, 1.5fr) minmax(170px, 1.6fr) 64px 84px 84px minmax(110px, 1fr) 30px; min-width: 760px; }
.cl-head-row { background: var(--surface-2); border-radius: 14px 14px 0 0; border-bottom: 1px solid var(--hairline); }
.cl-th { font-size: 9px; color: var(--ink-3); font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; padding: 10px 0 8px; }
.cl-row { border-bottom: 1px solid var(--hairline); }
.cl-row:last-child { border-bottom: 0; }
.cl-row.view > div { padding: 10px 0; font-size: 13px; color: var(--ink-2); min-width: 0; }
.cl-row.edit > div { padding: 7px 0; min-width: 0; }
.cl .r { text-align: right; font-variant-numeric: tabular-nums; }
.cl-part { font-weight: 600; color: var(--ink) !important; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cl-steel { display: flex; flex-direction: column; line-height: 1.25; }
.cl-steel b { font-size: 12px; font-weight: 700; color: var(--navy); letter-spacing: 0.01em; }
.cl-steel span { font-size: 11px; color: var(--ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cl-steel.unknown b { color: var(--amber); }
.cl-note { font-size: 12px; color: var(--ink-3) !important; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cl-money { font-weight: 600; color: var(--ink) !important; }
.cl-money.soft { font-weight: 500; color: var(--ink-3) !important; }
.cl-foot { display: flex; justify-content: flex-end; gap: 18px; padding: 10px 14px; border-top: 1px solid var(--hairline); background: var(--surface-2); border-radius: 0 0 14px 14px; font-size: 12px; color: var(--ink-3); font-variant-numeric: tabular-nums; }
.cl-foot b { color: var(--ink); font-weight: 700; }

.cl-in { width: 100%; font: inherit; font-size: 13px; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--hairline); background: var(--surface-2); color: var(--ink); outline: 0; transition: border-color 120ms, background 120ms, box-shadow 120ms; }
.cl-in:focus { background: var(--surface); border-color: var(--navy); box-shadow: 0 0 0 3px rgba(31,42,68,0.08); }
.cl-in::placeholder { color: var(--ink-3); }
.cl-in.r { text-align: right; }
.cl-combo { position: relative; }
.cl-combo .cl-in { padding-right: 28px; cursor: pointer; }
.cl-combo .cl-in:focus { cursor: text; }
.cl-combo .chev { position: absolute; right: 9px; top: 50%; transform: translateY(-50%); color: var(--ink-3); pointer-events: none; }
.cl-menu { position: fixed; z-index: 1000; max-height: 260px; overflow-y: auto; background: var(--surface); border: 1px solid var(--hairline-2); border-radius: 12px; box-shadow: 0 12px 28px rgba(26,29,36,0.16); padding: 4px; }
.cl-opt { display: flex; flex-direction: column; gap: 1px; padding: 7px 10px; border-radius: 8px; cursor: pointer; font-size: 13px; color: var(--ink); }
.cl-opt small { font-size: 11px; color: var(--ink-3); }
.cl-opt.active { background: var(--navy-soft); }
.cl-opt.on { font-weight: 700; color: var(--navy); }
.cl-menu .none { padding: 8px 10px; font-size: 12px; color: var(--ink-3); font-style: italic; }
.cl-x { appearance: none; border: 0; background: transparent; color: var(--ink-3); cursor: pointer; width: 28px; height: 28px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; }
.cl-x:hover { color: var(--red); background: var(--red-soft); }
.cl-add { margin: 10px 14px 12px; }

.cl-empty { padding: 16px; font-size: 13px; color: var(--ink-3); text-align: center; border: 1px dashed var(--hairline-2); border-radius: 14px; }
.cl-msg { font-size: 12px; margin-top: 8px; color: var(--ink-2); display: flex; align-items: center; gap: 6px; }
.cl-msg.err { color: var(--red); }
.cl-msg.warn { color: var(--amber); }
.cl-msg a { color: var(--navy); font-weight: 700; }
.cl-print-bg { position: fixed; inset: 0; z-index: 2000; background: rgba(20,24,34,0.45); display: flex; align-items: center; justify-content: center; padding: 24px 16px; }
.cl-print { background: var(--surface); border-radius: 16px; box-shadow: 0 24px 60px rgba(0,0,0,0.25); width: min(900px, 100%); height: min(92vh, 1100px); display: flex; flex-direction: column; overflow: hidden; }
.cl-print-hd { display: flex; align-items: center; gap: 8px; padding: 12px 16px; border-bottom: 1px solid var(--hairline); }
.cl-print-hd .t { font-size: 14px; font-weight: 600; color: var(--ink); flex: 1; }
.cl-print-hd .ibtn { border-radius: 999px; }
.cl-print iframe { flex: 1; width: 100%; border: 0; background: #fff; }
.cl-print-opts { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 18px; padding: 10px 16px; border-bottom: 1px solid var(--hairline); background: var(--surface-2); font-size: 12px; font-weight: 600; color: var(--ink-2); }
.cl-print-opts label { display: inline-flex; align-items: center; gap: 7px; }
.cl-print-opts .cl-in { width: 72px; padding: 6px 9px; font-weight: 700; }
.cl-print-sum { margin-left: auto; display: inline-flex; flex-wrap: wrap; gap: 4px 12px; font-weight: 500; color: var(--ink-3); }
.cl-print-sum b { color: var(--ink); font-size: 14px; }
.cl-print-sum .all { color: var(--ink-2); }
.cl .spin { animation: cl-spin 800ms linear infinite; }
@keyframes cl-spin { to { transform: rotate(360deg); } }
`

// Text box with a dropdown list: opens on click showing every option, filters
// once you type, and still accepts a value that isn't in the list. The list is
// fixed-positioned so the table's sideways scroll can't clip it.
function Combo({ value, onChange, options, placeholder }) {
  const [menuAt, setMenuAt] = useState(null) // { left, top, width } while open
  const [typed, setTyped] = useState(false)
  const [active, setActive] = useState(0)

  const shown = useMemo(() => {
    const q = String(value || '').trim().toLowerCase()
    if (!typed || !q) return options
    return options.filter((o) => o.value.toLowerCase().includes(q) || (o.hint || '').toLowerCase().includes(q))
  }, [options, value, typed])

  const openAt = (el) => {
    const r = el.getBoundingClientRect()
    setMenuAt({ left: r.left, top: r.bottom + 4, width: Math.max(r.width, 240) })
  }
  const close = () => { setMenuAt(null); setTyped(false) }
  const pick = (v) => { onChange(v); close() }
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!menuAt) openAt(e.currentTarget); setActive((a) => Math.min(a + 1, shown.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
    else if (e.key === 'Enter' && menuAt && shown[active]) { e.preventDefault(); pick(shown[active].value) }
    else if (e.key === 'Escape') close()
  }

  return (
    <div className="cl-combo">
      <input
        className="cl-in"
        value={value ?? ''}
        placeholder={placeholder}
        onFocus={(e) => { openAt(e.currentTarget); setTyped(false); setActive(0) }}
        onClick={(e) => { if (!menuAt) openAt(e.currentTarget) }}
        onBlur={close}
        onChange={(e) => { onChange(e.target.value); setTyped(true); setActive(0); if (!menuAt) openAt(e.currentTarget) }}
        onKeyDown={onKey}
      />
      <ChevronDown size={14} className="chev" />
      {menuAt && (
        <div className="cl-menu" style={menuAt} onMouseDown={(e) => e.preventDefault()}>
          {shown.length === 0 ? (
            <div className="none">{options.length ? 'No match. Your own text will be kept.' : 'Nothing to pick yet. Type a name.'}</div>
          ) : shown.map((o, i) => (
            <div
              key={o.value}
              className={`cl-opt ${i === active ? 'active' : ''} ${o.value === value ? 'on' : ''}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(o.value)}
            >
              {o.value}
              {o.hint && <small>{o.hint}</small>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// Print preview inside the app (no pop-up window), printed from the frame.
// Qty, bar length and blade width drive the cutting plan; bar length and
// blade width are remembered on this device.
const PRINT_PREFS = 'cuttingList.printPrefs'
function loadPrefs() {
  try { return { barM: 6, kerfMm: 3, ...JSON.parse(localStorage.getItem(PRINT_PREFS) || '{}') } } catch { return { barM: 6, kerfMm: 3 } }
}

function PrintPreview({ product, rows, materialByCode, onClose }) {
  const frame = useRef(null)
  const [qty, setQty] = useState('1')
  const [barM, setBarM] = useState(() => String(loadPrefs().barM))
  const [kerf, setKerf] = useState(() => String(loadPrefs().kerfMm))

  const q = Math.max(1, Math.round(Number(qty) || 1))
  const barMm = Math.max(100, Math.round((Number(String(barM).replace(',', '.')) || 6) * 1000))
  const kerfMm = Math.max(0, Number(String(kerf).replace(',', '.')) || 0)
  const settings = useDeferredValue(useMemo(() => ({ q, barMm, kerfMm }), [q, barMm, kerfMm]))

  useEffect(() => {
    try { localStorage.setItem(PRINT_PREFS, JSON.stringify({ barM: barMm / 1000, kerfMm })) } catch { /* private mode */ }
  }, [barMm, kerfMm])

  const plans = useMemo(
    () => cuttingPlans({ rows, qty: settings.q, barMm: settings.barMm, kerfMm: settings.kerfMm }),
    [rows, settings],
  )
  const html = useMemo(
    () => cuttingListPrintHtml({ product, rows, materialByCode, qty: settings.q, barMm: settings.barMm, kerfMm: settings.kerfMm, plans }),
    [product, rows, materialByCode, settings, plans],
  )
  const totalBars = plans.reduce((s, p) => s + p.plan.barCount, 0)

  return (
    <div className="cl-print-bg" onClick={onClose}>
      <div className="cl-print" onClick={(e) => e.stopPropagation()}>
        <div className="cl-print-hd">
          <span className="t">Print cutting list · {product.code}</span>
          <button type="button" className="ibtn primary" onClick={() => frame.current?.contentWindow?.print()}>
            <Printer size={12} className="ic" /> Print
          </button>
          <button type="button" className="ibtn" onClick={onClose}>
            <X size={12} className="ic" /> Close
          </button>
        </div>
        <div className="cl-print-opts">
          <label>Qty to make <input className="cl-in r" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} onFocus={(e) => e.target.select()} /></label>
          <label>Bar length <input className="cl-in r" inputMode="decimal" value={barM} onChange={(e) => setBarM(e.target.value)} /> m</label>
          <label>Saw blade <input className="cl-in r" inputMode="decimal" value={kerf} onChange={(e) => setKerf(e.target.value)} /> mm</label>
          <span className="cl-print-sum">
            {plans.map((p) => <span key={p.code}><b>{p.plan.barCount}</b> × {p.code}</span>)}
            {plans.length > 1 && <span className="all">= <b>{totalBars}</b> bars</span>}
          </span>
        </div>
        <iframe ref={frame} title="Cutting list print preview" srcDoc={html} />
      </div>
    </div>
  )
}

const newRow = () => ({ part_description: '', lmq: 1, c_length: '', q_length: '', steel_code: '', note: '' })
const fmtMm = (v) => (v == null || v === '' ? '—' : Number(v).toLocaleString('en-ZA', { maximumFractionDigits: 1 }))

// partNames: the product's parts offered in the Part dropdown (the edit form
// passes its current, possibly unsaved, parts; otherwise the saved ones).
export default function CuttingListPanel({ product, canModify, partNames }) {
  const { user, partsByProduct } = useAppData()
  const isBoss = user?.role === 'Boss'
  const { rowsByProduct, materialByCode, priceByCode, materials, applyProductRows, loading, error } = useCuttingData()
  const rows = useMemo(() => rowsByProduct.get(product.id) || [], [rowsByProduct, product.id])

  const [editing, setEditing] = useState(null) // draft rows while editing
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState(null)
  const [printing, setPrinting] = useState(false)

  const steel = useMemo(() => computeProductSteel(rows, priceByCode), [rows, priceByCode])

  const partOptions = useMemo(() => {
    const names = partNames ?? (partsByProduct?.get(product.id) || []).map((p) => p.name)
    return [...new Set(names.map((n) => String(n || '').trim()).filter(Boolean))].map((value) => ({ value }))
  }, [partNames, partsByProduct, product.id])
  const steelOptions = useMemo(
    () => materials.map((m) => ({ value: m.code, hint: m.description })),
    [materials],
  )

  const startEdit = () => {
    setMsg(null)
    setEditing(rows.length ? rows.map((r) => ({ ...r })) : [newRow()])
  }
  const setField = (i, f, v) => setEditing((list) => list.map((r, j) => (j === i ? { ...r, [f]: v } : r)))
  const save = async () => {
    setSaving(true); setMsg(null)
    try {
      const result = await saveCuttingList(product.id, rows, editing.filter((r) => String(r.part_description || '').trim()))
      applyProductRows(product.id, result.rows)
      setEditing(null)
      setMsg(result.changes
        ? { kind: 'ok', text: `Saved. ${result.changes} change${result.changes === 1 ? '' : 's'} added to the list for Access.`, link: true }
        : { kind: 'ok', text: 'Nothing changed.' })
    } catch (e) {
      setMsg({ kind: 'err', text: e.message || String(e) })
    } finally {
      setSaving(false)
    }
  }

  if (loading && !rows.length) return null

  return (
    <div className="cl" onClick={(e) => e.stopPropagation()}>
      <style>{styles}</style>
      <div className="section-hd">
        <span className="label">
          <Scissors size={12} /> Cutting list
          {steel.hasRows && !editing && (
            <span className="cl-sum">
              · {rows.length} cut{rows.length === 1 ? '' : 's'} · <b>{steel.meters.toFixed(2)} m</b>
            </span>
          )}
        </span>
        <div style={{ display: 'inline-flex', gap: 6 }}>
          {!editing && rows.length > 0 && (
            <button type="button" className="ibtn" onClick={() => setPrinting(true)} title="Print for the factory (no prices)">
              <Printer size={12} className="ic" /> Print
            </button>
          )}
          {canModify && !editing && (
            <button type="button" className="ibtn" onClick={startEdit}>
              {rows.length ? <Edit2 size={12} className="ic" /> : <Plus size={12} className="ic" />}
              {rows.length ? 'Edit cutting list' : 'Add cutting list'}
            </button>
          )}
          {editing && (
            <>
              <button type="button" className="ibtn" onClick={() => setEditing(null)} disabled={saving}>
                <X size={12} className="ic" /> Cancel
              </button>
              <button type="button" className="ibtn primary" onClick={save} disabled={saving}>
                {saving ? <Loader2 size={12} className="ic spin" /> : <Check size={12} className="ic" />} Save cutting list
              </button>
            </>
          )}
        </div>
      </div>

      {error && <div className="cl-msg err"><AlertTriangle size={13} /> {error}</div>}

      {!editing && !rows.length && !error && (
        <div className="cl-empty">No cutting list yet. Import it from Access on the Import page{canModify ? ', or add it here' : ''}.</div>
      )}

      {!editing && rows.length > 0 && (
        <div className="cl-box">
          <div className="cl-scroll">
            <div className={`cl-grid view ${isBoss ? 'boss' : ''} cl-head-row`}>
              <div className="cl-th">Part</div>
              <div className="cl-th">Steel</div>
              <div className="cl-th r">LMQ</div>
              <div className="cl-th r">cLength</div>
              <div className="cl-th r">qLength</div>
              <div className="cl-th">Note</div>
              {isBoss && <div className="cl-th r">Quote</div>}
              {isBoss && <div className="cl-th r">Cost</div>}
            </div>
            {rows.map((r, i) => {
              const mat = r.steel_code ? materialByCode.get(r.steel_code) : null
              const line = steel.lines[i]
              return (
                <div key={r.id} className={`cl-grid view ${isBoss ? 'boss' : ''} cl-row`}>
                  <div className="cl-part" title={r.part_description}>{r.part_description}</div>
                  <div className={`cl-steel ${r.steel_code && !mat ? 'unknown' : ''}`} title={r.steel_code && !mat ? 'Not in the steel list yet' : mat?.description}>
                    <b>{r.steel_code || '—'}</b>
                    {mat?.description && <span>{mat.description}</span>}
                  </div>
                  <div className="r">{Number(r.lmq)}</div>
                  <div className="r">{fmtMm(r.c_length)}</div>
                  <div className="r">{fmtMm(r.q_length)}</div>
                  <div className="cl-note" title={r.note || undefined}>{r.note || ''}</div>
                  {isBoss && <div className="r cl-money soft">{line?.pricePerM != null ? formatRand(line.quoted) : '—'}</div>}
                  {isBoss && <div className="r cl-money">{line?.costPerM != null ? formatRand(line.cost) : '—'}</div>}
                </div>
              )
            })}
          </div>
          {isBoss && (
            <div className="cl-foot">
              <span>Steel per product</span>
              <span>quote <b>{formatRand(steel.quoted)}</b></span>
              <span>cost <b>{formatRand(steel.cost)}</b></span>
            </div>
          )}
        </div>
      )}

      {editing && (
        <div className="cl-box">
          <div className="cl-scroll">
            <div className="cl-grid edit cl-head-row">
              <div className="cl-th">Part</div>
              <div className="cl-th">Steel</div>
              <div className="cl-th r">LMQ</div>
              <div className="cl-th r">cLength</div>
              <div className="cl-th r">qLength</div>
              <div className="cl-th">Note</div>
              <div className="cl-th" />
            </div>
            {editing.map((r, i) => (
              <div key={r.id || `new-${i}`} className="cl-grid edit cl-row">
                <div><Combo value={r.part_description} onChange={(v) => setField(i, 'part_description', v)} options={partOptions} placeholder="Pick a part" /></div>
                <div><Combo value={r.steel_code} onChange={(v) => setField(i, 'steel_code', v)} options={steelOptions} placeholder="Steel code" /></div>
                <div><input className="cl-in r" inputMode="decimal" value={r.lmq ?? ''} onChange={(e) => setField(i, 'lmq', e.target.value)} /></div>
                <div><input className="cl-in r" inputMode="decimal" value={r.c_length ?? ''} onChange={(e) => setField(i, 'c_length', e.target.value)} placeholder="mm" /></div>
                <div><input className="cl-in r" inputMode="decimal" value={r.q_length ?? ''} onChange={(e) => setField(i, 'q_length', e.target.value)} placeholder="mm" /></div>
                <div><input className="cl-in" value={r.note ?? ''} onChange={(e) => setField(i, 'note', e.target.value)} /></div>
                <div>
                  <button type="button" className="cl-x" title="Remove row" onClick={() => setEditing((l) => l.filter((_, j) => j !== i))}>
                    <X size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
          <button type="button" className="add-step-btn cl-add" onClick={() => setEditing((l) => [...l, newRow()])}>
            <Plus size={12} /> Add row
          </button>
        </div>
      )}

      {isBoss && !editing && steel.hasRows && steel.hasMissing && (
        <div className="cl-msg warn"><AlertTriangle size={13} /> No price for: {steel.missingCodes.join(', ')}</div>
      )}
      {msg && (
        <div className={`cl-msg ${msg.kind === 'err' ? 'err' : ''}`}>
          {msg.text} {msg.link && <Link to="/cutting-changes">See changes</Link>}
        </div>
      )}

      {/* Print preview inside the app (no pop-up window), printed from the frame. */}
      {printing && (
        <PrintPreview product={product} rows={rows} materialByCode={materialByCode} onClose={() => setPrinting(false)} />
      )}
    </div>
  )
}
