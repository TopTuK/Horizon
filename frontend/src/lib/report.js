import { MONTHS, formatDate } from './calendar'
import { assignmentSpan, fmtHours, fmtNum, memberYearDays, poolDayHours, poolYearHours } from './planning'

const EPS = 1e-9

/** `horizon-roadmap-2026.html` — letters and digits from the plan name, the rest become hyphens. */
export function reportFilename(planName, year, ext) {
  const slug = String(planName || '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  return `horizon-${slug || 'plan'}-${year}.${ext}`
}

/** Local date and time, `2026-11-30 13:05`. */
export function formatGeneratedAt(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function shareLabel(share) {
  return `${fmtNum((share || 0) * 100, 0)}%`
}

/** One month cell: "-" when nothing is booked, otherwise "42% | 120 h". `scale` turns a pool's FTE-people into a share of its members. */
export function monthLabel(load, hours, scale = 1) {
  if (!(hours > 0.05) && !(Math.abs(load) > EPS)) return '-'
  return `${shareLabel(load * scale)} | ${fmtHours(hours)} h`
}

export function modeLabel(activity) {
  if (activity.mode === 'fixed') return 'Fixed'
  return activity.complete ? 'Estimate' : 'Estimate, not covered'
}

/** Non-zero per-pool figures, e.g. "480 h Developer Pool | 120 h Testing Pool". A null pick means the figure does not apply. */
export function poolFigure(pools, pick) {
  const parts = []
  for (const pool of pools) {
    const value = pick(pool)
    if (value == null || !(value > 0.5)) continue
    parts.push(`${fmtHours(value)} h ${pool.name}`)
  }
  return parts.join(' | ') || '-'
}

export function absenceLabel(absence) {
  const kind = absence.kind === 'vacation' ? 'Vacation' : absence.kind === 'absence' ? 'Absence' : absence.kind || 'Away'
  return `${kind} ${formatDate(absence.from)} - ${formatDate(absence.to)}`
}

/**
 * One row per activity that books this pool or person, with a label for each month.
 * Months with no hours are "-".
 */
export function distributionActivityRows(who, months, scale) {
  const rows = []
  const byId = new Map()
  months.forEach((month, index) => {
    for (const act of month.activities) {
      let row = byId.get(act.id)
      if (!row) {
        row = { who, activity: act.name, months: Array(12).fill('-') }
        byId.set(act.id, row)
        rows.push(row)
      }
      row.months[index] = monthLabel(act.load, act.hours, scale)
    }
  })
  return rows
}

const ratio = (booked, capacity) => (capacity > 0 ? booked / capacity : 0)

function hoursInYear(result, year, poolId = null) {
  const prefix = `${year}-`
  let hours = 0
  for (const [key, month] of Object.entries(result?.months || {})) {
    if (!key.startsWith(prefix)) continue
    if (poolId) hours += month.pools?.[poolId]?.hours || 0
    else for (const pool of Object.values(month.pools || {})) hours += pool?.hours || 0
  }
  return hours
}

const covers = (span, iso) => span.from <= iso && (!span.to || iso <= span.to)

/**
 * Hours an assignment books inside the year. A day's hours are split by share when
 * several ranges of the same person overlap, which matches the way the planner records them.
 */
function assignmentYearHours(act, assignment, result, year) {
  const days = result?.daily?.[assignment.memberId]
  if (!days || !(assignment.share > 0)) return 0
  const prefix = `${year}-`
  const mine = assignmentSpan(act, assignment)
  let hours = 0
  for (const [iso, booked] of Object.entries(days)) {
    if (!iso.startsWith(prefix) || !(booked > 0) || !covers(mine, iso)) continue
    let share = 0
    let own = 0
    for (const other of act.assignments || []) {
      if (other.memberId !== assignment.memberId || !(other.share > 0)) continue
      if (!covers(assignmentSpan(act, other), iso)) continue
      share += other.share
      if (other === assignment) own = other.share
    }
    if (share > 0 && own > 0) hours += (booked * own) / share
  }
  return hours
}

function buildActivity(act, result, ctx, year) {
  const pools = (ctx.pools || []).map((pool) => ({
    id: pool.id,
    name: pool.name,
    estimate: act.mode === 'estimate' ? (result.required?.[pool.id] ?? Math.max(0, act.estimate?.[pool.id] || 0)) : null,
    planned: result.planned?.[pool.id] || 0,
    missing: result.missing?.[pool.id] || 0,
    yearHours: hoursInYear(result, year, pool.id),
  }))
  return {
    id: act.id,
    name: act.name || 'Activity',
    mode: act.mode,
    complete: act.mode === 'fixed' ? true : !!result.complete,
    start: result.start || act.start || '',
    end: result.end || act.end || act.start || '',
    yearHours: hoursInYear(result, year),
    pools,
  }
}

function buildAllocations(act, result, projectName, ctx, year) {
  return (act.assignments || []).map((assignment) => {
    const member = ctx.members?.[assignment.memberId]
    const pool = member && (ctx.pools || []).find((item) => item.id === member.poolId)
    return {
      activityId: act.id,
      activity: act.name || 'Activity',
      project: projectName,
      personId: assignment.memberId,
      person: member?.name || 'Unknown',
      poolId: pool?.id || '',
      pool: pool?.name || '-',
      share: assignment.share || 0,
      fromLabel: assignment.from ? formatDate(assignment.from) : 'follows the activity',
      toLabel: assignment.to ? formatDate(assignment.to) : act.mode === 'estimate' ? 'until done' : 'activity end',
      yearHours: member ? assignmentYearHours(act, assignment, result, year) : 0,
    }
  })
}

function monthBreakdown(series, acts) {
  return Array.from({ length: 12 }, (_, month) => {
    const activities = []
    if (series) {
      for (const act of acts) {
        const cell = series.acts?.[act.id]
        if (!cell) continue
        const hours = cell.hours[month] || 0
        const load = cell.load[month] || 0
        if (hours <= EPS && load <= EPS) continue
        activities.push({
          id: act.id,
          name: act.name,
          laneName: act.laneName,
          color: act.laneColor,
          shade: act.shade,
          load,
          hours,
        })
      }
    }
    return {
      load: series?.load?.[month] || 0,
      hours: series?.hours?.[month] || 0,
      activities,
    }
  })
}

function absencesInYear(member, year) {
  const start = `${year}-01-01`
  const end = `${year}-12-31`
  return (member.absences || [])
    .filter((absence) => absence?.from && absence?.to && absence.to >= start && absence.from <= end)
    .map((absence) => ({ kind: absence.kind, from: absence.from, to: absence.to }))
}

/**
 * Plain data for one plan and one year. Hours, utilization, and distribution are that year's;
 * every activity is listed, including work that books nothing in the year.
 */
export function buildPlanReport({ planName, year, generatedAt, state, ctx, results, load, allocByActivity, overloads }) {
  const when = generatedAt instanceof Date && !Number.isNaN(generatedAt.getTime()) ? generatedAt : new Date()
  const pools = state.pools || []
  const activities = state.activities || []
  const yearStart = `${year}-01-01`
  const yearEnd = `${year}-12-31`

  const projects = []
  const byLane = new Map()
  for (const lane of state.swimlanes || []) {
    const group = { id: lane.id, name: lane.name, color: lane.color, activities: [] }
    byLane.set(lane.id, group)
    projects.push(group)
  }
  let orphans = null
  const allocations = []
  for (const act of activities) {
    const result = results?.[act.id] || {}
    const activity = buildActivity(act, result, ctx, year)
    let group = byLane.get(act.laneId)
    if (!group) {
      if (!orphans) {
        orphans = { id: '', name: 'No project', color: '#71717a', activities: [] }
        projects.push(orphans)
      }
      group = orphans
    }
    group.activities.push(activity)
    allocations.push(...buildAllocations(act, result, group.name, ctx, year))
  }

  const names = new Map(activities.map((act) => [act.id, act.name || 'Activity']))
  const overloadRows = (overloads || [])
    .filter((period) => period.to >= yearStart && period.from <= yearEnd)
    .map((period) => ({
      memberId: period.memberId,
      memberName: ctx.members?.[period.memberId]?.name || 'Unknown',
      from: period.from,
      to: period.to,
      days: period.days,
      peakShare: period.peakShare,
      activityIds: period.activityIds,
      activityNames: (period.activityIds || []).map((id) => names.get(id) || 'Activity'),
    }))

  const poolReports = pools.map((pool) => {
    const capacityHours = poolYearHours(ctx, pool, year)
    const bookedHours = (load || []).reduce((sum, row) => sum + (row.pools?.[pool.id]?.hours || 0), 0)
    const members = (pool.members || []).map((member) => {
      const capacity = memberYearDays(ctx, member, year) * (member.hoursPerDay || 0)
      const booked = (allocByActivity?.members?.[member.id]?.hours || []).reduce((sum, hours) => sum + hours, 0)
      return {
        id: member.id,
        name: member.name,
        hoursPerDay: member.hoursPerDay || 0,
        capacityHours: capacity,
        bookedHours: booked,
        utilization: ratio(booked, capacity),
        absences: absencesInYear(member, year),
      }
    })
    return {
      id: pool.id,
      name: pool.name,
      color: pool.color,
      hoursPerDay: poolDayHours(pool),
      memberCount: members.length,
      capacityHours,
      bookedHours,
      utilization: ratio(bookedHours, capacityHours),
      members,
    }
  })

  const acts = allocByActivity?.acts || []
  const distributionPools = pools.map((pool) => ({
    id: pool.id,
    name: pool.name,
    color: pool.color,
    memberCount: pool.members?.length || 0,
    months: monthBreakdown(allocByActivity?.pools?.[pool.id], acts),
  }))
  const distributionMembers = []
  for (const pool of pools) {
    for (const member of pool.members || []) {
      distributionMembers.push({
        id: member.id,
        name: member.name,
        poolId: pool.id,
        poolName: pool.name,
        months: monthBreakdown(allocByActivity?.members?.[member.id], acts),
      })
    }
  }

  return {
    planName: planName || 'Plan',
    year,
    generatedAtLabel: formatGeneratedAt(when),
    calendarDays: ctx.cal?.yearCount?.(year) ?? 0,
    businessDays: state.businessDays ?? 0,
    projectCount: (state.swimlanes || []).length,
    activityCount: activities.length,
    peopleCount: pools.reduce((sum, pool) => sum + (pool.members?.length || 0), 0),
    pools: poolReports,
    projects: projects.filter((project) => project.activities.length),
    allocations,
    overloads: overloadRows,
    distribution: {
      months: MONTHS,
      pools: distributionPools,
      members: distributionMembers,
      booked: distributionPools.some((pool) => pool.months.some((month) => month.hours > 0.05)),
    },
  }
}
