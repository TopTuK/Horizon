/** Children keep the order of the activity list. A parent that is not in the list leaves its child a root. */
function childrenIndex(activities) {
  const ids = new Set(activities.map((activity) => activity.id))
  const byParent = new Map()
  for (const activity of activities) {
    const parentId = activity.parentId && activity.parentId !== activity.id && ids.has(activity.parentId) ? activity.parentId : null
    const list = byParent.get(parentId)
    if (list) list.push(activity)
    else byParent.set(parentId, [activity])
  }
  return byParent
}

/** Ids of every activity under `id`, not including `id`. */
export function descendantIds(activities, id) {
  const byParent = childrenIndex(activities)
  const ids = []
  const seen = new Set()
  const walk = (parentId) => {
    for (const child of byParent.get(parentId) || []) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      ids.push(child.id)
      walk(child.id)
    }
  }
  walk(id)
  return ids
}

/** The activity and every activity under it, in parent-then-child order. */
export function subtreeIds(activities, id) {
  return [id, ...descendantIds(activities, id)]
}

/**
 * Rows in tree order. `isOpen` hides the descendants of a collapsed activity.
 * Each row is `{ activity, depth, childCount }`.
 */
export function treeRows(activities, isOpen = () => true) {
  const byParent = childrenIndex(activities)
  const rows = []
  const walk = (parentId, depth) => {
    for (const activity of byParent.get(parentId) || []) {
      const childCount = (byParent.get(activity.id) || []).length
      rows.push({ activity, depth, childCount })
      if (childCount && isOpen(activity.id)) walk(activity.id, depth + 1)
    }
  }
  walk(null, 0)
  return rows
}

function extentEnd(result) {
  if (!result) return ''
  if (result.tailEnd && result.end && result.tailEnd > result.end) return result.tailEnd
  return result.end || result.tailEnd || ''
}

function aggregateSpans(spans) {
  let start = spans[0].start
  let end = spans[0].end
  for (const span of spans) {
    if (span.start < start) start = span.start
    if (span.end > end) end = span.end
  }
  return { start, end, rolledUp: true }
}

/**
 * Dates a child contributes to its parent: the bar that child displays, with a leaf's
 * forecast tail included so the parent covers work that is still unstaffed.
 */
function displayedSpan(activity, activities, results, seen) {
  if (seen.has(activity.id)) return null
  const next = new Set(seen).add(activity.id)
  const children = []
  for (const child of activities) {
    if (child.parentId !== activity.id || child.id === activity.id) continue
    const span = displayedSpan(child, activities, results, next)
    if (span?.start && span.end) children.push(span)
  }
  if (children.length) return aggregateSpans(children)
  const own = results[activity.id]
  const end = extentEnd(own)
  if (!own?.start || !end) return null
  return { start: own.start, end, rolledUp: false }
}

/**
 * Dates drawn on the roadmap. A parent spans the bars its children display, including an
 * estimate's forecast tail. An activity with no descendants keeps its own start and end.
 */
export function roadmapRange(activity, activities, results) {
  const span = displayedSpan(activity, activities, results, new Set())
  if (!span) return null
  if (span.rolledUp) return span
  const own = results[activity.id]
  return { start: own.start, end: own.end || own.start, rolledUp: false }
}

/** Span of a project's top-level activities, each of which already rolls up to its children. */
export function projectRange(activities, results) {
  const ranges = treeRows(activities, () => false)
    .map((row) => roadmapRange(row.activity, activities, results))
    .filter((range) => range?.start && range?.end)
  if (!ranges.length) return null
  let start = ranges[0].start
  let end = ranges[0].end
  for (const range of ranges) {
    if (range.start < start) start = range.start
    if (range.end > end) end = range.end
  }
  return { start, end }
}

/** A parent must be another activity on the same project, and must not be under the activity itself. */
export function acceptsParent(activities, id, parentId) {
  if (!parentId) return true
  if (parentId === id) return false
  const activity = activities.find((item) => item.id === id)
  const parent = activities.find((item) => item.id === parentId)
  if (!activity || !parent || parent.laneId !== activity.laneId) return false
  return !descendantIds(activities, id).includes(parentId)
}
