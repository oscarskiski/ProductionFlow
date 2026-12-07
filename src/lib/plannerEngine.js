// ============================================================
// Planner (trial) engine — pure, no React, no Supabase.
//
// Ported from the approved week-planner prototype (v8). Three parts:
//   1. prepareBoard() / weekDaysFor() / doneByOrderStepFrom(): turn the
//      AppDataContext cache (orders, tracks, schedule, holidays) into the
//      board for one ISO week: which orders start that week, the suggested
//      day for each, ship dates, priority rank and colour. ONE map (`info`)
//      holds the per-order derived fields; every view reads from it.
//   2. buildPlannerJobs(): one job per (order, machine step) with the units
//      still to make, its duration, the machines that can run it and its
//      predecessors (previous step; assembly waits for every other part).
//   3. planWeek(): simulate Mon–Fri. Each machine works through its queue;
//      a step starts when the machine is free and the step before it (+travel)
//      is fully done; work pauses over breaks (drawn as pieces). A job that
//      doesn't fit runs until the end of the shift (if at least MIN_SPLIT
//      minutes fit) and the rest continues FIRST THING next day; the next
//      steps wait until the whole step is done. The user's trial choices
//      (pins, queue orders, machine moves, machines down, operators) are
//      applied on top. An order "pulled into overtime" on a day (pullOT) runs
//      the work that would carry out of that day after the day's normal work,
//      with just enough automatic overtime (max 3 h per machine).
//   4. planWeekChain(): plan a few weeks in a row so Friday's leftovers start
//      next Monday (first, before that week's own work), each week with its
//      own trial, days and board.
//
// Shifts are passed in as numbers (minutes after midnight) so this module
// stays free of the app's Supabase-importing libs and can be tested in Node.
// ============================================================

const EPS = 1e-6
export const MIN_SPLIT = 10   // minutes: shorter gaps at the end of the day stay empty
export const N_COLORS = 12    // --pl-c1 … --pl-c12
const MANUAL_WELDER = /^welder /i   // "Welder Arrie" etc. — not "Robot Welder 1400"

/** Convert a shift like scheduleEngine.SHIFTS.monThu ('HH:MM' strings) using
 *  the caller's timeToMin into { start, end, breaks: [[from, to, label]] }. */
export function shiftToMinutes(shift, timeToMin) {
  return {
    start: timeToMin(shift.start),
    end: timeToMin(shift.end),
    breaks: shift.breaks
      .map((b) => [timeToMin(b.start), timeToMin(b.end), b.label])
      .sort((a, b) => a[0] - b[0]),
  }
}

export function workMinutes(sh) {
  if (!sh) return 0
  return sh.end - sh.start - sh.breaks.reduce((s, b) => s + (b[1] - b[0]), 0)
}

// Move t past any break it falls in.
export function skipBreaks(t, sh) {
  for (;;) {
    const b = sh.breaks.find((x) => t >= x[0] && t < x[1])
    if (!b) return t
    t = b[1]
  }
}

/** Run `dur` minutes of work from `start`, pausing over breaks.
 *  Returns { end, segs: [[from, to], …] } (the pieces between breaks), or
 *  null when it doesn't fit before shift end. */
export function placeWork(start, dur, sh) {
  let t = skipBreaks(Math.max(start, sh.start), sh)
  let left = dur
  const segs = []
  while (left > EPS) {
    if (t >= sh.end) return null
    const nb = sh.breaks.filter((b) => b[0] > t).map((b) => b[0])
    const step = Math.min(left, Math.min(sh.end, ...nb) - t)
    segs.push([t, t + step])
    t += step
    left -= step
    if (left > EPS) t = skipBreaks(t, sh)
  }
  if (t > sh.end + EPS) return null
  return { end: t, segs: segs.length ? segs : [[t, t]] }
}

/** Work from `start` until the end of the shift (for a job split across days). */
export function fillToEnd(start, sh) {
  let t = skipBreaks(Math.max(start, sh.start), sh)
  let worked = 0
  const segs = []
  while (t < sh.end) {
    const stop = Math.min(sh.end, ...sh.breaks.filter((b) => b[0] > t).map((b) => b[0]))
    segs.push([t, stop])
    worked += stop - t
    t = skipBreaks(stop, sh)
  }
  return { segs, worked }
}

// ------------------------------------------------------------ dates (pure copies)

