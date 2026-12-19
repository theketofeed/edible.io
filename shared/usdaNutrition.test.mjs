import { afterEach, describe, expect, it, vi } from 'vitest'
import { estimateGroceryCapacity } from './usdaNutrition.mjs'

function geminiResponse(items, overrides = {}) {
  return {
    candidates: [{
      finishReason: 'STOP',
      content: {
        parts: [{
          text: JSON.stringify({
            items: items.map((name, i) => ({
              i,
              usdaQuery: name,
              grams: 100,
              kcalPer100g: 100,
              role: 'main',
              tag: 'other',
              ...overrides[name],
            })),
          }),
        }],
      },
    }],
  }
}

function geminiFetch(items, overrides = {}) {
  return vi.fn(async (_url, options) => {
    const body = JSON.parse(options.body)
    const prompt = body.contents[0].parts[0].text
    const input = JSON.parse(prompt.slice(prompt.lastIndexOf('Input: ') + 7))
    return new Response(JSON.stringify(geminiResponse(input.map(item => item.name), overrides)), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('estimateGroceryCapacity', () => {
  it('keeps valid tags and defaults missing or invalid tags to other', async () => {
    const items = ['capacity-tag-meat', 'capacity-tag-invalid', 'capacity-tag-missing']
    vi.stubGlobal('fetch', geminiFetch(items, {
      'capacity-tag-meat': { tag: 'meat' },
      'capacity-tag-invalid': { tag: 'not-a-tag' },
      'capacity-tag-missing': { tag: undefined },
    }))

    const result = await estimateGroceryCapacity(items, { geminiApiKey: 'test-key' })

    expect(result.items.map(item => item.tag)).toEqual(['meat', 'other', 'other'])
  })

  it('is additive when estimating a list in one request or separate parts', async () => {
    const items = ['capacity-add-a', 'capacity-add-b', 'capacity-add-c', 'capacity-add-d']
    vi.stubGlobal('fetch', geminiFetch(items))
    const whole = await estimateGroceryCapacity(items, { geminiApiKey: 'test-key' })

    vi.stubGlobal('fetch', geminiFetch(items.slice(0, 2)))
    const first = await estimateGroceryCapacity(items.slice(0, 2), { geminiApiKey: 'test-key' })
    vi.stubGlobal('fetch', geminiFetch(items.slice(2)))
    const second = await estimateGroceryCapacity(items.slice(2), { geminiApiKey: 'test-key' })

    expect(whole.ok).toBe(true)
    expect(whole.totalKcal).toBe(first.totalKcal + second.totalKcal)
  })

  it('counts pantry items as zero calories', async () => {
    vi.stubGlobal('fetch', geminiFetch(['capacity-pantry-oil'], {
      'capacity-pantry-oil': { role: 'pantry' },
    }))
    const result = await estimateGroceryCapacity(['capacity-pantry-oil'], { geminiApiKey: 'test-key' })
    expect(result.items[0]).toMatchObject({ role: 'pantry', kcalPer100g: 0 })
    expect(result.totalKcal).toBe(0)
  })

  it('limits each item contribution to at most 40 percent of total calories', async () => {
    const items = ['capacity-cap-a', 'capacity-cap-b', 'capacity-cap-c']
    vi.stubGlobal('fetch', geminiFetch(items, {
      'capacity-cap-a': { kcalPer100g: 900 },
    }))
    const result = await estimateGroceryCapacity(items, { geminiApiKey: 'test-key' })
    const contributions = result.items.map(item => item.grams * item.kcalPer100g / 100)
    expect(Math.max(...contributions)).toBeLessThanOrEqual(result.totalKcal * 0.4 + 1)
  })

  it('rejects out-of-bounds estimates and marks the item pantry', async () => {
    const items = ['capacity-invalid-grams', 'capacity-invalid-kcal']
    vi.stubGlobal('fetch', geminiFetch(items, {
      'capacity-invalid-grams': { grams: 20001 },
      'capacity-invalid-kcal': { kcalPer100g: 901 },
    }))
    const result = await estimateGroceryCapacity(items, { geminiApiKey: 'test-key' })
    expect(result.items).toMatchObject([
      { grams: 0, kcalPer100g: 0, role: 'pantry' },
      { grams: 100, kcalPer100g: 0, role: 'pantry' },
    ])
    expect(result.totalKcal).toBe(0)
  })

  it('falls back to Gemini calories when USDA lookup fails', async () => {
    const items = ['capacity-usda-fallback-a', 'capacity-usda-fallback-b', 'capacity-usda-fallback-c']
    const mockFetch = vi.fn(async (url, options) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        const prompt = JSON.parse(options.body).contents[0].parts[0].text
        const input = JSON.parse(prompt.slice(prompt.lastIndexOf('Input: ') + 7))
        return new Response(JSON.stringify(geminiResponse(input.map(item => item.name))), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('{}', { status: 503 })
    })
    vi.stubGlobal('fetch', mockFetch)
    const result = await estimateGroceryCapacity(items, {
      geminiApiKey: 'test-key',
      usdaApiKey: 'test-usda-key',
    })

    expect(result.ok).toBe(true)
    expect(result.items.every(item => item.source === 'estimate')).toBe(true)
    expect(mockFetch.mock.calls.filter(([url]) => String(url).includes('generativelanguage.googleapis.com'))).toHaveLength(1)
  })

  it('uses a matched USDA calorie value instead of the Gemini estimate', async () => {
    const items = ['capacity-usda-match-a', 'capacity-usda-match-b', 'capacity-usda-match-c']
    const mockFetch = vi.fn(async (url, options) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        const prompt = JSON.parse(options.body).contents[0].parts[0].text
        const input = JSON.parse(prompt.slice(prompt.lastIndexOf('Input: ') + 7))
        return new Response(JSON.stringify(geminiResponse(input.map(item => item.name))), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      const { query } = JSON.parse(options.body)
      return new Response(JSON.stringify({
        foods: [{
          description: query,
          fdcId: 7,
          foodNutrients: [{ nutrientId: 1008, value: 230 }],
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', mockFetch)
    const result = await estimateGroceryCapacity(items, {
      geminiApiKey: 'test-key',
      usdaApiKey: 'test-usda-key',
    })

    expect(result.items.map(item => item.source)).toEqual(['usda', 'usda', 'usda'])
    expect(result.items.map(item => item.kcalPer100g)).toEqual([230, 230, 230])
    expect(mockFetch.mock.calls.filter(([url]) => String(url).includes('generativelanguage.googleapis.com'))).toHaveLength(1)
  })

  it('returns ok false when Gemini fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })))
    const result = await estimateGroceryCapacity(['capacity-gemini-failure'], { geminiApiKey: 'test-key' })
    expect(result).toMatchObject({ ok: false, totalKcal: 0, items: [] })
  })
})
