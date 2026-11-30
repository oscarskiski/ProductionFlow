// ============================================================
// Planner (trial) engine — pure, no React, no Supabase.
//
// Ported from the week-planner prototype. Two halves:
//   1. buildPlannerJobs(): turn orders + product routings (from the
//      AppDataContext cache) into "jobs" — one per (order, machine step) with
//      units left to make, a duration in minutes, the machines that can run it
//      and its predecessors (previous step of the part; assembly parts wait for
//      the last step of every other part).
//   2. planWeek(): simulate Mon–Fri. Each machine works through its queue for
//      the day; a step starts when the machine is free and its predecessor
//      (+ travel minutes) is done; work pauses over breaks; what doesn't fit
//      moves to the next day (Friday's leftovers go to "next week"). The
//      user's trial choices (pins, queue orders, machine moves, machines down,
//      operators) are applied on top.
//
// Shifts are passed in as numbers (minutes after midnight) so this module
// stays free of the app's Supabase-importing libs and can be tested in Node.
// ============================================================

const EPS = 1e-6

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
 *  Returns the end minute, or null when it doesn't fit before shift end. */
export function placeWork(start, dur, sh) {
  let t = skipBreaks(Math.max(start, sh.start), sh)
  let left = dur
  while (left > EPS) {
    if (t >= sh.end) return null
    const nb = sh.breaks.filter((b) => b[0] > t).map((b) => b[0])
    const step = Math.min(left, Math.min(sh.end, ...nb) - t)
    t += step
    left -= step
    if (left > EPS) t = skipBreaks(t, sh)
  }
  return t <= sh.end + EPS ? t : null
}

/** Work minutes available from `start` until shift end (breaks excluded). */
export function workLeft(start, sh) {
  let t = skipBreaks(Math.max(start, sh.start), sh)
  let total = 0
  while (t < sh.end) {
    const nb = sh.breaks.filter((b) => b[0] > t).map((b) => b[0])
    const blockEnd = Math.min(sh.end, ...nb)
    total += blockEnd - t
    t = skipBreaks(blockEnd, sh)
    if (blockEnd >= sh.end) break
  }
  return total
}

