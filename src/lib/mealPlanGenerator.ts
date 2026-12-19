import Tesseract from 'tesseract.js'
import { track, Events } from './analytics'
import type { DietType, GenerateMealPlanParams, MealPlanResult, DayMeals, Meal, OcrResult } from '../utils/types'
import { extractGroceryItems, cleanGroceryList } from '../utils/grocery'
import { TIMEOUTS, claudePlanConfig, PIPELINE_FRONTEND_MS } from '../../shared/timeouts.mjs'
import { cleanMealTitle } from './mealTitle'
import { SAMPLE_PLAN } from '../utils/samplePlan'
import { countMeals } from './planCover'

// ─── Config ───────────────────────────────────────────────────────────────────

// ─── Diet Rules (concise) ─────────────────────────────────────────────────────
const DIET_RULES: Record<DietType, string> = {
  Keto: 'High fat (70%), moderate protein (25%), net carbs <30g/day. NO bread, pasta, rice, beans, starchy veg, or sugary fruit.',
  Paleo: 'Meats, veggies, fruits, nuts, olive oil ONLY. NO grains, legumes, dairy, refined sugar, or processed foods.',
  Vegan: '100% plant-based. NO meat, fish, eggs, dairy, or honey.',
  Vegetarian: 'NO meat or fish. Eggs and dairy are fine.',
  'Low-Carb': 'Protein + veggies + healthy fats. NO bread, pasta, rice, or sugary items.',
  'High-Protein': 'Every meal must have a strong protein source. Minimize empty carbs.',
  Balanced: 'Balanced protein, complex carbs, and healthy fats. Variety across the week.',
  Mediterranean: 'Olive oil, fish, whole grains, legumes, veggies, fruit, nuts. Limit red meat.',
}

// ─── OCR ──────────────────────────────────────────────────────────────────────
export async function runOcrOnFile(file: File): Promise<OcrResult> {
  const { data } = await Tesseract.recognize(file, 'eng', {
    logger: (m) => {
      if (m.status === 'recognizing text') {
        console.log(`[OCR] ${(m.progress * 100).toFixed(0)}%`)
      }
    }
  } as any)
  const rawText = data.text ?? ''
  const items = extractGroceryItems(rawText)
  return { items, rawText, confidence: data.confidence }
}

// ─── Pantry staples (always available) ───────────────────────────────────────
export const PANTRY_STAPLES = [
  'olive oil', 'vegetable oil', 'butter', 'salt', 'black pepper', 'garlic powder',
  'onion powder', 'paprika', 'cumin', 'oregano', 'basil', 'thyme', 'cinnamon',
  'lemon juice', 'lime juice', 'vinegar', 'soy sauce', 'garlic', 'onion',
  'all-purpose flour', 'cornstarch', 'sugar', 'water', 'chicken broth', 'vegetable broth',
]

// ─── Diet-specific forbidden items ───────────────────────────────────────────
const DIET_FORBIDDEN: Partial<Record<DietType, string[]>> = {
  Keto: ['bread', 'pasta', 'rice', 'potato', 'beans', 'tortilla', 'apple', 'banana', 'grapes', 'oats'],
  Paleo: ['bread', 'pasta', 'rice', 'beans', 'peanut', 'milk', 'cheese', 'yogurt', 'butter'],
  Vegan: ['chicken', 'beef', 'pork', 'turkey', 'fish', 'salmon', 'tuna', 'shrimp', 'egg', 'eggs', 'milk', 'cheese', 'yogurt', 'butter', 'honey'],
  Vegetarian: ['chicken', 'beef', 'pork', 'turkey', 'fish', 'salmon', 'tuna', 'shrimp'],
  'Low-Carb': ['bread', 'pasta', 'rice', 'potato', 'tortilla', 'oats', 'sugar', 'honey'],
}

