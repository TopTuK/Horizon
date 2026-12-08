import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, it } from 'vitest'
import { usePlanner } from '../../../stores/planner'
import GanttChart from '../GanttChart.vue'

let wrapper

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

describe('roadmap gantt', () => {
  it('shows quarter headers, start and end dates, and collapses a child', async () => {
    const pinia = createPinia()
    const planner = usePlanner(pinia)
    planner.year = 2026
    const lane = planner.addSwimlane('Platform')
    const parent = planner.addActivity(lane.id, '2026-01-05', 'fixed')
    planner.updateActivity(parent.id, { name: 'Parent work' })
    planner.resizeActivity(parent.id, 'end', '2026-01-09')
    const child = planner.addChild(parent.id)
    planner.updateActivity(child.id, { name: 'Child work', start: '2026-02-02', end: '2026-02-06' })

    wrapper = mount(GanttChart, { global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()

    expect(wrapper.text()).toContain('Q1 26')
    expect(wrapper.text()).toContain('Q4 26')
    expect(wrapper.text()).toContain('Start')
    expect(wrapper.text()).toContain('End')
    expect(wrapper.text()).toContain('Parent work')
    expect(wrapper.text()).toContain('Child work')
    expect(wrapper.text()).toContain('2 Feb 2026')
    expect(wrapper.text()).toContain('6 Feb 2026')
    expect(wrapper.find('[title="Follows child activities"]').exists()).toBe(true)

    await wrapper.get('[title="Hide child activities"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).not.toContain('Child work')
    expect(wrapper.text()).toContain('Parent work')
    expect(wrapper.text()).toContain('2 Feb 2026')
    expect(wrapper.text()).toContain('6 Feb 2026')
  })
})