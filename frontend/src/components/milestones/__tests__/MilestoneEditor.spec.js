import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../services/api', () => ({
  plansApi: { get: vi.fn(), save: vi.fn(), rename: vi.fn(), list: vi.fn(), create: vi.fn(), remove: vi.fn() },
}))

import { usePlanner } from '../../../stores/planner'
import MilestoneEditor from '../MilestoneEditor.vue'

let wrapper

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.restoreAllMocks()
})

/** Opens the editor on a milestone over 12 January – 31 March: 57 working days of the default calendar. */
function openEditor() {
  const pinia = createPinia()
  const planner = usePlanner(pinia)
  const milestone = planner.addMilestone({ name: 'Q1 release', start: '2026-01-12', end: '2026-03-31' })
  wrapper = mount(MilestoneEditor, { global: { plugins: [pinia] }, attachTo: document.body })
  return { planner, milestone }
}

/** Enters a value the way a person leaving a field does: the value changes, then the field is left. */
async function leave(selector, value) {
  const field = wrapper.get(selector)
  field.element.value = value
  await field.trigger('change')
  await flushPromises()
}

const devHours = (name) => `[aria-label="${name}: Developer Pool man-hours"]`
const button = (text) => wrapper.findAll('button').find((b) => b.text().trim() === text)

describe('milestone editor', () => {
  it('shows the hours of the window and what is planned in it, pool by pool', async () => {
    openEditor()
    await flushPromises()

    expect(wrapper.get('input[aria-label="Milestone name"]').element.value).toBe('Q1 release')
    expect(wrapper.text()).toContain('12 Jan 2026 – 31 Mar 2026 · 57 working days')
    // 57 days of 8 developers and 4 testers at 6 h each.
    const dev = wrapper.get('[data-pool="dev"]').text()
    expect(dev).toContain('0 h planned of 2,736 h')
    expect(dev).toContain('2,736 h left in the window')
    expect(wrapper.get('[data-pool="test"]').text()).toContain('1,368 h left in the window')
    expect(wrapper.text()).toContain('Fits in its window')
    expect(wrapper.text()).toContain('No activities yet')
  })

  it('adds an activity whose hours come off the window, pool by pool', async () => {
    const { planner, milestone } = openEditor()
    await flushPromises()

    await wrapper.get('input[aria-label="New activity name"]').setValue('Build')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    await leave(devHours('Build'), '800')
    await leave('[aria-label="Build: Testing Pool man-hours"]', '300')

    expect(milestone.activities).toHaveLength(1)
    expect(milestone.activities[0]).toMatchObject({ name: 'Build', estimate: { dev: 800, test: 300 } })
    expect(planner.milestoneRows[0]).toMatchObject({ planned: { dev: 800, test: 300 }, balance: { dev: 1936, test: 1068 } })
    expect(wrapper.get('[data-pool="dev"]').text()).toContain('800 h planned of 2,736 h')
    expect(wrapper.get('[data-pool="dev"]').text()).toContain('1,936 h left in the window')
  })

  it('turns red when a milestone asks for more than its window offers', async () => {
    openEditor()
    await flushPromises()

    await wrapper.get('input[aria-label="New activity name"]').setValue('Migration')
    await wrapper.get('form').trigger('submit')
    await leave(devHours('Migration'), '3000')

    // 3,000 h asked of a window that offers 2,736 h to developers.
    expect(wrapper.text()).toContain('Over by 264 h')
    expect(wrapper.get('[data-pool="dev"]').text()).toContain('264 h missing from the window')
    expect(wrapper.text()).not.toContain('Fits in its window')
  })

  it('clears the hours of a pool when the field is emptied or set to zero', async () => {
    const { milestone } = openEditor()
    await wrapper.get('input[aria-label="New activity name"]').setValue('Build')
    await wrapper.get('form').trigger('submit')

    await leave(devHours('Build'), '800')
    await leave(devHours('Build'), '0')
    expect(milestone.activities[0].estimate).toEqual({})
  })

  it('renames an activity, and removes it', async () => {
    const { milestone } = openEditor()
    await wrapper.get('input[aria-label="New activity name"]').setValue('Build')
    await wrapper.get('form').trigger('submit')

    await leave('[aria-label="Activity 1 name"]', 'Build and test')
    expect(milestone.activities[0].name).toBe('Build and test')

    await wrapper.get('[title="Remove Build and test"]').trigger('click')
    expect(milestone.activities).toEqual([])
    expect(wrapper.text()).toContain('No activities yet')
  })

  it('takes the other date along when a change would end the milestone before it starts', async () => {
    const { milestone } = openEditor()
    await flushPromises()

    await leave('[aria-label="Start date"]', '2026-04-10')
    expect(milestone).toMatchObject({ start: '2026-04-10', end: '2026-04-10' })
    expect(wrapper.get('[role="status"]').text()).toBe('The end date moved to 10 Apr 2026: a milestone cannot end before it starts.')

    await leave('[aria-label="End date"]', '2026-04-30')
    expect(milestone).toMatchObject({ start: '2026-04-10', end: '2026-04-30' })
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  })

  it('deletes the milestone with its activities once that is confirmed', async () => {
    const { planner, milestone } = openEditor()
    await wrapper.get('input[aria-label="New activity name"]').setValue('Build')
    await wrapper.get('form').trigger('submit')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)

    await button('Delete').trigger('click')
    expect(planner.state.milestones).toHaveLength(1)

    confirm.mockReturnValue(true)
    await button('Delete').trigger('click')
    await flushPromises()

    expect(confirm).toHaveBeenLastCalledWith('Delete "Q1 release" and its 1 activity?')
    expect(planner.state.milestones).toEqual([])
  })
})
