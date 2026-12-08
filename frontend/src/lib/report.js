import { MONTHS, MONTH_W, dateEndToX, dateToX, formatDate } from './calendar'
import { roadmapRange, treeRows } from './hierarchy'
import { fmtHours, fmtNum, poolDayHours, poolYearHours } from './planning'

const EPS = 1e-9
const YEAR_SPAN = 12 * MONTH_W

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

/** "42% · 120 h · 1.5 people", or "-" when the month is empty. */
export function utilizationLabel(cell) {
  const hours = cell?.hours || 0
  const pct = cell?.pct || 0
  if (!(hours > 0.05) && !(Math.abs(pct) > EPS)) return '-'
  const people = cell?.people || 0
  const noun = Number(people.toFixed(1)) === 1 ? 'person' : 'people'
  return `${fmtNum(pct, 0)}% · ${fmtHours(hours)} h · ${fmtNum(people, 1)} ${noun}`
}

/** Year column: share of the pool's yearly capacity and the hours booked. */
export function yearUtilizationLabel(pct, hours) {
  if (!(hours > 0.05) && !(Math.abs(pct) > EPS)) return '-'
  return `${fmtNum(pct, 0)}% · ${fmtHours(hours)} h`
}

/** "Name · Project" for a histogram activity. A project chip is just its name. */
export function seriesCaption(item) {
  if (!item) return ''
  return item.laneName ? `${item.name} · ${item.laneName}` : item.name || ''
}

/** One line under a pool chart: people, hours per day, utilization, and booked hours against capacity. */
export function poolSummary(pool) {
  const people = `${pool.memberCount} ${pool.memberCount === 1 ? 'person' : 'people'}`
  return `${people} · ${fmtNum(pool.hoursPerDay, 1)} h/day · ${shareLabel(pool.utilization)} utilized · ${fmtHours(pool.bookedHours)} / ${fmtHours(pool.capacityHours)} h`
}

/** Y-axis ticks for a stacked percent chart. 100 is always present; the top tick grows past it when a month does. */
export function chartTicks(axisMax) {
  const ticks = [0, 50, 100]
  if (axisMax > 100 + EPS) ticks.push(axisMax)
  return ticks.filter((value) => value <= axisMax + EPS)
}

/**
 * Bar placement for one activity on the selected year, as fractions of the twelve months.
 * `null` when the activity misses the year. `dateToX` clamps the ends, so a bar that starts
 * early or finishes late sits against the year edge and is marked clipped.
 */
export function ganttBar(start, end, year) {
  if (!start || !end || end < start) return null
  const yearStart = `${year}-01-01`
  const yearEnd = `${year}-12-31`
  if (end < yearStart || start > yearEnd) return null
  const left = dateToX(start, year) / YEAR_SPAN
  const right = dateEndToX(end, year) / YEAR_SPAN
  return {
    left,
    width: Math.max(0, right - left),
    clippedLeft: start < yearStart,
    clippedRight: end > yearEnd,
  }
}

function axisMaxOf(months) {
  let peak = 0
  for (const month of months) {
    let sum = 0
    for (const segment of month.segments) sum += segment.pct
    if (sum > peak) peak = sum
  }
  if (peak <= 100) return 100
  return Math.ceil(peak / 10) * 10
}

function activityRows(acts, results, year, project) {
  return treeRows(acts).map(({ activity, depth }) => {
    const range = roadmapRange(activity, acts, results)
    const start = range?.start || activity.start || ''
    const end = range?.end || activity.end || activity.start || ''
    return {
      kind: 'activity',
      id: activity.id,
      projectId: project.id,
      name: activity.name || 'Activity',
      color: project.color,
      depth,
      start,
      end,
      startLabel: formatDate(start),
      endLabel: formatDate(end),
      bar: ganttBar(start, end, year),
    }
  })
}

function buildGantt(state, results, year) {
  const groups = []
  const byLane = new Map()
  for (const lane of state.swimlanes || []) {
    const group = {
      project: { kind: 'project', id: lane.id, name: lane.name || 'Project', color: lane.color || '#71717a' },
      activities: [],
    }
    byLane.set(lane.id, group)
    groups.push(group)
  }
  const placed = new Set()
  for (const lane of state.swimlanes || []) {
    const acts = (state.activities || []).filter((activity) => activity.laneId === lane.id)
    for (const activity of acts) placed.add(activity.id)
    byLane.get(lane.id).activities = activityRows(acts, results, year, byLane.get(lane.id).project)
  }
  const orphans = (state.activities || []).filter((activity) => !placed.has(activity.id))
  if (orphans.length) {
    const project = { kind: 'project', id: '', name: 'No project', color: '#71717a' }
    groups.push({ project, activities: activityRows(orphans, results, year, project) })
  }
  return { rows: groups.flatMap((group) => [group.project, ...group.activities]) }
}

