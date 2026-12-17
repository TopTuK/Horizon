import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../services/api', () => ({
  plansApi: {
    editors: vi.fn(),
    invite: vi.fn(),
    removeEditor: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    save: vi.fn(),
    rename: vi.fn(),
  },
  authApi: { logout: vi.fn() },
}))

import { plansApi } from '../../services/api'
import { useAuth } from '../../stores/authStore'
import { usePlanner } from '../../stores/planner'
import AppHeader from '../AppHeader.vue'

const plan = (id, name) => ({
  id,
  name,
  role: 'owner',
  revision: 1,
  updated_at: '2026-11-02T10:00:00Z',
})

/** Mounts the header at `path`, with a plan open. */
async function open(path = '/') {
  const pinia = createPinia()
  useAuth(pinia).user = { id: 'u1', name: 'Alice', email: 'alice@example.com' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/plan/:id', name: 'plan', component: { template: '<div />' } },
      { path: '/plan/:id/resources', name: 'resource-planner', component: { template: '<div />' } },
    ],
  })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(AppHeader, { global: { plugins: [pinia, router] }, attachTo: document.body })
  const planner = usePlanner(pinia)
  planner.plan = plan('p1', 'One')
  await flushPromises()
  return { wrapper, planner, router }
}

describe('AppHeader pages of a plan', () => {
  it('offers the Resource Planner next to the sections of the roadmap', async () => {
    const { wrapper } = await open('/plan/p1')

    expect(wrapper.findAll('nav button').map((button) => button.text())).toEqual(['Resource Pool', 'Smart Gantt', 'Statistics', 'Distribution'])
    const link = wrapper.get('[data-testid="plan-page-switch"]')
    expect(link.attributes('href')).toBe('/plan/p1/resources')
    expect(link.text()).toBe('Resource Planner')
  })

  it('offers the way back to the roadmap instead of the sections on the Resource Planner', async () => {
    const { wrapper } = await open('/plan/p1/resources')

    expect(wrapper.findAll('nav button')).toHaveLength(0)
    const link = wrapper.get('[data-testid="plan-page-switch"]')
    expect(link.attributes('href')).toBe('/plan/p1')
    expect(link.text()).toBe('Roadmap')
  })

  it('offers no page of a plan while no plan is open', async () => {
    const { wrapper, planner } = await open('/plan/p1')

    planner.plan = null
    await flushPromises()

    expect(wrapper.find('[data-testid="plan-page-switch"]').exists()).toBe(false)
  })
})

describe('AppHeader sharing', () => {
  beforeEach(() => {
    vi.mocked(plansApi.editors).mockReset().mockResolvedValue({
      owner: { id: 'u1', name: 'Alice', email: 'alice@example.com' },
      editors: [],
    })
  })

  it('closes the share dialog when the open plan changes', async () => {
    const { wrapper, planner } = await open()

    await wrapper.get('button[title="Share plan"]').trigger('click')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)

    planner.plan = plan('p2', 'Two')
    await flushPromises()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)

    planner.plan = plan('p3', 'Three')
    await flushPromises()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })
})
