import { describe, expect, it } from 'vitest'
import { descendantIds, projectRange, roadmapRange, treeRows } from '../hierarchy'

const activities = [
  { id: 'p', laneId: 'l1', parentId: null },
  { id: 'c1', laneId: 'l1', parentId: 'p' },
  { id: 'c2', laneId: 'l1', parentId: 'p' },
  { id: 'g', laneId: 'l1', parentId: 'c1' },
  { id: 'root', laneId: 'l1', parentId: null },
]

const results = {
  p: { start: '2026-01-01', end: '2026-01-05' },
  c1: { start: '2026-02-01', end: '2026-02-10', tailEnd: null },
  c2: { start: '2026-03-01', end: '2026-03-05', tailEnd: '2026-04-01' },
  g: { start: '2026-01-15', end: '2026-01-20', tailEnd: null },
  root: { start: '2026-05-04', end: '2026-05-08', tailEnd: null },
}

describe('roadmapRange', () => {
  it('spans every descendant, using a forecast tail when it runs past the end', () => {
    expect(roadmapRange(activities[0], activities, results)).toEqual({
      start: '2026-01-15',
      end: '2026-04-01',
      rolledUp: true,
    })
  })

  it('spans the bars children display, not an intermediate parent’s stored dates', () => {
    const nested = [
      { id: 'p', parentId: null },
      { id: 'c', parentId: 'p' },
      { id: 'g', parentId: 'c' },
    ]
    const scheduled = {
      p: { start: '2026-01-01', end: '2026-01-04' },
      c: { start: '2026-01-05', end: '2026-01-09' },
      g: { start: '2026-03-02', end: '2026-03-20' },
    }
    expect(roadmapRange(nested[1], nested, scheduled)).toEqual({
      start: '2026-03-02',
      end: '2026-03-20',
      rolledUp: true,
    })
    expect(roadmapRange(nested[0], nested, scheduled)).toEqual({
      start: '2026-03-02',
      end: '2026-03-20',
      rolledUp: true,
    })
  })

  it('keeps an activity’s own dates when it has no children', () => {
    expect(roadmapRange(activities[3], activities, results)).toEqual({
      start: '2026-01-15',
      end: '2026-01-20',
      rolledUp: false,
    })
  })

  it('hides the children of a collapsed activity and still spans the project', () => {
    const open = treeRows(activities)
    expect(open.map((row) => [row.activity.id, row.depth])).toEqual([
      ['p', 0],
      ['c1', 1],
      ['g', 2],
      ['c2', 1],
      ['root', 0],
    ])

    const collapsed = treeRows(activities, (id) => id !== 'p')
    expect(collapsed.map((row) => row.activity.id)).toEqual(['p', 'root'])
    expect(projectRange(activities, results)).toEqual({ start: '2026-01-15', end: '2026-05-08' })
    expect(descendantIds(activities, 'p')).toEqual(['c1', 'g', 'c2'])
  })
})