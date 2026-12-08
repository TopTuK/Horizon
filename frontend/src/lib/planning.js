import { addDays, daysInMonth, diffDays, endOfMonthISO, monthKey, parseISO, parseKey, toISO } from './calendar'

const MAX_YEARS = 10
const MAX_TAIL_DAYS = 3 * 366
const EPS = 1e-9
const OVER = 1 + 1e-6

/*
 * All functions take a planning context: { pools, members, cal }.
 * - pools: [{ id, name, color, members: [{ id, name, hoursPerDay, absences }] }]
 * - members: index memberId -> { ...member, poolId }
 * - cal: makeCalendar() result that knows which individual days are working days
 * Absences are inclusive ranges { id, kind, from, to }. On a working day any range covers,
 * that person books nothing and adds nothing to capacity. A day in two ranges counts once.
 * The assignment still counts toward that month's commitment at its share.
 * Activities carry assignments: [{ id, memberId, share, from, to }], where share is the part of
 * the member's FTE (efficient hours per day) the activity takes on every working day of the
 * range [from, to], including days the member is away. `to = null` on an estimated activity means
 * "until the estimate is covered".
 */

export const uid = () => Math.random().toString(36).slice(2, 10)

export const byPool = (ctx, fn = () => 0) => Object.fromEntries(ctx.pools.map((p) => [p.id, fn(p)]))

export const sumValues = (obj) => Object.values(obj || {}).reduce((s, v) => s + (v || 0), 0)

/** Efficient hours per working day of the whole pool. */
export function poolDayHours(pool) {
  return pool.members.reduce((s, m) => s + (m.hoursPerDay || 0), 0)
}

/** Average efficient hours per member per day (falls back to 6 for an empty pool). */
export function avgMemberHours(pool) {
  return pool.members.length ? poolDayHours(pool) / pool.members.length : 6
}

/** True when `iso` falls inside any of the member's time-off ranges. */
export function isAbsent(member, iso) {
  for (const a of member?.absences || []) {
    if (a.from <= iso && iso <= a.to) return true
  }
  return false
}

/**
 * Working days in [from, to] covered by any absence range. A day in two ranges is counted once.
 * Weekends and holidays are omitted because they are already non-working.
 */
export function absentWorkingDays(cal, absences, from, to) {
  const days = new Set()
  for (const a of absences || []) {
    if (!a?.from || !a?.to) continue
    const start = a.from > from ? a.from : from
    const end = a.to < to ? a.to : to
    if (end < start) continue
    for (const iso of cal.workingDaysBetween(start, end)) days.add(iso)
  }
  return days
}

/** Working days of the year that count toward this person's capacity, after time off. */
export function memberYearDays(ctx, member, y) {
  const absent = absentWorkingDays(ctx.cal, member?.absences, `${y}-01-01`, `${y}-12-31`).size
  return Math.max(0, ctx.cal.yearCount(y) - absent)
}

/** Yearly man-hours of the pool: each person's working days, minus the days they are away. */
export function poolYearHours(ctx, pool, y) {
  return pool.members.reduce((s, m) => s + (m.hoursPerDay || 0) * memberYearDays(ctx, m, y), 0)
}

/** Man-hours the pool can deliver in a month: each working day, only the people who are present. */
export function poolMonthCapacity(ctx, pool, y, m) {
  let hours = 0
  for (const iso of ctx.cal.workingDaysBetween(toISO(y, m, 1), endOfMonthISO(y, m))) {
    for (const member of pool.members) {
      if (!isAbsent(member, iso)) hours += member.hoursPerDay || 0
    }
  }
  return hours
}

/** Effective [from, to] of an assignment inside its activity; to = null means open-ended. */
export function assignmentSpan(act, a) {
  const fixed = act.mode === 'fixed'
  const actEnd = act.end && act.end >= act.start ? act.end : act.start
  const from = a.from && a.from > act.start ? a.from : act.start
  let to = a.to || null
  if (fixed) to = !to || to > actEnd ? actEnd : to
  return { from, to }
}

/**
 * Last day this assignment allocates. A fixed activity keeps its span end, already clipped to the
 * activity. An estimated activity stops on the computed finish: the earlier of the span end and
 * `result.end`. An open end (`spanTo` null) stops on that finish. The stored range is left as it is,
 * so a later finish can still follow the same assignment.
 */
export function allocationEnd(act, result, spanTo) {
  if (act.mode !== 'estimate') return spanTo
  const end = result?.end
  if (!end) return spanTo
  if (!spanTo || spanTo > end) return end
  return spanTo
}

/** Valid assignments of an activity with member data attached. */
function resolveAssignments(act, ctx) {
  const out = []
  for (const a of act.assignments || []) {
    const member = ctx.members[a.memberId]
    if (!member || !(a.share > 0)) continue
    const { from, to } = assignmentSpan(act, a)
    if (to && to < from) continue
    out.push({ id: a.id, memberId: a.memberId, poolId: member.poolId, share: a.share, hpd: member.hoursPerDay || 0, from, to })
  }
  return out
}

