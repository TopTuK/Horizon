import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../services/api', () => ({
  plansApi: { get: vi.fn(), save: vi.fn(), rename: vi.fn(), list: vi.fn(), create: vi.fn(), remove: vi.fn() },
}))

import { usePlanner } from '../../../stores/planner'
import ActivityEditor from '../ActivityEditor.vue'

let wrapper

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

describe('activity editor', () => {
  it('shows who is assigned and offers only a 100% quick allocation', async () => {
    const pinia = createPinia()
    const planner = usePlanner(pinia)
    const person = planner.state.pools[0].members[0]
    const lane = planner.addSwimlane('Platform')
    const activity = planner.addActivity(lane.id, '2026-01-05', 'estimate')
    planner.updateActivity(activity.id, { name: 'Study' })
    planner.addAssignment(activity.id, { memberId: person.id, share: 1 })
    planner.editingId = activity.id

    wrapper = mount(ActivityEditor, { global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()

    expect(wrapper.get('input').element.value).toBe('Study')
    expect(wrapper.text()).toContain(person.name)
    expect(wrapper.text()).toContain('until done')
    expect(wrapper.text()).toContain('Quick allocation')
    expect(wrapper.text()).not.toContain('Released people')
    expect(wrapper.text()).not.toContain('Assign person')
    expect(wrapper.text()).not.toContain('Assign until done')
    expect(wrapper.text()).not.toContain('Assign whole range')
    expect(wrapper.findAll('input[type="number"]')).toHaveLength(planner.state.pools.length)
  })

  it('quick-allocates the chosen employee at 100% for the whole activity', async () => {
    const pinia = createPinia()
    const planner = usePlanner(pinia)
    const kept = planner.state.pools[0].members[0]
    const person = planner.state.pools[0].members[1]
    const lane = planner.addSwimlane('Platform')
    const activity = planner.addActivity(lane.id, '2026-01-05', 'estimate')
    planner.addAssignment(activity.id, { memberId: kept.id, share: 1 })
    planner.addAssignment(activity.id, { memberId: person.id, share: 0.5, from: '2026-01-12', to: '2026-01-16' })
    planner.editingId = activity.id

    wrapper = mount(ActivityEditor, { global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()

    const select = wrapper.get('[aria-label="Employee to allocate at 100%"]')
    expect(select.text()).toContain(person.name)
    expect(select.findAll('optgroup').map((group) => group.attributes('label'))).toEqual(['Developer Pool', 'Testing Pool'])
    await select.setValue(person.id)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    const assignments = planner.getActivity(activity.id).assignments
    expect(assignments.filter((a) => a.memberId === person.id)).toEqual([
      expect.objectContaining({ memberId: person.id, share: 1, from: null, to: null }),
    ])
    expect(assignments.filter((a) => a.memberId === kept.id)).toHaveLength(1)
    expect(select.element.value).toBe('')
  })

  it('moves an activity and its children when the project changes', async () => {
    const pinia = createPinia()
    const planner = usePlanner(pinia)
    const source = planner.addSwimlane('Source')
    const dest = planner.addSwimlane('Destination')
    const parent = planner.addActivity(source.id, '2026-01-05', 'fixed')
    const child = planner.addChild(parent.id)
    planner.editingId = parent.id

    wrapper = mount(ActivityEditor, { global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()

    await wrapper.get('[aria-label="Project"]').setValue(dest.id)
    await flushPromises()

    expect(planner.getActivity(parent.id).laneId).toBe(dest.id)
    expect(planner.getActivity(parent.id).parentId).toBeNull()
    expect(planner.getActivity(child.id).laneId).toBe(dest.id)
    expect(planner.getActivity(child.id).parentId).toBe(parent.id)
  })

  it('shows read-only roadmap dates when the activity has children', async () => {
    const pinia = createPinia()
    const planner = usePlanner(pinia)
    const lane = planner.addSwimlane('Platform')
    const parent = planner.addActivity(lane.id, '2026-01-05', 'fixed')
    planner.resizeActivity(parent.id, 'end', '2026-01-09')
    const child = planner.addChild(parent.id)
    planner.updateActivity(child.id, { start: '2026-02-02', end: '2026-02-06' })
    planner.editingId = parent.id

    wrapper = mount(ActivityEditor, { global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()

    expect(wrapper.find('input[type="date"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Roadmap dates follow child activities.')
    expect(wrapper.text()).toContain('Quick allocation of this activity’s own dates')
    expect(wrapper.text()).toContain('5 Jan 2026 – 9 Jan 2026')
    expect(wrapper.text()).toContain('not the roadmap dates above')
    const dates = wrapper.get('[data-roadmap-dates]').text()
    expect(dates).toContain('2 Feb 2026')
    expect(wrapper.text()).toContain('6 Feb 2026')
  })

  it('shows a range stored past an estimate finish as ending on that finish', async () => {
    const pinia = createPinia()
    const planner = usePlanner(pinia)
    const person = planner.state.pools[0].members[0]
    const lane = planner.addSwimlane('Platform')
    const activity = planner.addActivity(lane.id, '2026-01-05', 'estimate')
    planner.updateActivity(activity.id, { estimate: { dev: 33, test: 0 } })
    const assigned = planner.addAssignment(activity.id, { memberId: person.id, share: 1 })
    planner.updateAssignment(activity.id, assigned.id, { to: '2026-06-30' })
    planner.editingId = activity.id

    wrapper = mount(ActivityEditor, { global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()

    expect(planner.results[activity.id].end).toBe('2026-01-12')
    expect(wrapper.text()).toContain(person.name)
    expect(wrapper.text()).toContain('12 Jan 2026')
    expect(wrapper.text()).not.toContain('30 Jun 2026')
    expect(wrapper.text()).not.toContain('until done')
  })

  it('does not show a reversed range when an assignment starts after the estimate finishes', async () => {
    const pinia = createPinia()
    const planner = usePlanner(pinia)
    const cover = planner.state.pools[0].members[0]
    const person = planner.state.pools[0].members[1]
    const lane = planner.addSwimlane('Platform')
    const activity = planner.addActivity(lane.id, '2026-01-05', 'estimate')
    planner.updateActivity(activity.id, { estimate: { dev: 33, test: 0 } })
    planner.addAssignment(activity.id, { memberId: cover.id, share: 1 })
    planner.addAssignment(activity.id, { memberId: person.id, share: 1, from: '2026-02-02', to: '2026-02-06' })
    planner.editingId = activity.id

    wrapper = mount(ActivityEditor, { global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()

    expect(planner.results[activity.id].end).toBe('2026-01-12')
    expect(planner.getActivity(activity.id).assignments).toHaveLength(2)
    expect(wrapper.text()).toContain('No hours in this range')
    expect(wrapper.text()).not.toContain('2 Feb 2026 – 12 Jan 2026')
  })
})
