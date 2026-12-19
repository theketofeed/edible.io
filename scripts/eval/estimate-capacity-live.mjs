import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { estimateGroceryCapacity } from '../../shared/usdaNutrition.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.resolve(scriptDir, '..', '..', '.env.local') })
process.env.SUPABASE_URL = ''
process.env.VITE_SUPABASE_URL = ''
process.env.SUPABASE_SERVICE_KEY = ''
process.env.VITE_SUPABASE_SERVICE_KEY = ''

const lists = [
  {
    name: 'ALDI',
    items: [
      'Chicken thighs 3 lb', 'Ground turkey 19.2 oz', 'Eggs large 12 ct', 'Spaghetti 32 oz',
      'Black beans 2 cans', 'Diced tomatoes 2 cans', 'Tomato sauce', 'Yellow onions 3 lb',
      'Garlic 3 bulbs', 'Frozen broccoli 2 x 12 oz', 'Shredded cheddar 16 oz', 'Flour tortillas 10 ct',
    ],
  },
  {
    name: '23 items, no quantities',
    items: [
      'eggs', 'chicken breast', 'Greek yogurt', 'cottage cheese', 'canned tuna', 'salmon',
      'turkey mince', 'shrimp', 'blueberries', 'broccoli', 'spinach', 'bell peppers',
      'avocado', 'sweet potato', 'brown rice', 'oats', 'olive oil', 'garlic', 'strawberries',
      'orange juice', 'lemon', 'cucumber', 'bananas',
    ],
  },
  { name: 'Simple list', items: ['eggs', 'bread', 'milk'] },
  {
    name: 'Nigerian list',
    items: [
      'egusi 1 cup', 'garri 1 kg', 'stockfish 2 pieces', 'smoked fish 500 g',
      'palm oil 1 litre', 'ugu 2 bunches', 'yam 2 tubers', 'plantain 4',
      'crayfish 100 g', 'onions 4', 'tatashe 5', 'ofada rice 2 kg', 'maggi 10 cubes',
    ],
  },
]

const originalFetch = globalThis.fetch
let geminiCalls = 0
globalThis.fetch = async (...args) => {
  if (String(args[0]).includes('generativelanguage.googleapis.com')) geminiCalls += 1
  return originalFetch(...args)
}

function getDays(totalKcal, servings) {
  const meals = totalKcal * 0.8 / (600 * servings)
  const autoDays = Math.min(7, Math.max(1, Math.round(meals / 3)))
  const selectableDays = [3, 5, 7].filter(days => meals >= 0.5 * 3 * days)
  return { autoDays, maxSelectableDays: selectableDays.length ? Math.max(...selectableDays) : null }
}

function isImplausible(item) {
  if (item.role === 'pantry') return false
  const name = item.name.toLowerCase()
  const categoryMismatch = (
    (/\b(egg|eggs)\b/.test(name) && (item.kcalPer100g < 80 || item.kcalPer100g > 400))
    || (/\b(chicken|turkey|tuna|salmon|fish|shrimp|crayfish|stockfish|beef|pork)\b/.test(name)
      && (item.kcalPer100g < 50 || item.kcalPer100g > 650))
    || (/\bchicken\b/.test(name) && item.kcalPer100g > 400)
    || (/\b(spinach|ugu|waterleaf|lettuce)\b/.test(name) && item.kcalPer100g > 100)
    || (/\b(egusi|garri|rice|pasta|spaghetti|oats|flour|grain)\b/.test(name)
      && (item.kcalPer100g < 100 || item.kcalPer100g > 650))
  )
  return item.grams <= 0 || item.grams > 10000 || item.kcalPer100g <= 0
    || item.kcalPer100g > 800 || categoryMismatch
}

if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is required for the free live evaluation')

for (const list of lists) {
  const result = await estimateGroceryCapacity(list.items)
  console.log(`\n${list.name}${result.ok ? '' : ' (estimate failed)'}`)
  console.table(result.items.map(item => ({
    name: item.name,
    tag: item.tag,
    grams: item.grams,
    kcalPer100g: item.kcalPer100g,
    source: item.source,
    role: item.role,
    flag: isImplausible(item) ? 'CHECK: implausible amount or calories' : '',
  })))
  console.log(`totalKcal: ${result.totalKcal}`)
  for (const servings of [1, 2, 4, 6]) {
    const { autoDays, maxSelectableDays } = getDays(result.totalKcal, servings)
    console.log(`servings ${servings}: Auto up to ${autoDays} days; max selectable option ${maxSelectableDays ?? 'none'}`)
  }
}

globalThis.fetch = originalFetch
console.log(`Gemini calls made: ${geminiCalls}`)
