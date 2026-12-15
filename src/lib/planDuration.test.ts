import { describe, expect, it } from 'vitest'
import { getPlanDurationOptions } from './planDuration'

describe('getPlanDurationOptions', () => {
  it('keeps a 6-item list at 3 days for four servings', () => {
    expect(getPlanDurationOptions(6, 4)).toMatchObject({
      autoDays: 2,
      maxDays: 3,
      availableDays: [3],
    })
  })

  it('does not unlock 5 days when higher servings reduce grocery capacity', () => {
    expect(getPlanDurationOptions(8, 6).availableDays).toEqual([3])
  })

  it('supports longer plans when the grocery list and servings can support them', () => {
    expect(getPlanDurationOptions(16, 4)).toMatchObject({
      autoDays: 5,
      maxDays: 7,
      availableDays: [3, 5, 7],
    })
  })

  it('marks unsupported durations so the UI can grey them out', () => {
    expect(getPlanDurationOptions(6, 4).options).toEqual([
      { days: 3, available: true },
      { days: 5, available: false },
      { days: 7, available: false },
    ])
  })
})
