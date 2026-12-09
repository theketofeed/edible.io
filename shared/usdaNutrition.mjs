import { createClient } from '@supabase/supabase-js'
import { GEMINI_MAX_OUTPUT_TOKENS } from './timeouts.mjs'

const USDA_SEARCH_URL = 'https://api.nal.usda.gov/fdc/v1/foods/search'
const STEP_TIMEOUT_MS = 30000
const GEMINI_ATTEMPT_TIMEOUT_MS = 10000
const GEMINI_RETRY_STATUSES = new Set([429, 500, 503])
const USDA_CONCURRENCY = 8
const NUTRIENT_IDS = {
  protein: 1003,
  fat: 1004,
  carbs: 1005,
  fiber: 1079,
  sugars: 2000,
  sodium: 1093,
}

const memoryCache = new Map()
let supabaseClient
let supabaseUnavailable = false

function getSupabase() {
  if (supabaseUnavailable) return null
  if (supabaseClient) return supabaseClient

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.VITE_SUPABASE_SERVICE_KEY
  if (!url || !key) {
    supabaseUnavailable = true
    return null
  }

  try {
    supabaseClient = createClient(url, key)
    return supabaseClient
  } catch {
    supabaseUnavailable = true
    return null
  }
}

function normalizeQuery(query) {
  return query.toLowerCase().trim().replace(/\s+/g, ' ')
}

function collectMeals(days) {
  const meals = []
  if (!Array.isArray(days)) return meals

  for (let dayIndex = 0; dayIndex < days.length; dayIndex += 1) {
    const day = days[dayIndex]
    if (!day || typeof day !== 'object' || Array.isArray(day)) continue
    for (const slot of ['Breakfast', 'Lunch', 'Dinner']) {
      const meal = day[slot]
      if (!meal || typeof meal !== 'object' || Array.isArray(meal)) continue
      meals.push({
        i: meals.length,
        dayIndex,
        slot,
        meal,
        title: typeof meal.title === 'string' ? meal.title : '',
        ingredients: Array.isArray(meal.ingredients) ? meal.ingredients.map(String) : [],
      })
    }
  }
  return meals
}

function logResult(log, replaced, total, reason, meals, stageReason = reason, extra = {}) {
  if (typeof log !== 'function') return
  const line = `[PlanPipeline] Step 4 USDA: replaced ${replaced} of ${total} meals${reason ? ` (skipped: ${reason})` : ''}`
  try {
    log(line, { replaced, total, reason: reason || null, stageReason: stageReason || null, meals, ...extra })
  } catch {
    // Logging must not make nutrition enrichment fail.
  }
}

function shortErrorBody(body, apiKey, prompt = '') {
  const safeBody = [apiKey, encodeURIComponent(apiKey), prompt]
    .filter(Boolean)
    .reduce((text, secret) => text.replaceAll(secret, '[redacted]'), String(body || ''))
    .replaceAll(String.fromCharCode(0x2014), '-')
  return safeBody.length > 200 ? `${safeBody.slice(0, 200)}...` : safeBody
}

