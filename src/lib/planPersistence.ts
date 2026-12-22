import type { MealPlanResult } from '../utils/types'
import { fetchMealImages } from './mealImages'
import { saveMealPlan } from './db'

export async function saveGeneratedMealPlan(result: MealPlanResult, title: string) {
	const mealTitles = result.days.flatMap(day => [
		day.Breakfast?.title,
		day.Lunch?.title,
		day.Dinner?.title,
	].filter((mealTitle): mealTitle is string => Boolean(mealTitle)))
	const imageUrls = await fetchMealImages(mealTitles)
	const enriched = {
		...result,
		days: result.days.map(day => ({
			...day,
			Breakfast: day.Breakfast
				? { ...day.Breakfast, imageUrl: imageUrls[day.Breakfast.title] || undefined }
				: day.Breakfast,
			Lunch: day.Lunch
				? { ...day.Lunch, imageUrl: imageUrls[day.Lunch.title] || undefined }
				: day.Lunch,
			Dinner: day.Dinner
				? { ...day.Dinner, imageUrl: imageUrls[day.Dinner.title] || undefined }
				: day.Dinner,
		}))
	}

	return saveMealPlan(enriched, title)
}
