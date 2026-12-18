import { useRef, useState } from 'react'
import Sidebar from '../components/Sidebar'
import TopbarActions from '../components/TopbarActions'
import {
  Search,
  Clock,
  Key,
  Moon,
  Sun,
  Printer,
  FileSpreadsheet,
  Upload,
  Check,
  AlertTriangle,
  Loader2,
  ListChecks,
  Wrench,
  Factory,
  Activity,
  Scissors,
  Coins,
} from 'lucide-react'
import { importOrders, importPartsMap } from '../lib/importCSV'
import { deleteProductsWithoutParts } from '../lib/saveProduct'
import { importSteelPartsMap } from '../lib/importSteelPartsMap'
import { importCuttingLists, importSteelList } from '../lib/cuttingList'
import { useCuttingData } from '../store/useCuttingData'
import { Trash2 } from 'lucide-react'
import { seedMachines } from '../lib/seedMachines'
import { recalculateAll } from '../lib/scheduling'
import { canEdit } from '../lib/auth'
import { useAppData } from '../store/AppDataContext'

const STAGES = {
  reading: 'Reading file',
  parsing: 'Parsing CSV',
  products: 'Ensuring products',
  customers: 'Ensuring customers',
  parts: 'Ensuring parts',
  classifying: 'Classifying records',
  orders: 'Upserting orders',
  prices: 'Saving prices',
  machine_steps: 'Upserting machine steps',
  steel: 'Saving steel list',
  cutting: 'Replacing cutting lists',
  done: 'Done',
}

