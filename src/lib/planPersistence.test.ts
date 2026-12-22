import { describe, expect, it, vi } from 'vitest'
import type { MealPlanResult } from '../utils/types'

const { fetchMealImages, saveMealPlan } = vi.hoisted(() => ({
	fetchMealImages: vi.fn(),
	saveMealPlan: vi.fn(),
}))

vi.mock('./mealImages', () => ({ fetchMealImages }))
vi.mock('./db', () => ({ saveMealPlan }))

import { saveGeneratedMealPlan } from './planPersistence'

describe('saveGeneratedMealPlan', () => {
	it('fetches meal photos and persists the enriched plan through the standard save function', async () => {
		const result: MealPlanResult = {
			sourceItems: ['eggs'],
			sourceText: 'eggs',
			diet: 'Balanced',
			totalDays: 1,
			days: [{
				day: 'Day 1',
				Breakfast: {
					title: 'Eggs',
					servings: 1,
					prepTime: 0,
					cookTime: 0,
					totalTime: 0,
					instructions: [],
					ingredients: ['eggs'],
				},
			}],
		}
		const savedPlan = { id: 'saved-plan' }
		fetchMealImages.mockResolvedValue({ Eggs: 'https://images.example.com/eggs.jpg' })
		saveMealPlan.mockResolvedValue(savedPlan)

		await expect(saveGeneratedMealPlan(result, 'My plan')).resolves.toBe(savedPlan)

		expect(fetchMealImages).toHaveBeenCalledWith(['Eggs'])
		expect(saveMealPlan).toHaveBeenCalledWith({
			...result,
			days: [{
				...result.days[0],
				Breakfast: { ...result.days[0].Breakfast, imageUrl: 'https://images.example.com/eggs.jpg' },
			}],
		}, 'My plan')
	})
})
