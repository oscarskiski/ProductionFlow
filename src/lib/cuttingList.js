// Cutting lists + steel price list — everything that talks to Supabase.
// Tables and rules: scripts/sql/06_cutting_lists.sql. Pure parsing / costing:
// lib/cuttingListCore.js.
//
// Access stays the main place to edit cutting lists. Edits made in the app are
// logged in cutting_list_changes so they can be copied back into Access; an
// import skips any product that still has changes not copied back yet (unless
// asked to overwrite), so nothing typed in the factory is lost by accident.

import { supabase } from './supabase'
import { parseCSV, readFile } from './importCSV'
import {
  detectSeparator, parseSteelList, parseCuttingListExport, diffCuttingList, cleanRow,
} from './cuttingListCore'

const MISSING_TABLE = /relation .* does not exist|could not find the table|schema cache/i

function wrap(op, err) {
  if (!err) return null
  if (MISSING_TABLE.test(err.message || '')) {
    return new Error(`${op}: the cutting-list tables are missing. Run scripts/sql/06_cutting_lists.sql in Supabase first.`)
  }
  return new Error(`${op}: ${err.message || String(err)}`)
}

function chunk(arr, size) {
  const out = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

async function loadAll(table, cols) {
  const PAGE = 1000
  let all = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from(table).select(cols).range(from, from + PAGE - 1)
    if (error) throw wrap(`Loading ${table}`, error)
    all = all.concat(data || [])
    if (!data || data.length < PAGE) break
  }
  return all
}

// ------------------------------------------------------------
// Loading
// ------------------------------------------------------------
const ROW_COLS = 'id, product_id, sort_order, part_description, lmq, c_length, q_length, steel_code, note, process, priority'

// Returns { rows, materials, prices }. prices is only filled for the Boss
// (the database refuses everyone else, which we treat as "no prices").
export async function loadCuttingData({ isBoss }) {
  const [rows, materials, prices] = await Promise.all([
    loadAll('cutting_list', ROW_COLS),
    loadAll('steel_materials', 'code, description, waste_pct, kg_per_m, m2_per_m'),
    isBoss ? loadAll('steel_prices', 'code, price_per_m, cost_per_m') : Promise.resolve([]),
  ])
  return { rows, materials, prices }
}

export async function loadCuttingChanges({ openOnly = true } = {}) {
  let q = supabase
    .from('cutting_list_changes')
    .select('id, product_id, product_code, product_name, action, part_description, before, after, changed_by, changed_at, done_at, done_by')
    .order('changed_at', { ascending: false })
    .limit(1000)
  if (openOnly) q = q.is('done_at', null)
  const { data, error } = await q
  if (error) throw wrap('Loading cutting-list changes', error)
  return data || []
}

export async function countOpenCuttingChanges() {
  const { count, error } = await supabase
    .from('cutting_list_changes')
    .select('id', { count: 'exact', head: true })
    .is('done_at', null)
  if (error) return 0
  return count || 0
}

// Tick changes off once they are in Access (or untick with done = false).
export async function markCuttingChangesDone(ids, done, who) {
  if (!ids.length) return
  const patch = done
    ? { done_at: new Date().toISOString(), done_by: who || null }
    : { done_at: null, done_by: null }
  for (const part of chunk(ids, 200)) {
    const { error } = await supabase.from('cutting_list_changes').update(patch).in('id', part)
    if (error) throw wrap('Updating changes', error)
  }
}

// ------------------------------------------------------------
// Saving one product's list from the app (logged as changes)
// ------------------------------------------------------------
// before = the rows as loaded; after = edited rows (existing ones keep `id`).
// Returns { rows: the saved rows, changes: how many edits were logged }.
export async function saveCuttingList(productId, before, after) {
  const changes = diffCuttingList(before, after)
  if (changes.length === 0) return { rows: before, changes: 0 }
  const clean = after.map(cleanRow).filter((r) => r.part_description)
  const { error } = await supabase.rpc('replace_cutting_list', {
    p_product_id: productId, p_rows: clean, p_changes: changes,
  })
  if (error) throw wrap('Saving cutting list', error)
  const { data, error: e2 } = await supabase
    .from('cutting_list').select(ROW_COLS).eq('product_id', productId).order('sort_order')
  if (e2) throw wrap('Reloading cutting list', e2)
  return { rows: data || [], changes: changes.length }
}

// ------------------------------------------------------------
// Imports
// ------------------------------------------------------------
async function readRows(file) {
  const { text } = await readFile(file)
  return parseCSV(text, detectSeparator(text))
}

