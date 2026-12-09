import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../services/api', () => ({
  plansApi: { get: vi.fn(), save: vi.fn(), rename: vi.fn(), list: vi.fn(), create: vi.fn(), remove: vi.fn() },
}))

vi.mock('vue-chartjs', () => ({
  Bar: {
    name: 'Bar',
    props: ['data', 'options'],
    template: '<div class="bar-stub" />',
  },
}))

import { usePlanner } from '../../../stores/planner'
import MemberDistribution from '../MemberDistribution.vue'
import MemberDistributionModal from '../MemberDistributionModal.vue'
import PoolDistribution from '../PoolDistribution.vue'
import { histogramOptions } from '../distributionChart'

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

function mountModal(pinia) {
  wrapper = mount(MemberDistributionModal, { global: { plugins: [pinia] }, attachTo: document.body })
  return wrapper
}

async function selectSpan(activityId, from, to) {
  await wrapper.get(`[data-activity="${activityId}"][data-day="${from}"]`).trigger('pointerdown')
  if (to !== from) await wrapper.get(`[data-activity="${activityId}"][data-day="${to}"]`).trigger('pointerdown', { shiftKey: true })
}

describe('member distribution modal', () => {
  it('opens January, edits a span, adds an activity, and clears it', async () => {
    const { pinia, planner, person, build, later } = setup()
    planner.openDistribution(person.id)
    mountModal(pinia)
    await flushPromises()

    expect(wrapper.get('h2').text()).toBe(person.name)
    expect(wrapper.get('[data-month="0"] [aria-expanded="true"]').exists()).toBe(true)
    expect(wrapper.get('[data-month="1"] [aria-expanded="false"]').exists()).toBe(true)
    expect(wrapper.find('[data-month="1"] table').exists()).toBe(false)
    expect(wrapper.get(`[data-activity="${build.id}"][data-day="2026-01-05"]`).text()).toBe('100')
    expect(wrapper.get('[data-pool-histogram="0"]').exists()).toBe(true)
    expect(wrapper.find('[data-month="1"] [data-pool-histogram]').exists()).toBe(false)
    const histogram = () => wrapper.get('[data-month="0"]').findComponent({ name: 'Bar' })
    expect(histogram().props('data').labels).toHaveLength(31)
    expect(histogram().attributes('aria-label')).toContain('Jan')
    const before = [...histogram().props('data').datasets[0].data]
    expect(before[4]).toBeGreaterThan(0)

    const select = wrapper.get('[aria-label="Add an activity in Jan"]')
    expect(select.text()).toContain('Later')
    expect(select.text()).not.toContain('Build')

    await selectSpan(build.id, '2026-01-05', '2026-01-09')
    const quota = wrapper.get('[aria-label="Selected quota, percent of 1 FTE"]')
    expect(quota.element.value).toBe('100')
    await quota.setValue('50')
    await quota.trigger('change')
    await flushPromises()

    expect(planner.getActivity(build.id).start).toBe('2026-01-05')
    expect(planner.getActivity(build.id).end).toBe('2026-12-31')
    expect(
      planner
        .getActivity(build.id)
        .assignments.filter((a) => a.memberId === person.id)
        .map(({ share, from, to }) => ({ share, from, to })),
    ).toEqual([
      { share: 0.5, from: null, to: '2026-01-09' },
      { share: 1, from: '2026-01-12', to: null },
    ])
    expect(wrapper.get('[data-total="2026-01-05"]').text()).toBe('50')
    const after = histogram().props('data').datasets[0].data
    expect(after[4]).toBeCloseTo(before[4] / 2)
    expect(after[11]).toBeCloseTo(before[11])
    expect(wrapper.get('[data-total="2026-01-05"]').classes()).toContain('text-amber-300')

    await select.setValue(later.id)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find(`[data-activity="${later.id}"][data-day="2026-01-12"]`).exists()).toBe(true)

    await selectSpan(later.id, '2026-01-12', '2026-01-12')
    const laterQuota = wrapper.get('[aria-label="Selected quota, percent of 1 FTE"]')
    await laterQuota.setValue('40')
    await laterQuota.trigger('change')
    await flushPromises()
    expect(planner.getActivity(later.id).assignments).toEqual([
      expect.objectContaining({ memberId: person.id, share: 0.4, from: '2026-01-12', to: '2026-01-12' }),
    ])
    expect(wrapper.get('[data-total="2026-01-12"]').text()).toBe('140')
    expect(wrapper.get('[data-total="2026-01-12"]').classes()).toContain('text-red-300')

    await laterQuota.setValue('0')
    await laterQuota.trigger('change')
    await flushPromises()
    expect(planner.getActivity(later.id).assignments.filter((a) => a.memberId === person.id)).toEqual([])
    expect(wrapper.get('[data-total="2026-01-12"]').text()).toBe('100')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('table').exists()).toBe(false)
    expect(planner.distributionModal.open).toBe(false)
  })

  it('leaves vacation days out of the full-day total', async () => {
    const { pinia, planner, person, build } = setup()
    planner.updateActivity(build.id, { start: '2026-01-01' })
    planner.addAbsence(person.id, { kind: 'vacation', from: '2026-01-05', to: '2026-01-09' })
    planner.openDistribution(person.id)
    mountModal(pinia)
    await flushPromises()

    const january = wrapper.get('[data-month="0"]')
    expect(january.text()).toContain('Fully distributed')
    expect(january.text()).toContain('Vacation 5–9 Jan')
    const away = wrapper.get('[data-total="2026-01-05"]')
    expect(away.text()).toBe('Vac')
    expect(away.classes()).not.toContain('text-amber-300')
    expect(away.classes()).not.toContain('text-emerald-300')
    const present = wrapper.get('[data-total="2026-01-12"]')
    expect(present.text()).toBe('100')
    expect(present.classes()).toContain('text-emerald-300')
    const cell = wrapper.get(`[data-activity="${build.id}"][data-day="2026-01-05"]`)
    expect(cell.text()).toBe('100')
    expect(cell.element.tagName).toBe('SPAN')
  })

  it('stops an estimate allocation on the finish day instead of the rest of the year', async () => {
    const pinia = createPinia()
    const planner = usePlanner(pinia)
    const person = planner.state.pools[0].members[0]
    const lane = planner.addSwimlane('Platform')
    const estimate = planner.addActivity(lane.id, '2026-01-05', 'estimate')
    planner.updateActivity(estimate.id, { name: 'Study', estimate: { dev: 33, test: 0 } })
    planner.addAssignment(estimate.id, { memberId: person.id, share: 1 })
    expect(planner.results[estimate.id].end).toBe('2026-01-12')
    planner.openDistribution(person.id)
    mountModal(pinia)
    await flushPromises()

    const finish = wrapper.get(`[data-activity="${estimate.id}"][data-day="2026-01-12"]`)
    expect(finish.text()).toBe('100')
    expect(finish.element.tagName).toBe('BUTTON')
    const after = wrapper.get(`[data-activity="${estimate.id}"][data-day="2026-01-13"]`)
    expect(after.text()).toBe('')
    expect(after.element.tagName).toBe('SPAN')
    expect(wrapper.get('[data-total="2026-01-12"]').text()).toBe('100')
    expect(wrapper.get('[data-total="2026-01-13"]').text()).toBe('0')

    await wrapper.get('[data-month="1"] button').trigger('click')
    await flushPromises()
    const february = wrapper.get('[data-month="1"]')
    expect(february.find(`[data-activity="${estimate.id}"]`).exists()).toBe(false)
    expect(february.text()).toContain('No activity this month')
    expect(february.text()).not.toContain('Study')
  })

  it('keeps later days selectable when an estimate is not finished', async () => {
    const pinia = createPinia()
    const planner = usePlanner(pinia)
    const person = planner.state.pools[0].members[0]
    const lane = planner.addSwimlane('Platform')
    const estimate = planner.addActivity(lane.id, '2026-01-05', 'estimate')
    planner.updateActivity(estimate.id, { name: 'Study', estimate: { dev: 200, test: 0 } })
    const assigned = planner.addAssignment(estimate.id, { memberId: person.id, share: 1 })
    planner.updateAssignment(estimate.id, assigned.id, { to: '2026-01-09' })
    expect(planner.results[estimate.id].complete).toBe(false)
    expect(planner.results[estimate.id].end).toBe('2026-01-09')
    planner.openDistribution(person.id)
    mountModal(pinia)
    await flushPromises()

    const finish = wrapper.get(`[data-activity="${estimate.id}"][data-day="2026-01-09"]`)
    expect(finish.text()).toBe('100')
    const later = wrapper.get(`[data-activity="${estimate.id}"][data-day="2026-01-12"]`)
    expect(later.text()).toBe('')
    expect(later.element.tagName).toBe('BUTTON')
    expect(wrapper.get('[data-total="2026-01-12"]').text()).toBe('0')

    await wrapper.get('[data-month="1"] button').trigger('click')
    await flushPromises()
    const february = wrapper.get('[aria-label="Add an activity in Feb"]')
    expect(february.text()).toContain('Study')
  })

  it('shows an estimate end and moves it when the quota changes', async () => {
    const { pinia, planner, person } = setup()
    const estimate = planner.addActivity(planner.state.swimlanes[0].id, '2026-01-05', 'estimate')
    planner.updateActivity(estimate.id, { name: 'Study' })
    planner.addAssignment(estimate.id, { memberId: person.id, share: 1 })
    const storedEnd = estimate.end
    planner.openDistribution(person.id)
    mountModal(pinia)
    await flushPromises()

    const label = () => wrapper.get(`[data-end="${estimate.id}"]`).text()
    const summary = () => wrapper.get(`[data-finish="${estimate.id}"]`).text()
    const before = label()
    expect(before).toMatch(/^ends /)
    expect(summary()).toContain(before)

    await selectSpan(estimate.id, '2026-01-05', '2026-01-09')
    const quota = wrapper.get('[aria-label="Selected quota, percent of 1 FTE"]')
    await quota.setValue('50')
    await quota.trigger('change')
    await flushPromises()

    expect(label()).not.toBe(before)
    expect(summary()).toContain(label())
    expect(planner.getActivity(estimate.id).mode).toBe('estimate')
    expect(planner.getActivity(estimate.id).start).toBe('2026-01-05')
    expect(planner.getActivity(estimate.id).end).toBe(storedEnd)
  })

  it('opens January from the person card and the clicked histogram month from its bar', async () => {
    const { pinia, planner, pool, person } = setup()
    const card = mount(MemberDistribution, {
      props: { member: person, pool, hidden: new Set() },
      global: { plugins: [pinia] },
    })
    await card.get('button').trigger('click')
    expect(planner.distributionModal).toEqual({ open: true, memberId: person.id, month: 0 })

    card.findComponent({ name: 'Bar' }).props('options').onClick(null, [{ index: 4 }])
    expect(planner.distributionModal).toEqual({ open: true, memberId: person.id, month: 4 })
    card.unmount()

    const poolOptions = histogramOptions({ year: () => planner.year, label: () => '', footer: () => '' })
    expect(poolOptions.onClick).toBeUndefined()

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
