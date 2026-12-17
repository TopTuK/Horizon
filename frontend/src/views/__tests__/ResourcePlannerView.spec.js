import { h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { RouterView, createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../services/api', () => ({
  plansApi: { get: vi.fn(), save: vi.fn(), rename: vi.fn(), list: vi.fn(), create: vi.fn(), remove: vi.fn() },
}))

import { plansApi } from '../../services/api'
import { defaultState } from '../../lib/planDocument'
import { usePlanner } from '../../stores/planner'
import ResourcePlannerView from '../ResourcePlannerView.vue'

// The header and the working calendar are not what is under test here; the milestone sections are real.
const stubs = { AppHeader: true, SyncBanner: true, WorkingCalendarModal: true }
const Shell = { render: () => h(RouterView) }
const Home = { render: () => h('div', 'home') }
const serverPlan = (overrides = {}) => ({
  id: 'p1',
  name: 'Roadmap',
  revision: 1,
  updated_at: '2026-11-01T10:00:00Z',
  data: defaultState(),
  ...overrides,
})
/** Saves take a moment: the debounce plus a request. */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let planner

/** Opens the app at `path`. The page is rendered by a router view, as in the application itself. */
async function open(path = '/plan/p1/resources') {
  const pinia = createPinia()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Home },
      { path: '/plan/:id', name: 'plan', component: { render: () => h('div', 'roadmap') } },
      { path: '/plan/:id/resources', name: 'resource-planner', component: ResourcePlannerView },
    ],
  })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(Shell, { global: { plugins: [pinia, router], stubs } })
  await flushPromises()
  planner = usePlanner(pinia)
  return { wrapper, router, planner }
}

/** Chooses a range of days on the calendar, as a drag from the first to the last. */
async function drag(wrapper, from, to) {
  await wrapper.get(`[data-date="${from}"]`).trigger('pointerdown')
  await wrapper.get(`[data-date="${to}"]`).trigger('pointerenter')
  window.dispatchEvent(new Event('pointerup'))
  await flushPromises()
}

beforeEach(() => {
  vi.mocked(plansApi.get).mockReset().mockResolvedValue(serverPlan())
  vi.mocked(plansApi.list).mockReset().mockResolvedValue([])
  vi.mocked(plansApi.save).mockReset().mockResolvedValue(serverPlan({ revision: 2 }))
})

afterEach(() => {
  planner?.close()
  document.title = 'Horizon · Roadmap Planner'
})

