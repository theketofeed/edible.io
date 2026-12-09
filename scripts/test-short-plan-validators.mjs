import assert from 'node:assert/strict'
import { getStep3SplitPlan, shapeStep3Days, validateStep2Plan } from '../shared/planPipeline.mjs'

const concepts = ['b1', 'l1', 'd1', 'b2', 'l2', 'd2'].map((id) => ({
  id,
  serve_with: '',
  key_ingredients: ['groceries'],
  flavor_engine: 'seasoning',
}))

const selectedMeal = (id, title) => ({ id, final_title: title })
const earlyPlan = [
  {
    day: 1,
    breakfast: selectedMeal('b1', 'Egg Frittata'),
    lunch: selectedMeal('l1', 'Tuna Wrap'),
    dinner: selectedMeal('d1', 'Rice Bowl'),
  },
  {
    day: 2,
    breakfast: selectedMeal('b2', 'Cheese Omelette'),
    lunch: selectedMeal('l2', 'Pea Rice'),
  },
]

const validation = validateStep2Plan(earlyPlan, concepts, 3)
assert.equal(validation.ok, true, validation.reason)
const part = getStep3SplitPlan(validation.days)[0]
const recipe = (title) => ({
  title,
  instructions: ['Cook', 'Serve'],
  ingredients: ['1 portion'],
  tips: [],
  prepTime: 10,
  cookTime: 10,
  totalTime: 20,
  nutrition: { calories: 300 },
})
const step3Result = {
  days: [
    { Breakfast: recipe('Egg Frittata'), Lunch: recipe('Tuna Wrap'), Dinner: recipe('Rice Bowl') },
    { Breakfast: recipe('Cheese Omelette'), Lunch: recipe('Pea Rice') },
  ],
}
const shaped = shapeStep3Days(step3Result, part, validation.meals, 1)
assert.equal(shaped.length, 2)
assert.equal(validation.meals.length, 5)
assert.equal(Object.hasOwn(shaped[1], 'Dinner'), false)
console.log('PASS valid Step 2 plan ends after Day 2 Lunch; Step 3 outputs 2 days and 5 meals')

const gap = validateStep2Plan([
  { day: 1, breakfast: selectedMeal('b1', 'Egg Frittata'), dinner: selectedMeal('d1', 'Rice Bowl') },
], concepts, 3)
assert.equal(gap.ok, false)
console.log(`PASS plan with a middle gap rejected: ${gap.reason}`)

const overDays = validateStep2Plan([
  { day: 1, breakfast: selectedMeal('b1', 'Egg Frittata') },
  { day: 2, breakfast: selectedMeal('b2', 'Cheese Omelette') },
  { day: 3, breakfast: selectedMeal('b1', 'Egg Frittata') },
], concepts, 2)
assert.equal(overDays.ok, false)
console.log(`PASS plan over the requested day count rejected: ${overDays.reason}`)

const emptyTitle = validateStep2Plan([
  {
    day: 1,
    breakfast: selectedMeal('b1', '   '),
    lunch: selectedMeal('l1', 'Tuna Wrap'),
    dinner: selectedMeal('d1', 'Rice Bowl'),
  },
], concepts, 3)
assert.equal(emptyTitle.ok, false)
console.log(`PASS plan with an empty title rejected: ${emptyTitle.reason}`)

const tooFewMeals = validateStep2Plan([
  {
    day: 1,
    breakfast: selectedMeal('b1', 'Egg Frittata'),
    lunch: selectedMeal('l1', 'Tuna Wrap'),
  },
], concepts, 3)
assert.equal(tooFewMeals.ok, false)
console.log(`PASS plan with fewer than 3 meals rejected: ${tooFewMeals.reason}`)

const noFirstBreakfast = validateStep2Plan([
  { day: 1, lunch: selectedMeal('l1', 'Tuna Wrap'), dinner: selectedMeal('d1', 'Rice Bowl') },
  { day: 2, breakfast: selectedMeal('b2', 'Cheese Omelette') },
], concepts, 3)
assert.equal(noFirstBreakfast.ok, false)
console.log(`PASS plan missing Day 1 breakfast rejected: ${noFirstBreakfast.reason}`)
