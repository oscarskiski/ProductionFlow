// Cut optimiser — how many stock bars (6 m by default) to take out for a set of
// pieces, and how to cut each bar so as little as possible is wasted
// (the "1-D cutting stock" problem).
//
// Every cut loses the saw blade's width (kerf). A bar of length B holds pieces
// p1…pn when sum(p) + n·kerf ≤ B + kerf (the last piece needs no cut after it),
// so internally each piece weighs len + kerf against a capacity of B + kerf.
//
// Two methods are run and the one with fewer bars wins (ties → the first):
//   1. Best fill: fill one bar at a time with the combination of remaining
//      pieces that wastes the least (exact for that bar), and repeat that same
//      cut pattern while the pieces last. Gives few, repeatable patterns. As
//      soon as the pieces left are few enough, the rest is solved exactly
//      (the true minimum number of bars for them).
//   2. First fit decreasing: longest piece first, into the first bar it fits.
// Very large lists aren't guaranteed optimal, so the result also reports the
// theoretical minimum (total length ÷ bar length) to compare against.
//
// Lengths are planned in whole mm, rounded up so a plan is never too tight.

const mm = (v) => Math.ceil(Number(v) - 1e-9)

// pieces: [{ len, label }]  (len in mm)
export function planCuts(pieces, { barMm = 6000, kerfMm = 3 } = {}) {
  const bar = Math.max(1, Math.round(barMm))
  const kerf = Math.max(0, Math.round(kerfMm))
  const cap = bar + kerf

  const tooLong = []
  const ok = []
  for (const p of pieces) {
    const len = mm(p.len)
    if (!(len > 0)) continue
    if (len > bar) tooLong.push({ ...p, len })
    else ok.push({ ...p, len })
  }

  const a = bestFill(ok, cap, kerf)
  const b = firstFitDecreasing(ok, cap, kerf)
  const bars = (b.length < a.length ? b : a).map((cuts) => finishBar(cuts, bar, kerf))

  const totalLen = ok.reduce((s, p) => s + p.len, 0)
  const lowerBound = ok.length ? Math.ceil(ok.reduce((s, p) => s + p.len + kerf, 0) / cap) : 0

  return {
    bars,
    patterns: groupPatterns(bars),
    barCount: bars.length,
    lowerBound,
    totalLen,
    wasteMm: bars.reduce((s, x) => s + x.offcut, 0),
    usedPct: bars.length ? (totalLen / (bars.length * bar)) * 100 : 0,
    tooLong,
    barMm: bar,
    kerfMm: kerf,
  }
}

function finishBar(cuts, bar, kerf) {
  const sorted = [...cuts].sort((x, y) => y.len - x.len || String(x.label).localeCompare(String(y.label)))
  const used = sorted.reduce((s, p) => s + p.len, 0) + Math.max(0, sorted.length - 1) * kerf
  return { cuts: sorted, used, offcut: Math.max(0, bar - used - (sorted.length ? kerf : 0)) }
}

// Same cuts (by length and part) → one pattern with a count.
function groupPatterns(bars) {
  const map = new Map()
  for (const b of bars) {
    const key = b.cuts.map((c) => `${c.len}|${c.label}`).join('§')
    if (!map.has(key)) map.set(key, { count: 0, cuts: b.cuts, used: b.used, offcut: b.offcut })
    map.get(key).count++
  }
  return [...map.values()].sort((x, y) => y.count - x.count || x.offcut - y.offcut)
}

// Queue of labels per length, so parts with equal lengths keep their names.
function byLength(pieces) {
  const m = new Map()
  for (const p of [...pieces].sort((x, y) => y.len - x.len)) {
    if (!m.has(p.len)) m.set(p.len, [])
    m.get(p.len).push(p.label)
  }
  return m
}