const isActive = (a, iso) => a.from <= iso && (!a.to || iso <= a.to)

function emptyMonth(ctx) {
  return { workingDays: 0, pools: byPool(ctx, () => ({ people: 0, hours: 0, load: 0 })), members: {} }
}

/**
 * Walks the activity day by day. Each working day every active assignment of a person who is
 * present books share × h/day. A day inside a vacation or absence books nothing and does not
 * advance an estimate, but the assignment still adds its share to that month's commitment.
 * For an estimated activity a pool stops booking (pro rata on its last day) once its estimate is covered.
 */
export function computeActivity(act, ctx) {
  const fixed = act.mode === 'fixed'
  const start = act.start
  const asg = resolveAssignments(act, ctx)
  const months = {}
  const daily = {}
  const byAssignment = {}
  const burn = []
  const planned = byPool(ctx)
  const required = fixed ? null : byPool(ctx, (p) => Math.max(0, act.estimate?.[p.id] || 0))
  const remaining = fixed ? null : { ...required }
  const doneAt = fixed ? null : byPool(ctx, (p) => (required[p.id] <= 0 ? start : null))
  /** Latest day an assignment of each pool can be active (Infinity when open-ended). */
  const poolHorizon = byPool(ctx, () => '')
  for (const a of asg) {
    const h = a.to || '9999-12-31'
    if (h > poolHorizon[a.poolId]) poolHorizon[a.poolId] = h
  }

  let horizon
  if (fixed) horizon = act.end && act.end >= start ? act.end : start
  else {
    const finite = asg.map((a) => a.to || addDays(start, MAX_YEARS * 366))
    horizon = finite.reduce((x, y) => (y > x ? y : x), start)
  }

  let lastActive = null
  let lastRates = byPool(ctx)
  let days = 0
  const monthPeople = {}

  for (const iso of ctx.cal.workingDaysBetween(start, horizon)) {
    if (!fixed) {
      const pending = ctx.pools.filter((p) => !doneAt[p.id])
      if (!pending.length || pending.every((p) => poolHorizon[p.id] < iso)) break
    }
    days++
    const key = iso.slice(0, 7)
    const month = (months[key] ||= emptyMonth(ctx))
    const people = (monthPeople[key] ||= byPool(ctx))
    const dayPools = byPool(ctx)
    const doneBefore = fixed ? null : { ...doneAt }
    const covering = asg.filter((a) => isActive(a, iso))
    const present = covering.filter((a) => !isAbsent(ctx.members[a.memberId], iso))
    const rates = byPool(ctx)
    for (const a of present) rates[a.poolId] += a.share * a.hpd
    lastRates = rates
    let worked = false

    for (const pool of ctx.pools) {
      const p = pool.id
      const rate = rates[p]
      if (rate <= 0) continue
      let scale = 1
      if (!fixed) {
        if (doneAt[p]) continue
        const take = Math.min(rate, remaining[p])
        scale = take / rate
        remaining[p] -= take
        if (remaining[p] <= EPS) {
          remaining[p] = 0
          doneAt[p] = iso
        }
      }
      let fte = 0
      for (const a of present) {
        if (a.poolId !== p) continue
        const hours = a.share * a.hpd * scale
        fte += a.share * scale
        ;(daily[a.memberId] ||= {})[iso] = (daily[a.memberId][iso] || 0) + hours
        byAssignment[a.id] = (byAssignment[a.id] || 0) + hours
        const mem = (month.members[a.memberId] ||= { share: 0, hours: 0, fteDays: 0, load: 0 })
        mem.share = Math.max(mem.share, a.share)
        mem.hours += hours
        mem.fteDays += a.share * scale
        month.pools[p].hours += hours
      }
      const hours = rate * scale
      dayPools[p] = hours
      planned[p] += hours
      month.pools[p].fteDays = (month.pools[p].fteDays || 0) + fte
      people[p] = Math.max(people[p], fte)
      if (hours > 0) worked = true
    }
    for (const a of covering) {
      if (!isAbsent(ctx.members[a.memberId], iso)) continue
      if (doneBefore?.[a.poolId]) continue
      const mem = (month.members[a.memberId] ||= { share: 0, hours: 0, fteDays: 0, load: 0 })
      mem.share = Math.max(mem.share, a.share)
      mem.fteDays += a.share
      month.pools[a.poolId].fteDays = (month.pools[a.poolId].fteDays || 0) + a.share
    }
    if (fixed || worked) {
      month.workingDays++
      if (worked) lastActive = iso
    }
    burn.push({ date: iso, pools: dayPools })
  }

  // Monthly shares: FTE-days divided by the month's working days.
  for (const [key, e] of Object.entries(months)) {
    const { y, m } = { y: +key.slice(0, 4), m: +key.slice(5, 7) - 1 }
    const total = ctx.cal.monthCount(y, m)
    for (const pool of ctx.pools) {
      const pe = e.pools[pool.id]
      pe.people = monthPeople[key]?.[pool.id] || 0
      pe.load = total ? (pe.fteDays || 0) / total : 0
    }
    for (const mem of Object.values(e.members)) mem.load = total ? mem.fteDays / total : 0
  }

  const base = { mode: act.mode, start, planned, required, months, daily, byAssignment, burn }

  if (fixed) {
    return {
      ...base,
      end: horizon,
      complete: true,
      tailEnd: null,
      missing: byPool(ctx),
      hint: null,
      durationDays: diffDays(start, horizon) + 1,
      workingDays: days,
    }
  }

  const complete = Object.values(doneAt).every(Boolean)
  const missing = byPool(ctx, (p) => Math.max(0, remaining[p.id]))
  let end
  let tailEnd = null
  let hint = null
  if (complete) {
    end = Object.values(doneAt).reduce((a, b) => (b > a ? b : a), start)
  } else {
    end = lastActive || start
    let tailDays = 0
    hint = {}
    for (const pool of ctx.pools) {
      const p = pool.id
      if (missing[p] <= 0) continue
      const personDay = avgMemberHours(pool) || 1
      tailDays = Math.max(tailDays, missing[p] / Math.max(lastRates[p], personDay))
      hint[p] = missing[p] / (personDay * 21)
    }
    tailEnd = addDays(end, Math.round(Math.min(MAX_TAIL_DAYS, (tailDays * 7) / 5)))
  }
  const trimmed = burn.filter((d) => d.date <= end)
  return {
    ...base,
    burn: trimmed,
    end,
    complete,
    tailEnd,
    missing,
    hint,
    durationDays: diffDays(start, end) + 1,
    workingDays: trimmed.length,
  }
}

