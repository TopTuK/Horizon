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
  it('shows who is assigned and does not offer a way to change it', async () => {
    const pinia = createPinia()
    const planner = usePlanner(pinia)
    const person = planner.state.pools[0].members[0]
    const lane = planner.addSwimlane('Platform')
    const activity = planner.addActivity(lane.id, '2026-01-05', 'estimate')
    planner.updateActivity(activity.id, { name: 'Study' })
    planner.editingId = activity.id

    wrapper = mount(ActivityEditor, { global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()

    expect(wrapper.get('input').element.value).toBe('Study')
    expect(wrapper.text()).toContain(person.name)
    expect(wrapper.text()).toContain('until done')
    expect(wrapper.text()).not.toContain('Quick allocation')
    expect(wrapper.text()).not.toContain('Released people')
    expect(wrapper.text()).not.toContain('Assign person')
    expect(wrapper.text()).not.toContain('Assign until done')
    expect(wrapper.text()).not.toContain('Assign whole range')
    expect(wrapper.findAll('input[type="number"]')).toHaveLength(planner.state.pools.length)
  })
})
