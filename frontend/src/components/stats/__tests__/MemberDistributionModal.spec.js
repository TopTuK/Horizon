import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../services/api', () => ({
  plansApi: { get: vi.fn(), save: vi.fn(), rename: vi.fn(), list: vi.fn(), create: vi.fn(), remove: vi.fn() },
}))

import { usePlanner } from '../../../stores/planner'
import { MONTHS } from '../../../lib/calendar'
import MemberDistribution from '../MemberDistribution.vue'
import MemberDistributionModal from '../MemberDistributionModal.vue'
import PoolDistribution from '../PoolDistribution.vue'

let wrapper

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

function setup() {
  const pinia = createPinia()
  const planner = usePlanner(pinia)
  const pool = planner.state.pools[0]
  const person = pool.members[0]
  const lane = planner.addSwimlane('Platform')
  const build = planner.addActivity(lane.id, '2026-01-05', 'fixed')
  planner.updateActivity(build.id, { name: 'Build', end: '2026-12-31' })
  planner.addAssignment(build.id, { memberId: person.id, share: 1 })
  const later = planner.addActivity(lane.id, '2026-01-05', 'fixed')
  planner.updateActivity(later.id, { name: 'Later', end: '2026-12-31' })
  return { pinia, planner, pool, person, build, later }
}

describe('member distribution modal', () => {
  it('edits one month, adds an activity, and clears a row', async () => {
    const { pinia, planner, person, build, later } = setup()
    planner.openDistribution(person.id)
    wrapper = mount(MemberDistributionModal, { global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()

    expect(wrapper.get('h2').text()).toBe(person.name)
    const months = () => wrapper.findAll('input[data-month]')
    const field = (name, month) => wrapper.get(`[aria-label="${name} in ${MONTHS[month]}, percent of 1 FTE"]`)
    expect(months()).toHaveLength(12)
    expect(field('Build', 1).element.value).toBe('100')
    expect(wrapper.find('select').text()).toContain('Later')
    expect(wrapper.find('select').text()).not.toContain('Build')

    await field('Build', 1).setValue('50')
    await field('Build', 1).trigger('change')
    await flushPromises()

    expect(field('Build', 1).element.value).toBe('50')
    expect(wrapper.text()).toContain('50% free')
    const february = planner.getActivity(build.id).assignments.find((a) => a.memberId === person.id && a.share === 0.5)
    expect(february.from.startsWith('2026-02')).toBe(true)

    await wrapper.get('select').setValue(later.id)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(months()).toHaveLength(24)
    expect(field('Later', 1).element.value).toBe('0')

    await field('Later', 1).setValue('40')
    await field('Later', 1).trigger('change')
    await flushPromises()
    expect(wrapper.text()).toContain('10% free')

    await wrapper.get('button[title="Clear Later in Feb"]').trigger('click')
    await flushPromises()
    expect(field('Later', 1).element.value).toBe('0')
    expect(planner.getActivity(later.id).assignments.filter((a) => a.memberId === person.id)).toEqual([])
    expect(wrapper.text()).toContain('50% free')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('table').exists()).toBe(false)
    expect(planner.distributionModal.open).toBe(false)
  })

  it('keeps a mid-month end when its percent changes and can add another range', async () => {
    const { pinia, planner, person, build, later } = setup()
    const asg = planner.getActivity(build.id).assignments[0]
    planner.updateAssignment(build.id, asg.id, { to: '2026-02-12' })
    planner.openDistribution(person.id)
    wrapper = mount(MemberDistributionModal, { global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()

    expect(wrapper.text()).toContain('2–12 Feb')
    expect(wrapper.text()).toContain('free 13–27 Feb')
    const piece = wrapper.get('input[data-piece]')
    expect(piece.element.value).toBe('100')
    await piece.setValue('50')
    await piece.trigger('change')
    await flushPromises()

    const updated = planner.getActivity(build.id).assignments.find((a) => a.memberId === person.id)
    expect(updated.share).toBeCloseTo(0.5)
    expect(updated.to).toBe('2026-02-12')
    expect(wrapper.text()).toContain('2–12 Feb')

    const toInput = wrapper.findAll('input[type="date"]').find((input) => input.element.value === '2026-02-12')
    await toInput.setValue('2026-02-20')
    await toInput.trigger('change')
    await flushPromises()
    expect(planner.getActivity(build.id).assignments.find((a) => a.memberId === person.id).to).toBe('2026-02-20')

    const form = wrapper.findAll('form')[1]
    await form.get('select').setValue(later.id)
    const dates = form.findAll('input[type="date"]')
    await dates[0].setValue('2026-03-02')
    await dates[1].setValue('2026-03-13')
    await form.get('input[type="number"]').setValue('50')
    await form.trigger('submit')
    await flushPromises()

    expect(planner.getActivity(later.id).assignments).toEqual([
      expect.objectContaining({ memberId: person.id, share: 0.5, from: '2026-03-02', to: '2026-03-13' }),
    ])
  })

  it('creates an activity from the first of the month through three days before the end', async () => {
    const { pinia, planner, person } = setup()
    planner.openDistribution(person.id)
    wrapper = mount(MemberDistributionModal, { global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()

    const form = wrapper.findAll('form').find((item) => item.text().includes('Create activity'))
    await form.get('[aria-label="New activity name"]').setValue('Fill')
    const month = form.get('[aria-label="Month"]')
    await month.setValue('3')
    await flushPromises()

    expect(form.get('[aria-label="New activity from"]').element.value).toBe('2026-04-01')
    expect(form.get('[aria-label="New activity to"]').element.value).toBe('2026-04-27')
    await form.trigger('submit')
    await flushPromises()

    const created = planner.state.activities.find((act) => act.name === 'Fill')
    expect(created).toMatchObject({ mode: 'fixed', start: '2026-04-01', end: '2026-04-27' })
    expect(created.assignments).toEqual([expect.objectContaining({ memberId: person.id, share: 1, from: null, to: null })])
  })

  it('moves the days after a chosen date onto another activity', async () => {
    const { pinia, planner, person, build, later } = setup()
    planner.openDistribution(person.id)
    wrapper = mount(MemberDistributionModal, { global: { plugins: [pinia] }, attachTo: document.body })
    await flushPromises()

    const split = wrapper.get('[aria-label="Build split date"]')
    await split.setValue('2026-02-12')
    await flushPromises()
    await wrapper.get('[aria-label="Build move days after"]').setValue(later.id)
    await flushPromises()

    expect(planner.getActivity(build.id).assignments.find((a) => a.memberId === person.id).to).toBe('2026-02-11')
    expect(planner.getActivity(later.id).assignments).toEqual([
      expect.objectContaining({ memberId: person.id, share: 1, from: '2026-02-12', to: null }),
    ])
  })

  it('opens from the person card and lists people who have no allocation', async () => {
    const { pinia, planner, pool, person } = setup()
    const card = mount(MemberDistribution, {
      props: { member: person, pool, hidden: new Set() },
      global: { plugins: [pinia], stubs: { Bar: true } },
    })
    await card.get('button').trigger('click')
    expect(planner.distributionModal).toEqual({ open: true, memberId: person.id })
    card.unmount()

    planner.state.activities = []
    const poolCard = mount(PoolDistribution, {
      props: { pool },
      global: { plugins: [pinia], stubs: { Bar: true, MemberDistribution: true } },
    })
    expect(poolCard.text()).toContain(`No allocations in ${planner.year}`)
    expect(poolCard.findAll('member-distribution-stub')).toHaveLength(pool.members.length)
    poolCard.unmount()
  })
})