const styles = `
:root {
  --bg: #f4f2ee; --bg-2: #ece8e0;
  --surface: #ffffff; --surface-2: #fbf9f5; --surface-3: #f1eee7;
  --ink: #1a1d24; --ink-2: #4a4e5a; --ink-3: #8a8e99;
  --hairline: rgba(26,29,36,0.08); --hairline-2: rgba(26,29,36,0.12);
  --navy: #1f2a44; --navy-soft: rgba(31,42,68,0.08);
  --amber: #e89a3c; --amber-2: #f0ae5c; --amber-soft: rgba(232,154,60,0.14);
  --red: #d2533a; --red-soft: rgba(210,83,58,0.10);
  --green: #4caf6a; --green-soft: rgba(76,175,106,0.12);
  --blue: #4677c8; --blue-soft: rgba(70,119,200,0.12);
  --purple: #8b5fbf; --purple-soft: rgba(139,95,191,0.12);
  --shadow-card: 0 1px 0 rgba(255,255,255,0.6) inset, 0 1px 2px rgba(26,29,36,0.04), 0 8px 20px rgba(26,29,36,0.04);
  --r-md: 16px;
}
[data-theme="dark"] {
  --bg: #0e1118; --bg-2: #131722;
  --surface: #1a1f2c; --surface-2: #20263488; --surface-3: #232938;
  --ink: #f1f2f5; --ink-2: #b8bcc8; --ink-3: #7c8090;
  --hairline: rgba(255,255,255,0.07); --hairline-2: rgba(255,255,255,0.12);
  --navy: #2e3d63; --navy-soft: rgba(88,114,180,0.18);
}
* { box-sizing: border-box; }
html, body {
  margin: 0; padding: 0; min-height: 100vh;
  font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
  color: var(--ink); letter-spacing: -0.01em;
  -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility;
  background: radial-gradient(120% 80% at 50% 0%, var(--surface-2) 0%, var(--bg) 40%, var(--bg-2) 100%);
}

.main { padding: 22px 28px 60px; min-width: 0; }
.topbar { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; margin-bottom: 22px; }
.topbar h1 { font-size: 28px; font-weight: 600; letter-spacing: -0.025em; margin: 0; line-height: 1.1; color: var(--ink); }
.topbar .sub { font-size: 13px; color: var(--ink-2); margin-top: 4px; }
.topbar-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.ibtn { appearance: none; border: 1px solid var(--hairline-2); background: var(--surface); color: var(--ink); font: inherit; font-size: 13px; font-weight: 500; padding: 9px 14px; border-radius: 12px; display: inline-flex; align-items: center; gap: 8px; cursor: pointer; box-shadow: 0 1px 2px rgba(26,29,36,0.04); transition: background 160ms; }
.ibtn:hover { background: var(--surface-2); }
.ibtn .ic { width: 15px; height: 15px; color: var(--ink-2); }
.ibtn.primary { background: var(--navy); color: white; border-color: var(--navy); box-shadow: 0 6px 14px rgba(31,42,68,0.22); }
.ibtn.primary:hover { background: #2a3656; }
.ibtn.primary .ic { color: white; }

.intro { background: var(--surface); border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 16px 18px; margin-bottom: 16px; box-shadow: var(--shadow-card); font-size: 13px; color: var(--ink-2); }
.intro b { color: var(--ink); font-weight: 600; }
.intro code { background: var(--surface-2); border: 1px solid var(--hairline); border-radius: 6px; padding: 1px 6px; font-size: 12px; font-family: ui-monospace, 'SF Mono', Menlo, monospace; color: var(--ink); }

.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: 16px; }

.imp-card { background: var(--surface); border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 20px; box-shadow: var(--shadow-card); display: flex; flex-direction: column; gap: 14px; }
.imp-head { display: flex; align-items: center; gap: 12px; }
.imp-head .icbox { width: 40px; height: 40px; border-radius: 12px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.imp-head .icbox.orders { background: var(--blue-soft); color: var(--blue); }
.imp-head .icbox.parts { background: var(--purple-soft); color: var(--purple); }
.imp-head .icbox.steel { background: var(--amber-soft); color: var(--amber); }
.imp-opt { display: flex; align-items: flex-start; gap: 8px; font-size: 12px; color: var(--ink-2); cursor: pointer; }
.imp-opt input { margin-top: 2px; }
.imp-head h2 { font-size: 17px; font-weight: 600; color: var(--ink); margin: 0; letter-spacing: -0.02em; }
.imp-head .desc { font-size: 12px; color: var(--ink-3); font-weight: 500; margin-top: 2px; }

.drop {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  padding: 22px;
  border: 1.5px dashed var(--hairline-2);
  border-radius: 14px;
  background: var(--surface-2);
  color: var(--ink-3); font-size: 13px;
  cursor: pointer;
  transition: background 160ms, border-color 160ms, color 160ms;
  text-align: center;
}
.drop:hover, .drop.dragover { background: var(--surface-3); border-color: var(--navy); color: var(--ink-2); }
.drop .ic { width: 22px; height: 22px; color: var(--ink-3); margin-bottom: 6px; }
.drop .filename { color: var(--ink); font-weight: 600; font-size: 13px; }
.drop .meta { font-size: 11px; color: var(--ink-3); margin-top: 2px; }
.drop input[type="file"] { display: none; }

.imp-btn-row { display: flex; gap: 8px; align-items: center; }
.imp-btn { flex: 1; background: var(--navy); color: white; border: 0; padding: 11px 16px; border-radius: 12px; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; box-shadow: 0 6px 14px rgba(31,42,68,0.22); display: inline-flex; align-items: center; justify-content: center; gap: 8px; transition: background 160ms; }
.imp-btn:hover:not(:disabled) { background: #2a3656; }
.imp-btn:disabled { opacity: 0.5; cursor: not-allowed; box-shadow: none; }
.imp-btn .ic { width: 14px; height: 14px; color: white; }
.imp-btn .ic.spin { animation: spin 800ms linear infinite; }
.btn-secondary { background: var(--surface-2); color: var(--ink-2); border: 1px solid var(--hairline-2); padding: 11px 14px; border-radius: 12px; font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; transition: background 160ms; }
.btn-secondary:hover { background: var(--surface); color: var(--ink); }

@keyframes spin { to { transform: rotate(360deg); } }

.progress { display: flex; flex-direction: column; gap: 6px; }
.progress .label { display: flex; align-items: center; justify-content: space-between; font-size: 11px; color: var(--ink-2); font-weight: 600; letter-spacing: 0.02em; }
.progress .bar { height: 6px; background: var(--surface-3); border: 1px solid var(--hairline); border-radius: 999px; overflow: hidden; }
.progress .bar i { display: block; height: 100%; background: var(--navy); transition: width 200ms ease; }

.result { background: var(--surface-2); border: 1px solid var(--hairline); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.result-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
.stat { background: var(--surface); border: 1px solid var(--hairline); border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 2px; }
.stat .l { font-size: 10px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-3); }
.stat .v { font-size: 20px; font-weight: 700; color: var(--ink); letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.stat.added .v { color: var(--green); }
.stat.updated .v { color: var(--blue); }
.stat.skipped .v { color: var(--amber); }
.stat.errors .v { color: var(--red); }

.errors-list { max-height: 160px; overflow-y: auto; background: var(--surface); border: 1px solid var(--hairline); border-radius: 10px; padding: 8px 12px; font-size: 12px; color: var(--ink-2); display: flex; flex-direction: column; gap: 3px; }
.errors-list .err-row { display: flex; gap: 10px; font-variant-numeric: tabular-nums; }
.errors-list .err-row b { color: var(--red); font-weight: 700; min-width: 60px; }

.fail-banner { background: var(--red-soft); border: 1px solid rgba(210,83,58,0.25); color: var(--red); border-radius: 12px; padding: 12px 14px; font-size: 13px; display: flex; align-items: flex-start; gap: 10px; }
.fail-banner .msg { white-space: pre-line; font-family: ui-monospace, 'SF Mono', Menlo, monospace; font-size: 12px; line-height: 1.5; word-break: break-word; }
.fail-banner svg { flex-shrink: 0; margin-top: 2px; }
`

