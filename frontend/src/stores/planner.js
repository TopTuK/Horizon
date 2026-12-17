import { defineStore } from 'pinia'
import { computed, nextTick, ref, watch } from 'vue'
import { YEARS, addDays, diffDays, endOfMonthISO, monthKey, parseKey, toISO } from '../lib/calendar'
import {
  activityAllocations,
  applyMemberMonthShare,
  applyMemberSpanShare,
  assignmentSpan,
  buildAssignments,
  computeActivity,
  findOverloads,
  memberDailyLoad,
  memberLoads,
  overloadedByMonth,
  planReleasedAlignment,
  poolLoad,
  uid,
} from '../lib/planning'
import { descendantIds, roadmapRange, subtreeIds, acceptsParent } from '../lib/hierarchy'
import { computeMilestones, poolMilestoneSummary } from '../lib/milestones'
import {
  DEFAULT_HOURS,
  LANE_COLORS,
  POOL_COLORS,
  canOpenDocument,
  defaultState,
  downloadJson,
  isValidState,
  makeMembers,
  prepareDocument,
} from '../lib/planDocument'
import { isMonthEditable } from '../components/gantt/editable'
import { isDefaultWorking, makeCalendar } from '../lib/workdays'
import { buildPlanReport, reportFilename } from '../lib/report'
import { downloadReportHtml } from '../lib/reportHtml'
import { plansApi } from '../services/api'
import { usePlans } from './plans'

/** How long after the last edit the plan is sent to the server. */
const SAVE_DELAY = 800
/** Waiting time before a failed save is tried again. It doubles with each failure, up to RETRY_MAX. */
const RETRY_MIN = 1000
const RETRY_MAX = 15000

const round = (v, step = 0.05) => Math.round(v / step) * step

/** "Design Pool" -> "Design"; used to name new members of a pool. */
const roleFromName = (name) => name.replace(/\s*pool\s*$/i, '').trim() || 'Member'

