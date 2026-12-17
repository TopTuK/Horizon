import { YEARS } from './calendar'
import { uid } from './planning'

/** Format version of the plan document. Bump it only for a change an older document cannot express. */
export const VERSION = 6

/** Oldest document the editor can still open. Anything older is left untouched. */
export const MIN_VERSION = 4

/** Where plans were kept before accounts existed. The landing page offers to import it once. */
export const BROWSER_PLAN_KEY = 'horizon-state'

export const LANE_COLORS = ['#818cf8', '#34d399', '#f472b6', '#fbbf24', '#38bdf8', '#a78bfa', '#fb7185', '#2dd4bf']
export const POOL_COLORS = ['#818cf8', '#34d399', '#fbbf24', '#f472b6', '#38bdf8', '#fb7185', '#a78bfa', '#2dd4bf']
export const DEFAULT_HOURS = 6

/** `count` people of a role, "Developer 1", "Developer 2", …, each with the same efficient hours per day. */
export function makeMembers(role, count, hoursPerDay = DEFAULT_HOURS) {
  return Array.from({ length: count }, (_, i) => ({ id: uid(), name: `${role} ${i + 1}`, hoursPerDay, absences: [] }))
}

function makePool(id, name, role, color, count, hoursPerDay) {
  return { id, name, role, color, members: makeMembers(role, count, hoursPerDay) }
}

export function defaultState() {
  return {
    version: VERSION,
    pools: [
      makePool('dev', 'Developer Pool', 'Developer', POOL_COLORS[0], 8),
      makePool('test', 'Testing Pool', 'Tester', POOL_COLORS[1], 4),
    ],
    /** Days that differ from the default (weekdays working, weekends off): { 'YYYY-MM-DD': isWorking } */
    dayOverrides: {},
    selectedYear: YEARS[0],
    swimlanes: [],
    activities: [],
    /** Milestones of the Resource Planner: [{ id, name, color, start, end, activities: [{ id, name, estimate }] }] */
    milestones: [],
  }
}

export function isValidState(s) {
  return s && typeof s === 'object' && Array.isArray(s.pools) && Array.isArray(s.swimlanes) && Array.isArray(s.activities)
}

/** A document this version of the editor can open, including one it still has to upgrade. */
export function canOpenDocument(data) {
  return !!data && Number.isInteger(data.version) && data.version >= MIN_VERSION && data.version <= VERSION
}

/**
 * Walks an older document to the current version. A version-4 activity has no parent, so each one becomes a
 * root. A version-5 document has no milestones; normalizeDocument adds the empty list. A current document
 * is returned as it was stored.
 */
export function migrateDocument(data) {
  if (!data || !Number.isInteger(data.version) || data.version >= VERSION) return data
  let migrated = data
  if (migrated.version < 5) {
    migrated = {
      ...migrated,
      version: 5,
      activities: (migrated.activities || []).map((activity) => ({
        ...activity,
        parentId: activity.parentId ?? null,
      })),
    }
  }
  return { ...migrated, version: VERSION }
}

function normalizeMember(member) {
  return { ...member, absences: Array.isArray(member.absences) ? member.absences : [] }
}

function normalizePool(pool) {
  return { ...pool, members: (pool.members || []).map(normalizeMember) }
}

function linkedParent(activity, byId) {
  const parentId = activity.parentId || null
  if (!parentId || parentId === activity.id) return null
  const parent = byId.get(parentId)
  if (!parent || parent.laneId !== activity.laneId) return null
  return parentId
}

/** Assignments always exist, and a parent that is missing, itself, on another project, or in a cycle becomes a root. */
function normalizeActivities(activities) {
  const list = (activities || []).map((activity) => ({
    ...activity,
    assignments: Array.isArray(activity.assignments) ? activity.assignments : [],
    parentId: activity.parentId ?? null,
  }))
  const byId = new Map(list.filter((activity) => activity.id).map((activity) => [activity.id, activity]))
  for (const activity of list) activity.parentId = linkedParent(activity, byId)
  for (const activity of list) {
    const seen = new Set()
    let cursor = activity
    while (cursor?.parentId) {
      if (seen.has(cursor.id)) break
      seen.add(cursor.id)
      const parent = byId.get(cursor.parentId)
      if (!parent) break
      if (seen.has(parent.id)) {
        cursor.parentId = null
        break
      }
      cursor = parent
    }
  }
  return list
}

/** A milestone always has its activities, and each of them its per-pool estimate. */
function normalizeMilestones(milestones) {
  if (!Array.isArray(milestones)) return []
  return milestones.filter((m) => m && typeof m === 'object').map((m) => ({
    ...m,
    activities: (Array.isArray(m.activities) ? m.activities : [])
      .filter((a) => a && typeof a === 'object')
      .map((a) => ({ ...a, estimate: a.estimate && typeof a.estimate === 'object' ? a.estimate : {} })),
  }))
}

/**
 * A stored document as the editor expects it: defaults for anything missing, an assignments array on every
 * activity, and an activities array on every milestone.
 */
export function normalizeDocument(data) {
  const base = defaultState()
  const document = {
    ...base,
    ...data,
    pools: (data.pools ?? base.pools).map(normalizePool),
    activities: normalizeActivities(data.activities),
    milestones: normalizeMilestones(data.milestones),
  }
  delete document.businessDays
  return document
}

/** Upgrade an older document, then fill in anything the editor assumes is present. */
export function prepareDocument(data) {
  return normalizeDocument(migrateDocument(data))
}

function isUntouchedPool(pool) {
  const expected = pool.id === 'dev' ? 8 : pool.id === 'test' ? 4 : 0
  return (
    pool.members.length === expected &&
    pool.members.every(
      (m, i) =>
        m.name === `${pool.role} ${i + 1}` && m.hoursPerDay === DEFAULT_HOURS && !(m.absences || []).length,
    )
  )
}

/** Whether a document holds anything a person entered, as opposed to the plan a new browser starts with. */
export function hasWork(plan) {
  return (
    plan.activities.length > 0 ||
    (plan.milestones || []).length > 0 ||
    plan.swimlanes.length > 0 ||
    Object.keys(plan.dayOverrides || {}).length > 0 ||
    plan.selectedYear !== defaultState().selectedYear ||
    plan.pools.length !== 2 ||
    !plan.pools.every(isUntouchedPool)
  )
}

/**
 * The plan this browser kept before accounts existed, when it holds work worth keeping.
 * Reading a browser's storage can fail or hold anything, so this never throws.
 */
export function readBrowserPlan(storage = localStorage) {
  try {
    const raw = storage.getItem(BROWSER_PLAN_KEY)
    if (!raw) return null
    const plan = JSON.parse(raw)
    if (!isValidState(plan) || !canOpenDocument(plan) || !hasWork(plan)) return null
    return migrateDocument(plan)
  } catch {
    return null
  }
}

export function discardBrowserPlan(storage = localStorage) {
  storage.removeItem(BROWSER_PLAN_KEY)
}

/** Offers `data` to the browser as a JSON download. */
export function downloadJson(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