describe('ResourcePlannerView', () => {
  it('waits for the plan, then shows the Resource Planner', async () => {
    let arrive
    vi.mocked(plansApi.get).mockImplementation(() => new Promise((resolve) => (arrive = resolve)))
    const { wrapper } = await open()
    expect(wrapper.text()).toContain('Opening the plan')
    expect(wrapper.find('[data-date]').exists()).toBe(false)

    arrive(serverPlan({ name: 'Roadmap 2027' }))
    await flushPromises()

    expect(wrapper.text()).toContain('Resource Planner')
    expect(wrapper.text()).toContain('No milestones yet')
    expect(wrapper.findAll('[data-date]')).toHaveLength(365)
    expect(document.title).toBe('Roadmap 2027 · Resource Planner · Horizon')
  })

  it('shows what each pool has for the year before anything is planned', async () => {
    const { wrapper } = await open()

    // 261 working days of 8 developers and 4 testers at 6 h each.
    const dev = wrapper.get('[data-pool="dev"]').text()
    expect(dev).toContain('12,528 h')
    expect(dev).toContain('0 h')
    expect(wrapper.get('[data-pool="test"]').text()).toContain('6,264 h')
  })

  it('plans a milestone on a range of days, gives it an activity, and saves both', async () => {
    const { wrapper, planner } = await open()

    await drag(wrapper, '2026-03-16', '2026-03-20')
    const dialog = wrapper.get('[role="dialog"]')
    expect(dialog.findAll('input[type="date"]').map((input) => input.element.value)).toEqual(['2026-03-16', '2026-03-20'])

    await dialog.get('input[placeholder="e.g. Q1 release"]').setValue('Beta')
    await dialog.get('form').trigger('submit')
    await flushPromises()

    // The new milestone opens in its editor, which shows what its five working days offer.
    const editor = wrapper.get('aside')
    expect(editor.text()).toContain('16 Mar 2026 – 20 Mar 2026 · 5 working days')
    expect(editor.get('[data-pool="test"]').text()).toContain('120 h left in the window')

    await editor.get('input[aria-label="New activity name"]').setValue('Testing')
    await editor.get('form').trigger('submit')
    const hours = wrapper.get('[aria-label="Testing: Testing Pool man-hours"]')
    hours.element.value = '100'
    await hours.trigger('change')
    await flushPromises()

    // The table shows the activity against the window, and the pool card what is left of the year.
    const row = wrapper.get('tbody tr')
    expect(row.text()).toContain('Beta')
    expect(row.text()).toContain('0 h / 240 h')
    expect(row.text()).toContain('100 h / 120 h')
    expect(row.text()).toContain('Fits')
    expect(row.text()).toContain('6,164 h')
    expect(wrapper.get('[data-pool="test"]').text()).toContain('6,164 h')

    await wait(1000)

    expect(plansApi.save).toHaveBeenCalledTimes(1)
    expect(vi.mocked(plansApi.save).mock.calls[0][1].milestones).toEqual([
      expect.objectContaining({ name: 'Beta', start: '2026-03-16', end: '2026-03-20', activities: [expect.objectContaining({ name: 'Testing', estimate: { test: 100 } })] }),
    ])
    expect(planner.plan.revision).toBe(2)
  })

  it('marks a milestone red when it asks for more than its window offers', async () => {
    const { wrapper } = await open()
    await drag(wrapper, '2026-03-16', '2026-03-20')
    await wrapper.get('[role="dialog"] input[placeholder="e.g. Q1 release"]').setValue('Beta')
    await wrapper.get('[role="dialog"] form').trigger('submit')
    const editor = wrapper.get('aside')
    await editor.get('input[aria-label="New activity name"]').setValue('Testing')
    await editor.get('form').trigger('submit')
    const hours = wrapper.get('[aria-label="Testing: Testing Pool man-hours"]')
    hours.element.value = '300'
    await hours.trigger('change')
    await flushPromises()

    expect(wrapper.get('tbody tr').text()).toContain('Over by 180 h')
    expect(wrapper.get('aside').text()).toContain('180 h missing from the window')
  })

  it('shows a milestone on the days it covers, stronger while its row is hovered', async () => {
    const { wrapper, planner } = await open()
    await drag(wrapper, '2026-03-16', '2026-03-20')
    await wrapper.get('[role="dialog"] form').trigger('submit')
    await flushPromises()
    planner.milestoneEditingId = null

    const covered = wrapper.get('[data-date="2026-03-18"]')
    expect(covered.findAll('[data-milestone-id]')).toHaveLength(1)
    expect(covered.attributes('style')).toContain('rgba(129, 140, 248, 0.3)')

    await wrapper.get('tbody tr').trigger('mouseenter')
    expect(covered.attributes('style')).toContain('rgba(129, 140, 248, 0.55)')
    expect(wrapper.get('[data-date="2026-03-13"]').attributes('style')).toBeUndefined()

    await wrapper.get('tbody tr').trigger('mouseleave')
    expect(covered.attributes('style')).toContain('rgba(129, 140, 248, 0.3)')
  })

  it('opens a milestone from its row', async () => {
    const { wrapper, planner } = await open()
    const m = planner.addMilestone({ name: 'Q1 release', start: '2026-01-12', end: '2026-03-31' })
    planner.milestoneEditingId = null
    await flushPromises()

    await wrapper.get(`tr[data-milestone-id="${m.id}"]`).trigger('click')

    expect(planner.editingMilestone).toMatchObject({ id: m.id })
  })

  it('offers the way back for a plan that does not exist', async () => {
    vi.mocked(plansApi.get).mockRejectedValue(Object.assign(new Error('gone'), { status: 404 }))
    const { wrapper, router } = await open('/plan/gone/resources')

    expect(wrapper.text()).toContain('This plan does not exist')
    await wrapper.find('a.btn-primary').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('lets a saved plan go on to its roadmap without asking', async () => {
    const { router } = await open()
    const confirm = vi.spyOn(window, 'confirm').mockImplementation(() => {
      throw new Error('should not be asked')
    })

    await router.push('/plan/p1')

    expect(router.currentRoute.value.path).toBe('/plan/p1')
    confirm.mockRestore()
  })
})
