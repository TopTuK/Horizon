import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../services/api', () => ({
  plansApi: { get: vi.fn(), save: vi.fn(), rename: vi.fn(), list: vi.fn(), create: vi.fn(), remove: vi.fn() },
}))

import { usePlanner } from '../../../stores/planner'
import MilestoneCalendar from '../MilestoneCalendar.vue'

let wrapper

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

function mountCalendar() {
  const pinia = createPinia()
  const planner = usePlanner(pinia)
  planner.year = 2026
  wrapper = mount(MilestoneCalendar, { global: { plugins: [pinia] }, attachTo: document.body })
  return { planner, wrapper }
}

const day = (iso) => wrapper.get(`[data-date="${iso}"]`)

/** Presses a day and releases the pointer, as a click on it. */
async function press(iso) {
  await day(iso).trigger('pointerdown')
  window.dispatchEvent(new Event('pointerup'))
  await flushPromises()
}

describe('milestone calendar', () => {
  it('shows a year of months with the hours each pool can deliver in them', async () => {
    const { planner } = mountCalendar()
    await flushPromises()

    expect(wrapper.text()).toContain('Milestones in 2026')
    expect(wrapper.findAll('[data-date]')).toHaveLength(365)
    // January has 22 working days: 8 developers and 4 testers at 6 h each.
    const january = (text) => wrapper.find(`[title="${text} from Jan 2026, after leave"]`).exists()
    expect(january('Developer Pool: 1,056 h')).toBe(true)
    expect(january('Testing Pool: 528 h')).toBe(true)

    // A developer away for a week takes 5 × 6 h out of January, and out of each day of that week.
    planner.addAbsence(planner.state.pools[0].members[0].id, { kind: 'vacation', from: '2026-01-05', to: '2026-01-09' })
    await flushPromises()

    expect(january('Developer Pool: 1,026 h')).toBe(true)
    expect(january('Testing Pool: 528 h')).toBe(true)
    expect(day('2026-01-05').attributes('title')).toContain('42 h Developer Pool')
    expect(day('2026-01-05').attributes('title')).toContain('24 h Testing Pool')
  })

  it('keeps the look of the working calendar', async () => {
    const { planner } = mountCalendar()
    planner.setDayWorking(2026, 0, 8, false)
    planner.setDayWorking(2026, 0, 10, true)
    await flushPromises()

    expect(day('2026-01-08').attributes('title')).toContain('day off')
    expect(day('2026-01-08').classes()).toContain('line-through')
    expect(day('2026-01-10').attributes('title')).toContain('48 h Developer Pool')
  })

  it('shows each milestone on every day it covers, in its colour', async () => {
    const { planner } = mountCalendar()
    planner.addMilestone({ name: 'Q1 release', start: '2026-01-12', end: '2026-03-31' })
    planner.addMilestone({ name: 'Beta', start: '2026-03-16', end: '2026-03-20' })
    await flushPromises()

    expect(day('2026-01-12').findAll('[data-milestone-id]')).toHaveLength(1)
    expect(day('2026-02-13').findAll('[data-milestone-id]')).toHaveLength(1)
    expect(day('2026-03-31').findAll('[data-milestone-id]')).toHaveLength(1)
    expect(day('2026-04-01').find('[data-milestone-id]').exists()).toBe(false)
    expect(day('2026-03-18').findAll('[data-milestone-id]')).toHaveLength(2)

    const title = day('2026-03-18').attributes('title')
    expect(title).toContain('Q1 release: 12 Jan 2026 – 31 Mar 2026')
    expect(title).toContain('Beta: 16 Mar 2026 – 20 Mar 2026')
    expect(day('2026-03-18').find('[data-milestone-id]').attributes('data-milestone-id')).toBe(planner.state.milestones[0].id)
  })

  it('counts milestones beyond three on one day, and leaves out those of other years', async () => {
    const { planner } = mountCalendar()
    for (let i = 0; i < 4; i++) planner.addMilestone({ name: `M${i}`, start: '2026-05-04', end: '2026-05-08' })
    planner.addMilestone({ name: 'Next year', start: '2027-01-12', end: '2027-03-31' })
    await flushPromises()

    expect(day('2026-05-05').findAll('[data-milestone-id]')).toHaveLength(3)
    expect(day('2026-05-05').text()).toContain('+1')
    expect(wrapper.text()).toContain('1 milestone lies outside 2026')
  })

  it('opens the new-milestone form on the day that was pressed', async () => {
    const { planner } = mountCalendar()
    await flushPromises()

    await press('2026-03-18')

    expect(planner.milestoneModal).toEqual({ open: true, start: '2026-03-18', end: '2026-03-18' })
  })

  it('opens the form on the range that was dragged across, in either direction', async () => {
    const { planner } = mountCalendar()
    await flushPromises()

    await day('2026-03-20').trigger('pointerdown')
    await day('2026-03-25').trigger('pointerenter')

    // The days of the range stand out while it is being chosen, in the ring colour Tailwind builds for them.
    expect(day('2026-03-23').classes()).toEqual(expect.arrayContaining(['ring-1', 'ring-indigo-300']))
    expect(day('2026-03-19').classes()).not.toContain('ring-1')
    expect(day('2026-03-19').classes()).toContain('hover:brightness-110')

    window.dispatchEvent(new Event('pointerup'))
    await flushPromises()

    expect(planner.milestoneModal).toEqual({ open: true, start: '2026-03-20', end: '2026-03-25' })

    planner.closeMilestoneDialog()
    await day('2026-04-10').trigger('pointerdown')
    await day('2026-04-06').trigger('pointerenter')
    window.dispatchEvent(new Event('pointerup'))
    await flushPromises()

    expect(planner.milestoneModal).toEqual({ open: true, start: '2026-04-06', end: '2026-04-10' })
    expect(day('2026-03-23').classes()).not.toContain('ring-1')
  })

  it('opens the milestone itself when one of its strips is pressed', async () => {
    const { planner } = mountCalendar()
    const m = planner.addMilestone({ name: 'Q1 release', start: '2026-01-12', end: '2026-03-31' })
    planner.milestoneEditingId = null
    await flushPromises()

    await day('2026-02-13').get('[data-milestone-id]').trigger('pointerdown')
    window.dispatchEvent(new Event('pointerup'))
    await flushPromises()

    expect(planner.milestoneEditingId).toBe(m.id)
    expect(planner.milestoneModal.open).toBe(false)
  })

  it('starts a milestone from the button on today, or on the first working day of another year', async () => {
    const { planner } = mountCalendar()
    await flushPromises()

    await wrapper.get('[data-testid="add-milestone"]').trigger('click')
    expect(planner.milestoneModal.open).toBe(true)

    planner.closeMilestoneDialog()
    planner.year = 2030
    await flushPromises()

    await wrapper.get('[data-testid="add-milestone"]').trigger('click')
    expect(planner.milestoneModal).toEqual({ open: true, start: '2030-01-01', end: '2030-01-01' })
  })
})