function tokenSet(text) {
  return new Set(
    text.toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map((token) => {
        if (token.length > 5 && token.endsWith('oes')) return token.slice(0, -2)
        if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`
        if (token.length > 4 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1)
        return token
      }),
  )
}

function selectBestFood(query, foods) {
  const queryTokens = tokenSet(query)
  if (!queryTokens.size) return null

  let bestFood = null
  let bestScore = 0
  for (const food of foods) {
    if (!food || typeof food.description !== 'string') continue
    const foodTokens = tokenSet(food.description)
    let overlap = 0
    for (const token of queryTokens) {
      if (foodTokens.has(token)) overlap += 1
    }
    const score = overlap / queryTokens.size
    if (score > bestScore) {
      bestFood = food
      bestScore = score
    }
  }
  return bestScore >= 0.5 ? bestFood : null
}

function nutrientValue(nutrients, id) {
  const nutrient = nutrients.find((item) => item?.nutrientId === id)
  const value = Number(nutrient?.value)
  return Number.isFinite(value) && value >= 0 ? value : 0
}

function optionalNutrientValue(nutrients, id) {
  const nutrient = nutrients.find((item) => item?.nutrientId === id)
  const value = Number(nutrient?.value)
  return Number.isFinite(value) && value >= 0 ? value : undefined
}

function mapFoodNutrients(food) {
  const nutrients = Array.isArray(food.foodNutrients) ? food.foodNutrients : []
  const calories = optionalNutrientValue(nutrients, 1008)
    ?? optionalNutrientValue(nutrients, 2047)
    ?? optionalNutrientValue(nutrients, 2048)
    ?? 0
  return {
    calories,
    protein: nutrientValue(nutrients, NUTRIENT_IDS.protein),
    fat: nutrientValue(nutrients, NUTRIENT_IDS.fat),
    carbs: nutrientValue(nutrients, NUTRIENT_IDS.carbs),
    fiber: nutrientValue(nutrients, NUTRIENT_IDS.fiber),
    sodium: nutrientValue(nutrients, NUTRIENT_IDS.sodium),
    sugars: nutrientValue(nutrients, NUTRIENT_IDS.sugars),
  }
}

function validCachedResult(value) {
  if (!value || typeof value !== 'object') return value === null
  return value.nutrients && typeof value.nutrients === 'object'
    && Object.values(value.nutrients).every((number) => Number.isFinite(number) && number >= 0)
}

async function readPersistentCache(query, signal) {
  const supabase = getSupabase()
  if (!supabase) return undefined
  try {
    const { data, error } = await supabase
      .from('ingredient_usda_cache')
      .select('fdc_id, description, nutrients')
      .eq('normalized_query', query)
      .maybeSingle()
      .abortSignal(signal)
    if (error || !data) return undefined
    if (data.fdc_id === null) return null
    if (!validCachedResult({ nutrients: data.nutrients })) return undefined
    return {
      fdcId: data.fdc_id,
      description: data.description,
      nutrients: data.nutrients,
    }
  } catch {
    return undefined
  }
}

async function writePersistentCache(query, result, signal) {
  const supabase = getSupabase()
  if (!supabase) return
  try {
    await supabase
      .from('ingredient_usda_cache')
      .upsert({
        normalized_query: query,
        fdc_id: result?.fdcId ?? null,
        description: result?.description ?? null,
        nutrients: result?.nutrients ?? null,
      }, { onConflict: 'normalized_query' })
      .abortSignal(signal)
  } catch {
    // Persistent caching is optional.
  }
}

async function searchFood(query, apiKey, signal) {
  let response
  try {
    response = await fetch(`${USDA_SEARCH_URL}?api_key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        dataType: ['Foundation', 'SR Legacy'],
        pageSize: 5,
      }),
      signal,
    })
  } catch {
    throw new Error('USDA network request failed')
  }
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`USDA HTTP ${response.status}: ${shortErrorBody(body, apiKey) || 'request failed'}`)
  }

  const result = await response.json()
  const food = selectBestFood(query, Array.isArray(result.foods) ? result.foods : [])
  if (!food) return null
  return {
    fdcId: food.fdcId,
    description: food.description,
    nutrients: mapFoodNutrients(food),
  }
}

async function lookupFood(query, apiKey, signal) {
  const normalized = normalizeQuery(query)
  if (memoryCache.has(normalized)) return memoryCache.get(normalized)

  const persistentResult = await readPersistentCache(normalized, signal)
  if (persistentResult !== undefined) {
    memoryCache.set(normalized, persistentResult)
    return persistentResult
  }

  const result = await searchFood(query, apiKey, signal)
  memoryCache.set(normalized, result)
  await writePersistentCache(normalized, result, signal)
  return result
}

async function mapWithConcurrency(values, limit, callback) {
  const results = new Array(values.length)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (true) {
      const index = nextIndex
      nextIndex += 1
      if (index >= values.length) return
      results[index] = await callback(values[index])
    }
  })
  await Promise.all(workers)
  return results
}

function hasExactKeys(value, expected) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === expected.length
    && expected.every((key) => Object.prototype.hasOwnProperty.call(value, key))
}