/** Share of each member's month taken by all activities: { 'YYYY-MM': { memberId: load } }. */
export function memberLoads(results) {
  const out = {}
  for (const r of Object.values(results)) {
    for (const [key, e] of Object.entries(r.months)) {
      for (const [id, v] of Object.entries(e.members)) {
        const row = (out[key] ||= {})
        row[id] = (row[id] || 0) + v.load
      }
    }
  }
  return out
}

/** Hours of every member on every working day across activities: { memberId: { iso: { hours, acts } } }. */
export function memberDailyLoad(results) {
  const out = {}
  for (const [actId, r] of Object.entries(results)) {
    for (const [memberId, days] of Object.entries(r.daily)) {
      const row = (out[memberId] ||= {})
      for (const [iso, hours] of Object.entries(days)) {
        if (!(hours > EPS)) continue
        const cell = (row[iso] ||= { hours: 0, acts: [] })
        cell.hours += hours
        cell.acts.push(actId)
      }
    }
  }
  return out
}

/** Daily share of 1 FTE (member's efficient hours per day). */
export const dayShare = (ctx, memberId, hours) => {
  const hpd = ctx.members[memberId]?.hoursPerDay || 0
  return hpd > 0 ? hours / hpd : hours > EPS ? Infinity : 0
}

/**
 * Periods of consecutive working days in which a member is booked for more than 1 FTE:
 * [{ memberId, from, to, days, peakShare, activityIds }] sorted by start date.
 */
export function findOverloads(ctx, daily) {
  const out = []
  for (const [memberId, days] of Object.entries(daily)) {
    if (!ctx.members[memberId]) continue
    let run = null
    let prev = null
    for (const iso of Object.keys(days).sort()) {
      const cell = days[iso]
      const share = dayShare(ctx, memberId, cell.hours)
      const contiguous = prev && ctx.cal.nextWorking(addDays(prev, 1)) === iso
      if (share > OVER) {
        if (!run || !contiguous) {
          if (run) out.push(run)
          run = { memberId, from: iso, to: iso, days: 0, peakShare: 0, activityIds: new Set() }
        }
        run.to = iso
        run.days++
        run.peakShare = Math.max(run.peakShare, share)
        for (const a of cell.acts) run.activityIds.add(a)
      } else if (run) {
        out.push(run)
        run = null
      }
      prev = iso
    }
    if (run) out.push(run)
  }
  return out
    .map((o) => ({ ...o, activityIds: [...o.activityIds] }))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))
}

/** { 'YYYY-MM': Set(memberId) } of members over 1 FTE on at least one day of the month. */
export function overloadedByMonth(overloads) {
  const out = {}
  for (const o of overloads) {
    for (let k = o.from.slice(0, 7); k <= o.to.slice(0, 7); ) {
      ;(out[k] ||= new Set()).add(o.memberId)
      const { y, m } = parseISO(k + '-01')
      k = monthKey(y, m + 1)
    }
  }
  return out
}