const pad2 = (n) => String(n).padStart(2, '0')
export const toDateStr = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`

/** Same maths as scheduling.isoWeekDayToDate (copied so Node can test it). */
export function isoWeekDayToDate(year, week, day) {
  const jan4 = new Date(year, 0, 4)
  const jan4Dow = jan4.getDay() === 0 ? 7 : jan4.getDay()
  const monday1 = new Date(jan4)
  monday1.setDate(jan4.getDate() - jan4Dow + 1)
  const target = new Date(monday1)
  target.setDate(monday1.getDate() + (week - 1) * 7 + (day - 1))
  return target
}

/** ISO year + week of a date (the ISO year is the year of that week's Thursday). */
export function isoYearWeek(date) {
  const thu = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const dow = thu.getDay() || 7
  thu.setDate(thu.getDate() + 4 - dow)
  // Day of year of that Thursday (UTC maths so daylight saving can't shift it).
  const doy = Math.round((Date.UTC(thu.getFullYear(), thu.getMonth(), thu.getDate()) - Date.UTC(thu.getFullYear(), 0, 1)) / 86400000)
  return { year: thu.getFullYear(), week: Math.floor(doy / 7) + 1 }
}

export function addWeeks({ year, week }, delta) {
  const monday = isoWeekDayToDate(year, week, 1)
  monday.setDate(monday.getDate() + delta * 7)
  return isoYearWeek(monday)
}

// ------------------------------------------------------------ data → board

/** Steel track start wins; else the order's own prod_week / prod_day. */
export function plannedStart(o, tracksByOrderId) {
  const t = tracksByOrderId?.get(o.id)?.get('steel')
  if (t && t.prod_week != null) return { week: t.prod_week, day: t.prod_day }
  return { week: o.prod_week ?? null, day: o.prod_day ?? null }
}

/** prod_day 1–5 = Mon–Fri → 0–4. Missing → Monday; weekend → Friday. */
export const dayIndexOf = (prodDay) => (prodDay == null ? 0 : Math.max(0, Math.min(4, prodDay - 1)))

/** Ship date for the planning year. send_week has no year, so pick the year
 *  that keeps it within half a year of the planned week (as orderSendDate). */
export function shipDateFor(o, year, week) {
  if (o.send_week == null || o.send_day == null) return null
  let y = year
  if (o.send_week - week < -26) y = year + 1
  else if (o.send_week - week > 26) y = year - 1
  return isoWeekDayToDate(y, o.send_week, o.send_day)
}

/** The app's priority order (scheduleEngine.comparePriority): manual rank, then CR. */
export function defaultCompare(a, b) {
  const aR = a?.priority_rank, bR = b?.priority_rank
  if (aR != null && bR != null) { if (aR !== bR) return aR - bR }
  else if (aR != null) return -1
  else if (bR != null) return 1
  const aCR = (a?.cr != null && Number.isFinite(a.cr)) ? a.cr : Infinity
  const bCR = (b?.cr != null && Number.isFinite(b.cr)) ? b.cr : Infinity
  if (aCR === bCR) return 0
  return aCR - bCR
}

/** Units already made per (order, step) — summed schedule.qty_done. */
export function doneByOrderStepFrom(schedule) {
  const m = new Map()
  for (const r of schedule || []) {
    const qd = r.qty_done ?? 0
    if (!r.order_id || !r.machine_step_id || qd <= 0) continue
    const k = `${r.order_id}::${r.machine_step_id}`
    m.set(k, (m.get(k) || 0) + qd)
  }
  return m
}

/** Mon–Fri of an ISO week: [{ date, shift, holiday: false | name }]. */
export function weekDaysFor({ year, week, shifts, holidays }) {
  const hol = new Map((holidays || []).map((h) => [h.date, h.name || 'Public holiday']))
  return [1, 2, 3, 4, 5].map((dow) => {
    const date = isoWeekDayToDate(year, week, dow)
    return { date, shift: dow === 5 ? shifts.fri : shifts.monThu, holiday: hol.get(toDateStr(date)) || false }
  })
}

/**
 * Which orders are on the board for an ISO week and everything derived per order.
 * @param orders  enriched orders (open + closed; closed ones are dropped here)
 * @param pins    trial pins { orderId: dayIdx } — lets a "not planned yet" order join the board
 * @returns { open, weekCounts, boardOrders, unplanned, relevant, info: Map<id, {
 *            order, suggested (0–4 | null), shipDate (Date|null), shipOffset, rank, color }>, orderRank }
 */
export function prepareBoard({ orders, tracksByOrderId, year, week, pins = {}, compare = defaultCompare }) {
  const open = (orders || []).filter((o) => o.status !== 'completed' && !o.shipped_at)
  const start = new Map(open.map((o) => [o.id, plannedStart(o, tracksByOrderId)]))
  const weekCounts = new Map()
  for (const s of start.values()) if (s.week != null) weekCounts.set(s.week, (weekCounts.get(s.week) || 0) + 1)
  const boardOrders = open.filter((o) => start.get(o.id).week === week)
  const unplanned = open.filter((o) => start.get(o.id).week == null)
  const relevant = [...boardOrders, ...unplanned.filter((o) => pins[o.id] != null)]
  const monday = isoWeekDayToDate(year, week, 1)
  const ship = new Map(relevant.map((o) => [o.id, shipDateFor(o, year, week)]))
  const ranked = [...relevant].sort((a, b) => {
    const p = compare(a, b)
    if (p) return p
    const sa = ship.get(a.id)?.getTime() ?? Infinity
    const sb = ship.get(b.id)?.getTime() ?? Infinity
    if (sa !== sb) return sa - sb
    return String(a.kwitasie_nr ?? a.id).localeCompare(String(b.kwitasie_nr ?? b.id))
  })
  const orderRank = Object.fromEntries(ranked.map((o, i) => [o.id, i]))
  const info = new Map()
  for (const o of relevant) {
    const s = start.get(o.id)
    const sd = ship.get(o.id)
    info.set(o.id, {
      order: o,
      suggested: s.week === week ? dayIndexOf(s.day) : null,
      shipDate: sd,
      shipOffset: sd ? Math.round((sd - monday) / 86400000) : null,   // 0–4 this week, 7+ next week
      rank: orderRank[o.id],
      color: colorForOrder(o.id),
    })
  }
  return { open, weekCounts, boardOrders, unplanned, relevant, info, orderRank }
}

/** Order colour derived from the order id, so an order keeps its colour in
 *  every week (also when its work carries into the next week). */
export function colorForOrder(id) {
  let h = 0
  const s = String(id)
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0
  return `var(--pl-c${(h % N_COLORS) + 1})`
}

/** Start day for an order under a trial: the user's pin, else the suggestion. */
export function effDayOf(trial, info, oid) {
  const p = trial?.pins?.[oid]
  if (p != null) return p
  return info.get(oid)?.suggested ?? null
}

// ------------------------------------------------------------ jobs

/**
 * Build jobs for a list of orders from the cached routing.
 *
 * @param orders           [{ id, qty, product_code }]
 * @param productByCode    Map<code, product>
 * @param partsByProduct   Map<product_id, part[]>   (qty_per_unit, is_assembly, name)
 * @param stepsByPart      Map<part_id, step[]>      (sorted by sequence)
 * @param machineByName    Map<name, machine>        (setup_time_min, active)
 * @param doneByOrderStep  Map<`${orderId}::${stepId}`, units already made>
 * @param effectiveSetup   (step, machine) => minutes  — the app's setup rule
 * @returns { jobs, jobsByOrder, routes } where routes[orderId] = { status, parts: [...] }
 *          status: 'ok' | 'noProduct' | 'noRouting' | 'done'
 */
export function buildPlannerJobs({
  orders, productByCode, partsByProduct, stepsByPart, machineByName,
  doneByOrderStep = new Map(), effectiveSetup,
}) {
  const jobs = {}
  const jobsByOrder = {}
  const routes = {}
  // Step value wins when set; otherwise the machine's setup_time_min.
  const setupOf = effectiveSetup || ((s, m) => ((s.setup_time && s.setup_time > 0) ? s.setup_time : (m?.setup_time_min || 0)))
  const usable = (name) => {
    const m = machineByName.get(name)
    return m && m.active !== false
  }

  for (const o of orders) {
    const ids = []
    jobsByOrder[o.id] = ids
    const product = productByCode.get(o.product_code)
    const parts = product ? (partsByProduct.get(product.id) || []) : []
    const route = { status: 'ok', parts: [] }
    routes[o.id] = route
    if (!product) { route.status = 'noProduct'; continue }
    let anySteps = false
    const lastOfPart = []   // per part index: id of its last job (or null)
    parts.forEach((part, pi) => {
      const steps = [...(stepsByPart.get(part.id) || [])].sort((a, b) => a.sequence - b.sequence)
      const partUnits = (part.qty_per_unit ?? 1) * (o.qty || 0)
      const rp = { name: part.name, asm: !!part.is_assembly, units: partUnits, steps: [] }
      route.parts.push(rp)
      let prev = null
      steps.forEach((s) => {
        anySteps = true
        const done = doneByOrderStep.get(`${o.id}::${s.id}`) || 0
        const units = Math.max(0, partUnits - done)
        const secs = s.seconds_per_part ?? 0
        // Pool = primary + alternatives that exist (and are switched on).
        const pool = [...new Set([s.machine_name, ...(Array.isArray(s.alt_machine_names) ? s.alt_machine_names : [])]
          .map((n) => (n == null ? '' : String(n).trim())).filter(Boolean))]
        // No step has alternatives filled in yet, so for the trial the manual
        // welders ("Welder <name>", not the robots) can stand in for each other.
        if (MANUAL_WELDER.test(s.machine_name || '')) {
          for (const name of machineByName.keys()) if (MANUAL_WELDER.test(name) && !pool.includes(name)) pool.push(name)
        }
        const alts = pool.filter(usable)
        const machine = alts[0] || s.machine_name
        if (units <= 0 || secs <= 0) {
          rp.steps.push({ stepId: s.id, machine, job: null, reason: units <= 0 ? 'done' : 'noTime' })
          return
        }
        const setup = setupOf(s, machineByName.get(machine))
        const id = `${o.id}/${s.id}`
        jobs[id] = {
          id, order: o.id, stepId: s.id, pi, si: rp.steps.length, part: part.name, asm: !!part.is_assembly,
          machine, alts: alts.length ? alts : [machine], unknownMachine: alts.length === 0,
          units, secs, setup, dur: Math.round((setup + units * secs / 60) * 10) / 10,
          preds: prev ? [prev] : [], succs: [], nSteps: steps.length,
        }
        rp.steps.push({ stepId: s.id, machine, job: id })
        ids.push(id)
        prev = id
      })
      lastOfPart[pi] = prev
    })
    // Assembly parts: their first remaining job waits for every other part.
    parts.forEach((part, pi) => {
      if (!part.is_assembly) return
      const first = route.parts[pi].steps.find((x) => x.job)
      if (!first) return
      const j = jobs[first.job]
      if (j.preds.length) return
      parts.forEach((pp, k) => { if (!pp.is_assembly && lastOfPart[k]) j.preds.push(lastOfPart[k]) })
    })
    for (const id of ids) for (const p of jobs[id].preds) jobs[p].succs.push(id)
    for (const id of ids) jobs[id].nSteps = route.parts[jobs[id].pi].steps.length
    if (!anySteps) route.status = 'noRouting'
    else if (ids.length === 0) route.status = 'done'
  }
  return { jobs, jobsByOrder, routes }
}

// ------------------------------------------------------------ state helpers

export const EMPTY_TRIAL = Object.freeze({
  pins: {}, queues: {}, assign: {}, down: {}, dayOps: {}, jobOps: {},
  carryPins: {}, holdCarry: {}, overtime: {}, overtimeDay: {}, pullOT: {},
})

/** Overtime choices (minutes after the normal shift end). */
export const OVERTIME_CHOICES = [0, 30, 60, 90, 120, 180]
/** Automatic overtime for pulled work: 15-minute steps, at most 3 h per machine. */
export const AUTO_OT_STEP = 15
export const AUTO_OT_MAX = 180

/**
 * Trial state for one week:
 *   pins       { orderId: dayIdx }          — start day of an order
 *   queues     { d: { machine: [ids] } }    — manual queue order per day
 *   assign     { jobId: machine }           — job moved to an alternative machine
 *   down       { "d:machine": true }        — machine out of action
 *   dayOps / jobOps                         — operators
 *   carryPins  { orderId: dayIdx }          — last week's leftovers of an order wait until that day
 *   holdCarry  { orderId: { fromDay: untilDay } } — leftovers carried out of `fromDay` wait until `untilDay`
 *   overtime   { "d:machine": minutes }     — extra minutes after the shift end (0 = none, overrides the day)
 *   overtimeDay { d: minutes }              — overtime for every machine that day
 *   pullOT     { orderId: dayIdx }          — the order's work that would carry out of that day
 *                                             runs that day in (automatic) overtime instead
 */
export function normaliseTrial(t) {
  const s = t && typeof t === 'object' ? t : {}
  const hc = {}
  for (const [oid, v] of Object.entries(s.holdCarry || {})) if (v && typeof v === 'object') hc[oid] = { ...v }
  return {
    pins: { ...(s.pins || {}) }, queues: { ...(s.queues || {}) }, assign: { ...(s.assign || {}) },
    down: { ...(s.down || {}) }, dayOps: { ...(s.dayOps || {}) }, jobOps: { ...(s.jobOps || {}) },
    carryPins: { ...(s.carryPins || {}) }, holdCarry: hc,
    overtime: { ...(s.overtime || {}) }, overtimeDay: { ...(s.overtimeDay || {}) },
    pullOT: { ...(s.pullOT || {}) },
  }
}

/** True when the user picked this machine's overtime for the day themselves
 *  (an explicit value, 0 = none, wins over automatic overtime). */
export function hasOwnOvertime(state, d, m) {
  const own = state?.overtime
  return !!own && Object.prototype.hasOwnProperty.call(own, `${d}:${m}`)
}

/** Does any order pull its leftover work into day `d`'s overtime? */
export function dayHasPull(state, d) {
  return Object.values(state?.pullOT || {}).some((x) => Number(x) === d)
}

/** Overtime minutes for machine `m` on day `d`: the machine's own value
 *  (an explicit 0 = none) wins over the day's "all machines" value. */
export function overtimeFor(state, d, m) {
  if (hasOwnOvertime(state, d, m)) return Math.max(0, Number(state.overtime[`${d}:${m}`]) || 0)
  return Math.max(0, Number(state?.overtimeDay?.[d]) || 0)
}

/** A machine's shift for the day: the normal shift, ending `ot` minutes later. */
export function withOvertime(sh, ot) {
  return sh && ot > 0 ? { ...sh, end: sh.end + ot, normalEnd: sh.end } : sh
}

/** Machine a job runs on (user's move wins when it's a valid alternative). */
export function machineOf(state, job) {
  const a = state.assign?.[job.id]
  return a && job.alts.includes(a) ? a : job.machine
}

export const isDown = (state, d, m) => !!state.down?.[`${d}:${m}`]

/** Operator for job `id` on machine `m` on day `d`: job choice → day choice → first listed. */
export function operatorFor(state, opsByMachine, d, id, m) {
  const own = state.jobOps?.[id]
  if (own) return own
  return state.dayOps?.[`${d}:${m}`] || (opsByMachine[m] || [])[0] || null
}

// ------------------------------------------------------------ scheduler

/**
 * Simulate one day (port of the prototype's simulateDay).
 * @param ctx  { jobs, state, opsByMachine, machineOrder, orderRank, travel }
 * @param day  { d, shift, holiday }
 * @param ids  job ids to run today (carried first)
 * @param carried  ids carried in from the previous day (they keep their order and go first)
 * @param remIn    Map<id, minutes still to do> for jobs carried in
 * @returns { d, sh, holiday, mids, queue, where, placed: { id: { start, end, segs, worked, partial?, pulled? } }, ot, ends, avail,
 *            spilled, carry, remIn, remOut, util, carriedIn, conflicts, byOp, moved, noMachine,
 *            pulled (ids that ran in overtime because their order is pulled into today),
 *            pullLeft (pulled ids that still didn't fit and carry on), autoOt { machine: minutes } }
 *          ot[m] includes the automatic overtime.
 */
export function simulateDay(ctx, day, ids, carried, remIn = new Map()) {
  const { jobs, state, opsByMachine = {}, machineOrder = [], orderRank = {}, travel = 3 } = ctx
  const d = day.d
  const sh = day.shift
  const today = new Set(ids)
  const durOf = (id) => (remIn.has(id) ? remIn.get(id) : jobs[id].dur)
  const cIdx = new Map(carried.map((id, i) => [id, i]))
  const key = (id) => (cIdx.has(id)
    ? [0, cIdx.get(id), 0, 0]
    : [1, orderRank[jobs[id].order] ?? 1e9, jobs[id].pi, jobs[id].si])
  const cmp = (a, b) => {
    const x = key(a), y = key(b)
    for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i]
    return 0
  }

  // Holiday: no capacity — everything moves on, unchanged.
  if (day.holiday || !sh) {
    const carry = [...ids].sort(cmp)
    return {
      d, sh, holiday: day.holiday || true, mids: [], queue: {}, where: {}, placed: {}, spilled: new Set(ids),
      carry, remIn, remOut: new Map(carry.map((id) => [id, durOf(id)])), util: {}, carriedIn: new Set(carried),
      conflicts: [], byOp: {}, moved: new Set(), noMachine: new Set(), ot: {}, ends: {}, avail: {},
      pulled: new Set(), pullLeft: new Set(), autoOt: {},
    }
  }
  // Jobs held back today (their order's leftovers wait for a later day): the
  // steps after them can't run either.
  const waiting = day.waiting || new Set()

  // Where each job runs today. A job on a machine that is down moves to the
  // least-loaded alternative; with no alternative it waits for the next day.
  const where = {}, byM = {}, load = {}, noMachine = [], moved = []
  for (const id of ids) {
    const j = jobs[id]
    let m = machineOf(state, j)
    if (isDown(state, d, m)) {
      const alt = j.alts.filter((a) => !isDown(state, d, a)).sort((a, b) => (load[a] || 0) - (load[b] || 0))[0]
      if (!alt) { noMachine.push(id); continue }
      moved.push(id)
      m = alt
    }
    where[id] = m
    load[m] = (load[m] || 0) + durOf(id)
    ;(byM[m] ||= []).push(id)
  }
  const hadWork = new Set(ids.map((id) => machineOf(state, jobs[id])))
  const orderIdx = new Map(machineOrder.map((m, i) => [m, i]))
  const candidates = new Set([...Object.keys(byM), ...[...hadWork].filter((m) => isDown(state, d, m))])
  const mids = [...candidates].sort((a, b) => (orderIdx.get(a) ?? 1e9) - (orderIdx.get(b) ?? 1e9) || a.localeCompare(b))

  // Each machine's own working window: the shift, plus its overtime (work
  // simply continues after the normal end; no extra breaks).
  const queue = {}, free = {}, ot = {}, shOf = {}, ends = {}
  for (const m of mids) {
    const own = byM[m] || []
    const set = new Set(own)
    // A manual queue order (the user's drag) wins over "leftovers first".
    const ov = [...new Set(((state.queues?.[d] || {})[m] || []).filter((id) => set.has(id)))]
    const ovs = new Set(ov)
    queue[m] = [...ov, ...own.filter((id) => !ovs.has(id)).sort(cmp)]
    ot[m] = isDown(state, d, m) ? 0 : overtimeFor(state, d, m)
    shOf[m] = withOvertime(sh, ot[m])
    ends[m] = shOf[m].end
    free[m] = sh.start
  }

  // restOf: minutes still to do after a part-done run (only read for jobs that carry on).
  const placed = {}, restOf = new Map()
  let spilled = new Set()
  const spill = (id) => {
    if (spilled.has(id) || placed[id]) return
    spilled.add(id)
    jobs[id].succs.forEach((s) => today.has(s) && spill(s))
  }
  // A step can start once the steps before it are fully done today.
  const ready = (id) => jobs[id].preds.every((p) => !today.has(p) || (placed[p] && !placed[p].partial))
  noMachine.forEach(spill)
  for (const id of ids) if (jobs[id].preds.some((p) => waiting.has(p))) spill(id)

  // Work through the machine queues: each step goes on its machine as early as
  // the machine and the steps before it allow. `left(id)` = minutes still to
  // do. A job that already ran part of today (placed[id] partial, pulled into
  // overtime) continues and its pieces are joined.
  const run = (ms, qs, frees, shs, left) => {
    const ptrs = Object.fromEntries(ms.map((m) => [m, 0]))
    for (let guard = 0; guard < 50000; guard++) {
      let best = null, blocked = false
      for (const m of ms) {
        const q = qs[m]
        while (ptrs[m] < q.length && spilled.has(q[ptrs[m]])) ptrs[m]++
        if (ptrs[m] >= q.length) continue
        const id = q[ptrs[m]]
        if (!ready(id)) { blocked = true; continue }
        const predEnd = Math.max(-1, ...jobs[id].preds.filter((p) => today.has(p)).map((p) => placed[p].end + travel))
        const start = skipBreaks(Math.max(frees[m], predEnd), shs[m])
        if (!best || start < best.start) best = { m, id, start }
      }
      if (best) {
        const id = best.id
        const dur = left(id)
        const msh = shs[best.m]
        const prev = placed[id]
        const join = (p) => (prev
          ? { ...p, start: prev.start, segs: [...prev.segs, ...p.segs], worked: prev.worked + p.worked, otFrom: prev.segs.length }
          : p)
        const pw = placeWork(best.start, dur, msh)
        if (pw) {
          placed[id] = join({ start: pw.segs[0][0], end: pw.end, segs: pw.segs, worked: dur })
          frees[best.m] = pw.end
        } else {
          const fill = fillToEnd(best.start, msh)
          if (fill.worked >= MIN_SPLIT) {
            // Run until the end of the day (incl. overtime); the rest continues
            // tomorrow and the next steps wait for it.
            placed[id] = join({ start: fill.segs[0][0], end: fill.segs[fill.segs.length - 1][1], segs: fill.segs, worked: fill.worked, partial: true })
            frees[best.m] = msh.end
            restOf.set(id, Math.round((dur - fill.worked) * 1000) / 1000)
            jobs[id].succs.forEach((s) => today.has(s) && spill(s))
          } else if (prev) {
            jobs[id].succs.forEach((s) => today.has(s) && spill(s))   // stays part-done
          } else spill(id)
        }
        ptrs[best.m]++
        continue
      }
      if (!blocked) break
      // Two queues wait on each other: let the next ready job go first.
      let fixed = false
      for (const m of ms) {
        const q = qs[m]
        for (let k = ptrs[m] + 1; k < q.length && !fixed; k++) {
          if (!spilled.has(q[k]) && ready(q[k])) { q.splice(ptrs[m], 0, q.splice(k, 1)[0]); fixed = true }
        }
        if (fixed) break
      }
      if (!fixed) {
        ms.forEach((m) => qs[m].slice(ptrs[m]).forEach((id) => {
          if (placed[id]) jobs[id].succs.forEach((s) => today.has(s) && spill(s))
          else spill(id)
        }))
        break
      }
    }
  }
  run(mids, queue, free, shOf, durOf)

  // ---- Leftover work pulled into overtime (state.pullOT[order] === d).
  // The day's normal plan above stays exactly as it is: the pulled order's
  // jobs that would carry out of today queue AFTER everything already placed
  // on their machine and run in overtime. Machines without their own overtime
  // choice get just enough automatic overtime (15-min steps, max 3 h).
  const pullOT = state.pullOT || {}
  const pulled = new Set(), pullLeft = new Set(), autoOt = {}
  const pullIds = new Set()
  if (Object.values(pullOT).some((x) => Number(x) === d)) {
    for (const m of mids) {
      if (isDown(state, d, m)) continue
      for (const id of queue[m]) {
        if (Number(pullOT[jobs[id].order]) !== d) continue
        if (!(spilled.has(id) || placed[id]?.partial) || noMachine.includes(id)) continue
        if (jobs[id].preds.some((p) => waiting.has(p))) continue
        pullIds.add(id)
      }
    }
  }
  if (pullIds.size) {
    const ms = mids.filter((m) => queue[m].some((id) => pullIds.has(id)))
    const qs = {}, frees = {}, shs = {}
    const left = (id) => (restOf.has(id) ? restOf.get(id) : durOf(id))
    for (const m of ms) {
      qs[m] = queue[m].filter((id) => pullIds.has(id))
      frees[m] = Math.max(sh.start, ...queue[m].filter((id) => placed[id]).map((id) => placed[id].end))
      shs[m] = hasOwnOvertime(state, d, m) ? shOf[m] : withOvertime(sh, Math.max(ot[m], AUTO_OT_MAX))
    }
    spilled = new Set([...spilled].filter((id) => !pullIds.has(id)))
    const before = new Map([...pullIds].map((id) => [id, placed[id]]))
    run(ms, qs, frees, shs, left)
    for (const id of pullIds) {
      if (placed[id] && placed[id] !== before.get(id)) { pulled.add(id); placed[id].pulled = true }
      if (spilled.has(id) || placed[id]?.partial) pullLeft.add(id)
    }
    // Overtime actually needed per machine, rounded up to 15 minutes.
    for (const m of ms) {
      if (hasOwnOvertime(state, d, m)) continue
      const last = Math.max(sh.start, ...queue[m].filter((id) => placed[id]).map((id) => placed[id].end))
      const need = Math.min(AUTO_OT_MAX, Math.ceil((last - sh.end - EPS) / AUTO_OT_STEP) * AUTO_OT_STEP)
      if (need > ot[m]) {
        autoOt[m] = need
        ot[m] = need
        shOf[m] = withOvertime(sh, need)
        ends[m] = shOf[m].end
      }
    }
    // Pulled work comes after the machine's normal work in its queue.
    for (const m of ms) queue[m] = [...queue[m].filter((id) => !pullIds.has(id)), ...queue[m].filter((id) => pullIds.has(id))]
  }

  // Utilisation against each machine's own available minutes (overtime included).
  const util = {}, avail = {}
  for (const m of mids) {
    avail[m] = workMinutes(shOf[m])
    util[m] = avail[m] > 0 ? queue[m].filter((id) => placed[id]).reduce((s, id) => s + placed[id].worked, 0) / avail[m] : 0
  }
  // Carried to tomorrow: jobs with no machine, part-done jobs (their rest) and
  // jobs that didn't start — in queue order, so leftovers go first next morning.
  const nm = new Set(noMachine)
  const carry = [...noMachine, ...mids.flatMap((m) => queue[m].filter((id) => (spilled.has(id) || placed[id]?.partial) && !nm.has(id)))]
  const remOut = new Map(carry.map((id) => [id, restOf.has(id) ? restOf.get(id) : durOf(id)]))

  // Operator double-bookings across machines.
  const byOp = {}
  for (const id of Object.keys(placed)) {
    const op = operatorFor(state, opsByMachine, d, id, where[id])
    if (op) (byOp[op] ||= []).push(id)
  }
  const conflicts = []
  for (const [op, list] of Object.entries(byOp)) {
    list.sort((a, b) => placed[a].start - placed[b].start)
    for (let i = 0; i < list.length; i++) {
      for (let k = i + 1; k < list.length; k++) {
        const a = list[i], b = list[k]
        if (placed[b].start >= placed[a].end) break
        if (where[a] !== where[b]) conflicts.push({ op, a, b, from: placed[b].start, to: Math.min(placed[a].end, placed[b].end) })
      }
    }
  }
  return {
    d, sh, holiday: false, mids, queue, where, placed, spilled, carry, remIn, remOut, util,
    carriedIn: new Set(carried), conflicts, byOp, moved: new Set(moved), noMachine: nm, ot, ends, avail,
    pulled, pullLeft, autoOt,
  }
}

/**
 * Plan a whole week (port of the prototype's recompute).
 * @param ctx   { jobs, jobsByOrder, state, opsByMachine, machineOrder, orderRank, travel }
 * @param days  [{ shift, holiday }] × 5 (Mon..Fri); holiday = false | name
 * @param orderDays  [{ id, day }] — orders on the board and the day (0–4) each starts
 * @param carryIn    job ids left over from last week (they go first on Monday, in this order);
 *                   their jobs must be in ctx.jobs / ctx.jobsByOrder
 * @param remIn      Map<id, minutes still to do> for the carried-in jobs
 * Leftovers can wait: state.carryPins[orderId] = d holds that order's carried-in
 * jobs until day d; state.holdCarry[orderId][from] = d holds the jobs it carries
 * out of day `from` until day d. Held jobs keep their remaining minutes, the
 * steps after them wait too, and they go first on the day they're released.
 * Each day result gets held (ids waiting all day), holdInfo { id: { from, until } },
 * releasedFrom { id: from } (released this morning) and holdOut { id: until }.
 * @returns { days, nextWeek: [ids], nextRemain: Map, carryIn: [ids], carryInRemain: Map,
 *            finish: { orderId: dayIdx | 5 (next week) | -1 } } — finish also covers
 *            orders that only appear through carryIn
 */
export function planWeek(ctx, days, orderDays, carryIn = [], remIn = new Map()) {
  const { jobs, jobsByOrder, orderRank = {}, state = {} } = ctx
  const carryPins = state.carryPins || {}
  const holdCarry = state.holdCarry || {}
  const lastDay = days.length - 1
  const out = []
  const cin = [...new Set(carryIn)].filter((id) => jobs[id])
  const rem0 = new Map(cin.map((id) => [id, remIn.has(id) ? remIn.get(id) : jobs[id].dur]))
  const inSet = new Set(cin)
  // Leftovers that wait for a later day: id → { from (-1 = last week), until }.
  // They keep their remaining minutes and go first on the day they're released.
  let held = new Map()
  let carried = []
  for (const id of cin) {
    const pin = Number(carryPins[jobs[id].order])
    if (pin > 0 && pin <= lastDay) held.set(id, { from: -1, until: pin })
    else carried.push(id)
  }
  let rem = new Map(rem0)
  const sorted = [...orderDays].sort((a, b) => (orderRank[a.id] ?? 1e9) - (orderRank[b.id] ?? 1e9))
  for (let d = 0; d < days.length; d++) {
    const releasedFrom = {}
    const released = []
    for (const [id, h] of held) {
      if (h.until <= d) { released.push(id); releasedFrom[id] = h.from }
    }
    held = new Map([...held].filter(([, h]) => h.until > d))
    const today = [...released, ...carried]
    const waiting = new Set(held.keys())
    const holdInfo = Object.fromEntries([...held].map(([id, h]) => [id, { ...h }]))
    const carrySet = new Set(today)
    const fresh = sorted.filter((o) => o.day === d).flatMap((o) => jobsByOrder[o.id] || [])
      .filter((id) => !carrySet.has(id) && !inSet.has(id) && !waiting.has(id))
    const r = simulateDay(ctx, { ...days[d], d, waiting }, [...today, ...fresh], today, rem)
    r.held = [...waiting]          // waiting all day (not on any machine)
    r.holdInfo = holdInfo
    r.releasedFrom = releasedFrom  // released this morning after a hold
    r.holdOut = {}                 // carried out of today but held until a later day
    const nextRem = new Map(r.remOut)
    for (const id of held.keys()) nextRem.set(id, rem.get(id))
    carried = []
    for (const id of r.carry) {
      const until = Number(holdCarry[jobs[id].order]?.[d])
      if (until > d + 1 && until <= lastDay) { held.set(id, { from: d, until }); r.holdOut[id] = until }
      else carried.push(id)
    }
    out.push(r)
    rem = nextRem
  }
  carried = [...held.keys(), ...carried]
  const finish = {}
  const nextSet = new Set(carried)
  const finishOrders = new Set(orderDays.map((o) => o.id))
  for (const id of cin) finishOrders.add(jobs[id].order)
  for (const oid of finishOrders) {
    const ids = jobsByOrder[oid] || cin.filter((id) => jobs[id].order === oid)
    let f = -1
    for (const r of out) if (ids.some((id) => r.placed[id])) f = r.d
    if (ids.some((id) => nextSet.has(id))) f = days.length
    finish[oid] = f
  }
  return { days: out, nextWeek: carried, nextRemain: rem, carryIn: cin, carryInRemain: rem0, finish }
}

/** Orders on the board with the day each starts under a trial. */
export function orderDaysFor(relevant, info, trial) {
  return relevant.map((o) => ({ id: o.id, day: effDayOf(trial, info, o.id) })).filter((x) => x.day != null)
}

/**
 * The whole pipeline the screen runs for one week + trial state:
 * board (orders, suggested days, ranks, colours) → jobs → week plan.
 * Everything is in memory; the screen and the Node checks call this same function.
 */
export function planTrial({
  orders, tracksByOrderId, year, week, compare, trial,
  productByCode, partsByProduct, stepsByPart, machineByName, doneByOrderStep, effectiveSetup,
  days, opsByMachine = {}, machineOrder = [], travel = 3, carry = null,
}) {
  const st = normaliseTrial(trial)
  const board = prepareBoard({ orders, tracksByOrderId, year, week, pins: st.pins, compare })
  const built = buildPlannerJobs({
    orders: board.relevant, productByCode, partsByProduct, stepsByPart, machineByName, doneByOrderStep, effectiveSetup,
  })
  // Work carried in from last week: merge its jobs, routes and order info so
  // every view can show those orders too (they keep their colour and ship date).
  const jobs = carry ? { ...carry.jobs, ...built.jobs } : built.jobs
  const jobsByOrder = carry ? { ...carry.jobsByOrder, ...built.jobsByOrder } : built.jobsByOrder
  const routes = carry ? { ...carry.routes, ...built.routes } : built.routes
  const info = new Map(board.info)
  const carriedOrders = []
  if (carry) {
    const monday = isoWeekDayToDate(year, week, 1)
    for (const [oid, inf] of carry.info) {
      carriedOrders.push(oid)
      if (info.has(oid)) { info.set(oid, { ...info.get(oid), carried: true }); continue }
      info.set(oid, {
        ...inf, suggested: null, carried: true,
        shipOffset: inf.shipDate ? Math.round((inf.shipDate - monday) / 86400000) : null,
      })
    }
  }
  const skip = carry?.plannedBefore
  const orderDays = orderDaysFor(board.relevant, board.info, st).filter((x) => !skip || !skip.has(x.id))
  const plan = planWeek(
    { jobs, jobsByOrder, state: st, opsByMachine, machineOrder, orderRank: board.orderRank, travel },
    days, orderDays, carry?.ids || [], carry?.rem || new Map(),
  )
  return { board: { ...board, info, carriedOrders }, jobs, jobsByOrder, routes, plan, orderDays }
}

/**
 * What a planned week hands to the next week: the leftover job ids (in order),
 * their remaining minutes, and the jobs / routes / order info of those orders.
 * @param res   planTrial() result
 * @param wk    { year, week, days } of the planned week
 * @param plannedBefore  Set of order ids already started in earlier weeks of a chain
 */
export function carryFrom(res, { year, week, days }, plannedBefore = new Set()) {
  const { plan, jobs, jobsByOrder, routes, board, orderDays = [] } = res
  const ids = [...plan.nextWeek]
  const cj = {}, cjo = {}, cr = {}, ci = new Map()
  for (const oid of new Set(ids.map((id) => jobs[id].order))) {
    for (const id of jobsByOrder[oid] || []) cj[id] = jobs[id]
    cjo[oid] = jobsByOrder[oid] || []
    if (routes[oid]) cr[oid] = routes[oid]
    const inf = board.info.get(oid)
    if (inf) ci.set(oid, inf)
  }
  for (const id of ids) cj[id] ||= jobs[id]
  const before = new Set(plannedBefore)
  for (const o of orderDays) before.add(o.id)
  let lastDay = (days?.length || 5) - 1
  while (lastDay > 0 && days?.[lastDay]?.holiday) lastDay--
  return {
    ids, rem: new Map(plan.nextRemain), jobs: cj, jobsByOrder: cjo, routes: cr, info: ci,
    plannedBefore: before, from: { year, week, lastDay },
  }
}

const nowMs = () => (globalThis.performance?.now ? globalThis.performance.now() : Date.now())

/**
 * Plan consecutive weeks so work that doesn't finish by Friday carries into
 * the next ISO week. Starts at the earliest week (at most `maxBack` weeks
 * before the selected one) that has orders to plan, skips weeks with nothing
 * on the board and nothing carried, and passes each week's leftovers into the
 * next. Each week uses ITS OWN trial (trialFor(year, week)), days and board.
 *
 * @param args  everything planTrial takes except year/week/trial/days/carry, plus
 *              { year, week, trialFor, shifts, holidays, maxBack = 6, includeTarget = true }
 * @returns { carry (into the selected week, or null), result (selected week's planTrial,
 *            when includeTarget), weeks: [{ year, week, skipped?, orders, carryIn, carryOut, ms }] }
 */
export function planWeekChain({
  year, week, trialFor, shifts, holidays, maxBack = 6, includeTarget = true, ...common
}) {
  const weeks = []
  let carry = null
  let started = false
  const trialOf = (wk) => normaliseTrial(trialFor ? trialFor(wk.year, wk.week) : null)
  for (let k = maxBack; k >= 1; k--) {
    const wk = addWeeks({ year, week }, -k)
    const t0 = nowMs()
    const trial = trialOf(wk)
    if (!carry?.ids.length) {
      const b = prepareBoard({ orders: common.orders, tracksByOrderId: common.tracksByOrderId, year: wk.year, week: wk.week, pins: trial.pins, compare: common.compare })
      const todo = b.relevant.filter((o) => !carry?.plannedBefore.has(o.id))
      if (!todo.length) {
        if (started) weeks.push({ ...wk, skipped: true, orders: 0, carryIn: 0, carryOut: 0, ms: nowMs() - t0 })
        continue
      }
    }
    started = true
    const days = weekDaysFor({ year: wk.year, week: wk.week, shifts, holidays })
    const res = planTrial({ ...common, year: wk.year, week: wk.week, trial, days, carry })
    carry = carryFrom(res, { ...wk, days }, carry?.plannedBefore)
    weeks.push({ ...wk, orders: res.orderDays.length, carryIn: res.plan.carryIn.length, carryOut: carry.ids.length, ms: nowMs() - t0 })
  }
  let result = null
  if (includeTarget) {
    const t0 = nowMs()
    const days = weekDaysFor({ year, week, shifts, holidays })
    result = planTrial({ ...common, year, week, trial: trialOf({ year, week }), days, carry })
    weeks.push({ year, week, orders: result.orderDays.length, carryIn: result.plan.carryIn.length, carryOut: result.plan.nextWeek.length, ms: nowMs() - t0 })
  }
  return { carry, result, weeks }
}

// ------------------------------------------------------------ week-view columns

/** "From last week" column: carried-in orders that were NOT moved to a later
 *  day (a moved one lives only in that day's column). */
export function prevWeekColumn(res, trial) {
  const st = normaliseTrial(trial)
  const orders = (res.board.carriedOrders || []).filter((oid) => !(Number(st.carryPins[oid]) > 0))
  const set = new Set(orders)
  const ids = (res.plan.carryIn || []).filter((id) => set.has(res.jobs[id]?.order))
  return { orders, ids }
}

/** "Next week" column: orders with work spilling out of Friday.
 *  pulled = the order is pulled into overtime (what's listed didn't fit). */
export function nextWeekColumn(res, trial) {
  const st = normaliseTrial(trial)
  const by = new Map()
  for (const id of res.plan.nextWeek) {
    const oid = res.jobs[id]?.order
    if (!oid) continue
    if (!by.has(oid)) by.set(oid, [])
    by.get(oid).push(id)
  }
  return [...by].map(([oid, ids]) => ({ oid, ids, pulled: st.pullOT[oid] != null }))
}

/** Orders pulled into each day's overtime: per day [{ oid, ids (ran in overtime),
 *  left (pulled jobs that still didn't fit), workMin (minutes of pulled work run that day) }]. */
export function pulledByDay(res, trial) {
  const st = normaliseTrial(trial)
  const out = res.plan.days.map(() => [])
  for (const [oid, dv] of Object.entries(st.pullOT)) {
    const d = Number(dv)
    const r = res.plan.days[d]
    if (!r) continue
    const mine = (id) => res.jobs[id]?.order === oid
    const ids = [...(r.pulled || [])].filter(mine)
    const left = [...(r.pullLeft || [])].filter(mine)
    const workMin = ids.reduce((s, id) => {
      const p = r.placed[id]
      const from = p.otFrom || 0
      return s + p.segs.slice(from).reduce((a, [x, y]) => a + (y - x), 0)
    }, 0)
    out[d].push({ oid, ids, left, workMin })
  }
  return out
}

/** Days an order's leftover work can be pulled into: work days on which the
 *  order has work (running or carrying out). */
export function pullDaysFor(res, oid) {
  const mine = (id) => res.jobs[id]?.order === oid
  return res.plan.days.filter((r) => !r.holiday && (Object.keys(r.placed).some(mine) || r.carry.some(mine))).map((r) => r.d)
}

/** Total jobs that move to a later day or next week (used for toasts). */
export function spillCount(plan) {
  return plan.nextWeek.length + plan.days.reduce((s, r) => s + r.carry.length, 0)
}

/** Busiest machine utilisation for a day result (0..n). */
export function dayPeak(r) {
  return Math.max(0, ...Object.values(r.util || {}))
}
