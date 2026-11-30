import { supabase } from './supabase'

// Employees are only reachable through Boss-only database functions (see
// scripts/sql/01_secure_login_setup.sql). PINs never leave the database —
// rows carry `pin_set` instead.

export async function listEmployees() {
  const { data, error } = await supabase.rpc('list_employees')
  if (error) throw new Error(`Listing employees: ${error.message}`)
  return data || []
}

async function save(id, { name, role, departments, pin }) {
  const { data: newId, error } = await supabase.rpc('save_employee', {
    p_id: id,
    p_name: String(name || '').trim(),
    p_role: role,
    p_departments: Array.isArray(departments) ? departments : [],
    p_pin: pin ? String(pin) : null,
  })
  if (error) throw new Error(error.message)
  const rows = await listEmployees()
  return rows.find((r) => r.id === newId)
}

export async function addEmployee({ name, role, departments, pin }) {
  if (!String(name || '').trim()) throw new Error('Employee name is required')
  if (!role) throw new Error('Role is required')
  try {
    return await save(null, { name, role, departments, pin })
  } catch (e) {
    throw new Error(`Adding employee: ${e.message}`, { cause: e })
  }
}

// `patch` must include name, role and departments; include `pin` only to
// change it (omitted = keep the current PIN).
export async function updateEmployee(id, patch) {
  if (!id) throw new Error('Employee id is required')
  try {
    return await save(id, patch)
  } catch (e) {
    throw new Error(`Updating employee: ${e.message}`, { cause: e })
  }
}

export async function deleteEmployee(id) {
  if (!id) throw new Error('Employee id is required')
  const { error } = await supabase.rpc('delete_employee', { p_id: id })
  if (error) throw new Error(`Deleting employee: ${error.message}`)
}