/** Highest daily share of 1 FTE per member within a year: { memberId: { share, date } }. */
export function peakDailyShare(ctx, daily, year) {
  const out = {}
  const prefix = `${year}-`
  for (const [memberId, days] of Object.entries(daily)) {
    let best = { share: 0, date: null }
    for (const [iso, cell] of Object.entries(days)) {
      if (!iso.startsWith(prefix)) continue
      const s = dayShare(ctx, memberId, cell.hours)
      if (s > best.share) best = { share: s, date: iso }
    }
    out[memberId] = best
  }
  return out
}

export const isOverloaded = (load) => load > OVER

/** Monthly load of every pool for a year, given activity results, member loads and overloaded members per month. */
export function poolLoad(ctx, results, mLoads, year, overMonths = {}) {
  return Array.from({ length: 12 }, (_, m) => {
    const key = monthKey(year, m)
    const members = mLoads[key] || {}
    const over = overMonths[key] || new Set()
    const row = { key, month: m, members, pools: {} }
    for (const pool of ctx.pools) {
      const capacity = poolMonthCapacity(ctx, pool, year, m)
      let hours = 0
      let load = 0
      for (const r of Object.values(results)) {
        const e = r.months[key]?.pools[pool.id]
        if (!e) continue
        hours += e.hours
        load += e.load
      }
      const overMembers = pool.members.filter((mem) => over.has(mem.id))
      row.pools[pool.id] = {
        capacity,
        hours,
        load,
        count: pool.members.length,
        utilization: capacity ? hours / capacity : 0,
        overMembers,
        over: load > pool.members.length + 1e-6 || overMembers.length > 0,
      }
    }
    return row
  })
}

const SHADE_STEP = 0.12
const MIN_SHADE = 0.28

/**
 * Allocations of one year split by activity, for every pool and member: { acts, pools, members }.
 * `acts` is [{ id, name, laneId, laneName, laneColor, shade }]: the activities that book time in the
 * year, in stack order (lane order, then start date). `shade` is the opacity an activity takes of its
 * lane colour, by its position among its lane's activities. `pools` and `members` map ids to
 * { load: Number[12], hours: Number[12], acts: { activityId: { load, hours } } }, where load is the
 * FTE share of each month's working days and hours the booked man-hours.
 */
export function activityAllocations(ctx, lanes, activities, results, year) {
  const months = Array.from({ length: 12 }, (_, m) => monthKey(year, m))
  const series = () => ({ load: Array(12).fill(0), hours: Array(12).fill(0), acts: {} })
  const cell = (s, id) => (s.acts[id] ||= { load: Array(12).fill(0), hours: Array(12).fill(0) })
  const laneOrder = new Map(lanes.map((l, i) => [l.id, i]))

  const used = []
  activities.forEach((a, i) => {
    const r = results[a.id]
    if (months.some((key) => Object.keys(r?.months[key]?.members || {}).length)) used.push({ a, i, r })
  })
  used.sort(
    (x, y) =>
      (laneOrder.get(x.a.laneId) ?? lanes.length) - (laneOrder.get(y.a.laneId) ?? lanes.length) ||
      (x.a.start < y.a.start ? -1 : x.a.start > y.a.start ? 1 : x.i - y.i),
  )
  const usedPerLane = new Map()
  const acts = used.map(({ a }) => {
    const lane = lanes.find((l) => l.id === a.laneId)
    const n = usedPerLane.get(a.laneId) || 0
    usedPerLane.set(a.laneId, n + 1)
    return {
      id: a.id,
      name: a.name,
      laneId: a.laneId,
      laneName: lane?.name || 'No project',
      laneColor: lane?.color || '#71717a',
      shade: Math.max(MIN_SHADE, 1 - n * SHADE_STEP),
    }
  })

  const pools = {}
  const members = {}
  for (const { a, r } of used) {
    months.forEach((key, m) => {
      for (const [memberId, e] of Object.entries(r?.months[key]?.members || {})) {
        const member = ctx.members[memberId]
        if (!member) continue
        const pool = (pools[member.poolId] ||= series())
        const mem = (members[memberId] ||= series())
        for (const s of [pool, mem, cell(pool, a.id), cell(mem, a.id)]) {
          s.load[m] += e.load
          s.hours[m] += e.hours
        }
      }
    })
  }
  return { year, acts, pools, members }
}

/**
 * Booked load of one pool on each calendar day of a month, split by activity.
 * `days` is every day of the month. Each series entry is an activity that books the pool
 * on at least one day: `load[i]` is the sum of member FTE (booked hours / hours per day)
 * and `hours[i]` the booked man-hours. Divide `load` by the pool size for a share of the
 * whole pool, where 1 means everyone is fully loaded. Weekends and days with no booking are 0.
 * Hours come from `computeActivity`'s `daily` map, so an estimate's partial last day is scaled
 * and days after that finish contribute nothing.
 */
