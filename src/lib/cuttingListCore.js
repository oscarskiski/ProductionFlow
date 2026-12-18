// Cutting lists — the pure part (no Supabase), so it can be tested on its own.
//
// Access has two lists:
//   * The steel list: Code, Description, Waist, kg/m, m2/m, Price, Cost.
//     Price = what we quote per meter, Cost = what it really costs per meter.
//   * The cutting list per product: PartDescription, LMQ, cLength, qLength,
//     ProductCode, Note, Process, PriorityS. Careful: ProductCode there is the
//     STEEL code (e.g. RT16(0.9)CR); the furniture product comes from an extra
//     column in the export (Item / Code / Product).
//
// Steel per product: for each row, meters = LMQ × qLength / 1000, then
//   quoted = meters × Price,  cost = meters × Cost.
// qLength already includes the offcut allowance, so Waist is not added on top.

import { parsePrice } from './orderGrid'

export const CUTTING_FIELDS = ['part_description', 'lmq', 'c_length', 'q_length', 'steel_code', 'note', 'process', 'priority']

export const FIELD_LABELS = {
  part_description: 'Part',
  lmq: 'LMQ',
  c_length: 'cLength',
  q_length: 'qLength',
  steel_code: 'Steel',
  note: 'Note',
  process: 'Process',
  priority: 'Priority',
}