/** Minute when `work` minutes have been done starting at `start` (assumes it fits). */
function endAfter(start, work, sh) {
  return placeWork(start, work, sh) ?? sh.end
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
        const alts = pool.filter(usable)
        const machine = alts[0] || s.machine_name
        if (units <= 0 || secs <= 0) {
          rp.steps.push({ stepId: s.id, machine, job: null, reason: units <= 0 ? 'done' : 'noTime' })
          return
        }
        const mRow = machineByName.get(machine)
        const setup = setupOf(s, mRow)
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

export const EMPTY_TRIAL = Object.freeze({ pins: {}, queues: {}, assign: {}, down: {}, dayOps: {}, jobOps: {} })

export function normaliseTrial(t) {
  const s = t && typeof t === 'object' ? t : {}
  return {
    pins: { ...(s.pins || {}) }, queues: { ...(s.queues || {}) }, assign: { ...(s.assign || {}) },
    down: { ...(s.down || {}) }, dayOps: { ...(s.dayOps || {}) }, jobOps: { ...(s.jobOps || {}) },
  }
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
 * Simulate one day.
 * @param ctx  { jobs, state, opsByMachine, machineOrder, orderRank, travel }
 * @param day  { d, shift, holiday }
 * @param ids  job ids to run today (carried first)
 * @param carried  ids carried in from the previous day (keep their order, run first)
 * @param remain   { id: minutes left } for jobs that were part-done yesterday
 */
export function simulateDay(ctx, day, ids, carried, remain = {}) {
  const { jobs, state, opsByMachine = {}, machineOrder = [], orderRank = {}, travel = 3 } = ctx
  const d = day.d
  const sh = day.shift
  const today = new Set(ids)
  const durOf = (id) => remain[id] ?? jobs[id].dur
  const cIdx = new Map(carried.map((id, i) => [id, i]))
  const key = (id) => (cIdx.has(id)
    ? [0, cIdx.get(id), 0, 0]
    : [1, orderRank[jobs[id].order] ?? 1e9, jobs[id].pi, jobs[id].si])
  const cmp = (a, b) => {
    const x = key(a), y = key(b)
    for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i]
    return 0
  }

  // Holiday: no capacity — everything moves on.
  if (day.holiday || !sh) {
    return {
      d, sh, holiday: day.holiday || true, mids: [], queue: {}, where: {}, placed: {}, spilled: new Set(ids),
      carry: [...ids].sort(cmp), remainOut: { ...pick(remain, ids) }, util: {}, carriedIn: new Set(carried),
      conflicts: [], byOp: {}, moved: new Set(), noMachine: new Set(),
    }
  }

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

  const queue = {}, ptr = {}, free = {}
  for (const m of mids) {
    const own = byM[m] || []
    const set = new Set(own)
    const ov = ((state.queues?.[d] || {})[m] || []).filter((id) => set.has(id))
    const ovs = new Set(ov)
    queue[m] = [...new Set([...ov, ...own.filter((id) => !ovs.has(id)).sort(cmp)])]
    ptr[m] = 0
    free[m] = sh.start
  }

  const placed = {}, spilled = new Set(), remainOut = {}
  const spill = (id) => {
    if (spilled.has(id) || (placed[id] && !placed[id].partial)) return
    spilled.add(id)
    jobs[id].succs.forEach((s) => today.has(s) && spill(s))
  }
  noMachine.forEach(spill)
  const ready = (id) => jobs[id].preds.every((p) => !today.has(p) || (placed[p] && !placed[p].partial))
  const dayWork = workMinutes(sh)

  for (let guard = 0; guard < 50000; guard++) {
    let best = null, blocked = false
    for (const m of mids) {
      const q = queue[m]
      while (ptr[m] < q.length && spilled.has(q[ptr[m]])) ptr[m]++
      if (ptr[m] >= q.length) continue
      const id = q[ptr[m]]
      if (!ready(id)) { blocked = true; continue }
      const predEnd = Math.max(-1, ...jobs[id].preds.filter((p) => today.has(p) && placed[p]).map((p) => placed[p].end + travel))
      const start = skipBreaks(Math.max(free[m], predEnd), sh)
      if (!best || start < best.start) best = { m, id, start }
    }
    if (best) {
      const dur = durOf(best.id)
      const end = placeWork(best.start, dur, sh)
      if (end != null) {
        placed[best.id] = { start: best.start, end, work: dur }
        free[best.m] = end
      } else if (dur > dayWork - EPS) {
        // Longer than a whole day: run what fits, the rest carries on tomorrow.
        const fit = workLeft(best.start, sh)
        if (fit > EPS) {
          placed[best.id] = { start: best.start, end: endAfter(best.start, fit, sh), work: fit, partial: true }
          free[best.m] = placed[best.id].end
          remainOut[best.id] = Math.round((dur - fit) * 10) / 10
        }
        spill(best.id)
      } else {
        spill(best.id)
      }
      ptr[best.m]++
      continue
    }
    if (!blocked) break
    // Two queues wait on each other: let the next ready job go first.
    let fixed = false
    for (const m of mids) {
      const q = queue[m]
      for (let k = ptr[m] + 1; k < q.length && !fixed; k++) {
        if (!spilled.has(q[k]) && ready(q[k])) { q.splice(ptr[m], 0, q.splice(k, 1)[0]); fixed = true }
      }
      if (fixed) break
    }
    if (!fixed) { mids.forEach((m) => queue[m].slice(ptr[m]).forEach(spill)); break }
  }

  // Jobs that spilled without running keep whatever was left from before.
  for (const id of spilled) if (remainOut[id] == null && remain[id] != null) remainOut[id] = remain[id]

  const util = {}
  for (const m of mids) util[m] = dayWork > 0 ? queue[m].filter((id) => placed[id]).reduce((s, id) => s + placed[id].work, 0) / dayWork : 0
  const nm = new Set(noMachine)
  const carry = [...noMachine, ...mids.flatMap((m) => queue[m].filter((id) => spilled.has(id) && !nm.has(id)))]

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
    d, sh, holiday: false, mids, queue, where, placed, spilled, carry, remainOut, util,
    carriedIn: new Set(carried), conflicts, byOp, moved: new Set(moved), noMachine: nm,
  }
}

function pick(obj, ids) {
  const out = {}
  for (const id of ids) if (obj[id] != null) out[id] = obj[id]
  return out
}

/**
 * Plan a whole week.
 * @param ctx   { jobs, jobsByOrder, state, opsByMachine, machineOrder, orderRank, travel }
 * @param days  [{ shift, holiday }] × 5 (Mon..Fri); holiday = false | name
 * @param orderDays  [{ id, day }] — orders on the board and the day (0–4) each starts
 * @returns { days: [dayResult], nextWeek: [ids], nextRemain, finish: { orderId: dayIdx | 5 (next week) | -1 } }
 */
export function planWeek(ctx, days, orderDays) {
  const { jobsByOrder, orderRank = {} } = ctx
  const out = []
  let carried = []
  let remain = {}
  const sorted = [...orderDays].sort((a, b) => (orderRank[a.id] ?? 1e9) - (orderRank[b.id] ?? 1e9))
  for (let d = 0; d < days.length; d++) {
    const fresh = sorted.filter((o) => o.day === d).flatMap((o) => jobsByOrder[o.id] || [])
    const carrySet = new Set(carried)
    const r = simulateDay(ctx, { ...days[d], d }, [...carried, ...fresh.filter((id) => !carrySet.has(id))], carried, remain)
    out.push(r)
    carried = r.carry
    remain = r.remainOut
  }
  const finish = {}
  const nextSet = new Set(carried)
  for (const o of orderDays) {
    const ids = jobsByOrder[o.id] || []
    let f = -1
    for (const r of out) if (ids.some((id) => r.placed[id])) f = r.d
    if (ids.some((id) => nextSet.has(id))) f = days.length
    finish[o.id] = f
  }
  return { days: out, nextWeek: carried, nextRemain: remain, finish }
}

/** Total jobs that move to a later day or next week (used for toasts). */
export function spillCount(plan) {
  return plan.nextWeek.length + plan.days.reduce((s, r) => s + r.carry.length, 0)
}

/** Busiest machine utilisation for a day result (0..n). */
export function dayPeak(r) {
  return Math.max(0, ...Object.values(r.util || {}))
}
