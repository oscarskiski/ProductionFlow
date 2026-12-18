// Printable cutting list for one product — for the factory floor, so no prices.
// Builds a self-contained page (own plain styles, A4 portrait) that the
// Products screen shows in an in-app preview and prints from. The preview's
// header sets the quantity to make, the stock bar length and the saw blade
// width; this page shows the pieces for that quantity, how many stock bars of
// each steel size to take out, and how to cut each bar (lib/cutOptimizer).

import logoUrl from '../assets/elmos-steel-logo.png'
import { planCuts, piecesBySteel } from './cutOptimizer'

// The page runs in a srcdoc frame, so give it the logo's full address.
const logoSrc = new URL(logoUrl, window.location.href).href

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const num = (v, d = 1) => (v == null || v === '' || !Number.isFinite(Number(v)) ? '' : Number(v).toLocaleString('en-ZA', { maximumFractionDigits: d }))
const metres = (mm) => `${num(mm / 1000, 2)} m`

// Steel codes in the order they first appear on the cutting list.
function steelOrder(rows) {
  const seen = []
  for (const r of rows) {
    const k = r.steel_code || '—'
    if (!seen.includes(k)) seen.push(k)
  }
  return seen
}

// Plans per steel code (shared by the preview header and the page).
export function cuttingPlans({ rows, qty, barMm, kerfMm }) {
  const bySteel = piecesBySteel(rows, qty)
  return steelOrder(rows)
    .filter((code) => bySteel.has(code))
    .map((code) => ({ code, plan: planCuts(bySteel.get(code), { barMm, kerfMm }) }))
}

// One bar drawn to scale: each cut a box, the offcut hatched.
function barDrawing(p, barMm) {
  const pct = (mm) => (mm / barMm) * 100
  const parts = p.cuts.map((c) => `<span class="cut" style="width:${pct(c.len).toFixed(3)}%"><i>${esc(num(c.len, 0))}</i></span>`)
  return `<div class="bardraw">${parts.join('')}${p.offcut > 0 ? `<span class="off" style="width:${pct(p.offcut).toFixed(3)}%"></span>` : ''}</div>`
}

// "Arms 2135 ×2 · Sit ring 1200" — same part + length grouped.
function cutList(cuts) {
  const groups = []
  for (const c of cuts) {
    const g = groups.find((x) => x.label === c.label && x.len === c.len)
    if (g) g.n++
    else groups.push({ label: c.label, len: c.len, n: 1 })
  }
  return groups.map((g) => `<span class="cl"><b>${esc(g.label)}</b> ${esc(num(g.len, 0))}${g.n > 1 ? ` <em>×${g.n}</em>` : ''}</span>`).join('')
}