// ─── Prompt Builder (lean & focused) ─────────────────────────────────────────
function buildPrompt(items: string[], diet: DietType, days: number, servings: number): string {
  const itemsList = items.map((item, i) => `${i + 1}. ${item}`).join('\n')
  const dietRule = DIET_RULES[diet]
  const forbidden = DIET_FORBIDDEN[diet]
  const forbiddenNote = forbidden?.length
    ? `\nFORBIDDEN for ${diet}: ${forbidden.join(', ')}`
    : ''

  // A) Task A (approved): 7-day plans tighten only per-meal DEPTH (instruction
  // steps + tips), keeping the format, measured ingredients and full nutrition
  // intact. This cuts ~20-25% of output tokens on the largest cases without
  // touching 1-5 day output quality.
  const requirements = days === 7
    ? `Requirements per recipe (compact — 7 days must fit a tight output budget):
- 3-5 concise instruction steps (last step always "ENJOY!❤️")
- Every ingredient MUST include a specific quantity and unit (e.g. '2 large eggs', '1 tbsp olive oil', '200g chicken breast', '1/2 tsp paprika'). Never list a bare ingredient name without a measurement.
- Include 1 specific chef tip per recipe — timing, temperature, texture cue, or common mistake to avoid. No generic freshness advice.
- Realistic nutrition data
- Use ingredients creatively — combine them with pantry staples`
    : `Requirements per recipe:
- 4-7 detailed instruction steps (last step always "ENJOY!❤️")
- Every ingredient MUST include a specific quantity and unit (e.g. '2 large eggs', '1 tbsp olive oil', '200g chicken breast', '1/2 tsp paprika'). Never list a bare ingredient name without a measurement.
- Chef tips must be specific to the exact technique used in THIS recipe. Never use generic freshness advice like 'use fresh X for best flavor'. Instead give technique tips like timing, temperature, texture cues, or common mistakes to avoid for this specific dish.
- Realistic nutrition data
- Use ingredients creatively — combine them with pantry staples`

  return `You are a Michelin-star meal planning chef. Create a ${days}-day ${diet} meal plan.

DIET RULE: ${dietRule}${forbiddenNote}
Servings per meal: ${servings}.

GROCERY LIST (use ONLY these + basic pantry staples like salt, pepper, oil, garlic):
${itemsList}

Write ingredient quantities for exactly ${servings} servings per meal. Nutrition values must be per serving.

CRITICAL CULINARY RULES:
1. Create COHESIVE, REALISTIC meals. Do NOT just throw random ingredients together (e.g., no "Apple and Egg Breakfast" or "Banana Chicken"). If the ingredients don't naturally go together, rely heavily on the pantry staples to bridge them or separate them (e.g., eat the apple as a side).
2. Only use ingredients from the list above + pantry staples. Do NOT add salmon, chickpeas, feta, mushrooms, or any ingredient not listed.
3. Use the shortest conventional title that identifies the main ingredients and dish form. Use a cooking method (roasted, pan-seared, baked, steamed, stir-fried, slow-cooked) only when that is how the dish is actually cooked. Use an ingredient or sauce descriptor (garlic, lemon, tomato, cream sauce) only when that ingredient or sauce is in the recipe. Use "Creamy" only when the dish truly has a cream, yogurt, cheese, or nut-butter sauce element. Never use mood, taste, temperature, texture, or quality words such as warm, savory, hearty, delicious, comforting, golden, zesty, juicy, tender, crispy, fluffy, flavorful, spiced, or cheesy. Never use words about when or how a meal was made or reused, such as leftover, leftovers, next-day, reheated, or meal-prep. If a meal reuses an earlier meal, name it as a normal dish. Do not repeat a descriptor word across titles in one plan.
   Bad: "Warm Lentil and Spinach Soup". Good: "Lentil and Spinach Soup".
   Bad: "Hearty Beef and Barley Stew". Good: "Beef and Barley Stew".
   Bad: "Savory Mushroom Pasta". Good: "Mushroom Pasta".
   Bad: "Leftover Roasted Pork and Apple Salad". Good: "Roasted Pork and Apple Salad".
4. Meals must make sense for their time of day (Breakfast, Lunch, Dinner).

Return ONLY valid JSON (no markdown, no commentary):
If ingredients are insufficient to create a meaningful meal for a slot, use null for that slot instead of a placeholder name. Never output a meal named literally 'Lunch', 'Dinner', or 'Breakfast'; these are placeholders and are not acceptable meal names.
{
  "totalDays": ${days},
  "days": [
    {
      "day": "Day 1",
      "Breakfast": {
        "title": "Plain Recipe Title",
        "instructions": ["Step 1", "Step 2", "ENJOY!❤️"],
        "ingredients": ["ingredient 1", "ingredient 2"],
        "tips": ["Chef tip specific to this recipe"],
        "prepTime": 10,
        "cookTime": 15,
        "totalTime": 25,
        "nutrition": { "calories": 350, "protein": 20, "carbs": 40, "fat": 12, "fiber": 5, "sodium": 480, "sugars": 6 }
      },
      "Lunch": { ... },
      "Dinner": { ... }
    }
  ]
}

${requirements}`
}

