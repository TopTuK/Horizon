import { beforeEach, describe, expect, it } from 'vitest'
import {
  BROWSER_PLAN_KEY,
  VERSION,
  defaultState,
  discardBrowserPlan,
  hasWork,
  migrateDocument,
  normalizeDocument,
  readBrowserPlan,
} from '../planDocument'

function stored(plan) {
  localStorage.setItem(BROWSER_PLAN_KEY, typeof plan === 'string' ? plan : JSON.stringify(plan))
}

describe('planDocument', () => {
  beforeEach(() => localStorage.clear())

  it('fills in defaults and gives every activity its assignments array', () => {
    const document = normalizeDocument({
      version: VERSION,
      businessDays: 180,
      pools: [],
      swimlanes: [],
      activities: [{ id: 'a1' }],
    })

    expect(document.businessDays).toBeUndefined()
    expect(document.dayOverrides).toEqual({})
    expect(document.activities).toEqual([{ id: 'a1', assignments: [], parentId: null }])
    expect(normalizeDocument({ activities: [{ id: 'a1', assignments: [{ id: 'x' }] }] }).activities).toEqual([
      { id: 'a1', assignments: [{ id: 'x' }], parentId: null },
    ])
  })

  it('keeps a parent on the same project and drops one that cannot be', () => {
    const document = normalizeDocument({
      version: VERSION,
      pools: [],
      swimlanes: [],
      activities: [
        { id: 'parent', laneId: 'l1', parentId: null },
        { id: 'child', laneId: 'l1', parentId: 'parent' },
        { id: 'missing', laneId: 'l1', parentId: 'gone' },
        { id: 'self', laneId: 'l1', parentId: 'self' },
        { id: 'other', laneId: 'l1', parentId: 'away' },
        { id: 'away', laneId: 'l2', parentId: null },
        { id: 'x', laneId: 'l1', parentId: 'loop-a' },
        { id: 'loop-a', laneId: 'l1', parentId: 'loop-b' },
        { id: 'loop-b', laneId: 'l1', parentId: 'loop-a' },
      ],
    })
    const parentId = Object.fromEntries(document.activities.map((activity) => [activity.id, activity.parentId]))
    expect(parentId.child).toBe('parent')
    expect(parentId.missing).toBeNull()
    expect(parentId.self).toBeNull()
    expect(parentId.other).toBeNull()
    expect(parentId.x).toBe('loop-a')
    expect(parentId['loop-a'] === 'loop-b' && parentId['loop-b'] === 'loop-a').toBe(false)
  })

  it('a new plan holds no work, and any entered change does', () => {
    expect(hasWork(defaultState())).toBe(false)

    const renamed = defaultState()
    renamed.pools[0].members[0].name = 'Yuliya'
    expect(hasWork(renamed)).toBe(true)

    const holiday = defaultState()
    holiday.dayOverrides['2027-01-01'] = false
    expect(hasWork(holiday)).toBe(true)

    expect(hasWork({ ...defaultState(), businessDays: 200 })).toBe(false)
    expect(hasWork({ ...defaultState(), swimlanes: [{ id: 'l1', name: 'KNIS' }] })).toBe(true)

    const away = defaultState()
    away.pools[0].members[0].absences = [{ id: 'a', kind: 'vacation', from: '2026-01-05', to: '2026-01-09' }]
    expect(hasWork(away)).toBe(true)

    expect(hasWork({ ...defaultState(), milestones: [{ id: 'm1', name: 'Release' }] })).toBe(true)
  })

  it('gives every member an absences list', () => {
    expect(defaultState().pools[0].members[0].absences).toEqual([])

    const missing = normalizeDocument({
      version: VERSION,
      pools: [{ id: 'dev', members: [{ id: 'm1', name: 'A', hoursPerDay: 6 }] }],
      swimlanes: [],
      activities: [],
    })
    expect(missing.pools[0].members[0].absences).toEqual([])

    const corrupt = normalizeDocument({
      pools: [{ id: 'dev', members: [{ id: 'm1', absences: 'no' }] }],
    })
    expect(corrupt.pools[0].members[0].absences).toEqual([])

    const kept = [{ id: 'a', kind: 'vacation', from: '2026-01-05', to: '2026-01-09' }]
    const document = normalizeDocument({
      pools: [{ id: 'dev', members: [{ id: 'm1', absences: kept }] }],
    })
    expect(document.pools[0].members[0].absences).toEqual(kept)
  })

  it('offers the browser plan only when it holds work the editor could open', () => {
    expect(readBrowserPlan()).toBeNull()

    stored(defaultState())
    expect(readBrowserPlan()).toBeNull()

    stored('{not json')
    expect(readBrowserPlan()).toBeNull()

    stored({ version: 3, pools: [], swimlanes: [], activities: [] })
    expect(readBrowserPlan()).toBeNull()

    stored({
      version: 4,
      pools: [],
      swimlanes: [{ id: 'l1', name: 'KNIS' }],
      activities: [{ id: 'a1', name: 'Integration', laneId: 'l1' }],
    })
    expect(readBrowserPlan()).toMatchObject({
      version: VERSION,
      activities: [{ id: 'a1', name: 'Integration', laneId: 'l1', parentId: null }],
    })
    expect(migrateDocument({ version: VERSION, activities: [{ id: 'a1' }] }).activities).toEqual([{ id: 'a1' }])

    stored({ pools: 'no' })
    expect(readBrowserPlan()).toBeNull()

    const work = defaultState()
    work.activities.push({ id: 'a1', name: 'Integration' })
    stored(work)
    expect(readBrowserPlan()).toEqual(work)
  })

  it('brings an older document to the current version and leaves a current one as it was stored', () => {
    expect(migrateDocument({ version: 4, activities: [{ id: 'a1' }] })).toMatchObject({
      version: VERSION,
      activities: [{ id: 'a1', parentId: null }],
    })
    expect(migrateDocument({ version: 5, activities: [{ id: 'a1' }] }).version).toBe(VERSION)
    expect(migrateDocument({ version: VERSION, activities: [{ id: 'a1' }] })).toEqual({
      version: VERSION,
      activities: [{ id: 'a1' }],
    })
  })

  it('still offers a plan from before milestones existed', () => {
    const { milestones, ...older } = defaultState()
    older.version = 5
    older.activities.push({ id: 'a1', name: 'Integration' })
    stored(older)

    expect(hasWork(older)).toBe(true)
    expect(readBrowserPlan()).toMatchObject({ version: VERSION, activities: [{ id: 'a1' }] })
  })

  it('gives a document without milestones an empty list, and every milestone its activities', () => {
    expect(defaultState().milestones).toEqual([])
    expect(normalizeDocument({ version: 5, pools: [], swimlanes: [], activities: [] }).milestones).toEqual([])

    const missing = normalizeDocument({ milestones: 'none' })
    expect(missing.milestones).toEqual([])

    const kept = [{ id: 'x', name: 'Build', estimate: { dev: 80 } }]
    const document = normalizeDocument({ milestones: [{ id: 'm1' }, { id: 'm2', activities: 'no' }, { id: 'm3', activities: [...kept, { id: 'y' }, 'junk', null] }] })
    expect(document.milestones).toEqual([
      { id: 'm1', activities: [] },
      { id: 'm2', activities: [] },
      { id: 'm3', activities: [...kept, { id: 'y', estimate: {} }] },
    ])
  })

  it('forgets the browser plan once it is saved elsewhere', () => {
    const work = defaultState()
    work.activities.push({ id: 'a1' })
    stored(work)

    discardBrowserPlan()

    expect(readBrowserPlan()).toBeNull()
  })
})