export function cuttingListPrintHtml({ product, rows, materialByCode, qty = 1, barMm = 6000, kerfMm = 3, plans }) {
  const desc = (code) => (code && materialByCode.get(code)?.description) || ''
  const today = new Date().toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' })
  const allPlans = plans || cuttingPlans({ rows, qty, barMm, kerfMm })

  const bodyRows = rows.map((r) => `
    <tr>
      <td class="pn">${esc(r.part_description)}</td>
      <td><b>${esc(r.steel_code || '')}</b>${desc(r.steel_code) ? `<div class="sub">${esc(desc(r.steel_code))}</div>` : ''}</td>
      <td class="r">${num(r.lmq)}</td>
      <td class="r tot">${num((Number(r.lmq) || 0) * qty)}</td>
      <td class="r big">${num(r.c_length)}</td>
      <td>${esc(r.note || '')}</td>
      <td class="tick"></td>
    </tr>`).join('')

  const summaryRows = allPlans.map(({ code, plan }) => `
    <tr>
      <td><b>${esc(code)}</b></td>
      <td>${esc(desc(code))}</td>
      <td class="r">${num(plan.bars.reduce((s, b) => s + b.cuts.length, 0) + plan.tooLong.length, 0)}</td>
      <td class="r">${metres(plan.totalLen)}</td>
      <td class="r bars">${plan.barCount}${plan.tooLong.length ? ' <span class="warn">+ long</span>' : ''}</td>
      <td class="r">${num(plan.usedPct, 0)}%</td>
    </tr>`).join('')

  const planBlocks = allPlans.map(({ code, plan }) => `
    <section class="plan">
      <div class="plan-hd">
        <div><b>${esc(code)}</b> <span class="sub">${esc(desc(code))}</span></div>
        <div class="take">Take out <b>${plan.barCount}</b> × ${esc(num(barMm / 1000, 2))} m</div>
      </div>
      ${plan.tooLong.length ? `<div class="warn">Longer than one bar, cut from separate stock: ${plan.tooLong.map((p) => `${esc(p.label)} ${esc(num(p.len, 0))} mm`).join(', ')}</div>` : ''}
      <table class="pat">
        <thead><tr><th class="r">Bars</th><th>Cut from each bar</th><th class="r">Offcut</th><th>Done</th></tr></thead>
        <tbody>
          ${plan.patterns.map((p) => `
            <tr>
              <td class="r n">${p.count} ×</td>
              <td>${cutList(p.cuts)}${barDrawing(p, barMm)}</td>
              <td class="r">${esc(num(p.offcut, 0))} mm</td>
              <td class="tick"></td>
            </tr>`).join('')}
        </tbody>
      </table>
    </section>`).join('')

  return `<!doctype html>
<html><head><meta charset="utf-8">
<title>Cutting list – ${esc(product.code)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1a1d24; margin: 0; padding: 24px; font-size: 12px; }
  .brand { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
  .brand img { height: 70px; width: auto; display: block; }
  .doc { text-align: right; font-size: 11px; color: #4a4e5a; line-height: 1.6; }
  .doc-t { font-size: 18px; font-weight: 800; color: #1a1d24; text-transform: uppercase; letter-spacing: 0.08em; }
  .doc b { font-size: 15px; color: #1a1d24; }
  header { border-bottom: 2px solid #1a1d24; padding-bottom: 8px; margin-bottom: 12px; }
  h1 { font-size: 20px; margin: 0; letter-spacing: -0.01em; }
  .code { font-size: 12px; font-weight: 700; color: #1f2a44; letter-spacing: 0.03em; margin-bottom: 2px; }
  table { width: 100%; border-collapse: collapse; }
  th { font-size: 9px; text-transform: uppercase; letter-spacing: 0.07em; color: #4a4e5a; text-align: left; padding: 6px; border-bottom: 1.5px solid #1a1d24; }
  td { padding: 7px 6px; border-bottom: 1px solid #d8d4cc; vertical-align: top; }
  tr, .plan-hd { page-break-inside: avoid; }
  .r { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .pn { font-weight: 600; }
  .big, .tot { font-weight: 700; font-size: 13px; }
  .sub { font-size: 10px; color: #6a6e79; font-weight: 400; }
  .tick { width: 26px; }
  .tick::after { content: ''; display: inline-block; width: 14px; height: 14px; border: 1.5px solid #1a1d24; border-radius: 3px; }
  h2 { font-size: 11px; text-transform: uppercase; letter-spacing: 0.07em; margin: 22px 0 6px; color: #4a4e5a; }
  h2 span { text-transform: none; letter-spacing: 0; font-weight: 400; }
  .bars { font-size: 15px; font-weight: 800; }
  .warn { color: #b5541f; font-weight: 600; font-size: 11px; margin: 4px 0; }
  .plan { margin-top: 14px; }
  .plan-hd { display: flex; justify-content: space-between; align-items: baseline; background: #f1eee7; border-radius: 8px; padding: 7px 10px; margin-bottom: 4px; font-size: 13px; }
  .take { font-size: 12px; }
  .take b { font-size: 16px; }
  .pat td { vertical-align: middle; }
  .pat .n { font-size: 15px; font-weight: 800; width: 52px; }
  .cl { display: inline-block; margin-right: 12px; white-space: nowrap; }
  .cl em { font-style: normal; font-weight: 700; }
  .bardraw { display: flex; height: 16px; margin-top: 5px; border: 1px solid #1a1d24; border-radius: 3px; overflow: hidden; }
  .bardraw .cut { border-right: 1px solid #1a1d24; background: #e6e2d9; display: flex; align-items: center; justify-content: center; overflow: hidden; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .bardraw .cut i { font-style: normal; font-size: 8px; color: #1a1d24; white-space: nowrap; }
  .bardraw .off { background: repeating-linear-gradient(45deg, #fff 0 3px, #c9c5bc 3px 5px); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .foot { margin-top: 28px; display: flex; gap: 40px; font-size: 11px; color: #4a4e5a; }
  .foot span { flex: 1; border-top: 1px solid #1a1d24; padding-top: 4px; }
  @media print { body { padding: 0; } }
</style></head>
<body>
  <div class="brand">
    <img src="${esc(logoSrc)}" alt="elmo's Furniture · Steel Department">
    <div class="doc">
      <div class="doc-t">Cutting list</div>
      <div>${esc(today)}</div>
      <div>Qty to make: <b>${esc(num(qty, 0))}</b></div>
    </div>
  </div>
  <header>
    <div class="code">${esc(product.code)}</div>
    <h1>${esc(product.description || product.code)}</h1>
  </header>
  <table>
    <thead><tr>
      <th>Part</th><th>Steel</th><th class="r">Per unit</th><th class="r">Total pcs</th>
      <th class="r">Cut length (mm)</th><th>Note</th><th>Done</th>
    </tr></thead>
    <tbody>${bodyRows}</tbody>
  </table>

  <h2>Steel to take out <span>· ${esc(num(barMm / 1000, 2))} m bars · ${esc(num(kerfMm, 1))} mm saw blade</span></h2>
  <table>
    <thead><tr><th>Steel</th><th>Description</th><th class="r">Pieces</th><th class="r">Cut length</th><th class="r">Bars</th><th class="r">Used</th></tr></thead>
    <tbody>${summaryRows}</tbody>
  </table>

  <h2>Cutting plan <span>· fewest bars, least waste</span></h2>
  ${planBlocks}

  <div class="foot"><span>Cut by</span><span>Date</span><span>Checked</span></div>
</body></html>`
}