// ─── Response coercion ────────────────────────────────────────────────────────
function coerceMeal(meal: any, fallbackTitle: string, servings: number, context: string = ''): Meal {
  if (!meal || typeof meal !== 'object' || !meal.title) {
    return {
      title: fallbackTitle,
      servings,
      prepTime: 10,
      cookTime: 10,
      totalTime: 20,
      instructions: ['Prepare ingredients.', 'Cook until done.', 'ENJOY!❤️'],
      ingredients: [],
    }
  }

  let instructions: string[] = []
  if (Array.isArray(meal.instructions)) {
    instructions = meal.instructions.map(String)
  } else if (typeof meal.instructions === 'string') {
    instructions = meal.instructions.split('\n').map((s: string) => s.trim().replace(/^\d+\.\s*/, '')).filter(Boolean)
  }

  if (!instructions.some(s => s.includes('ENJOY!'))) {
    instructions.push('ENJOY!❤️')
  }
  if (instructions.length === 0) {
    instructions = ['Prepare and cook ingredients.', 'ENJOY!❤️']
  }

  const tips = Array.isArray(meal.tips) ? meal.tips.map(String) : []
  const ingredients = Array.isArray(meal.ingredients) ? meal.ingredients.map(String) : []

  const baseMeal: Meal = {
    title: cleanMealTitle(String(meal.title)),
    servings,
    prepTime: Number(meal.prepTime) || 5,
    cookTime: Number(meal.cookTime) || 10,
    totalTime: Number(meal.totalTime) || (Number(meal.prepTime) || 5) + (Number(meal.cookTime) || 10),
    instructions,
    ingredients,
    tips: tips.length > 0 ? tips : undefined,
  }

  if (meal.nutrition && typeof meal.nutrition === 'object') {
    const nutritionValue = (value: any, fallback: number) =>
      value !== undefined && value !== null && !(typeof value === 'string' && value.trim() === '')
        && Number.isFinite(Number(value))
        ? Number(value)
        : fallback
    baseMeal.nutrition = {
      calories: nutritionValue(meal.nutrition.calories, 400),
      protein: nutritionValue(meal.nutrition.protein, 20),
      carbs: nutritionValue(meal.nutrition.carbs, 40),
      fat: nutritionValue(meal.nutrition.fat, 15),
      fiber: meal.nutrition.fiber !== undefined ? Number(meal.nutrition.fiber) : undefined,
      sodium: meal.nutrition.sodium !== undefined ? Number(meal.nutrition.sodium) : undefined,
      sugars: meal.nutrition.sugars !== undefined ? Number(meal.nutrition.sugars) : undefined,
    }
  }

  return baseMeal
}

function coerceDaysStructure(raw: any, servings = 1): { totalDays: number; days: DayMeals[] } {
  if (!raw) return { totalDays: 0, days: [] }

  const rawDays = Array.isArray(raw.days) ? raw.days : []
  const fallbackNames = ['Day 1', 'Day 2', 'Day 3', 'Day 4', 'Day 5', 'Day 6', 'Day 7']

  const PLACEHOLDER_NAMES = ['breakfast', 'lunch', 'dinner']

  function isValidMeal(meal: any): boolean {
    if (!meal || typeof meal !== 'object' || !meal.title) return false
    const titleLower = String(meal.title).trim().toLowerCase()
    if (PLACEHOLDER_NAMES.includes(titleLower)) return false
    if ((meal.nutrition?.calories ?? 0) === 0 && (meal.ingredients?.length ?? 0) === 0) return false
    return true
  }

  const days: DayMeals[] = []

  for (let idx = 0; idx < Math.min(rawDays.length, 7); idx++) {
    const d = rawDays[idx]

    const breakfast = isValidMeal(d?.Breakfast) ? coerceMeal(d.Breakfast, 'Breakfast', servings) : null
    const lunch = isValidMeal(d?.Lunch) ? coerceMeal(d.Lunch, 'Lunch', servings) : null
    const dinner = isValidMeal(d?.Dinner) ? coerceMeal(d.Dinner, 'Dinner', servings) : null

    // If breakfast itself is invalid, stop here
    if (!breakfast) break

    const dayMeals: DayMeals = {
      day: d?.day || fallbackNames[idx],
      Breakfast: breakfast,
      Lunch: lunch ?? undefined,
      Dinner: lunch && dinner ? dinner : undefined,
    }

    days.push(dayMeals)

    // Stop generating further days if lunch or dinner ran out
    if (!lunch || !dinner) break
  }

  return {
    totalDays: Math.max(1, days.length),
    days,
  }
}