export function poolDailyAllocation(ctx, pool, activities, results, year, month) {
  const memberIds = new Set((pool?.members || []).map((m) => m.id))
  const count = daysInMonth(year, month)
  const days = Array.from({ length: count }, (_, i) => {
    const iso = toISO(year, month, i + 1)
    return { iso, day: i + 1, working: ctx.cal.isWorkingISO(iso) }
  })
  const series = []
  for (const act of activities || []) {
    const daily = results?.[act.id]?.daily || {}
    const load = Array(count).fill(0)
    const hours = Array(count).fill(0)
    let any = false
    for (const memberId of memberIds) {
      const booked = daily[memberId]
      if (!booked) continue
      const hpd = ctx.members[memberId]?.hoursPerDay || 0
      for (let i = 0; i < count; i++) {
        const h = booked[days[i].iso] || 0
        if (!(h > EPS)) continue
        hours[i] += h
        load[i] += hpd > 0 ? h / hpd : 0
        any = true
      }
    }
    if (any) series.push({ activityId: act.id, load, hours })
  }
  return { days, series }
}

const SHARE_STEP = 0.05

/** Nearest 5% step, matching assignment quotas in the planner. */
function roundShare(v) {
  return Math.round((v + 1e-8) / SHARE_STEP) * SHARE_STEP
}

/** Largest 5% step that does not exceed v. */
function floorShare(v) {
  return Math.floor((v + 1e-8) / SHARE_STEP) * SHARE_STEP
}

/** Last working day this member actually books hours on an activity. */
function lastBookedDay(result, memberId) {
  const days = result?.daily?.[memberId]
  if (!days) return null
  let last = null
  for (const iso of Object.keys(days)) {
    if (days[iso] > EPS && (!last || iso > last)) last = iso
  }
  return last
}

/** Nominal quota of a member on one activity on a given day (assignment spans, not booked hours). */
function nominalShareOn(act, memberId, iso) {
  let share = 0
  for (const a of act.assignments || []) {
    if (a.memberId !== memberId || !(a.share > 0)) continue
    const span = assignmentSpan(act, a)
    if (span.from <= iso && (!span.to || iso <= span.to)) share += a.share
  }
  return share
}

/**
 * Working-day window of `monthKey` clipped to the activity: not before its start, and not past a
 * fixed activity's end. Estimated activities may run through the month even past the day the
 * current assignments would finish.
 */
function monthWindow(act, ctx, key) {
  const { y, m } = parseKey(key)
  const monthStart = toISO(y, m, 1)
  const monthEnd = endOfMonthISO(y, m)
  const days = [...ctx.cal.workingDaysBetween(monthStart, monthEnd)]
  if (!days.length) return null
  const lastWorking = days[days.length - 1]
  let from = days[0]
  let to = lastWorking
  if (act.start > to) return null
  if (act.start > from) from = ctx.cal.nextWorking(act.start)
  if (act.mode === 'fixed') {
    if (!act.end || act.end < from) return null
    if (act.end < to) to = ctx.cal.prevWorking(act.end)
  }
  if (to < from) return null
  return {
    key,
    monthStart,
    monthEnd,
    lastWorking,
    from,
    to,
    days: days.filter((iso) => iso >= from && iso <= to),
  }
}

function memberIntervals(act, memberId) {
  return (act.assignments || [])
    .filter((a) => a.memberId === memberId && a.share > 0)
    .map((a) => {
      const span = assignmentSpan(act, a)
      return { id: a.id, memberId, share: a.share, from: span.from, to: span.to }
    })
}

/** Cuts every interval so `cut` is the first day of the right piece. */
function splitIntervals(intervals, cut, cal) {
  const out = []
  for (const iv of intervals) {
    if (iv.from >= cut || (iv.to && iv.to < cut)) {
      out.push(iv)
      continue
    }
    const leftTo = cal.prevWorking(addDays(cut, -1))
    if (leftTo >= iv.from) out.push({ ...iv, to: leftTo })
    out.push({ ...iv, id: uid(), from: cut })
  }
  return out
}

const overlapsWindow = (iv, from, to) => iv.from <= to && (!iv.to || iv.to >= from)

function coalesceIntervals(intervals, cal) {
  const sorted = [...intervals].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))
  const out = []
  for (const iv of sorted) {
    const prev = out[out.length - 1]
    const contiguous = prev?.to && cal.nextWorking(addDays(prev.to, 1)) === iv.from
    if (prev && contiguous && Math.abs(prev.share - iv.share) < 1e-6) prev.to = iv.to
    else out.push({ ...iv })
  }
  return out
}

/** Contiguous working days with the same quota become one range. A day with no quota breaks the run. */
function segmentsFromDays(memberId, days, shareOf, cal) {
  const segs = []
  let prevDay = null
  for (const day of days) {
    const share = shareOf(day) || 0
    if (!(share > EPS)) {
      prevDay = null
      continue
    }
    const follows = prevDay && cal.nextWorking(addDays(prevDay, 1)) === day
    prevDay = day
    const prev = segs[segs.length - 1]
    if (prev && follows && Math.abs(prev.share - share) < 1e-6) prev.to = day
    else segs.push({ id: uid(), memberId, share, from: day, to: day })
  }
  return segs
}