function buildPoolHistograms(state, ctx, allocByActivity, year) {
  const alloc = allocByActivity || { acts: [], pools: {} }
  return (state.pools || []).map((pool) => {
    const members = pool.members || []
    const scale = members.length > 0 ? 1 / members.length : 1
    const series = alloc.pools?.[pool.id]
    const acts = (alloc.acts || []).filter((act) => series?.acts?.[act.id])
    const months = Array.from({ length: 12 }, (_, month) => {
      const segments = []
      for (const act of acts) {
        const cell = series.acts[act.id]
        const hours = cell.hours[month] || 0
        const load = cell.load[month] || 0
        if (hours <= EPS && load <= EPS) continue
        segments.push({
          id: act.id,
          name: act.name,
          laneName: act.laneName,
          color: act.laneColor,
          shade: act.shade,
          pct: Math.round(load * scale * 100 * 100) / 100,
        })
      }
      return {
        segments,
        totalLabel: monthLabel(series?.load?.[month] || 0, series?.hours?.[month] || 0, scale),
      }
    })
    const bookedHours = (series?.hours || []).reduce((sum, hours) => sum + hours, 0)
    const capacityHours = poolYearHours(ctx, { ...pool, members }, year)
    return {
      id: pool.id,
      name: pool.name || 'Pool',
      color: pool.color || '#71717a',
      memberCount: members.length,
      hoursPerDay: poolDayHours({ members }),
      capacityHours,
      bookedHours,
      utilization: capacityHours > 0 ? bookedHours / capacityHours : 0,
      booked: months.some((month) => month.segments.length > 0),
      axisMax: axisMaxOf(months),
      months,
      activities: acts.map((act) => ({
        id: act.id,
        name: act.name,
        laneName: act.laneName,
        color: act.laneColor,
        shade: act.shade,
        months: Array.from({ length: 12 }, (_, month) => {
          const cell = series.acts[act.id]
          return monthLabel(cell.load[month] || 0, cell.hours[month] || 0, scale)
        }),
      })),
    }
  })
}

function buildProjectUtilization(state, ctx, results, load, year) {
  const activities = state.activities || []
  const lanes = state.swimlanes || []
  return (state.pools || []).map((pool) => {
    const members = pool.members || []
    const capacityHours = poolYearHours(ctx, { ...pool, members }, year)
    const projects = []
    for (const lane of lanes) {
      const months = Array.from({ length: 12 }, (_, month) => {
        const row = Array.isArray(load) ? load[month] : null
        let hours = 0
        let people = 0
        for (const act of activities) {
          if (act.laneId !== lane.id) continue
          const entry = results?.[act.id]?.months?.[row?.key]?.pools?.[pool.id]
          if (!entry) continue
          hours += entry.hours || 0
          people += entry.people || 0
        }
        const capacity = row?.pools?.[pool.id]?.capacity || 0
        const cell = { hours, people, pct: capacity ? (hours / capacity) * 100 : 0 }
        return { ...cell, label: utilizationLabel(cell) }
      })
      const yearHours = months.reduce((sum, month) => sum + month.hours, 0)
      if (!(yearHours > 0.05)) continue
      const yearPct = capacityHours > 0 ? (yearHours / capacityHours) * 100 : 0
      projects.push({
        id: lane.id,
        name: lane.name || 'Project',
        color: lane.color || '#71717a',
        months,
        yearHours,
        yearPct,
        yearLabel: yearUtilizationLabel(yearPct, yearHours),
      })
    }
    const chartMonths = Array.from({ length: 12 }, (_, month) => ({
      segments: projects
        .map((project) => ({
          id: project.id,
          name: project.name,
          color: project.color,
          shade: 1,
          pct: Math.round(project.months[month].pct * 100) / 100,
        }))
        .filter((segment) => segment.pct > 0),
    }))
    return {
      poolId: pool.id,
      poolName: pool.name || 'Pool',
      poolColor: pool.color || '#71717a',
      axisMax: axisMaxOf(chartMonths),
      months: chartMonths,
      projects,
    }
  })
}

/**
 * Plain data for one plan and one year. The Gantt lists every activity.
 * Histograms and utilization count only the hours booked in the year.
 * Histogram segments are bottom-to-top. A segment's percent is that activity's share of the pool.
 */
export function buildPlanReport({ planName, year, generatedAt, state, ctx, results, load, allocByActivity }) {
  const when = generatedAt instanceof Date && !Number.isNaN(generatedAt.getTime()) ? generatedAt : new Date()
  const pools = state.pools || []
  const activities = state.activities || []
  return {
    planName: planName || 'Plan',
    year,
    generatedAtLabel: formatGeneratedAt(when),
    calendarDays: ctx.cal?.yearCount?.(year) ?? 0,
    projectCount: (state.swimlanes || []).length,
    activityCount: activities.length,
    peopleCount: pools.reduce((sum, pool) => sum + (pool.members?.length || 0), 0),
    months: MONTHS,
    gantt: buildGantt(state, results, year),
    poolHistograms: buildPoolHistograms(state, ctx, allocByActivity, year),
    projectUtilization: buildProjectUtilization(state, ctx, results, load, year),
  }
}