// "Part Description" / "PartDescription" / "part_description" → "partdescription"
const key = (h) => String(h ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
const blank = (v) => v == null || String(v).trim() === ''
const str = (v) => (blank(v) ? null : String(v).trim())

export function toNumber(v) {
  if (blank(v)) return null
  const n = parseFloat(String(v).trim().replace(/\s/g, '').replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

// Find the first header that matches one of the names. Returns its index or -1.
function findCol(header, names) {
  const keys = header.map(key)
  for (const n of names) {
    const i = keys.indexOf(key(n))
    if (i !== -1) return i
  }
  return -1
}

// Same separator guess as the other Access imports: tab, semicolon or comma.
export function detectSeparator(text) {
  const firstLine = String(text).split(/\r?\n/).find((l) => l.trim().length > 0) || ''
  const counts = { '\t': 0, ';': 0, ',': 0 }
  let inQuotes = false
  for (const c of firstLine) {
    if (c === '"') { inQuotes = !inQuotes; continue }
    if (!inQuotes && counts[c] != null) counts[c]++
  }
  const winner = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]
  return winner[1] > 0 ? winner[0] : ','
}

// ------------------------------------------------------------
// Steel list (rows = parseCSV output, first row = header)
// ------------------------------------------------------------
export function parseSteelList(rows) {
  if (!rows || rows.length < 2) throw new Error('The steel list is empty.')
  const h = rows[0]
  const col = {
    code: findCol(h, ['Code', 'Kode', 'SteelCode', 'ProductCode']),
    description: findCol(h, ['Description', 'Beskrywing']),
    waste: findCol(h, ['Waist', 'Waste', 'Waste %']),
    kg: findCol(h, ['kg/m', 'kgm', 'kg']),
    m2: findCol(h, ['m2/m', 'm2m', 'm2']),
    price: findCol(h, ['Price', 'Prys']),
    cost: findCol(h, ['Cost', 'Koste']),
  }
  if (col.code === -1) throw new Error('No "Code" column in the steel list.')
  if (col.price === -1 && col.cost === -1) throw new Error('No "Price" or "Cost" column in the steel list.')

  const byCode = new Map()
  const errors = []
  rows.slice(1).forEach((r, i) => {
    const code = str(r[col.code])
    if (!code) { errors.push({ line: i + 2, reason: 'No code' }); return }
    byCode.set(code, {
      code,
      description: col.description === -1 ? null : str(r[col.description]),
      waste_pct: col.waste === -1 ? null : toNumber(r[col.waste]),
      kg_per_m: col.kg === -1 ? null : toNumber(r[col.kg]),
      m2_per_m: col.m2 === -1 ? null : toNumber(r[col.m2]),
      price_per_m: col.price === -1 ? null : parsePrice(r[col.price]),
      cost_per_m: col.cost === -1 ? null : parsePrice(r[col.cost]),
    })
  })
  return { items: [...byCode.values()], errors }
}

// ------------------------------------------------------------
// Cutting list export (rows = parseCSV output, first row = header)
// Returns [{ productCode, rows: [{part_description, lmq, …}], line }] in file order.
// ------------------------------------------------------------
export function parseCuttingListExport(rows) {
  if (!rows || rows.length < 2) throw new Error('The cutting list file is empty.')
  const h = rows[0]
  const col = {
    product: findCol(h, ['Item', 'Code', 'Product', 'ItemCode', 'FurnitureCode', 'Kode']),
    part: findCol(h, ['PartDescription', 'Part Beskrywing', 'Part', 'Description']),
    lmq: findCol(h, ['LMQ', 'Qty']),
    c: findCol(h, ['cLength', 'cLengte']),
    q: findCol(h, ['qLength', 'qLengte']),
    steel: findCol(h, ['ProductCode', 'SteelCode', 'Steel', 'Material']),
    note: findCol(h, ['Note', 'Nota']),
    process: findCol(h, ['Process']),
    priority: findCol(h, ['PriorityS', 'Priority']),
  }
  if (col.product === -1) {
    throw new Error('No furniture product column. Add the product code to the export as a column called "Item" (ProductCode is the steel code).')
  }
  if (col.part === -1) throw new Error('No "PartDescription" column in the cutting list.')

  const groups = new Map()
  const errors = []
  rows.slice(1).forEach((r, i) => {
    const line = i + 2
    const productCode = str(r[col.product])
    const part = str(r[col.part])
    const c = col.c === -1 ? null : toNumber(r[col.c])
    const q = col.q === -1 ? null : toNumber(r[col.q])
    // Access's empty "new record" row: no part and no lengths.
    if (!part && !c && !q) return
    if (!productCode) { errors.push({ line, reason: `"${part}" has no product code` }); return }
    if (!part) { errors.push({ line, reason: `${productCode}: a row has no part description` }); return }
    if (!groups.has(productCode)) groups.set(productCode, { productCode, line, rows: [] })
    groups.get(productCode).rows.push({
      part_description: part,
      lmq: col.lmq === -1 ? 1 : (toNumber(r[col.lmq]) ?? 1),
      c_length: c,
      q_length: q,
      steel_code: col.steel === -1 ? null : str(r[col.steel]),
      note: col.note === -1 ? null : str(r[col.note]),
      process: col.process === -1 ? null : str(r[col.process]),
      priority: col.priority === -1 ? 1 : (Math.round(toNumber(r[col.priority]) ?? 1)),
    })
  })
  return { groups: [...groups.values()], errors }
}

// ------------------------------------------------------------
// Edits made in the app → change-log entries.
// `before` rows have an `id`; edited rows keep the id they came from, new rows
// have none. Only real field changes are logged (reordering is not).
// ------------------------------------------------------------
const pick = (r) => Object.fromEntries(CUTTING_FIELDS.map((f) => [f, normField(f, r[f])]))

function normField(f, v) {
  if (f === 'part_description' || f === 'steel_code' || f === 'note' || f === 'process') return str(v)
  if (f === 'lmq') return toNumber(v) ?? 1
  if (f === 'priority') return Math.round(toNumber(v) ?? 1)
  return toNumber(v)
}

export function cleanRow(r) {
  return pick(r)
}

export function diffCuttingList(before, after) {
  const changes = []
  const oldById = new Map((before || []).map((r) => [r.id, r]))
  const keptIds = new Set()
  for (const r of after || []) {
    const now = pick(r)
    const old = r.id ? oldById.get(r.id) : null
    if (!old) {
      changes.push({ action: 'added', part_description: now.part_description, before: null, after: now })
      continue
    }
    keptIds.add(r.id)
    const was = pick(old)
    const changedFields = CUTTING_FIELDS.filter((f) => was[f] !== now[f])
    if (changedFields.length === 0) continue
    changes.push({
      action: 'changed',
      part_description: was.part_description,
      before: Object.fromEntries(changedFields.map((f) => [f, was[f]])),
      after: Object.fromEntries(changedFields.map((f) => [f, now[f]])),
    })
  }
  for (const old of before || []) {
    if (!keptIds.has(old.id)) {
      changes.push({ action: 'removed', part_description: old.part_description, before: pick(old), after: null })
    }
  }
  return changes
}

// ------------------------------------------------------------
// Steel cost of one product.
// pricesByCode: Map code → { price_per_m, cost_per_m }  (Boss only)
// ------------------------------------------------------------
export function computeProductSteel(rows, pricesByCode) {
  const lines = []
  const missing = new Set()
  let quoted = 0
  let cost = 0
  let meters = 0
  for (const r of rows || []) {
    const lengthMm = Number(r.q_length) || Number(r.c_length) || 0
    const m = (Number(r.lmq) || 0) * lengthMm / 1000
    const p = r.steel_code ? pricesByCode?.get(r.steel_code) : null
    const price = p?.price_per_m != null ? Number(p.price_per_m) : null
    const costM = p?.cost_per_m != null ? Number(p.cost_per_m) : null
    if (!p || (price == null && costM == null)) missing.add(r.steel_code || '—')
    const lineQuoted = m * (price ?? 0)
    const lineCost = m * (costM ?? 0)
    quoted += lineQuoted
    cost += lineCost
    meters += m
    lines.push({
      part: r.part_description,
      steelCode: r.steel_code || '—',
      lmq: Number(r.lmq) || 0,
      lengthMm,
      usedCLength: !(Number(r.q_length) > 0),
      meters: m,
      pricePerM: price,
      costPerM: costM,
      quoted: lineQuoted,
      cost: lineCost,
      hasPrice: !!p && (price != null || costM != null),
    })
  }
  return {
    quoted, cost, meters, lines,
    missingCodes: [...missing],
    hasMissing: missing.size > 0,
    hasRows: lines.length > 0,
  }
}
