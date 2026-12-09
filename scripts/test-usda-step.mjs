import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { enrichPlanWithUsda } from '../shared/usdaNutrition.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const planDirectory = path.join(scriptDir, 'eval', 'out', 'prod-test')
dotenv.config({ path: path.resolve(scriptDir, '..', '.env.local') })

const servingsOptionIndex = process.argv.indexOf('--servings')
const servings = servingsOptionIndex >= 0 ? Number(process.argv[servingsOptionIndex + 1]) : 1
if (!Number.isInteger(servings) || servings < 1 || servings > 6) {
  throw new Error('Use --servings with an integer from 1 to 6')
}

const planOptionIndex = process.argv.indexOf('--plan')
const selectedPlan = planOptionIndex >= 0 ? process.argv[planOptionIndex + 1] : null

async function resolvePlanFilename(planName) {
  const entries = await fs.readdir(planDirectory, { withFileTypes: true })
  const available = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort()
  const isSafeName = typeof planName === 'string'
    && planName.length > 0
    && path.basename(planName) === planName
    && planName !== '.'
    && planName !== '..'
  const candidates = isSafeName
    ? [`${planName}-3d.json`, `${planName}-7d.json`, `${planName}.json`]
    : []
  const filename = candidates.find((candidate) => available.includes(candidate))
  if (filename) return filename

  throw new Error(
    `No matching plan file for "${planName}" in ${planDirectory}. `
    + `Available names: ${available.join(', ') || '(none)'}`,
  )
}
const selectedPlanFilename = selectedPlan !== null ? await resolvePlanFilename(selectedPlan) : null

const debugOptionIndex = process.argv.indexOf('--debug')
const debugMeals = debugOptionIndex >= 0
  ? (process.argv[debugOptionIndex + 1] || '').split(',').map((label) => label.trim()).filter(Boolean)
  : []
if (debugOptionIndex >= 0 && debugMeals.length === 0) {
  throw new Error('Provide one or more comma-separated meal labels after --debug')
}

function safeOutputText(value) {
  return String(value ?? '').replaceAll(String.fromCharCode(0x2014), '-')
}

function formatDebugNumber(value) {
  return Number.isFinite(value) ? value.toFixed(1) : 'n/a'
}

async function testPlan(filename) {
  const planPath = path.join(scriptDir, 'eval', 'out', 'prod-test', filename)
  const plan = JSON.parse(await fs.readFile(planPath, 'utf8'))
  let diagnostics
  const enrichedDays = await enrichPlanWithUsda(plan.days, {
    servings,
    log: (_message, details) => {
      diagnostics = details
    },
  })
  const resultsByIndex = new Map((diagnostics?.meals || []).map((meal) => [meal.i, meal]))
  const rows = []
  const debugRecordsByLabel = new Map()
  let index = 0

  for (let dayIndex = 0; dayIndex < plan.days.length; dayIndex += 1) {
    const day = plan.days[dayIndex]
    for (const slot of ['Breakfast', 'Lunch', 'Dinner']) {
      const oldMeal = day?.[slot]
      if (!oldMeal || typeof oldMeal !== 'object') continue
      const newMeal = enrichedDays[dayIndex]?.[slot]
      const detail = resultsByIndex.get(index)
      const label = `${day.day || ''} ${slot}`.trim()
      rows.push({
        day: safeOutputText(label),
        title: safeOutputText(oldMeal.title || ''),
        'old nutrition': safeOutputText(JSON.stringify(oldMeal.nutrition || {})),
        'new nutrition': safeOutputText(JSON.stringify(newMeal?.nutrition || {})),
        coverage: Number.isFinite(detail?.coverage) ? `${(detail.coverage * 100).toFixed(1)}%` : 'n/a',
        replaced: detail?.replaced ? 'yes' : 'no',
        reason: safeOutputText(detail?.reason || ''),
      })
      debugRecordsByLabel.set(label, {
        title: oldMeal.title || '',
        oldNutrition: oldMeal.nutrition || {},
        calculation: detail?.calculation,
      })
      index += 1
    }
  }

  const skipReason = diagnostics?.reason
    ? ` (skipped: ${safeOutputText(diagnostics.reason.replace(/[\r\n]+/g, ' '))})`
    : ''
  console.log(`\n${filename}${skipReason}`)
  const stageReason = diagnostics?.stageReason || diagnostics?.reason
  if (stageReason) {
    console.log(`stage failure: ${stageReason.replace(/[\r\n]+/g, ' ').replaceAll(String.fromCharCode(0x2014), '-')}`)
  }
  if (diagnostics?.gemini) {
    console.log(`Gemini model: ${diagnostics.gemini.model}; call time: ${diagnostics.gemini.durationMs} ms`)
  }
  console.table(rows)

  for (const label of debugMeals) {
    const record = debugRecordsByLabel.get(label)
    if (!record) {
      console.log(`\nDEBUG ${safeOutputText(label)}: meal label not found`)
      continue
    }

    console.log(`\nDEBUG ${safeOutputText(label)}: ${safeOutputText(record.title)}`)
    console.log(`Gemini servings: ${record.calculation?.servings ?? 'n/a'}; old nutrition: ${safeOutputText(JSON.stringify(record.oldNutrition))}`)
    const calculation = record.calculation
    if (!calculation) {
      console.log('Calculation details unavailable')
      continue
    }

    console.table(calculation.ingredients.map((item) => ({
      ingredient: safeOutputText(item.ingredient),
      usdaQuery: safeOutputText(item.usdaQuery),
      grams: item.grams,
      'USDA description': item.matched ? safeOutputText(item.description) : 'UNMATCHED',
      fdcId: item.fdcId ?? 'n/a',
      'kcal per 100g': formatDebugNumber(item.caloriesPer100g),
      'kcal contributed': formatDebugNumber(item.kcalContributed),
      match: item.matched ? 'matched' : item.grams <= 0 ? 'not looked up (0g)' : 'UNMATCHED',
    })))
    console.log(
      `Totals: ${formatDebugNumber(calculation.totalGrams)} g; `
      + `${formatDebugNumber(calculation.recipeCalories)} kcal recipe; `
      + `${formatDebugNumber(calculation.caloriesPerServing)} kcal per serving; `
      + `protein ${formatDebugNumber(calculation.proteinPerServing)} g, `
      + `carbs ${formatDebugNumber(calculation.carbsPerServing)} g, `
      + `fat ${formatDebugNumber(calculation.fatPerServing)} g`,
    )
  }
}

const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY)
const hasUsdaKey = Boolean(process.env.USDA_API_KEY)
console.log(`servings: ${servings}; flag: ${process.env.PLAN_USDA_ENABLED === 'true'}, gemini key: ${hasGeminiKey ? 'yes' : 'no'}, usda key: ${hasUsdaKey ? 'yes' : 'no'}`)

if (selectedPlanFilename) {
  await testPlan(selectedPlanFilename)
} else {
  await testPlan('r08-3d.json')
  await testPlan('r11-7d.json')
}
