import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../services/api', () => ({
  authApi: { me: vi.fn(), logout: vi.fn() },
  tokensApi: { list: vi.fn(), create: vi.fn(), revoke: vi.fn() },
}))

import { tokensApi } from '../../services/api'
import { useAuth } from '../../stores/authStore'
import TokensView from '../TokensView.vue'

const alice = { id: 'u1', name: 'Alice', email: 'alice@example.com' }
const existing = { id: 't1', name: 'Laptop', created_at: '2026-12-01T10:00:00Z', last_used_at: null }

async function open() {
  const pinia = createPinia()
  useAuth(pinia).user = alice
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/agents', component: { template: '<div />' } },
      { path: '/account/tokens', component: TokensView },
    ],
  })
  await router.push('/account/tokens')
  await router.isReady()
  const wrapper = mount(TokensView, { global: { plugins: [pinia, router] } })
  await flushPromises()
  return wrapper
}

describe('TokensView', () => {
  beforeEach(() => {
    vi.mocked(tokensApi.list).mockReset().mockResolvedValue([existing])
    vi.mocked(tokensApi.create).mockReset()
    vi.mocked(tokensApi.revoke).mockReset().mockResolvedValue(null)
  })

  it('lists this account’s tokens without a secret', async () => {
    const wrapper = await open()

    expect(wrapper.text()).toContain('Laptop')
    expect(wrapper.text()).toContain('Not used yet')
    expect(wrapper.text()).not.toContain('hzn_')
  })

  it('shows a new secret once', async () => {
    vi.mocked(tokensApi.create).mockResolvedValue({
      id: 't2',
      name: 'Agent',
      token: 'hzn_secret',
      created_at: '2026-12-12T00:00:00Z',
    })
    const wrapper = await open()

    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(tokensApi.create).toHaveBeenCalledWith('Agent')
    expect(wrapper.text()).toContain('hzn_secret')
    expect(wrapper.text()).toContain('Copy this token now')
  })

  it('revokes a token from this account', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const wrapper = await open()

    await wrapper.get('button[title="Revoke"]').trigger('click')
    await flushPromises()

    expect(tokensApi.revoke).toHaveBeenCalledWith('t1')
    expect(wrapper.text()).not.toContain('Laptop')
  })
})
