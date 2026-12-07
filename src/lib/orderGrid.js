// Pure helpers for the Priority order grid (no Supabase, no React) so they can
// be unit-tested in plain Node: value parsing/formatting, column definitions,
// Excel-style column filters, sorting, and the drag-to-rank computation.

// ---------- parsing / formatting ----------

const blank = (v) => v == null || String(v).trim() === ''

// Parse a date string → ISO YYYY-MM-DD for Postgres `date`. Accepts the
// Access-era DD/MM/YYYY shape and the newer YYYY/MM/DD export shape ("-" or
// "." also accepted as separator), a 2-digit year (→ 20yy), and a trailing
// time part ("2026/09/29 00:00:00"). Returns null on blank input, on an
// unrecognised shape, or when components are out of range.
export function parseAccessDate(v) {
  if (blank(v)) return null
  const datePart = String(v).trim().split(/\s+/)[0]
  const parts = datePart.split(/[/.-]/)
  if (parts.length !== 3) return null
  let day, month, year
  if (parts[0].length === 4) {
    year = parseInt(parts[0], 10)
    month = parseInt(parts[1], 10)
    day = parseInt(parts[2], 10)
  } else {
    day = parseInt(parts[0], 10)
    month = parseInt(parts[1], 10)
    year = parseInt(parts[2], 10)
    if (parts[2].length === 2 && Number.isFinite(year)) year += 2000
  }
  if (!Number.isFinite(day) || !Number.isFinite(month) || !Number.isFinite(year)) return null
  if (day < 1 || day > 31 || month < 1 || month > 12 || year < 1900 || year > 2100) return null
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

// Parse an Access currency value: "R 1 312.00", "R 56 262.19", "R0.00",
// "1312,50", "-R 10.00", "(R 5.00)". Returns a number or null.
export function parsePrice(v) {
  if (blank(v)) return null
  let s = String(v).trim()
  let negative = false
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1) }
  if (s.includes('-')) negative = true
  s = s.replace(/[Rr]|ZAR|\$|-/g, '').replace(/[\s\u00a0\u202f']/g, '')
  if (!s) return null
  const lastDot = s.lastIndexOf('.')
  const lastComma = s.lastIndexOf(',')
  if (lastComma > lastDot) {
    // Comma is the decimal separator ("1.312,50" or "1312,50").
    s = s.replace(/\./g, '').replace(',', '.')
  } else {
    // Dot (or nothing) is the decimal separator; commas are thousands.
    s = s.replace(/,/g, '')
  }
  if (!/^\d*\.?\d+$|^\d+\.$/.test(s)) return null
  const n = parseFloat(s)
  if (!Number.isFinite(n)) return null
  return Math.round((negative ? -n : n) * 100) / 100
}

// "R 1 312.00" — South African style, space as thousands separator.
export function formatPrice(n) {
  if (n == null || n === '' || !Number.isFinite(Number(n))) return ''
  const num = Number(n)
  const [int, dec] = Math.abs(num).toFixed(2).split('.')
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  return `${num < 0 ? '-' : ''}R ${grouped}.${dec}`
}

// ISO 'YYYY-MM-DD' (or a timestamp) → 'dd/mm/yy' like Access shows it.
export function formatDate(iso) {
  if (!iso) return ''
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso))
  if (!m) return String(iso)
  return `${m[3]}/${m[2]}/${m[1].slice(2)}`
}

const DAY_LABELS = { 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat', 7: 'Sun' }
export const dayName = (n) => DAY_LABELS[n] || ''

export function isoWeekOf(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
  const dow = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - dow)
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1))
  return Math.ceil((((t - yearStart) / 86400000) + 1) / 7)
}

