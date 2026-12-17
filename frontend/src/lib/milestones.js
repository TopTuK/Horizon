import { isAbsent, poolYearHours } from './planning'

const EPS = 1e-9
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/*
 * Milestones, for the Resource Planner.
 *
 * A milestone is a date range of its own: { id, name, color, start, end, activities }, where an activity is
 * { id, name, estimate } and `estimate` maps a pool id to man-hours. The hours a milestone has are what its
 * pools can deliver on the working days from `start` to `end`: each day counts only the people who are present,
 * so a vacation takes that person's efficient hours out. Hours outside every milestone belong to no milestone.
 * What the Smart Gantt books does not enter here.
 *
 * All functions take the planning context of lib/planning: { pools, members, cal }.
 */

/** Whether `value` is a date in the form the planner stores, `YYYY-MM-DD`. */
export const isDate = (value) => typeof value === 'string' && ISO_DATE.test(value)

/** The range a milestone covers: a missing or earlier end makes it a single day on `start`. */
export function milestoneRange(start, end) {
  if (!isDate(start)) return null
  return { from: start, to: isDate(end) && end > start ? end : start }
}

/** Man-hours a pool can deliver from `from` to `to` inclusive: each working day, only the people who are present. */
export function poolRangeCapacity(ctx, pool, from, to) {
  if (!from || !to || to < from) return 0
  let hours = 0
  for (const iso of ctx.cal.workingDaysBetween(from, to)) {
    for (const member of pool.members) {
      if (!isAbsent(member, iso)) hours += member.hoursPerDay || 0
    }
  }
  return hours
}

/** Working days from `from` to `to` inclusive. */
export function rangeWorkingDays(ctx, from, to) {
  if (!from || !to || to < from) return 0
  let days = 0
  for (const _iso of ctx.cal.workingDaysBetween(from, to)) days++
  return days
}

/** Man-hours every pool can deliver on one day: { poolId: hours }. Nothing on a non-working day. */
export function dayCapacity(ctx, iso) {
  const out = {}
  const working = ctx.cal.isWorkingISO(iso)
  for (const pool of ctx.pools) {
    let hours = 0
    if (working) {
      for (const member of pool.members) {
        if (!isAbsent(member, iso)) hours += member.hoursPerDay || 0
      }
    }
    out[pool.id] = hours
  }
  return out
}

/** Hours an activity estimates for a pool; zero for anything that is not a positive number. */
export const estimatedHours = (activity, poolId) => Math.max(0, Number(activity?.estimate?.[poolId]) || 0)

/** What a milestone's activities estimate in a pool. */
export const plannedHours = (milestone, poolId) =>
  (milestone?.activities || []).reduce((sum, activity) => sum + estimatedHours(activity, poolId), 0)

/** Man-hours a milestone asks of a pool beyond what its window offers, added up over every pool. */
export const hoursOver = (row) => Object.values(row?.overBy || {}).reduce((sum, hours) => sum + hours, 0)

/** Whether the day `iso` lies inside the milestone's window. */
export const covers = (milestone, iso) => milestone.from <= iso && iso <= milestone.to

/**
 * Milestones in start-date order, each with its figures per pool. `capacity` is what the window offers,
 * `planned` what its activities estimate, and `balance` what the window has left (negative when the milestone
 * asks for more than that). `overBy` holds only the shortfall of each pool. A milestone without two usable
 * dates is left out. `order` is the milestone's position, counted from 1.
 */
export function computeMilestones(ctx, milestones) {
  const poolIds = ctx.pools.map((p) => p.id)
  const rows = []
  for (const milestone of milestones || []) {
    const range = milestoneRange(milestone?.start, milestone?.end)
    if (!range) continue
    const capacity = {}
    for (const pool of ctx.pools) capacity[pool.id] = poolRangeCapacity(ctx, pool, range.from, range.to)
    const planned = Object.fromEntries(poolIds.map((id) => [id, plannedHours(milestone, id)]))
    const balance = Object.fromEntries(poolIds.map((id) => [id, capacity[id] - planned[id]]))
    const overBy = Object.fromEntries(poolIds.map((id) => [id, Math.max(0, planned[id] - capacity[id])]))
    rows.push({
      ...milestone,
      ...range,
      workingDays: rangeWorkingDays(ctx, range.from, range.to),
      capacity,
      planned,
      balance,
      overBy,
      over: poolIds.some((id) => balance[id] < -EPS),
    })
  }
  return rows
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
    .map((row, i) => ({ ...row, order: i + 1 }))
}

/**
 * What the milestones of one year do to each pool. `available` is the pool's capacity for the year, the figure
 * Statistics shows. `planned` adds the estimates of every milestone whose window touches the year, and `left`
 * is what remains of the pool. `after` is what remains once each of those milestones is deducted in date order:
 * { [order]: hours }, so the table can show a pool shrinking from milestone to milestone.
 */
export function poolMilestoneSummary(ctx, rows, year) {
  const first = `${year}-01-01`
  const last = `${year}-12-31`
  const inYear = (rows || []).filter((m) => m.from <= last && m.to >= first)
  return ctx.pools.map((pool) => {
    const available = poolYearHours(ctx, pool, year)
    let left = available
    const after = {}
    for (const m of inYear) {
      left -= m.planned[pool.id] || 0
      after[m.order] = left
    }
    return { id: pool.id, pool, available, planned: available - left, left, after, count: inYear.length }
  })
}
