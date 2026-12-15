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

  it('keeps 5 days available at the 12-item, six-serving threshold', () => {
    expect(getPlanDurationOptions(Array(12).fill('Grocery item'), 6)).toMatchObject({
      autoDays: 2,
      maxDays: 5,
      availableDays: [3, 5],
    })
  })

  it('uses grocery quantities when calculating plan capacity', () => {
    const receiptItems = [
      '3 lb Chicken Thighs',
      '19.2 oz Ground Turkey',
      '12 ct Eggs',
      '32 oz Spaghetti',
      '2 Black Beans',
      '2 Diced Tomatoes',
      '1 Tomato Sauce',
      '3 lb Yellow Onions',
      '3 Garlic',
      '2 Frozen Broccoli',
      '1 Shredded Cheddar',
      '10 ct Flour Tortillas',
    ]

    expect(getPlanDurationOptions(receiptItems, 6)).toMatchObject({
      autoDays: 7,
      maxDays: 7,
      availableDays: [3, 5, 7],
    })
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

  it('uses usable calories and servings for auto days and selectable duration thresholds', () => {
    expect(getPlanDurationOptions([], 1, 9000)).toMatchObject({
      autoDays: 4,
      maxDays: 7,
      availableDays: [3, 5, 7],
    })
    expect(getPlanDurationOptions([], 2, 9000)).toMatchObject({
      autoDays: 2,
      maxDays: 3,
      availableDays: [3],
    })
  })

})
