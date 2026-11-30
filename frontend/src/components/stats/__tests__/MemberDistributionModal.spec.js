import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../services/api', () => ({
  plansApi: { get: vi.fn(), save: vi.fn(), rename: vi.fn(), list: vi.fn(), create: vi.fn(), remove: vi.fn() },
}))

import { usePlanner } from '../../../stores/planner'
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
    const inputs = () => wrapper.findAll('input[type="number"]')
    expect(inputs()).toHaveLength(12)
    expect(inputs()[1].element.value).toBe('100')
    expect(wrapper.find('select').text()).toContain('Later')
    expect(wrapper.find('select').text()).not.toContain('Build')

    await inputs()[1].setValue('50')
    await inputs()[1].trigger('change')
    await flushPromises()

    expect(inputs()[1].element.value).toBe('50')
    expect(wrapper.text()).toContain('50% free')
    const february = planner.getActivity(build.id).assignments.find((a) => a.memberId === person.id && a.share === 0.5)
    expect(february.from.startsWith('2026-02')).toBe(true)

    await wrapper.get('select').setValue(later.id)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(inputs()).toHaveLength(24)
    expect(inputs()[13].element.value).toBe('0')

    await inputs()[13].setValue('40')
    await inputs()[13].trigger('change')
    await flushPromises()
    expect(wrapper.text()).toContain('10% free')

    await wrapper.get('button[title^="Clear Later"]').trigger('click')
    await flushPromises()
    expect(inputs()).toHaveLength(12)
    expect(planner.getActivity(later.id).assignments.filter((a) => a.memberId === person.id)).toEqual([])
    expect(wrapper.text()).toContain('50% free')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('table').exists()).toBe(false)
    expect(planner.distributionModal.open).toBe(false)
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
