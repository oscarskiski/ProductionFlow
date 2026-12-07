import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Sidebar from '../components/Sidebar'
import TopbarActions from '../components/TopbarActions'
import { useAppData } from '../store/AppDataContext'
import { SHIFTS, timeToMin, comparePriority, INTER_STEP_TRAVEL_MIN } from '../lib/scheduleEngine'
import {
  planTrial, planWeekChain, weekDaysFor, doneByOrderStepFrom, shiftToMinutes, normaliseTrial, machineOf, isDown, operatorFor,
  spillCount, dayPeak, effDayOf, isoYearWeek, addWeeks, EMPTY_TRIAL, overtimeFor, OVERTIME_CHOICES,
  hasOwnOvertime, dayHasPull, prevWeekColumn, nextWeekColumn, pulledByDay, pullDaysFor,
} from '../lib/plannerEngine'
import {
  CalendarRange, ChevronLeft, ChevronRight, Undo2, Users, FlaskConical, RotateCcw, X,
} from 'lucide-react'

// ============================================================
// Planner (trial) — a read-only "what if" board for the steel week, built to
// match the approved week-planner prototype (v8).
// Everything comes from the AppDataContext cache; the user's changes live only
// in this browser's localStorage. NOTHING here writes to the database.
// ============================================================

const TRIAL_KEY = (wk) => `planner.trial.v1.${wk}`
const OPS_KEY = 'planner.trial.operators.v1'

const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// ---------- small helpers ----------