function ImportCard({
  title, description, icon, accent,
  busy, file, setFile, onRun, progress, result, error, canModify = true,
  kind, children,
}) {
  const inputRef = useRef(null)
  const [drag, setDrag] = useState(false)

  const onPick = () => inputRef.current?.click()
  const onChange = (e) => {
    const f = e.target.files?.[0]
    if (f) setFile(f)
    e.target.value = ''
  }
  const onDrop = (e) => {
    e.preventDefault(); setDrag(false)
    const f = e.dataTransfer.files?.[0]
    if (f) setFile(f)
  }

  const pct = progress && progress.total > 0
    ? Math.round((progress.current / progress.total) * 100)
    : (progress?.stage === 'done' ? 100 : 0)

  return (
    <div className="imp-card">
      <div className="imp-head">
        <div className={`icbox ${accent}`}>{icon}</div>
        <div>
          <h2>{title}</h2>
          <div className="desc">{description}</div>
        </div>
      </div>

      <div
        className={`drop ${drag ? 'dragover' : ''}`}
        onClick={onPick}
        onDragOver={e => { e.preventDefault(); setDrag(true) }}
        onDragLeave={() => setDrag(false)}
        onDrop={onDrop}
      >
        <input ref={inputRef} type="file" accept=".csv,text/csv,text/plain" onChange={onChange} />
        {file ? (
          <>
            <FileSpreadsheet size={22} strokeWidth={1.8} className="ic" />
            <div className="filename">{file.name}</div>
            <div className="meta">{(file.size / 1024).toFixed(1)} KB · click to replace, or drop a new file</div>
          </>
        ) : (
          <>
            <Upload size={22} strokeWidth={1.8} className="ic" />
            <div>Click to choose a CSV file</div>
            <div className="meta">or drag &amp; drop · Access exports (latin-1) supported</div>
          </>
        )}
      </div>

      {children}

      <div className="imp-btn-row">
        <button className="imp-btn" disabled={!file || busy || !canModify} onClick={onRun}>
          {busy
            ? (<><Loader2 size={14} strokeWidth={2.4} className="ic spin" /> Importing…</>)
            : (<><Upload size={14} strokeWidth={2.4} className="ic" /> Import to Supabase</>)}
        </button>
        {file && !busy && <button className="btn-secondary" onClick={() => setFile(null)}>Clear</button>}
      </div>
      {!canModify && (
        <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>
          Read-only — sign in as Boss or Manager to import.
        </div>
      )}

      {progress && (
        <div className="progress">
          <div className="label">
            <span>{STAGES[progress.stage] || progress.stage}</span>
            <span>{progress.total > 0 ? `${progress.current} / ${progress.total}` : '…'}</span>
          </div>
          <div className="bar"><i style={{ width: `${Math.min(pct, 100)}%` }} /></div>
        </div>
      )}

      {error && (
        <div className="fail-banner">
          <AlertTriangle size={16} strokeWidth={2} />
          <div>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>Import failed</div>
            <div className="msg">{error}</div>
          </div>
        </div>
      )}

      {result && !error && <ResultPanel result={result} kind={kind || accent} />}
    </div>
  )
}

