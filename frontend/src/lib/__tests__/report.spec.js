import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { makeCalendar } from '../workdays'
import {
  activityAllocations,
  computeActivity,
  findOverloads,
  memberDailyLoad,
  memberYearDays,
  poolLoad,
  poolYearHours,
} from '../planning'
import { buildPlanReport, reportFilename } from '../report'
import { renderReportHtml } from '../reportHtml'

const GENERATED = new Date(2026, 10, 30, 13, 5)

function reportFor(state, year, planName = 'Alpha') {
  const members = {}
  for (const pool of state.pools) for (const member of pool.members) members[member.id] = { ...member, poolId: pool.id }
  const ctx = {
    pools: state.pools,
    members,
    cal: makeCalendar(state.dayOverrides || {}),
    businessDays: state.businessDays,
  }
  const results = Object.fromEntries(state.activities.map((activity) => [activity.id, computeActivity(activity, ctx)]))
  const overloads = findOverloads(ctx, memberDailyLoad(results))
  const allocByActivity = activityAllocations(ctx, state.swimlanes, state.activities, results, year)
  const load = poolLoad(ctx, results, {}, year, {})
  const report = buildPlanReport({
    planName,
    year,
    generatedAt: GENERATED,
    state,
    ctx,
    results,
    load,
    allocByActivity,
    overloads,
  })
  return { report, ctx, results, allocByActivity, overloads }
}

function plan() {
  const member = {
    id: 'm1',
    name: 'Ann & Bob',
    hoursPerDay: 6,
    absences: [
      { id: 'off', kind: 'vacation', from: '2026-02-02', to: '2026-02-06' },
      { id: 'old', kind: 'absence', from: '2025-12-01', to: '2025-12-05' },
    ],
  }
  const pool = { id: 'dev', name: 'Developer Pool', color: '#818cf8', members: [member] }
  const lane = { id: 'lane', name: 'KNIS', color: '#34d399' }
  const current = {
    id: 'a1',
    laneId: 'lane',
    name: '<script>',
    mode: 'estimate',
    start: '2026-01-05',
    estimate: { dev: 30 },
    assignments: [{ id: 's1', memberId: 'm1', share: 1, from: null, to: null }],
  }
  const later = {
    id: 'later',
    laneId: 'lane',
    name: 'Later',
    mode: 'estimate',
    start: '2027-01-04',
    estimate: { dev: 12 },
    assignments: [{ id: 's2', memberId: 'm1', share: 1, from: null, to: null }],
  }
  return {
    businessDays: 221,
    dayOverrides: {},
    pools: [pool],
    swimlanes: [lane],
    activities: [current, later],
  }
}

describe('report filenames', () => {
  it('builds a file name from the plan and the year', () => {
    expect(reportFilename('Roadmap 2026', 2026, 'pdf')).toBe('horizon-roadmap-2026-2026.pdf')
    expect(reportFilename('KNIS / Alpha', 2026, 'html')).toBe('horizon-knis-alpha-2026.html')
    expect(reportFilename('  ', 2026, 'html')).toBe('horizon-plan-2026.html')
    expect(reportFilename('План', 2026, 'pdf')).toBe('horizon-план-2026.pdf')
  })
})

