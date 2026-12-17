import { describe, expect, it } from 'vitest'
import { makeCalendar } from '../workdays'
import { poolMonthCapacity, poolYearHours } from '../planning'
import {
  computeMilestones,
  dayCapacity,
  hoursOver,
  milestoneRange,
  poolMilestoneSummary,
  poolRangeCapacity,
  rangeWorkingDays,
} from '../milestones'

const HOURS = 6
/** Monday to Friday. */
const WEEK = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09']

function context(absences = [], overrides = {}) {
  const dev1 = { id: 'm1', name: 'Developer 1', hoursPerDay: HOURS, absences }
  const dev2 = { id: 'm2', name: 'Developer 2', hoursPerDay: HOURS, absences: [] }
  const tester = { id: 't1', name: 'Tester 1', hoursPerDay: HOURS, absences: [] }
  const pools = [
    { id: 'dev', name: 'Developer Pool', color: '#818cf8', members: [dev1, dev2] },
    { id: 'test', name: 'Testing Pool', color: '#34d399', members: [tester] },
  ]
  const members = {}
  for (const pool of pools) for (const m of pool.members) members[m.id] = { ...m, poolId: pool.id }
  return { pools, members, cal: makeCalendar(overrides) }
}

const weekOff = { id: 'a', kind: 'vacation', from: '2026-01-07', to: '2026-01-09' }

const milestone = (overrides = {}) => ({
  id: 'm',
  name: 'Release',
  color: '#818cf8',
  start: '2026-01-05',
  end: '2026-01-16',
  activities: [],
  ...overrides,
})

describe('hours in a date range', () => {
  it('matches the month and year figures on a whole month and a whole year', () => {
    const ctx = context()
    const [dev, test] = ctx.pools

    expect(poolRangeCapacity(ctx, dev, '2026-03-01', '2026-03-31')).toBe(poolMonthCapacity(ctx, dev, 2026, 2))
    expect(poolRangeCapacity(ctx, test, '2026-03-01', '2026-03-31')).toBe(poolMonthCapacity(ctx, test, 2026, 2))
    expect(poolRangeCapacity(ctx, dev, '2026-01-01', '2026-12-31')).toBe(poolYearHours(ctx, dev, 2026))
  })

  it('counts a working day once per person who is present', () => {
    const ctx = context()
    const [dev] = ctx.pools

    expect(rangeWorkingDays(ctx, WEEK[0], WEEK[4])).toBe(5)
    expect(poolRangeCapacity(ctx, dev, WEEK[0], WEEK[4])).toBe(2 * HOURS * 5)

    // The same week with the Saturday inside it: the weekend adds nothing.
    expect(poolRangeCapacity(ctx, dev, WEEK[0], '2026-01-10')).toBe(2 * HOURS * 5)
  })

  it('leaves out a holiday and the days a person is away', () => {
    const away = context([weekOff])
    expect(poolRangeCapacity(away, away.pools[0], WEEK[0], WEEK[4])).toBe(2 * HOURS * 2 + HOURS * 3)

    const holiday = context([], { '2026-01-08': false })
    expect(poolRangeCapacity(holiday, holiday.pools[0], WEEK[0], WEEK[4])).toBe(2 * HOURS * 4)
    expect(rangeWorkingDays(holiday, WEEK[0], WEEK[4])).toBe(4)
  })

  it('is empty for a range that ends before it starts or has no working day', () => {
    const ctx = context()
    expect(poolRangeCapacity(ctx, ctx.pools[0], '2026-01-09', '2026-01-05')).toBe(0)
    expect(poolRangeCapacity(ctx, ctx.pools[0], '2026-01-10', '2026-01-11')).toBe(0)
    expect(rangeWorkingDays(ctx, '2026-01-10', '2026-01-11')).toBe(0)
  })
})

describe('the hours of one day', () => {
  it('counts only the people present, and nothing on a day off', () => {
    const ctx = context([weekOff])

    expect(dayCapacity(ctx, '2026-01-05')).toEqual({ dev: 2 * HOURS, test: HOURS })
    expect(dayCapacity(ctx, '2026-01-07')).toEqual({ dev: HOURS, test: HOURS })
    expect(dayCapacity(ctx, '2026-01-10')).toEqual({ dev: 0, test: 0 })
  })
})

describe('milestone window', () => {
  it('runs from the start to the end, and is one day when the end is missing or earlier', () => {
    expect(milestoneRange('2026-01-05', '2026-01-16')).toEqual({ from: '2026-01-05', to: '2026-01-16' })
    expect(milestoneRange('2026-01-05', '2026-01-02')).toEqual({ from: '2026-01-05', to: '2026-01-05' })
    expect(milestoneRange('2026-01-05', null)).toEqual({ from: '2026-01-05', to: '2026-01-05' })
    expect(milestoneRange('2026-01-05', 'later')).toEqual({ from: '2026-01-05', to: '2026-01-05' })
    expect(milestoneRange('soon', '2026-01-05')).toBeNull()
  })
})

