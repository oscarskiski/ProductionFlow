import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Sidebar from '../components/Sidebar'
import TopbarActions from '../components/TopbarActions'
import { useAppData } from '../store/AppDataContext'
import { isoWeek, isoWeekDayToDate, orderSendDate } from '../lib/scheduling'
import { SHIFTS, shiftForDate, timeToMin, comparePriority, INTER_STEP_TRAVEL_MIN } from '../lib/scheduleEngine'
import {
  buildPlannerJobs, planWeek, shiftToMinutes, normaliseTrial, machineOf, isDown, operatorFor,
  spillCount, dayPeak, EMPTY_TRIAL,
} from '../lib/plannerEngine'
import {
  CalendarRange, ChevronLeft, ChevronRight, Undo2, Users, FlaskConical, RotateCcw, ArrowLeft, X,
} from 'lucide-react'

// ============================================================
// Planner (trial) — a read-only "what if" board for the steel week.
// Everything comes from the AppDataContext cache; the user's changes live only
// in this browser's localStorage. NOTHING here writes to the database.
// ============================================================

const TRIAL_KEY = (wk) => `planner.trial.v1.${wk}`
const OPS_KEY = 'planner.trial.operators.v1'
const PPM = 1.2          // pixels per minute on the day board
const AXIS = 58
const COLW = 170
const N_COLORS = 10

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

const toDateStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const fromDateStr = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
const fmtDay = (d) => `${DOW_SHORT[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`
const hhmm = (m) => { const r = Math.round(m); return `${String(Math.floor(r / 60)).padStart(2, '0')}:${String(r % 60).padStart(2, '0')}` }
const fmtDur = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${Math.round(m % 60)} min` : `${Math.round(m)} min`)
const loadClass = (p) => (p > 1 ? 'bad' : p > 0.85 ? 'warn' : '')
const pct = (p) => `${Math.round(p * 100)}%`

// ISO year + week of a date (the ISO year is the year of that week's Thursday).
function isoYearWeek(date) {
  const thu = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const dow = thu.getDay() || 7
  thu.setDate(thu.getDate() + 4 - dow)
  return { year: thu.getFullYear(), week: isoWeek(date) }
}
function addWeeks({ year, week }, delta) {
  const monday = isoWeekDayToDate(year, week, 1)
  monday.setDate(monday.getDate() + delta * 7)
  return isoYearWeek(monday)
}
const weekKeyOf = ({ year, week }) => `${year}-W${String(week).padStart(2, '0')}`

// Steel track start wins; else the order's own prod_week / prod_day.
function plannedStart(o, tracksByOrderId) {
  const t = tracksByOrderId.get(o.id)?.get('steel')
  if (t && t.prod_week != null) return { week: t.prod_week, day: t.prod_day }
  return { week: o.prod_week ?? null, day: o.prod_day ?? null }
}
// prod_day 1–5 = Mon–Fri → 0–4. Missing → Monday; weekend → Friday.
const dayIndexOf = (prodDay) => (prodDay == null ? 0 : Math.max(0, Math.min(4, prodDay - 1)))

// Ship date for the selected planning year. send_week has no year, so pick the
// year that keeps it within half a year of the planned week.
function shipDateFor(o, year, week) {
  if (o.send_week == null || o.send_day == null) return null
  let y = year
  if (o.send_week - week < -26) y = year + 1
  else if (o.send_week - week > 26) y = year - 1
  const s = orderSendDate(o, y)
  return s ? fromDateStr(s) : null
}

function defaultOperators(machines) {
  const out = {}
  for (const m of machines) {
    const hit = /^Welder\s+(.+)$/i.exec(m.name)
    out[m.name] = hit ? [hit[1].trim()] : []
  }
  return out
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
  const weekDates = useMemo(() => [1, 2, 3, 4, 5].map((d) => isoWeekDayToDate(year, week, d)), [year, week])
  const holidayName = useMemo(() => new Map((holidays || []).map((h) => [h.date, h.name || 'Public holiday'])), [holidays])
  const shiftMins = useMemo(() => ({ monThu: shiftToMinutes(SHIFTS.monThu, timeToMin), fri: shiftToMinutes(SHIFTS.fri, timeToMin) }), [])
  const days = useMemo(() => weekDates.map((dt) => ({
    shift: shiftForDate(dt) === SHIFTS.fri ? shiftMins.fri : shiftMins.monThu,
    holiday: holidayName.get(toDateStr(dt)) || false,
  })), [weekDates, holidayName, shiftMins])
  const dayLabel = useCallback((i) => (i < 5 ? fmtDay(weekDates[i]) : 'next week'), [weekDates])

  // ---------- orders ----------
  const openOrders = useMemo(() => (enrichedOrders || []).filter((o) => o.status !== 'completed' && !o.shipped_at), [enrichedOrders])
  const startById = useMemo(() => {
    const m = new Map()
    for (const o of openOrders) m.set(o.id, plannedStart(o, tracksByOrderId))
    return m
  }, [openOrders, tracksByOrderId])
  const weekCounts = useMemo(() => {
    const m = new Map()
    for (const s of startById.values()) if (s.week != null) m.set(s.week, (m.get(s.week) || 0) + 1)
    return m
  }, [startById])
  const boardOrders = useMemo(() => openOrders.filter((o) => startById.get(o.id).week === week), [openOrders, startById, week])
  const unplanned = useMemo(() => openOrders.filter((o) => startById.get(o.id).week == null), [openOrders, startById])
  const suggested = useMemo(() => {
    const m = {}
    for (const o of boardOrders) m[o.id] = dayIndexOf(startById.get(o.id).day)
    return m
  }, [boardOrders, startById])
  const orderById = useMemo(() => new Map(openOrders.map((o) => [o.id, o])), [openOrders])

  // ---------- trial state (per week, localStorage) ----------
  const trial = useMemo(() => trialsByWeek[weekKey] ?? normaliseTrial(readLS(TRIAL_KEY(weekKey))), [trialsByWeek, weekKey])
  const undoStack = undoByWeek[weekKey] || []

  // Orders this board plans: the week's own orders + "not planned" ones the user dropped on a day.
  const relevant = useMemo(() => {
    const pinnedUnplanned = unplanned.filter((o) => trial.pins[o.id] != null)
    return [...boardOrders, ...pinnedUnplanned]
  }, [boardOrders, unplanned, trial.pins])
  const relevantKey = relevant.map((o) => o.id).join(',')

  const shipDate = useMemo(() => {
    const m = {}
    for (const o of relevant) m[o.id] = shipDateFor(o, year, week)
    return m
  }, [relevant, year, week])
  const orderRank = useMemo(() => {
    const list = [...relevant].sort((a, b) => {
      const p = comparePriority(a, b)
      if (p) return p
      const sa = shipDate[a.id]?.getTime() ?? Infinity
      const sb = shipDate[b.id]?.getTime() ?? Infinity
      if (sa !== sb) return sa - sb
      return String(a.kwitasie_nr).localeCompare(String(b.kwitasie_nr))
    })
    return Object.fromEntries(list.map((o, i) => [o.id, i]))
  }, [relevant, shipDate])

  // Units already made per (order, step) — summed qty_done, as ScheduleScreen does.
  const doneByOrderStep = useMemo(() => {
    const m = new Map()
    for (const r of schedule || []) {
      const qd = r.qty_done ?? 0
      if (!r.order_id || !r.machine_step_id || qd <= 0) continue
      const k = `${r.order_id}::${r.machine_step_id}`
      m.set(k, (m.get(k) || 0) + qd)
    }
    return m
  }, [schedule])

  const built = useMemo(() => buildPlannerJobs({
    orders: relevant, productByCode, partsByProduct, stepsByPart, machineByName, doneByOrderStep,
  }), [relevantKey, productByCode, partsByProduct, stepsByPart, machineByName, doneByOrderStep]) // eslint-disable-line react-hooks/exhaustive-deps
  const { jobs, jobsByOrder, routes } = built

  const effDay = useCallback((st, oid) => st.pins[oid] ?? suggested[oid], [suggested])

  // Plan the week for a trial state. Pure and in-memory (a few ms for ~300 jobs).
  const planFor = useCallback((st) => {
    const orderDays = relevant.map((o) => ({ id: o.id, day: effDay(st, o.id) })).filter((x) => x.day != null)
    return planWeek(
      { jobs, jobsByOrder, opsByMachine, machineOrder, orderRank, travel: INTER_STEP_TRAVEL_MIN, state: st },
      days, orderDays,
    )
  }, [jobs, jobsByOrder, opsByMachine, machineOrder, orderRank, relevant, days, effDay])
  const plan = useMemo(() => planFor(trial), [planFor, trial])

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
    const before = spillCount(plan)
    const spillAfter = spillCount(planFor(after))
    setTrialsByWeek((prev) => ({ ...prev, [weekKey]: after }))
    setUndoByWeek((prev) => ({ ...prev, [weekKey]: [...(prev[weekKey] || []), trial].slice(-50) }))
    writeLS(TRIAL_KEY(weekKey), after)
    let extra = ''
    if (spillAfter > before) extra = ` ${spillAfter - before} more job${spillAfter - before === 1 ? '' : 's'} move to the next day.`
    else if (spillAfter < before) extra = ` ${before - spillAfter} fewer job${before - spillAfter === 1 ? '' : 's'} spill over.`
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
  const orderName = useCallback((oid) => {
    const o = orderById.get(oid)
    return o ? `${o.product_name || o.product_code} ×${o.qty}` : oid
  }, [orderById])
  const jobName = useCallback((id) => {
    const j = jobs[id]
    const o = orderById.get(j.order)
    return `${j.part} · ${o?.product_name || o?.product_code || ''}`
  }, [jobs, orderById])

  // Day offset of the ship date from this week's Monday (0–4 this week, 7+ next week).
  const shipOffset = useCallback((oid) => {
    const s = shipDate[oid]
    if (!s) return null
    return Math.round((s - weekDates[0]) / 86400000)
  }, [shipDate, weekDates])

  const orderStatus = useCallback((oid) => {
    const route = routes[oid]
    if (route && route.status === 'noRouting') return { cls: '', text: 'No routing' }
    if (route && route.status === 'noProduct') return { cls: '', text: 'No routing (unknown product)' }
    if (route && route.status === 'done') return { cls: 'good', text: 'Production done' }
    const f = plan.finish[oid]
    const so = shipOffset(oid)
    if (f == null || f < 0) return { cls: '', text: 'Not running' }
    if (f >= 5) {
      if (so != null && so <= 7) return { cls: 'bad', text: 'Late · runs into next week' }
      return { cls: 'warn', text: 'Runs into next week' }
    }
    if (so != null && f >= so) return { cls: 'bad', text: `Late · done ${DAY_SHORT[f]}, ships ${shipDate[oid] ? fmtDay(shipDate[oid]).split(' ')[0] : '?'}` }
    if (f > effDay(trial, oid)) return { cls: 'warn', text: `Runs until ${DAY_SHORT[f]}` }
    return { cls: 'good', text: 'On time' }
  }, [routes, plan, shipOffset, shipDate, effDay, trial])

  const colorOf = useCallback((oid) => `var(--pl-c${((orderRank[oid] ?? 0) % N_COLORS) + 1})`, [orderRank])

  // ---------- actions ----------
  const moveOrder = useCallback((oid, d) => {
    if (d === 'tray') {
      if (trial.pins[oid] == null || suggested[oid] != null) return
      commit((s) => { delete s.pins[oid] }, `${orderName(oid)} is back in "Not planned yet".`)
      return
    }
    if (effDay(trial, oid) === d) return
    commit((s) => { if (suggested[oid] === d) delete s.pins[oid]; else s.pins[oid] = d },
      `${orderName(oid)} now starts ${DAY_SHORT[d]}.`)
  }, [trial, suggested, effDay, commit, orderName])

  const resetPin = useCallback((oid) => {
    commit((s) => { delete s.pins[oid] }, suggested[oid] != null ? `${orderName(oid)} is back on its suggested day.` : `${orderName(oid)} is back in "Not planned yet".`)
  }, [commit, suggested, orderName])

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

  const setDayOp = useCallback((m, name) => {
    commit((s) => { s.dayOps[`${dayIdx}:${m}`] = name }, `${name} runs ${m} on ${DAY_SHORT[dayIdx]}.`)
  }, [dayIdx, commit])
  const setJobOp = useCallback((id, name) => {
    commit((s) => { if (name) s.jobOps[id] = name; else delete s.jobOps[id] }, name ? `${name} does ${jobs[id].part}.` : 'Job operator reset.')
  }, [commit, jobs])

  const nudge = useCallback((dir) => {
    const r = plan.days[dayIdx]
    const id = selJob
    if (!r || !id || !r.where[id]) return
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

  // ---------- pointer drag (mouse, pen, touch) ----------
  const actionsRef = useRef({})
  useEffect(() => {
    actionsRef.current = { moveOrder, placeJob, openDay, effDay, trial, jobs }
  }, [moveOrder, placeJob, openDay, effDay, trial, jobs])

  const onCardPointerDown = (e, oid) => {
    if (e.button !== 0 || e.target.closest('button, select, input')) return
    const el = e.currentTarget
    const drag = { el, x0: e.clientX, y0: e.clientY, moved: false, oid, target: null }
    try { el.setPointerCapture(e.pointerId) } catch { /* old browsers */ }
    const move = (ev) => {
      const dx = ev.clientX - drag.x0, dy = ev.clientY - drag.y0
      if (!drag.moved && Math.hypot(dx, dy) < 5) return
      if (!drag.moved) {
        drag.moved = true
        const r = el.getBoundingClientRect()
        drag.ghost = el.cloneNode(true)
        drag.ghost.classList.add('pl-drag-ghost')
        Object.assign(drag.ghost.style, { width: `${r.width}px`, left: `${r.left}px`, top: `${r.top}px` })
        document.body.appendChild(drag.ghost)
        el.classList.add('src')
      }
      drag.ghost.style.transform = `translate(${dx}px, ${dy}px) rotate(1.5deg)`
      const col = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-pl-drop]')
      document.querySelectorAll('.pl-drop-on').forEach((c) => c !== col && c.classList.remove('pl-drop-on'))
      col?.classList.add('pl-drop-on')
      drag.target = col ? col.dataset.plDrop : null
    }
    const end = (ev) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', end)
      el.removeEventListener('pointercancel', end)
      drag.ghost?.remove()
      el.classList.remove('src')
      document.querySelectorAll('.pl-drop-on').forEach((c) => c.classList.remove('pl-drop-on'))
      const A = actionsRef.current
      if (ev.type === 'pointercancel') return
      if (!drag.moved) {
        const d = A.effDay(A.trial, oid)
        if (d != null) A.openDay(d, oid)
        return
      }
      if (drag.target == null) return
      A.moveOrder(oid, drag.target === 'tray' ? 'tray' : Number(drag.target))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', end)
    el.addEventListener('pointercancel', end)
  }

  const onJobPointerDown = (e, id) => {
    if (e.button !== 0) return
    const el = e.currentTarget
    const drag = { el, y0: e.clientY, cx0: e.clientX, moved: false, id }
    try { el.setPointerCapture(e.pointerId) } catch { /* old browsers */ }
    const A0 = actionsRef.current
    const move = (ev) => {
      const dx = ev.clientX - drag.cx0, dy = ev.clientY - drag.y0
      if (!drag.moved && Math.hypot(dx, dy) < 5) return
      if (!drag.moved) {
        drag.moved = true
        el.classList.add('dragging')
        el.style.pointerEvents = 'none'
        drag.top0 = parseFloat(el.style.top)
        drag.home = el.parentElement
        drag.lane = drag.home
        drag.line = document.createElement('div')
        drag.line.className = 'pl-insert'
        drag.home.appendChild(drag.line)
        const alts = A0.jobs[id]?.alts || []
        if (alts.length > 1) {
          document.querySelectorAll('.pl-lane').forEach((l) => {
            if (l !== drag.home && alts.includes(l.dataset.lane) && !l.classList.contains('down')) l.classList.add('can-drop')
          })
        }
      }
      // Sideways: only onto a machine that can do this step.
      const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.pl-lane')
      if (over && (over === drag.home || over.classList.contains('can-drop')) && over !== drag.lane) {
        drag.lane = over
        over.appendChild(drag.line)
      }
      el.style.transform = `translateX(${drag.lane.offsetLeft - drag.home.offsetLeft}px)`
      const top = Math.max(0, drag.top0 + dy)
      el.style.top = `${top}px`
      const mid = top + el.offsetHeight / 2
      const sibs = [...drag.lane.querySelectorAll('.pl-job')].filter((s) => s !== el)
        .map((s) => ({ id: s.dataset.job, top: parseFloat(s.style.top), h: s.offsetHeight })).sort((a, b) => a.top - b.top)
      const next = sibs.find((s) => s.top + s.h / 2 > mid)
      drag.before = next ? next.id : null
      const prev = next ? sibs[sibs.indexOf(next) - 1] : sibs[sibs.length - 1]
      const lineY = next ? (prev ? (prev.top + prev.h + next.top) / 2 : next.top - 4) : (prev ? prev.top + prev.h + 3 : 0)
      drag.line.style.top = `${lineY}px`
    }
    const end = (ev) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', end)
      el.removeEventListener('pointercancel', end)
      drag.line?.remove()
      document.querySelectorAll('.pl-lane.can-drop').forEach((l) => l.classList.remove('can-drop'))
      el.classList.remove('dragging')
      el.style.pointerEvents = ''
      el.style.transform = ''
      if (drag.top0 != null) el.style.top = `${drag.top0}px`
      const A = actionsRef.current
      if (ev.type === 'pointercancel') return
      if (!drag.moved) {
        setSelJob(id)
        setSelOrder(A.jobs[id]?.order ?? null)
        return
      }
      A.placeJob(id, drag.before, drag.lane?.dataset.lane)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', end)
    el.addEventListener('pointercancel', end)
  }

  // ---------- render ----------
  const surrounding = useMemo(() => [-3, -2, -1, 1, 2, 3, 4].map((k) => {
    const w = addWeeks(yw, k)
    return { ...w, k, count: weekCounts.get(w.week) || 0 }
  }), [yw, weekCounts])
  const weekRangeLabel = `Week ${week} · ${weekDates[0].getDate()} ${MONTHS[weekDates[0].getMonth()]} – ${weekDates[4].getDate()} ${MONTHS[weekDates[4].getMonth()]} ${weekDates[4].getFullYear()}`
  const isThisWeek = weekKey === weekKeyOf(isoYearWeek(today))
  const changedCount = Object.keys(trial.pins).length + Object.keys(trial.assign).length + Object.keys(trial.down).length +
    Object.values(trial.queues).reduce((s, q) => s + Object.keys(q || {}).length, 0) + Object.keys(trial.dayOps).length + Object.keys(trial.jobOps).length

  return (
    <>
      <style>{styles}</style>
      <div className="app">
        <Sidebar />
        <main className="main">
          <div className="topbar">
            <div>
              <h1>Planner <span className="pl-trial-tag">trial</span></h1>
              <div className="sub">Try a different week plan — drag orders between days and jobs between machines</div>
            </div>
            <div className="topbar-actions">
              <button type="button" className="ibtn" onClick={openOps}><Users size={13} strokeWidth={2} className="ic" /> Operators</button>
              <button type="button" className="ibtn" onClick={undo} disabled={!undoStack.length} title="Undo (Ctrl+Z)">
                <Undo2 size={13} strokeWidth={2} className="ic" /> Undo
              </button>
              <TopbarActions />
            </div>
          </div>

          <div className="pl-banner" role="note">
            <FlaskConical size={16} strokeWidth={2} />
            <span>Trial — your changes are only kept on this device and are not saved to the factory schedule.</span>
            <span className="grow" />
            {confirmClear ? (
              <span className="pl-confirm">
                Clear all your trial changes for week {week}?
                <button type="button" className="ibtn danger" onClick={clearWeek}>Clear</button>
                <button type="button" className="ibtn" onClick={() => setConfirmClear(false)}>Keep</button>
              </span>
            ) : (
              <button type="button" className="ibtn" onClick={() => setConfirmClear(true)} disabled={changedCount === 0}>
                <RotateCcw size={13} strokeWidth={2} className="ic" /> Clear my trial changes for this week
              </button>
            )}
          </div>

          <div className="pl-weekbar">
            <div className="day-strip">
              <button type="button" className="nav" aria-label="Previous week" onClick={() => goWeek(addWeeks(yw, -1))}><ChevronLeft size={16} /></button>
              <div className="pl-weeklabel"><CalendarRange size={14} strokeWidth={2} /> {weekRangeLabel}</div>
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
            <div className="week-tabs pl-seg" role="group" aria-label="View">
              <button type="button" className="week-tab" aria-pressed={view === 'week'} onClick={() => setView('week')}>Week</button>
              <button type="button" className="week-tab" aria-pressed={view === 'day'} onClick={() => setView('day')}>Day</button>
            </div>
          </div>

          {view === 'week' ? (
            <WeekBoard
              {...{ plan, days, weekDates, relevant, boardOrders, unplanned, trial, suggested, effDay, orderStatus, colorOf,
                shipDate, routes, jobs, orderById, orderName, dayLabel, onCardPointerDown, openDay, resetPin, moveOrder, machineOrder }}
            />
          ) : (
            <DayBoard
              {...{ plan, days, dayIdx, setDayIdx, weekDates, trial, jobs, routes, orderById, colorOf, opsByMachine, allOperators,
                selOrder, selJob, setSelOrder, setSelJob, jobName, orderStatus, shipDate, dayLabel, onJobPointerDown,
                toggleDown, setDayOp, setJobOp, placeJob, nudge, setView }}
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
  plan, days, weekDates, relevant, unplanned, trial, suggested, effDay, orderStatus, colorOf,
  shipDate, routes, jobs, orderName, onCardPointerDown, openDay, resetPin, moveOrder, machineOrder,
}) {
  const byDay = [[], [], [], [], []]
  for (const o of relevant) {
    const d = effDay(trial, o.id)
    if (d != null && byDay[d]) byDay[d].push(o)
  }
  const nw = plan.nextWeek
  const nwOrders = [...new Set(nw.map((id) => jobs[id]?.order).filter(Boolean))]
  const trayOrders = unplanned.filter((o) => trial.pins[o.id] == null)

  const onCardKey = (e, oid) => {
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      const d = (effDay(trial, oid) ?? 0) + (e.key === 'ArrowLeft' ? -1 : 1)
      if (d >= 0 && d <= 4) moveOrder(oid, d)
    } else if (e.key === 'Enter') {
      const d = effDay(trial, oid)
      if (d != null) openDay(d, oid)
    }
  }

  const card = (o) => {
    const st = orderStatus(o.id)
    const sugg = suggested[o.id]
    const pinned = trial.pins[o.id] != null && trial.pins[o.id] !== sugg
    const route = routes[o.id]
    const nJobs = route ? route.parts.reduce((s, p) => s + p.steps.filter((x) => x.job).length, 0) : 0
    return (
      <div key={o.id} className="pl-card" tabIndex={0} style={{ '--c': colorOf(o.id) }}
        aria-label={`${o.product_name} ${o.qty}, drag to another day`}
        onPointerDown={(e) => onCardPointerDown(e, o.id)} onKeyDown={(e) => onCardKey(e, o.id)}>
        <div className="p"><span>{o.product_name || o.product_code}</span><span className="q num">×{o.qty}</span></div>
        <div className="c">{o.customer_name || o.customer_code || '—'} · {o.kwitasie_nr}{nJobs ? ` · ${nJobs} jobs` : ''}</div>
        <div className="row">
          {shipDate[o.id] ? <span className="pl-chip num">Ships {fmtDay(shipDate[o.id])}</span> : <span className="pl-chip">No ship date</span>}
          <span className={`pl-chip ${st.cls}`}>{st.text}</span>
        </div>
        {pinned && (
          <div className="row">
            <span className="pl-chip pin">Moved by you{sugg != null ? ` · suggested ${DAY_SHORT[sugg]}` : ''}</span>
            <button type="button" className="pl-link" onClick={() => resetPin(o.id)}>Reset</button>
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <p className="pl-hint">Each order sits on the day it starts. The suggested day comes from the factory schedule; drag a card to another day to plan it yourself. Click a card or a day to see every machine, operator and part for that day.</p>
      <div className="pl-scroll-x">
        <div className="pl-week">
          {weekDates.map((dt, d) => {
            const r = plan.days[d]
            const peak = dayPeak(r)
            const ghosts = relevant.filter((o) => trial.pins[o.id] != null && trial.pins[o.id] !== d && suggested[o.id] === d)
            const downs = Object.keys(trial.down).filter((k) => k.startsWith(`${d}:`)).map((k) => k.slice(String(d).length + 1))
            downs.sort((a, b) => machineOrder.indexOf(a) - machineOrder.indexOf(b))
            return (
              <section key={d} className={`pl-daycol ${days[d].holiday ? 'holiday' : ''}`} data-pl-drop={d}>
                <div className="pl-dayhead" role="button" tabIndex={0} onClick={() => openDay(d)} onKeyDown={(e) => e.key === 'Enter' && openDay(d)} title={`Open ${DAY_SHORT[d]} on the day board`}>
                  <div className="t"><b>{DAY_SHORT[d]}</b><span className="d num">{dt.getDate()} {MONTHS[dt.getMonth()]}</span></div>
                  {days[d].holiday ? (
                    <span className="pl-chip bad">{days[d].holiday} — no work</span>
                  ) : (
                    <>
                      <div className="pl-load" title="Busiest machine"><i className={loadClass(peak)} style={{ width: `${Math.min(100, peak * 100)}%` }} /></div>
                      <div className="meta num"><span>Busiest machine {pct(peak)}</span><span>{r.carry.length ? `${r.carry.length} jobs move on` : ''}</span></div>
                    </>
                  )}
                  {days[d].holiday && r.carry.length > 0 && <div className="meta num"><span>{r.carry.length} jobs move on</span></div>}
                  {downs.length > 0 && <div className="row">{downs.map((m) => <span key={m} className="pl-chip bad">{m} down</span>)}</div>}
                  <span className="open">Open day →</span>
                </div>
                {byDay[d].map(card)}
                {ghosts.map((o) => <div key={`g-${o.id}`} className="pl-ghost">Suggested here: {orderName(o.id)}</div>)}
              </section>
            )
          })}
          <section className="pl-daycol nextweek">
            <div className="pl-dayhead static">
              <div className="t"><b>Next week</b></div>
              <div className="meta"><span>{nw.length ? `${nw.length} jobs spill over` : 'Nothing spills over'}</span></div>
            </div>
            {nwOrders.map((oid) => (
              <div key={oid} className="pl-item">{orderName(oid)} · {nw.filter((id) => jobs[id]?.order === oid).length} jobs</div>
            ))}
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
              <div key={o.id} className="pl-card mini" tabIndex={0} style={{ '--c': 'var(--ink-3)' }}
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
  plan, days, dayIdx, setDayIdx, weekDates, trial, jobs, routes, orderById, colorOf, opsByMachine, allOperators,
  selOrder, selJob, setSelOrder, setSelJob, jobName, orderStatus, shipDate, dayLabel, onJobPointerDown,
  toggleDown, setDayOp, setJobOp, placeJob, nudge, setView,
}) {
  const d = dayIdx
  const r = plan.days[d]
  const sh = r.sh || days[d].shift
  const H = (sh.end - sh.start) * PPM
  const y = (min) => (min - sh.start) * PPM

  const tabs = (
    <div className="pl-daytabs">
      {weekDates.map((dt, i) => {
        const p = dayPeak(plan.days[i])
        return (
          <button type="button" key={i} className="pl-daytab" aria-pressed={i === d} onClick={() => { setDayIdx(i); setSelJob(null) }}>
            <b>{fmtDay(dt)}</b>
            {days[i].holiday
              ? <span className="pl-muted small">{days[i].holiday}</span>
              : <span className="pl-load"><i className={loadClass(p)} style={{ width: `${Math.min(100, p * 100)}%` }} /></span>}
          </button>
        )
      })}
    </div>
  )
  const bar = (
    <div className="pl-daybar">
      <button type="button" className="ibtn" onClick={() => setView('week')}><ArrowLeft size={13} strokeWidth={2} className="ic" /> Week</button>
      {tabs}
    </div>
  )

  const spillBox = r.carry.length > 0 && (
    <div className="pl-spill">
      <h3>{r.carry.length} job{r.carry.length === 1 ? '' : 's'} don&apos;t fit and move{r.carry.length === 1 ? 's' : ''} to {dayLabel(d + 1)}</h3>
      <div className="chips">
        {r.carry.slice(0, 80).map((id) => (
          <span key={id} style={{ '--c': colorOf(jobs[id].order) }}>
            {jobName(id)} — {machineOf(trial, jobs[id])}{r.noMachine.has(id) ? ' (machine down)' : ''}{r.placed[id]?.partial ? ' (rest of it)' : ''}
          </span>
        ))}
        {r.carry.length > 80 && <span>+ {r.carry.length - 80} more</span>}
      </div>
    </div>
  )

  if (days[d].holiday) {
    return (
      <>
        {bar}
        <div className="pl-card-flat">{fmtDay(weekDates[d])} is a public holiday ({days[d].holiday}). There is no shift, so everything planned for today moves to the next work day.</div>
        {spillBox}
      </>
    )
  }
  if (!r.mids.length) {
    return (
      <>
        {bar}
        <p className="pl-hint">Nothing is planned on {DAY_SHORT[d]}. Drag an order onto this day in the week view.</p>
      </>
    )
  }

  const W = AXIS + r.mids.length * COLW
  const conflictIds = new Set(r.conflicts.flatMap((c) => [c.a, c.b]))
  const prevDayName = d > 0 ? DAY_SHORT[d - 1] : 'earlier'

  const ticks = []
  for (let t = Math.ceil(sh.start / 30) * 30; t <= sh.end; t += 30) ticks.push(<div key={t} className={`pl-tick num ${t % 60 ? '' : 'h'}`} style={{ top: y(t) }}>{hhmm(t)}</div>)
  if (sh.end % 30) ticks.push(<div key="end" className="pl-tick num h" style={{ top: y(sh.end) }}>{hhmm(sh.end)}</div>)
  const bands = sh.breaks.map((b) => (
    <div key={b[0]} className="pl-band" style={{ top: y(b[0]), height: (b[1] - b[0]) * PPM }} title={`${b[2] || 'Break'} ${hhmm(b[0])}–${hhmm(b[1])}`} />
  ))
  const hlines = []
  for (let t = Math.ceil(sh.start / 60) * 60; t < sh.end; t += 60) hlines.push(<div key={t} className="pl-hline" style={{ top: y(t) }} />)

  const cx = (m) => AXIS + r.mids.indexOf(m) * COLW + COLW / 2
  const paths = []
  for (const id of Object.keys(r.placed)) {
    for (const pid of jobs[id].preds) {
      if (!r.placed[pid]) continue
      const a = r.placed[pid], b = r.placed[id], o = jobs[id].order
      const x1 = cx(r.where[pid]), y1 = y(a.end), x2 = cx(r.where[id]), y2 = y(b.start)
      const bend = Math.max(24, Math.abs(y2 - y1) / 2)
      const on = selOrder === o, dim = selOrder && !on
      paths.push(<path key={`${pid}>${id}`} className={`${on ? 'on' : ''} ${dim ? 'dim' : ''}`} style={{ '--c': colorOf(o) }}
        d={`M${x1} ${y1} C${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`} />)
    }
  }

  return (
    <>
      {bar}
      <p className="pl-hint">Drag a job up to run it earlier; everything after it shifts down and what no longer fits moves to the next day. Jobs with alternative machines can be dragged sideways onto one (it lights up). &quot;Mark down&quot; a machine to see the plan adapt. Click a job to follow its order through the factory.</p>
      <div className="pl-daywrap">
        <div>
          <div className="pl-gridbox">
            <div className="pl-grid" style={{ width: W }}>
              <div className="pl-colheads">
                <div className="axis-h" style={{ width: AXIS }} />
                {r.mids.map((m) => {
                  const u = r.util[m] || 0
                  const down = isDown(trial, d, m)
                  const ops = opsByMachine[m] || []
                  const op = trial.dayOps[`${d}:${m}`] || ops[0] || ''
                  let opCtl
                  if (down) opCtl = <div className="op downlbl">Down today</div>
                  else if (ops.length > 1 || (op && !ops.includes(op))) {
                    const options = [...new Set([...ops, op].filter(Boolean))]
                    opCtl = (
                      <select value={op} aria-label={`Operator on ${m}`} onChange={(e) => setDayOp(m, e.target.value)}>
                        {options.map((o) => <option key={o} value={o}>{o}</option>)}
                      </select>
                    )
                  } else if (op) opCtl = <div className="op" title="Regular operator">{op}</div>
                  else opCtl = <div className="op muted" title="Set operators with the Operators button">No operator set</div>
                  return (
                    <div key={m} className="pl-colhead" style={{ width: COLW }}>
                      <div className="mn">{m}</div>
                      {opCtl}
                      <div className="pl-load"><i className={loadClass(u)} style={{ width: `${Math.min(100, u * 100)}%` }} /></div>
                      <div className="u num"><span>{pct(u)} busy</span><button type="button" className="pl-mini" onClick={() => toggleDown(m)}>{down ? 'Back in action' : 'Mark down'}</button></div>
                    </div>
                  )
                })}
              </div>
              <div className="pl-body">
                <div className="pl-axis" style={{ width: AXIS, height: H }}>{ticks}</div>
                {r.mids.map((m) => (
                  <div key={m} className={`pl-lane ${isDown(trial, d, m) ? 'down' : ''}`} data-lane={m} style={{ width: COLW, height: H }}>
                    {bands}{hlines}
                    {r.queue[m].filter((id) => r.placed[id]).map((id) => {
                      const j = jobs[id], p = r.placed[id]
                      const o = orderById.get(j.order)
                      const h = Math.max(22, (p.end - p.start) * PPM - 2)
                      const cls = ['pl-job', r.carriedIn.has(id) ? 'carried' : '', conflictIds.has(id) ? 'conflict' : '', r.moved.has(id) ? 'auto' : '',
                        selOrder && j.order !== selOrder ? 'dim' : '', selJob === id ? 'sel' : ''].join(' ')
                      const op = operatorFor(trial, opsByMachine, d, id, m)
                      return (
                        <div key={id} className={cls} tabIndex={0} data-job={id} style={{ '--c': colorOf(j.order), top: y(p.start), height: h }}
                          aria-label={`${jobName(id)}, ${hhmm(p.start)} to ${hhmm(p.end)}`}
                          title={`${jobName(id)} · ${o?.kwitasie_nr || ''}\n${hhmm(p.start)}–${hhmm(p.end)} · ${j.units} pcs`}
                          onPointerDown={(e) => onJobPointerDown(e, id)}
                          onKeyDown={(e) => { if (e.key === 'Enter') { setSelJob(id); setSelOrder(j.order) } }}>
                          <div className="jt">{jobName(id)}</div>
                          {h > 34 && <div className="js num">{hhmm(p.start)}–{hhmm(p.end)} · {j.units} pcs{p.partial ? ' · continues' : ''}</div>}
                          {h > 50 && (
                            <div className="js">
                              {op || 'No operator'}
                              {r.moved.has(id) ? ` · from ${machineOf(trial, j)}` : r.carriedIn.has(id) ? ` · from ${prevDayName}` : ''}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                ))}
                <svg className="pl-flow" width={W} height={H} aria-hidden="true">{paths}</svg>
              </div>
            </div>
          </div>
          {spillBox}
        </div>
        <aside className="pl-panel">
          <Panel {...{ r, d, trial, jobs, routes, orderById, colorOf, opsByMachine, allOperators, selOrder, selJob, setSelOrder, setSelJob,
            jobName, orderStatus, shipDate, dayLabel, setJobOp, placeJob, nudge, weekDates }} />
        </aside>
      </div>
    </>
  )
}

function FlowMap({ oid, r, curJob, routes, jobs, trial, orderById, colorOf, setSelJob, setSelOrder }) {
  const route = routes[oid]
  const o = orderById.get(oid)
  if (!route || !route.parts.length) return <div className="pl-muted">This product has no parts or machine steps yet.</div>
  return (
    <div className="pl-flowmap">
      {route.parts.map((part, pi) => (
        <div key={pi} className="fpart">
          <div className="pn">{part.name} <span className="pl-chip num">{part.units} pcs</span>{part.asm && <span className="pl-chip">waits for all parts</span>}</div>
          <div className="fsteps">
            {part.steps.length === 0 && <span className="pl-muted small">no machine steps</span>}
            {part.steps.map((s, si) => {
              const id = s.job
              const m = id ? ((r && r.where[id]) || machineOf(trial, jobs[id])) : s.machine
              let when = ''
              if (!id) when = s.reason === 'done' ? 'done' : 'no time set'
              else if (r && r.placed[id]) when = hhmm(r.placed[id].start)
              else if (r && r.spilled.has(id)) when = 'later'
              return (
                <span key={s.stepId} style={{ display: 'contents' }}>
                  {si > 0 && <span className="arrow">→</span>}
                  <button type="button" className={`fstep ${id && id === curJob ? 'cur' : ''} ${id && r && r.spilled.has(id) ? 'sp' : ''} ${!id ? 'done' : ''}`}
                    style={{ '--c': colorOf(oid) }} title={m} disabled={!id}
                    onClick={() => { if (id) { setSelJob(id); setSelOrder(oid) } }}>
                    {m}{when && <span className="num"> {when}</span>}
                  </button>
                </span>
              )
            })}
          </div>
        </div>
      ))}
      {o && route.status === 'done' && <div className="pl-muted small">Every step is already done on the floor.</div>}
    </div>
  )
}

function Panel({
  r, d, trial, jobs, routes, orderById, colorOf, opsByMachine, allOperators, selOrder, selJob, setSelOrder, setSelJob,
  jobName, orderStatus, shipDate, setJobOp, placeJob, nudge, weekDates,
}) {
  const flowProps = { routes, jobs, trial, orderById, colorOf, setSelJob, setSelOrder }
  const clear = <button type="button" className="pl-link" onClick={() => { setSelJob(null); setSelOrder(null) }}>Clear selection</button>

  if (selJob && jobs[selJob]) {
    const j = jobs[selJob]
    const o = orderById.get(j.order)
    const p = r.placed[selJob]
    const m = r.where[selJob] || machineOf(trial, j)
    const ops = opsByMachine[m] || []
    const dayDefault = trial.dayOps[`${d}:${m}`] || ops[0] || ''
    const op = operatorFor(trial, opsByMachine, d, selJob, m)
    const others = allOperators.filter((x) => !ops.includes(x))
    return (
      <>
        <div>
          <h2>{jobName(selJob)}</h2>
          <div className="sub">{o?.customer_name || o?.customer_code || '—'} · {o?.kwitasie_nr}{shipDate[j.order] ? ` · ships ${fmtDay(shipDate[j.order])}` : ''}</div>
        </div>
        <dl className="pl-kv num">
          <dt>Machine</dt><dd>{m}{j.unknownMachine ? ' (not in machine list)' : ''}</dd>
          <dt>Step</dt><dd>{j.si + 1} of {j.nSteps}</dd>
          <dt>Time</dt><dd>{p ? `${hhmm(p.start)} – ${hhmm(p.end)}${p.partial ? ' (continues next day)' : ''}` : 'Moves to the next day'}</dd>
          <dt>Work</dt><dd>{fmtDur(j.dur)} ({j.units} pcs × {j.secs}s{j.setup ? ` + ${j.setup} min setup` : ''})</dd>
        </dl>
        <div>
          <div className="lbl">Operator</div>
          {ops.length || others.length ? (
            <select value={trial.jobOps[selJob] || ''} aria-label="Operator for this job" onChange={(e) => setJobOp(selJob, e.target.value)}>
              <option value="">{dayDefault ? `${dayDefault} (machine default)` : 'No operator set'}</option>
              {ops.filter((x) => x !== dayDefault).map((x) => <option key={x} value={x}>{x}</option>)}
              {others.length > 0 && (
                <optgroup label="Other operators">
                  {others.map((x) => <option key={x} value={x}>{x}</option>)}
                </optgroup>
              )}
            </select>
          ) : <div className="sub">No operator set — use the Operators button.</div>}
          {op && trial.jobOps[selJob] && <div className="sub">Just this job goes to {op}.</div>}
        </div>
        {j.alts.length > 1 && (
          <div>
            <div className="lbl">Machine</div>
            <select value={m} aria-label="Machine for this job" onChange={(e) => placeJob(selJob, null, e.target.value)}>
              {j.alts.map((a) => <option key={a} value={a} disabled={isDown(trial, d, a)}>{a}{isDown(trial, d, a) ? ' (down)' : ''}</option>)}
            </select>
            {r.moved.has(selJob) && <div className="sub">Moved here because {machineOf(trial, j)} is down.</div>}
          </div>
        )}
        <div className="actions">
          <button type="button" className="ibtn" disabled={!p} onClick={() => nudge(-1)}>Run earlier</button>
          <button type="button" className="ibtn" disabled={!p} onClick={() => nudge(1)}>Run later</button>
        </div>
        <div><div className="lbl">This order through the factory</div><FlowMap oid={j.order} r={r} curJob={selJob} {...flowProps} /></div>
        {clear}
      </>
    )
  }

  if (selOrder && orderById.get(selOrder)) {
    const o = orderById.get(selOrder)
    const st = orderStatus(selOrder)
    return (
      <>
        <div><h2>{o.product_name || o.product_code} ×{o.qty}</h2><div className="sub">{o.customer_name || o.customer_code || '—'} · {o.kwitasie_nr}</div></div>
        <div className="row">
          {shipDate[selOrder] ? <span className="pl-chip num">Ships {fmtDay(shipDate[selOrder])}</span> : <span className="pl-chip">No ship date</span>}
          <span className={`pl-chip ${st.cls}`}>{st.text}</span>
        </div>
        <div><div className="lbl">Parts and machine steps</div><FlowMap oid={selOrder} r={r} curJob={null} {...flowProps} /></div>
        {clear}
      </>
    )
  }

  const ops = Object.entries(r.byOp).map(([op, ids]) => [op, ids.reduce((s, id) => s + r.placed[id].work, 0)]).sort((a, b) => b[1] - a[1])
  const placedIds = Object.keys(r.placed)
  const unassigned = placedIds.filter((id) => !operatorFor(trial, opsByMachine, d, id, r.where[id]))
  return (
    <>
      <div>
        <h2>{fmtDay(weekDates[d])}</h2>
        <div className="sub num">{placedIds.length} jobs on {r.mids.length} machines · shift {hhmm(r.sh.start)}–{hhmm(r.sh.end)}</div>
      </div>
      {r.conflicts.length > 0 && (
        <div className="pl-warnbox">
          <b>Double-booked operators</b>
          {r.conflicts.slice(0, 6).map((c, i) => (
            <span key={i} className="num">{c.op}: {r.where[c.a]} and {r.where[c.b]} at {hhmm(c.from)}–{hhmm(c.to)}</span>
          ))}
          {r.conflicts.length > 6 && <span>+ {r.conflicts.length - 6} more</span>}
        </div>
      )}
      <div>
        <div className="lbl">Operator hours</div>
        <div className="pl-oplist num">
          {ops.map(([op, min]) => <div key={op}><span>{op}</span><span>{fmtDur(min)}</span></div>)}
          {unassigned.length > 0 && <div className="muted"><span>No operator set</span><span>{unassigned.length} jobs</span></div>}
          {!ops.length && !unassigned.length && <div className="muted"><span>Nothing running</span></div>}
        </div>
      </div>
      <p className="pl-hint" style={{ margin: 0 }}>Machines with more than one operator have a dropdown in their column. Click a job to give just that job to someone else.</p>
    </>
  )
}

// ============================================================ styles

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
  --warn: #c9771f;
  --shadow-card: 0 1px 0 rgba(255,255,255,0.6) inset, 0 1px 2px rgba(26,29,36,0.04), 0 8px 20px rgba(26,29,36,0.05);
  --pl-break: rgba(26,29,36,0.06);
  --pl-c1: #3b6fd8; --pl-c2: #d9562b; --pl-c3: #2e9a6a; --pl-c4: #9a4fd0; --pl-c5: #c99a16;
  --pl-c6: #1f9bb0; --pl-c7: #d04e86; --pl-c8: #6b7a2a; --pl-c9: #7a5b3a; --pl-c10: #b0342a;
}
[data-theme="dark"] {
  --bg: #0e1118; --bg-2: #131722;
  --surface: #1a1f2c; --surface-2: #202634; --surface-3: #232938;
  --ink: #f1f2f5; --ink-2: #b8bcc8; --ink-3: #7c8090;
  --hairline: rgba(255,255,255,0.07); --hairline-2: rgba(255,255,255,0.14);
  --navy: #2e3d63; --navy-soft: rgba(88,114,180,0.18);
  --amber: #f0a35f; --amber-ink: #f6bd86;
  --red: #ee6b5b; --green: #4cc08a; --warn: #e9a04b;
  --pl-break: rgba(255,255,255,0.05);
  --pl-c1: #7ea2f0; --pl-c2: #f08a62; --pl-c3: #5cc79a; --pl-c4: #be8bea; --pl-c5: #e5c252;
  --pl-c6: #5cc6d8; --pl-c7: #ee86b4; --pl-c8: #b3c266; --pl-c9: #c9a27b; --pl-c10: #f07a6e;
}
* { box-sizing: border-box; }
html, body { margin:0; padding:0; min-height: 100vh; font-family: 'Inter', -apple-system, system-ui, sans-serif; color: var(--ink); letter-spacing: -0.01em; -webkit-font-smoothing: antialiased; background: radial-gradient(120% 80% at 50% 0%, var(--surface-2) 0%, var(--bg) 40%, var(--bg-2) 100%); }
.main { padding: 18px 22px 30px; min-width: 0; }
.topbar { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; margin-bottom: 14px; flex-wrap: wrap; }
.topbar h1 { font-size: 24px; font-weight: 600; letter-spacing: -0.025em; margin: 0; line-height: 1.1; display: flex; align-items: center; gap: 8px; }
.topbar .sub { font-size: 12px; color: var(--ink-2); margin-top: 3px; }
.topbar-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.section-label { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-3); }
.ibtn { appearance: none; border: 1px solid var(--hairline-2); background: var(--surface); color: var(--ink); font: inherit; font-size: 12px; font-weight: 500; padding: 7px 11px; border-radius: 10px; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; box-shadow: 0 1px 2px rgba(26,29,36,0.04); white-space: nowrap; }
.ibtn:hover { background: var(--surface-2); }
.ibtn .ic { width: 13px; height: 13px; color: var(--ink-2); }
.ibtn.primary { background: var(--navy); color: white; border-color: var(--navy); }
.ibtn.primary .ic { color: white; }
.ibtn.danger { background: var(--red); color: white; border-color: var(--red); }
.ibtn:disabled { opacity: 0.5; cursor: not-allowed; }
.num { font-variant-numeric: tabular-nums; }
button:focus-visible, select:focus-visible, input:focus-visible, .pl-card:focus-visible, .pl-job:focus-visible, .pl-dayhead:focus-visible { outline: 2px solid var(--amber); outline-offset: 2px; }

.pl-trial-tag { font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--amber-ink); background: var(--amber-soft); padding: 3px 8px; border-radius: 999px; }
.pl-banner { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; background: var(--amber-soft); border: 1px solid color-mix(in srgb, var(--amber) 40%, transparent); color: var(--amber-ink); border-radius: 14px; padding: 9px 12px; font-size: 13px; font-weight: 500; margin-bottom: 12px; }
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
.week-tabs { display: flex; gap: 4px; padding: 3px; background: var(--surface-2); border: 1px solid var(--hairline); border-radius: 10px; }
.week-tab { appearance: none; border: 0; background: transparent; color: var(--ink-2); font: inherit; font-size: 12px; font-weight: 500; padding: 6px 14px; border-radius: 7px; cursor: pointer; }
.week-tab[aria-pressed="true"] { background: var(--surface); color: var(--ink); box-shadow: 0 1px 0 rgba(255,255,255,0.6) inset, 0 2px 4px rgba(26,29,36,0.05); font-weight: 600; }
.pl-seg { margin-left: auto; }
.pl-hint { color: var(--ink-3); font-size: 12.5px; margin: 0 0 12px; max-width: 80ch; }
.pl-muted { color: var(--ink-3); font-size: 12px; }
.pl-muted.small, .small { font-size: 11px; }

/* Week board */
.pl-scroll-x { overflow-x: auto; padding-bottom: 6px; }
.pl-week { display: grid; grid-template-columns: repeat(5, minmax(200px, 1fr)) minmax(150px, .6fr); gap: 12px; min-width: 1150px; align-items: start; }
.pl-daycol { background: var(--surface-3); border-radius: 16px; padding: 10px; min-height: 420px; display: flex; flex-direction: column; gap: 8px; border: 2px solid transparent; transition: border-color .12s, background .12s; }
.pl-daycol.holiday { background: repeating-linear-gradient(135deg, var(--surface-3) 0 10px, color-mix(in srgb, var(--red) 6%, var(--surface-3)) 10px 20px); }
.pl-daycol.pl-drop-on, .pl-tray.pl-drop-on { border-color: var(--amber); background: color-mix(in srgb, var(--amber) 10%, var(--surface-3)); }
.pl-dayhead { display: grid; gap: 6px; padding: 4px 4px 6px; cursor: pointer; border-radius: 10px; }
.pl-dayhead.static { cursor: default; }
.pl-dayhead:not(.static):hover { background: color-mix(in srgb, var(--ink) 5%, transparent); }
.pl-dayhead .t { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.pl-dayhead b { font-size: 14px; }
.pl-dayhead .d { color: var(--ink-3); font-size: 12px; }
.pl-dayhead .meta { font-size: 11.5px; color: var(--ink-2); display: flex; justify-content: space-between; gap: 6px; }
.pl-dayhead .open { font-size: 11.5px; color: var(--amber-ink); font-weight: 600; }
.pl-dayhead .row { display: flex; flex-wrap: wrap; gap: 4px; }
.pl-load { display: block; height: 6px; border-radius: 4px; background: color-mix(in srgb, var(--ink) 10%, transparent); overflow: hidden; }
.pl-load i { display: block; height: 100%; border-radius: 4px; background: var(--green); }
.pl-load i.warn { background: var(--warn); } .pl-load i.bad { background: var(--red); }
.pl-card { --c: var(--pl-c1); background: var(--surface); border-radius: 14px; padding: 10px 11px 10px 13px; box-shadow: var(--shadow-card); cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; position: relative; display: grid; gap: 4px; border: 1px solid var(--hairline); }
.pl-card::before { content: ''; position: absolute; left: 0; top: 10px; bottom: 10px; width: 4px; border-radius: 0 3px 3px 0; background: var(--c); }
.pl-card.src { opacity: .35; }
.pl-card .p { font-weight: 600; font-size: 13.5px; display: flex; justify-content: space-between; gap: 8px; }
.pl-card .q { color: var(--ink-2); font-weight: 600; white-space: nowrap; }
.pl-card .c { color: var(--ink-2); font-size: 12px; }
.pl-card .row { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; margin-top: 2px; }
.pl-card.mini { padding: 7px 9px 7px 12px; min-width: 190px; max-width: 240px; }
.pl-card.mini .p { font-size: 12.5px; }
.pl-chip { font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 999px; background: color-mix(in srgb, var(--ink) 8%, transparent); color: var(--ink-2); white-space: nowrap; }
.pl-chip.good { background: var(--green-soft); color: var(--green); }
.pl-chip.warn { background: color-mix(in srgb, var(--warn) 16%, transparent); color: var(--warn); }
.pl-chip.bad { background: var(--red-soft); color: var(--red); white-space: normal; }
.pl-chip.pin { background: var(--amber-soft); color: var(--amber-ink); }
.pl-link { appearance: none; border: 0; background: none; padding: 0; color: var(--amber-ink); font: inherit; font-size: 11.5px; font-weight: 600; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; justify-self: start; }
.pl-ghost { border: 1.5px dashed var(--hairline-2); border-radius: 12px; padding: 6px 9px; font-size: 11.5px; color: var(--ink-3); }
.pl-daycol.nextweek { background: transparent; border: 1.5px dashed var(--hairline-2); }
.pl-item { font-size: 12px; color: var(--ink-2); padding: 6px 8px; border-radius: 10px; background: var(--surface); border: 1px solid var(--hairline); }
.pl-drag-ghost { position: fixed; z-index: 500; pointer-events: none; transform: rotate(1.5deg); box-shadow: 0 14px 34px rgba(0,0,0,.22); margin: 0; }
.pl-tray { margin-top: 14px; background: var(--surface); border: 2px solid var(--hairline); border-radius: 16px; padding: 12px; box-shadow: var(--shadow-card); }
.pl-tray-head { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; margin-bottom: 8px; }
.pl-tray-cards { display: flex; gap: 8px; flex-wrap: wrap; max-height: 260px; overflow-y: auto; padding: 2px; }

/* Day board */
.pl-daybar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 10px; }
.pl-daytabs { display: flex; gap: 6px; flex-wrap: wrap; }
.pl-daytab { appearance: none; font: inherit; color: var(--ink); border: 1px solid var(--hairline-2); background: var(--surface); border-radius: 12px; padding: 6px 10px; cursor: pointer; display: grid; gap: 4px; min-width: 100px; text-align: left; }
.pl-daytab[aria-pressed="true"] { border-color: var(--navy); box-shadow: inset 0 0 0 1px var(--navy); }
[data-theme="dark"] .pl-daytab[aria-pressed="true"] { border-color: var(--amber); box-shadow: inset 0 0 0 1px var(--amber); }
.pl-daytab b { font-size: 12.5px; }
.pl-daytab .pl-load { height: 4px; }
.pl-daywrap { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 14px; align-items: start; }
@media (max-width: 1100px) { .pl-daywrap { grid-template-columns: minmax(0, 1fr); } }
.pl-gridbox { background: var(--surface); border-radius: 16px; box-shadow: var(--shadow-card); border: 1px solid var(--hairline); overflow: auto; max-height: 78vh; position: relative; }
.pl-grid { position: relative; }
.pl-colheads { position: sticky; top: 0; z-index: 6; display: flex; background: var(--surface); border-bottom: 1px solid var(--hairline); }
.pl-colheads .axis-h { flex: none; position: sticky; left: 0; background: var(--surface); z-index: 2; }
.pl-colhead { flex: none; padding: 9px 8px 8px; display: grid; gap: 5px; }
.pl-colhead .mn { font-weight: 600; font-size: 12.5px; line-height: 1.2; min-height: 30px; }
.pl-colhead select, .pl-colhead .op { font: inherit; font-size: 12px; border: 1px solid var(--hairline-2); background: var(--surface); color: var(--ink); border-radius: 8px; padding: 3px 6px; width: 100%; }
.pl-colhead .op { border-style: dashed; color: var(--ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pl-colhead .op.muted { color: var(--ink-3); font-style: italic; }
.pl-colhead .op.downlbl { color: var(--red); border-color: color-mix(in srgb, var(--red) 50%, transparent); font-weight: 600; }
.pl-colhead .u { font-size: 11px; color: var(--ink-3); display: flex; justify-content: space-between; align-items: center; gap: 4px; }
.pl-mini { appearance: none; border: 1px solid var(--hairline-2); background: var(--surface); border-radius: 6px; padding: 1px 6px; font: inherit; font-size: 10.5px; font-weight: 600; cursor: pointer; color: var(--ink-2); }
.pl-mini:hover { background: var(--surface-2); }
.pl-body { position: relative; display: flex; }
.pl-axis { flex: none; position: sticky; left: 0; z-index: 4; background: var(--surface); border-right: 1px solid var(--hairline); }
.pl-tick { position: absolute; right: 8px; font-size: 11px; color: var(--ink-3); transform: translateY(-50%); }
.pl-tick.h { color: var(--ink-2); font-weight: 600; }
.pl-lane { flex: none; position: relative; border-right: 1px dashed var(--hairline); }
.pl-lane.down { background-image: repeating-linear-gradient(45deg, transparent 0 8px, color-mix(in srgb, var(--red) 10%, transparent) 8px 16px); }
.pl-lane.can-drop { background-color: color-mix(in srgb, var(--amber) 12%, transparent); outline: 2px dashed color-mix(in srgb, var(--amber) 60%, transparent); outline-offset: -3px; }
.pl-band { position: absolute; left: 0; right: 0; background: var(--pl-break); background-image: repeating-linear-gradient(135deg, transparent 0 6px, var(--pl-break) 6px 12px); }
.pl-hline { position: absolute; left: 0; right: 0; border-top: 1px solid var(--hairline); }
.pl-job { --c: var(--pl-c1); position: absolute; left: 6px; right: 6px; border-radius: 9px; padding: 4px 7px; overflow: hidden; cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none;
  background: color-mix(in srgb, var(--c) 17%, var(--surface)); border: 1px solid color-mix(in srgb, var(--c) 55%, transparent); color: var(--ink);
  transition: top .25s ease, height .25s ease, opacity .15s; z-index: 2; font-size: 11.5px; line-height: 1.25; }
.pl-job .jt { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pl-job .js { color: var(--ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pl-job.carried { border-style: dashed; }
.pl-job.auto { border-style: dotted; border-width: 2px; }
.pl-job.conflict { box-shadow: 0 0 0 2px var(--red); }
.pl-job.dim { opacity: .28; }
.pl-job.sel { box-shadow: 0 0 0 2px var(--ink); z-index: 3; }
.pl-job.dragging { transition: none; z-index: 10; box-shadow: 0 12px 28px rgba(0,0,0,.25); cursor: grabbing; opacity: 1; }
.pl-insert { position: absolute; left: 4px; right: 4px; height: 3px; border-radius: 2px; background: var(--amber); z-index: 9; pointer-events: none; }
svg.pl-flow { position: absolute; left: 0; top: 0; pointer-events: none; z-index: 1; overflow: visible; }
svg.pl-flow path { fill: none; stroke: var(--hairline-2); stroke-width: 1.5; transition: opacity .15s; }
svg.pl-flow path.on { stroke: var(--c); stroke-width: 2.2; }
svg.pl-flow path.dim { opacity: .15; }
.pl-spill { margin-top: 12px; background: color-mix(in srgb, var(--warn) 9%, var(--surface)); border: 1px dashed color-mix(in srgb, var(--warn) 55%, transparent); border-radius: 14px; padding: 10px 12px; display: grid; gap: 8px; }
.pl-spill h3 { margin: 0; font-size: 13px; color: var(--warn); }
.pl-spill .chips { display: flex; flex-wrap: wrap; gap: 6px; }
.pl-spill .chips span { --c: var(--pl-c1); font-size: 11.5px; padding: 3px 8px; border-radius: 8px; background: var(--surface); border: 1px solid color-mix(in srgb, var(--c) 50%, transparent); }
.pl-card-flat { background: var(--surface); border: 1px solid var(--hairline); border-radius: 14px; padding: 14px 16px; box-shadow: var(--shadow-card); font-size: 13px; color: var(--ink-2); }

/* Panel */
.pl-panel { background: var(--surface); border-radius: 16px; box-shadow: var(--shadow-card); border: 1px solid var(--hairline); padding: 14px; display: grid; gap: 12px; position: sticky; top: 12px; }
.pl-panel h2 { margin: 0; font-size: 15px; text-wrap: balance; }
.pl-panel .sub { color: var(--ink-2); font-size: 12.5px; margin-top: 2px; }
.pl-panel .lbl { font-size: 10.5px; letter-spacing: .07em; text-transform: uppercase; color: var(--ink-3); font-weight: 600; margin-bottom: 5px; }
.pl-panel .row { display: flex; gap: 6px; flex-wrap: wrap; }
.pl-panel .actions { display: flex; gap: 8px; flex-wrap: wrap; }
.pl-panel select { font: inherit; font-size: 13px; color: var(--ink); border: 1px solid var(--hairline-2); border-radius: 8px; padding: 5px 8px; background: var(--surface); width: 100%; }
.pl-kv { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; font-size: 12.5px; margin: 0; }
.pl-kv dt { color: var(--ink-3); } .pl-kv dd { margin: 0; font-weight: 500; }
.pl-flowmap { display: grid; gap: 8px; }
.pl-flowmap .fpart { display: grid; gap: 4px; }
.pl-flowmap .pn { font-size: 12px; font-weight: 600; display: flex; gap: 5px; align-items: center; flex-wrap: wrap; }
.pl-flowmap .fsteps { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.pl-flowmap .fstep { --c: var(--pl-c1); appearance: none; font: inherit; color: var(--ink); font-size: 11px; padding: 3px 7px; border-radius: 7px; border: 1px solid color-mix(in srgb, var(--c) 45%, transparent); background: color-mix(in srgb, var(--c) 10%, var(--surface)); cursor: pointer; }
.pl-flowmap .fstep.cur { background: var(--c); color: var(--surface); border-color: var(--c); }
.pl-flowmap .fstep.sp { border-style: dashed; color: var(--warn); }
.pl-flowmap .fstep.done { opacity: .55; cursor: default; text-decoration: line-through; }
.pl-flowmap .arrow { color: var(--ink-3); font-size: 11px; }
.pl-oplist { display: grid; gap: 5px; font-size: 12.5px; }
.pl-oplist div { display: flex; justify-content: space-between; gap: 8px; }
.pl-oplist .muted { color: var(--ink-3); }
.pl-warnbox { font-size: 12px; color: var(--red); background: var(--red-soft); border-radius: 10px; padding: 8px 10px; display: grid; gap: 4px; }

/* Toast */
.pl-toast { position: fixed; left: 50%; bottom: calc(18px + env(safe-area-inset-bottom, 0px)); transform: translateX(-50%); background: var(--navy); color: #fff; padding: 10px 14px; border-radius: 12px; display: flex; gap: 12px; align-items: center; font-size: 13px; box-shadow: 0 10px 30px rgba(0,0,0,.25); z-index: 400; max-width: calc(100% - 32px); }
.pl-toast button { background: transparent; border: 1px solid rgba(255,255,255,.4); color: #fff; border-radius: 8px; padding: 4px 10px; cursor: pointer; font: inherit; font-weight: 600; }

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
  .pl-seg { margin-left: 0; }
  .pl-ops-row { grid-template-columns: 1fr; gap: 3px; }
}
@media (prefers-reduced-motion: reduce) { .pl-job, .pl-daycol { transition: none; } }
@media print { .pl-banner, .pl-toast, .pl-tray { display: none; } }
`
