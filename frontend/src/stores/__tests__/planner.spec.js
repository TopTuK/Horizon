import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../services/api', () => ({
  plansApi: { get: vi.fn(), save: vi.fn(), rename: vi.fn(), list: vi.fn(), create: vi.fn(), remove: vi.fn() },
}))

vi.mock('../../lib/reportHtml', () => ({
  downloadReportHtml: vi.fn(),
}))

vi.mock('../../lib/reportPdf', () => ({
  downloadReportPdf: vi.fn(),
}))

import { plansApi } from '../../services/api'
import { downloadReportHtml } from '../../lib/reportHtml'
import { downloadReportPdf } from '../../lib/reportPdf'
import { addDays } from '../../lib/calendar'
import { DEFAULT_HOURS, POOL_COLORS, VERSION, defaultState } from '../../lib/planDocument'
import { usePlanner } from '../planner'

const SAVE_DELAY = 800

/** An error shaped like the API client's, which this mock of the client cannot build itself. */
const failure = (status, body = null) => Object.assign(new Error(`failed with ${status}`), { status, body })

function serverPlan(overrides = {}) {
  return {
    id: 'p1',
    name: 'Roadmap',
    revision: 3,
    updated_at: '2026-11-01T10:00:00Z',
    data: defaultState(),
    ...overrides,
  }
}

