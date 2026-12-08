import { describe, expect, it } from 'vitest'
import { FIRST_YEAR, LAST_YEAR, YEARS, yearOptions } from '../calendar'

describe('planning years', () => {
  it('starts in 2026 and continues through 2100', () => {
    expect(YEARS[0]).toBe(2026)
    expect(YEARS).toContain(2029)
    expect(YEARS).toContain(2030)
    expect(YEARS.at(-1)).toBe(2100)
    expect(YEARS).toHaveLength(LAST_YEAR - FIRST_YEAR + 1)
    expect(yearOptions(2028)).toBe(YEARS)
  })

  it('keeps a year outside that span selectable', () => {
    expect(yearOptions(2024)[0]).toBe(2024)
    expect(yearOptions(2024).at(-1)).toBe(LAST_YEAR)
    expect(yearOptions(2115)[0]).toBe(FIRST_YEAR)
    expect(yearOptions(2115).at(-1)).toBe(2115)
  })
})