function toStoredAssignment(act, iv) {
  const from = iv.from > act.start ? iv.from : null
  let to = iv.to
  if (to && act.mode === 'fixed' && to >= act.end) to = null
  return { id: iv.id, memberId: iv.memberId, share: iv.share, from, to }
}

/**
 * Plans assignment edits that move quota freed by other activities onto `target` through each
 * given month's last working day. A person is released when booked work on another activity stops
 * inside the month, before that month's last working day; the quota moved is the share they still
 * held on that activity's last day. The add is capped so the nominal total stays at or under 1 FTE,
 * and ranges outside the month (including a later "until done" tail) are left in place.
 * Applying the result and planning again yields no changes.
 * `results` is `{ [activityId]: computeActivity result }`.
 * Returns `{ assignments, changes }` where `changes` is `{ memberId, from, to, share, month }[]`
 * and `share` is the quota added, not the resulting total.
 */
export function planReleasedAlignment(target, activities, results, ctx, monthKeys) {
  const current = target.assignments || []
  const windows = (monthKeys || []).map((key) => monthWindow(target, ctx, key)).filter((w) => w?.days.length)
  if (!windows.length) return { assignments: current, changes: [] }

  const booked = new Map()
  const bookedThrough = (act, memberId) => {
    const key = `${act.id}\0${memberId}`
    if (booked.has(key)) return booked.get(key)
    const last = lastBookedDay(results?.[act.id], memberId)
    booked.set(key, last)
    return last
  }

  const others = (activities || []).filter((act) => act.id !== target.id)
  const memberIds = []
  const seen = new Set()
  for (const act of others) {
    for (const a of act.assignments || []) {
      if (!ctx.members[a.memberId] || !(a.share > 0) || seen.has(a.memberId)) continue
      seen.add(a.memberId)
      memberIds.push(a.memberId)
    }
  }

  const otherShareOn = (memberId, day) => {
    let share = 0
    for (const act of others) {
      const end = bookedThrough(act, memberId)
      if (!end || day > end) continue
      share += nominalShareOn(act, memberId, day)
    }
    return share
  }

  const endedShareOn = (memberId, day, w) => {
    let share = 0
    for (const act of others) {
      const end = bookedThrough(act, memberId)
      if (!end || end < w.monthStart || end > w.monthEnd || end >= w.lastWorking || end >= day) continue
      share += nominalShareOn(act, memberId, end)
    }
    return share
  }

  const dayPlan = new Map()
  const changes = []
  for (const memberId of memberIds) {
    const days = new Map()
    let touched = false
    for (const w of windows) {
      let run = null
      const flush = () => {
        if (run) changes.push(run)
        run = null
      }
      for (const day of w.days) {
        const targetShare = nominalShareOn(target, memberId, day)
        const otherShare = otherShareOn(memberId, day)
        const room = Math.max(0, 1 - otherShare - targetShare)
        const add = floorShare(Math.min(endedShareOn(memberId, day, w), room))
        let desired = targetShare
        if (add >= SHARE_STEP - 1e-9) {
          const cap = targetShare + room
          desired = roundShare(targetShare + add)
          if (desired > cap + 1e-6) desired = floorShare(cap)
          touched = true
          if (run && Math.abs(run.share - add) < 1e-6 && ctx.cal.nextWorking(addDays(run.to, 1)) === day) run.to = day
          else {
            flush()
            run = { memberId, from: day, to: day, share: add, month: w.key }
          }
        } else flush()
        days.set(day, desired)
      }
      flush()
    }
    if (touched) dayPlan.set(memberId, days)
  }

  if (!dayPlan.size) return { assignments: current, changes: [] }

  const rebuilt = new Map()
  for (const [memberId, days] of dayPlan) {
    let intervals = memberIntervals(target, memberId)
    for (const w of windows) {
      intervals = splitIntervals(intervals, w.from, ctx.cal)
      intervals = splitIntervals(intervals, ctx.cal.nextWorking(addDays(w.to, 1)), ctx.cal)
    }
    for (const w of windows) intervals = intervals.filter((iv) => !overlapsWindow(iv, w.from, w.to))
    const covered = windows.flatMap((w) => w.days)
    intervals.push(...segmentsFromDays(memberId, covered, (day) => days.get(day) || 0, ctx.cal))
    rebuilt.set(memberId, coalesceIntervals(intervals, ctx.cal).map((iv) => toStoredAssignment(target, iv)))
  }

  const assignments = []
  const placed = new Set()
  for (const a of current) {
    const next = rebuilt.get(a.memberId)
    if (!next) {
      assignments.push(a)
      continue
    }
    if (placed.has(a.memberId)) continue
    placed.add(a.memberId)
    assignments.push(...next)
  }
  for (const [memberId, next] of rebuilt) if (!placed.has(memberId)) assignments.push(...next)

  return { assignments, changes }
}