function readLS(key) {
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}
function writeLS(key, value) {
  try {
    if (value == null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage blocked / full — the trial just won't survive a reload.
  }
}

const fmtDay = (d) => `${DOW_SHORT[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`
const hhmm = (m) => { const r = Math.round(m); return `${String(Math.floor(r / 60)).padStart(2, '0')}:${String(r % 60).padStart(2, '0')}` }
const fmtDur = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${Math.round(m % 60)} min` : `${Math.round(m)} min`)
const loadClass = (p) => (p > 1 ? 'bad' : p > 0.85 ? 'warn' : '')
const pctTxt = (p) => `${(p * 100).toFixed(0)}%`
const weekKeyOf = ({ year, week }) => `${year}-W${String(week).padStart(2, '0')}`
// Overtime as a compact label: 0 → '', 30 → '+30m', 60 → '+1h', 90 → '+1.5h'.
const otTxt = (m) => (!m ? '' : m < 60 ? `+${m}m` : `+${+(m / 60).toFixed(1)}h`)
const otLong = (m) => (!m ? 'none' : m < 60 ? `+${m} min` : `+${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`)
// Automatic overtime (15-min steps): 75 → '+1h15', 60 → '+1h', 45 → '+45m'.
const otHm = (m) => (m < 60 ? `+${m}m` : `+${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`)
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`
const hrs = (m) => `${+(m / 60).toFixed(1)} h`
// Minutes of a placed job that fall after the normal shift end (overtime work).
const otWorked = (p, normalEnd) => p.segs.reduce((s, [a, b]) => s + Math.max(0, b - Math.max(a, normalEnd)), 0)
const shortMachine = (name) => String(name).replace(/ (Semi Auto|Manual|M-Rise|CSM|E-Turn 40|1400)$/, '')

function defaultOperators(machines) {
  const out = {}
  for (const m of machines) {
    const hit = /^Welder\s+(.+)$/i.exec(m.name)
    out[m.name] = hit ? [hit[1].trim()] : []
  }
  return out
}

// Scale the rows so the whole day fits the window without scrolling.
function fitDay(g) {
  if (!g) return
  const rows = g.querySelectorAll('.pl-lrow').length || 1
  const top = g.getBoundingClientRect().top + window.scrollY
  const head = g.querySelector('.pl-timeh')?.offsetHeight || 36
  const h = Math.floor((window.innerHeight - top - head - 20) / rows)
  const rowH = Math.max(20, Math.min(44, h))
  g.style.setProperty('--rowh', `${rowH}px`)
  g.classList.toggle('tight', rowH < 34)
  g.classList.toggle('tiny', rowH < 26)
}

// Flow lines from each step to the next (assembly gathers the parts). Drawn
// after layout from the blocks' rects so they follow the blocks at any width.
// A line leaves the last piece of a step and enters the first piece of the next.
function drawFlow(g, svg, args) {
  if (!g || !svg || !args) return
  const { r, jobs, selOrder, colorOf } = args
  const box = g.getBoundingClientRect()
  svg.setAttribute('width', box.width)
  svg.setAttribute('height', box.height)
  const first = {}, last = {}
  g.querySelectorAll('.pl-job').forEach((el) => {
    const id = el.dataset.job
    const rc = el.getBoundingClientRect()
    if (!first[id] || rc.left < first[id].left) first[id] = rc
    if (!last[id] || rc.right > last[id].right) last[id] = rc
  })
  let paths = ''
  for (const id of Object.keys(r.placed)) {
    const j = jobs[id]
    if (!j) continue
    for (const pid of j.preds) {
      const a = last[pid], b = first[id]
      if (!a || !b) continue
      const on = selOrder === j.order, dim = selOrder && !on
      const x1 = a.right - box.left, y1 = a.top + a.height / 2 - box.top
      const x2 = b.left - box.left, y2 = b.top + b.height / 2 - box.top
      const bend = Math.max(20, Math.abs(x2 - x1) / 2)
      paths += `<path class="${on ? 'on' : ''} ${dim ? 'dim' : ''}" style="--c:${colorOf(j.order)}" d="M${x1} ${y1} C${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}"/>`
    }
  }
  svg.innerHTML = paths
}

// ============================================================

export default function PlannerScreen() {
  const {
    enrichedOrders, tracksByOrderId, productByCode, partsByProduct, stepsByPart, machineByName,
    machines, schedule, holidays,
  } = useAppData()

  const [today] = useState(() => new Date())
  const [yw, setYw] = useState(() => isoYearWeek(today))
  const { year, week } = yw
  const weekKey = weekKeyOf(yw)

  const [view, setView] = useState('week')
  const [dayIdx, setDayIdx] = useState(0)
  const [selOrder, setSelOrder] = useState(null)
  const [selJob, setSelJob] = useState(null)
  const [toast, setToast] = useState(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const [opsDraft, setOpsDraft] = useState(null)   // null = dialog closed
  const [trialsByWeek, setTrialsByWeek] = useState({})
  const [undoByWeek, setUndoByWeek] = useState({})
  const [opsStore, setOpsStore] = useState(() => readLS(OPS_KEY))
  const toastTimer = useRef(null)
  useEffect(() => () => clearTimeout(toastTimer.current), [])

  // ---------- machines + operators ----------
  const machineList = useMemo(() => [...(machines || [])].sort((a, b) =>
    (a.display_order ?? 0) - (b.display_order ?? 0) || a.name.localeCompare(b.name)), [machines])
  const machineOrder = useMemo(() => machineList.map((m) => m.name), [machineList])
  const opsByMachine = useMemo(() => ({ ...defaultOperators(machineList), ...(opsStore || {}) }), [machineList, opsStore])
  const allOperators = useMemo(() => [...new Set(Object.values(opsByMachine).flat())].sort(), [opsByMachine])

  // ---------- week dates, shifts, holidays ----------
  const shiftMins = useMemo(() => ({ monThu: shiftToMinutes(SHIFTS.monThu, timeToMin), fri: shiftToMinutes(SHIFTS.fri, timeToMin) }), [])
  const days = useMemo(() => weekDaysFor({ year, week, shifts: shiftMins, holidays }), [year, week, shiftMins, holidays])
  const weekDates = useMemo(() => days.map((x) => x.date), [days])
  const dayLabel = useCallback((i) => (i < 5 ? fmtDay(weekDates[i]) : 'next week'), [weekDates])
  const doneByOrderStep = useMemo(() => doneByOrderStepFrom(schedule), [schedule])

  // ---------- trial state (per week, localStorage) ----------
  const trial = useMemo(() => trialsByWeek[weekKey] ?? normaliseTrial(readLS(TRIAL_KEY(weekKey))), [trialsByWeek, weekKey])
  const undoStack = undoByWeek[weekKey] || []

  // ---------- work carried in from earlier weeks ----------
  // Plan the weeks before this one (each with its own trial from localStorage)
  // so Friday's leftovers start next Monday. Recomputed whenever the week
  // changes, so a change made in last week's trial shows up on return.
  const carry = useMemo(() => planWeekChain({
    orders: enrichedOrders, tracksByOrderId, year, week, compare: comparePriority,
    productByCode, partsByProduct, stepsByPart, machineByName, doneByOrderStep,
    opsByMachine, machineOrder, travel: INTER_STEP_TRAVEL_MIN, shifts: shiftMins, holidays,
    trialFor: (y, w) => readLS(TRIAL_KEY(weekKeyOf({ year: y, week: w }))),
    includeTarget: false,
  }).carry, [enrichedOrders, tracksByOrderId, year, week, productByCode, partsByProduct, stepsByPart, machineByName,
    doneByOrderStep, opsByMachine, machineOrder, shiftMins, holidays])
  // Last work day of the previous week / first work day of the next week
  // (where the edge markers jump to across the week boundary).
  const prevLastDay = useMemo(() => {
    const pd = weekDaysFor({ ...addWeeks({ year, week }, -1), shifts: shiftMins, holidays })
    let i = 4
    while (i > 0 && pd[i].holiday) i--
    return i
  }, [year, week, shiftMins, holidays])
  const nextFirstDay = useMemo(() => {
    const nd = weekDaysFor({ ...addWeeks({ year, week }, 1), shifts: shiftMins, holidays })
    let i = 0
    while (i < 4 && nd[i].holiday) i++
    return i
  }, [year, week, shiftMins, holidays])

  // ---------- the plan: board → jobs → week (one pure pipeline) ----------
  const planFor = useCallback((st) => planTrial({
    orders: enrichedOrders, tracksByOrderId, year, week, compare: comparePriority, trial: st,
    productByCode, partsByProduct, stepsByPart, machineByName, doneByOrderStep,
    days, opsByMachine, machineOrder, travel: INTER_STEP_TRAVEL_MIN, carry,
  }), [enrichedOrders, tracksByOrderId, year, week, productByCode, partsByProduct, stepsByPart, machineByName,
    doneByOrderStep, days, opsByMachine, machineOrder, carry])
  const { board, jobs, routes, plan } = useMemo(() => planFor(trial), [planFor, trial])
  // `info` is the single source of truth for per-order derived fields
  // (suggested day, ship date, colour, rank) — week and day views both read it.
  const { info, relevant, unplanned, weekCounts } = board
  const orderById = useMemo(() => new Map(board.open.map((o) => [o.id, o])), [board.open])
  const effDay = useCallback((oid) => effDayOf(trial, info, oid), [trial, info])
  const colorOf = useCallback((oid) => info.get(oid)?.color || 'var(--pl-ink-3)', [info])
  // Week-view columns: "From last week" (only cards not moved to a day),
  // "Next week" (spill out of Friday) and the orders pulled into each day's overtime.
  const prevCol = useMemo(() => prevWeekColumn({ board, plan, jobs }, trial), [board, plan, jobs, trial])
  const nextCol = useMemo(() => nextWeekColumn({ plan, jobs }, trial), [plan, jobs, trial])
  const pulledDays = useMemo(() => pulledByDay({ plan, jobs }, trial), [plan, jobs, trial])
  const pullDays = useCallback((oid) => pullDaysFor({ plan, jobs }, oid), [plan, jobs])
  // The same week without any pulls: where pulled work would have gone.
  const basePlan = useMemo(() => (Object.keys(trial.pullOT).length ? planFor({ ...trial, pullOT: {} }).plan : plan), [trial, planFor, plan])

  // ---------- changes, undo, toasts ----------
  const showToast = useCallback((msg, withUndo = true) => {
    clearTimeout(toastTimer.current)
    setToast({ msg, withUndo })
    toastTimer.current = setTimeout(() => setToast(null), 5000)
  }, [])

  const commit = useCallback((fn, msg) => {
    const next = JSON.parse(JSON.stringify(trial))
    const replaced = fn(next)
    const after = normaliseTrial(replaced || next)
    const was = spillCount(plan)
    const now = spillCount(planFor(after).plan)
    setTrialsByWeek((prev) => ({ ...prev, [weekKey]: after }))
    setUndoByWeek((prev) => ({ ...prev, [weekKey]: [...(prev[weekKey] || []), trial].slice(-50) }))
    writeLS(TRIAL_KEY(weekKey), after)
    let extra = ''
    if (now > was) extra = ` ${now - was} more job${now - was === 1 ? '' : 's'} move to the next day.`
    else if (now < was) extra = ` ${was - now} fewer job${was - now === 1 ? '' : 's'} spill over.`
    if (msg) showToast(msg + extra)
  }, [trial, plan, planFor, weekKey, showToast])

  const undo = useCallback(() => {
    const stack = undoByWeek[weekKey] || []
    if (!stack.length) return
    const prevState = stack[stack.length - 1]
    setUndoByWeek((p) => ({ ...p, [weekKey]: stack.slice(0, -1) }))
    setTrialsByWeek((p) => ({ ...p, [weekKey]: prevState }))
    writeLS(TRIAL_KEY(weekKey), prevState)
    showToast('Undone', false)
  }, [undoByWeek, weekKey, showToast])

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) {
        const tag = e.target?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA') return
        e.preventDefault()
        undo()
      }
      if (e.key === 'Escape') { setSelJob(null); setSelOrder(null) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo])

  // ---------- labels ----------
  const productName = useCallback((oid) => {
    const o = orderById.get(oid)
    return o ? (o.product_name || o.product_code) : oid
  }, [orderById])
  const orderName = useCallback((oid) => {
    const o = orderById.get(oid)
    return o ? `${o.product_name || o.product_code} ×${o.qty}` : oid
  }, [orderById])
  const jobName = useCallback((id) => {
    const j = jobs[id]
    return j ? `${j.part} · ${productName(j.order)}` : id
  }, [jobs, productName])

  const orderStatus = useCallback((oid) => {
    const route = routes[oid]
    if (route && route.status === 'noRouting') return { cls: '', text: 'No routing' }
    if (route && route.status === 'noProduct') return { cls: '', text: 'No routing (unknown product)' }
    if (route && route.status === 'done') return { cls: 'good', text: 'Production done' }
    const f = plan.finish[oid]
    const inf = info.get(oid)
    const so = inf?.shipOffset
    if (inf?.carried && effDay(oid) == null) {
      // Started in an earlier week; only its leftovers run this week.
      if (f == null || f < 0) return { cls: 'warn', text: 'From last week · not running' }
      if (f >= 5) {
        if (so != null && so <= 7) return { cls: 'bad', text: 'Late · runs into next week' }
        return { cls: 'warn', text: 'From last week · runs into next week' }
      }
      if (so != null && f >= so) return { cls: 'bad', text: `Late · done ${DAY_SHORT[f]}, ships ${inf.shipDate ? fmtDay(inf.shipDate) : '?'}` }
      return { cls: 'warn', text: `From last week · done ${DAY_SHORT[f]}` }
    }
    if (f == null || f < 0) return { cls: '', text: 'Not running' }
    if (f >= 5) {
      if (so != null && so <= 7) return { cls: 'bad', text: 'Late · runs into next week' }
      return { cls: 'warn', text: 'Runs into next week' }
    }
    if (so != null && f >= so) return { cls: 'bad', text: `Late · done ${DAY_SHORT[f]}, ships ${inf.shipDate ? DOW_SHORT[inf.shipDate.getDay()] : '?'}` }
    if (f > effDay(oid)) return { cls: 'warn', text: `Runs until ${DAY_SHORT[f]}` }
    return { cls: 'good', text: 'On time' }
  }, [routes, plan, info, effDay])

  // ---------- actions ----------
  const moveOrder = useCallback((oid, d) => {
    const sugg = info.get(oid)?.suggested ?? null
    if (d === 'tray') {
      if (trial.pins[oid] == null || sugg != null) return
      commit((s) => { delete s.pins[oid] }, `${orderName(oid)} is back in "Not planned yet".`)
      return
    }
    if (effDay(oid) === d) return
    commit((s) => { if (sugg === d) delete s.pins[oid]; else s.pins[oid] = d },
      `${orderName(oid)} now starts ${DAY_SHORT[d]}.`)
  }, [trial, info, effDay, commit, orderName])

  const resetPin = useCallback((oid) => {
    const sugg = info.get(oid)?.suggested
    commit((s) => { delete s.pins[oid] }, sugg != null ? `${orderName(oid)} is back on its suggested day.` : `${orderName(oid)} is back in "Not planned yet".`)
  }, [commit, info, orderName])

  // Move the whole order to another start day; the day view follows it.
  const pickStartDay = useCallback((oid, nd) => {
    setDayIdx(nd)
    moveOrder(oid, nd)
  }, [moveOrder])

  // Put a job in a machine's queue for the day, before `beforeId` (null = after
  // the last job that fits). `to` may be another machine that can do the step.
  const placeJob = useCallback((id, beforeId, to) => {
    const d = dayIdx
    const r = plan.days[d]
    const j = jobs[id]
    if (!r || !j) return
    const from = r.where[id] || machineOf(trial, j)
    to = to || from
    if (!j.alts.includes(to) || isDown(trial, d, to)) return
    const q = (r.queue[to] || []).filter((x) => x !== id)
    let at = beforeId ? q.indexOf(beforeId) : q.findIndex((x) => !r.placed[x])
    if (at < 0) at = q.length
    q.splice(at, 0, id)
    if (to === from && q.join() === (r.queue[from] || []).join()) return
    const msg = to !== from ? `${jobName(id)} moved to ${to}.`
      : beforeId ? `${jobName(id)} moved ahead of ${jobName(beforeId)}.` : `${jobName(id)} moved to the end.`
    commit((s) => {
      s.queues[d] = { ...(s.queues[d] || {}), [to]: q }
      if (to !== from) { if (to === j.machine) delete s.assign[id]; else s.assign[id] = to }
    }, msg)
  }, [dayIdx, plan, jobs, trial, jobName, commit])

  const toggleDown = useCallback((m) => {
    const k = `${dayIdx}:${m}`
    const down = !trial.down[k]
    commit((s) => { if (down) s.down[k] = true; else delete s.down[k] },
      down ? `${m} is down on ${DAY_SHORT[dayIdx]}. Its work moved where it could.` : `${m} is back in action.`)
  }, [dayIdx, trial, commit])

  // ---- leftovers that wait for a later day
  // Last week's leftovers of an order start on day `d` (default Monday).
  const carryDayOf = useCallback((oid) => {
    const p = trial.carryPins?.[oid]
    return p != null ? p : 0
  }, [trial])
  const moveCarry = useCallback((oid, d) => {
    if (d === 'tray' || d == null || carryDayOf(oid) === d) return
    commit((s) => { if (d === 0) delete s.carryPins[oid]; else s.carryPins[oid] = d },
      d === 0 ? `${orderName(oid)}: leftover work from last week starts Monday again.`
        : `${orderName(oid)}: leftover work from last week waits and starts ${DAY_SHORT[d]}.`)
  }, [carryDayOf, commit, orderName])
  // Leftovers carried out of day `from` wait until `until` (from + 1 = no hold).
  const setHold = useCallback((oid, from, until) => {
    const cur = trial.holdCarry?.[oid]?.[from]
    const off = until == null || until <= from + 1
    if ((off && cur == null) || cur === until) return
    commit((s) => {
      const h = { ...(s.holdCarry[oid] || {}) }
      if (off) delete h[from]; else h[from] = until
      if (Object.keys(h).length) s.holdCarry[oid] = h; else delete s.holdCarry[oid]
    }, off ? `${orderName(oid)}: leftovers continue ${DAY_SHORT[from + 1] || 'next day'} again.`
      : `${orderName(oid)}: leftovers from ${DAY_SHORT[from]} held until ${DAY_SHORT[until]}.`)
  }, [trial, commit, orderName])

  // ---- overtime (minutes after the normal shift end)
  // `min` = minutes, or 'auto' = drop the machine's own choice (automatic
  // overtime for pulled work, else the day's value). On a day with pulled work
  // a machine's own choice is always stored, so an explicit "none" sticks.
  const setOvertime = useCallback((m, min) => {
    const d = dayIdx
    const k = `${d}:${m}`
    const own = hasOwnOvertime(trial, d, m)
    const pull = dayHasPull(trial, d)
    if (min === 'auto') {
      if (!own) return
      commit((s) => { delete s.overtime[k] }, `${m}: overtime on ${DAY_SHORT[d]} is automatic again.`)
      return
    }
    const was = plan.days[d]?.ot?.[m] ?? overtimeFor(trial, d, m)
    if ((own || !pull) && overtimeFor(trial, d, m) === min) return
    const dayDef = Math.max(0, Number(trial.overtimeDay[d]) || 0)
    commit((s) => { if (!pull && min === dayDef) delete s.overtime[k]; else s.overtime[k] = min },
      min ? `${m}: ${otLong(min)} overtime on ${DAY_SHORT[d]}${min !== was ? ` (${min - was >= 0 ? '+' : '−'}${fmtDur(Math.abs(min - was))} capacity)` : ''}.`
        : `${m}: no overtime on ${DAY_SHORT[d]}${was ? ` (−${fmtDur(was)} capacity)` : ''}.`)
  }, [dayIdx, trial, plan, commit])

  // ---- pull an order's leftover work into a day's overtime (null = undo the pull)
  const pullOver = useCallback((oid, d) => {
    const cur = trial.pullOT[oid]
    if (d == null) {
      if (cur == null) return
      commit((s) => { delete s.pullOT[oid] }, `${orderName(oid)}: leftover work is no longer done in ${DAY_SHORT[cur]} overtime.`)
      return
    }
    if (cur === d) return
    if (days[d]?.holiday) { showToast(`${DAY_SHORT[d]} is a public holiday (${days[d].holiday}); pick another day.`, false); return }
    const after = normaliseTrial({ ...trial, pullOT: { ...trial.pullOT, [oid]: d } })
    const r = planFor(after).plan.days[d]
    const mine = (id) => jobs[id]?.order === oid
    const n = [...r.pulled].filter(mine).length
    const left = [...r.pullLeft].filter(mine).length
    if (!n && !left) {
      // Dropped on a day before the order starts: start the whole order that
      // day instead, in normal hours, using the free time there.
      const start = effDay(oid)
      if (start != null && d < start) {
        const sugg = info.get(oid)?.suggested ?? null
        commit((s) => { if (sugg === d) delete s.pins[oid]; else s.pins[oid] = d; delete s.pullOT[oid] },
          `${orderName(oid)} now starts ${DAY_SHORT[d]} instead of ${DAY_SHORT[start]}, in normal hours.`)
        return
      }
      showToast(`${orderName(oid)} has no leftover work on ${DAY_SHORT[d]}.`, false)
      return
    }
    const autoMs = Object.keys(r.autoOt || {})
    const autoMin = autoMs.reduce((s, m) => s + r.autoOt[m], 0)
    commit((s) => { s.pullOT[oid] = d },
      `${orderName(oid)}: ${plural(n, 'job')} pulled into ${DAY_SHORT[d]} overtime`
      + (left ? ` · ${left} didn't fit in overtime` : '')
      + (autoMs.length ? ` · auto overtime ${plural(autoMs.length, 'machine')}, ${hrs(autoMin)}.` : '.'))
  }, [trial, days, planFor, jobs, commit, orderName, showToast, effDay, info])
  const setOvertimeDay = useCallback((min) => {
    const d = dayIdx
    const r = plan.days[d]
    const ms = r?.mids || []
    const gain = ms.reduce((s, m) => {
      const own = Object.prototype.hasOwnProperty.call(trial.overtime, `${d}:${m}`)
      return own || isDown(trial, d, m) ? s : s + (min - overtimeFor(trial, d, m))
    }, 0)
    commit((s) => { if (min) s.overtimeDay[d] = min; else delete s.overtimeDay[d] },
      `${min ? `${otLong(min)} overtime for all machines` : 'No overtime'} on ${DAY_SHORT[d]}`
      + (gain ? ` (${gain > 0 ? '+' : '−'}${hrs(Math.abs(gain))} capacity on ${ms.length} machines).` : '.'))
  }, [dayIdx, plan, trial, commit])

  const setDayOp = useCallback((m, name) => {
    commit((s) => { s.dayOps[`${dayIdx}:${m}`] = name }, `${name} runs ${m} on ${DAY_SHORT[dayIdx]}.`)
  }, [dayIdx, commit])
  const setJobOp = useCallback((id, name) => {
    commit((s) => { if (name) s.jobOps[id] = name; else delete s.jobOps[id] }, name ? `${name} does ${jobs[id].part}.` : 'Job operator reset.')
  }, [commit, jobs])

  const nudge = useCallback((dir) => {
    const r = plan.days[dayIdx]
    const id = selJob
    if (!r || !id || !r.where[id] || !r.queue[r.where[id]]) return
    const placedQ = r.queue[r.where[id]].filter((x) => r.placed[x])
    const i = placedQ.indexOf(id)
    if (dir < 0 && i > 0) placeJob(id, placedQ[i - 1])
    if (dir > 0 && i >= 0 && i < placedQ.length - 1) placeJob(id, placedQ[i + 2] || null)
  }, [plan, dayIdx, selJob, placeJob])

  const clearWeek = useCallback(() => {
    setConfirmClear(false)
    commit(() => normaliseTrial(EMPTY_TRIAL), `Your trial changes for week ${week} are cleared.`)
  }, [commit, week])

  const goWeek = useCallback((next) => {
    setYw(next)
    setSelJob(null)
    setSelOrder(null)
    setConfirmClear(false)
  }, [])

  const openDay = useCallback((d, oid = null) => {
    setView('day'); setDayIdx(d); setSelOrder(oid); setSelJob(null)
  }, [])

  // Follow work across the week boundary: open another ISO week's day view
  // with the job (or order) selected. Job ids are the same in every week.
  const jumpWeek = useCallback((delta, d, id = null, oid = null) => {
    setYw((cur) => addWeeks(cur, delta))
    setView('day')
    setDayIdx(d)
    setSelJob(id)
    setSelOrder(oid ?? (id ? jobs[id]?.order ?? null : null))
    setConfirmClear(false)
  }, [jobs])

  // ---------- operators dialog ----------
  const openOps = () => setOpsDraft(Object.fromEntries(machineList.map((m) => [m.name, (opsByMachine[m.name] || []).join(', ')])))
  const saveOps = () => {
    const out = {}
    for (const [m, txt] of Object.entries(opsDraft || {})) out[m] = String(txt).split(',').map((s) => s.trim()).filter(Boolean)
    writeLS(OPS_KEY, out)
    setOpsStore(out)
    setOpsDraft(null)
    showToast('Operators saved on this device.', false)
  }

  // ---------- card drag (mouse, pen, touch) ----------
  const actionsRef = useRef({})
  useEffect(() => {
    actionsRef.current = { moveOrder, openDay, effDay, moveCarry, carryDayOf, pullOver, pullDays }
  }, [moveOrder, openDay, effDay, moveCarry, carryDayOf, pullOver, pullDays])

  // kind 'order' moves the order's start day (or back to the tray); kind
  // 'carry' moves the day its leftovers from last week start ('prev' = the
  // "From last week" column = Monday again); kind 'pull' pulls the order's
  // leftover work into a day's overtime ('next' = the "Next week" column =
  // no longer pulled). `onTap` replaces the default click (open the day).
  // Any work day accepts a pulled order: pullOver decides between starting it
  // earlier (day before it starts) and overtime (a day it runs).
  const dropOk = (kind, t) => {
    if (t == null) return false
    if (t === 'tray') return kind === 'order'
    if (t === 'prev') return kind === 'carry'
    if (t === 'next') return kind === 'pull'
    return true
  }
  const onCardPointerDown = (e, oid, kind = 'order', onTap = null) => {
    if (e.button !== 0 || e.target.closest('button, select, input')) return
    const el = e.currentTarget
    const drag = { x0: e.clientX, y0: e.clientY, moved: false, target: null }
    try { el.setPointerCapture(e.pointerId) } catch { /* old browsers */ }
    const move = (ev) => {
      const dx = ev.clientX - drag.x0, dy = ev.clientY - drag.y0
      if (!drag.moved && Math.hypot(dx, dy) < 5) return
      if (!drag.moved) {
        drag.moved = true
        const rc = el.getBoundingClientRect()
        drag.ghost = el.cloneNode(true)
        drag.ghost.classList.add('pl-drag-ghost')
        Object.assign(drag.ghost.style, { width: `${rc.width}px`, left: `${rc.left}px`, top: `${rc.top}px` })
        el.closest('.pl-root')?.appendChild(drag.ghost)
        el.classList.add('src')
      }
      drag.ghost.style.transform = `translate(${dx}px, ${dy}px) rotate(1.5deg)`
      let col = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-pl-drop]')
      if (col && !dropOk(kind, col.dataset.plDrop)) col = null
      document.querySelectorAll('.pl-drop-on').forEach((c) => c !== col && c.classList.remove('pl-drop-on'))
      col?.classList.add('pl-drop-on')
      drag.target = col ? col.dataset.plDrop : null
    }
    const end = (ev) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      drag.ghost?.remove()
      el.classList.remove('src')
      document.querySelectorAll('.pl-drop-on').forEach((c) => c.classList.remove('pl-drop-on'))
      const A = actionsRef.current
      if (ev.type === 'pointercancel') return
      if (!drag.moved) {
        if (onTap) { onTap(); return }
        const d = kind === 'carry' ? A.carryDayOf(oid) : A.effDay(oid)
        if (d != null) A.openDay(d, oid)
        return
      }
      if (drag.target == null) return
      if (kind === 'carry') { A.moveCarry(oid, drag.target === 'prev' ? 0 : Number(drag.target)); return }
      if (kind === 'pull') { A.pullOver(oid, drag.target === 'next' ? null : Number(drag.target)); return }
      A.moveOrder(oid, drag.target === 'tray' ? 'tray' : Number(drag.target))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  // ---------- render ----------
  const surrounding = useMemo(() => [-3, -2, -1, 1, 2, 3, 4].map((k) => {
    const w = addWeeks(yw, k)
    return { ...w, k, count: weekCounts.get(w.week) || 0 }
  }), [yw, weekCounts])
  const weekRangeLabel = `Week ${week} · ${fmtDay(weekDates[0])} – ${fmtDay(weekDates[4])} ${weekDates[4].getFullYear()}`
  const isThisWeek = weekKey === weekKeyOf(isoYearWeek(today))
  const changedCount = Object.keys(trial.pins).length + Object.keys(trial.assign).length + Object.keys(trial.down).length +
    Object.values(trial.queues).reduce((s, q) => s + Object.keys(q || {}).length, 0) + Object.keys(trial.dayOps).length + Object.keys(trial.jobOps).length +
    Object.keys(trial.carryPins).length + Object.keys(trial.holdCarry).length + Object.keys(trial.overtime).length + Object.keys(trial.overtimeDay).length +
    Object.keys(trial.pullOT).length

  return (
    <>
      <style>{styles}</style>
      <div className="app">
        <Sidebar />
        <main className="main pl-root">
          <div className="topbar">
            <div>
              <h1>Steel Week Planner <span className="pl-trial-tag">trial</span></h1>
              <div className="sub num">{weekRangeLabel}</div>
            </div>
            <div className="topbar-actions">
              <div className="pl-seg" role="group" aria-label="View">
                <button type="button" aria-pressed={view === 'week'} onClick={() => setView('week')}>Week</button>
                <button type="button" aria-pressed={view === 'day'} onClick={() => setView('day')}>Day</button>
              </div>
              <button type="button" className="ibtn" onClick={openOps}><Users size={13} strokeWidth={2} className="ic" /> Operators</button>
              <button type="button" className="ibtn" onClick={undo} disabled={!undoStack.length} title="Undo (Ctrl+Z)">
                <Undo2 size={13} strokeWidth={2} className="ic" /> Undo
              </button>
              <TopbarActions />
            </div>
          </div>

          <div className="pl-banner" role="note">
            <FlaskConical size={16} strokeWidth={2} />
            <span>Trial — not saved. Your changes are only kept on this device and never touch the factory schedule.</span>
            <span className="grow" />
            {confirmClear ? (
              <span className="pl-confirm">
                Clear all your trial changes for week {week}?
                <button type="button" className="ibtn danger" onClick={clearWeek}>Clear</button>
                <button type="button" className="ibtn" onClick={() => setConfirmClear(false)}>Keep</button>
              </span>
            ) : (
              <button type="button" className="ibtn" onClick={() => setConfirmClear(true)} disabled={changedCount === 0}>
                <RotateCcw size={13} strokeWidth={2} className="ic" /> Clear my trial changes
              </button>
            )}
          </div>

          <div className="pl-weekbar">
            <div className="day-strip">
              <button type="button" className="nav" aria-label="Previous week" onClick={() => goWeek(addWeeks(yw, -1))}><ChevronLeft size={16} /></button>
              <div className="pl-weeklabel"><CalendarRange size={14} strokeWidth={2} /> Week {week}</div>
              <button type="button" className="nav" aria-label="Next week" onClick={() => goWeek(addWeeks(yw, 1))}><ChevronRight size={16} /></button>
              {!isThisWeek && <button type="button" className="ibtn" onClick={() => goWeek(isoYearWeek(today))}>This week</button>}
            </div>
            <div className="pl-weekcounts" aria-label="Orders in nearby weeks">
              {surrounding.map((w) => (
                <button type="button" key={w.k} className={`pl-wc ${w.count ? 'has' : ''}`} onClick={() => goWeek({ year: w.year, week: w.week })}
                  title={`${w.count} order${w.count === 1 ? '' : 's'} planned to start in week ${w.week}`}>
                  Wk {w.week} <b>{w.count}</b>
                </button>
              ))}
            </div>
          </div>

          {view === 'week' ? (
            <WeekBoard
              {...{ plan, days, weekDates, relevant, unplanned, trial, info, effDay, orderStatus, colorOf,
                routes, jobs, orderName, productName, dayLabel, onCardPointerDown, openDay, resetPin, moveOrder, machineOrder,
                carriedOrders: board.carriedOrders, prevWeek: addWeeks(yw, -1).week, nextFirstDay, jumpWeek, carryDayOf, moveCarry,
                prevCol, nextCol, pulledDays, pullDays, pullOver, basePlan }}
            />
          ) : (
            <DayBoard
              {...{ plan, days, dayIdx, setDayIdx, weekDates, trial, jobs, routes, orderById, info, colorOf, opsByMachine, allOperators,
                selOrder, selJob, setSelOrder, setSelJob, jobName, productName, orderStatus, dayLabel, effDay, pickStartDay,
                toggleDown, setDayOp, setJobOp, placeJob, nudge, setView, prevLastDay, nextFirstDay, jumpWeek,
                carryDayOf, moveCarry, setHold, setOvertime, setOvertimeDay, pullDays, pullOver }}
            />
          )}

          {toast && (
            <div className="pl-toast" role="status">
              <span>{toast.msg}</span>
              {toast.withUndo && <button type="button" onClick={() => { setToast(null); undo() }}>Undo</button>}
            </div>
          )}

          {opsDraft && (
            <div className="pl-modal-back" onClick={() => setOpsDraft(null)}>
              <div className="pl-modal" role="dialog" aria-modal="true" aria-label="Operators" onClick={(e) => e.stopPropagation()}>
                <div className="pl-modal-head">
                  <div>
                    <h2>Operators</h2>
                    <div className="sub">Trial only — kept on this device. Separate names with commas; the first name is the machine&apos;s regular operator.</div>
                  </div>
                  <button type="button" className="pl-x" aria-label="Close" onClick={() => setOpsDraft(null)}><X size={16} /></button>
                </div>
                <div className="pl-ops-list">
                  {machineList.map((m) => (
                    <label key={m.id} className="pl-ops-row">
                      <span>{m.name}</span>
                      <input type="text" value={opsDraft[m.name] ?? ''} placeholder="No operator set"
                        onChange={(e) => setOpsDraft((p) => ({ ...p, [m.name]: e.target.value }))} />
                    </label>
                  ))}
                </div>
                <div className="pl-modal-foot">
                  <button type="button" className="ibtn" onClick={() => setOpsDraft(null)}>Cancel</button>
                  <button type="button" className="ibtn primary" onClick={saveOps}>Save</button>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </>
  )
}

// ============================================================ week board

function WeekBoard({
  plan, days, weekDates, relevant, unplanned, trial, info, effDay, orderStatus, colorOf,
  routes, jobs, orderName, productName, onCardPointerDown, openDay, resetPin, moveOrder, machineOrder,
  carriedOrders = [], prevWeek, nextFirstDay, jumpWeek, carryDayOf, moveCarry,
  prevCol, nextCol, pulledDays, pullDays, pullOver, basePlan,
}) {
  const byDay = [[], [], [], [], []]
  const cin = plan.carryIn || []
  const finishTxt = (oid) => {
    const f = plan.finish[oid]
    if (f == null || f < 0) return 'not running this week'
    return f >= 5 ? 'runs into next week' : `done ${DAY_SHORT[f]}`
  }
  for (const o of relevant) {
    const d = effDay(o.id)
    if (d != null && byDay[d]) byDay[d].push(o)
  }
  for (const list of byDay) list.sort((a, b) => (info.get(a.id)?.rank ?? 0) - (info.get(b.id)?.rank ?? 0))
  const nw = plan.nextWeek
  const trayOrders = unplanned.filter((o) => trial.pins[o.id] == null)

  const onCardKey = (e, oid) => {
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      const d = (effDay(oid) ?? 0) + (e.key === 'ArrowLeft' ? -1 : 1)
      if (d >= 0 && d <= 4) {
        moveOrder(oid, d)
        const el = e.currentTarget
        requestAnimationFrame(() => el.closest('.pl-week')?.querySelector(`[data-order="${CSS.escape(oid)}"]`)?.focus())
      }
    } else if (e.key === 'Enter') {
      const d = effDay(oid)
      if (d != null) openDay(d, oid)
    }
  }

  // Last week's leftovers of an order: a dashed card that can be dragged onto
  // a day (that's when they start, still first thing that morning).
  const onCarryKey = (e, oid) => {
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      const d = carryDayOf(oid) + (e.key === 'ArrowLeft' ? -1 : 1)
      if (d >= 0 && d <= 4) moveCarry(oid, d)
    } else if (e.key === 'Enter') openDay(carryDayOf(oid), oid)
  }
  // A card moved onto a day lives only in that day's column; Reset (or
  // dragging it back onto the "From last week" column / Monday) undoes it.
  const carryCard = (oid, where) => {
    const n = cin.filter((id) => jobs[id]?.order === oid).length
    const cd = carryDayOf(oid)
    const st = orderStatus(oid)
    return (
      <div key={`c-${where}-${oid}`} className={`pl-card carry${where === 'day' ? ' here' : ''}`} tabIndex={0} style={{ '--c': colorOf(oid) }}
        aria-label={`${orderName(oid)}, leftover work from last week, starts ${DAY_SHORT[cd]}. Drag to another day.`}
        title={where === 'day' ? 'Drag to another day, or back onto "From last week" to start it Monday again' : 'Drag onto a day to start this leftover work that day'}
        onPointerDown={(e) => onCardPointerDown(e, oid, 'carry')} onKeyDown={(e) => onCarryKey(e, oid)}>
        <div className="p"><span>{orderName(oid)}</span></div>
        <div className="c num">{plural(n, 'job')} · {finishTxt(oid)}</div>
        <div className="row">
          {where === 'day'
            ? <span className="pl-chip pin">From last week · moved to {DAY_SHORT[cd]}</span>
            : <span className="pl-chip">Starts Mon</span>}
          {where !== 'day' && st.cls === 'bad' && <span className="pl-chip bad">{st.text}</span>}
          {cd > 0 && <button type="button" className="pl-linkbtn" onClick={() => moveCarry(oid, 0)}>Reset</button>}
        </div>
      </div>
    )
  }

  // ---- leftover work pulled into a day's overtime
  // Where the work would have gone without the pull (for the card's label).
  const pulledFrom = (oid, d) => {
    const f = basePlan?.finish?.[oid]
    if (f == null || f >= 5) return 'next week'
    return f > d + 1 ? `${DAY_SHORT[d + 1]}–${DAY_SHORT[f]}` : DAY_SHORT[Math.min(4, d + 1)]
  }
  const stepPull = (oid, cur, dir) => {
    if (dir > 0 && cur == null) return
    const allowed = pullDays(oid)
    const t = dir < 0 ? allowed.filter((x) => x < (cur ?? 5)).pop() : allowed.find((x) => x > cur)
    if (t != null) pullOver(oid, t)
    else if (dir > 0 && cur != null) pullOver(oid, null)   // past Friday = back to next week
  }
  const onPullKey = (e, oid, cur, onEnter) => {
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      stepPull(oid, cur, e.key === 'ArrowLeft' ? -1 : 1)
    } else if (e.key === 'Enter') onEnter()
  }
  const pullCard = (x, d) => {
    const n = x.ids.length, left = x.left.length
    return (
      <div key={`p-${x.oid}`} className="pl-card pull" tabIndex={0} style={{ '--c': colorOf(x.oid) }}
        aria-label={`${orderName(x.oid)}: leftover work done in ${DAY_SHORT[d]} overtime. Drag to another day, or back to next week.`}
        title='Drag to another day, or back onto "Next week" to undo'
        onPointerDown={(e) => onCardPointerDown(e, x.oid, 'pull', () => openDay(d, x.oid))}
        onKeyDown={(e) => onPullKey(e, x.oid, d, () => openDay(d, x.oid))}>
        <div className="p"><span>{orderName(x.oid)}</span></div>
        <div className="c num">{n ? `${plural(n, 'job')} in overtime · ${fmtDur(x.workMin)}` : 'Nothing fits in overtime'}</div>
        <div className="row">
          <span className="pl-chip ot">Overtime · pulled from {pulledFrom(x.oid, d)}</span>
          {left > 0 && <span className="pl-chip bad" title="Still carries on after the overtime">{left} didn&apos;t fit in overtime</span>}
          <button type="button" className="pl-linkbtn" onClick={() => pullOver(x.oid, null)}>Reset</button>
        </div>
      </div>
    )
  }

  const card = (o) => {
    const st = orderStatus(o.id)
    const inf = info.get(o.id)
    const sugg = inf?.suggested ?? null
    const pinned = trial.pins[o.id] != null && trial.pins[o.id] !== sugg
    const route = routes[o.id]
    const nJobs = route ? route.parts.reduce((s, p) => s + p.steps.filter((x) => x.job).length, 0) : 0
    return (
      <div key={o.id} className="pl-card" tabIndex={0} data-order={o.id} style={{ '--c': colorOf(o.id) }}
        aria-label={`${productName(o.id)} ${o.qty}, drag to another day`}
        onPointerDown={(e) => onCardPointerDown(e, o.id)} onKeyDown={(e) => onCardKey(e, o.id)}>
        <div className="p"><span>{productName(o.id)}</span><span className="q num">×{o.qty}</span></div>
        <div className="c">{o.customer_name || o.customer_code || '—'} · {o.kwitasie_nr}{nJobs ? ` · ${nJobs} jobs` : ''}</div>
        <div className="row">
          {inf?.shipDate ? <span className="pl-chip num">Ships {fmtDay(inf.shipDate)}</span> : <span className="pl-chip">No ship date</span>}
          <span className={`pl-chip ${st.cls}`}>{st.text}</span>
        </div>
        {pinned && (
          <div className="row">
            <span className="pl-chip pin">Moved by you{sugg != null ? ` · suggested ${DAY_SHORT[sugg]}` : ''}</span>
            <button type="button" className="pl-linkbtn" onClick={() => resetPin(o.id)}>Reset</button>
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <p className="pl-hint">Each order sits on the day it starts. The app suggests a day from the factory schedule; drag a card to another day to plan it yourself. Click a day to see every machine, operator and part for that day.</p>
      <div className="pl-scroll-x">
        <div className={`pl-week${prevCol.orders.length ? ' has-prev' : ''}`}>
          {prevCol.orders.length > 0 && (
            <section className="pl-daycol prevweek" aria-label="Work carried in from last week" data-pl-drop="prev">
              <div className="pl-dayhead static">
                <div className="t"><b>From last week</b>{prevWeek != null && <span className="d num">Wk {prevWeek}</span>}</div>
                <div className="meta"><span>{plural(prevCol.ids.length, 'job')} carried in</span></div>
                <div className="meta"><span>Drag a card onto a day to start it later</span></div>
              </div>
              {prevCol.orders.map((oid) => carryCard(oid, 'col'))}
            </section>
          )}
          {weekDates.map((dt, d) => {
            const r = plan.days[d]
            const peak = dayPeak(r)
            const ghosts = relevant.filter((o) => trial.pins[o.id] != null && trial.pins[o.id] !== d && info.get(o.id)?.suggested === d)
            const downs = Object.keys(trial.down).filter((k) => k.startsWith(`${d}:`)).map((k) => k.slice(String(d).length + 1))
            downs.sort((a, b) => machineOrder.indexOf(a) - machineOrder.indexOf(b))
            // Last week's leftovers that start today (Monday, or the day they were moved to).
            const cinHere = cin.filter((id) => r.carriedIn?.has(id) && (d === 0 || r.releasedFrom?.[id] === -1)).length
            const movedHere = d > 0 ? carriedOrders.filter((oid) => carryDayOf(oid) === d) : []
            const otMs = (r.mids || []).filter((m) => r.ot?.[m] > 0)
            const otMin = otMs.reduce((s, m) => s + r.ot[m], 0)
            const autoMs = otMs.filter((m) => r.autoOt?.[m])
            const autoMin = autoMs.reduce((s, m) => s + r.autoOt[m], 0)
            const otNote = !autoMs.length ? '' : autoMs.length === otMs.length ? ' (auto)' : ` (${hrs(autoMin)} auto)`
            const nHeld = Object.keys(r.holdOut || {}).length
            return (
              <section key={d} className={`pl-daycol ${days[d].holiday ? 'holiday' : ''}`} data-pl-drop={d}>
                <div className="pl-dayhead" role="button" tabIndex={0} onClick={() => openDay(d)} onKeyDown={(e) => e.key === 'Enter' && openDay(d)} title={`Open ${DAY_SHORT[d]} on the day board`}>
                  <div className="t"><b>{DAY_SHORT[d]}</b><span className="d num">{dt.getDate()} {MONTHS[dt.getMonth()]}</span></div>
                  {days[d].holiday ? (
                    <span className="pl-chip bad">{days[d].holiday} — no work</span>
                  ) : (
                    <span className="pl-load" title="Busiest machine"><i className={loadClass(peak)} style={{ width: `${Math.min(100, peak * 100).toFixed(0)}%` }} /></span>
                  )}
                  <div className="meta num">
                    <span>{days[d].holiday ? '' : `Busiest machine ${pctTxt(peak)}`}</span>
                    <span>{r.carry.length ? `${r.carry.length} jobs move on${nHeld ? ` (${nHeld} held)` : ''}` : ''}</span>
                  </div>
                  {cinHere > 0 && (
                    <div className="meta num"><span className="carried">{cinHere} job{cinHere === 1 ? '' : 's'} from last week</span></div>
                  )}
                  {otMs.length > 0 && (
                    <span className="pl-chip ot num" title={otMs.map((m) => `${m} ${otLong(r.ot[m])}${r.autoOt?.[m] ? ' (auto, for pulled work)' : ''}`).join('\n')}>
                      Overtime: {plural(otMs.length, 'machine')} · {hrs(otMin)}{otNote}
                    </span>
                  )}
                  {downs.map((m) => <span key={m} className="pl-chip bad">{m} down</span>)}
                  <span className="open">Open day →</span>
                </div>
                {movedHere.map((oid) => carryCard(oid, 'day'))}
                {byDay[d].map(card)}
                {(pulledDays[d] || []).map((x) => pullCard(x, d))}
                {ghosts.map((o) => <div key={`g-${o.id}`} className="pl-ghost">Suggested here: {orderName(o.id)}</div>)}
              </section>
            )
          })}
          <section className="pl-daycol nextweek" data-pl-drop="next" aria-label="Work that spills into next week">
            <div className="pl-dayhead static">
              <div className="t"><b>Next week</b></div>
              <div className="meta"><span>{nw.length ? `${plural(nw.length, 'job')} spill over` : 'Nothing spills over'}</span></div>
              {nextCol.length > 0 && <div className="meta"><span>Drag onto a day: before it starts = start it earlier; a day it runs = overtime</span></div>}
            </div>
            {nextCol.map(({ oid, ids, pulled }) => {
              const open = () => jumpWeek(1, nextFirstDay ?? 0, ids[0], oid)
              return (
                <div key={oid} role="button" tabIndex={0} className="pl-item link drag" style={{ '--c': colorOf(oid) }}
                  aria-label={`${orderName(oid)}, ${plural(ids.length, 'job')} spill into next week. Drag onto a day (or Alt+Left) to do it in overtime; Enter opens next week.`}
                  title="Drag onto a day to do this work in overtime · click to open next week"
                  onPointerDown={(e) => onCardPointerDown(e, oid, 'pull', open)}
                  onKeyDown={(e) => onPullKey(e, oid, null, open)}>
                  <span className="p">{orderName(oid)}</span>
                  <span className="s num">{plural(ids.length, 'job')}</span>
                  {pulled && <span className="pl-chip bad">Didn&apos;t fit in {DAY_SHORT[trial.pullOT[oid]]} overtime</span>}
                </div>
              )
            })}
          </section>
        </div>
      </div>

      <section className="pl-tray" data-pl-drop="tray">
        <div className="pl-tray-head">
          <span className="section-label">Not planned yet</span>
          <span className="pl-muted">{trayOrders.length ? `${trayOrders.length} order${trayOrders.length === 1 ? '' : 's'} with no planned week — drag one onto a day to try it` : 'Every open order has a planned week.'}</span>
        </div>
        {trayOrders.length > 0 && (
          <div className="pl-tray-cards">
            {trayOrders.slice(0, 60).map((o) => (
              <div key={o.id} className="pl-card mini" tabIndex={0} style={{ '--c': 'var(--pl-ink-3)' }}
                onPointerDown={(e) => onCardPointerDown(e, o.id)}
                onKeyDown={(e) => { if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); moveOrder(o.id, 0) } }}>
                <div className="p"><span>{o.product_name || o.product_code}</span><span className="q num">×{o.qty}</span></div>
                <div className="c">{o.customer_name || o.customer_code || '—'} · {o.kwitasie_nr}</div>
              </div>
            ))}
            {trayOrders.length > 60 && <div className="pl-muted">+ {trayOrders.length - 60} more</div>}
          </div>
        )}
      </section>
    </>
  )
}

// ============================================================ day board

function DayBoard({
  plan, days, dayIdx, setDayIdx, weekDates, trial, jobs, routes, orderById, info, colorOf, opsByMachine, allOperators,
  selOrder, selJob, setSelOrder, setSelJob, jobName, productName, orderStatus, dayLabel, effDay, pickStartDay,
  toggleDown, setDayOp, setJobOp, placeJob, nudge, setView, prevLastDay = 4, nextFirstDay = 0, jumpWeek,
  carryDayOf, moveCarry, setHold, setOvertime, setOvertimeDay, pullDays, pullOver,
}) {
  const d = dayIdx
  const r = plan.days[d]
  const cinSet = new Set(plan.carryIn || [])
  // Names for the neighbouring day — across the week boundary on Mon / Fri.
  const prevShort = d > 0 ? DAY_SHORT[d - 1] : DAY_SHORT[prevLastDay]
  const nextShort = d < 4 ? DAY_SHORT[d + 1] : DAY_SHORT[nextFirstDay]
  const prevName = d > 0 ? DAY_SHORT[d - 1] : `last week (${DAY_SHORT[prevLastDay]})`
  const ganttRef = useRef(null)
  const flowRef = useRef(null)
  const flowArgs = useRef(null)

  // After every render: scale rows to the window, then draw flow lines from
  // the laid-out blocks. Also on resize.
  useLayoutEffect(() => {
    flowArgs.current = { r, jobs, selOrder, colorOf }
    const g = ganttRef.current
    if (!g) return
    fitDay(g)
    drawFlow(g, flowRef.current, flowArgs.current)
  })
  useEffect(() => {
    const onResize = () => {
      const g = ganttRef.current
      if (!g) return
      fitDay(g)
      drawFlow(g, flowRef.current, flowArgs.current)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const tabs = (
    <div className="pl-daytabs">
      {weekDates.map((dt, i) => {
        const p = dayPeak(plan.days[i])
        return (
          <button type="button" key={i} className="pl-daytab" aria-pressed={i === d} onClick={() => { setDayIdx(i); setSelJob(null) }}>
            <b>{fmtDay(dt)}</b>
            {days[i].holiday
              ? <span className="pl-muted small">{days[i].holiday}</span>
              : <span className="pl-load"><i className={loadClass(p)} style={{ width: `${Math.min(100, p * 100).toFixed(0)}%` }} /></span>}
          </button>
        )
      })}
    </div>
  )
  // Step across the week boundary like moving to the next day; the selected
  // job (if any) comes along.
  const bar = (
    <div className="pl-daybar">
      <button type="button" className="pl-btn" onClick={() => setView('week')}>← Week</button>
      <button type="button" className="pl-daytab pl-weekstep" onClick={() => jumpWeek?.(-1, prevLastDay, selJob, selOrder)}
        title="Last day of the previous week">
        <b>‹ {DAY_SHORT[prevLastDay]}</b><span className="pl-muted small">last week</span>
      </button>
      {tabs}
      <button type="button" className="pl-daytab pl-weekstep" onClick={() => jumpWeek?.(1, nextFirstDay, selJob, selOrder)}
        title="First day of next week — where Friday's leftovers continue">
        <b>{DAY_SHORT[nextFirstDay]} ›</b><span className="pl-muted small">next week</span>
      </button>
      {!days[d].holiday && (
        <label className={`pl-otall${Number(trial.overtimeDay[d]) > 0 ? ' on' : ''}`} title="Extra time after the normal shift end, for every machine (a machine's own choice in its row wins)">
          <span>Overtime for all machines</span>
          <select value={Number(trial.overtimeDay[d]) || 0} onChange={(e) => setOvertimeDay(Number(e.target.value))} aria-label={`Overtime for all machines on ${DAY_SHORT[d]}`}>
            {OVERTIME_CHOICES.map((m) => <option key={m} value={m}>{m ? otLong(m) : 'None'}</option>)}
          </select>
        </label>
      )}
    </div>
  )
  const panelProps = {
    r, d, plan, trial, jobs, routes, orderById, info, colorOf, opsByMachine, allOperators, selOrder, selJob, setSelOrder, setSelJob,
    jobName, productName, orderStatus, dayLabel, effDay, pickStartDay, setJobOp, placeJob, nudge, weekDates, prevName,
    cinSet, carryDayOf, moveCarry, setHold, setDayIdx, pullDays, pullOver,
  }

  if (days[d].holiday) {
    return (
      <>
        {bar}
        <div className="pl-daywrap">
          <div className="pl-card-flat">{fmtDay(weekDates[d])} is a public holiday ({days[d].holiday}). There is no shift, so everything planned for today moves to the next work day.</div>
          <aside className="pl-panel"><Panel {...panelProps} /></aside>
        </div>
      </>
    )
  }
  if (!r.mids.length) {
    return (
      <>
        {bar}
        <div className="pl-daywrap">
          <p className="pl-hint">Nothing runs on {DAY_SHORT[d]}. Drag an order onto this day in the week view.</p>
          <aside className="pl-panel"><Panel {...panelProps} /></aside>
        </div>
      </>
    )
  }

  // The timeline runs from the shift start to the latest overtime end today,
  // so the whole day (overtime included) fits the width.
  const sh = r.sh
  const dayEnd = Math.max(sh.end, ...r.mids.map((m) => r.ends?.[m] ?? sh.end))
  const span = dayEnd - sh.start
  const pct = (min) => ((min - sh.start) / span * 100).toFixed(3)
  const wPct = (a, b) => ((b - a) / span * 100).toFixed(3)
  const conflictIds = new Set(r.conflicts.flatMap((c) => [c.a, c.b]))
  const nextName = d < 4 ? DAY_SHORT[d + 1] : 'next week'
  const selRow = selJob && r.where[selJob]

  const bands = sh.breaks.map((b) => (
    <div key={`b${b[0]}`} className="pl-band" style={{ left: `${pct(b[0])}%`, width: `${wPct(b[0], b[1])}%` }} title={`${b[2] || 'Break'} ${hhmm(b[0])}–${hhmm(b[1])}`} />
  ))
  const vlines = []
  const ticks = []
  for (let t = Math.ceil(sh.start / 60) * 60; t <= dayEnd; t += 60) {
    vlines.push(<div key={`v${t}`} className="pl-vline" style={{ left: `${pct(t)}%` }} />)
    ticks.push(<span key={`t${t}`} className="pl-tick num" style={{ left: `${pct(t)}%` }}>{hhmm(t)}</span>)
  }
  for (const b of sh.breaks) {
    if (b[1] - b[0] >= 25) ticks.push(<span key={`br${b[0]}`} className="pl-tick br" style={{ left: `${pct((b[0] + b[1]) / 2)}%` }}>{b[2]}</span>)
  }
  // Overtime area after the normal shift end: amber on a row with overtime
  // (up to its own end), a light hatch for the rest.
  const otZone = (m) => {
    if (dayEnd <= sh.end) return null
    const end = r.ends?.[m] ?? sh.end
    return (
      <>
        {end > sh.end && <div className="pl-otband" style={{ left: `${pct(sh.end)}%`, width: `${wPct(sh.end, end)}%` }} title={`Overtime ${hhmm(sh.end)}–${hhmm(end)}`} />}
        {end < dayEnd && <div className="pl-otband off" style={{ left: `${pct(end)}%`, width: `${wPct(end, dayEnd)}%` }} title="No overtime on this machine" />}
      </>
    )
  }
  if (dayEnd > sh.end) {
    ticks.push(<div key="otz" className="pl-otband head" style={{ left: `${pct(sh.end)}%`, width: `${wPct(sh.end, dayEnd)}%` }} />)
    ticks.push(<span key="otl" className="pl-tick br ot" style={{ left: `${pct((sh.end + dayEnd) / 2)}%` }}>Overtime</span>)
  }
  const holdDay = (id) => r.holdOut?.[id]
  const pullDay = dayHasPull(trial, d)

  // ---- job drag: along the row = earlier / later; onto an allowed
  // alternative machine's row = other machine. All pieces move together.
  const onJobPointerDown = (e, id) => {
    if (e.button !== 0) return
    const el = e.currentTarget
    const g = ganttRef.current
    if (!g) return
    const drag = { x0: e.clientX, y0: e.clientY, moved: false }
    try { el.setPointerCapture(e.pointerId) } catch { /* old browsers */ }
    const move = (ev) => {
      const dx = ev.clientX - drag.x0, dy = ev.clientY - drag.y0
      if (!drag.moved && Math.hypot(dx, dy) < 5) return
      if (!drag.moved) {
        drag.moved = true
        drag.home = el.closest('.pl-lrow')
        drag.row = drag.home
        const sel = `[data-job="${CSS.escape(id)}"], [data-link="${CSS.escape(id)}"]`
        drag.parts = [...drag.home.querySelectorAll(sel)]
        drag.parts.forEach((x) => { x.classList.add('dragging'); x.style.pointerEvents = 'none' })
        drag.line = document.createElement('div')
        drag.line.className = 'pl-insert'
        drag.home.querySelector('.pl-track').appendChild(drag.line)
        flowRef.current?.replaceChildren()
        const alts = jobs[id]?.alts || []
        if (alts.length > 1) {
          g.querySelectorAll('.pl-lrow[data-row]').forEach((row) => {
            if (row !== drag.home && alts.includes(row.dataset.row) && !row.classList.contains('down')) row.classList.add('can-drop')
          })
        }
      }
      const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.pl-lrow[data-row]')
      if (over && (over === drag.home || over.classList.contains('can-drop')) && over !== drag.row) {
        drag.row = over
        over.querySelector('.pl-track').appendChild(drag.line)
      }
      const offY = drag.row.getBoundingClientRect().top - drag.home.getBoundingClientRect().top
      drag.parts.forEach((x) => { x.style.transform = `translate(${dx}px, ${offY}px)` })
      const pr = drag.parts.map((x) => x.getBoundingClientRect())
      const mid = (Math.min(...pr.map((x) => x.left)) + Math.max(...pr.map((x) => x.right))) / 2
      const track = drag.row.querySelector('.pl-track')
      const tr = track.getBoundingClientRect()
      // Other jobs in the row, one span per job (pieces merged).
      const spans = {}
      track.querySelectorAll('.pl-job').forEach((s) => {
        const sid = s.dataset.job
        if (sid === id) return
        const rc = s.getBoundingClientRect()
        spans[sid] = spans[sid]
          ? { left: Math.min(spans[sid].left, rc.left), right: Math.max(spans[sid].right, rc.right) }
          : { left: rc.left, right: rc.right }
      })
      const sibs = Object.entries(spans).map(([sid, x]) => ({ id: sid, r: x })).sort((a, b) => a.r.left - b.r.left)
      const next = sibs.find((s) => (s.r.left + s.r.right) / 2 > mid)
      drag.before = next ? next.id : null
      const prev = next ? sibs[sibs.indexOf(next) - 1] : sibs[sibs.length - 1]
      const x = next ? (prev ? (prev.r.right + next.r.left) / 2 : next.r.left - 3) : (prev ? prev.r.right + 3 : tr.left)
      drag.line.style.left = `${x - tr.left - 1}px`
    }
    const end = (ev) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      drag.line?.remove()
      g.querySelectorAll('.pl-lrow.can-drop').forEach((x) => x.classList.remove('can-drop'))
      drag.parts?.forEach((x) => { x.classList.remove('dragging'); x.style.pointerEvents = ''; x.style.transform = '' })
      const redraw = () => drawFlow(ganttRef.current, flowRef.current, flowArgs.current)
      if (ev.type === 'pointercancel') { redraw(); return }
      if (!drag.moved) {
        setSelJob(id)
        setSelOrder(jobs[id]?.order ?? null)
        return
      }
      placeJob(id, drag.before, drag.row?.dataset.row)
      redraw()   // puts lines back if nothing changed
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  const rows = r.mids.map((m) => {
    const u = r.util[m] || 0
    const down = isDown(trial, d, m)
    const otM = r.ot?.[m] || 0
    const autoM = r.autoOt?.[m] || 0
    const ownOt = hasOwnOvertime(trial, d, m)
    const ops = opsByMachine[m] || []
    const op = trial.dayOps[`${d}:${m}`] || ops[0] || ''
    let opCtl
    if (down) opCtl = <span className="op downlbl">Down today</span>
    else if (ops.length > 1 || (op && !ops.includes(op))) {
      const options = [...new Set([...ops, op].filter(Boolean))]
      opCtl = (
        <select value={op} aria-label={`Operator on ${m}`} onChange={(e) => setDayOp(m, e.target.value)}>
          {options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      )
    } else if (op) opCtl = <span className="op" title="Regular operator">{op}</span>
    else opCtl = <span className="op muted" title="Set operators with the Operators button">No operator</span>

    // A job that runs over a break is drawn as pieces joined by a dotted link.
    const blocks = r.queue[m].filter((id) => r.placed[id]).map((id) => {
      const j = jobs[id]
      const p = r.placed[id]
      const color = colorOf(j.order)
      const n = p.segs.length
      const full = r.remIn.has(id) ? r.remIn.get(id) : j.dur
      const pcs = p.worked < j.dur - 0.01 ? `≈${Math.round(j.units * p.worked / j.dur)} of ${j.units} pcs` : `${j.units} pcs`
      const hd = holdDay(id)
      const isPulled = !!r.pulled?.has(id)
      const noFit = !!r.pullLeft?.has(id)
      const tail = p.partial ? (noFit ? ` · didn't fit in OT, rest ${hd != null ? `held until ${DAY_SHORT[hd]}` : nextName}` : hd != null ? ` · held until ${DAY_SHORT[hd]}` : ` · continues ${nextName}`) : ''
      const carriedIn = r.carriedIn.has(id)
      const relFrom = r.releasedFrom?.[id]
      const fromTxt = relFrom == null ? `From ${prevName}` : relFrom < 0 ? 'From last week (held until today)' : `From ${DAY_SHORT[relFrom]} (held until today)`
      const dim = selOrder && j.order !== selOrder
      const cls = ['pl-job', carriedIn ? 'carried' : '', conflictIds.has(id) ? 'conflict' : '', r.moved.has(id) ? 'auto' : '',
        dim ? 'dim' : '', selJob === id ? 'sel' : ''].filter(Boolean).join(' ')
      const otFrom = isPulled ? (p.otFrom || 0) : n   // pieces from here on are pulled overtime work
      const o = orderById.get(j.order)
      const title = `${jobName(id)} · ${o?.kwitasie_nr || ''}\n${p.segs.map((s) => `${hhmm(s[0])}–${hhmm(s[1])}`).join(' + ')} · ${pcs} · ${operatorFor(trial, opsByMachine, d, id, m) || 'No operator'}`
        + (carriedIn ? `\n${fromTxt} · ${fmtDur(full)} was left` : '')
        + (p.partial ? (hd != null ? `\nThe rest is held until ${dayLabel(hd)}` : `\nThe rest continues ${dayLabel(d + 1)}`) : '')
        + (r.ot?.[m] && p.end > sh.end ? `\nRuns into overtime (until ${hhmm(p.end)})` : '')
        + (isPulled ? `\nPulled into overtime${noFit ? ' — the rest didn\'t fit in overtime' : ''}` : '')
        + (r.moved.has(id) ? `\nMoved here: ${machineOf(trial, j)} is down` : '')
      return p.segs.map((s, i) => (
        <Fragment key={`${id}:${i}`}>
          {i > 0 && (
            <div className={`pl-splitlink${dim ? ' dim' : ''}`} data-link={id}
              style={{ '--c': color, left: `${pct(p.segs[i - 1][1])}%`, width: `${wPct(p.segs[i - 1][1], s[0])}%` }} />
          )}
          <div className={`${cls}${i < n - 1 || p.partial ? ' goes-on' : ''}${p.partial && i === n - 1 ? ' to-next' : ''}${i ? ' cont' : ''}${i >= otFrom ? ' pulled' : ''}`}
            tabIndex={i ? -1 : 0} data-job={id} data-seg={i} title={title}
            style={{ '--c': color, left: `${pct(s[0])}%`, width: `${wPct(s[0], s[1])}%` }}
            onPointerDown={(e) => onJobPointerDown(e, id)}
            onKeyDown={(e) => { if (e.key === 'Enter') { setSelJob(id); setSelOrder(j.order) } }}>
            <div className="jt">{i >= otFrom && <b className="otb">OT</b>}{i || carriedIn ? '↪ ' : ''}{jobName(id)}</div>
            <div className="js num">{hhmm(s[0])}–{hhmm(s[1])}{i === 0 ? ` · ${pcs}` : ''}{i === n - 1 ? tail : ''}</div>
          </div>
        </Fragment>
      ))
    })
    // Edge markers: work carried in from yesterday (left) and work that
    // continues or waits until tomorrow (right). Click to follow it.
    const incoming = r.queue[m].filter((id) => r.carriedIn.has(id))
    const outgoing = r.carry.filter((id) => r.where[id] === m)
    const edge = (ids, dir) => {
      if (!ids.length) return null
      const mine = selOrder ? ids.filter((id) => jobs[id]?.order === selOrder) : ids
      const pick = (selJob && ids.includes(selJob) ? selJob : mine[0]) || ids[0]
      // Held leftovers jump to (or came from) the day of the hold, not the next / previous day.
      const fromOf = (id) => {
        const f = r.releasedFrom?.[id]
        if (f == null) return d - 1
        return f < 0 ? -1 : f
      }
      const toOf = (id) => holdDay(id) ?? d + 1
      const target = dir === 'in' ? fromOf(pick) : toOf(pick)
      const shortOf = (t) => (t < 0 ? DAY_SHORT[prevLastDay] : t > 4 ? DAY_SHORT[nextFirstDay] : DAY_SHORT[t])
      const label = shortOf(target)
      const held = dir === 'in' ? r.releasedFrom?.[pick] != null : holdDay(pick) != null
      const lines = ids.map((id) => {
        let how
        if (dir === 'in') {
          how = r.placed[id] ? 'carries on today' : 'still waiting'
          if (r.releasedFrom?.[id] != null) how += ` · held until ${DAY_SHORT[d]}`
        } else {
          how = r.placed[id]?.partial ? `rest ${fmtDur(r.remOut.get(id))}` : 'not started'
          if (r.pullLeft?.has(id)) how += ' · didn\'t fit in overtime'
          if (holdDay(id) != null) how += ` · held until ${DAY_SHORT[holdDay(id)]}`
        }
        return `• ${jobName(id)} — ${how}`
      })
      const where = dir === 'in'
        ? `From ${target >= 0 ? dayLabel(target) : `last week (${prevShort})`}`
        : held ? `Held until ${dayLabel(target)}`
          : `Continues ${target <= 4 ? dayLabel(target) : `next week (${nextShort})`}`
      const title = `${where} (${ids.length}):\n${lines.join('\n')}`
      const go = () => {
        // Across the week boundary: open the other ISO week with the job selected.
        if (target < 0) { jumpWeek?.(-1, prevLastDay, pick); return }
        if (target > 4) { jumpWeek?.(1, nextFirstDay, pick); return }
        setDayIdx(target)
        setSelJob(pick)
        setSelOrder(jobs[pick]?.order ?? null)
      }
      return (
        <button type="button" className={`pl-edge ${dir}${held ? ' held' : ''}${selOrder && !mine.length ? ' dim' : ''}${selJob && ids.includes(selJob) ? ' on' : ''}`}
          style={{ '--c': colorOf(jobs[pick]?.order) }} title={title} onClick={go}
          aria-label={`${ids.length} job${ids.length === 1 ? '' : 's'} ${dir === 'in' ? `carried in from ${label}` : held ? `held until ${label}` : `continue ${label}`}`}>
          {dir === 'in' ? <>← {label}</> : <>{held && '⏸'}{label} →</>}{ids.length > 1 && <b className="num">{ids.length}</b>}
        </button>
      )
    }
    return (
      <div key={m} className={`pl-lrow${down ? ' down' : ''}${selRow === m ? ' focus' : ''}`} data-row={m}>
        <div className="pl-rowhead">
          <div className="l1"><span className="mn" title={m}>{m}</span><span className={`pc ${loadClass(u)} num`} title={`Busy — of ${fmtDur(r.avail?.[m] ?? 0)} available${otM ? ` (incl. ${otLong(otM)} overtime)` : ''}`}>{pctTxt(u)}</span></div>
          <div className="l2">
            {opCtl}
            {!down && (
              // On a day with pulled work the machine follows "auto" until the
              // user picks a value (incl. none) themselves.
              <select className={`pl-otsel${otM ? ' on' : ''}${autoM ? ' auto' : ''}`} value={pullDay && !ownOt ? 'auto' : String(otM)}
                onChange={(e) => setOvertime(m, e.target.value === 'auto' ? 'auto' : Number(e.target.value))}
                aria-label={`Overtime on ${m}`}
                title={autoM ? `Automatic overtime ${otLong(autoM)} for pulled work — until ${hhmm(sh.end + autoM)}. Pick a value to set it yourself.`
                  : otM ? `Overtime ${otLong(otM)} — until ${hhmm(sh.end + otM)}` : 'Overtime after the shift end'}>
                {pullDay && <option value="auto">{autoM ? `${otHm(autoM)} auto` : otM ? `Auto ${otTxt(otM)}` : 'Auto'}</option>}
                {OVERTIME_CHOICES.map((x) => <option key={x} value={String(x)}>{x ? otTxt(x) : pullDay ? 'None' : 'OT'}</option>)}
              </select>
            )}
            <button type="button" className="pl-mini" onClick={() => toggleDown(m)} title={down ? 'Machine is back in action' : 'Machine is out of action today'}>{down ? 'Back' : 'Down'}</button>
          </div>
        </div>
        <div className="pl-edgecell in">{edge(incoming, 'in')}</div>
        <div className="pl-track">{bands}{otZone(m)}{vlines}{blocks}</div>
        <div className="pl-edgecell out">{edge(outgoing, 'out')}</div>
      </div>
    )
  })

  return (
    <>
      {bar}
      <p className="pl-hint">Drag a job left to run it earlier · drag a weld job up or down to another welder · &quot;Down&quot; takes a machine out for the day · click a job for its details.</p>
      <div className="pl-daywrap">
        <div className="pl-gridbox">
          <div className="pl-gantt" ref={ganttRef}>
            <div className="pl-timeh">
              <div className="pl-rowhead" style={{ color: 'var(--pl-ink-3)', fontSize: 11 }}>Machine · operator</div>
              <div className="pl-edgecell in pl-edgehead" title={d > 0 ? '' : 'Last week'}>← {prevShort}</div>
              <div className="pl-track">{bands}{ticks}</div>
              <div className="pl-edgecell out pl-edgehead" title={d < 4 ? '' : 'Next week'}>{nextShort} →</div>
            </div>
            {rows}
            <svg className="pl-flow" ref={flowRef} aria-hidden="true" />
          </div>
        </div>
        <aside className="pl-panel"><Panel {...panelProps} /></aside>
      </div>
    </>
  )
}

function FlowMap({ oid, r, curJob, routes, jobs, trial, colorOf, setSelJob, setSelOrder }) {
  const route = routes[oid]
  if (!route || !route.parts.length) return <div className="pl-muted">This product has no parts or machine steps yet.</div>
  return (
    <div className="pl-flowmap">
      {route.parts.map((part, pi) => (
        <div key={pi} className="fpart">
          <div className="pn">{part.name} <span className="pl-chip num">{part.units} pcs</span>{part.asm && <> <span className="pl-chip">waits for all parts</span></>}</div>
          <div className="fsteps">
            {part.steps.length === 0 && <span className="pl-muted small">no machine steps</span>}
            {part.steps.map((s, si) => {
              const id = s.job
              const m = id ? ((r && r.where[id]) || machineOf(trial, jobs[id])) : s.machine
              let when = ''
              if (!id) when = s.reason === 'done' ? 'done' : 'no time set'
              else if (r && r.placed[id]) when = hhmm(r.placed[id].start)
              else if (r && r.holdInfo?.[id]) when = `held → ${DAY_SHORT[r.holdInfo[id].until]}`
              else if (r && r.spilled.has(id)) when = r.holdOut?.[id] != null ? `held → ${DAY_SHORT[r.holdOut[id]]}` : r.d >= 4 ? 'next week' : 'next day'
              return (
                <Fragment key={s.stepId}>
                  {si > 0 && <span className="arrow">→</span>}
                  <button type="button" className={`fstep ${id && id === curJob ? 'cur' : ''} ${id && r && r.spilled.has(id) ? 'sp' : ''} ${!id ? 'done' : ''}`}
                    style={{ '--c': colorOf(oid) }} title={m} disabled={!id}
                    onClick={() => { if (id) { setSelJob(id); setSelOrder(oid) } }}>
                    {shortMachine(m)}{when && <span className="num"> {when}</span>}
                  </button>
                </Fragment>
              )
            })}
          </div>
        </div>
      ))}
      {route.status === 'done' && <div className="pl-muted small">Every step is already done on the floor.</div>}
    </div>
  )
}

// Move the whole order to another start day with one click.
function DayPicker({ oid, cur, sug, onPick }) {
  return (
    <div>
      <div className="lbl">Order starts on</div>
      <div className="pl-daypick" role="group" aria-label="Start day">
        {DAY_SHORT.map((s, i) => (
          <button type="button" key={s} aria-pressed={i === cur} title={i === sug ? 'Suggested day' : ''} onClick={() => onPick(oid, i)}>
            {s}{i === sug && <i>•</i>}
          </button>
        ))}
      </div>
      <div className="sub" style={{ fontSize: 11 }}>• = suggested by the app</div>
    </div>
  )
}

// Pick the day leftover work waits for (days up to `from` can't be chosen).
function HoldPicker({ label, from, cur, onPick, note }) {
  return (
    <div>
      <div className="lbl">{label}</div>
      <div className="pl-daypick" role="group" aria-label={label}>
        {DAY_SHORT.map((s, i) => (
          <button type="button" key={s} aria-pressed={i === cur} disabled={i <= from} onClick={() => onPick(i)}>{s}</button>
        ))}
      </div>
      {note && <div className="sub" style={{ fontSize: 11 }}>{note}</div>}
    </div>
  )
}

// Pick the day an order's leftover work is done in overtime (pressed = current).
function PullPicker({ oid, cur, allowed, onPick, note }) {
  return (
    <div>
      <div className="lbl">Do leftover work in overtime on</div>
      <div className="pl-daypick" role="group" aria-label="Do leftover work in overtime on">
        {DAY_SHORT.map((s, i) => (
          <button type="button" key={s} aria-pressed={i === cur} disabled={!allowed.includes(i) && i !== cur}
            title={allowed.includes(i) ? `Run what would carry out of ${s} in ${s} overtime` : 'Nothing of this order runs that day'}
            onClick={() => onPick(oid, i === cur ? null : i)}>{s}</button>
        ))}
      </div>
      <div className="sub" style={{ fontSize: 11 }}>
        {note}{cur != null && <> <button type="button" className="pl-linkbtn" onClick={() => onPick(oid, null)}>Reset</button></>}
      </div>
    </div>
  )
}

function Panel({
  r, d, plan, trial, jobs, routes, orderById, info, colorOf, opsByMachine, allOperators, selOrder, selJob, setSelOrder, setSelJob,
  jobName, productName, orderStatus, dayLabel, effDay, pickStartDay, setJobOp, placeJob, nudge, weekDates, prevName,
  cinSet, carryDayOf, moveCarry, setHold, setDayIdx, pullDays, pullOver,
}) {
  const flowProps = { routes, jobs, trial, colorOf, setSelJob, setSelOrder }
  const clear = <button type="button" className="pl-linkbtn" onClick={() => { setSelJob(null); setSelOrder(null) }}>Clear selection</button>
  // An order that started in an earlier week has no start day this week.
  const fromEarlier = (oid) => !!info.get(oid)?.carried && effDay(oid) == null
  const cinOrders = new Set([...(cinSet || [])].map((id) => jobs[id]?.order))
  const pick = (id) => { setSelJob(id); setSelOrder(jobs[id]?.order ?? null) }

  // Where an order's leftover work goes: last week's leftovers (start day) and
  // work carried out of today / held from an earlier day (continue day).
  const carryCtl = (oid) => {
    const out = []
    if (cinOrders.has(oid)) {
      const cd = carryDayOf(oid)
      out.push(
        <HoldPicker key="cin" label="Leftover work from last week starts on" from={-1} cur={cd}
          onPick={(i) => { moveCarry(oid, i); setDayIdx(i) }}
          note={cd > 0 ? `Held until ${DAY_SHORT[cd]}; it still goes first that morning.` : 'It goes first thing that morning.'} />,
      )
    }
    const outIds = r.holiday ? [] : (r.carry || []).filter((id) => jobs[id]?.order === oid)
    if (outIds.length && d < 4) {
      const hold = trial.holdCarry?.[oid]?.[d]
      out.push(
        <HoldPicker key="out" label="Leftover work continues on" from={d} cur={hold ?? d + 1} onPick={(i) => setHold(oid, d, i)}
          note={hold != null ? `${outIds.length} job${outIds.length === 1 ? '' : 's'} held until ${DAY_SHORT[hold]} (first thing that morning).`
            : `${outIds.length} job${outIds.length === 1 ? '' : 's'} carry over to ${DAY_SHORT[d + 1]}.`} />,
      )
    }
    const heldIds = (r.held || []).filter((id) => jobs[id]?.order === oid && r.holdInfo?.[id]?.from >= 0)
    if (heldIds.length) {
      const { from, until } = r.holdInfo[heldIds[0]]
      out.push(
        <HoldPicker key="held" label={`Held from ${DAY_SHORT[from]} — continues on`} from={from} cur={until} onPick={(i) => setHold(oid, from, i)}
          note={`${heldIds.length} job${heldIds.length === 1 ? '' : 's'} waiting today.`} />,
      )
    }
    // Orders that run into a later day / next week: do that work in overtime.
    const pd = trial.pullOT?.[oid]
    const mine = (id) => jobs[id]?.order === oid
    if (pd != null || plan.days.some((x) => !x.holiday && x.carry.some(mine))) {
      let note = 'Work that would carry over runs after the normal work that day, with just enough overtime (max 3 h per machine).'
      if (pd != null) {
        const rp = plan.days[pd]
        const n = [...(rp?.pulled || [])].filter(mine).length
        const left = [...(rp?.pullLeft || [])].filter(mine).length
        note = `${plural(n, 'job')} in ${DAY_SHORT[pd]} overtime${left ? ` · ${left} didn't fit in overtime and carr${left === 1 ? 'ies' : 'y'} on` : ''}.`
      }
      out.push(<PullPicker key="pull" oid={oid} cur={pd ?? null} allowed={pullDays(oid)} onPick={pullOver} note={note} />)
    }
    return out
  }

  if (selJob && jobs[selJob]) {
    const id = selJob
    const j = jobs[id]
    const o = orderById.get(j.order)
    const inf = info.get(j.order)
    const p = r.placed[id]
    const m = r.where[id] || machineOf(trial, j)
    const ops = opsByMachine[m] || []
    const dayDefault = trial.dayOps[`${d}:${m}`] || ops[0] || ''
    const op = operatorFor(trial, opsByMachine, d, id, m)
    const others = allOperators.filter((x) => !ops.includes(x))
    const onToday = !!p || r.spilled.has(id) || r.noMachine.has(id)
    const hOut = r.holdOut?.[id]
    const hIn = r.holdInfo?.[id]
    const relFrom = r.releasedFrom?.[id]
    let timeTxt = 'Not on this day'
    if (p) timeTxt = `${hhmm(p.start)} – ${hhmm(p.end)}${r.sh && p.end > r.sh.end ? ' (overtime)' : ''}`
    else if (hIn) timeTxt = `Held until ${DAY_SHORT[hIn.until]}`
    else if (onToday) timeTxt = hOut != null ? `Held until ${DAY_SHORT[hOut]}` : r.d >= 4 ? 'Moves to next week' : 'Moves to next day'
    const paused = p && p.segs.length > 1
      ? r.sh.breaks.filter((b) => b[0] >= p.start && b[1] <= p.end).map((b) => String(b[2] || 'break').toLowerCase()).join(', ')
      : ''
    return (
      <>
        <div>
          <h2>{jobName(id)}</h2>
          <div className="sub">{o?.customer_name || o?.customer_code || '—'} · {o?.kwitasie_nr}{inf?.shipDate ? ` · ships ${fmtDay(inf.shipDate)}` : ''}</div>
        </div>
        <dl className="pl-kv num">
          <dt>Machine</dt><dd>{m}{j.unknownMachine ? ' (not in machine list)' : ''}</dd>
          <dt>Step</dt><dd>{j.si + 1} of {j.nSteps}</dd>
          <dt>Time</dt><dd>{timeTxt}</dd>
          {r.remIn?.has(id) && r.carriedIn.has(id) && (
            <><dt>Today</dt><dd>Carries on from {relFrom == null ? prevName : relFrom < 0 ? 'last week' : DAY_SHORT[relFrom]}
              {relFrom != null ? ` (held until ${DAY_SHORT[d]})` : ''} · {fmtDur(r.remIn.get(id))} was left</dd></>
          )}
          {p?.partial && (
            <><dt>Rest</dt><dd style={{ color: 'var(--pl-warn)' }}>{fmtDur(r.remOut.get(id))} {hOut != null ? `held until ${dayLabel(hOut)}` : `continues ${dayLabel(d + 1)}`}</dd></>
          )}
          {p && p.segs.length > 1 && (
            <><dt>Runs</dt><dd>{p.segs.map((s, i) => <Fragment key={i}>{i > 0 && <br />}{hhmm(s[0])}–{hhmm(s[1])}</Fragment>)}<br />
              <span style={{ color: 'var(--pl-ink-3)' }}>paused for {paused}</span></dd></>
          )}
          <dt>Work</dt><dd>{fmtDur(j.dur)} ({j.units} pcs{j.setup ? `, ${j.setup} min setup` : ''})</dd>
        </dl>
        <div>
          <div className="lbl">Operator</div>
          {ops.length || others.length ? (
            <select value={trial.jobOps[id] || ''} aria-label="Operator for this job" onChange={(e) => setJobOp(id, e.target.value)}>
              <option value="">{dayDefault ? `${dayDefault} (machine default)` : 'No operator set'}</option>
              {ops.filter((x) => x !== dayDefault).map((x) => <option key={x} value={x}>{x}</option>)}
              {others.length > 0 && (
                <optgroup label="Other operators">
                  {others.map((x) => <option key={x} value={x}>{x}</option>)}
                </optgroup>
              )}
            </select>
          ) : <div className="sub">No operator set — use the Operators button.</div>}
          {op && trial.jobOps[id] && <div className="sub">Just this job goes to {op}.</div>}
        </div>
        {j.alts.length > 1 && (
          <div>
            <div className="lbl">Machine</div>
            <select value={m} aria-label="Machine for this job" onChange={(e) => placeJob(id, null, e.target.value)}>
              {j.alts.map((a) => <option key={a} value={a} disabled={isDown(trial, d, a)}>{a}{isDown(trial, d, a) ? ' (down)' : ''}</option>)}
            </select>
            {r.moved.has(id) && <div className="sub">Moved here because {machineOf(trial, j)} is down.</div>}
          </div>
        )}
        <div className="actions">
          <button type="button" className="pl-btn" disabled={!p} onClick={() => nudge(-1)}>Run earlier</button>
          <button type="button" className="pl-btn" disabled={!p} onClick={() => nudge(1)}>Run later</button>
        </div>
        {fromEarlier(j.order)
          ? (!cinOrders.has(j.order) && <div className="sub">This order started in an earlier week.</div>)
          : <DayPicker oid={j.order} cur={effDay(j.order)} sug={inf?.suggested ?? null} onPick={pickStartDay} />}
        {carryCtl(j.order)}
        <div><div className="lbl">This order through the factory</div><FlowMap oid={j.order} r={r} curJob={id} {...flowProps} /></div>
        {clear}
      </>
    )
  }

  if (selOrder && orderById.get(selOrder)) {
    const o = orderById.get(selOrder)
    const inf = info.get(selOrder)
    const st = orderStatus(selOrder)
    return (
      <>
        <div><h2>{productName(selOrder)} ×{o.qty}</h2><div className="sub">{o.customer_name || o.customer_code || '—'} · {o.kwitasie_nr}</div></div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {inf?.shipDate ? <span className="pl-chip num">Ships {fmtDay(inf.shipDate)}</span> : <span className="pl-chip">No ship date</span>}
          <span className={`pl-chip ${st.cls}`}>{st.text}</span>
        </div>
        {fromEarlier(selOrder)
          ? (!cinOrders.has(selOrder) && <div className="sub">Started in an earlier week.</div>)
          : <DayPicker oid={selOrder} cur={effDay(selOrder)} sug={inf?.suggested ?? null} onPick={pickStartDay} />}
        {carryCtl(selOrder)}
        <div><div className="lbl">Parts and machine steps</div><FlowMap oid={selOrder} r={r} curJob={null} {...flowProps} /></div>
        {clear}
      </>
    )
  }

  // Operator hours include overtime; the overtime part is shown separately.
  const normalEnd = r.sh?.end ?? 0
  const opHours = Object.entries(r.byOp).map(([name, ids]) => [
    name,
    ids.reduce((s, id) => s + r.placed[id].worked, 0),
    ids.reduce((s, id) => s + otWorked(r.placed[id], normalEnd), 0),
  ]).sort((a, b) => b[1] - a[1])
  const placedIds = Object.keys(r.placed)
  const unassigned = placedIds.filter((id) => !operatorFor(trial, opsByMachine, d, id, r.where[id]))
  const otRows = (r.mids || []).filter((m) => r.ot?.[m] > 0).map((m) => {
    const used = r.queue[m].filter((id) => r.placed[id]).reduce((s, id) => s + otWorked(r.placed[id], normalEnd), 0)
    return { m, ot: r.ot[m], used }
  })
  const otTotal = otRows.reduce((s, x) => s + x.ot, 0)
  const otUsed = otRows.reduce((s, x) => s + x.used, 0)
  const dayEnd = Math.max(normalEnd, ...Object.values(r.ends || {}))
  // Carry-over grouped by order, each with a "Hold until" day select.
  const carryByOrder = []
  for (const id of r.carry || []) {
    const oid = jobs[id]?.order
    let g = carryByOrder.find((x) => x.oid === oid)
    if (!g) { g = { oid, ids: [] }; carryByOrder.push(g) }
    g.ids.push(id)
  }
  const heldByOrder = []
  for (const id of r.held || []) {
    const oid = jobs[id]?.order
    let g = heldByOrder.find((x) => x.oid === oid)
    if (!g) { g = { oid, ids: [], ...r.holdInfo[id] }; heldByOrder.push(g) }
    g.ids.push(id)
  }
  const pullOf = (oid) => trial.pullOT?.[oid] ?? null
  // Orders pulled into today's overtime.
  const pulledHere = Object.keys(trial.pullOT || {}).filter((oid) => Number(trial.pullOT[oid]) === d).map((oid) => ({
    oid,
    ids: [...(r.pulled || [])].filter((id) => jobs[id]?.order === oid),
    left: [...(r.pullLeft || [])].filter((id) => jobs[id]?.order === oid),
  }))
  const chip = (id) => (
    <span key={id} role="button" tabIndex={0} style={{ '--c': colorOf(jobs[id].order) }} title="Select this job"
      onClick={() => pick(id)} onKeyDown={(e) => { if (e.key === 'Enter') pick(id) }}>
      {jobs[id].part} — {r.where?.[id] || machineOf(trial, jobs[id])}
      {r.placed[id]?.partial ? ` (rest, ${fmtDur(r.remOut.get(id))})` : ''}{r.noMachine.has(id) ? ' (down)' : ''}
    </span>
  )
  return (
    <>
      <div>
        <h2>{fmtDay(weekDates[d])}</h2>
        <div className="sub num">
          {r.holiday ? 'Public holiday — no shift'
            : `${placedIds.length} jobs on ${r.mids.length} machines · shift ${hhmm(r.sh.start)}–${hhmm(r.sh.end)}${dayEnd > normalEnd ? ` · overtime until ${hhmm(dayEnd)}` : ''}`}
        </div>
      </div>
      {r.carry.length > 0 && (
        <div className="pl-spill">
          <h3>{r.carry.length} job{r.carry.length === 1 ? '' : 's'} carry over to {dayLabel(d + 1)}</h3>
          {carryByOrder.slice(0, 30).map((g) => {
            const hold = trial.holdCarry?.[g.oid]?.[d]
            return (
              <div key={g.oid} className="pl-spillgrp" style={{ '--c': colorOf(g.oid) }}>
                <div className="gh">
                  <button type="button" className="pl-linkbtn on" onClick={() => pick(g.ids[0])}>{productName(g.oid)}</button>
                  {d < 4 && !r.holiday && (
                    <label className="hold">
                      <span>Hold until</span>
                      <select value={hold ?? d + 1} onChange={(e) => setHold(g.oid, d, Number(e.target.value))} aria-label={`Hold ${productName(g.oid)}'s leftovers until`}>
                        {DAY_SHORT.map((s, i) => (i > d ? <option key={s} value={i}>{i === d + 1 ? `${s} (next day)` : s}</option> : null))}
                      </select>
                    </label>
                  )}
                  {!r.holiday && (
                    <label className={`hold${pullOf(g.oid) != null ? ' on' : ''}`} title="Do this work in overtime instead of carrying it over">
                      <span>Overtime on</span>
                      <select value={pullOf(g.oid) ?? ''} aria-label={`Do ${productName(g.oid)}'s leftover work in overtime on`}
                        onChange={(e) => pullOver(g.oid, e.target.value === '' ? null : Number(e.target.value))}>
                        <option value="">—</option>
                        {DAY_SHORT.map((s, i) => ((i >= d && pullDays(g.oid).includes(i)) || i === pullOf(g.oid) ? <option key={s} value={i}>{s}</option> : null))}
                      </select>
                    </label>
                  )}
                  {g.ids.some((id) => r.pullLeft?.has(id)) && <span className="pl-chip bad">didn&apos;t fit in overtime</span>}
                </div>
                <div className="chips">{g.ids.map(chip)}</div>
              </div>
            )
          })}
          {carryByOrder.length > 30 && <span className="pl-muted">+ {carryByOrder.length - 30} more orders</span>}
        </div>
      )}
      {pulledHere.length > 0 && (
        <div className="pl-spill pulled">
          <h3>Pulled into overtime today</h3>
          {pulledHere.map((g) => (
            <div key={g.oid} className="pl-spillgrp" style={{ '--c': colorOf(g.oid) }}>
              <div className="gh">
                <button type="button" className="pl-linkbtn on" onClick={() => (g.ids[0] || g.left[0]) && pick(g.ids[0] || g.left[0])}>{productName(g.oid)}</button>
                <span className="pl-muted">{g.ids.length ? `${plural(g.ids.length, 'job')} in overtime` : 'nothing fits in overtime'}</span>
                {g.left.length > 0 && <span className="pl-chip bad">{g.left.length} didn&apos;t fit</span>}
                <button type="button" className="pl-linkbtn" style={{ marginLeft: 'auto' }} onClick={() => pullOver(g.oid, null)}>Reset</button>
              </div>
              {g.ids.length > 0 && <div className="chips">{g.ids.map(chip)}</div>}
            </div>
          ))}
        </div>
      )}
      {heldByOrder.length > 0 && (
        <div className="pl-spill held">
          <h3>{r.held.length} job{r.held.length === 1 ? '' : 's'} held today</h3>
          {heldByOrder.map((g) => (
            <div key={g.oid} className="pl-spillgrp" style={{ '--c': colorOf(g.oid) }}>
              <div className="gh">
                <button type="button" className="pl-linkbtn on" onClick={() => pick(g.ids[0])}>{productName(g.oid)}</button>
                <span className="pl-muted">{g.from < 0 ? 'from last week' : `from ${DAY_SHORT[g.from]}`} · until</span>
                <select value={g.until} aria-label={`${productName(g.oid)}: held until`}
                  onChange={(e) => (g.from < 0 ? moveCarry(g.oid, Number(e.target.value)) : setHold(g.oid, g.from, Number(e.target.value)))}>
                  {DAY_SHORT.map((s, i) => (i > g.from ? <option key={s} value={i}>{s}</option> : null))}
                </select>
              </div>
              <div className="chips">{g.ids.map(chip)}</div>
            </div>
          ))}
        </div>
      )}
      {otRows.length > 0 && (
        <div>
          <div className="lbl">Overtime</div>
          <div className="pl-oplist num">
            {otRows.map((x) => (
              <div key={x.m}><span>{x.m}</span><span>{otLong(x.ot)}{r.autoOt?.[x.m] ? <em className="otn"> auto</em> : null} · until {hhmm(normalEnd + x.ot)}{x.used < x.ot - 0.5 ? ` · ${fmtDur(x.used)} used` : ''}</span></div>
            ))}
            <div className="tot"><span>Total overtime</span><span>{hrs(otTotal)} on {otRows.length} machine{otRows.length === 1 ? '' : 's'} · {hrs(otUsed)} used</span></div>
          </div>
        </div>
      )}
      {r.conflicts.length > 0 && (
        <div className="pl-warnbox">
          <b>Double-booked operators</b>
          {r.conflicts.slice(0, 4).map((c, i) => (
            <span key={i} className="num">{c.op}: {r.where[c.a]} and {r.where[c.b]} at {hhmm(c.from)}–{hhmm(c.to)}</span>
          ))}
          {r.conflicts.length > 4 && <span>+ {r.conflicts.length - 4} more</span>}
        </div>
      )}
      {!r.holiday && (
        <div>
          <div className="lbl">Operator hours</div>
          <div className="pl-oplist num">
            {opHours.map(([name, min, ot]) => (
              <div key={name}><span>{name}</span><span>{fmtDur(min)}{ot > 0.5 ? <em className="otn"> incl. {fmtDur(ot)} overtime</em> : null}</span></div>
            ))}
            {unassigned.length > 0 && <div className="muted"><span>No operator set</span><span>{unassigned.length} jobs</span></div>}
            {!opHours.length && !unassigned.length && <div className="muted"><span>Nothing running</span></div>}
          </div>
        </div>
      )}
      <p className="pl-hint" style={{ margin: 0 }}>Machines with more than one operator have a dropdown in their row. Click a job to give just that job to someone else.</p>
    </>
  )
}

// ============================================================ styles
// App shell (topbar, banner, week picker, tray, dialog) uses the app's tokens;
// the planner itself uses the prototype's tokens, scoped to .pl-root as --pl-*.

const styles = `
:root {
  --bg: #f4f2ee; --bg-2: #ece8e0;
  --surface: #ffffff; --surface-2: #fbf9f5; --surface-3: #f1eee7;
  --ink: #1a1d24; --ink-2: #4a4e5a; --ink-3: #8a8e99;
  --hairline: rgba(26,29,36,0.08); --hairline-2: rgba(26,29,36,0.14);
  --navy: #1f2a44; --navy-soft: rgba(31,42,68,0.08);
  --amber: #e89a3c; --amber-ink: #a9581a; --amber-soft: rgba(232,154,60,0.14);
  --red: #d2533a; --red-soft: rgba(210,83,58,0.10);
  --green: #2e8f62; --green-soft: rgba(46,143,98,0.13);
  --shadow-card: 0 1px 0 rgba(255,255,255,0.6) inset, 0 1px 2px rgba(26,29,36,0.04), 0 8px 20px rgba(26,29,36,0.05);
}
[data-theme="dark"] {
  --bg: #0e1118; --bg-2: #131722;
  --surface: #1a1f2c; --surface-2: #202634; --surface-3: #232938;
  --ink: #f1f2f5; --ink-2: #b8bcc8; --ink-3: #7c8090;
  --hairline: rgba(255,255,255,0.07); --hairline-2: rgba(255,255,255,0.14);
  --navy: #2e3d63; --navy-soft: rgba(88,114,180,0.18);
  --amber: #f0a35f; --amber-ink: #f6bd86;
  --red: #ee6b5b; --green: #4cc08a;
}
.pl-root {
  --pl-bg: #F5F3EF; --pl-surface: #FFFFFF; --pl-surface-2: #EEEAE3; --pl-ink: #1C2B4A; --pl-ink-2: #566079;
  --pl-ink-3: #8A90A0; --pl-line: rgba(28,43,74,.11); --pl-line-2: rgba(28,43,74,.2);
  --pl-accent: #E8944A; --pl-accent-ink: #A9581A; --pl-good: #2E8F62; --pl-warn: #C9771F; --pl-bad: #C0392B;
  --pl-break: rgba(28,43,74,.06); --pl-shadow: 0 1px 2px rgba(28,43,74,.06), 0 6px 18px rgba(28,43,74,.07);
  --pl-c1: #3B6FD8; --pl-c2: #D9562B; --pl-c3: #2E9A6A; --pl-c4: #9A4FD0; --pl-c5: #C99A16; --pl-c6: #1F9BB0;
  --pl-c7: #D04E86; --pl-c8: #6B7A2A; --pl-c9: #7A5B3A; --pl-c10: #B0342A; --pl-c11: #5E60CE; --pl-c12: #0F766E;
}
[data-theme="dark"] .pl-root {
  --pl-bg: #10151E; --pl-surface: #19202D; --pl-surface-2: #212A3A; --pl-ink: #E8EBF1; --pl-ink-2: #A8B0C1; --pl-ink-3: #79829A;
  --pl-line: rgba(232,235,241,.10); --pl-line-2: rgba(232,235,241,.2); --pl-accent: #F0A35F; --pl-accent-ink: #F6BD86;
  --pl-good: #4CC08A; --pl-warn: #E9A04B; --pl-bad: #EE6B5B; --pl-break: rgba(232,235,241,.05); --pl-shadow: 0 1px 2px rgba(0,0,0,.3), 0 6px 18px rgba(0,0,0,.25);
  --pl-c1: #7EA2F0; --pl-c2: #F08A62; --pl-c3: #5CC79A; --pl-c4: #BE8BEA; --pl-c5: #E5C252; --pl-c6: #5CC6D8;
  --pl-c7: #EE86B4; --pl-c8: #B3C266; --pl-c9: #C9A27B; --pl-c10: #F07A6E; --pl-c11: #A3A5F2; --pl-c12: #4FC1B4;
}
* { box-sizing: border-box; }
html, body { margin:0; padding:0; min-height: 100vh; font-family: 'Inter', -apple-system, system-ui, sans-serif; color: var(--ink); letter-spacing: -0.01em; -webkit-font-smoothing: antialiased; background: radial-gradient(120% 80% at 50% 0%, var(--surface-2) 0%, var(--bg) 40%, var(--bg-2) 100%); }
.main { padding: 18px 22px 30px; min-width: 0; }
.pl-root { font-size: 14px; }
.topbar { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; margin-bottom: 12px; flex-wrap: wrap; }
.topbar h1 { font-size: 20px; font-weight: 700; letter-spacing: -.01em; margin: 0; line-height: 1.15; display: flex; align-items: center; gap: 8px; color: var(--pl-ink); }
.topbar .sub { font-size: 13px; color: var(--pl-ink-2); margin-top: 3px; }
.topbar-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.section-label { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-3); }
.ibtn { appearance: none; border: 1px solid var(--hairline-2); background: var(--surface); color: var(--ink); font: inherit; font-size: 12px; font-weight: 500; padding: 7px 11px; border-radius: 10px; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; box-shadow: 0 1px 2px rgba(26,29,36,0.04); white-space: nowrap; }
.ibtn:hover { background: var(--surface-2); }
.ibtn .ic { width: 13px; height: 13px; color: var(--ink-2); }
.ibtn.primary { background: var(--navy); color: white; border-color: var(--navy); }
.ibtn.primary .ic { color: white; }
.ibtn.danger { background: var(--red); color: white; border-color: var(--red); }
.ibtn:disabled { opacity: 0.5; cursor: not-allowed; }
.pl-root .num { font-variant-numeric: tabular-nums; }
.pl-root button:focus-visible, .pl-root select:focus-visible, .pl-root input:focus-visible, .pl-card:focus-visible, .pl-job:focus-visible, .pl-dayhead:focus-visible { outline: 2px solid var(--pl-accent); outline-offset: 2px; }

.pl-trial-tag { font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--pl-accent-ink); background: color-mix(in srgb, var(--pl-accent) 16%, transparent); padding: 4px 8px; border-radius: 6px; }
.pl-banner { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; background: var(--amber-soft); border: 1px solid color-mix(in srgb, var(--amber) 40%, transparent); color: var(--amber-ink); border-radius: 14px; padding: 8px 12px; font-size: 13px; font-weight: 500; margin-bottom: 10px; }
.pl-banner .grow { flex: 1; }
.pl-confirm { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; color: var(--ink); font-weight: 600; }

.pl-weekbar { display: flex; align-items: center; gap: 10px 14px; flex-wrap: wrap; margin-bottom: 10px; }
.day-strip { display: flex; align-items: center; gap: 6px; }
.day-strip .nav { appearance: none; border: 1px solid var(--hairline-2); background: var(--surface); color: var(--ink-2); width: 32px; height: 32px; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
.day-strip .nav:hover { background: var(--surface-2); color: var(--navy); }
.pl-weeklabel { display: inline-flex; align-items: center; gap: 7px; padding: 7px 14px; border-radius: 12px; background: var(--navy); color: white; font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
.pl-weekcounts { display: flex; gap: 4px; flex-wrap: wrap; }
.pl-wc { appearance: none; border: 1px solid var(--hairline); background: var(--surface-2); color: var(--ink-3); font: inherit; font-size: 11.5px; padding: 4px 8px; border-radius: 999px; cursor: pointer; }
.pl-wc b { font-weight: 700; margin-left: 2px; }
.pl-wc.has { color: var(--ink-2); background: var(--surface); }
.pl-wc.has b { color: var(--navy); }
[data-theme="dark"] .pl-wc.has b { color: var(--amber); }
.pl-wc:hover { border-color: var(--hairline-2); }
.pl-muted { color: var(--pl-ink-3); font-size: 12px; }
.pl-muted.small, .pl-root .small { font-size: 11px; }

/* ---- From the prototype (v8), classes prefixed pl- ---- */
.pl-seg { display: inline-flex; background: var(--pl-surface-2); border-radius: 12px; padding: 3px; gap: 2px; }
.pl-seg button { border: 0; background: transparent; padding: 6px 14px; border-radius: 9px; cursor: pointer; font: inherit; font-weight: 600; font-size: 13px; color: var(--pl-ink-2); }
.pl-seg button[aria-pressed="true"] { background: var(--pl-surface); color: var(--pl-ink); box-shadow: var(--pl-shadow); }
.pl-btn { border: 1px solid var(--pl-line-2); background: var(--pl-surface); color: var(--pl-ink); padding: 7px 12px; border-radius: 10px; cursor: pointer; font: inherit; font-weight: 600; font-size: 13px; }
.pl-btn:disabled { opacity: .45; cursor: default; }
.pl-hint { color: var(--pl-ink-3); font-size: 12.5px; margin: 0 0 12px; max-width: 75ch; }

/* Week board */
.pl-scroll-x { overflow-x: auto; padding-bottom: 6px; }
.pl-week { display: grid; grid-template-columns: repeat(5, minmax(200px, 1fr)) minmax(150px, .6fr); gap: 12px; min-width: 1150px; align-items: start; }
.pl-daycol { background: var(--pl-surface-2); border-radius: 16px; padding: 10px; min-height: 420px; display: flex; flex-direction: column; gap: 8px; border: 2px solid transparent; transition: border-color .12s, background .12s; }
.pl-daycol.holiday { background: repeating-linear-gradient(135deg, var(--pl-surface-2) 0 10px, color-mix(in srgb, var(--pl-bad) 6%, var(--pl-surface-2)) 10px 20px); }
.pl-daycol.pl-drop-on, .pl-tray.pl-drop-on { border-color: var(--pl-accent); background: color-mix(in srgb, var(--pl-accent) 10%, var(--pl-surface-2)); }
.pl-dayhead { display: grid; gap: 6px; padding: 4px 4px 6px; cursor: pointer; border-radius: 10px; color: var(--pl-ink); }
.pl-dayhead.static { cursor: default; }
.pl-dayhead:not(.static):hover { background: color-mix(in srgb, var(--pl-ink) 5%, transparent); }
.pl-dayhead .t { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.pl-dayhead b { font-size: 14px; }
.pl-dayhead .d { color: var(--pl-ink-3); font-size: 12px; }
.pl-load { height: 6px; border-radius: 4px; background: color-mix(in srgb, var(--pl-ink) 10%, transparent); overflow: hidden; display: block; }
.pl-load i { display: block; height: 100%; border-radius: 4px; background: var(--pl-good); }
.pl-load i.warn { background: var(--pl-warn); } .pl-load i.bad { background: var(--pl-bad); }
.pl-dayhead .meta { font-size: 11.5px; color: var(--pl-ink-2); display: flex; justify-content: space-between; gap: 6px; }
.pl-dayhead .open { font-size: 11.5px; color: var(--pl-accent-ink); font-weight: 600; }
.pl-dayhead .pl-chip.bad { white-space: normal; justify-self: start; }
.pl-card { --c: var(--pl-c1); background: var(--pl-surface); color: var(--pl-ink); border-radius: 14px; padding: 10px 11px 10px 13px; box-shadow: var(--pl-shadow); cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; position: relative; display: grid; gap: 4px; border: 1px solid var(--pl-line); }
.pl-card::before { content: ''; position: absolute; left: 0; top: 10px; bottom: 10px; width: 4px; border-radius: 0 3px 3px 0; background: var(--c); }
.pl-card.src { opacity: .35; }
.pl-card .p { font-weight: 600; font-size: 13.5px; display: flex; justify-content: space-between; gap: 8px; }
.pl-card .q { color: var(--pl-ink-2); font-weight: 600; white-space: nowrap; }
.pl-card .c { color: var(--pl-ink-2); font-size: 12px; }
.pl-card .row { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; margin-top: 2px; }
.pl-card.mini { padding: 7px 9px 7px 12px; min-width: 190px; max-width: 240px; }
.pl-card.mini .p { font-size: 12.5px; }
.pl-chip { font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 999px; background: color-mix(in srgb, var(--pl-ink) 8%, transparent); color: var(--pl-ink-2); white-space: nowrap; }
.pl-chip.good { background: color-mix(in srgb, var(--pl-good) 15%, transparent); color: var(--pl-good); }
.pl-chip.warn { background: color-mix(in srgb, var(--pl-warn) 16%, transparent); color: var(--pl-warn); }
.pl-chip.bad { background: color-mix(in srgb, var(--pl-bad) 14%, transparent); color: var(--pl-bad); }
.pl-chip.pin { background: color-mix(in srgb, var(--pl-accent) 18%, transparent); color: var(--pl-accent-ink); }
.pl-linkbtn { border: 0; background: none; padding: 0; color: var(--pl-accent-ink); font: inherit; font-size: 11.5px; font-weight: 600; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; justify-self: start; }
.pl-ghost { border: 1.5px dashed var(--pl-line-2); border-radius: 12px; padding: 6px 9px; font-size: 11.5px; color: var(--pl-ink-3); }
.pl-daycol.nextweek, .pl-daycol.prevweek { background: transparent; border: 1.5px dashed var(--pl-line-2); }
.pl-week.has-prev { grid-template-columns: minmax(150px, .6fr) repeat(5, minmax(200px, 1fr)) minmax(150px, .6fr); min-width: 1310px; }
.pl-dayhead .meta .carried { color: var(--pl-accent-ink); font-weight: 600; }
.pl-item { font-size: 12px; color: var(--pl-ink-2); padding: 6px 8px; border-radius: 10px; background: var(--pl-surface); border: 1px solid var(--pl-line); }
.pl-item.link { --c: var(--pl-ink-3); font: inherit; font-size: 12px; text-align: left; cursor: pointer; display: grid; gap: 2px; border-left: 4px solid var(--c); }
.pl-item.link:hover { border-color: var(--pl-line-2); border-left-color: var(--c); background: color-mix(in srgb, var(--c) 6%, var(--pl-surface)); }
.pl-item.link .p { color: var(--pl-ink); font-weight: 600; }
.pl-item.link .s { color: var(--pl-ink-3); font-size: 11.5px; }
.pl-drag-ghost { position: fixed; z-index: 500; pointer-events: none; transform: rotate(1.5deg); box-shadow: 0 14px 34px rgba(0,0,0,.22); margin: 0; }
.pl-tray { margin-top: 14px; background: var(--pl-surface); border: 2px solid var(--pl-line); border-radius: 16px; padding: 12px; box-shadow: var(--pl-shadow); }
.pl-tray-head { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; margin-bottom: 8px; }
.pl-tray-cards { display: flex; gap: 8px; flex-wrap: wrap; max-height: 260px; overflow-y: auto; padding: 2px; }

/* Day board — machines as rows, time left to right */
.pl-daybar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; }
.pl-daytabs { display: flex; gap: 6px; flex-wrap: wrap; }
.pl-daytab { border: 1px solid var(--pl-line); background: var(--pl-surface); color: var(--pl-ink); font: inherit; border-radius: 12px; padding: 6px 10px; cursor: pointer; display: grid; gap: 4px; min-width: 92px; text-align: left; }
.pl-daytab[aria-pressed="true"] { border-color: var(--pl-ink); box-shadow: inset 0 0 0 1px var(--pl-ink); }
.pl-weekstep { border-style: dashed; min-width: 74px; background: transparent; }
.pl-weekstep:hover { border-style: solid; background: var(--pl-surface); }
.pl-daytab b { font-size: 12.5px; }
.pl-daytab .pl-load { height: 4px; }
.pl-daywrap { display: grid; grid-template-columns: minmax(0, 1fr) 310px; gap: 14px; align-items: start; }
@media (max-width: 1000px) { .pl-daywrap { grid-template-columns: minmax(0, 1fr); } }
.pl-gridbox { min-width: 0; background: var(--pl-surface); border-radius: 16px; box-shadow: var(--pl-shadow); border: 1px solid var(--pl-line); overflow-x: auto; color: var(--pl-ink); }
.pl-gantt { position: relative; min-width: 880px; }
.pl-lrow { display: grid; grid-template-columns: 172px 46px minmax(0, 1fr) 54px; border-bottom: 1px solid var(--pl-line); }
.pl-rowhead { padding: 3px 8px; display: grid; gap: 1px; align-content: center; border-right: 1px solid var(--pl-line); min-width: 0; background: var(--pl-surface); }
.pl-rowhead .l1, .pl-rowhead .l2 { display: flex; align-items: center; gap: 6px; min-width: 0; }
.pl-rowhead .mn { font-weight: 600; font-size: 12px; line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; }
.pl-rowhead .pc { font-size: 11px; font-weight: 600; color: var(--pl-good); }
.pl-rowhead .pc.warn { color: var(--pl-warn); } .pl-rowhead .pc.bad { color: var(--pl-bad); }
.pl-rowhead select, .pl-rowhead .op { font: inherit; font-size: 11px; color: var(--pl-ink); border: 1px solid var(--pl-line-2); background: var(--pl-surface); border-radius: 6px; padding: 0 4px; flex: 1; min-width: 0; height: 18px; line-height: 16px; }
.pl-rowhead .op { border: 0; padding: 0; color: var(--pl-ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pl-rowhead .op.muted { color: var(--pl-ink-3); font-style: italic; }
.pl-rowhead .op.downlbl { color: var(--pl-bad); font-weight: 600; }
.pl-mini { border: 1px solid var(--pl-line-2); background: var(--pl-surface); border-radius: 5px; padding: 0 5px; font: inherit; font-size: 10px; font-weight: 600; cursor: pointer; color: var(--pl-ink-2); height: 18px; }
/* Edge markers: work carried in (left) / continuing tomorrow (right) */
.pl-edgecell { display: flex; align-items: center; padding: 0 3px; min-width: 0; background: var(--pl-surface); }
.pl-edgecell.in { justify-content: flex-end; border-right: 1px dashed var(--pl-line-2); }
.pl-edgecell.out { justify-content: flex-start; border-left: 1px dashed var(--pl-line-2); }
.pl-edgehead { font-size: 10px; color: var(--pl-ink-3); font-weight: 600; justify-content: center !important; }
.pl-edge { --c: var(--pl-c1); display: inline-flex; align-items: center; gap: 3px; max-width: 100%; height: min(24px, calc(var(--rowh, 40px) - 6px)); padding: 0 6px; border-radius: 999px; font: inherit; font-size: 10.5px; font-weight: 700; white-space: nowrap; cursor: pointer; color: var(--pl-ink); background: color-mix(in srgb, var(--c) 18%, var(--pl-surface)); border: 1.5px dashed color-mix(in srgb, var(--c) 70%, transparent); transition: opacity .15s; }
.pl-edge b { font-size: 10px; background: var(--c); color: var(--pl-surface); border-radius: 999px; padding: 0 5px; line-height: 15px; }
.pl-edge:hover { border-style: solid; }
.pl-edge.on { border-style: solid; box-shadow: 0 0 0 2px var(--pl-ink); }
.pl-edge.dim { opacity: .3; }
.pl-edge.out { border-color: color-mix(in srgb, var(--pl-warn) 75%, transparent); }
.pl-track { position: relative; min-height: 40px; }
.pl-lrow .pl-track { min-height: var(--rowh, 40px); height: var(--rowh, 40px); }
.pl-gantt.tight .pl-job { top: 2px; bottom: 2px; padding: 1px 5px; display: flex; align-items: center; }
.pl-gantt.tight .pl-job .js { display: none; }
.pl-gantt.tight .pl-rowhead { padding-block: 1px; }
.pl-gantt.tiny .pl-rowhead .l2 { display: none; }
.pl-gantt.tiny .pl-job { font-size: 10px; border-radius: 5px; }
/* Pieces of a job split by a break, and the dotted link across the break */
.pl-job.goes-on { border-top-right-radius: 2px; border-bottom-right-radius: 2px; }
.pl-job.cont { border-top-left-radius: 2px; border-bottom-left-radius: 2px; }
.pl-splitlink { --c: var(--pl-c1); position: absolute; top: 50%; height: 0; border-top: 2px dotted color-mix(in srgb, var(--c) 70%, transparent); z-index: 2; pointer-events: none; transition: opacity .15s; }
.pl-splitlink.dim { opacity: .28; }
.pl-splitlink.dragging { z-index: 10; }
.pl-lrow.down .pl-track { background-image: repeating-linear-gradient(45deg, transparent 0 8px, color-mix(in srgb, var(--pl-bad) 10%, transparent) 8px 16px); }
.pl-lrow.can-drop .pl-track { background-color: color-mix(in srgb, var(--pl-accent) 12%, transparent); outline: 2px dashed color-mix(in srgb, var(--pl-accent) 60%, transparent); outline-offset: -3px; }
.pl-lrow.focus .pl-rowhead { box-shadow: inset 3px 0 0 var(--pl-accent); }
.pl-band { position: absolute; top: 0; bottom: 0; background-image: repeating-linear-gradient(135deg, transparent 0 6px, var(--pl-break) 6px 12px); background-color: var(--pl-break); }
.pl-vline { position: absolute; top: 0; bottom: 0; border-left: 1px solid var(--pl-line); }
.pl-timeh { display: grid; grid-template-columns: 172px 46px minmax(0, 1fr) 54px; border-bottom: 1px solid var(--pl-line-2); }
.pl-timeh .pl-track { min-height: 36px; }
.pl-tick { position: absolute; top: 4px; transform: translateX(-50%); font-size: 11px; color: var(--pl-ink-2); font-weight: 600; white-space: nowrap; }
.pl-tick.br { font-size: 9.5px; color: var(--pl-ink-3); font-weight: 500; letter-spacing: .04em; text-transform: uppercase; top: 20px; }
.pl-job { --c: var(--pl-c1); position: absolute; top: 4px; bottom: 4px; border-radius: 7px; padding: 2px 6px; overflow: hidden; cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none;
  background: color-mix(in srgb, var(--c) 17%, var(--pl-surface)); border: 1px solid color-mix(in srgb, var(--c) 55%, transparent); color: var(--pl-ink);
  transition: left .25s ease, width .25s ease, opacity .15s; z-index: 2; font-size: 11px; line-height: 1.2; }
.pl-job .jt { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pl-job .js { color: var(--pl-ink-2); font-size: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pl-job.carried { border-style: dashed; }
.pl-job.to-next { border-right: 3px dashed var(--pl-warn); }
.pl-job.auto { border-style: dotted; border-width: 2px; }
.pl-job.conflict { box-shadow: 0 0 0 2px var(--pl-bad); }
.pl-job.dim { opacity: .28; }
.pl-job.sel { box-shadow: 0 0 0 2px var(--pl-ink); z-index: 3; }
.pl-job.dragging { transition: none; z-index: 10; box-shadow: 0 12px 28px rgba(0,0,0,.25); cursor: grabbing; opacity: 1; }
.pl-insert { position: absolute; top: 4px; bottom: 4px; width: 3px; border-radius: 2px; background: var(--pl-accent); z-index: 9; pointer-events: none; }
svg.pl-flow { position: absolute; left: 0; top: 0; pointer-events: none; z-index: 1; overflow: visible; }
svg.pl-flow path { fill: none; stroke: var(--pl-line-2); stroke-width: 1.5; transition: opacity .15s; }
svg.pl-flow path.on { stroke: var(--c); stroke-width: 2.4; }
svg.pl-flow path.dim { opacity: .12; }
.pl-spill { background: color-mix(in srgb, var(--pl-warn) 9%, var(--pl-surface)); border: 1px dashed color-mix(in srgb, var(--pl-warn) 55%, transparent); border-radius: 14px; padding: 10px 12px; display: grid; gap: 8px; }
.pl-spill h3 { margin: 0; font-size: 13px; color: var(--pl-warn); }
.pl-spill .chips { display: flex; flex-wrap: wrap; gap: 6px; }
.pl-spill .chips span { --c: var(--pl-c1); font-size: 11.5px; padding: 3px 8px; border-radius: 8px; background: var(--pl-surface); border: 1px solid color-mix(in srgb, var(--c) 50%, transparent); cursor: pointer; }
.pl-spillgrp { --c: var(--pl-c1); display: grid; gap: 4px; padding-left: 8px; border-left: 3px solid var(--c); }
.pl-spillgrp .gh { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; }
.pl-spillgrp .gh .pl-linkbtn.on { color: var(--pl-ink); font-size: 12px; text-decoration: none; }
.pl-spillgrp .gh .pl-linkbtn.on:hover { text-decoration: underline; }
.pl-spillgrp .hold { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; font-size: 11px; color: var(--pl-ink-2); }
.pl-panel .pl-spillgrp select { width: auto; padding: 1px 4px; font-size: 11px; border-radius: 6px; }
.pl-spill.held { background: color-mix(in srgb, var(--pl-ink) 4%, var(--pl-surface)); border-color: var(--pl-line-2); }
.pl-spill.held h3 { color: var(--pl-ink-2); }
.pl-oplist .tot { border-top: 1px solid var(--pl-line); padding-top: 4px; font-weight: 600; }
.pl-oplist .otn { font-style: normal; color: var(--pl-accent-ink); font-size: 11px; }
.pl-daypick button:disabled { opacity: .35; cursor: default; }
/* Overtime */
.pl-otband { position: absolute; top: 0; bottom: 0; background: color-mix(in srgb, var(--pl-accent) 16%, transparent); border-left: 1.5px solid color-mix(in srgb, var(--pl-accent) 70%, transparent); pointer-events: none; }
.pl-otband.off { background: repeating-linear-gradient(135deg, transparent 0 5px, color-mix(in srgb, var(--pl-ink) 5%, transparent) 5px 10px); border-left: 0; }
.pl-otband.head { background: color-mix(in srgb, var(--pl-accent) 10%, transparent); }
.pl-tick.ot { color: var(--pl-accent-ink); font-weight: 700; }
.pl-rowhead .pl-otsel { flex: 0 0 auto; width: auto; padding: 0 1px; font-size: 10px; font-weight: 600; color: var(--pl-ink-3); border-radius: 5px; }
.pl-rowhead .pl-otsel.on { color: var(--pl-accent-ink); background: color-mix(in srgb, var(--pl-accent) 16%, var(--pl-surface)); border-color: color-mix(in srgb, var(--pl-accent) 60%, transparent); }
.pl-otall { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--pl-ink-2); margin-left: auto; border: 1px solid var(--pl-line); border-radius: 10px; padding: 4px 8px; background: var(--pl-surface); }
.pl-otall.on { border-color: color-mix(in srgb, var(--pl-accent) 60%, transparent); background: color-mix(in srgb, var(--pl-accent) 10%, var(--pl-surface)); color: var(--pl-accent-ink); }
.pl-otall select { font: inherit; font-size: 12px; color: var(--pl-ink); border: 1px solid var(--pl-line-2); border-radius: 7px; padding: 2px 4px; background: var(--pl-surface); }
.pl-chip.ot { background: color-mix(in srgb, var(--pl-accent) 18%, transparent); color: var(--pl-accent-ink); justify-self: start; }
.pl-edge.held { border-style: dotted; }
/* Last week's leftovers: draggable dashed cards */
.pl-card.carry { border: 1.5px dashed color-mix(in srgb, var(--c) 60%, var(--pl-line-2)); box-shadow: none; padding: 8px 9px 8px 12px; }
.pl-card.carry .p { font-size: 12.5px; }
.pl-card.carry.here { background: color-mix(in srgb, var(--c) 6%, var(--pl-surface)); }
/* Leftover work pulled into overtime */
.pl-card.pull { border: 1.5px dashed color-mix(in srgb, var(--pl-accent) 75%, transparent); box-shadow: none; padding: 8px 9px 8px 12px; background: color-mix(in srgb, var(--pl-accent) 7%, var(--pl-surface)); }
.pl-card.pull .p { font-size: 12.5px; }
.pl-item.link.drag { cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; }
.pl-item.link.drag:focus-visible { outline: 2px solid var(--pl-accent); outline-offset: 2px; }
.pl-item.link .pl-chip { justify-self: start; white-space: normal; }
.pl-job.pulled { background: color-mix(in srgb, var(--c) 22%, color-mix(in srgb, var(--pl-accent) 14%, var(--pl-surface))); border-color: color-mix(in srgb, var(--pl-accent) 75%, transparent); border-style: dashed; }
.pl-job .otb { display: inline-block; font-size: 8.5px; font-weight: 800; letter-spacing: .04em; color: var(--pl-surface); background: var(--pl-accent-ink); border-radius: 4px; padding: 0 3px; margin-right: 4px; line-height: 13px; vertical-align: 1px; }
.pl-spill.pulled { background: color-mix(in srgb, var(--pl-accent) 8%, var(--pl-surface)); border-color: color-mix(in srgb, var(--pl-accent) 55%, transparent); }
.pl-spill.pulled h3 { color: var(--pl-accent-ink); }
.pl-spillgrp .hold + .hold { margin-left: 0; }
.pl-spillgrp .hold.on { color: var(--pl-accent-ink); font-weight: 600; }
.pl-rowhead .pl-otsel.auto { border-style: dashed; }
.pl-card-flat { background: var(--pl-surface); border: 1px solid var(--pl-line); border-radius: 14px; padding: 14px 16px; box-shadow: var(--pl-shadow); font-size: 13px; color: var(--pl-ink-2); }

/* Panel */
.pl-panel { background: var(--pl-surface); color: var(--pl-ink); border-radius: 16px; box-shadow: var(--pl-shadow); border: 1px solid var(--pl-line); padding: 14px; display: grid; gap: 12px; position: sticky; top: 12px; }
.pl-panel h2 { margin: 0; font-size: 15px; text-wrap: balance; }
.pl-panel .sub { color: var(--pl-ink-2); font-size: 12.5px; margin-top: 2px; }
.pl-panel .lbl { font-size: 10.5px; letter-spacing: .07em; text-transform: uppercase; color: var(--pl-ink-3); font-weight: 600; margin-bottom: 5px; }
.pl-kv { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; font-size: 12.5px; margin: 0; }
.pl-kv dt { color: var(--pl-ink-3); } .pl-kv dd { margin: 0; font-weight: 500; }
.pl-flowmap { display: grid; gap: 8px; }
.pl-flowmap .fpart { display: grid; gap: 4px; }
.pl-flowmap .pn { font-size: 12px; font-weight: 600; }
.pl-flowmap .fsteps { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.pl-flowmap .fstep { --c: var(--pl-c1); font: inherit; color: var(--pl-ink); font-size: 11px; padding: 3px 7px; border-radius: 7px; border: 1px solid color-mix(in srgb, var(--c) 45%, transparent); background: color-mix(in srgb, var(--c) 10%, var(--pl-surface)); cursor: pointer; }
.pl-flowmap .fstep.cur { background: var(--c); color: var(--pl-surface); border-color: var(--c); }
.pl-flowmap .fstep.sp { border-style: dashed; color: var(--pl-warn); }
.pl-flowmap .fstep.done { opacity: .55; cursor: default; text-decoration: line-through; }
.pl-flowmap .arrow { color: var(--pl-ink-3); font-size: 11px; }
.pl-panel .actions { display: flex; gap: 8px; flex-wrap: wrap; }
.pl-daypick { display: grid; grid-template-columns: repeat(5, 1fr); gap: 4px; margin-bottom: 4px; }
.pl-daypick button { border: 1px solid var(--pl-line-2); background: var(--pl-surface); border-radius: 8px; padding: 5px 0; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; color: var(--pl-ink-2); position: relative; }
.pl-daypick button[aria-pressed="true"] { background: var(--pl-ink); color: var(--pl-surface); border-color: var(--pl-ink); }
.pl-daypick button i { position: absolute; top: -1px; right: 4px; font-style: normal; color: var(--pl-accent); }
.pl-panel select { font: inherit; color: var(--pl-ink); border: 1px solid var(--pl-line-2); border-radius: 8px; padding: 5px 8px; background: var(--pl-surface); width: 100%; }
.pl-oplist { display: grid; gap: 5px; font-size: 12.5px; }
.pl-oplist div { display: flex; justify-content: space-between; gap: 8px; }
.pl-oplist .muted { color: var(--pl-ink-3); }
.pl-warnbox { font-size: 12px; color: var(--pl-bad); background: color-mix(in srgb, var(--pl-bad) 9%, transparent); border-radius: 10px; padding: 8px 10px; display: grid; gap: 4px; }

/* Toast */
.pl-toast { position: fixed; left: 50%; bottom: calc(18px + env(safe-area-inset-bottom, 0px)); transform: translateX(-50%); background: var(--pl-ink); color: var(--pl-surface); padding: 10px 14px; border-radius: 12px; display: flex; gap: 12px; align-items: center; font-size: 13px; box-shadow: 0 10px 30px rgba(0,0,0,.25); z-index: 400; max-width: calc(100% - 32px); }
.pl-toast button { background: transparent; border: 1px solid color-mix(in srgb, var(--pl-surface) 40%, transparent); color: var(--pl-surface); border-radius: 8px; padding: 4px 10px; cursor: pointer; font: inherit; font-weight: 600; }

/* Operators dialog */
.pl-modal-back { position: fixed; inset: 0; background: rgba(14,17,24,.38); z-index: 450; display: flex; align-items: center; justify-content: center; padding: 16px; }
.pl-modal { background: var(--surface); color: var(--ink); border-radius: 20px; box-shadow: 0 24px 60px rgba(0,0,0,.25); width: min(560px, 100%); max-height: 86vh; display: flex; flex-direction: column; }
.pl-modal-head { display: flex; justify-content: space-between; gap: 12px; padding: 18px 20px 10px; }
.pl-modal-head h2 { margin: 0; font-size: 18px; }
.pl-modal-head .sub { font-size: 12px; color: var(--ink-2); margin-top: 3px; }
.pl-x { appearance: none; border: 0; background: var(--surface-3); color: var(--ink-2); width: 30px; height: 30px; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex: none; }
.pl-ops-list { overflow-y: auto; padding: 4px 20px; display: grid; gap: 6px; }
.pl-ops-row { display: grid; grid-template-columns: minmax(120px, 1fr) 1.3fr; gap: 10px; align-items: center; font-size: 13px; }
.pl-ops-row input { font: inherit; font-size: 13px; color: var(--ink); background: var(--surface-2); border: 1px solid var(--hairline-2); border-radius: 12px; padding: 7px 10px; width: 100%; }
.pl-modal-foot { display: flex; justify-content: flex-end; gap: 8px; padding: 12px 20px 18px; border-top: 1px solid var(--hairline); margin-top: 8px; }

@media (max-width: 860px) {
  .pl-toast { bottom: calc(96px + env(safe-area-inset-bottom, 0px)); }
  .pl-ops-row { grid-template-columns: 1fr; gap: 3px; }
}
@media (prefers-reduced-motion: reduce) { .pl-job, .pl-daycol { transition: none; } }
@media print { .pl-banner, .pl-toast, .pl-tray { display: none; } }
`
