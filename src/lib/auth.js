import { supabase } from './supabase'

const SESSION_KEY = 'elmos.session.v1'

// LoginScreen uses 'dispatching'; DB stores 'dispatch'. Translate at boundary.
const LOGIN_DEPT_TO_DB = {
  steel: 'steel',
  wood: 'wood',
  upholstery: 'upholstery',
  dispatching: 'dispatch',
}

// Friendly text for the errors pin_login raises (see scripts/sql/01).
const LOGIN_ERRORS = {
  too_many_attempts: 'Too many wrong PINs on this device. Wait 15 minutes and try again.',
  login_paused: 'PIN login is paused for 15 minutes after too many wrong PINs.',
}

function cacheSession(session) {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    else localStorage.removeItem(SESSION_KEY)
  } catch {}
}

// Every device first gets an anonymous Supabase Auth session. On its own it
// has no rights; pin_login links it to an employee, and the database rules
// only let linked sessions in.
async function ensureAuthSession() {
  const { data } = await supabase.auth.getSession()
  if (data.session) return
  const { error } = await supabase.auth.signInAnonymously()
  if (error) throw new Error(`Starting session: ${error.message}`)
}

// Check the PIN in the database. Returns the session object on success, or
// null for a wrong PIN. Throws on lockout / network / setup errors.
export async function signIn({ dept, role, pin }) {
  if (!pin || String(pin).length < 4) return null
  const dbRole = role.charAt(0).toUpperCase() + role.slice(1) // boss -> Boss
  const dbDept = LOGIN_DEPT_TO_DB[dept] || dept

  await ensureAuthSession()
  const { data, error } = await supabase.rpc('pin_login', {
    p_role: dbRole, p_dept: dbDept, p_pin: String(pin),
  })
  if (error) throw new Error(LOGIN_ERRORS[error.message] || `Sign-in: ${error.message}`)
  if (!data) return null

  const session = { ...data, departments: data.departments || [], signedInAt: Date.now() }
  cacheSession(session)
  return session
}

// Ask the database who this device is logged in as. Clears the cached
// session when the server no longer recognises it (logged out elsewhere,
// PIN changed, employee removed). Returns the session or null.
export async function verifySession() {
  const { data: auth } = await supabase.auth.getSession()
  if (!auth.session) {
    cacheSession(null)
    return null
  }
  const { data, error } = await supabase.rpc('current_staff')
  if (error) throw new Error(`Checking login: ${error.message}`)
  if (!data) {
    cacheSession(null)
    return null
  }
  const session = { ...data, departments: data.departments || [], signedInAt: getCurrentUser()?.signedInAt ?? Date.now() }
  cacheSession(session)
  return session
}

export async function signOut() {
  cacheSession(null)
  try { await supabase.rpc('pin_logout') } catch {}
  try { await supabase.auth.signOut() } catch {}
}

// Last session confirmed by the database (cached so screens can read it
// synchronously). The database rules are what actually protect the data.
export function getCurrentUser() {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    return JSON.parse(raw)
  } catch {
    return null
  }
}

// Boss and Manager may edit. Worker (and unauthenticated viewers) are
// read-only. Call without args to read the live session, or pass an explicit
// role string to test against.
export function canEdit(role) {
  const r = role ?? getCurrentUser()?.role
  return r === 'Boss' || r === 'Manager'
}

// Friendly label for the DB department name. Used by Sidebar / chrome.
export function deptLabel(dbName) {
  switch (dbName) {
    case 'steel': return 'Steel Dept'
    case 'wood': return 'Wood Dept'
    case 'upholstery': return 'Upholstery Dept'
    case 'dispatch': return 'Dispatch Dept'
    default: return '—'
  }
}
