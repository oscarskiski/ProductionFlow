// Back up the production database to JSON files on the NAS.
//
//   cd O:\ProductionFlow\ProductionFlow
//   node scripts/backup-db.mjs
//
// Logs in with your own department / role / PIN (asked here, never stored),
// reads every table your login may read, and writes one JSON file per table to
// ..\backups\<date>-production. Employees are included only for a Boss
// login (names, roles, departments — no PINs). Changes nothing.
import { createClient } from '@supabase/supabase-js'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const env = Object.fromEntries(readFileSync(new URL('../.env', import.meta.url), 'utf8')
  .split(/\r?\n/).map((l) => l.match(/^\s*([A-Z_]+)\s*=\s*"?([^"]*)"?\s*$/)).filter(Boolean).map((m) => [m[1], m[2]]))
const url = env.VITE_SUPABASE_URL, key = env.VITE_SUPABASE_ANON_KEY
if (!url || !key) { console.error('No VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY in .env'); process.exit(1) }

const TABLES = ['customers', 'department_settings', 'folders', 'machines', 'products', 'parts', 'machine_steps',
  'orders', 'order_tracks', 'schedule', 'public_holidays', 'messages', 'push_subscriptions', 'sub_departments',
  // Added later (scripts/sql/05, 06). Prices are Boss-only, so a Manager backup skips them.
  'order_prices', 'steel_materials', 'steel_prices', 'cutting_list', 'cutting_list_changes']

const rl = createInterface({ input: process.stdin, output: process.stdout })
const ask = (q) => new Promise((res) => rl.question(q, res))
// Ask for the PIN without showing it on screen.
function askHidden(q) {
  return new Promise((res) => {
    process.stdout.write(q)
    const stdin = process.stdin
    let pin = ''
    const onData = (ch) => {
      const c = ch.toString()
      if (c === '\r' || c === '\n') { stdin.setRawMode(false); stdin.off('data', onData); process.stdout.write('\n'); res(pin); return }
      if (c === '\u0003') process.exit(1)
      if (c === '\b' || c === '\u007f') { pin = pin.slice(0, -1); return }
      pin += c
    }
    rl.pause(); stdin.setRawMode(true); stdin.resume(); stdin.on('data', onData)
  })
}

const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })

const dept = ((await ask('Department (steel / dispatch) [steel]: ')).trim().toLowerCase() || 'steel')
const roleIn = ((await ask('Role (boss / manager / worker) [boss]: ')).trim().toLowerCase() || 'boss')
const role = roleIn.charAt(0).toUpperCase() + roleIn.slice(1)
const pin = (await askHidden('PIN: ')).trim()
rl.close()

const { error: anonErr } = await supabase.auth.signInAnonymously()
if (anonErr) { console.error('Could not start a session:', anonErr.message); process.exit(1) }
const { data: who, error: loginErr } = await supabase.rpc('pin_login', { p_role: role, p_dept: dept, p_pin: pin })
if (loginErr || !who) { console.error('Login failed:', loginErr?.message || 'wrong department, role or PIN'); await supabase.auth.signOut(); process.exit(1) }
console.log(`Logged in as ${who.name} (${who.role}).`)

const day = new Date().toISOString().slice(0, 10)
const out = new URL(`../../backups/${day}-production/`, import.meta.url)
mkdirSync(out, { recursive: true })
let ok = true
for (const t of TABLES) {
  const rows = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(t).select('*').range(from, from + 999)
    if (error) { console.log(`  ${t.padEnd(20)} SKIPPED (${error.message})`); ok = false; break }
    rows.push(...data)
    if (data.length < 1000) {
      writeFileSync(new URL(`${t}.json`, out), JSON.stringify(rows))
      console.log(`  ${t.padEnd(20)} ${rows.length} rows`)
      break
    }
  }
}
if (who.role === 'Boss') {
  const { data, error } = await supabase.rpc('list_employees')
  if (!error) { writeFileSync(new URL('employees.json', out), JSON.stringify(data)); console.log(`  ${'employees'.padEnd(20)} ${data.length} rows (no PINs)`) }
}
await supabase.rpc('pin_logout')
await supabase.auth.signOut()
console.log(`\n${ok ? 'Backup complete' : 'Backup finished with skipped tables'}: ${decodeURIComponent(out.pathname).replace(/^\//, '')}`)
// The hidden PIN prompt leaves the keyboard listener open; exit so the terminal is free again.
process.exit(ok ? 0 : 1)
