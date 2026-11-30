// The app runs the steel factory only (decided 2026-11-30): Steel plus
// Dispatching. Wood and Upholstery data stays in the database untouched but is
// hidden from every screen, and writes must never remove it.

export const ACTIVE_DEPARTMENTS = ['steel', 'dispatch']

const ACTIVE = new Set(ACTIVE_DEPARTMENTS)

// Parts / folders / tracks with no department predate the department column;
// they are treated as active.
export function isActiveDept(dept) {
  return dept == null || ACTIVE.has(dept)
}

// PostgREST filter matching isActiveDept(), for writes that touch existing
// rows by department: `.or(ACTIVE_DEPT_FILTER)`.
export const ACTIVE_DEPT_FILTER = `department.is.null,department.in.(${ACTIVE_DEPARTMENTS.join(',')})`

// Reduce freshly loaded tables to what the steel app works with:
//   machines  — steel / dispatch only
//   parts     — active-department parts
//   steps     — of those parts, on a visible machine (or an unknown name, so a
//               typo still shows up instead of silently vanishing)
//   products  — hidden only when they HAVE parts and all of them are
//               wood/upholstery (and not dispatch-only). Products without parts
//               stay: the CSV import's unmatched stubs are often labelled wood
//               and Reconcile must still see them.
//   orders    — hidden only when their product is hidden
//   schedule  — rows on visible machines
export function filterToActive({ machines, parts, machineSteps, products, orders, folders, schedule, orderTracks, bufferDays }) {
  const keptMachines = machines.filter((m) => ACTIVE.has(m.department))
  const keptMachineIds = new Set(keptMachines.map((m) => m.id))
  const hiddenMachineNames = new Set(
    machines.filter((m) => !ACTIVE.has(m.department)).map((m) => m.name),
  )

  const keptParts = parts.filter((p) => isActiveDept(p.department))
  const keptPartIds = new Set(keptParts.map((p) => p.id))
  const keptSteps = machineSteps.filter(
    (s) => keptPartIds.has(s.part_id) && !hiddenMachineNames.has(s.machine_name),
  )

  const productsWithActiveParts = new Set(keptParts.map((p) => p.product_id))
  const productsWithParts = new Set(parts.map((p) => p.product_id))
  const isHiddenProduct = (p) =>
    productsWithParts.has(p.id) && !productsWithActiveParts.has(p.id) && !p.is_dispatch_only
  const hiddenProductCodes = new Set(products.filter(isHiddenProduct).map((p) => p.code))

  return {
    machines: keptMachines,
    parts: keptParts,
    machineSteps: keptSteps,
    products: products.filter((p) => !isHiddenProduct(p)),
    orders: orders.filter((o) => !hiddenProductCodes.has(o.product_code)),
    folders: folders.filter((f) => isActiveDept(f.department)),
    schedule: schedule.filter((r) => keptMachineIds.has(r.machine_id)),
    orderTracks: orderTracks.filter((t) => ACTIVE.has(t.department)),
    bufferDays: bufferDays.filter((b) => ACTIVE.has(b.department)),
  }
}