// ─── Validation ───────────────────────────────────────────────────────────────
function validatePlan(plan: { days: DayMeals[] }, allowedItems: string[]): boolean {
  let violations = 0

  for (const day of plan.days) {
    for (const mealType of ['Breakfast', 'Lunch', 'Dinner'] as const) {
      const meal = day[mealType]
      if (!meal) continue
      for (const ingredient of meal.ingredients) {
        const lower = ingredient.toLowerCase()
        const isAllowed =
          allowedItems.some(a => lower.includes(a.toLowerCase()) || a.toLowerCase().includes(lower)) ||
          PANTRY_STAPLES.some(s => lower.includes(s))
        if (!isAllowed) violations++
      }
    }
  }

  if (violations > 5) {
    console.warn(`[Validation] ${violations} ingredient violations — rejecting plan`)
    return false
  }
  return true
}

// ─── AI Callers ───────────────────────────────────────────────────────────────
function stripMarkdownJsonFence(text: string): string {
  if (typeof text !== 'string') return ''

  return text
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim()
}

async function callClaude(prompt: string, days: number, servings: number): Promise<{ totalDays: number; days: DayMeals[] } | null> {
  console.log('[Claude] Calling backend proxy...')
  const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3001'
  // B-lite: the whole pipe uses one per-plan-size budget derived from the same
  // shared claudePlanConfig() the backend computes from — the frontend timer and
  // the backend's per-attempt timeout scale with effectiveDays. max_tokens is a
  // SINGLE shared ceiling (CLAUDE_MAX_TOKENS = 16384) for every plan size: it's
  // a cap, not a target, so it can never truncate a legitimate plan.
  // Small plans get a short tight budget; large (6-7 day) plans get 145s + room.
  const plan = claudePlanConfig(days)
  console.log(`[Claude] Frontend timeout: ${plan.frontendTimeoutMs}ms (backend ${plan.attemptTimeoutMs}ms + ${plan.frontendTimeoutMs - plan.attemptTimeoutMs}ms margin)`)
  try {
    const response = await fetch(`${backendUrl}/api/claude`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, days }),
      // This timer wraps ONLY the /api/claude fetch, not the Groq fallback:
      // once Claude fails, callGroq() starts a fresh GROQ_FRONTEND_MS timer.
      // frontendTimeoutMs = backend attempt timeout for this size + margin, so
      // the browser never aborts a response the backend would have delivered.
      signal: AbortSignal.timeout(plan.frontendTimeoutMs),
    })

    if (!response.ok) {
      console.error(`[Claude] Backend returned non-ok status: ${response.status}`)
      throw new Error(`Backend HTTP ${response.status}`)
    }

    const json = await response.json()
    
    let content: string
    if (json.content && Array.isArray(json.content)) {
      const textBlock = json.content.find((b: any) => b.type === 'text')
      content = textBlock?.text || json.content[0]?.text || ''
    } else if (typeof json.content === 'string') {
      content = json.content
    } else {
      content = ''
    }
    
    if (!content) {
      console.warn('[Claude] Empty response content')
      return null
    }

    const cleaned = stripMarkdownJsonFence(content)
    const parsed = JSON.parse(cleaned)
    const result = coerceDaysStructure(parsed, servings)
    console.log('[Claude] ✅ Success —', result.days.length, 'days')
    return result
  } catch (err) {
    console.error('[Claude] ❌ Failed:', err?.message || String(err))
    return null
  }
}