function parseGeminiResponse(data, meals) {
  const candidate = data?.candidates?.[0]
  const finishReason = candidate?.finishReason || 'missing'
  const text = candidate?.content?.parts?.map((part) => part?.text || '').join('')
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`Gemini response handling failed: finishReason=${finishReason}; JSON parsed=no; validation=valid JSON required`)
  }
  const failValidation = (rule) => {
    throw new Error(`Gemini response handling failed: finishReason=${finishReason}; JSON parsed=yes; validation=${rule}`)
  }
  if (finishReason !== 'STOP') failValidation('finishReason must be STOP')
  if (!hasExactKeys(parsed, ['meals']) || !Array.isArray(parsed.meals) || parsed.meals.length !== meals.length) {
    failValidation('response must contain exactly one meals array entry per input meal')
  }

  const mealEntries = new Map()
  for (const entry of parsed.meals) {
    if (!hasExactKeys(entry, ['i', 'items'])) failValidation('meal entry must contain exactly i and items')
    if (!Number.isInteger(entry.i) || entry.i < 0 || entry.i >= meals.length) failValidation('meal index is not a valid input index')
    if (mealEntries.has(entry.i)) failValidation('meal indexes must be unique')
    if (!Array.isArray(entry.items)) failValidation('meal items must be an array')

    const expectedIngredients = meals[entry.i].ingredients
    if (entry.items.length !== expectedIngredients.length) failValidation('ingredient count does not match input')
    const itemIndexes = new Set()
    for (const item of entry.items) {
      if (!hasExactKeys(item, ['i', 'usdaQuery', 'grams'])) failValidation('ingredient item must contain exactly i, usdaQuery, and grams')
      if (!Number.isInteger(item.i) || item.i < 0 || item.i >= expectedIngredients.length) {
        failValidation('ingredient index is not a valid input index')
      }
      if (itemIndexes.has(item.i)) failValidation('ingredient indexes must be unique')
      if (typeof item.usdaQuery !== 'string' || !item.usdaQuery.trim() || item.usdaQuery.length > 120) {
        failValidation('usdaQuery must be a non-empty string of at most 120 characters')
      }
      if (!Number.isFinite(item.grams) || item.grams < 0 || item.grams > 1000000) {
        failValidation('grams must be between 0 and 1000000')
      }
      itemIndexes.add(item.i)
    }
    if (itemIndexes.size !== expectedIngredients.length) failValidation('ingredient indexes are incomplete')
    mealEntries.set(entry.i, entry)
  }
  return mealEntries
}