function CuttingResultPanel({ result }) {
  const stats = [
    { l: 'Products', v: result.products, mod: 'added' },
    { l: 'Rows saved', v: result.rowsSaved, mod: 'updated' },
    { l: 'Skipped', v: result.skippedOpen.length + result.unknownProducts.length, mod: 'skipped' },
    { l: 'Errors', v: result.errors.length, mod: 'errors' },
  ]
  const list = (items) => items.slice(0, 40).join(', ') + (items.length > 40 ? `, …and ${items.length - 40} more` : '')
  return (
    <div className="result">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: 'var(--green)' }}>
        <Check size={15} strokeWidth={2.4} /> Import complete — {result.parsed} rows read
      </div>
      <div className="result-grid">
        {stats.map(s => (
          <div key={s.l} className={`stat ${s.mod}`}>
            <span className="l">{s.l}</span>
            <span className="v">{s.v}</span>
          </div>
        ))}
      </div>
      {result.skippedOpen.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--amber)', fontWeight: 600 }}>
          Not replaced, because these have app changes still to copy into Access (see Cutting Changes): {list(result.skippedOpen)}
        </div>
      )}
      {result.unknownProducts.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--amber)' }}>
          Product codes not found in the app: {list(result.unknownProducts)}
        </div>
      )}
      {result.unknownSteel?.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>
          Steel codes not in the steel list yet (no price): {list(result.unknownSteel)}
        </div>
      )}
      {result.errors.length > 0 && (
        <div className="errors-list">
          {result.errors.slice(0, 50).map((e, i) => (
            <div key={i} className="err-row"><b>Line {e.line}</b><span>{e.reason}</span></div>
          ))}
        </div>
      )}
    </div>
  )
}