export function todayISO(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// ---------- order predicates ----------

export const isShipped = (o) => o.status === 'completed' || !!o.shipped_at
export const hasCR = (o) => o.cr != null && Number.isFinite(o.cr)
export const hasNoRouting = (o) => !o.total_minutes || o.total_minutes <= 0
// Late = CR below 1, or the committed Due date has passed (and not shipped).
export function isLate(o, today = todayISO()) {
  if (isShipped(o)) return false
  if (hasCR(o) && o.cr < 1) return true
  return !!o.due_date && String(o.due_date).slice(0, 10) < today
}

// Manual rank first (asc), then orders with a CR by CR asc, then the rest;
// ties by bottleneck minutes desc. Same rule priority.sortByPriority uses.
export function priorityCompare(a, b) {
  const aR = a.priority_rank
  const bR = b.priority_rank
  if (aR != null && bR != null) return aR - bR
  if (aR != null) return -1
  if (bR != null) return 1
  const aHas = hasCR(a)
  const bHas = hasCR(b)
  if (aHas !== bHas) return aHas ? -1 : 1
  if (aHas && a.cr !== b.cr) return a.cr - b.cr
  return (b.total_minutes || 0) - (a.total_minutes || 0)
}

export const sortPriority = (orders) => [...orders].sort(priorityCompare)

// ---------- status / dept labels ----------

// Chips shown in the Status column, most important first.
export function statusChips(o, ctx = {}) {
  const chips = []
  if (isShipped(o)) chips.push({ key: 'shipped', label: 'Shipped' })
  else if (o.ready_for_dispatch_at) chips.push({ key: 'ready', label: 'Ready' })
  else if (ctx.productionCompleteByOrderId?.get?.(o.id)) chips.push({ key: 'done', label: 'Prod done' })
  if (hasNoRouting(o)) chips.push({ key: 'norouting', label: 'No routing' })
  if (o.batch_count > 1) chips.push({ key: 'batch', label: `B${o.batch_index}/${o.batch_count}` })
  return chips
}

// One label per order for filtering/sorting the Status column.
export function statusLabel(o, ctx = {}) {
  if (isShipped(o)) return 'Shipped'
  if (o.ready_for_dispatch_at) return 'Ready'
  if (ctx.productionCompleteByOrderId?.get?.(o.id)) return 'Prod done'
  if (hasNoRouting(o)) return 'No routing'
  if ((o.qty_done || 0) > 0 || o.status === 'in_progress') return 'In progress'
  return 'Pending'
}

const DEPT_LABELS = { steel: 'Steel', dispatch: 'Dispatch', other: 'Other' }
export function deptText(o) {
  const list = o.touched_departments && o.touched_departments.length ? o.touched_departments : (o.department ? [o.department] : [])
  return list.map((d) => DEPT_LABELS[d] || d).join(' + ')
}

export function crBandLabel(o) {
  if (!hasCR(o)) return 'n/a'
  if (o.cr < 1) return 'Overdue (<1)'
  if (o.cr < 3) return 'Urgent (1–3)'
  if (o.cr < 5) return 'Normal (3–5)'
  return 'Comfortable (5+)'
}

// ---------- columns ----------
// value(o, ctx) → raw sort value (number | string | null)
// text(o, ctx)  → display + filter key ('' = blank)
// filterText    → optional different filter key (CR filters by band)

const str = (v) => (v == null ? '' : String(v).trim())
const numText = (v) => (v == null || v === '' ? '' : String(v))

export const GRID_COLUMNS = [
  { key: 'prod_week', label: 'Prod Wk', title: 'Production week', type: 'num', value: (o) => o.prod_week ?? null, text: (o) => numText(o.prod_week) },
  { key: 'prod_day', label: 'Day', title: 'Production day', type: 'num', value: (o) => o.prod_day ?? null, text: (o) => dayName(o.prod_day) },
  { key: 'send_week', label: 'Send Wk', title: 'Send (dispatch) week', type: 'num', value: (o) => o.send_week ?? null, text: (o) => numText(o.send_week) },
  { key: 'send_day', label: 'Day', title: 'Send (dispatch) day', type: 'num', value: (o) => o.send_day ?? null, text: (o) => dayName(o.send_day) },
  { key: 'order_date', label: 'Ordered', title: 'Order date (Bestel)', type: 'date', value: (o) => o.order_date || null, text: (o) => formatDate(o.order_date) },
  { key: 'qty', label: 'Qty', type: 'num', value: (o) => o.qty ?? null, text: (o) => numText(o.qty) },
  { key: 'product_code', label: 'Item', title: 'Product code', value: (o) => str(o.product_code).toLowerCase() || null, text: (o) => str(o.product_code) },
  { key: 'product_name', label: 'Product', value: (o) => str(o.product_name).toLowerCase() || null, text: (o) => str(o.product_name) },
  { key: 'notes', label: 'Note', value: (o) => str(o.notes).toLowerCase() || null, text: (o) => str(o.notes) },
  { key: 'customer_code', label: 'Customer', title: 'Customer (Tak)', value: (o) => str(o.customer_code).toLowerCase() || null, text: (o) => str(o.customer_code) },
  { key: 'ord_nr', label: 'Ord #', value: (o) => str(o.ord_nr).toLowerCase() || null, text: (o) => str(o.ord_nr) },
  { key: 'kwitasie_nr', label: 'Kwitasie', value: (o) => str(o.kwitasie_nr) || null, text: (o) => str(o.kwitasie_nr) },
  { key: 'group', label: 'Group', value: (o) => str(o.group).toLowerCase() || null, text: (o) => str(o.group) },
  { key: 'price', label: 'Price', title: 'Price (Prys) — Boss only', type: 'num', bossOnly: true, value: (o, ctx) => ctx?.orderPrices?.get?.(o.id) ?? null, text: (o, ctx) => formatPrice(ctx?.orderPrices?.get?.(o.id)) },
  { key: 'requested_date', label: 'Requested', title: 'Requested date (Ask / RDate)', type: 'date', value: (o) => o.requested_date || null, text: (o) => formatDate(o.requested_date) },
  { key: 'due_date', label: 'Due', title: 'Committed due date', type: 'date', value: (o) => o.due_date || null, text: (o) => formatDate(o.due_date) },
  { key: 'cr', label: 'CR', title: 'Critical ratio', type: 'num', value: (o) => (hasCR(o) ? o.cr : null), text: (o) => (hasCR(o) ? o.cr.toFixed(1) : 'n/a'), filterText: crBandLabel },
  { key: 'status', label: 'Status', value: (o, ctx) => statusLabel(o, ctx), text: (o, ctx) => statusLabel(o, ctx) },
  { key: 'dept', label: 'Dept', value: (o) => deptText(o) || null, text: (o) => deptText(o) },
]

export const columnByKey = new Map(GRID_COLUMNS.map((c) => [c.key, c]))

export function visibleColumns(role) {
  return GRID_COLUMNS.filter((c) => !c.bossOnly || role === 'Boss')
}

export const filterKeyOf = (col, o, ctx) => (col.filterText ? col.filterText(o, ctx) : col.text(o, ctx)) || ''

// ---------- filtering ----------

// Distinct values of a column with counts, for the filter popover. Sorted by
// the column's natural order (numbers/dates chronologically), blanks last.
export function distinctValues(orders, col, ctx) {
  const map = new Map()
  for (const o of orders) {
    const k = filterKeyOf(col, o, ctx)
    const cur = map.get(k)
    if (cur) cur.count++
    else map.set(k, { value: k, label: k === '' ? '(Blanks)' : k, count: 1, sort: col.filterText ? (hasCR(o) ? o.cr : null) : col.value(o, ctx) })
  }
  const list = [...map.values()]
  if (col.filterText) {
    // CR bands: order by the lowest CR seen in each band.
    for (const e of list) {
      e.sort = orders.filter((o) => filterKeyOf(col, o, ctx) === e.value)
        .reduce((m, o) => (hasCR(o) ? Math.min(m, o.cr) : m), Infinity)
      if (!Number.isFinite(e.sort)) e.sort = null
    }
  }
  return list.sort((a, b) => {
    if (a.value === '' && b.value !== '') return 1
    if (b.value === '' && a.value !== '') return -1
    return compareRaw(a.sort, b.sort) || a.label.localeCompare(b.label)
  })
}

// filters: { [colKey]: string[] (allowed filter keys) }
export function applyColumnFilters(orders, filters, ctx, exceptKey = null) {
  const active = Object.entries(filters || {})
    .filter(([k, vals]) => k !== exceptKey && Array.isArray(vals) && columnByKey.has(k))
    .map(([k, vals]) => [columnByKey.get(k), new Set(vals)])
  if (active.length === 0) return orders
  return orders.filter((o) => active.every(([col, set]) => set.has(filterKeyOf(col, o, ctx))))
}

// Text filters ("contains booth"), one per column, on the text shown in the
// cell. textFilters: { [colKey]: { op: 'contains' | 'notContains', text } }
export const TEXT_OPS = { contains: 'contains', notContains: "doesn't contain" }
export function applyTextFilters(orders, textFilters, ctx, exceptKey = null) {
  const active = Object.entries(textFilters || {})
    .filter(([k, f]) => k !== exceptKey && f && String(f.text || '').trim() && columnByKey.has(k))
    .map(([k, f]) => [columnByKey.get(k), f.op === 'notContains', String(f.text).trim().toLowerCase()])
  if (active.length === 0) return orders
  return orders.filter((o) => active.every(([col, neg, needle]) => {
    const hit = String(col.text(o, ctx) || '').toLowerCase().includes(needle)
    return neg ? !hit : hit
  }))
}

const SEARCH_FIELDS = ['kwitasie_nr', 'ord_nr', 'product_code', 'product_name', 'customer_code', 'customer_name', 'notes', 'group', 'original_item_code']
export function matchesSearch(o, q) {
  if (!q) return true
  const needle = q.trim().toLowerCase()
  if (!needle) return true
  return SEARCH_FIELDS.some((f) => o[f] != null && String(o[f]).toLowerCase().includes(needle))
}

// quick: { thisWeek, late, noRouting, sendWeek }
export function applyQuickFilters(orders, quick = {}, { today = new Date() } = {}) {
  const wk = isoWeekOf(today)
  const tISO = todayISO(today)
  return orders.filter((o) => {
    if (quick.thisWeek && o.prod_week !== wk) return false
    if (quick.late && !isLate(o, tISO)) return false
    if (quick.noRouting && !hasNoRouting(o)) return false
    if (quick.sendWeek != null && quick.sendWeek !== '' && o.send_week !== Number(quick.sendWeek)) return false
    return true
  })
}

// The whole pipeline used by the screen. Returns the rows in display order.
export function filterOrders(orders, state = {}, ctx = {}, opts = {}) {
  let rows = orders.filter((o) => !o.needs_review)
  if (!state.showShipped) rows = rows.filter((o) => !isShipped(o))
  rows = applyQuickFilters(rows, state.quick, opts)
  if (state.search) rows = rows.filter((o) => matchesSearch(o, state.search))
  rows = applyColumnFilters(rows, state.filters, ctx)
  rows = applyTextFilters(rows, state.textFilters, ctx)
  return rows
}

// ---------- sorting ----------

function compareRaw(a, b) {
  const aNull = a == null || a === ''
  const bNull = b == null || b === ''
  if (aNull && bNull) return 0
  if (aNull) return 1 // blanks last regardless of direction (handled in sortRows)
  if (bNull) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), undefined, { numeric: true })
}

