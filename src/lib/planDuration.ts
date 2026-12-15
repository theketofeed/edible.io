import { useEffect, useState } from 'react'
import { getGroceryQuantityMultiplier } from '../utils/grocery'

export const KCAL_PER_MEAL = 600
export const USABLE_SHARE = 0.8
export const MEALS_PER_DAY = 3

export type PlanDurationOptions = {
  autoDays: number
  maxDays: number
  availableDays: number[]
  options: Array<{ days: number; available: boolean }>
}

const MEALS_PER_GROCERY_ITEM = 4
const CAPACITY_DEBOUNCE_MS = 300
const capacityCache = new Map<string, number>()
const pendingCapacityRequests = new Map<string, Promise<number | null>>()

function normalizedListHash(items: readonly string[]): string {
  const normalized = JSON.stringify(items.map(item => item.trim().toLowerCase().replace(/\s+/g, ' ')).sort())
  let hash = 2166136261
  for (let index = 0; index < normalized.length; index += 1) {
    hash ^= normalized.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16)
}

async function requestCapacity(items: readonly string[], hash: string): Promise<number | null> {
  const cached = capacityCache.get(hash)
  if (cached !== undefined) return cached
  const pending = pendingCapacityRequests.get(hash)
  if (pending) return pending

  const request = (async () => {
    try {
      const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3001'
      const response = await fetch(`${backendUrl}/api/estimate-capacity`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      })
      if (!response.ok) return null
      const result = await response.json()
      if (result?.ok !== true || !Number.isFinite(result.totalKcal) || result.totalKcal < 0) return null
      capacityCache.set(hash, result.totalKcal)
      return result.totalKcal
    } catch {
      return null
    } finally {
      pendingCapacityRequests.delete(hash)
    }
  })()
  pendingCapacityRequests.set(hash, request)
  return request
}

export function usePlanCapacity(items: readonly string[]): { totalKcal: number | null; isEstimating: boolean } {
  const hash = normalizedListHash(items)
  const [state, setState] = useState<{ hash: string; totalKcal: number | null; pending: boolean }>({
    hash: '',
    totalKcal: null,
    pending: false,
  })

  useEffect(() => {
    let active = true
    if (items.length === 0) {
      setState({ hash, totalKcal: null, pending: false })
      return () => { active = false }
    }

    const cached = capacityCache.get(hash)
    if (cached !== undefined) {
      setState({ hash, totalKcal: cached, pending: false })
      return () => { active = false }
    }

    setState({ hash, totalKcal: null, pending: true })
    const timer = setTimeout(() => {
      void requestCapacity(items, hash).then(totalKcal => {
        if (active) setState({ hash, totalKcal, pending: false })
      })
    }, CAPACITY_DEBOUNCE_MS)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [hash])

  return {
    totalKcal: state.hash === hash ? state.totalKcal : null,
    isEstimating: items.length > 0 && (state.hash !== hash || state.pending),
  }
}

function getQuantityBasedOptions(itemCountOrItems: number | readonly string[], servings: number): PlanDurationOptions {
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
    options: [3, 5, 7].map(days => ({ days, available: days <= maxDays })),
  }
}

export function getPlanDurationOptions(
  itemCountOrItems: number | readonly string[],
  servings: number,
  totalKcal?: number | null,
): PlanDurationOptions {
  if (typeof totalKcal !== 'number' || !Number.isFinite(totalKcal)) {
    return getQuantityBasedOptions(itemCountOrItems, servings)
  }

  const safeServings = Math.max(1, Math.floor(servings))
  const usableMeals = Math.max(0, Number(totalKcal)) * USABLE_SHARE / (KCAL_PER_MEAL * safeServings)
  const autoDays = Math.min(7, Math.max(1, Math.round(usableMeals / MEALS_PER_DAY)))
  const options = [3, 5, 7].map(days => ({
    days,
    available: usableMeals >= 0.5 * MEALS_PER_DAY * days,
  }))
  const availableDays = options.filter(option => option.available).map(option => option.days)
  return {
    autoDays,
    maxDays: availableDays.length ? Math.max(...availableDays) : 1,
    availableDays,
    options,
  }
}
