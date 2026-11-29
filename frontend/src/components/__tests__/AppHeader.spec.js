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

async function open() {
  const pinia = createPinia()
  useAuth(pinia).user = { id: 'u1', name: 'Alice', email: 'alice@example.com' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { template: '<div />' } }],
  })
  const wrapper = mount(AppHeader, { global: { plugins: [pinia, router] }, attachTo: document.body })
  const planner = usePlanner(pinia)
  planner.plan = plan('p1', 'One')
  await flushPromises()
  return { wrapper, planner }
}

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
