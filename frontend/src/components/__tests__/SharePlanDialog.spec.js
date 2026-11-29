import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../services/api', () => ({
  plansApi: {
    editors: vi.fn(),
    invite: vi.fn(),
    removeEditor: vi.fn(),
  },
}))

import { plansApi } from '../../services/api'
import SharePlanDialog from '../SharePlanDialog.vue'

const access = {
  owner: { id: 'u1', name: 'Alice', email: 'alice@example.com' },
  editors: [{ id: 'u2', name: 'Bob', email: 'bob@example.com' }],
}

async function open() {
  const wrapper = mount(SharePlanDialog, {
    props: { planId: 'p1', planName: 'Roadmap' },
    global: { plugins: [createPinia()] },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

const button = (wrapper, text) => wrapper.findAll('button').find((item) => item.text() === text)

describe('SharePlanDialog', () => {
  beforeEach(() => {
    vi.mocked(plansApi.editors).mockReset().mockResolvedValue(access)
    vi.mocked(plansApi.invite).mockReset()
    vi.mocked(plansApi.removeEditor).mockReset()
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('drops a removed person even when the list cannot be reloaded', async () => {
    vi.mocked(plansApi.removeEditor).mockResolvedValue(null)
    vi.mocked(plansApi.editors).mockResolvedValueOnce(access).mockRejectedValueOnce(new Error('offline'))
    const wrapper = await open()

    await button(wrapper, 'Remove').trigger('click')
    await flushPromises()

    expect(plansApi.removeEditor).toHaveBeenCalledWith('p1', 'u2')
    expect(wrapper.text()).not.toContain('Bob')
    expect(wrapper.text()).toContain('offline')
  })

  it('shows an invited person even when the list cannot be reloaded', async () => {
    vi.mocked(plansApi.invite).mockResolvedValue({ id: 'u3', name: 'Cara', email: 'cara@example.com' })
    vi.mocked(plansApi.editors).mockResolvedValueOnce(access).mockRejectedValueOnce(new Error('offline'))
    const wrapper = await open()

    await wrapper.get('input').setValue('cara@example.com')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(plansApi.invite).toHaveBeenCalledWith('p1', 'cara@example.com')
    expect(wrapper.text()).toContain('Cara')
    expect(wrapper.text()).toContain('offline')
  })

  it('keeps a person when removing them fails', async () => {
    vi.mocked(plansApi.removeEditor).mockRejectedValue(new Error('nope'))
    const wrapper = await open()

    await button(wrapper, 'Remove').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Bob')
    expect(wrapper.text()).toContain('nope')
  })

  it('closes from Escape wherever focus is in the dialog', async () => {
    const wrapper = await open()

    await wrapper.get('input').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toHaveLength(1)

    await button(wrapper, 'Close').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toHaveLength(2)
  })

  it('keeps Tab inside the dialog', async () => {
    const wrapper = await open()
    const close = button(wrapper, 'Close')
    close.element.focus()

    await close.trigger('keydown', { key: 'Tab' })

    expect(document.activeElement).toBe(wrapper.get('button[title="Close"]').element)
  })

  it('returns focus to the control that opened it', async () => {
    const share = document.createElement('button')
    share.textContent = 'Share'
    document.body.appendChild(share)
    share.focus()

    const wrapper = await open()
    expect(document.activeElement).toBe(wrapper.get('input').element)

    wrapper.unmount()

    expect(document.activeElement).toBe(share)
  })

  it('names the dialog for assistive technology', async () => {
    const wrapper = await open()
    const dialog = wrapper.get('[role="dialog"]')

    expect(dialog.attributes('aria-modal')).toBe('true')
    expect(dialog.attributes('aria-labelledby')).toBe('share-plan-title')
    expect(wrapper.get('#share-plan-title').text()).toBe('Share Roadmap')
  })
})