function ResultPanel({ result, kind }) {
  if (kind === 'cutting') return <CuttingResultPanel result={result} />
  const stats = []
  if (kind === 'steellist') {
    stats.push({ l: 'Codes saved', v: result.saved, mod: 'added' })
    stats.push({ l: 'Errors', v: result.errors.length, mod: 'errors' })
  } else if (kind === 'orders') {
    stats.push({ l: 'Added', v: result.added, mod: 'added' })
    stats.push({ l: 'Updated', v: result.updated, mod: 'updated' })
    stats.push({ l: 'Skipped', v: result.skipped, mod: 'skipped' })
    stats.push({ l: 'Errors', v: result.errors.length, mod: 'errors' })
  } else {
    stats.push({ l: 'Steps added', v: result.stepsAdded, mod: 'added' })
    stats.push({ l: 'Steps updated', v: result.stepsUpdated, mod: 'updated' })
    stats.push({ l: 'Skipped rows', v: result.skipped, mod: 'skipped' })
    stats.push({ l: 'Errors', v: result.errors.length, mod: 'errors' })
  }
  return (
    <div className="result">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: 'var(--green)' }}>
        <Check size={15} strokeWidth={2.4} /> Import complete — {result.parsed} rows processed
      </div>
      <div className="result-grid">
        {stats.map(s => (
          <div key={s.l} className={`stat ${s.mod}`}>
            <span className="l">{s.l}</span>
            <span className="v">{s.v}</span>
          </div>
        ))}
      </div>

      {(result.productsCreated > 0 || result.customersCreated > 0 || result.partsCreated > 0 || result.assembliesFlagged > 0) && (
        <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>
          {result.productsCreated > 0 && <span>· <b style={{ color: 'var(--ink-2)' }}>{result.productsCreated}</b> products auto-created </span>}
          {result.customersCreated > 0 && <span>· <b style={{ color: 'var(--ink-2)' }}>{result.customersCreated}</b> customers auto-created </span>}
          {result.partsCreated > 0 && <span>· <b style={{ color: 'var(--ink-2)' }}>{result.partsCreated}</b> parts created </span>}
          {result.assembliesFlagged > 0 && <span>· <b style={{ color: 'var(--ink-2)' }}>{result.assembliesFlagged}</b> flagged as assembly </span>}
        </div>
      )}

      {kind === 'orders' && result.scheduled != null && (
        <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>
          · <b style={{ color: 'var(--green)' }}>{result.scheduled}</b> scheduled
          {result.scheduleSkipped > 0 && (
            <span>
              {' '}· {result.scheduleSkipped} skipped
              {result.scheduleSkippedReasons && (
                <span> (
                  {[
                    result.scheduleSkippedReasons.noSendDate && `${result.scheduleSkippedReasons.noSendDate} no Send date`,
                    result.scheduleSkippedReasons.noRouting && `${result.scheduleSkippedReasons.noRouting} no routing`,
                    result.scheduleSkippedReasons.zeroMinutes && `${result.scheduleSkippedReasons.zeroMinutes} zero minutes`,
                    result.scheduleSkippedReasons.noQty && `${result.scheduleSkippedReasons.noQty} no qty`,
                  ].filter(Boolean).join(' · ')}
                )</span>
              )}
            </span>
          )}
        </div>
      )}
      {kind === 'orders' && result.pricesSaved > 0 && !result.pricesError && (
        <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>
          · <b style={{ color: 'var(--ink-2)' }}>{result.pricesSaved}</b> prices saved
        </div>
      )}
      {kind === 'orders' && result.pricesError && (
        <div style={{ fontSize: 12, color: 'var(--amber)' }}>
          Prices not saved: {result.pricesError}
        </div>
      )}
      {kind === 'orders' && result.datesError && (
        <div style={{ fontSize: 12, color: 'var(--amber)' }}>
          Order / requested dates not saved (run scripts/sql/05 first): {result.datesError}
        </div>
      )}
      {kind === 'orders' && result.scheduleError && (
        <div style={{ fontSize: 12, color: 'var(--red)' }}>
          Scheduling failed: {result.scheduleError}
        </div>
      )}
      {kind === 'orders' && result.flaggedForReview > 0 && (
        <div style={{ fontSize: 12, color: 'var(--amber)', fontWeight: 600 }}>
          ⚠️ <b>{result.flaggedForReview}</b> order{result.flaggedForReview === 1 ? '' : 's'} need{result.flaggedForReview === 1 ? 's' : ''} review — open the <b>Reconcile</b> page to link them to real products.
        </div>
      )}

      {result.errors.length > 0 && (
        <div className="errors-list">
          {result.errors.slice(0, 50).map((e, i) => (
            <div key={i} className="err-row">
              <b>Line {e.line}</b>
              <span>{e.reason}</span>
            </div>
          ))}
          {result.errors.length > 50 && (
            <div style={{ color: 'var(--ink-3)', fontStyle: 'italic', marginTop: 4 }}>
              …and {result.errors.length - 50} more
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function ImportScreen() {
  const canModify = canEdit()
  const appData = useAppData()
  const { reload: reloadAppData } = appData

  const [ordersFile, setOrdersFile] = useState(null)
  const [ordersBusy, setOrdersBusy] = useState(false)
  const [ordersProgress, setOrdersProgress] = useState(null)
  const [ordersResult, setOrdersResult] = useState(null)
  const [ordersError, setOrdersError] = useState(null)

  const [partsFile, setPartsFile] = useState(null)
  const [partsBusy, setPartsBusy] = useState(false)
  const [partsProgress, setPartsProgress] = useState(null)
  const [partsResult, setPartsResult] = useState(null)
  const [partsError, setPartsError] = useState(null)

  const [steelFile, setSteelFile] = useState(null)
  const [steelBusy, setSteelBusy] = useState(false)
  const [steelProgress, setSteelProgress] = useState(null)
  const [steelResult, setSteelResult] = useState(null)
  const [steelError, setSteelError] = useState(null)

  const isBoss = appData.user?.role === 'Boss'
  const { reload: reloadCuttingData } = useCuttingData()

  const [cutFile, setCutFile] = useState(null)
  const [cutBusy, setCutBusy] = useState(false)
  const [cutProgress, setCutProgress] = useState(null)
  const [cutResult, setCutResult] = useState(null)
  const [cutError, setCutError] = useState(null)
  const [cutOverwrite, setCutOverwrite] = useState(false)

  const [steelListFile, setSteelListFile] = useState(null)
  const [steelListBusy, setSteelListBusy] = useState(false)
  const [steelListProgress, setSteelListProgress] = useState(null)
  const [steelListResult, setSteelListResult] = useState(null)
  const [steelListError, setSteelListError] = useState(null)

  const [seedBusy, setSeedBusy] = useState(false)
  const [recalcBusy, setRecalcBusy] = useState(false)
  const [cleanupBusy, setCleanupBusy] = useState(false)

  const runCleanupOrphans = async () => {
    if (!window.confirm(
      'Delete every product that has zero parts mapped?\n\n' +
      'This removes the old auto-stub products from order imports.\n' +
      'Bowtie products are kept regardless (anything with "bowtie" in its code or description).\n\n' +
      'Cannot be undone.',
    )) return
    setCleanupBusy(true)
    try {
      const r = await deleteProductsWithoutParts()
      alert(
        `Removed ${r.deleted} orphan product${r.deleted === 1 ? '' : 's'}.\n` +
        `Kept ${r.keptBowtie} bowtie product${r.keptBowtie === 1 ? '' : 's'} (protected).\n` +
        `Kept ${r.keptOrderRef} product${r.keptOrderRef === 1 ? '' : 's'} still referenced by orders.\n` +
        `Total products scanned: ${r.total}.`,
      )
      reloadAppData()
    } catch (e) {
      alert(`Cleanup failed: ${e?.message || e}`)
    } finally {
      setCleanupBusy(false)
    }
  }

  const runRecalculate = async () => {
    setRecalcBusy(true)
    try {
      const r = await recalculateAll()
      const reasons = r.skippedReasons || {}
      const reasonLines = []
      if (reasons.noSendDate) reasonLines.push(`  · ${reasons.noSendDate} missing Send week/day`)
      if (reasons.noRouting) reasonLines.push(`  · ${reasons.noRouting} have no parts/machine routing`)
      if (reasons.zeroMinutes) reasonLines.push(`  · ${reasons.zeroMinutes} have zero machine minutes`)
      if (reasons.noQty) reasonLines.push(`  · ${reasons.noQty} have invalid Qty`)
      alert(
        'Schedule recalculated.\n' +
        `${r.scheduled} of ${r.total} orders updated\n` +
        (r.skipped > 0
          ? `${r.skipped} skipped:\n${reasonLines.join('\n')}`
          : 'No orders were skipped.'),
      )
    } catch (e) {
      alert(`Recalc failed: ${e?.message || e}`)
    } finally {
      setRecalcBusy(false)
    }
  }

  const runSeedMachines = async () => {
    setSeedBusy(true)
    try {
      const r = await seedMachines()
      alert(
        'Machines seeded.\n' +
        `Steel: ${r.steel.added} added, ${r.steel.skipped} skipped`,
      )
    } catch (e) {
      alert(`Seed failed: ${e?.message || e}`)
    } finally {
      setSeedBusy(false)
    }
  }

  const runOrders = async () => {
    setOrdersBusy(true); setOrdersError(null); setOrdersResult(null)
    setOrdersProgress({ stage: 'reading', current: 0, total: 0 })
    try {
      const r = await importOrders(ordersFile, p => setOrdersProgress(p))
      setOrdersResult(r)
      // Orders import may auto-create products/customers — refresh the cache.
      reloadAppData()
    } catch (e) {
      setOrdersError(e.message || String(e))
    } finally {
      setOrdersBusy(false)
    }
  }

  const runParts = async () => {
    setPartsBusy(true); setPartsError(null); setPartsResult(null)
    setPartsProgress({ stage: 'reading', current: 0, total: 0 })
    try {
      const r = await importPartsMap(partsFile, p => setPartsProgress(p))
      setPartsResult(r)
      reloadAppData()
    } catch (e) {
      setPartsError(e.message || String(e))
    } finally {
      setPartsBusy(false)
    }
  }

  const runSteel = async () => {
    setSteelBusy(true); setSteelError(null); setSteelResult(null)
    setSteelProgress({ stage: 'reading', current: 0, total: 0 })
    try {
      const r = await importSteelPartsMap(steelFile, p => setSteelProgress(p))
      setSteelResult({
        parsed: r.parsed,
        stepsAdded: r.stepsUpserted,
        stepsUpdated: 0,
        skipped: r.skipped,
        errors: r.errors,
        productsCreated: r.productsUpserted,
        partsCreated: r.partsUpserted,
        assembliesFlagged: r.assembliesFlagged,
      })
      reloadAppData()
    } catch (e) {
      setSteelError(e.message || String(e))
    } finally {
      setSteelBusy(false)
    }
  }

  const runCutting = async () => {
    setCutBusy(true); setCutError(null); setCutResult(null)
    setCutProgress({ stage: 'reading', current: 0, total: 0 })
    try {
      const r = await importCuttingLists(cutFile, { overwriteOpenChanges: cutOverwrite }, p => setCutProgress(p))
      setCutResult(r)
      setCutOverwrite(false)
      reloadCuttingData()
    } catch (e) {
      setCutError(e.message || String(e))
    } finally {
      setCutBusy(false)
    }
  }

  const runSteelList = async () => {
    setSteelListBusy(true); setSteelListError(null); setSteelListResult(null)
    setSteelListProgress({ stage: 'reading', current: 0, total: 0 })
    try {
      const r = await importSteelList(steelListFile, p => setSteelListProgress(p))
      setSteelListResult(r)
      reloadCuttingData()
    } catch (e) {
      setSteelListError(e.message || String(e))
    } finally {
      setSteelListBusy(false)
    }
  }

  return (
    <div className="app">
      <style>{styles}</style>
      <Sidebar />
      <main className="main">
        <div className="topbar">
          <div>
            <h1>Import Data</h1>
            <div className="sub">Bring in Orders and Parts Map CSVs from the Access exports</div>
          </div>
          <div className="topbar-actions">
            {canModify && (
              <button className="ibtn" onClick={runSeedMachines} disabled={seedBusy}>
                {seedBusy
                  ? (<><Loader2 size={15} strokeWidth={2} className="ic" style={{ animation: 'spin 800ms linear infinite' }} /> Seeding…</>)
                  : (<><Factory size={15} strokeWidth={2} className="ic" /> Seed Machines</>)}
              </button>
            )}
            {canModify && (
              <button className="ibtn" onClick={runRecalculate} disabled={recalcBusy}>
                {recalcBusy
                  ? (<><Loader2 size={15} strokeWidth={2} className="ic" style={{ animation: 'spin 800ms linear infinite' }} /> Recalculating…</>)
                  : (<><Activity size={15} strokeWidth={2} className="ic" /> Recalculate Schedule</>)}
              </button>
            )}
            {canModify && (
              <button className="ibtn" onClick={runCleanupOrphans} disabled={cleanupBusy}>
                {cleanupBusy
                  ? (<><Loader2 size={15} strokeWidth={2} className="ic" style={{ animation: 'spin 800ms linear infinite' }} /> Cleaning…</>)
                  : (<><Trash2 size={15} strokeWidth={2} className="ic" /> Delete Empty Products (keep Bowtie)</>)}
              </button>
            )}
            <TopbarActions iconSize={15} />
          </div>
        </div>

        <div className="intro">
          Imports are <b>idempotent</b>: re-uploading the same file just updates existing rows.
          Orders match on <code>Kwitasie #</code>; machine steps match on <code>Code</code> + <code>Seq</code>.
          Order columns: <code>Kwitasie #</code>, <code>Qty</code>, <code>Item</code>, <code>Tak</code> (required), plus <code>Beskrywing</code>, <code>Ord #</code>, <code>Group</code>, <code>Send</code>, <code>DDay</code>, <code>Note</code>, <code>Due</code>, <code>RDate</code> (requested date), <code>Bestel</code> (order date) and <code>Prys</code> (price, Boss-only) — any of these may be missing.
          Missing products and customers are auto-created as stubs — classify them on the Products / Customers screens afterwards.
          Files are decoded as <b>latin-1</b> to handle the Afrikaans characters from Access exports.
        </div>

        <div className="grid">
          <ImportCard
            title="Orders"
            description="OrderW22.csv — production order rows"
            icon={<ListChecks size={20} strokeWidth={1.8} />}
            accent="orders"
            busy={ordersBusy}
            file={ordersFile}
            setFile={setOrdersFile}
            onRun={runOrders}
            progress={ordersProgress}
            result={ordersResult}
            error={ordersError}
            canModify={canModify}
          />
          <ImportCard
            title="Parts Map"
            description="PartsMapW22.csv — product → parts → machine steps routing"
            icon={<Wrench size={20} strokeWidth={1.8} />}
            accent="parts"
            busy={partsBusy}
            file={partsFile}
            setFile={setPartsFile}
            onRun={runParts}
            progress={partsProgress}
            result={partsResult}
            error={partsError}
            canModify={canModify}
          />
          <ImportCard
            title="Steel Parts Map"
            description="Steel_Parts_Map.csv — semicolon-separated, up to 5 steps per part. Tags every product as department=steel and auto-flags parts named *assembly* as is_assembly."
            icon={<Wrench size={20} strokeWidth={1.8} />}
            accent="parts"
            busy={steelBusy}
            file={steelFile}
            setFile={setSteelFile}
            onRun={runSteel}
            progress={steelProgress}
            result={steelResult}
            error={steelError}
            canModify={canModify}
          />
          <ImportCard
            title="Cutting Lists"
            description="Cutting list export from Access: Item (the furniture product code), PartDescription, LMQ, cLength, qLength, ProductCode (the steel code), Note, Process, PriorityS. Each product in the file gets its whole cutting list replaced; products not in the file are left alone."
            icon={<Scissors size={20} strokeWidth={1.8} />}
            accent="steel"
            kind="cutting"
            busy={cutBusy}
            file={cutFile}
            setFile={setCutFile}
            onRun={runCutting}
            progress={cutProgress}
            result={cutResult}
            error={cutError}
            canModify={canModify}
          >
            <label className="imp-opt">
              <input type="checkbox" checked={cutOverwrite} onChange={(e) => setCutOverwrite(e.target.checked)} />
              <span>Also replace products that still have app changes not copied into Access. Those app edits will be overwritten. They stay listed on Cutting Changes.</span>
            </label>
          </ImportCard>
          {isBoss && (
            <ImportCard
              title="Steel List & Prices"
              description="Steel list from Access: Code, Description, Waist, kg/m, m2/m, Price (quoted per meter), Cost (real cost per meter). Adds new codes and updates existing ones; never removes any. Prices are visible to the Boss only."
              icon={<Coins size={20} strokeWidth={1.8} />}
              accent="steel"
              kind="steellist"
              busy={steelListBusy}
              file={steelListFile}
              setFile={setSteelListFile}
              onRun={runSteelList}
              progress={steelListProgress}
              result={steelListResult}
              error={steelListError}
              canModify={isBoss}
            />
          )}
        </div>
      </main>
    </div>
  )
}
