import { describe, expect, it } from 'vitest'
import { endOfMonthISO, toISO } from '../calendar'
import { makeCalendar } from '../workdays'
import {
  allocationEnd,
  applyMemberMonthShare,
  applyMemberSpanShare,
  assignmentSpan,
  computeActivity,
  memberMonthPieces,
  memberMonthQuota,
  memberMonthShape,
  poolDailyAllocation,
} from '../planning'

const cal = makeCalendar({})

function context() {
  const member = { id: 'm1', name: 'Developer 1', hoursPerDay: 6, absences: [] }
  const other = { id: 'm2', name: 'Developer 2', hoursPerDay: 6, absences: [] }
  const pool = { id: 'dev', name: 'Developer Pool', color: '#818cf8', members: [member, other] }
  return {
    pools: [pool],
    members: { m1: { ...member, poolId: 'dev' }, m2: { ...other, poolId: 'dev' } },
    cal,
  }
}

const firstWorking = (year, month) => cal.nextWorking(toISO(year, month, 1))
const lastWorking = (year, month) => cal.prevWorking(endOfMonthISO(year, month))

function activity(overrides = {}) {
  return {
    id: 'a1',
    name: 'Build',
    mode: 'fixed',
    start: '2026-01-01',
    end: '2026-12-31',
    assignments: [],
    ...overrides,
  }
}

const shape = (assignments) => assignments.map(({ memberId, share, from, to }) => ({ memberId, share, from, to }))

describe('allocation end', () => {
  const ctx = context()

  it('stops an open estimate and a range stored past the finish on the computed end', () => {
    const open = activity({
      mode: 'estimate',
      start: '2026-01-05',
      end: null,
      estimate: { dev: 33 },
      assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }],
    })
    const openResult = computeActivity(open, ctx)
    expect(openResult.end).toBe('2026-01-12')
    expect(assignmentSpan(open, open.assignments[0]).to).toBeNull()
    expect(allocationEnd(open, openResult, null)).toBe('2026-01-12')
    expect(open.assignments[0].to).toBeNull()

    const past = activity({
      mode: 'estimate',
      start: '2026-01-05',
      end: null,
      estimate: { dev: 33 },
      assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: '2026-06-30' }],
    })
    const pastResult = computeActivity(past, ctx)
    expect(pastResult.end).toBe('2026-01-12')
    expect(allocationEnd(past, pastResult, assignmentSpan(past, past.assignments[0]).to)).toBe('2026-01-12')
    expect(past.assignments[0].to).toBe('2026-06-30')
    expect(allocationEnd(past, pastResult, '2026-01-08')).toBe('2026-01-08')
  })

  it('keeps a fixed activity on its span end', () => {
    const fixed = activity({
      assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: '2026-03-31' }],
    })
    const spanTo = assignmentSpan(fixed, fixed.assignments[0]).to
    expect(allocationEnd(fixed, { end: '2026-01-12' }, spanTo)).toBe('2026-03-31')
  })
})