export const usePlanner = defineStore('planner', () => {
  /** The open plan's document. Every section of the planner reads and edits it. */
  const state = ref(defaultState())
  /** The open plan as the server knows it: { id, name, role, revision, updated_at }. */
  const plan = ref(null)
  /** 'none' | 'loading' | 'ready' | 'missing' | 'unsupported' | 'error' */
  const loadStatus = ref('none')
  /** Why the plan could not be loaded. */
  const loadError = ref(null)
  /** A plan this editor cannot open, kept so that it can still be downloaded. */
  const unreadable = ref(null)
  /** 'idle' | 'saving' | 'saved' | 'error' | 'conflict' */
  const saveStatus = ref('idle')
  const saveError = ref(null)
  const savedAt = ref(null)
  /** The revision the server holds, once a save has conflicted with it. */
  const serverRevision = ref(null)
  const editingId = ref(null)
  const expanded = ref({})
  /** Missing means the children are visible. `false` collapses that activity's descendants. */
  const treeOpen = ref({})
  const calendarModal = ref({ open: false, month: null })
  const absenceModal = ref({ open: false, memberId: null })
  const distributionModal = ref({ open: false, memberId: null, month: null })
  const burndownId = ref(null)
  /** The "new milestone" form, opened on a date range of the Resource Planner's calendar. */
  const milestoneModal = ref({ open: false, start: null, end: null })
  const milestoneEditingId = ref(null)
  /** The milestone whose days stand out on the calendar while its row is hovered. */
  const milestoneHoverId = ref(null)

  const cal = computed(() => makeCalendar(state.value.dayOverrides))
  const pools = computed(() => state.value.pools)
  /** memberId -> { ...member, poolId } */
  const members = computed(() => {
    const index = {}
    for (const p of state.value.pools) for (const m of p.members) index[m.id] = { ...m, poolId: p.id }
    return index
  })
  const ctx = computed(() => ({
    pools: state.value.pools,
    members: members.value,
    cal: cal.value,
  }))

  const year = computed({
    get: () => state.value.selectedYear,
    set: (v) => (state.value.selectedYear = v),
  })

  const results = computed(() =>
    Object.fromEntries(state.value.activities.map((a) => [a.id, computeActivity(a, ctx.value)])),
  )

  /** { 'YYYY-MM': { memberId: share of the member's month } } across all activities. */
  const memberLoad = computed(() => memberLoads(results.value))

  /** { memberId: { iso: { hours, acts } } } across all activities. */
  const memberDaily = computed(() => memberDailyLoad(results.value))

  /** Periods where a member is booked for more than 1 FTE (their efficient hours per day). */
  const overloads = computed(() => findOverloads(ctx.value, memberDaily.value))

  const overMonths = computed(() => overloadedByMonth(overloads.value))

  const load = computed(() => poolLoad(ctx.value, results.value, memberLoad.value, year.value, overMonths.value))

  /** Monthly load and hours of the selected year, split by activity, for every pool and member. */
  const allocByActivity = computed(() =>
    activityAllocations(ctx.value, state.value.swimlanes, state.value.activities, results.value, year.value),
  )

  /** Milestones in start-date order, each with the hours its window offers and what its activities plan per pool. */
  const milestoneRows = computed(() => computeMilestones(ctx.value, state.value.milestones))

  /** Per pool, for the selected year: what the milestones plan and what is left after each of them. */
  const milestonePools = computed(() => poolMilestoneSummary(ctx.value, milestoneRows.value, year.value))

  const editingMilestone = computed(() => state.value.milestones.find((m) => m.id === milestoneEditingId.value) || null)

  /** Overload periods of a member, optionally only those involving an activity and/or touching [from, to]. */
  function overloadsFor(memberId, { activityId = null, from = null, to = null } = {}) {
    return overloads.value.filter(
      (o) =>
        o.memberId === memberId &&
        (!activityId || o.activityIds.includes(activityId)) &&
        (!from || o.to >= from) &&
        (!to || o.from <= to),
    )
  }

  const activitiesByLane = computed(() => {
    const map = {}
    for (const lane of state.value.swimlanes) map[lane.id] = []
    for (const a of state.value.activities) (map[a.laneId] ||= []).push(a)
    return map
  })

  /** Roadmap dates. A parent spans its descendants; everyone else keeps the dates planning computed. */
  const schedules = computed(() =>
    Object.fromEntries(
      state.value.activities.map((activity) => [activity.id, roadmapRange(activity, state.value.activities, results.value)]),
    ),
  )

  const editing = computed(() => state.value.activities.find((a) => a.id === editingId.value) || null)

  function getActivity(id) {
    return state.value.activities.find((a) => a.id === id)
  }

  // Pools and members

  function getPool(id) {
    return state.value.pools.find((p) => p.id === id)
  }

  function addPool(name) {
    const clean = (name || '').trim() || `Pool ${state.value.pools.length + 1}`
    const role = roleFromName(clean)
    const pool = {
      id: uid(),
      name: clean,
      role,
      color: POOL_COLORS[state.value.pools.length % POOL_COLORS.length],
      members: makeMembers(role, 1),
    }
    state.value.pools.push(pool)
    return pool
  }

  function updatePool(id, patch) {
    const pool = getPool(id)
    if (pool) Object.assign(pool, patch)
  }

  /** Strips allocations of the given members from every activity. */
  function dropAllocations(memberIds) {
    const ids = new Set(memberIds)
    for (const a of state.value.activities) a.assignments = (a.assignments || []).filter((x) => !ids.has(x.memberId))
  }

  function removePool(id) {
    const pool = getPool(id)
    if (!pool) return
    dropAllocations(pool.members.map((m) => m.id))
    for (const a of state.value.activities) if (a.estimate) delete a.estimate[id]
    for (const m of state.value.milestones) for (const a of m.activities) if (a.estimate) delete a.estimate[id]
    state.value.pools = state.value.pools.filter((p) => p.id !== id)
  }

  function addMember(poolId) {
    const pool = getPool(poolId)
    if (!pool) return null
    const role = pool.role || roleFromName(pool.name)
    const taken = new Set(pool.members.map((m) => m.name))
    let n = pool.members.length + 1
    while (taken.has(`${role} ${n}`)) n++
    const hoursPerDay = pool.members.at(-1)?.hoursPerDay ?? DEFAULT_HOURS
    const member = { id: uid(), name: `${role} ${n}`, hoursPerDay, absences: [] }
    pool.members.push(member)
    return member
  }

  function updateMember(memberId, patch) {
    for (const p of state.value.pools) {
      const m = p.members.find((x) => x.id === memberId)
      if (m) return Object.assign(m, patch)
    }
  }

  function removeMember(memberId) {
    dropAllocations([memberId])
    for (const p of state.value.pools) p.members = p.members.filter((m) => m.id !== memberId)
  }

  /** Whether the member is assigned to any activity. */
  function isAssigned(memberId) {
    return state.value.activities.some((a) => (a.assignments || []).some((x) => x.memberId === memberId))
  }

  // Calendar

  function setDayWorking(y, m, d, working) {
    const iso = toISO(y, m, d)
    if (working === isDefaultWorking(y, m, d)) delete state.value.dayOverrides[iso]
    else state.value.dayOverrides[iso] = working
  }

  /** Restores the default weekend rule for a whole year, or for one month when given. */
  function resetCalendar(y, m = null) {
    const prefix = m === null ? `${y}-` : monthKey(y, m) + '-'
    for (const iso of Object.keys(state.value.dayOverrides)) {
      if (iso.startsWith(prefix)) delete state.value.dayOverrides[iso]
    }
  }

  function openCalendar(month = null) {
    calendarModal.value = { open: true, month }
  }

  // Vacations and absences: inclusive ranges on a member. A range that ends before it starts is ignored.

  const ABSENCE_KINDS = new Set(['vacation', 'absence'])

  function absenceValid({ kind, from, to }) {
    return ABSENCE_KINDS.has(kind) && typeof from === 'string' && typeof to === 'string' && from.length > 0 && to >= from
  }

  function memberRecord(memberId) {
    for (const p of state.value.pools) {
      const m = p.members.find((x) => x.id === memberId)
      if (m) return m
    }
    return null
  }

  function openAbsences(memberId) {
    if (!memberRecord(memberId)) return
    absenceModal.value = { open: true, memberId }
  }

  function closeAbsences() {
    absenceModal.value = { open: false, memberId: null }
  }

  function openDistribution(memberId, month = 0) {
    if (!memberRecord(memberId)) return
    const monthIndex = Number(month)
    const m = Number.isInteger(monthIndex) && monthIndex >= 0 && monthIndex <= 11 ? monthIndex : 0
    distributionModal.value = { open: true, memberId, month: m }
  }

  function closeDistribution() {
    distributionModal.value = { open: false, memberId: null, month: null }
  }

  /** `percent` is the quota for that month as a percent of 1 FTE. 0 clears the month. */
  function setMemberMonthShare(actId, memberId, month, percent) {
    const a = getActivity(actId)
    const monthIndex = Number(month)
    const quota = Number(percent)
    if (!a || !members.value[memberId] || !Number.isInteger(monthIndex) || monthIndex < 0 || monthIndex > 11 || !Number.isFinite(quota)) return
    a.assignments = applyMemberMonthShare(a, ctx.value, memberId, year.value, monthIndex, quota / 100)
  }

  /** `percent` is the quota for the inclusive span as a percent of 1 FTE. 0 clears those days. */
  function setMemberSpanShare(actId, memberId, from, to, percent) {
    const a = getActivity(actId)
    const quota = Number(percent)
    if (!a || !members.value[memberId] || typeof from !== 'string' || typeof to !== 'string' || !Number.isFinite(quota)) return
    a.assignments = applyMemberSpanShare(a, ctx.value, memberId, from, to, quota / 100)
  }

  function addAbsence(memberId, { kind, from, to }) {
    const member = memberRecord(memberId)
    if (!member || !absenceValid({ kind, from, to })) return null
    if (!Array.isArray(member.absences)) member.absences = []
    const absence = { id: uid(), kind, from, to }
    member.absences.push(absence)
    return absence
  }

  function updateAbsence(memberId, absenceId, patch) {
    const member = memberRecord(memberId)
    const absence = member?.absences?.find((a) => a.id === absenceId)
    if (!absence) return false
    const next = {
      kind: patch.kind ?? absence.kind,
      from: patch.from ?? absence.from,
      to: patch.to ?? absence.to,
    }
    if (!absenceValid(next)) return false
    Object.assign(absence, next)
    return true
  }

  function removeAbsence(memberId, absenceId) {
    const member = memberRecord(memberId)
    if (!member?.absences) return
    member.absences = member.absences.filter((a) => a.id !== absenceId)
  }

  // Swimlanes

  function addSwimlane(name) {
    const lane = {
      id: uid(),
      name: name || `Project ${state.value.swimlanes.length + 1}`,
      color: LANE_COLORS[state.value.swimlanes.length % LANE_COLORS.length],
      collapsed: false,
    }
    state.value.swimlanes.push(lane)
    return lane
  }

  function updateSwimlane(id, patch) {
    const lane = state.value.swimlanes.find((l) => l.id === id)
    if (lane) Object.assign(lane, patch)
  }

  function removeSwimlane(id) {
    state.value.swimlanes = state.value.swimlanes.filter((l) => l.id !== id)
    state.value.activities = state.value.activities.filter((a) => a.laneId !== id)
  }

  function setSwimlaneOrder(lanes) {
    state.value.swimlanes = lanes
  }

  // Activities

  /** Starts never fall on a non-working day, and a fixed activity always ends on a working day. */
  function normalizeDates(a) {
    a.start = cal.value.nextWorking(a.start)
    if (a.mode === 'fixed') {
      if (!a.end || a.end < a.start) a.end = a.start
      a.end = cal.value.prevWorking(a.end)
      if (a.end < a.start) a.end = a.start
    }
  }

  function addActivity(laneId, start, mode = 'estimate') {
    const activity = {
      id: uid(),
      laneId,
      parentId: null,
      name: `Activity ${state.value.activities.length + 1}`,
      mode,
      start,
      end: addDays(start, 59),
      estimate: Object.fromEntries(state.value.pools.map((p, i) => [p.id, i === 0 ? 480 : 120])),
      assignments: [],
    }
    normalizeDates(activity)
    state.value.activities.push(activity)
    expanded.value[activity.id] = true
    return activity
  }

  function updateActivity(id, patch) {
    const a = getActivity(id)
    if (!a) return
    const { laneId, parentId, ...rest } = patch
    Object.assign(a, rest)
    if ('start' in rest || 'end' in rest || 'mode' in rest) normalizeDates(a)
    if ('parentId' in patch) setParent(id, parentId || null)
    if (laneId) moveToProject(id, laneId)
  }

  function removeActivity(id) {
    const ids = new Set(subtreeIds(state.value.activities, id))
    state.value.activities = state.value.activities.filter((a) => !ids.has(a.id))
    if (ids.has(editingId.value)) editingId.value = null
  }

  /** Shifts one activity's own dates. A fixed end keeps its length; assignment bounds move with it. */
  function shiftDates(a, shift) {
    if (!shift) return
    if (a.mode === 'fixed') a.end = addDays(a.end, shift)
    a.start = addDays(a.start, shift)
    for (const x of a.assignments || []) {
      if (x.from) x.from = cal.value.nextWorking(addDays(x.from, shift))
      if (x.to) x.to = cal.value.prevWorking(addDays(x.to, shift))
      if (x.from && x.to && x.to < x.from) x.to = x.from
    }
    normalizeDates(a)
  }

  /**
   * Moves the start date, keeping the duration (fixed) and shifting assignment ranges by the same number of days.
   * The same shift is applied to every descendant, so a parent drag moves the whole tree.
   * A different project takes the tree with it and leaves the moved activity as a root there.
   */
  function moveActivity(id, newStart, laneId) {
    const a = getActivity(id)
    if (!a || !newStart) return
    const shift = diffDays(a.start, newStart)
    if (shift) {
      for (const activityId of subtreeIds(state.value.activities, id)) {
        const activity = getActivity(activityId)
        if (activity) shiftDates(activity, shift)
      }
    }
    if (laneId && laneId !== a.laneId) moveToProject(id, laneId)
  }

  function resizeActivity(id, edge, date) {
    const a = getActivity(id)
    if (!a || descendantIds(state.value.activities, id).length) return
    if (edge === 'start') a.start = date <= a.end ? date : a.end
    else a.end = date >= a.start ? date : a.start
    normalizeDates(a)
  }

  /** A new activity under `parentId`, on the same project, starting where the parent's roadmap bar starts. */
  function addChild(parentId) {
    const parent = getActivity(parentId)
    if (!parent) return null
    const child = addActivity(parent.laneId, schedules.value[parent.id]?.start || parent.start, parent.mode)
    child.parentId = parent.id
    treeOpen.value[parent.id] = true
    return child
  }

  /** Moves the activity and its descendants onto another project. The moved activity becomes a root there. */
  function moveToProject(id, laneId) {
    const activity = getActivity(id)
    if (!activity || !laneId || activity.laneId === laneId) return
    if (!state.value.swimlanes.some((lane) => lane.id === laneId)) return
    const ids = new Set(subtreeIds(state.value.activities, id))
    for (const item of state.value.activities) {
      if (ids.has(item.id)) item.laneId = laneId
    }
    activity.parentId = null
  }

  /** Places an activity under another activity on the same project. A cycle or a cross-project parent is refused. */
  function setParent(id, parentId) {
    const activity = getActivity(id)
    if (!activity || !acceptsParent(state.value.activities, id, parentId || null)) return false
    activity.parentId = parentId || null
    if (activity.parentId) treeOpen.value[activity.parentId] = true
    return true
  }

  function isTreeOpen(id) {
    return treeOpen.value[id] !== false
  }

  function toggleTree(id) {
    treeOpen.value[id] = !isTreeOpen(id)
  }

  // Assignments: { id, memberId, share (part of 1 FTE), from, to }; a null bound follows the activity
  // (from = activity start; to = fixed end, or "until the estimate is covered").

  const clampShare = (v) => Math.max(0.05, Math.min(5, round(Number(v) || 0)))

  function getAssignment(actId, asgId) {
    return getActivity(actId)?.assignments.find((x) => x.id === asgId)
  }

  function addAssignment(actId, { memberId, share = 1, from = null, to = null }) {
    const a = getActivity(actId)
    if (!a || !members.value[memberId]) return null
    a.assignments.push({ id: uid(), memberId, share: clampShare(share), from: null, to: null })
    const x = a.assignments[a.assignments.length - 1]
    updateAssignment(actId, x.id, { from, to })
    return x
  }

  /** patch: { share?, from?, to? }; dates snap to working days (from forward, to backward). */
  function updateAssignment(actId, asgId, patch) {
    const a = getActivity(actId)
    const x = getAssignment(actId, asgId)
    if (!x) return
    if ('share' in patch) x.share = clampShare(patch.share)
    if ('from' in patch) {
      const v = patch.from ? cal.value.nextWorking(patch.from) : null
      x.from = v && v > a.start ? v : null
    }
    if ('to' in patch) {
      const v = patch.to ? cal.value.prevWorking(patch.to) : null
      x.to = v && a.mode === 'fixed' && v >= a.end ? null : v
    }
    const span = assignmentSpan(a, x)
    if (span.to && span.to < span.from) {
      if ('from' in patch) x.to = span.from
      else x.from = span.to > a.start ? span.to : null
    }
  }

  function removeAssignment(actId, asgId) {
    const a = getActivity(actId)
    if (a) a.assignments = a.assignments.filter((x) => x.id !== asgId)
  }

  /** Splits a range in two; the second part starts on the given (working) day with the same share. */
  function splitAssignment(actId, asgId, at) {
    const a = getActivity(actId)
    const x = getAssignment(actId, asgId)
    if (!x) return
    const span = assignmentSpan(a, x)
    const start = cal.value.nextWorking(at)
    const firstEnd = cal.value.prevWorking(addDays(start, -1))
    if (start <= span.from || firstEnd < span.from || (span.to && start > span.to)) return
    const second = { id: uid(), memberId: x.memberId, share: x.share, from: start, to: x.to }
    x.to = firstEnd
    a.assignments.splice(a.assignments.indexOf(x) + 1, 0, second)
  }

  /** First working day of a month as an assignment start (null when it is the activity start or earlier). */
  function monthStartFor(a, key) {
    const { y, m } = parseKey(key)
    const first = cal.value.nextWorking(toISO(y, m, 1))
    return first > a.start ? first : null
  }

  /** Whether the member has a range on the activity that touches the month. */
  function hasAssignmentIn(actId, key, memberId) {
    const a = getActivity(actId)
    if (!a) return false
    const r = results.value[actId]
    const { y, m } = parseKey(key)
    const ms = toISO(y, m, 1)
    const me = endOfMonthISO(y, m)
    return a.assignments.some((x) => {
      if (x.memberId !== memberId) return false
      const s = assignmentSpan(a, x)
      return s.from <= me && (s.to || r?.end || '9999-12-31') >= ms
    })
  }

  /** Drop of a pool member on an activity month: 100% from that month on, unless already assigned there. */
  function assignFromMonth(actId, key, memberId) {
    const a = getActivity(actId)
    if (!a || hasAssignmentIn(actId, key, memberId)) return
    addAssignment(actId, { memberId, share: 1, from: monthStartFor(a, key), to: null })
  }

  /** Moves a range to another activity (or to another month of the same one), starting at the target month. */
  function moveAssignment(fromActId, asgId, toActId, key) {
    const x = getAssignment(fromActId, asgId)
    const target = getActivity(toActId)
    if (!x || !target) return
    if (fromActId === toActId) {
      updateAssignment(toActId, asgId, { from: monthStartFor(target, key) })
      return
    }
    const { memberId, share } = x
    removeAssignment(fromActId, asgId)
    addAssignment(toActId, { memberId, share, from: monthStartFor(target, key), to: null })
  }

  /** options: { memberIds, share } */
  function assignEvenly(id, options) {
    const a = getActivity(id)
    if (!a) return
    a.assignments = buildAssignments(a, ctx.value, options).map((x) =>
      x.from === a.start && (x.to === null || x.to === a.end) ? { ...x, from: null, to: null } : x,
    )
  }

  function clearAssignments(id) {
    const a = getActivity(id)
    if (a) a.assignments = []
  }

  /** Month keys the alignment can touch: one chart-year month, or every editable month when `key` is null. */
  function alignmentMonths(act, key) {
    if (!act) return []
    if (key) {
      const { y, m } = parseKey(key)
      return y === year.value && isMonthEditable(act, year.value, m) ? [key] : []
    }
    const keys = []
    for (let m = 0; m < 12; m++) if (isMonthEditable(act, year.value, m)) keys.push(monthKey(year.value, m))
    return keys
  }

  /**
   * Quota freed by other activities that end during the month, placed on this activity through
   * the month's last working day. `key` null covers every editable month of the chart year.
   * Does not change assignments.
   */
  function previewReleased(actId, key) {
    const a = getActivity(actId)
    if (!a) return { assignments: [], changes: [] }
    return planReleasedAlignment(a, state.value.activities, results.value, ctx.value, alignmentMonths(a, key))
  }

  /** Applies previewReleased. A second call is a no-op once that freed quota is already here. */
  function alignReleased(actId, key) {
    const plan = previewReleased(actId, key)
    const a = getActivity(actId)
    if (a && plan.changes.length) a.assignments = plan.assignments
    return plan
  }

  function toggleExpanded(id) {
    expanded.value[id] = !expanded.value[id]
  }

  // Milestones: { id, name, color, start, end, activities: [{ id, name, estimate: { poolId: hours } }] }.
  // Every milestone is a date range of its own. Dates stay as they were entered; only the working days
  // inside count. What the hours mean is in lib/milestones.

  function getMilestone(id) {
    return state.value.milestones.find((m) => m.id === id)
  }

  /** A missing name is numbered, a missing or earlier end makes one day on `start`. The new milestone opens in the editor. */
  function addMilestone({ name, start, end }) {
    if (!start) return null
    const milestone = {
      id: uid(),
      name: (name || '').trim() || `Milestone ${state.value.milestones.length + 1}`,
      color: LANE_COLORS[state.value.milestones.length % LANE_COLORS.length],
      start,
      end: end && end > start ? end : start,
      activities: [],
    }
    state.value.milestones.push(milestone)
    milestoneEditingId.value = milestone.id
    return milestone
  }

  /**
   * patch: { name?, color?, start?, end? }. The end never lands before the start: whichever date was moved
   * takes the other along.
   */
  function updateMilestone(id, patch) {
    const m = getMilestone(id)
    if (!m) return
    if ('name' in patch) m.name = (patch.name || '').trim() || 'Untitled milestone'
    if (patch.color) m.color = patch.color
    const start = patch.start || m.start
    const end = patch.end || m.end
    if (patch.start) m.start = start
    if (patch.end) m.end = end
    if (end < start) {
      if (patch.end && !patch.start) m.start = end
      else m.end = start
    }
  }

  function removeMilestone(id) {
    state.value.milestones = state.value.milestones.filter((m) => m.id !== id)
    if (milestoneEditingId.value === id) milestoneEditingId.value = null
    if (milestoneHoverId.value === id) milestoneHoverId.value = null
  }

  function getMilestoneActivity(milestoneId, activityId) {
    return getMilestone(milestoneId)?.activities.find((a) => a.id === activityId)
  }

  /** A new activity with no hours yet. A missing name is numbered. */
  function addMilestoneActivity(milestoneId, name = '') {
    const m = getMilestone(milestoneId)
    if (!m) return null
    const activity = { id: uid(), name: (name || '').trim() || `Activity ${m.activities.length + 1}`, estimate: {} }
    m.activities.push(activity)
    return activity
  }

  /** patch: { name? }. */
  function updateMilestoneActivity(milestoneId, activityId, patch) {
    const activity = getMilestoneActivity(milestoneId, activityId)
    if (!activity) return
    if ('name' in patch) activity.name = (patch.name || '').trim() || 'Untitled'
  }

  /** Sets one pool's hours on a milestone activity. Anything that is not a positive number clears the pool. */
  function setMilestoneEstimate(milestoneId, activityId, poolId, hours) {
    const activity = getMilestoneActivity(milestoneId, activityId)
    if (!activity) return
    const v = Number(hours)
    const estimate = { ...(activity.estimate || {}) }
    if (v > 0) estimate[poolId] = v
    else delete estimate[poolId]
    activity.estimate = estimate
  }

  function removeMilestoneActivity(milestoneId, activityId) {
    const m = getMilestone(milestoneId)
    if (m) m.activities = m.activities.filter((a) => a.id !== activityId)
  }

  /** Opens the "new milestone" form on a date range, which is one day when only `start` is given. */
  function openMilestoneDialog(start, end = start) {
    const from = start || null
    milestoneModal.value = { open: true, start: from, end: end && (!from || end >= from) ? end : from }
  }

  function closeMilestoneDialog() {
    milestoneModal.value = { open: false, start: null, end: null }
  }

  // Opening and saving
  //
  // A plan is saved shortly after each edit. Requests never overlap: one loop sends the document as it
  // was when the request starts, and sends again if edits arrived meanwhile. Saves carry the revision
  // they started from, so edits made elsewhere are never overwritten without asking.

  let dirty = false // the document changed since the last request started
  let timer = null
  let running = null // promise of the save loop that is running
  let attempt = null // { settled } of the request in flight
  let stopWatching = null
  let failures = 0
  let wake = null // ends a pause between retries early
  let keepNext = false // the next request has to outlive the page
  let loadId = 0
  const waiters = new Set() // resolved once the request in flight has settled

  const snapshot = () => JSON.parse(JSON.stringify(state.value))

  function markDirty() {
    dirty = true
    if (saveStatus.value !== 'conflict') saveStatus.value = 'saving'
    clearTimeout(timer)
    timer = setTimeout(runSaveLoop, SAVE_DELAY)
  }

  function release() {
    for (const resolve of waiters) resolve()
    waiters.clear()
  }

  function runSaveLoop() {
    timer = null
    running ||= saveLoop().finally(() => {
      running = null
      release()
    })
    return running
  }

  function pause(ms) {
    return new Promise((resolve) => {
      const handle = setTimeout(() => {
        wake = null
        resolve()
      }, ms)
      wake = () => {
        clearTimeout(handle)
        wake = null
        resolve()
      }
    })
  }

  async function saveLoop() {
    try {
      while (dirty && plan.value) {
        dirty = false
        saveStatus.value = 'saving'
        const base = plan.value
        const payload = snapshot()
        const keepalive = keepNext
        keepNext = false
        let settle
        const settled = new Promise((resolve) => (settle = resolve))
        attempt = { settled }

        let summary = null
        let failure = null
        try {
          summary = await plansApi.save(base.id, payload, base.revision, { keepalive })
        } catch (err) {
          failure = err
        }
        attempt = null
        settle()
        release()
        // Another plan was opened meanwhile: this result belongs to the previous one.
        if (plan.value !== base) continue

        if (!failure) {
          Object.assign(base, { revision: summary.revision, updated_at: summary.updated_at, name: summary.name })
          usePlans().touch(summary)
          failures = 0
          savedAt.value = new Date()
          saveError.value = null
          saveStatus.value = dirty ? 'saving' : 'saved'
        } else if (failure.status === 409) {
          serverRevision.value = failure.body?.current_revision ?? null
          saveError.value = failure
          dirty = true
          saveStatus.value = 'conflict'
          return
        } else {
          saveError.value = failure
          dirty = true
          saveStatus.value = 'error'
          // Signing in again, or a plan deleted elsewhere, needs the person; anything else is retried.
          if (failure.status === 401 || failure.status === 404) return
          failures += 1
          await pause(Math.min(RETRY_MAX, RETRY_MIN * 2 ** (failures - 1)))
          if (plan.value !== base) return
        }
      }
    } finally {
      release()
    }
  }

  /** Sends pending changes now and resolves once that request has settled, whether or not it succeeded. */
  async function flushSave({ keepalive = false } = {}) {
    // Edits are noticed by the watcher just before the next render; an edit made in this tick must count too.
    await nextTick()
    clearTimeout(timer)
    timer = null
    wake?.()
    const pending = dirty && plan.value && saveStatus.value !== 'conflict'
    if (pending) {
      keepNext ||= keepalive
      runSaveLoop()
    }
    if (!attempt && !(pending && running)) return
    await new Promise((resolve) => waiters.add(resolve))
  }

  function hasUnsavedChanges() {
    return dirty
  }

  /** Opens a saved plan. The editor is only shown once it has arrived and can be opened. */
  async function openPlan(id) {
    await flushSave()
    close()
    absenceModal.value = { open: false, memberId: null }
    distributionModal.value = { open: false, memberId: null, month: null }
    milestoneModal.value = { open: false, start: null, end: null }
    const token = ++loadId
    loadStatus.value = 'loading'
    loadError.value = null
    unreadable.value = null

    let response
    try {
      response = await plansApi.get(id)
    } catch (err) {
      if (token !== loadId) return
      loadStatus.value = err.status === 404 ? 'missing' : 'error'
      loadError.value = err
      return
    }
    if (token !== loadId) return
    if (!isValidState(response.data) || !canOpenDocument(response.data)) {
      // Left untouched: no editor is shown for it, so nothing can save over it.
      unreadable.value = response
      loadStatus.value = 'unsupported'
      return
    }

    const upgraded = response.data.version !== prepareDocument(response.data).version
    plan.value = {
      id: response.id,
      name: response.name,
      role: response.role,
      revision: response.revision,
      updated_at: response.updated_at,
    }
    state.value = prepareDocument(response.data)
    editingId.value = null
    milestoneEditingId.value = null
    milestoneHoverId.value = null
    expanded.value = {}
    treeOpen.value = {}
    savedAt.value = response.updated_at ? new Date(response.updated_at) : null
    saveStatus.value = 'idle'
    saveError.value = null
    serverRevision.value = null
    dirty = false
    loadStatus.value = 'ready'
    stopWatching = watch(state, markDirty, { deep: true })
    // A version-4 plan is upgraded in memory. The usual save then writes version 5 back.
    if (upgraded) markDirty()
  }

  /** Forgets the open plan. Whatever is still in flight is left to finish on its own. */
  function close() {
    stopWatching?.()
    stopWatching = null
    clearTimeout(timer)
    timer = null
    wake?.()
    dirty = false
  }

  async function rename(name) {
    const open = plan.value
    const clean = name.trim()
    if (!open || !clean || clean === open.name) return
    const summary = await plansApi.rename(open.id, clean)
    if (plan.value?.id === open.id) plan.value.name = summary.name
    usePlans().touch(summary)
  }

  /** Resolves a conflict by saving the edits made here over what the server holds. */
  async function keepMyChanges() {
    const open = plan.value
    if (!open || saveStatus.value !== 'conflict') return
    open.revision = serverRevision.value ?? (await plansApi.get(open.id)).revision
    serverRevision.value = null
    dirty = true
    saveStatus.value = 'saving'
    await flushSave()
  }

  /** Resolves a conflict by dropping the edits made here and taking what the server holds. */
  function reloadFromServer() {
    return openPlan(plan.value?.id)
  }

  /** Tries a failed save again now, instead of after the usual pause. */
  function retrySave() {
    return flushSave()
  }

  function exportJson() {
    downloadJson(state.value, `horizon-roadmap-${new Date().toISOString().slice(0, 10)}.json`)
  }

  /** Downloads the open plan as an HTML or PDF report for the selected year. Does nothing until the plan is ready. */
  async function downloadReport(format) {
    if (loadStatus.value !== 'ready') return
    const report = buildPlanReport({
      planName: plan.value?.name || 'Plan',
      year: year.value,
      generatedAt: new Date(),
      state: state.value,
      ctx: ctx.value,
      results: results.value,
      load: load.value,
      allocByActivity: allocByActivity.value,
      overloads: overloads.value,
    })
    const ext = format === 'pdf' ? 'pdf' : 'html'
    const filename = reportFilename(report.planName, report.year, ext)
    if (format === 'pdf') {
      const { downloadReportPdf } = await import('../lib/reportPdf')
      await downloadReportPdf(report, filename)
      return
    }
    downloadReportHtml(report, filename)
  }

  /** Downloads a plan this editor cannot open, so that nothing is lost. */
  function exportUnreadable() {
    if (unreadable.value) downloadJson(unreadable.value.data, `horizon-plan-${unreadable.value.id}.json`)
  }

  async function importJson(file) {
    let parsed
    try {
      parsed = JSON.parse(await file.text())
    } catch {
      throw new Error('This file is not a valid JSON file.')
    }
    if (!isValidState(parsed)) throw new Error('This file is not a Horizon roadmap export.')
    if (!canOpenDocument(parsed)) throw new Error('This file was exported by another version of Horizon.')
    state.value = prepareDocument(parsed)
    editingId.value = null
    milestoneEditingId.value = null
    treeOpen.value = {}
  }

  function reset() {
    state.value = defaultState()
    editingId.value = null
    milestoneEditingId.value = null
    expanded.value = {}
    treeOpen.value = {}
  }

  return {
    state,
    plan,
    loadStatus,
    loadError,
    unreadable,
    saveStatus,
    saveError,
    savedAt,
    serverRevision,
    year,
    cal,
    ctx,
    pools,
    members,
    memberLoad,
    memberDaily,
    overloads,
    overloadsFor,
    results,
    load,
    allocByActivity,
    activitiesByLane,
    schedules,
    editingId,
    editing,
    expanded,
    isTreeOpen,
    toggleTree,
    calendarModal,
    absenceModal,
    distributionModal,
    burndownId,
    milestoneModal,
    milestoneEditingId,
    milestoneHoverId,
    milestoneRows,
    milestonePools,
    editingMilestone,
    getActivity,
    getPool,
    addPool,
    updatePool,
    removePool,
    addMember,
    updateMember,
    removeMember,
    isAssigned,
    setDayWorking,
    resetCalendar,
    openCalendar,
    openAbsences,
    closeAbsences,
    openDistribution,
    closeDistribution,
    setMemberMonthShare,
    setMemberSpanShare,
    addAbsence,
    updateAbsence,
    removeAbsence,
    addSwimlane,
    updateSwimlane,
    removeSwimlane,
    setSwimlaneOrder,
    addActivity,
    addChild,
    updateActivity,
    removeActivity,
    moveActivity,
    moveToProject,
    setParent,
    resizeActivity,
    addAssignment,
    updateAssignment,
    removeAssignment,
    splitAssignment,
    hasAssignmentIn,
    assignFromMonth,
    moveAssignment,
    assignEvenly,
    clearAssignments,
    previewReleased,
    alignReleased,
    toggleExpanded,
    getMilestone,
    addMilestone,
    updateMilestone,
    removeMilestone,
    addMilestoneActivity,
    updateMilestoneActivity,
    setMilestoneEstimate,
    removeMilestoneActivity,
    openMilestoneDialog,
    closeMilestoneDialog,
    openPlan,
    close,
    flushSave,
    hasUnsavedChanges,
    rename,
    keepMyChanges,
    reloadFromServer,
    retrySave,
    exportJson,
    downloadReport,
    exportUnreadable,
    importJson,
    reset,
  }
})