// Exact minimum number of bars for the remaining pieces, by searching over
// "how many of each length are still left". Only for small leftovers: gives
// up (returns null) once the search would take more than `budget` steps.
function exactPlan(left, cap, kerf, budget = 1000000) {
  const lens = [...left.keys()].filter((l) => left.get(l).length)
  const need = lens.map((l) => left.get(l).length)
  if (!lens.length) return []
  const w = lens.map((l) => l + kerf)
  const patterns = []
  const build = (i, room, cur) => {
    if (i === lens.length) { if (cur.some((x) => x)) patterns.push(cur.slice()); return }
    for (let k = 0; k * w[i] <= room && k <= need[i]; k++) { cur[i] = k; build(i + 1, room - k * w[i], cur) }
    cur[i] = 0
  }
  build(0, cap, new Array(lens.length).fill(0))
  if (patterns.length > 2000) return null

  const memo = new Map() // key → [bars, pattern]
  let work = 0
  const solve = (rem) => {
    const first = rem.findIndex((x) => x > 0)
    if (first === -1) return 0
    const key = rem.join(',')
    const hit = memo.get(key)
    if (hit) return hit[0]
    if ((work += patterns.length) > budget) throw new Error('budget')
    let best = Infinity
    let bestP = null
    for (const p of patterns) {
      if (!p[first]) continue // the first length left must go in this bar
      const v = 1 + solve(rem.map((x, i) => Math.max(0, x - p[i])))
      if (v < best) { best = v; bestP = p }
    }
    memo.set(key, [best, bestP])
    return best
  }
  try { solve(need) } catch { return null }

  const queues = new Map(lens.map((l) => [l, [...left.get(l)]]))
  const bars = []
  let rem = need
  while (rem.some((x) => x > 0)) {
    const p = memo.get(rem.join(','))[1]
    const cuts = []
    p.forEach((n, i) => {
      for (let k = 0; k < Math.min(n, rem[i]); k++) cuts.push({ len: lens[i], label: queues.get(lens[i]).shift() })
    })
    bars.push(cuts)
    rem = rem.map((x, i) => Math.max(0, x - p[i]))
  }
  return bars
}

function bestFill(pieces, cap, kerf) {
  const left = byLength(pieces)
  const bars = []
  while ([...left.values()].some((q) => q.length)) {
    // Few enough pieces left to work out the very best plan? Then finish with it.
    const exact = exactPlan(left, cap, kerf)
    if (exact) return bars.concat(exact)
    // 0/1 knapsack over the remaining units (at most what fits in one bar of
    // each length): reach the fullest possible bar.
    const units = []
    for (const [len, q] of left) {
      const w = len + kerf
      const k = Math.min(q.length, Math.floor(cap / w))
      for (let i = 0; i < k; i++) units.push(len)
    }
    const reach = new Uint8Array(cap + 1)
    reach[0] = 1
    const took = units.map(() => null)
    let best = 0
    units.forEach((len, i) => {
      const w = len + kerf
      const t = new Uint8Array(cap + 1)
      for (let s = cap; s >= w; s--) {
        if (!reach[s] && reach[s - w]) { reach[s] = 1; t[s] = 1; if (s > best) best = s }
      }
      took[i] = t
    })
    const pattern = new Map()
    let s = best
    for (let i = units.length - 1; i >= 0 && s > 0; i--) {
      if (took[i][s]) {
        pattern.set(units[i], (pattern.get(units[i]) || 0) + 1)
        s -= units[i] + kerf
      }
    }
    if (pattern.size === 0) break // nothing fits (can't happen: too-long pieces are removed)
    // Repeat this pattern as many times as the remaining pieces allow.
    let times = Infinity
    for (const [len, n] of pattern) times = Math.min(times, Math.floor(left.get(len).length / n))
    for (let r = 0; r < times; r++) {
      const cuts = []
      for (const [len, n] of pattern) {
        for (let i = 0; i < n; i++) cuts.push({ len, label: left.get(len).shift() })
      }
      bars.push(cuts)
    }
  }
  return bars
}

function firstFitDecreasing(pieces, cap, kerf) {
  const bars = []
  for (const p of [...pieces].sort((x, y) => y.len - x.len)) {
    const w = p.len + kerf
    const b = bars.find((x) => x.room >= w)
    if (b) { b.cuts.push(p); b.room -= w }
    else bars.push({ cuts: [p], room: cap - w })
  }
  return bars.map((b) => b.cuts)
}

// Cutting-list rows → pieces per steel code for `qty` products.
// Cuts at cLength (the length actually cut); qLength only when cLength is blank.
export function piecesBySteel(rows, qty) {
  const out = new Map()
  for (const r of rows) {
    const len = Number(r.c_length) || Number(r.q_length) || 0
    const n = Math.round((Number(r.lmq) || 0) * qty)
    if (!(len > 0) || n <= 0) continue
    const code = r.steel_code || '—'
    if (!out.has(code)) out.set(code, [])
    for (let i = 0; i < n; i++) out.get(code).push({ len, label: r.part_description })
  }
  return out
}