/**
 * Gives every selected member one assignment with the given share over the whole activity
 * (fixed: start → end; estimated: start → until done). Their previous ranges on the activity are
 * replaced; other members' assignments are kept.
 */
export function buildAssignments(act, ctx, { memberIds, share }) {
  const selected = new Set(memberIds.filter((id) => ctx.members[id]))
  const kept = (act.assignments || []).filter((a) => !selected.has(a.memberId))
  const s = Math.max(0, Number(share) || 0)
  if (!selected.size || !s) return kept
  const to = act.mode === 'fixed' ? act.end : null
  return [...kept, ...[...selected].map((memberId) => ({ id: uid(), memberId, share: s, from: act.start, to }))]
}

/** Snaps a quota onto the 5% grid. Zero and below clear the month; anything else is from 5% to 500%. */
function clampQuota(share) {
  const n = Number(share)
  if (!(n > 0)) return 0
  return Math.min(5, Math.max(SHARE_STEP, roundShare(n)))
}

/**
 * Nominal quota of one member across the twelve months of `year`.
 * Each entry is `{ share, flat }` or `null` when the activity does not cover that month.
 * `share` is the average nominal quota over the month's working days inside the activity
 * (a fraction of 1 FTE). `flat` is false when that quota is not the same on every one of those days.
 * Absences do not change it: this is the assignment quota, not the hours actually booked.
 */
export function memberMonthQuota(act, ctx, memberId, year) {
  return Array.from({ length: 12 }, (_, month) => {
    const window = monthWindow(act, ctx, monthKey(year, month))
    if (!window?.days.length) return null
    let sum = 0
    let first = null
    let flat = true
    for (const day of window.days) {
      const share = nominalShareOn(act, memberId, day)
      if (first === null) first = share
      else if (Math.abs(share - first) > 1e-6) flat = false
      sum += share
    }
    return { share: sum / window.days.length, flat }
  })
}

/**
 * This member's ranges inside one month of an activity, clipped to the month window.
 * `null` when the activity does not cover the month. `whole` is true when exactly one range
 * covers every working day of that window, so the month can be edited as a single quota.
 * A piece's `from`/`to` are the days inside the window; `spanFrom`/`spanTo` are the range itself
 * (`spanTo` null means open-ended).
 */
export function memberMonthPieces(act, ctx, memberId, year, month) {
  const window = monthWindow(act, ctx, monthKey(year, month))
  if (!window?.days.length) return null
  const pieces = []
  for (const a of act.assignments || []) {
    if (a.memberId !== memberId || !(a.share > 0)) continue
    const span = assignmentSpan(act, a)
    if (span.from > window.to || (span.to && span.to < window.from)) continue
    const from = span.from > window.from ? span.from : window.from
    const to = !span.to || span.to > window.to ? window.to : span.to
    if (to < from) continue
    pieces.push({
      id: a.id,
      share: a.share,
      from,
      to,
      covers: span.from <= window.from && (!span.to || span.to >= window.to),
      spanFrom: span.from,
      spanTo: span.to,
    })
  }
  pieces.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))
  return { whole: pieces.length === 1 && pieces[0].covers, pieces }
}

/**
 * How this person's nominal quota is spread across each month of `year`, summed over every activity.
 * `{ min, max, avg, runs }` where `runs` are the contiguous working-day stretches of one total quota,
 * `{ from, to, share }`. A day with no assignment is a run of 0. Absences do not change it.
 * `null` when the month has no working day.
 */
export function memberMonthShape(activities, ctx, memberId, year) {
  const list = activities || []
  return Array.from({ length: 12 }, (_, month) => {
    const days = [...ctx.cal.workingDaysBetween(toISO(year, month, 1), endOfMonthISO(year, month))]
    if (!days.length) return null
    let min = Infinity
    let max = -Infinity
    let total = 0
    const runs = []
    for (const day of days) {
      let share = 0
      for (const act of list) share += nominalShareOn(act, memberId, day)
      if (share < min) min = share
      if (share > max) max = share
      total += share
      const prev = runs[runs.length - 1]
      if (prev && Math.abs(prev.share - share) < 1e-6) prev.to = day
      else runs.push({ from: day, to: day, share })
    }
    return { min, max, avg: total / days.length, runs }
  })
}

/**
 * Replaces this member's nominal quota on the working days from `from` through `to` and returns the
 * activity's next assignments. The span is clipped to the activity: not before its start, and not
 * past a fixed activity's end. A share of 0 clears those days. Any other share snaps to the 5% grid
 * (5%–500%). Ranges outside the span, every other member's assignments, and an open-ended estimate's
 * tail after the span stay. Returns the current assignments unchanged when the span has no working
 * day inside the activity.
 */