describe('buildPlanReport', () => {
  it('lists every activity and keeps the selected year hours, shares, and distribution', () => {
    const state = plan()
    const { report, ctx, results, allocByActivity } = reportFor(state, 2026)

    expect(report.generatedAtLabel).toBe('2026-11-30 13:05')
    expect(report.pools[0].capacityHours).toBeCloseTo(poolYearHours(ctx, state.pools[0], 2026))
    expect(report.pools[0].members[0].capacityHours).toBeCloseTo(memberYearDays(ctx, state.pools[0].members[0], 2026) * 6)
    expect(report.pools[0].bookedHours).toBeCloseTo(30)
    expect(report.pools[0].members[0].bookedHours).toBeCloseTo(30)
    expect(report.pools[0].members[0].absences).toEqual([{ kind: 'vacation', from: '2026-02-02', to: '2026-02-06' }])

    expect(report.projects[0].activities.map((activity) => activity.name)).toEqual(['<script>', 'Later'])
    const current = report.projects[0].activities[0]
    expect(current.complete).toBe(true)
    expect(current.pools[0].estimate).toBe(30)
    expect(current.pools[0].planned).toBeCloseTo(30)
    expect(current.pools[0].missing).toBeCloseTo(0)
    expect(current.yearHours).toBeCloseTo(30)

    const thisYear = report.allocations.find((row) => row.activityId === 'a1')
    expect(thisYear.share).toBe(1)
    expect(thisYear.fromLabel).toBe('follows the activity')
    expect(thisYear.toLabel).toBe('until done')
    expect(thisYear.yearHours).toBeCloseTo(results.a1.byAssignment.s1)
    expect(results.later.byAssignment.s2).toBeGreaterThan(0)
    expect(report.allocations.find((row) => row.activityId === 'later').yearHours).toBe(0)

    expect(report.distribution.pools[0].months[0].hours).toBeCloseTo(allocByActivity.pools.dev.hours[0])
    expect(report.distribution.pools[0].months[0].load).toBeCloseTo(allocByActivity.pools.dev.load[0])
    const cell = report.distribution.members[0].months[0].activities.find((activity) => activity.id === 'a1')
    expect(cell.hours).toBeCloseTo(allocByActivity.members.m1.acts.a1.hours[0])
    expect(cell.load).toBeCloseTo(allocByActivity.members.m1.acts.a1.load[0])
    expect(report.distribution.members[0].months[0].activities.map((activity) => activity.id)).not.toContain('later')
  })

  it('keeps an overload in the selected year and drops one outside it', () => {
    const member = { id: 'm1', name: 'Ada', hoursPerDay: 6, absences: [] }
    const pool = { id: 'dev', name: 'Dev', color: '#818cf8', members: [member] }
    const activity = (id, start, end) => ({
      id,
      laneId: 'lane',
      name: id,
      mode: 'fixed',
      start,
      end,
      assignments: [{ id: `${id}-s`, memberId: 'm1', share: 1, from: null, to: null }],
    })
    const state = {
      businessDays: 221,
      pools: [pool],
      swimlanes: [{ id: 'lane', name: 'P', color: '#818cf8' }],
      activities: [
        activity('now', '2026-01-05', '2026-01-09'),
        activity('now2', '2026-01-05', '2026-01-09'),
        activity('later', '2027-01-04', '2027-01-08'),
        activity('later2', '2027-01-04', '2027-01-08'),
      ],
    }
    const { report } = reportFor(state, 2026)

    expect(report.overloads).toHaveLength(1)
    expect(report.overloads[0]).toMatchObject({ from: '2026-01-05', to: '2026-01-09', days: 5 })
    expect(report.overloads[0].peakShare).toBeCloseTo(2)
    expect(report.overloads[0].activityNames.sort()).toEqual(['now', 'now2'])
    expect(report.allocations.find((row) => row.activityId === 'now')).toMatchObject({
      fromLabel: 'follows the activity',
      toLabel: 'activity end',
    })
    expect(report.allocations.find((row) => row.activityId === 'now').yearHours).toBeCloseTo(30)
    expect(report.allocations.find((row) => row.activityId === 'later').yearHours).toBe(0)
  })

  it('still describes an empty plan', () => {
    const { report } = reportFor({ businessDays: 221, pools: [], swimlanes: [], activities: [] }, 2026, 'Empty')
    const html = renderReportHtml(report)

    expect(report.projects).toEqual([])
    expect(report.allocations).toEqual([])
    expect(html).toContain('Pools and people')
    expect(html).toContain('No pools.')
    expect(html).toContain('No activities.')
    expect(html).toContain('No allocations.')
    expect(html).toContain('No one is over 1 FTE in this year.')
    expect(html).toContain('Distribution')
  })
})

describe('renderReportHtml', () => {
  it('escapes names and includes the plan, the person, the activity, and the months', () => {
    const html = renderReportHtml(reportFor(plan(), 2026).report)

    expect(html).toContain('Alpha')
    expect(html).toContain('Ann &amp; Bob')
    expect(html).not.toContain('Ann & Bob')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('>Jan<')
    expect(html).toContain('follows the activity')
    expect(html).toContain('until done')
    expect(html).toContain('Vacation 2 Feb 2026 - 6 Feb 2026')
    expect(html).not.toContain('1 Dec 2025')
    expect(html).toContain('2026-11-30 13:05')
  })

  it('escapes the year and the business-day setting when they are not numbers', () => {
    const report = reportFor(plan(), 2026).report
    report.year = '<year>'
    report.businessDays = '<days>'
    const html = renderReportHtml(report)

    expect(html).toContain('&lt;year&gt;')
    expect(html).toContain('&lt;days&gt;')
    expect(html).not.toContain('<year>')
    expect(html).not.toContain('<days>')
  })
})

describe('createReportPdf', () => {
  it('builds a pdf, including a name outside Latin-1', async () => {
    const bytes = readFileSync(join(process.cwd(), 'src/assets/fonts/NotoSans-Regular.ttf'))
    const fetchMock = vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const { createReportPdf } = await import('../reportPdf')
      const report = structuredClone(reportFor(plan(), 2026).report)
      report.planName = 'План'
      report.pools[0].members[0].name = 'Анна'
      const doc = await createReportPdf(report)

      expect(fetchMock).toHaveBeenCalled()
      expect(doc.getNumberOfPages()).toBeGreaterThan(0)
      expect(doc.output('arraybuffer').byteLength).toBeGreaterThan(1000)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
