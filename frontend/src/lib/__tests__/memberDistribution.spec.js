import { describe, expect, it } from 'vitest'
import { endOfMonthISO, toISO } from '../calendar'
import { makeCalendar } from '../workdays'
import { applyMemberMonthShare, memberMonthQuota } from '../planning'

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