// Steel list (Boss only — it carries prices). Adds and updates codes; never
// removes a code that is missing from the file.
export async function importSteelList(file, onProgress = () => {}) {
  onProgress({ stage: 'reading', current: 0, total: 0 })
  const rows = await readRows(file)
  onProgress({ stage: 'parsing', current: 0, total: 0 })
  const { items, errors } = parseSteelList(rows)
  const now = new Date().toISOString()

  const materials = items.map((it) => ({
    code: it.code, description: it.description, waste_pct: it.waste_pct,
    kg_per_m: it.kg_per_m, m2_per_m: it.m2_per_m, updated_at: now,
  }))
  const prices = items.map((it) => ({
    code: it.code, price_per_m: it.price_per_m, cost_per_m: it.cost_per_m, updated_at: now,
  }))

  let done = 0
  for (const part of chunk(materials, 200)) {
    const { error } = await supabase.from('steel_materials').upsert(part, { onConflict: 'code' })
    if (error) throw wrap('Saving steel list', error)
    done += part.length
    onProgress({ stage: 'steel', current: done, total: materials.length })
  }
  done = 0
  for (const part of chunk(prices, 200)) {
    const { error } = await supabase.from('steel_prices').upsert(part, { onConflict: 'code' })
    if (error) throw wrap('Saving steel prices', error)
    done += part.length
    onProgress({ stage: 'prices', current: done, total: prices.length })
  }
  onProgress({ stage: 'done', current: items.length, total: items.length })
  return { parsed: rows.length - 1, saved: items.length, errors }
}

// Cutting lists. Each product in the file gets its whole list replaced by the
// file's rows; products not in the file are left alone. Products with app
// changes not yet ticked off are skipped unless overwriteOpenChanges is set.
export async function importCuttingLists(file, { overwriteOpenChanges = false } = {}, onProgress = () => {}) {
  onProgress({ stage: 'reading', current: 0, total: 0 })
  const rows = await readRows(file)
  onProgress({ stage: 'parsing', current: 0, total: 0 })
  const { groups, errors } = parseCuttingListExport(rows)

  // Match on product code, then on the product's other codes (abbreviations).
  const products = await loadAll('products', 'id, code, abbreviations')
  const byCode = new Map()
  for (const p of products) {
    if (p.code) byCode.set(p.code.trim().toLowerCase(), p)
  }
  for (const p of products) {
    for (const a of p.abbreviations || []) {
      const k = String(a).trim().toLowerCase()
      if (k && !byCode.has(k)) byCode.set(k, p)
    }
  }

  const matched = []
  const unknownProducts = []
  for (const g of groups) {
    const p = byCode.get(g.productCode.toLowerCase())
    if (p) matched.push({ ...g, product: p })
    else unknownProducts.push(g.productCode)
  }

  // Which matched products still have changes not copied to Access?
  const openIds = new Set()
  const ids = matched.map((m) => m.product.id)
  for (const part of chunk(ids, 200)) {
    const { data, error } = await supabase
      .from('cutting_list_changes').select('product_id').is('done_at', null).in('product_id', part)
    if (error) throw wrap('Checking open changes', error)
    for (const r of data || []) openIds.add(r.product_id)
  }

  const skippedOpen = []
  let replaced = 0
  let rowsSaved = 0
  for (let i = 0; i < matched.length; i++) {
    const m = matched[i]
    onProgress({ stage: 'cutting', current: i, total: matched.length })
    if (openIds.has(m.product.id) && !overwriteOpenChanges) {
      skippedOpen.push(m.productCode)
      continue
    }
    const { data, error } = await supabase.rpc('replace_cutting_list', {
      p_product_id: m.product.id, p_rows: m.rows, p_changes: [],
    })
    if (error) {
      errors.push({ line: m.line, reason: `${m.productCode}: ${error.message}` })
      continue
    }
    replaced++
    rowsSaved += Number(data) || m.rows.length
  }

  // Steel codes the price list doesn't know yet.
  const used = new Set(matched.flatMap((m) => m.rows.map((r) => r.steel_code)).filter(Boolean))
  let unknownSteel = []
  if (used.size) {
    const known = new Set((await loadAll('steel_materials', 'code')).map((r) => r.code))
    unknownSteel = [...used].filter((c) => !known.has(c)).sort()
  }

  onProgress({ stage: 'done', current: matched.length, total: matched.length })
  return {
    parsed: rows.length - 1,
    products: replaced,
    rowsSaved,
    skippedOpen,
    unknownProducts,
    unknownSteel,
    errors,
  }
}
