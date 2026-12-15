import { getGroceryQuantityMultiplier } from '../utils/grocery'

export type PlanDurationOptions = {
  autoDays: number
  maxDays: number
  availableDays: number[]
  options: Array<{ days: number; available: boolean }>
}

const MEALS_PER_GROCERY_ITEM = 4

export function getPlanDurationOptions(itemCountOrItems: number | readonly string[], servings: number): PlanDurationOptions {
  const safeItemCount = typeof itemCountOrItems === 'number'
    ? Math.max(0, Math.floor(itemCountOrItems))
    : itemCountOrItems.reduce((total, item) => total + getGroceryQuantityMultiplier(item), 0)
  const safeServings = Math.max(1, Math.floor(servings))
  const normalizedCapacity = safeItemCount * MEALS_PER_GROCERY_ITEM / safeServings

  const autoDays = normalizedCapacity >= 26
    ? 7
    : normalizedCapacity >= 16
      ? 5
      : normalizedCapacity >= 10
        ? 3
        : safeItemCount > 0
          ? 2
          : 1

  const maxDays = normalizedCapacity < 8 ? 3 : normalizedCapacity < 16 ? 5 : 7

  return {
    autoDays,
    maxDays,
    availableDays: [3, 5, 7].filter(days => days <= maxDays),
    options: [3, 5, 7].map(days => ({
      days,
      available: days <= maxDays,
    })),
  }
}