describe('member month quota', () => {
  const ctx = context()

  it('sets one month to 50% and leaves the neighbours, including an open-ended estimate tail', () => {
    const fixed = activity({
      assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }],
    })
    fixed.assignments = applyMemberMonthShare(fixed, ctx, 'm1', 2026, 1, 0.5)
    const fixedQuota = memberMonthQuota(fixed, ctx, 'm1', 2026)
    expect(fixedQuota[1]).toEqual({ share: 0.5, flat: true })
    for (const month of [0, 2, 11]) expect(fixedQuota[month]).toEqual({ share: 1, flat: true })

    const estimate = activity({
      mode: 'estimate',
      end: null,
      assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }],
    })
    estimate.assignments = applyMemberMonthShare(estimate, ctx, 'm1', 2026, 1, 0.5)
    const quota = memberMonthQuota(estimate, ctx, 'm1', 2026)
    expect(quota[0]).toEqual({ share: 1, flat: true })
    expect(quota[1]).toEqual({ share: 0.5, flat: true })
    expect(quota[2]).toEqual({ share: 1, flat: true })
    expect(shape(estimate.assignments)).toEqual([
      { memberId: 'm1', share: 1, from: null, to: lastWorking(2026, 0) },
      { memberId: 'm1', share: 0.5, from: firstWorking(2026, 1), to: lastWorking(2026, 1) },
      { memberId: 'm1', share: 1, from: firstWorking(2026, 2), to: null },
    ])
  })

  it('clears a month without removing another person', () => {
    const other = { id: 's2', memberId: 'm2', share: 1, from: null, to: null }
    const act = activity({
      assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }, other],
    })
    act.assignments = applyMemberMonthShare(act, ctx, 'm1', 2026, 1, 0)
    const quota = memberMonthQuota(act, ctx, 'm1', 2026)
    expect(quota[1]).toEqual({ share: 0, flat: true })
    expect(quota[0]).toEqual({ share: 1, flat: true })
    expect(quota[2]).toEqual({ share: 1, flat: true })
    expect(act.assignments.find((a) => a.memberId === 'm2')).toBe(other)
    expect(memberMonthQuota(act, ctx, 'm2', 2026)[1]).toEqual({ share: 1, flat: true })
  })

  it('creates one range when the person was not on the activity', () => {
    const act = activity()
    act.assignments = applyMemberMonthShare(act, ctx, 'm1', 2026, 1, 0.5)
    expect(shape(act.assignments)).toEqual([
      { memberId: 'm1', share: 0.5, from: firstWorking(2026, 1), to: lastWorking(2026, 1) },
    ])
    const quota = memberMonthQuota(act, ctx, 'm1', 2026)
    expect(quota[0]).toEqual({ share: 0, flat: true })
    expect(quota[1]).toEqual({ share: 0.5, flat: true })
    expect(quota[2]).toEqual({ share: 0, flat: true })
  })

  it('leaves a month before the activity start untouched', () => {
    const assignments = [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }]
    const act = activity({ start: '2026-06-01', assignments })
    expect(memberMonthQuota(act, ctx, 'm1', 2026)[0]).toBeNull()
    expect(applyMemberMonthShare(act, ctx, 'm1', 2026, 0, 0.5)).toBe(assignments)
  })

  it('coalesces adjacent months that share a quota and does not split a flat month again', () => {
    const act = activity({
      mode: 'estimate',
      end: null,
      assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }],
    })

    act.assignments = applyMemberMonthShare(act, ctx, 'm1', 2026, 1, 1)
    expect(shape(act.assignments)).toEqual([{ memberId: 'm1', share: 1, from: null, to: null }])
    act.assignments = applyMemberMonthShare(act, ctx, 'm1', 2026, 1, 1)
    expect(shape(act.assignments)).toEqual([{ memberId: 'm1', share: 1, from: null, to: null }])

    act.assignments = applyMemberMonthShare(act, ctx, 'm1', 2026, 1, 0.5)
    const once = shape(act.assignments)
    expect(once).toHaveLength(3)
    act.assignments = applyMemberMonthShare(act, ctx, 'm1', 2026, 1, 0.5)
    expect(shape(act.assignments)).toEqual(once)

    act.assignments = applyMemberMonthShare(act, ctx, 'm1', 2026, 1, 1)
    expect(shape(act.assignments)).toEqual([{ memberId: 'm1', share: 1, from: null, to: null }])
  })
})

describe('member month shape', () => {
  const ctx = context()

  it('splits a month where the assignment ends on the 12th', () => {
    const act = activity({
      assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: '2026-01-12' }],
    })
    const month = memberMonthShape([act], ctx, 'm1', 2026)[0]
    expect(month.runs).toEqual([
      { from: '2026-01-01', to: '2026-01-12', share: 1 },
      { from: '2026-01-13', to: lastWorking(2026, 0), share: 0 },
    ])
    expect(month.min).toBe(0)
    expect(month.max).toBe(1)
    expect(memberMonthPieces(act, ctx, 'm1', 2026, 0)).toMatchObject({
      whole: false,
      pieces: [{ id: 's1', share: 1, from: '2026-01-01', to: '2026-01-12' }],
    })
  })

  it('adds two activities that cover the same days into one run', () => {
    const first = activity({
      id: 'a',
      assignments: [{ id: 's1', memberId: 'm1', share: 0.5, from: null, to: null }],
    })
    const second = activity({
      id: 'b',
      assignments: [{ id: 's2', memberId: 'm1', share: 0.5, from: null, to: null }],
    })
    const month = memberMonthShape([first, second], ctx, 'm1', 2026)[0]
    expect(month.runs).toEqual([{ from: firstWorking(2026, 0), to: lastWorking(2026, 0), share: 1 }])
    expect(month.avg).toBe(1)
  })

  it('keeps a month before every activity as one run of zero', () => {
    const act = activity({
      start: '2026-06-01',
      assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }],
    })
    const january = memberMonthShape([act], ctx, 'm1', 2026)[0]
    expect(january.runs).toEqual([{ from: firstWorking(2026, 0), to: lastWorking(2026, 0), share: 0 }])
    expect(january.min).toBe(0)
    expect(january.max).toBe(0)
    expect(memberMonthPieces(act, ctx, 'm1', 2026, 0)).toBeNull()
    expect(memberMonthPieces(activity({ assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }] }), ctx, 'm1', 2026, 0).whole).toBe(true)
  })
})