/** Lets microtasks (Vue's watcher, the save loop) run without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0)

let planner

beforeEach(() => {
  setActivePinia(createPinia())
  vi.useFakeTimers()
  vi.mocked(plansApi.get).mockReset().mockResolvedValue(serverPlan())
  vi.mocked(plansApi.save).mockReset().mockResolvedValue(serverPlan({ revision: 4 }))
  vi.mocked(plansApi.rename).mockReset().mockResolvedValue(serverPlan({ name: 'Renamed' }))
  planner = usePlanner()
  vi.mocked(downloadReportHtml).mockClear()
  vi.mocked(downloadReportPdf).mockClear()
})

afterEach(() => {
  planner.close()
  vi.useRealTimers()
})

describe('opening a plan', () => {
  it('loads the document and its revision', async () => {
    await planner.openPlan('p1')

    expect(plansApi.get).toHaveBeenCalledWith('p1')
    expect(planner.loadStatus).toBe('ready')
    expect(planner.plan).toMatchObject({ id: 'p1', name: 'Roadmap', revision: 3 })
    expect(planner.state.activities).toEqual([])
    expect(planner.saveStatus).toBe('idle')
  })

  it('sends nothing for a plan that was only opened', async () => {
    await planner.openPlan('p1')
    await vi.advanceTimersByTimeAsync(60000)

    expect(plansApi.save).not.toHaveBeenCalled()
  })

  it('reports a missing plan', async () => {
    vi.mocked(plansApi.get).mockRejectedValue(failure(404))

    await planner.openPlan('gone')

    expect(planner.loadStatus).toBe('missing')
    expect(planner.plan).toBeNull()
  })

  it('upgrades an older plan and saves the current version', async () => {
    vi.mocked(plansApi.get).mockResolvedValue(
      serverPlan({
        data: {
          ...defaultState(),
          version: 4,
          activities: [{ id: 'a1', laneId: 'l1', name: 'Old', start: '2026-01-05', mode: 'fixed' }],
        },
      }),
    )

    await planner.openPlan('p1')
    expect(planner.loadStatus).toBe('ready')
    expect(planner.state.version).toBe(VERSION)
    expect(planner.state.activities[0].parentId).toBeNull()

    await vi.advanceTimersByTimeAsync(SAVE_DELAY)

    expect(plansApi.save).toHaveBeenCalledTimes(1)
    expect(vi.mocked(plansApi.save).mock.calls[0][1].version).toBe(VERSION)
    expect(vi.mocked(plansApi.save).mock.calls[0][1].activities[0].parentId).toBeNull()
  })

  it('gives a plan from before milestones an empty list, and saves it upgraded', async () => {
    const { milestones, ...older } = defaultState()
    vi.mocked(plansApi.get).mockResolvedValue(serverPlan({ data: { ...older, version: 5 } }))

    await planner.openPlan('p1')
    expect(planner.state.milestones).toEqual([])
    await vi.advanceTimersByTimeAsync(SAVE_DELAY)

    expect(plansApi.save).toHaveBeenCalledTimes(1)
    expect(vi.mocked(plansApi.save).mock.calls[0][1]).toMatchObject({ version: VERSION, milestones: [] })
  })

  it('refuses a document older than version 4, and never saves over it', async () => {
    vi.mocked(plansApi.get).mockResolvedValue(serverPlan({ data: { ...defaultState(), version: 3 } }))

    await planner.openPlan('p1')
    await vi.advanceTimersByTimeAsync(60000)

    expect(planner.loadStatus).toBe('unsupported')
    expect(plansApi.save).not.toHaveBeenCalled()
  })

  it('refuses a document of a version the editor cannot open, and never saves over it', async () => {
    vi.mocked(plansApi.get).mockResolvedValue(serverPlan({ data: { ...defaultState(), version: VERSION + 1 } }))

    await planner.openPlan('p1')
    planner.state.pools[0].name = 'Renamed'
    await vi.advanceTimersByTimeAsync(60000)

    expect(planner.loadStatus).toBe('unsupported')
    expect(planner.plan).toBeNull()
    expect(plansApi.save).not.toHaveBeenCalled()
  })

  it('keeps the plan that was asked for last', async () => {
    vi.mocked(plansApi.get).mockImplementation((id) => new Promise((resolve) => setTimeout(() => resolve(serverPlan({ id })), id === 'a' ? 20 : 5)))

    const first = planner.openPlan('a')
    const second = planner.openPlan('b')
    await vi.advanceTimersByTimeAsync(30)
    await Promise.all([first, second])

    expect(planner.plan.id).toBe('b')
  })
})

describe('saving', () => {
  beforeEach(async () => {
    await planner.openPlan('p1')
  })

  it('sends the document shortly after an edit and records the new revision', async () => {
    planner.addSwimlane('KNIS')
    await settle()

    expect(planner.saveStatus).toBe('saving')
    expect(planner.hasUnsavedChanges()).toBe(true)
    expect(plansApi.save).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(SAVE_DELAY)

    expect(plansApi.save).toHaveBeenCalledTimes(1)
    const [id, data, revision] = vi.mocked(plansApi.save).mock.calls[0]
    expect(id).toBe('p1')
    expect(revision).toBe(3)
    expect(data.swimlanes.map((lane) => lane.name)).toEqual(['KNIS'])
    expect(data.version).toBe(VERSION)
    expect(planner.plan.revision).toBe(4)
    expect(planner.saveStatus).toBe('saved')
    expect(planner.hasUnsavedChanges()).toBe(false)
  })

  it('sends a burst of edits as one request', async () => {
    planner.addSwimlane('A')
    await vi.advanceTimersByTimeAsync(500)
    planner.addSwimlane('B')
    await vi.advanceTimersByTimeAsync(300)
    expect(plansApi.save).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(SAVE_DELAY)

    expect(plansApi.save).toHaveBeenCalledTimes(1)
    expect(planner.state.swimlanes).toHaveLength(2)
  })

  it('sends the document as it was when the request started, then what changed meanwhile', async () => {
    let finishFirst
    vi.mocked(plansApi.save).mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)))

    planner.addSwimlane('A')
    await vi.advanceTimersByTimeAsync(SAVE_DELAY)
    const firstPayload = vi.mocked(plansApi.save).mock.calls[0][1]

    planner.addSwimlane('B')
    expect(firstPayload.swimlanes).toHaveLength(1)
    expect(planner.saveStatus).toBe('saving')

    finishFirst(serverPlan({ revision: 4 }))
    await settle()

    expect(plansApi.save).toHaveBeenCalledTimes(2)
    const [, secondPayload, secondRevision] = vi.mocked(plansApi.save).mock.calls[1]
    expect(secondPayload.swimlanes.map((lane) => lane.name)).toEqual(['A', 'B'])
    expect(secondRevision).toBe(4)
    expect(planner.saveStatus).toBe('saved')
  })

  it('flushing saves at once, even right after an edit, and resolves once that request has settled', async () => {
    let finish
    vi.mocked(plansApi.save).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))

    planner.addSwimlane('KNIS')
    let done = false
    const flushed = planner.flushSave().then(() => (done = true))
    await settle()

    expect(plansApi.save).toHaveBeenCalledTimes(1)
    expect(done).toBe(false)

    finish(serverPlan({ revision: 4 }))
    await flushed

    expect(planner.plan.revision).toBe(4)
    expect(planner.hasUnsavedChanges()).toBe(false)
  })

  it('replaces and imports also reach the server', async () => {
    const exported = defaultState()
    exported.activities.push({ id: 'a9', name: 'Imported' })
    await planner.importJson({ text: async () => JSON.stringify(exported) })
    await vi.advanceTimersByTimeAsync(SAVE_DELAY)

    expect(planner.state.activities[0].id).toBe('a9')
    expect(plansApi.save).toHaveBeenCalledTimes(1)
  })

  it('imports a version 4 file as version 5', async () => {
    const exported = { ...defaultState(), version: 4, activities: [{ id: 'a9', name: 'Old', laneId: 'l1' }] }
    await planner.importJson({ text: async () => JSON.stringify(exported) })

    expect(planner.state.version).toBe(VERSION)
    expect(planner.state.activities[0]).toMatchObject({ id: 'a9', parentId: null })
  })
})

describe('a save that conflicts with changes made elsewhere', () => {
  beforeEach(async () => {
    await planner.openPlan('p1')
    vi.mocked(plansApi.save).mockRejectedValue(failure(409, { current_revision: 7 }))
  })

  it('stops saving and asks, instead of overwriting', async () => {
    planner.addSwimlane('KNIS')
    await vi.advanceTimersByTimeAsync(60000)

    expect(plansApi.save).toHaveBeenCalledTimes(1)
    expect(planner.saveStatus).toBe('conflict')
    expect(planner.serverRevision).toBe(7)
    expect(planner.hasUnsavedChanges()).toBe(true)
    expect(planner.state.swimlanes).toHaveLength(1)
  })

  it('"keep my changes" saves over the newer revision', async () => {
    planner.addSwimlane('KNIS')
    await vi.advanceTimersByTimeAsync(SAVE_DELAY)
    vi.mocked(plansApi.save).mockResolvedValue(serverPlan({ revision: 8 }))

    await planner.keepMyChanges()

    expect(plansApi.save).toHaveBeenCalledTimes(2)
    expect(vi.mocked(plansApi.save).mock.calls[1][2]).toBe(7)
    expect(planner.saveStatus).toBe('saved')
    expect(planner.plan.revision).toBe(8)
  })

  it('"reload from server" drops the edits made here', async () => {
    planner.addSwimlane('KNIS')
    await vi.advanceTimersByTimeAsync(SAVE_DELAY)
    vi.mocked(plansApi.get).mockResolvedValue(serverPlan({ revision: 7, name: 'Changed elsewhere' }))

    await planner.reloadFromServer()

    expect(plansApi.get).toHaveBeenCalledTimes(2)
    expect(planner.state.swimlanes).toEqual([])
    expect(planner.plan).toMatchObject({ name: 'Changed elsewhere', revision: 7 })
    expect(planner.saveStatus).toBe('idle')
  })
})

describe('a save that fails', () => {
  beforeEach(async () => {
    await planner.openPlan('p1')
  })

  it('is tried again after growing pauses', async () => {
    vi.mocked(plansApi.save).mockRejectedValue(failure(500))

    planner.addSwimlane('KNIS')
    await vi.advanceTimersByTimeAsync(SAVE_DELAY)
    expect(plansApi.save).toHaveBeenCalledTimes(1)
    expect(planner.saveStatus).toBe('error')

    await vi.advanceTimersByTimeAsync(1000)
    expect(plansApi.save).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(1000)
    expect(plansApi.save).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(plansApi.save).toHaveBeenCalledTimes(3)
  })

  it('recovers by itself once the server answers again', async () => {
    vi.mocked(plansApi.save).mockRejectedValueOnce(failure(0)).mockResolvedValueOnce(serverPlan({ revision: 4 }))

    planner.addSwimlane('KNIS')
    await vi.advanceTimersByTimeAsync(SAVE_DELAY + 1000)

    expect(planner.saveStatus).toBe('saved')
    expect(planner.plan.revision).toBe(4)
  })

  it('"retry now" does not wait for the usual pause', async () => {
    vi.mocked(plansApi.save).mockRejectedValueOnce(failure(500)).mockResolvedValueOnce(serverPlan({ revision: 4 }))

    planner.addSwimlane('KNIS')
    await vi.advanceTimersByTimeAsync(SAVE_DELAY)
    expect(plansApi.save).toHaveBeenCalledTimes(1)

    await planner.retrySave()

    expect(plansApi.save).toHaveBeenCalledTimes(2)
    expect(planner.saveStatus).toBe('saved')
  })

  it('is not retried while signed out: that needs the person', async () => {
    vi.mocked(plansApi.save).mockRejectedValue(failure(401))

    planner.addSwimlane('KNIS')
    await vi.advanceTimersByTimeAsync(60000)

    expect(plansApi.save).toHaveBeenCalledTimes(1)
    expect(planner.saveStatus).toBe('error')
    expect(planner.hasUnsavedChanges()).toBe(true)
  })
})

describe('renaming', () => {
  it('trims the name and shows it in the header', async () => {
    await planner.openPlan('p1')

    await planner.rename('  Roadmap 2027  ')

    expect(plansApi.rename).toHaveBeenCalledWith('p1', 'Roadmap 2027')
    expect(planner.plan.name).toBe('Renamed')
  })

  it('does nothing for the name the plan already has', async () => {
    await planner.openPlan('p1')

    await planner.rename(' Roadmap ')
    await planner.rename('   ')

    expect(plansApi.rename).not.toHaveBeenCalled()
  })
})

describe('reports', () => {
  it('does not download while the plan is still loading', async () => {
    let resolveGet = () => {}
    vi.mocked(plansApi.get).mockReturnValue(new Promise((resolve) => (resolveGet = resolve)))
    const opening = planner.openPlan('p1')
    await settle()

    expect(planner.loadStatus).toBe('loading')
    await planner.downloadReport('html')
    await planner.downloadReport('pdf')

    expect(downloadReportHtml).not.toHaveBeenCalled()
    expect(downloadReportPdf).not.toHaveBeenCalled()

    resolveGet(serverPlan())
    await opening
  })

  it('downloads the selected year as HTML or PDF once the plan is ready', async () => {
    await planner.openPlan('p1')

    await planner.downloadReport('html')

    expect(downloadReportHtml).toHaveBeenCalledTimes(1)
    expect(downloadReportPdf).not.toHaveBeenCalled()
    const [report, filename] = vi.mocked(downloadReportHtml).mock.calls[0]
    expect(report.planName).toBe('Roadmap')
    expect(report.year).toBe(2026)
    expect(filename).toBe('horizon-roadmap-2026.html')

    await planner.downloadReport('pdf')

    expect(downloadReportPdf).toHaveBeenCalledTimes(1)
    expect(vi.mocked(downloadReportPdf).mock.calls[0][1]).toBe('horizon-roadmap-2026.pdf')
    expect(downloadReportHtml).toHaveBeenCalledTimes(1)
  })
})

describe('activity hierarchy', () => {
  it('adds a child on the same project and deletes the whole subtree', () => {
    const lane = planner.addSwimlane('Platform')
    const parent = planner.addActivity(lane.id, '2026-01-05', 'fixed')
    const child = planner.addChild(parent.id)
    const grandchild = planner.addChild(child.id)

    expect(child.parentId).toBe(parent.id)
    expect(child.laneId).toBe(lane.id)
    expect(grandchild.parentId).toBe(child.id)
    expect(planner.schedules[parent.id].rolledUp).toBe(true)

    planner.removeActivity(parent.id)

    expect(planner.state.activities.map((activity) => activity.id)).toEqual([])
  })

  it('moves an activity and its children onto another project, and refuses a cycle', () => {
    const source = planner.addSwimlane('Source')
    const dest = planner.addSwimlane('Destination')
    const parent = planner.addActivity(source.id, '2026-01-05', 'fixed')
    const child = planner.addChild(parent.id)
    const grandchild = planner.addChild(child.id)
    const other = planner.addActivity(source.id, '2026-02-02', 'fixed')

    expect(planner.setParent(parent.id, child.id)).toBe(false)
    expect(parent.parentId).toBeNull()
    planner.setParent(other.id, parent.id)
    expect(other.parentId).toBe(parent.id)

    planner.moveToProject(child.id, dest.id)

    expect(parent.laneId).toBe(source.id)
    expect(child.laneId).toBe(dest.id)
    expect(child.parentId).toBeNull()
    expect(grandchild.laneId).toBe(dest.id)
    expect(grandchild.parentId).toBe(child.id)
    expect(other.laneId).toBe(source.id)
  })

  it('shifts a parent and its children by the same number of days', () => {
    const lane = planner.addSwimlane('Platform')
    const parent = planner.addActivity(lane.id, '2026-01-05', 'fixed')
    const child = planner.addChild(parent.id)
    expect(parent.start).toBe('2026-01-05')
    expect(child.start).toBe('2026-01-05')

    planner.moveActivity(parent.id, addDays(parent.start, 7))

    expect(parent.start).toBe('2026-01-12')
    expect(child.start).toBe('2026-01-12')
  })

  it('rolls a parent up to the earliest child start and the latest child end', () => {
    const lane = planner.addSwimlane('Platform')
    const parent = planner.addActivity(lane.id, '2026-01-05', 'fixed')
    planner.resizeActivity(parent.id, 'end', '2026-01-09')
    const child = planner.addChild(parent.id)
    planner.updateActivity(child.id, { start: '2026-03-02', end: '2026-03-20' })
    const later = planner.addChild(parent.id)
    planner.updateActivity(later.id, { start: '2026-02-02', end: '2026-02-06' })

    expect(planner.schedules[parent.id]).toMatchObject({ start: '2026-02-02', end: '2026-03-20', rolledUp: true })
    expect(planner.schedules[child.id].rolledUp).toBe(false)
    planner.resizeActivity(parent.id, 'end', '2026-06-30')
    expect(parent.end).toBe('2026-01-09')
  })
})

describe('pools', () => {
  it('adds a pool with one member of its own role', () => {
    const pool = planner.addPool('Design Pool')

    expect(pool).toMatchObject({ name: 'Design Pool', role: 'Design', color: POOL_COLORS[2] })
    expect(pool.members).toHaveLength(1)
    expect(pool.members[0]).toMatchObject({ name: 'Design 1', hoursPerDay: DEFAULT_HOURS, absences: [] })
  })
})

describe('milestones', () => {
  beforeEach(async () => {
    await planner.openPlan('p1')
  })

  /** 12 January – 31 March is 57 working days of the default calendar. */
  const quarter = (overrides = {}) => planner.addMilestone({ name: 'Q1 release', start: '2026-01-12', end: '2026-03-31', ...overrides })

  it('numbers a new milestone, keeps its end on or after its start, and opens it in the editor', () => {
    const first = quarter({ name: '  Q1 release ' })
    expect(first).toMatchObject({ name: 'Q1 release', start: '2026-01-12', end: '2026-03-31', activities: [] })
    expect(planner.editingMilestone).toMatchObject({ id: first.id })

    const second = quarter({ name: '', start: '2026-04-10', end: '2026-04-01' })
    expect(second).toMatchObject({ name: 'Milestone 2', start: '2026-04-10', end: '2026-04-10' })
    expect(planner.addMilestone({ name: 'No date', start: null })).toBeNull()
    expect(planner.state.milestones).toHaveLength(2)
  })

  it('offers a milestone the hours of its window and deducts its activities, pool by pool', () => {
    const m = quarter()
    const build = planner.addMilestoneActivity(m.id, 'Build')
    planner.setMilestoneEstimate(m.id, build.id, 'dev', 800)
    planner.setMilestoneEstimate(m.id, build.id, 'test', 300)
    planner.updateMilestoneActivity(m.id, build.id, { name: ' Build and test ' })

    // 57 working days of 8 developers and 4 testers at 6 h each.
    expect(planner.milestoneRows[0]).toMatchObject({
      order: 1,
      workingDays: 57,
      capacity: { dev: 2736, test: 1368 },
      planned: { dev: 800, test: 300 },
      balance: { dev: 1936, test: 1068 },
      over: false,
    })
    expect(planner.milestoneRows[0].activities[0]).toMatchObject({ name: 'Build and test', estimate: { dev: 800, test: 300 } })

    // The pool starts the year with 12,528 h, as Statistics shows, and has 800 h less after the milestone.
    expect(planner.milestonePools[0]).toMatchObject({ available: 12528, planned: 800, left: 11728, after: { 1: 11728 } })
  })

  it('takes along the date that was not moved when a change would end the milestone before it starts', () => {
    const m = quarter()
    planner.updateMilestone(m.id, { start: '2026-04-10' })
    expect(m).toMatchObject({ start: '2026-04-10', end: '2026-04-10' })

    planner.updateMilestone(m.id, { start: '2026-02-02', end: '2026-04-30' })
    expect(m).toMatchObject({ start: '2026-02-02', end: '2026-04-30' })

    planner.updateMilestone(m.id, { end: '2026-01-05' })
    expect(m).toMatchObject({ start: '2026-01-05', end: '2026-01-05' })

    planner.updateMilestone(m.id, { name: '   ', color: '#fbbf24' })
    expect(m).toMatchObject({ name: 'Untitled milestone', color: '#fbbf24' })
  })

  it('deducts each milestone of the year from the pool, in date order', () => {
    const a = quarter({ name: 'A' })
    const b = quarter({ name: 'B', start: '2026-04-01', end: '2026-06-30' })
    planner.setMilestoneEstimate(b.id, planner.addMilestoneActivity(b.id).id, 'dev', 1000)
    planner.setMilestoneEstimate(a.id, planner.addMilestoneActivity(a.id).id, 'dev', 800)

    const [dev] = planner.milestonePools
    expect(planner.milestoneRows.map((r) => r.name)).toEqual(['A', 'B'])
    expect(dev.after).toEqual({ 1: dev.available - 800, 2: dev.available - 1800 })
  })

  it('clears hours that are not a positive number, and removes what it is asked to remove', () => {
    const m = quarter()
    const act = planner.addMilestoneActivity(m.id)
    expect(act.name).toBe('Activity 1')

    planner.setMilestoneEstimate(m.id, act.id, 'dev', 10)
    expect(act.estimate).toEqual({ dev: 10 })
    planner.setMilestoneEstimate(m.id, act.id, 'dev', 0)
    expect(act.estimate).toEqual({})
    planner.setMilestoneEstimate(m.id, act.id, 'dev', 10)
    planner.setMilestoneEstimate(m.id, act.id, 'dev', 'no')
    expect(act.estimate).toEqual({})

    planner.removeMilestoneActivity(m.id, act.id)
    expect(m.activities).toEqual([])
    planner.removeMilestone(m.id)
    expect(planner.state.milestones).toEqual([])
    expect(planner.editingMilestone).toBeNull()
  })

  it('opens the new-milestone form on a date range', () => {
    planner.openMilestoneDialog('2026-03-16', '2026-03-20')
    expect(planner.milestoneModal).toEqual({ open: true, start: '2026-03-16', end: '2026-03-20' })

    // A single day, also when the second date lies before the first.
    planner.openMilestoneDialog('2026-03-16')
    expect(planner.milestoneModal).toEqual({ open: true, start: '2026-03-16', end: '2026-03-16' })
    planner.openMilestoneDialog('2026-03-16', '2026-03-02')
    expect(planner.milestoneModal).toEqual({ open: true, start: '2026-03-16', end: '2026-03-16' })

    planner.closeMilestoneDialog()
    expect(planner.milestoneModal).toEqual({ open: false, start: null, end: null })
  })

  it('saves a milestone and its activities shortly after the edit', async () => {
    const m = quarter()
    planner.addMilestoneActivity(m.id, 'Build')
    await settle()
    expect(plansApi.save).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(SAVE_DELAY)

    expect(plansApi.save).toHaveBeenCalledTimes(1)
    expect(vi.mocked(plansApi.save).mock.calls[0][1].milestones).toHaveLength(1)
  })

  it('forgets a removed pool in the estimates of milestones', () => {
    const m = quarter()
    const act = planner.addMilestoneActivity(m.id)
    planner.setMilestoneEstimate(m.id, act.id, 'dev', 800)
    planner.setMilestoneEstimate(m.id, act.id, 'test', 300)

    planner.removePool('test')

    expect(act.estimate).toEqual({ dev: 800 })
    expect(planner.milestoneRows[0].planned).toEqual({ dev: 800 })
  })
})