async function callPipeline(items: string[], diet: DietType, days: number, servings: number, progressId?: string): Promise<{ totalDays: number; days: DayMeals[] } | null> {
  console.log(`[Pipeline] Calling backend pipeline with ${items.length} items for ${days} days`)
  const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3001'

  try {
    const response = await fetch(`${backendUrl}/api/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items, diet, days, servings, progressId }),
      signal: AbortSignal.timeout(PIPELINE_FRONTEND_MS),
    })

    if (!response.ok) {
      console.error(`[Pipeline] Backend returned non-ok status: ${response.status}`)
      return null
    }

    const json = await response.json()
    if (json?.error) {
      console.error(`[Pipeline] Backend error: ${json.error}`)
      return null
    }

    console.log('[Pipeline] Received plan')
    return json as { totalDays: number; days: DayMeals[] }
  } catch (err) {
    console.error('[Pipeline] Failed:', err?.message || String(err))
    return null
  }
}

async function callGemini(prompt: string, days: number, servings: number): Promise<{ totalDays: number; days: DayMeals[] } | null> {
  console.log('[Gemini] Calling backend proxy...')
  const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3001'

  try {
    const response = await fetch(`${backendUrl}/api/gemini`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, days }),
      // Own fresh timer (backend 60s + 15s margin), independent of the Groq timer
      // so Gemini never eats into Groq's budget when it falls through.
      signal: AbortSignal.timeout(TIMEOUTS.GEMINI_FRONTEND_MS), // 75s
    })

    if (!response.ok) {
      console.error(`[Gemini] Backend returned non-ok status: ${response.status}`)
      throw new Error(`Backend HTTP ${response.status}`)
    }

    const json = await response.json()

    let content: string
    if (json.content && Array.isArray(json.content)) {
      const textBlock = json.content.find((b: any) => b.type === 'text')
      content = textBlock?.text || json.content[0]?.text || ''
    } else if (typeof json.content === 'string') {
      content = json.content
    } else {
      content = ''
    }

    if (!content) {
      console.warn('[Gemini] Empty response content')
      return null
    }

    const cleaned = stripMarkdownJsonFence(content)
    const parsed = JSON.parse(cleaned)
    const result = coerceDaysStructure(parsed, servings)
    console.log('[Gemini] ✅ Success —', result.days.length, 'days')
    return result
  } catch (err) {
    console.error('[Gemini] ❌ Failed:', err?.message || String(err))
    return null
  }
}

async function callGroq(prompt: string, servings: number): Promise<{ totalDays: number; days: DayMeals[] } | null> {
  console.log('[Groq] Calling backend proxy...')
  const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3001'

  try {
    const res = await fetch(`${backendUrl}/api/groq`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: 'You output JSON only. No markdown fences. No commentary.' },
          { role: 'user', content: prompt },
        ],
        purpose: 'meal_plan',
      }),
      // Aligned above the backend ceiling (GROQ_BACKEND_MS = 25s) so the
      // browser never cuts off a slow-but-valid large-plan response.
      signal: AbortSignal.timeout(TIMEOUTS.GROQ_FRONTEND_MS), // 30s
    })

    if (!res.ok) throw new Error(`Groq HTTP ${res.status}`)

    const json = await res.json()
    const content = json.choices?.[0]?.message?.content
    if (!content) throw new Error('Missing content in Groq response')

    // Strip markdown code fences if present (validator was removed on backend)
    const cleaned = stripMarkdownJsonFence(content)
    const parsed = JSON.parse(cleaned)
    const result = coerceDaysStructure(parsed, servings)
    console.log('[Groq] ✅ Success —', result.days.length, 'days')
    return result
  } catch (err) {
    console.error('[Groq] ❌', err)
    return null
  }
}

// ─── Diet item filter ─────────────────────────────────────────────────────────
function filterItemsByDiet(items: string[], diet: DietType): string[] {
  const forbidden = DIET_FORBIDDEN[diet]
  if (!forbidden?.length) return items

  return items.filter(item => {
    const lower = item.toLowerCase()
    return !forbidden.some(f => lower.includes(f))
  })
}

// ─── Main export ──────────────────────────────────────────────────────────────
export async function generateMealPlan(params: GenerateMealPlanParams): Promise<MealPlanResult> {
  const { items, diet, sourceText, days, servings = 1, estimatedMeals, progressId, onStep } = params

  console.log('[Generator] Starting generation — items:', items.length, 'diet:', diet, 'days:', days)

  if (!items.length) {
    throw new Error('No grocery items found. Try a clearer photo.')
  }

  if (import.meta.env.DEV) {
    const mockPlan = new URLSearchParams(window.location.search).get('mockPlan')
    if (mockPlan === '40' || mockPlan === 'fail' || mockPlan === '2') {
      const delaySeconds = mockPlan === '40' ? 40 : mockPlan === '2' ? 2 : 10
      const firstHalfSeconds = Math.floor(delaySeconds / 2)
      onStep?.(0)
      await new Promise(resolve => window.setTimeout(resolve, firstHalfSeconds * 1000))
      onStep?.(1)
      await new Promise(resolve => window.setTimeout(resolve, (delaySeconds - firstHalfSeconds) * 1000))
      if (mockPlan === 'fail') {
        throw new Error('Mock meal plan generation failed.')
      }

      const mockedPlan: MealPlanResult = {
        ...SAMPLE_PLAN,
        sourceItems: items,
        sourceText,
        diet,
        totalDays: 2,
        days: SAMPLE_PLAN.days.slice(0, 2),
      }
      const actualMeals = countMeals(mockedPlan)
      const daysRequested = days ?? mockedPlan.totalDays
      track(Events.PLAN_GENERATED_SUCCESS, {
        diet,
        duration: mockedPlan.totalDays,
        source: 'mock',
        estimated_meals: estimatedMeals ?? null,
        actual_meals: actualMeals,
        servings,
        days_requested: daysRequested,
        ended_early: actualMeals < daysRequested * 3,
      })
      return mockedPlan
    }
  }

  // Clean and filter items
  const cleanedItems = cleanGroceryList(items)
  const dietItems = filterItemsByDiet(cleanedItems, diet)
  const effectiveItems = dietItems.length >= 3 ? dietItems : cleanedItems

  // Determine days
  const requestedDays = days || Math.max(2, Math.min(7, Math.floor(effectiveItems.length / 3)))
  const effectiveDays = Math.max(1, Math.min(7, requestedDays))

  console.log('[Generator] Using', effectiveItems.length, 'items for', effectiveDays, 'days')

  onStep?.(0) // Step 0 — Building meal combinations

  const prompt = buildPrompt(effectiveItems, diet, effectiveDays, servings)

  let result: { totalDays: number; days: DayMeals[] } | null = null
  let fromPipeline = false

  const pipelinePlan = await callPipeline(effectiveItems, diet, effectiveDays, servings, progressId)
  if (pipelinePlan) {
    const coercedPipeline = coerceDaysStructure(pipelinePlan, servings)
    if (coercedPipeline.days.length) {
      result = coercedPipeline
      fromPipeline = true
    } else {
      console.warn('[Generator] Pipeline returned no usable days')
    }
  }

  if (!result || !result.days.length) {
    console.log('[Generator] Pipeline unusable, trying legacy chain')
    // Try Claude first, then Gemini, then Groq (last resort)
    onStep?.(1)
    result = await callClaude(prompt, effectiveDays, servings)

    if (!result || !result.days.length) {
      console.log('[Generator] 🔄 Claude returned no result — trying Gemini')
      onStep?.(1) // Gemini fallback kicking in — advance bar
      result = await callGemini(prompt, effectiveDays, servings)

      if (!result || !result.days.length) {
        console.log('[Generator] 🔄 Gemini returned no result — triggering Groq fallback')
        onStep?.(1) // Groq fallback kicking in — advance bar
        result = await callGroq(prompt, servings)
      } else {
        console.log('[Generator] ✅ Gemini succeeded')
      }
    } else {
      console.log('[Generator] ✅ Claude succeeded')
      onStep?.(1) // Claude succeeded
    }
  } else {
    onStep?.(1) // Pipeline succeeded
  }

  // All providers failed — throw so UI can show retry
  if (!result || !result.days.length) {
    throw new Error('AI_UNAVAILABLE')
  }

  // Validate ingredient usage (soft check)
  const isValid = validatePlan(result, effectiveItems)
  if (fromPipeline) {
    console.log(`[Generator] Pipeline validation result: ${isValid ? 'pass' : 'fail'} (logged only, no retry)`)
  } else if (!isValid) {
    // Try once more with Gemini (it can complete large plans — Groq's 6144 cap cannot)
    console.warn('[Generator] Plan failed validation — retrying with Gemini...')
    const retryResult = await callGemini(prompt, effectiveDays, servings)
    if (retryResult && retryResult.days.length) {
      result = retryResult
    }
    // If still invalid, continue anyway — better than nothing
  }

  console.log('[Generator] ✅ Done —', result.days.length, 'days generated')

  const duration = effectiveDays
  const actualMeals = countMeals(result)
  track(Events.PLAN_GENERATED_SUCCESS, {
    diet,
    duration,
    source: fromPipeline ? 'pipeline' : 'fallback',
    estimated_meals: estimatedMeals ?? null,
    actual_meals: actualMeals,
    servings,
    days_requested: effectiveDays,
    ended_early: actualMeals < effectiveDays * 3,
  })

  return {
    sourceItems: items,
    sourceText,
    diet,
    totalDays: result.days.length,
    days: result.days,
  }
}
