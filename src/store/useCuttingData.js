import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useAppData } from './AppDataContext'
import { loadCuttingData } from '../lib/cuttingList'

// Cutting lists, steel list and (Boss only) steel prices, loaded once and
// shared by the Products and Costing screens. Kept out of AppDataContext so
// the main load doesn't depend on scripts/sql/06 having been run.

let state = { status: 'idle', error: null, rows: [], materials: [], prices: [], forUser: null }
const listeners = new Set()
const set = (patch) => { state = { ...state, ...patch }; listeners.forEach((l) => l()) }
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l) }
const snapshot = () => state

async function load(user) {
  set({ status: 'loading', error: null, forUser: user.id })
  try {
    const data = await loadCuttingData({ isBoss: user.role === 'Boss' })
    if (state.forUser === user.id) set({ status: 'ready', ...data })
  } catch (err) {
    if (state.forUser === user.id) set({ status: 'error', error: err.message || String(err) })
  }
}

export function useCuttingData() {
  const { user } = useAppData()
  const s = useSyncExternalStore(subscribe, snapshot)

  useEffect(() => {
    if (user && (s.forUser !== user.id || s.status === 'idle')) load(user)
  }, [user, s.forUser, s.status])

  const reload = useCallback(() => { if (user) return load(user) }, [user])

  // Swap one product's rows in place after a save (no full reload).
  const applyProductRows = useCallback((productId, rows) => {
    set({ rows: [...state.rows.filter((r) => r.product_id !== productId), ...rows] })
  }, [])

  const derived = useMemo(() => {
    const rowsByProduct = new Map()
    for (const r of s.rows) {
      if (!rowsByProduct.has(r.product_id)) rowsByProduct.set(r.product_id, [])
      rowsByProduct.get(r.product_id).push(r)
    }
    for (const list of rowsByProduct.values()) list.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    return {
      rowsByProduct,
      materialByCode: new Map(s.materials.map((m) => [m.code, m])),
      priceByCode: new Map(s.prices.map((p) => [p.code, p])),
    }
  }, [s.rows, s.materials, s.prices])

  return {
    loading: s.status === 'loading' || s.status === 'idle',
    error: s.error,
    materials: s.materials,
    ...derived,
    reload,
    applyProductRows,
  }
}
