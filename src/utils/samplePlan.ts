import { MealPlanResult } from './types'

export const SAMPLE_PLAN: MealPlanResult = {
	sourceItems: ['Eggs', 'Spinach', 'Chicken', 'Quinoa', 'Oats', 'Berries', 'Yogurt', 'Tofu', 'Broccoli', 'Rice', 'Avocado', 'Beans', 'Tomatoes', 'Onions', 'Garlic', 'Olive oil'],
	sourceText: 'Eggs, spinach, chicken, quinoa, oats, berries, yogurt, tofu, broccoli, rice, avocado, beans, tomatoes, onions, garlic, olive oil.',
	diet: 'Balanced',
	totalDays: 7,
	days: [
		{
			day: 'Monday',
			Breakfast: { title: 'Greek Yogurt with Berries & Oats', servings: 1, prepTime: 5, cookTime: 0, totalTime: 5, instructions: ['Mix Greek yogurt with fresh berries and top with oats.', 'ENJOY!❤️'], ingredients: ['yogurt', 'berries', 'oats'], nutrition: { calories: 310, protein: 18, carbs: 42, fat: 8, fiber: 6 } },
			Lunch: { title: 'Chicken Quinoa Bowl with Spinach', servings: 1, prepTime: 10, cookTime: 20, totalTime: 30, instructions: ['Cook quinoa, grill chicken, and serve over fresh spinach.', 'ENJOY!❤️'], ingredients: ['chicken', 'quinoa', 'spinach'], nutrition: { calories: 460, protein: 35, carbs: 48, fat: 12, fiber: 8 } },
			Dinner: { title: 'Baked Tofu with Broccoli & Rice', servings: 1, prepTime: 10, cookTime: 25, totalTime: 35, instructions: ['Bake tofu with seasonings, steam broccoli, and serve with rice.', 'ENJOY!❤️'], ingredients: ['tofu', 'broccoli', 'rice'], nutrition: { calories: 580, protein: 24, carbs: 75, fat: 18, fiber: 10 } }
		},
		{
			day: 'Tuesday',
			Breakfast: { title: 'Scrambled Eggs with Spinach & Avocado', servings: 1, prepTime: 5, cookTime: 8, totalTime: 13, instructions: ['Scramble eggs with fresh spinach and serve with sliced avocado.', 'ENJOY!❤️'], ingredients: ['eggs', 'spinach', 'avocado'], nutrition: { calories: 340, protein: 16, carbs: 12, fat: 26, fiber: 9 } },
			Lunch: { title: 'Quinoa Salad with Tomatoes & Beans', servings: 1, prepTime: 10, cookTime: 15, totalTime: 25, instructions: ['Combine cooked quinoa with diced tomatoes and beans.', 'ENJOY!❤️'], ingredients: ['quinoa', 'tomatoes', 'beans'], nutrition: { calories: 420, protein: 16, carbs: 68, fat: 10, fiber: 14 } },
			Dinner: { title: 'Grilled Chicken with Garlic Rice & Broccoli', servings: 1, prepTime: 10, cookTime: 25, totalTime: 35, instructions: ['Grill chicken, prepare garlic rice, and steam broccoli.', 'ENJOY!❤️'], ingredients: ['chicken', 'garlic', 'rice', 'broccoli'], nutrition: { calories: 620, protein: 42, carbs: 75, fat: 14, fiber: 8 } }
		},
		{
			day: 'Wednesday',
			Breakfast: { title: 'Overnight Oats with Berries', servings: 1, prepTime: 5, cookTime: 0, totalTime: 5, instructions: ['Mix oats with yogurt and berries, refrigerate overnight.', 'ENJOY!❤️'], ingredients: ['oats', 'berries', 'yogurt'], nutrition: { calories: 290, protein: 12, carbs: 54, fat: 6, fiber: 8 } },
			Lunch: { title: 'Tofu & Veggie Stir-Fry with Rice', servings: 1, prepTime: 10, cookTime: 15, totalTime: 25, instructions: ['Stir-fry tofu with mixed vegetables and serve over rice.', 'ENJOY!❤️'], ingredients: ['tofu', 'broccoli', 'rice'], nutrition: { calories: 480, protein: 22, carbs: 70, fat: 12, fiber: 7 } },
			Dinner: { title: 'Chicken & Bean Chili with Tomatoes & Onions', servings: 1, prepTime: 15, cookTime: 30, totalTime: 45, instructions: ['Cook chicken with beans, tomatoes, and onions in a chili.', 'ENJOY!❤️'], ingredients: ['chicken', 'beans', 'tomatoes', 'onions'], nutrition: { calories: 550, protein: 38, carbs: 52, fat: 18, fiber: 15 } }
		},
		{
			day: 'Thursday',
			Breakfast: { title: 'Yogurt Parfait with Oats & Berries', servings: 1, prepTime: 5, cookTime: 0, totalTime: 5, instructions: ['Layer yogurt with oats and fresh berries.', 'ENJOY!❤️'], ingredients: ['yogurt', 'oats', 'berries'], nutrition: { calories: 320, protein: 15, carbs: 48, fat: 7, fiber: 6 } },
			Lunch: { title: 'Spinach Salad with Avocado & Beans', servings: 1, prepTime: 10, cookTime: 0, totalTime: 10, instructions: ['Toss fresh spinach with avocado and beans.', 'ENJOY!❤️'], ingredients: ['spinach', 'avocado', 'beans'], nutrition: { calories: 440, protein: 14, carbs: 45, fat: 24, fiber: 18 } },
			Dinner: { title: 'Baked Chicken with Quinoa & Broccoli', servings: 1, prepTime: 10, cookTime: 30, totalTime: 40, instructions: ['Bake chicken, cook quinoa, and steam broccoli.', 'ENJOY!❤️'], ingredients: ['chicken', 'quinoa', 'broccoli'], nutrition: { calories: 600, protein: 45, carbs: 62, fat: 15, fiber: 9 } }
		},
		{
			day: 'Friday',
			Breakfast: { title: 'Eggs with Sautéed Spinach & Tomatoes', servings: 1, prepTime: 5, cookTime: 10, totalTime: 15, instructions: ['Sauté spinach and tomatoes, then scramble eggs.', 'ENJOY!❤️'], ingredients: ['eggs', 'spinach', 'tomatoes'], nutrition: { calories: 280, protein: 18, carbs: 10, fat: 20, fiber: 4 } },
			Lunch: { title: 'Quinoa Bowl with Tofu & Veggies', servings: 1, prepTime: 10, cookTime: 15, totalTime: 25, instructions: ['Combine quinoa with pan-fried tofu and vegetables.', 'ENJOY!❤️'], ingredients: ['quinoa', 'tofu', 'broccoli'], nutrition: { calories: 470, protein: 20, carbs: 65, fat: 14, fiber: 9 } },
			Dinner: { title: 'Chicken Rice Bowl with Garlic & Onions', servings: 1, prepTime: 10, cookTime: 20, totalTime: 30, instructions: ['Cook chicken and rice with garlic and onions.', 'ENJOY!❤️'], ingredients: ['chicken', 'rice', 'garlic', 'onions'], nutrition: { calories: 590, protein: 38, carbs: 78, fat: 12, fiber: 5 } }
		},
		{
			day: 'Saturday',
			Breakfast: { title: 'Oatmeal with Berries & Yogurt', servings: 1, prepTime: 5, cookTime: 5, totalTime: 10, instructions: ['Cook oatmeal and top with berries and yogurt.', 'ENJOY!❤️'], ingredients: ['oats', 'berries', 'yogurt'], nutrition: { calories: 330, protein: 14, carbs: 58, fat: 6, fiber: 8 } },
			Lunch: { title: 'Chicken & Avocado Salad', servings: 1, prepTime: 10, cookTime: 0, totalTime: 10, instructions: ['Combine grilled chicken with fresh avocado and greens.', 'ENJOY!❤️'], ingredients: ['chicken', 'avocado', 'spinach'], nutrition: { calories: 410, protein: 32, carbs: 15, fat: 25, fiber: 10 } },
			Dinner: { title: 'Tofu Curry with Tomatoes & Rice', servings: 1, prepTime: 15, cookTime: 20, totalTime: 35, instructions: ['Cook tofu in curry sauce with tomatoes, serve over rice.', 'ENJOY!❤️'], ingredients: ['tofu', 'tomatoes', 'rice'], nutrition: { calories: 560, protein: 22, carbs: 82, fat: 16, fiber: 6 } }
		},
		{
			day: 'Sunday',
			Breakfast: { title: 'Egg Avocado Toast with Tomatoes', servings: 1, prepTime: 5, cookTime: 5, totalTime: 10, instructions: ['Toast bread, top with avocado, fried egg, and tomatoes.', 'ENJOY!❤️'], ingredients: ['eggs', 'avocado', 'tomatoes'], nutrition: { calories: 350, protein: 14, carbs: 28, fat: 22, fiber: 9 } },
			Lunch: { title: 'Bean & Quinoa Bowl', servings: 1, prepTime: 10, cookTime: 15, totalTime: 25, instructions: ['Combine cooked quinoa with beans and vegetables.', 'ENJOY!❤️'], ingredients: ['beans', 'quinoa'], nutrition: { calories: 440, protein: 18, carbs: 72, fat: 8, fiber: 16 } },
			Dinner: { title: 'Grilled Chicken with Spinach & Broccoli', servings: 1, prepTime: 10, cookTime: 20, totalTime: 30, instructions: ['Grill chicken and serve with fresh spinach and steamed broccoli.', 'ENJOY!❤️'], ingredients: ['chicken', 'spinach', 'broccoli'], nutrition: { calories: 520, protein: 40, carbs: 12, fat: 28, fiber: 8 } }
		}
	]
}
