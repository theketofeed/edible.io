export type PlanDurationOptions = {
  autoDays: number
  maxDays: number
  availableDays: number[]
  options: Array<{ days: number; available: boolean }>
}

export function getPlanDurationOptions(itemCount: number, servings: number): PlanDurationOptions {
  const safeItemCount = Math.max(0, Math.floor(itemCount))
  const safeServings = Math.max(1, Math.floor(servings))
  const normalizedCapacity = safeItemCount * 4 / safeServings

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
