export type DietType = 'Keto' | 'Paleo' | 'Vegan' | 'Vegetarian' | 'Low-Carb' | 'High-Protein' | 'Balanced' | 'Mediterranean'

export type MealType = 'Breakfast' | 'Lunch' | 'Dinner'

export interface Meal {
	title: string
	servings: number
	prepTime: number
	cookTime: number
	totalTime: number
	instructions: string[]
	ingredients: string[]
	tips?: string[]
	imageUrl?: string
	nutrition?: {
		calories: number
		protein: number
		carbs: number
		fat: number
		fiber?: number
		sodium?: number
		sugars?: number
	}
}

export interface DayMeals {
	day: string
	Breakfast: Meal
	Lunch?: Meal
	Dinner?: Meal
}

export interface MealPlanResult {
	sourceItems: string[]
	sourceText: string
	diet: DietType
	totalDays: number
	days: DayMeals[]
}

export interface GenerateMealPlanParams {
	items: string[]
	diet: DietType
	sourceText: string
	days?: number
	servings?: number
	estimatedMeals?: number | null
	progressId?: string
	onStep?: (step: number) => void
}

export interface OcrResult {
	items: string[]
	rawText: string
	confidence?: number
}

export type FoodCategory =
	| 'protein'
	| 'vegetable'
	| 'fruit'
	| 'dairy'
	| 'grain'
	| 'pantry'
	| 'frozen'
	| 'miscellaneous'

export interface CategorizedFoodItem {
	name: string
	category: FoodCategory
}

export interface FoodItemsResult {
	food_items: CategorizedFoodItem[]
}

export interface ParsedReceiptItem {
	item: string
	quantity: string
	price: string
	category: FoodCategory
}

export interface ParsedReceiptResult {
	items: ParsedReceiptItem[]
	rawText: string
}

export interface SavedRecipe {
	id: string
	user_id: string
	recipe_title: string
	meal_type: string
	recipe_data: any
	created_at: string
}
