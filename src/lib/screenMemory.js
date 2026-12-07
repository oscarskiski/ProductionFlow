import { useCallback, useState } from 'react'

// Remembers a screen's place (search, open item, scroll, unsaved form edits)
// while you visit other pages. Kept in memory for the session and mirrored to
// sessionStorage so it also survives a page reload; closing the tab clears it.

const mem = new Map()
const PREFIX = 'pf.mem.'

export function recall(key, fallback = null) {
  if (mem.has(key)) return mem.get(key)
  try {
    const raw = sessionStorage.getItem(PREFIX + key)
    if (raw != null) {
      const v = JSON.parse(raw)
      mem.set(key, v)
      return v
    }
  } catch { /* storage blocked */ }
  return fallback
}

export function remember(key, value) {
  mem.set(key, value)
  try { sessionStorage.setItem(PREFIX + key, JSON.stringify(value)) } catch { /* storage blocked or full */ }
}

export function forget(key) {
  mem.delete(key)
  try { sessionStorage.removeItem(PREFIX + key) } catch { /* storage blocked */ }
}

// useState that is remembered under `key`.
export function useRemembered(key, initial) {
  const [value, setValue] = useState(() => recall(key, typeof initial === 'function' ? initial() : initial))
  const set = useCallback((next) => {
    setValue((prev) => {
      const v = typeof next === 'function' ? next(prev) : next
      remember(key, v)
      return v
    })
  }, [key])
  return [value, set]
}