describe('pool daily allocation', () => {
  const ctx = context()
  const pool = ctx.pools[0]
  const at = (daily, iso) => daily.days.findIndex((day) => day.iso === iso)

  it('splits a working day across two activities and leaves the weekend at zero', () => {
    const build = activity({
      id: 'build',
      start: '2026-01-01',
      end: '2026-01-31',
      assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }],
    })
    const test = activity({
      id: 'test',
      start: '2026-01-01',
      end: '2026-01-31',
      assignments: [{ id: 's2', memberId: 'm2', share: 0.5, from: null, to: null }],
    })
    const daily = poolDailyAllocation(
      ctx,
      pool,
      [build, test],
      { build: computeActivity(build, ctx), test: computeActivity(test, ctx) },
      2026,
      0,
    )
    expect(daily.days).toHaveLength(31)
    expect(daily.days[0]).toMatchObject({ iso: '2026-01-01', day: 1, working: true })
    const thursday = at(daily, '2026-01-01')
    const saturday = at(daily, '2026-01-03')
    const buildSeries = daily.series.find((item) => item.activityId === 'build')
    const testSeries = daily.series.find((item) => item.activityId === 'test')
    expect(buildSeries.load[thursday]).toBeCloseTo(1)
    expect(buildSeries.hours[thursday]).toBeCloseTo(6)
    expect(testSeries.load[thursday]).toBeCloseTo(0.5)
    expect(testSeries.hours[thursday]).toBeCloseTo(3)
    expect(daily.days[saturday].working).toBe(false)
    expect(buildSeries.load[saturday]).toBe(0)
    expect(testSeries.hours[saturday]).toBe(0)
  })

  it('stops an estimate on the scaled last day and books nothing after it', () => {
    const study = activity({
      id: 'study',
      mode: 'estimate',
      start: '2026-01-05',
      end: null,
      estimate: { dev: 33 },
      assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }],
    })
    const result = computeActivity(study, ctx)
    expect(result.end).toBe('2026-01-12')
    const daily = poolDailyAllocation(ctx, pool, [study], { study: result }, 2026, 0)
    const series = daily.series[0]
    expect(series.load[at(daily, '2026-01-09')]).toBeCloseTo(1)
    expect(series.hours[at(daily, '2026-01-12')]).toBeCloseTo(3)
    expect(series.load[at(daily, '2026-01-12')]).toBeCloseTo(0.5)
    expect(series.load[at(daily, '2026-01-13')]).toBe(0)
    expect(series.hours[at(daily, '2026-01-10')]).toBe(0)
  })
})

describe('member span quota', () => {
  const ctx = context()

  it('changes one span of a fixed activity and leaves its dates and the other person', () => {
    const other = { id: 's2', memberId: 'm2', share: 1, from: null, to: null }
    const act = activity({
      start: '2026-01-01',
      end: '2026-03-31',
      assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }, other],
    })
    act.assignments = applyMemberSpanShare(act, ctx, 'm1', '2026-02-02', '2026-02-06', 0.5)
    expect(act.start).toBe('2026-01-01')
    expect(act.end).toBe('2026-03-31')
    expect(shape(act.assignments.filter((a) => a.memberId === 'm1'))).toEqual([
      { memberId: 'm1', share: 1, from: null, to: '2026-01-30' },
      { memberId: 'm1', share: 0.5, from: '2026-02-02', to: '2026-02-06' },
      { memberId: 'm1', share: 1, from: '2026-02-09', to: null },
    ])
    expect(act.assignments.find((a) => a.memberId === 'm2')).toBe(other)
  })

  it('leaves a span outside the activity, or a weekend, unchanged', () => {
    const assignments = [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }]
    const later = activity({ start: '2026-06-01', assignments })
    expect(applyMemberSpanShare(later, ctx, 'm1', '2026-01-05', '2026-01-09', 0.5)).toBe(assignments)

    const covered = activity({ assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }] })
    expect(applyMemberSpanShare(covered, ctx, 'm1', '2026-01-03', '2026-01-04', 0.5)).toBe(covered.assignments)
  })

  it('moves an estimate end when the quota changes, and books nothing on an absence inside the span', () => {
    const away = context()
    away.members.m1.absences = [{ id: 'off', kind: 'absence', from: '2026-01-07', to: '2026-01-07' }]
    const act = activity({
      mode: 'estimate',
      start: '2026-01-05',
      end: null,
      estimate: { dev: 30 },
      assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }],
    })
    const before = computeActivity(act, away)
    expect(before.end).toBe('2026-01-12')
    expect(before.daily.m1?.['2026-01-07'] || 0).toBe(0)

    act.assignments = applyMemberSpanShare(act, away, 'm1', '2026-01-05', '2026-01-16', 0.5)
    const halved = computeActivity(act, away)
    expect(halved.end).toBe('2026-01-19')
    expect(halved.daily.m1['2026-01-05']).toBe(3)
    expect(halved.daily.m1?.['2026-01-07'] || 0).toBe(0)

    act.assignments = applyMemberSpanShare(act, away, 'm1', '2026-01-05', '2026-01-09', 1)
    const raised = computeActivity(act, away)
    expect(raised.end).toBe('2026-01-13')
    expect(raised.end < halved.end).toBe(true)
    expect(raised.daily.m1?.['2026-01-07'] || 0).toBe(0)
    expect(act.start).toBe('2026-01-05')
    expect(act.end).toBeNull()
  })
})