async function parseIngredients(meals, apiKey, signal) {
  const prompt = `Map every ingredient line in every meal to a generic USDA FoodData Central search name and estimate its grams for the full recipe quantities. Ingredient strings are the full recipe quantities. Estimate grams realistically for each unit, for example 1 cup diced carrots is about 130g and 1/2 cup raw white rice is about 90g. Return only JSON with this shape: {"meals":[{"i":0,"items":[{"i":0,"usdaQuery":"tomatoes, canned","grams":400}]}]}. Meal i is the supplied meal index. Item i is the ingredient index within that meal. Include exactly one item for every ingredient index. Use a plain generic food name for usdaQuery. Set grams to 0 for "to taste", water, garnish, or unmeasurable lines. Input: ${JSON.stringify(meals.map((meal) => ({
    i: meal.i,
    title: meal.title,
    ingredients: meal.ingredients.map((ingredient, i) => ({ i, ingredient })),
  })))}`

  const request = async (model) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`
    const generationConfig = {
      responseMimeType: 'application/json',
      maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS,
    }
    if (model.startsWith('gemini-3.')) {
      generationConfig.thinkingConfig = { thinkingLevel: 'minimal' }
    } else if (model.startsWith('gemini-2.5')) {
      generationConfig.temperature = 0
      generationConfig.thinkingConfig = { thinkingBudget: 0 }
    }
    let response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: 'Return only valid JSON with no markdown or commentary. Follow the requested schema exactly.' }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig,
        }),
        signal: AbortSignal.any([
          ...(signal ? [signal] : []),
          AbortSignal.timeout(GEMINI_ATTEMPT_TIMEOUT_MS),
        ]),
      })
    } catch (cause) {
      if (signal?.aborted) throw new Error('Gemini request aborted', { cause })
      if (cause?.name === 'TimeoutError') {
        throw new Error(`Gemini request timed out after ${GEMINI_ATTEMPT_TIMEOUT_MS / 1000} seconds`, { cause })
      }
      throw new Error('Gemini network request failed', { cause })
    }
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      const error = new Error(`Gemini HTTP ${response.status}: ${shortErrorBody(body, apiKey, prompt) || 'request failed'}`)
      error.retryable = GEMINI_RETRY_STATUSES.has(response.status)
      throw error
    }
    let data
    try {
      data = await response.json()
    } catch {
      throw new Error('Gemini response handling failed: finishReason=missing; JSON parsed=no; validation=valid response JSON required')
    }
    return {
      parsedMeals: parseGeminiResponse(data, meals),
      model: data?.modelVersion || model,
    }
  }

  const requestWithRetry = async (model) => {
    try {
      return await request(model)
    } catch (error) {
      if (signal?.aborted || !error.retryable) throw error
    }
    await waitBeforeRetry()
    return request(model)
  }

  const waitBeforeRetry = () => new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Gemini request aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, 1500)
    const onAbort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(new Error('Gemini request aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

  const primaryModel = process.env.GEMINI_USDA_MODEL || 'gemini-3.1-flash-lite'
  const fallbackModel = process.env.GEMINI_USDA_FALLBACK_MODEL || 'gemini-3.5-flash'
  const startedAt = performance.now()
  try {
    const result = await requestWithRetry(primaryModel)
    return { ...result, durationMs: Math.round(performance.now() - startedAt) }
  } catch (error) {
    if (signal?.aborted) throw error
  }

  const result = await requestWithRetry(fallbackModel)
  return { ...result, durationMs: Math.round(performance.now() - startedAt) }
}

function nutritionForMeal(meal, entry, itemResults, servings) {
  let totalGrams = 0
  let matchedGrams = 0
  const ingredients = new Array(meal.ingredients.length)
  const totals = {
    calories: 0,
    protein: 0,
    carbs: 0,
    fat: 0,
    fiber: 0,
    sodium: 0,
    sugars: 0,
  }

  for (const item of entry.items) {
    const result = item.grams > 0 ? itemResults.get(normalizeQuery(item.usdaQuery)) : null
    ingredients[item.i] = {
      ingredient: meal.ingredients[item.i],
      usdaQuery: item.usdaQuery,
      grams: item.grams,
      matched: Boolean(result?.nutrients),
      description: result?.description ?? null,
      fdcId: result?.fdcId ?? null,
      caloriesPer100g: result?.nutrients?.calories ?? null,
      kcalContributed: result?.nutrients
        ? result.nutrients.calories * item.grams / 100
        : 0,
    }
    if (item.grams <= 0) continue
    totalGrams += item.grams
    if (!result?.nutrients) continue
    matchedGrams += item.grams
    for (const key of Object.keys(totals)) {
      const per100g = result.nutrients[key]
      if (Number.isFinite(per100g) && per100g >= 0) {
        totals[key] += per100g * item.grams / 100
      }
    }
  }

  const coverage = totalGrams > 0 ? matchedGrams / totalGrams : 0
  const nutrition = {}
  const calculation = () => ({
    servings,
    ingredients,
    totalGrams,
    recipeCalories: totals.calories,
    caloriesPerServing: totals.calories / servings,
    proteinPerServing: nutrition.protein ?? null,
    carbsPerServing: nutrition.carbs ?? null,
    fatPerServing: nutrition.fat ?? null,
  })
  for (const [key, total] of Object.entries(totals)) {
    const perServing = total / servings
    if (!Number.isFinite(perServing) || perServing < 0) {
      return { coverage, nutrition: null, reason: `sanity rejected invalid ${key} value`, calculation: calculation() }
    }
    nutrition[key] = key === 'calories' || key === 'sodium'
      ? Math.round(perServing)
      : Math.round(perServing * 10) / 10
  }
  if (nutrition.calories < 200 || nutrition.calories > 900) {
    return {
      coverage,
      nutrition: null,
      reason: `sanity rejected calories ${nutrition.calories} outside 200-900`,
      calculation: calculation(),
    }
  }
  return { coverage, nutrition, calculation: calculation() }
}

function withNutrition(days, meals, parsedMeals, itemResults, servings) {
  const enriched = days.slice()
  const diagnostics = []
  let replaced = 0

  for (const meal of meals) {
    const entry = parsedMeals.get(meal.i)
    const { coverage, nutrition, reason, calculation } = nutritionForMeal(meal, entry, itemResults, servings)
    const isReplaced = coverage >= 0.8 && nutrition !== null
    const rejection = reason || (coverage < 0.8 ? `coverage ${(coverage * 100).toFixed(1)}% below 80%` : null)
    diagnostics.push({
      i: meal.i,
      title: meal.title,
      coverage,
      replaced: isReplaced,
      reason: rejection,
      oldNutrition: meal.meal.nutrition ?? null,
      calculation,
    })
    if (!isReplaced) continue

    const day = enriched[meal.dayIndex]
    enriched[meal.dayIndex] = {
      ...day,
      [meal.slot]: {
        ...meal.meal,
        nutrition,
      },
    }
    replaced += 1
  }
  return { days: enriched, diagnostics, replaced }
}

export async function enrichPlanWithUsda(days, options = {}) {
  const signal = options && typeof options === 'object' ? options.signal : undefined
  const log = options && typeof options === 'object' ? options.log : undefined
  const configuredServings = options && typeof options === 'object' ? options.servings : undefined
  const servings = Number.isInteger(configuredServings) && configuredServings >= 1 && configuredServings <= 6
    ? configuredServings
    : 1
  const meals = collectMeals(days)
  const skippedDiagnostics = meals.map((meal) => ({
    i: meal.i,
    title: meal.title,
    coverage: null,
    replaced: false,
  }))

  const controller = new AbortController()
  let timeout
  let parentAbort
  let activeStage = 'setup'
  let stopResolve
  const stopped = new Promise((resolve) => {
    stopResolve = resolve
  })
  const stop = (reason) => {
    if (!controller.signal.aborted) controller.abort()
    stopResolve({ reason })
  }

  try {
    if (signal?.aborted) {
      logResult(log, 0, meals.length, 'aborted', skippedDiagnostics)
      return days
    }
    if (signal) {
      parentAbort = () => stop(`aborted during ${activeStage}`)
      signal.addEventListener('abort', parentAbort, { once: true })
    }
    timeout = setTimeout(() => stop(`timeout after 30 seconds during ${activeStage}`), STEP_TIMEOUT_MS)

    const work = async () => {
      if (process.env.PLAN_USDA_ENABLED !== 'true') {
        return { skipped: 'PLAN_USDA_ENABLED is not true' }
      }
      const geminiKey = process.env.GEMINI_API_KEY
      const usdaKey = process.env.USDA_API_KEY
      if (!geminiKey) return { skipped: 'GEMINI_API_KEY missing' }
      if (!usdaKey) return { skipped: 'USDA_API_KEY missing' }
      if (meals.length === 0) return { skipped: 'no meals found' }

      activeStage = 'Gemini request and response handling'
      let geminiResult
      try {
        geminiResult = await parseIngredients(meals, geminiKey, controller.signal)
      } catch (error) {
        return { skipped: error instanceof Error ? error.message : 'Gemini request failed' }
      }
      const { parsedMeals } = geminiResult
      const uniqueQueries = [...new Set(meals.flatMap((meal) =>
        parsedMeals.get(meal.i).items
          .filter((item) => item.grams > 0)
          .map((item) => item.usdaQuery.trim()),
      ))]
      activeStage = 'USDA lookup'
      let succeeded = 0
      const failures = []
      const results = await mapWithConcurrency(uniqueQueries, USDA_CONCURRENCY, async (query) => {
        try {
          const result = await lookupFood(query, usdaKey, controller.signal)
          succeeded += 1
          return [normalizeQuery(query), result]
        } catch (error) {
          failures.push(error instanceof Error ? error.message : 'request failed')
          return [normalizeQuery(query), null]
        }
      })
      if (failures.length > 0) {
        const detail = failures[0]
        return {
          skipped: `USDA lookup failed: ${succeeded}/${uniqueQueries.length} unique queries succeeded; ${failures.length} failed; ${detail}`,
        }
      }
      const itemResults = new Map(results)
      return {
        parsedMeals,
        itemResults,
        gemini: { model: geminiResult.model, durationMs: geminiResult.durationMs },
      }
    }

    const result = await Promise.race([
      work().then((value) => ({ value })),
      stopped,
    ])
    if (result.reason) {
      logResult(log, 0, meals.length, result.reason, skippedDiagnostics)
      return days
    }
    if (result.value?.skipped) {
      logResult(log, 0, meals.length, result.value.skipped, skippedDiagnostics)
      return days
    }

    const enriched = withNutrition(days, meals, result.value.parsedMeals, result.value.itemResults, servings)
    const rejected = enriched.diagnostics.filter((meal) => meal.reason)
    const stageReason = rejected.length
      ? rejected.map((meal) => `meal ${meal.i + 1}: ${meal.reason}`).join('; ')
      : null
    logResult(log, enriched.replaced, meals.length, null, enriched.diagnostics, stageReason, {
      gemini: result.value.gemini,
    })
    return enriched.days
  } catch {
    const reason = controller.signal.aborted ? `aborted during ${activeStage}` : `${activeStage} failed: unexpected error`
    logResult(log, 0, meals.length, reason, skippedDiagnostics)
    return days
  } finally {
    clearTimeout(timeout)
    if (signal && parentAbort) signal.removeEventListener('abort', parentAbort)
  }
}
