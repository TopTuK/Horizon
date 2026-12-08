import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import YearPicker from '../YearPicker.vue'

function picker(year) {
  return mount(YearPicker, { props: { modelValue: year } })
}

describe('YearPicker', () => {
  it('lists 2029, 2030, and the years after them', () => {
    const years = picker(2026)
      .findAll('option')
      .map((option) => Number(option.element.value))
    expect(years[0]).toBe(2026)
    expect(years).toContain(2029)
    expect(years).toContain(2030)
    expect(years.at(-1)).toBe(2100)
  })

  it('steps forward and stops at the ends of the list', async () => {
    const wrapper = picker(2028)
    await wrapper.get('[aria-label="Next year"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[2029]])

    await wrapper.setProps({ modelValue: 2100 })
    expect(wrapper.get('[aria-label="Next year"]').attributes('disabled')).toBeDefined()

    await wrapper.setProps({ modelValue: 2026 })
    const previous = wrapper.get('[aria-label="Previous year"]')
    expect(previous.attributes('disabled')).toBeDefined()
    await previous.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[2029]])
  })
})