export function applyMemberSpanShare(act, ctx, memberId, from, to, share) {
  const current = act.assignments || []
  if (!from || !to || to < from) return current

  const fixed = act.mode === 'fixed'
  const actEnd = act.end && act.end >= act.start ? act.end : act.start
  let spanFrom = from > act.start ? from : act.start
  let spanTo = to
  if (fixed) {
    if (spanFrom > actEnd) return current
    if (spanTo > actEnd) spanTo = actEnd
  }
  if (spanTo < spanFrom) return current

  spanFrom = ctx.cal.nextWorking(spanFrom)
  spanTo = ctx.cal.prevWorking(spanTo)
  if (spanTo < spanFrom || spanFrom > to || (fixed && spanFrom > actEnd)) return current

  const quota = clampQuota(share)
  let intervals = memberIntervals(act, memberId)
  intervals = splitIntervals(intervals, spanFrom, ctx.cal)
  intervals = splitIntervals(intervals, ctx.cal.nextWorking(addDays(spanTo, 1)), ctx.cal)
  intervals = intervals.filter((iv) => !overlapsWindow(iv, spanFrom, spanTo))
  if (quota > 0) intervals.push({ id: uid(), memberId, share: quota, from: spanFrom, to: spanTo })
  const next = coalesceIntervals(intervals, ctx.cal).map((iv) => toStoredAssignment(act, iv))

  const assignments = []
  let placed = false
  for (const a of current) {
    if (a.memberId !== memberId) {
      assignments.push(a)
      continue
    }
    if (placed) continue
    placed = true
    assignments.push(...next)
  }
  if (!placed) assignments.push(...next)
  return assignments
}

/**
 * Replaces this member's nominal quota inside one month with a single value and returns the
 * activity's next assignments. Ranges outside the month, and every other member's assignments, stay.
 * A share of 0 clears the month. Any other share snaps to the 5% grid (5%–500%).
 * An open-ended estimate keeps its tail after the month. Returns the current assignments unchanged
 * when the activity does not cover the month.
 */
export function applyMemberMonthShare(act, ctx, memberId, year, month, share) {
  const current = act.assignments || []
  const window = monthWindow(act, ctx, monthKey(year, month))
  if (!window?.days.length) return current
  return applyMemberSpanShare(act, ctx, memberId, window.from, window.to, share)
}

const BURNDOWN_MAX_POINTS = 180

export function hasBurndown(act, result) {
  return sumValues(act.mode === 'fixed' ? result.planned : result.required) > 0
}

const weekIndex = (iso) => {
  const { y, m, d } = parseISO(iso)
  return Math.floor((Date.UTC(y, m, d) / 86400000 + 3) / 7)
}

/** Planned remaining hours per working day from the start to the (calculated) end date. */
export function computeBurndown(act, ctx, result) {
  const isFixed = act.mode === 'fixed'
  const initial = { ...(isFixed ? result.planned : result.required) }
  const remaining = { ...initial }
  const days = []

  for (const day of result.burn) {
    if (day.date > result.end) break
    for (const p of Object.keys(remaining)) remaining[p] = Math.max(0, remaining[p] - (day.pools[p] || 0))
    days.push({ date: day.date, pools: { ...remaining } })
  }

  const total0 = sumValues(initial)
  const n = days.length
  const all = [{ date: result.start, pools: { ...initial } }, ...days].map((p, i) => ({
    ...p,
    total: sumValues(p.pools),
    ideal: n ? total0 * (1 - i / n) : 0,
  }))

  const points =
    n > BURNDOWN_MAX_POINTS
      ? all.filter((p, i) => i === 0 || i === all.length - 1 || weekIndex(p.date) !== weekIndex(all[i + 1].date))
      : all

  const left = sumValues(remaining)
  return {
    points,
    initial: { pools: initial, total: total0 },
    leftover: isFixed ? byPool(ctx) : remaining,
    workingDays: n,
    avgPerDay: n ? (total0 - left) / n : 0,
    sampled: n > BURNDOWN_MAX_POINTS,
  }
}

/** Non-zero per-pool values joined for display, e.g. "120 h Developer Pool · 40 h Testing Pool". */
export function describeByPool(pools, values, min = 0.5) {
  return pools
    .filter((p) => (values?.[p.id] || 0) > min)
    .map((p) => `${fmtHours(values[p.id])} h ${p.name}`)
    .join(' · ')
}

/** Short avatar label: "Developer 3" -> "D3", "Jane Smith" -> "JS". */
export function initials(name = '') {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  const last = parts[parts.length - 1]
  return (parts[0][0] + (/^\d+$/.test(last) ? last : last[0])).toUpperCase()
}

export function fmtHours(h) {
  return Math.round(h).toLocaleString('en-US')
}

export function fmtNum(n, digits = 1) {
  return Number(n.toFixed(digits)).toLocaleString('en-US')
}
