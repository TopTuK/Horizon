import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { MONTH_W, dateEndToX, dateToX, formatDate } from '../calendar'
import { activityAllocations, computeActivity, poolLoad, poolYearHours } from '../planning'
import { makeCalendar } from '../workdays'
import { buildPlanReport, chartTicks, ganttBar, monthLabel, reportFilename, utilizationLabel } from '../report'
import { renderReportHtml } from '../reportHtml'

const GENERATED = new Date(2026, 10, 30, 13, 5)
const YEAR_SPAN = 12 * MONTH_W

function reportFor(state, year, planName = 'Alpha') {
  const members = {}
  for (const pool of state.pools) for (const member of pool.members) members[member.id] = { ...member, poolId: pool.id }
  const ctx = {
    pools: state.pools,
    members,
    cal: makeCalendar(state.dayOverrides || {}),
  }
  const results = Object.fromEntries(state.activities.map((activity) => [activity.id, computeActivity(activity, ctx)]))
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
  })
  return { report, ctx, results, allocByActivity, load }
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

describe('ganttBar', () => {
  it('places a bar inside the year and clips one that crosses it', () => {
    const bar = ganttBar('2026-01-05', '2026-01-09', 2026)
    expect(bar.clippedLeft).toBe(false)
    expect(bar.clippedRight).toBe(false)
    expect(bar.left).toBeCloseTo(dateToX('2026-01-05', 2026) / YEAR_SPAN)
    expect(bar.width).toBeCloseTo((dateEndToX('2026-01-09', 2026) - dateToX('2026-01-05', 2026)) / YEAR_SPAN)

    expect(ganttBar('2025-12-01', '2026-02-01', 2026)).toMatchObject({ left: 0, clippedLeft: true, clippedRight: false })
    expect(ganttBar('2026-11-01', '2027-02-01', 2026).clippedRight).toBe(true)
    expect(ganttBar('2027-01-04', '2027-01-08', 2026)).toBeNull()
  })
})

describe('chartTicks', () => {
  it('keeps the 100% tick and grows the axis when a month runs over', () => {
    expect(chartTicks(100)).toEqual([0, 50, 100])
    expect(chartTicks(140)).toEqual([0, 50, 100, 140])
  })
})