describe('milestones', () => {
  const ctx = context()
  const activities = [{ id: 'x', name: 'Build', estimate: { dev: 80, test: 70 } }, { id: 'y', name: 'Check', estimate: { dev: 50 } }]

  it('offers the hours of its window and deducts what its activities estimate, pool by pool', () => {
    // 5 – 16 January is ten working days: 120 h of two developers, 60 h of one tester.
    const [row] = computeMilestones(ctx, [milestone({ activities })])

    expect(row).toMatchObject({
      from: '2026-01-05',
      to: '2026-01-16',
      workingDays: 10,
      capacity: { dev: 120, test: 60 },
      planned: { dev: 130, test: 70 },
      balance: { dev: -10, test: -10 },
      overBy: { dev: 10, test: 10 },
      over: true,
      order: 1,
    })
    expect(hoursOver(row)).toBe(20)
  })

  it('keeps a milestone that fits within its window out of the red', () => {
    const [row] = computeMilestones(ctx, [milestone({ start: '2026-02-02', end: '2026-02-06', activities: [activities[1]] })])

    expect(row).toMatchObject({
      workingDays: 5,
      capacity: { dev: 60, test: 30 },
      planned: { dev: 50, test: 0 },
      balance: { dev: 10, test: 30 },
      overBy: { dev: 0, test: 0 },
      over: false,
    })
    expect(hoursOver(row)).toBe(0)
  })

  it('lists them by start date, then end date, and numbers them in that order', () => {
    const rows = computeMilestones(ctx, [
      milestone({ id: 'b', start: '2026-02-02', end: '2026-02-06' }),
      milestone({ id: 'a' }),
      milestone({ id: 'c', start: '2026-03-10', end: '2026-03-05' }),
      milestone({ id: 'd', start: '2026-03-07', end: '2026-03-08' }),
    ])

    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'd', 'c'])
    expect(rows.map((r) => r.order)).toEqual([1, 2, 3, 4])
    // An end before the start leaves one day on the start.
    expect(rows[3]).toMatchObject({ from: '2026-03-10', to: '2026-03-10', capacity: { dev: 12, test: 6 } })
  })

  it('offers nothing for a window without a working day, so any estimate is over', () => {
    const [row] = computeMilestones(ctx, [
      milestone({ start: '2026-03-07', end: '2026-03-08', activities: [{ id: 'x', name: 'Weekend work', estimate: { dev: 10 } }] }),
    ])

    expect(row).toMatchObject({ workingDays: 0, capacity: { dev: 0, test: 0 }, planned: { dev: 10, test: 0 }, over: true })
    expect(hoursOver(row)).toBe(10)
  })

  it('leaves out a milestone without dates, and ignores hours of a pool that is gone', () => {
    const rows = computeMilestones(ctx, [
      milestone({ id: 'undated', start: null, end: '2026-01-16' }),
      milestone({ id: 'fine', activities: [{ id: 'x', name: 'Build', estimate: { design: 999, dev: '40', test: -5 } }] }),
    ])

    expect(rows.map((r) => r.id)).toEqual(['fine'])
    expect(rows[0].planned).toEqual({ dev: 40, test: 0 })
  })
})

describe('what the milestones of a year do to the pools', () => {
  const ctx = context()
  const rows = computeMilestones(ctx, [
    milestone({ id: 'a', activities: [{ id: 'x', name: 'Build', estimate: { dev: 130, test: 70 } }] }),
    milestone({ id: 'b', start: '2026-02-02', end: '2026-02-06', activities: [{ id: 'y', name: 'Fix', estimate: { dev: 10 } }] }),
    milestone({ id: 'next-year', start: '2027-03-02', end: '2027-03-06', activities: [{ id: 'z', name: 'Later', estimate: { dev: 500 } }] }),
  ])

  it('starts from the year capacity of each pool, the figure Statistics shows', () => {
    const [dev, test] = poolMilestoneSummary(ctx, rows, 2026)

    expect(dev.available).toBe(poolYearHours(ctx, ctx.pools[0], 2026))
    expect(test.available).toBe(poolYearHours(ctx, ctx.pools[1], 2026))
    expect(dev.count).toBe(2)
  })

  it('deducts each milestone of the year in date order', () => {
    const [dev] = poolMilestoneSummary(ctx, rows, 2026)
    const year = dev.available

    expect(dev.planned).toBe(140)
    expect(dev.left).toBe(year - 140)
    expect(dev.after).toEqual({ 1: year - 130, 2: year - 140 })
  })

  it('counts a milestone in every year its window touches, and in no other', () => {
    const spanning = computeMilestones(ctx, [milestone({ id: 'span', start: '2026-12-28', end: '2027-01-08' })])
    expect(poolMilestoneSummary(ctx, spanning, 2026)[0].count).toBe(1)
    expect(poolMilestoneSummary(ctx, spanning, 2027)[0].count).toBe(1)
    expect(poolMilestoneSummary(ctx, rows, 2027)[0]).toMatchObject({ planned: 500, count: 1 })
  })
})