// sort = { key, dir: 'asc' | 'desc' } or null → priority order.
export function sortRows(rows, sort, ctx) {
  if (!sort || !columnByKey.has(sort.key)) return sortPriority(rows)
  const col = columnByKey.get(sort.key)
  const mul = sort.dir === 'desc' ? -1 : 1
  // Stable: ties keep priority order.
  const base = sortPriority(rows)
  const pos = new Map(base.map((o, i) => [o.id, i]))
  return base.sort((a, b) => {
    const av = col.value(a, ctx)
    const bv = col.value(b, ctx)
    const aNull = av == null || av === ''
    const bNull = bv == null || bv === ''
    if (aNull !== bNull) return aNull ? 1 : -1
    return (mul * compareRaw(av, bv)) || (pos.get(a.id) - pos.get(b.id))
  })
}

// Header click cycle: none → asc → desc → none (priority order).
export function nextSort(sort, key) {
  if (!sort || sort.key !== key) return { key, dir: 'asc' }
  if (sort.dir === 'asc') return { key, dir: 'desc' }
  return null
}

// ---------- drag to rank ----------

// `all`      every rankable order, any order (re-sorted here by priority)
// `visible`  the rows on screen, in priority order (subset of `all`)
// Moves `draggedId` to `toIndex` within `visible` and places it next to its
// new visible neighbour in the global priority list (before the order it was
// dropped on when moving up, after it when moving down). Ranks 1..k are then
// assigned to the shortest prefix that keeps the whole list in this order —
// orders after the last ranked one stay unranked (sorted by CR). Returns
// { updates: [{ id, priority_rank }] (only changed ranks), order: ids[] }.
export function computeRankUpdates(all, visible, draggedId, toIndex) {
  const full = sortPriority(all)
  const vis = visible.map((o) => o.id)
  const fromIndex = vis.indexOf(draggedId)
  if (fromIndex < 0 || toIndex == null || toIndex === fromIndex) return { updates: [], order: full.map((o) => o.id) }
  const clampedTo = Math.max(0, Math.min(vis.length - 1, toIndex))
  if (clampedTo === fromIndex) return { updates: [], order: full.map((o) => o.id) }
  const anchorId = vis[clampedTo] // the row it was dropped onto
  const movingUp = clampedTo < fromIndex

  const ids = full.map((o) => o.id).filter((id) => id !== draggedId)
  const anchorPos = ids.indexOf(anchorId)
  const insertAt = movingUp ? anchorPos : anchorPos + 1
  ids.splice(insertAt, 0, draggedId)

  const byId = new Map(full.map((o) => [o.id, o]))
  let lastRanked = ids.indexOf(draggedId)
  ids.forEach((id, i) => { if (byId.get(id).priority_rank != null && i > lastRanked) lastRanked = i })

  const updates = []
  for (let i = 0; i <= lastRanked; i++) {
    const o = byId.get(ids[i])
    if (o.priority_rank !== i + 1) updates.push({ id: o.id, priority_rank: i + 1 })
  }
  return { updates, order: ids }
}

// Apply rank updates to a list of orders (returns a new array).
export function applyRanks(orders, updates) {
  const m = new Map(updates.map((u) => [u.id, u.priority_rank]))
  return orders.map((o) => (m.has(o.id) ? { ...o, priority_rank: m.get(o.id) } : o))
}