describe('buildPlanReport', () => {
  it('lists every activity on the gantt and keeps the selected year load and utilization', () => {
    const state = plan()
    const { report, ctx, results, allocByActivity, load } = reportFor(state, 2026)

    expect(report.generatedAtLabel).toBe('2026-11-30 13:05')
    expect(report.gantt.rows.map((row) => row.id)).toEqual(['lane', 'a1', 'later'])

    const current = report.gantt.rows.find((row) => row.id === 'a1')
    expect(current.name).toBe('<script>')
    expect(current.start).toBe(results.a1.start)
    expect(current.end).toBe(results.a1.end)
    expect(current.startLabel).toBe(formatDate(current.start))
    expect(current.endLabel).toBe(formatDate(current.end))
    expect(current.bar).not.toBeNull()
    expect(current.bar.clippedLeft).toBe(false)
    expect(current.bar.clippedRight).toBe(false)
    expect(current.bar.left).toBeCloseTo(dateToX(current.start, 2026) / YEAR_SPAN)
    expect(current.bar.width).toBeCloseTo((dateEndToX(current.end, 2026) - dateToX(current.start, 2026)) / YEAR_SPAN)

    const later = report.gantt.rows.find((row) => row.id === 'later')
    expect(later.start.startsWith('2027')).toBe(true)
    expect(later.bar).toBeNull()

    const histogram = report.poolHistograms[0]
    expect(histogram.capacityHours).toBeCloseTo(poolYearHours(ctx, state.pools[0], 2026))
    expect(histogram.bookedHours).toBeCloseTo(30)
    const scale = 1
    const monthLoad = allocByActivity.pools.dev.load[0]
    const monthHours = allocByActivity.pools.dev.hours[0]
    expect(histogram.months[0].totalLabel).toBe(monthLabel(monthLoad, monthHours, scale))
    const segment = histogram.months[0].segments.find((item) => item.id === 'a1')
    expect(segment.pct).toBe(Math.round(allocByActivity.pools.dev.acts.a1.load[0] * scale * 100 * 100) / 100)
    expect(histogram.activities.map((item) => item.id)).not.toContain('later')
    expect(histogram.axisMax).toBeGreaterThanOrEqual(100)

    const project = report.projectUtilization[0].projects[0]
    expect(project.name).toBe('KNIS')
    const row = load[0]
    const entry = results.a1.months[row.key].pools.dev
    expect(project.months[0].hours).toBeCloseTo(entry.hours)
    expect(project.months[0].people).toBeCloseTo(entry.people)
    expect(project.months[0].pct).toBeCloseTo(row.pools.dev.capacity ? (entry.hours / row.pools.dev.capacity) * 100 : 0)
    expect(project.months[0].label).toBe(utilizationLabel(project.months[0]))
    expect(project.yearHours).toBeCloseTo(project.months.reduce((sum, month) => sum + month.hours, 0))
    expect(report.projectUtilization[0].months[0].segments.map((item) => item.id)).toContain('lane')
  })

  it('keeps activities outside the year on the gantt and omits a project that books nothing', () => {
    const state = plan()
    state.swimlanes.push({ id: 'future', name: 'Future', color: '#f59e0b' })
    state.activities.push({
      id: 'far',
      laneId: 'future',
      name: 'Far',
      mode: 'fixed',
      start: '2027-03-01',
      end: '2027-03-05',
      assignments: [{ id: 'far-s', memberId: 'm1', share: 1, from: null, to: null }],
    })
    const { report } = reportFor(state, 2026)

    expect(report.gantt.rows.map((row) => row.id)).toEqual(['lane', 'a1', 'later', 'future', 'far'])
    const far = report.gantt.rows.find((row) => row.id === 'far')
    expect(far.bar).toBeNull()
    expect(far.startLabel).toBe('1 Mar 2027')
    expect(far.endLabel).toBe('5 Mar 2027')
    expect(report.projectUtilization[0].projects.map((project) => project.id)).toEqual(['lane'])
  })

  it('nests a child under its parent and rolls the parent dates up to the children', () => {
    const state = plan()
    state.activities.push({
      id: 'child',
      laneId: 'lane',
      parentId: 'a1',
      name: 'Child',
      mode: 'fixed',
      start: '2026-03-02',
      end: '2026-03-20',
      assignments: [],
    })
    const { report, results } = reportFor(state, 2026)
    expect(report.gantt.rows.map((row) => row.id)).toEqual(['lane', 'a1', 'child', 'later'])
    const parent = report.gantt.rows.find((row) => row.id === 'a1')
    const child = report.gantt.rows.find((row) => row.id === 'child')
    expect(parent.depth).toBe(0)
    expect(child.depth).toBe(1)
    expect(parent.start).toBe('2026-03-02')
    expect(parent.end).toBe('2026-03-20')
    expect(parent.start).not.toBe(results.a1.start)
    expect(child.start).toBe(results.child.start)
  })

  it('still describes an empty plan', () => {
    const { report } = reportFor({ pools: [], swimlanes: [], activities: [] }, 2026, 'Empty')
    const html = renderReportHtml(report)

    expect(report.gantt.rows).toEqual([])
    expect(report.poolHistograms).toEqual([])
    expect(report.projectUtilization).toEqual([])
    expect(html).toContain('Gantt')
    expect(html).toContain('No activities.')
    expect(html).toContain('Pool load')
    expect(html).toContain('No pools.')
    expect(html).toContain('Monthly utilization by project')
    expect(html).toContain('working days in the calendar')
    expect(html).not.toContain('business days')
  })
})

describe('renderReportHtml', () => {
  it('escapes names and prints the gantt, the charts, and the month tables', () => {
    const state = plan()
    state.activities.push({
      id: 'span',
      laneId: 'lane',
      name: 'Span',
      mode: 'fixed',
      start: '2025-12-15',
      end: '2027-02-02',
      assignments: [],
    })
    state.pools.push({ id: 'qa', name: 'Empty Pool', color: '#aaaaaa', members: [] })
    const report = reportFor(state, 2026).report
    report.planName = 'A & B'
    const html = renderReportHtml(report)

    expect(html).toContain('A &amp; B')
    expect(html).not.toContain('A & B')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('5 Jan 2026')
    expect(html).toContain('4 Jan 2027')
    expect(html).toContain('15 Dec 2025')
    expect(html).toContain('2 Feb 2027')
    expect(html).toContain('class="clip clip-l"')
    expect(html).toContain('class="clip clip-r"')
    expect(html).toContain('>Jan<')
    expect(html).toContain('<svg')
    expect(html).toContain('#dc2626')
    expect(html).toContain('No allocations in 2026.')
    expect(html).toContain('No project booked this pool in 2026.')
    expect(html).toContain('people')
    expect(html).toContain('window.print()')
    expect(html).toContain('@page { size: A4 landscape')
    expect(html).toMatch(/@media print[\s\S]*\.print\s*\{\s*display:\s*none/)
    expect(html).toContain('2026-11-30 13:05')
  })

  it('escapes the year when it is not a number', () => {
    const report = reportFor(plan(), 2026).report
    report.year = '<year>'
    const html = renderReportHtml(report)

    expect(html).toContain('&lt;year&gt;')
    expect(html).not.toContain('<year>')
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
      report.poolHistograms[0].name = 'Пул'
      report.gantt.rows[1].name = 'Задача'
      const doc = await createReportPdf(report)

      expect(fetchMock).toHaveBeenCalled()
      expect(doc.getNumberOfPages()).toBeGreaterThan(0)
      expect(doc.output('arraybuffer').byteLength).toBeGreaterThan(1000)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
