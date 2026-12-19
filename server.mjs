import { Resend } from 'resend'
import express from 'express'
import cors from 'cors'
import dotenv from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import DodoPayments from 'dodopayments'
import { Webhook } from 'standardwebhooks'
import crypto from 'crypto'
import rateLimit from 'express-rate-limit'
import { TIMEOUTS, claudePlanConfig, GROQ_MAX_TOKENS, GEMINI_MODEL, GEMINI_MAX_OUTPUT_TOKENS, PIPELINE_TOTAL_MS } from './shared/timeouts.mjs'
import { runPlanPipeline, validatePlanRequest } from './shared/planPipeline.mjs'
import { estimateGroceryCapacity } from './shared/usdaNutrition.mjs'

dotenv.config({ path: '.env.local' })
const resend = new Resend(process.env.RESEND_API_KEY)

const app = express()
app.set('trust proxy', 1) // Render uses a single reverse proxy; trust 1 hop for correct IP identification
const PORT = process.env.PORT || 3001

// *** DEPLOYMENT VERIFICATION MARKER: b794f80-enhanced-logging ***
console.log(`[Init] Server starting at PORT ${PORT} (commit b794f80 with enhanced Claude fallback logging)`)
// *** END MARKER ***

const dodo = new DodoPayments({ 
  bearerToken: process.env.DODO_API_KEY,
  environment: process.env.DODO_ENV || 'test_mode',
})

console.log(`[Init] Dodo Environment: ${process.env.DODO_ENV || 'test_mode'}`)
if (!process.env.DODO_API_KEY) {
  console.warn('[Init] ⚠️ DODO_API_KEY is missing!')
}

const webhookSecret = process.env.DODO_WEBHOOK_SECRET
if (webhookSecret) {
  try {
    const secretBase64 = webhookSecret.split('_')[1]
    const decoded = Buffer.from(secretBase64, 'base64')
    console.log(`[Init] Webhook secret decoded length: ${decoded.length} bytes`)
  } catch (e) {
    console.error('[Init] ❌ Webhook secret decode error:', e.message)
  }
}

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY || process.env.VITE_SUPABASE_SERVICE_KEY
)

// ─── PostHog server-side capture ────────────────────────────────────────────
async function capturePostHogEvent(distinctId, event, properties = {}) {
  const posthogKey = process.env.VITE_POSTHOG_TOKEN
  const posthogHost = process.env.VITE_POSTHOG_HOST || 'https://eu.posthog.com'
  if (!posthogKey) {
    console.warn('[PostHog] No API key configured — skipping server-side capture')
    return
  }
  try {
    await fetch(`${posthogHost}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: posthogKey,
        event,
        distinct_id: distinctId,
        properties: { ...properties, source: 'backend' }
      })
    })
  } catch (err) {
    console.warn('[PostHog] Failed to capture event:', err.message)
  }
}

// AI rate-limit buckets, SPLIT by purpose so receipt-parsing and meal-plan
// fallback never starve each other inside one user flow. They used to share a
// single 10/min/IP bucket, meaning one flow's parse + fallback + validation
// retry could self-inflict a 429 on the very next call. Each purpose keeps its
// own independent 10/min/IP budget.
const parseLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10, // 10 receipt-parse calls per minute per IP
  message: { error: 'Receipt parsing rate limit reached. Please wait a moment.' }
})

const planLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10, // 10 meal-plan calls per minute per IP
  message: { error: 'Meal plan generation rate limit reached. Please wait a moment.' }
})

const imageLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60, // 60 image requests per minute per IP — a single plan can need 15-21 images at once
  message: { error: 'Image rate limit reached. Please wait a moment.' }
})

const capacityLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  message: { ok: false, error: 'Capacity estimate rate limit reached. Please wait a moment.' },
})
const CAPACITY_CACHE_TTL_MS = 60 * 60 * 1000
const capacityCache = new Map()

function normalizedCapacityList(items) {
  return items.map((item) => item.trim().toLowerCase().replace(/\s+/g, ' ')).sort()
}

function pruneCapacityCache(now = Date.now()) {
  for (const [hash, entry] of capacityCache) {
    if (entry.expiresAt <= now) capacityCache.delete(hash)
  }
}

const PLAN_PROGRESS_TTL_MS = 5 * 60 * 1000
const PLAN_PROGRESS_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const planProgress = new Map()

function prunePlanProgress(now = Date.now()) {
	for (const [id, progress] of planProgress) {
		if (progress.expiresAt <= now) planProgress.delete(id)
	}
}

function setPlanProgressStage(id, stage) {
	if (!id) return
	const progress = planProgress.get(id)
	if (progress) progress.stage = stage
}

// ─── CORS allow-list ───────────────────────────────────────────────────────
// Every browser origin allowed to call this API. The preflight (OPTIONS)
// carries the frontend's `Origin` header, and the browser compares it against
// `Access-Control-Allow-Origin` — so the list must contain the EXACT origin
// the site is served from. `www.` and the apex domain are DIFFERENT origins
// to a browser, so both have to be listed explicitly.
const PRODUCTION_ORIGINS = [
  'https://tryediblee.com',
  'https://www.tryediblee.com',
  'https://edible-io.vercel.app',
]

const LOCAL_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:4173',
]

// FRONTEND_URL is optional and may hold one or several comma/space separated
// origins. Normalised (trailing slash stripped, lower-cased) so that
// "https://tryediblee.com/" still matches "https://tryediblee.com".
const envOrigins = String(process.env.FRONTEND_URL || '')
  .split(/[\s,]+/)
  .map((o) => o.trim().replace(/\/+$/, '').toLowerCase())
  .filter(Boolean)

const allowedOrigins = [
  ...new Set([
    ...PRODUCTION_ORIGINS,
    ...LOCAL_ORIGINS,
    ...envOrigins,
  ].map((o) => o.replace(/\/+$/, '').toLowerCase())),
]

console.log(`[CORS] Allowed origins (${allowedOrigins.length}): ${allowedOrigins.join(', ')}`)
if (!process.env.FRONTEND_URL) {
  console.warn('[CORS] ⚠️  FRONTEND_URL is not set — production + localhost origins are still allowed')
}

// Tracks how many requests each blocked origin has made, so a real user
// hammering the API is distinguishable from one-off scanner noise.
const blockedOriginCounts = new Map()

// ⚠️ ORDERING: this `app.use(cors(...))` MUST remain the FIRST middleware
// registered on the app — above every route and above the per-route
// `requireWebhookSecret` guard defined below. The cors middleware answers and
// terminates preflight OPTIONS requests itself, so a preflight never reaches
// a route handler and can never trip the webhook-secret check. Keep it here.
app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (mobile apps, curl, server-to-server).
    if (!origin) {
      return callback(null, true)
    }
    // Compare case-insensitively / trailing-slash-insensitively, but echo the
    // request's ORIGINAL origin string back in the header.
    const normalized = origin.trim().replace(/\/+$/, '').toLowerCase()
    if (allowedOrigins.includes(normalized)) {
      return callback(null, true)
    }
    const seen = (blockedOriginCounts.get(origin) || 0) + 1
    blockedOriginCounts.set(origin, seen)
    console.warn(`[CORS] ❌ Blocked origin: ${origin} (request #${seen} from this origin)`)
    console.warn(`[CORS] Allowed origins: ${allowedOrigins.join(', ')}`)
    callback(new Error(`Not allowed by CORS: ${origin}`))
  },
  credentials: true,
  // Cache preflights for 10 minutes so Render doesn't serve a preflight on
  // every single API call.
  maxAge: 600,
}))

const rawBodyParser = express.raw({ type: 'application/json' })
app.use('/api/webhooks', rawBodyParser)
app.use(express.json({ limit: '25mb' }))
app.use(express.urlencoded({ limit: '25mb', extended: true }))

app.post('/api/estimate-capacity', capacityLimiter, async (req, res) => {
  const items = req.body?.items
  if (!Array.isArray(items) || items.length > 60 || items.some((item) =>
    typeof item !== 'string' || !item.trim() || item.length > 120,
  )) {
    return res.status(400).json({ ok: false, error: 'items must be an array of at most 60 non-empty strings, each at most 120 characters' })
  }
  if (items.length === 0) return res.json({ ok: true, totalKcal: 0, items: [] })

  pruneCapacityCache()
  const hash = crypto.createHash('sha256').update(JSON.stringify(normalizedCapacityList(items))).digest('hex')
  const cached = capacityCache.get(hash)
  if (cached) return res.json(cached.result)

  try {
    const result = await estimateGroceryCapacity(items)
    if (!result.ok) return res.status(200).json({ ok: false, totalKcal: 0, items: [] })
    const response = {
      ok: true,
      totalKcal: result.totalKcal,
      items: result.items.map((item) => ({
        name: item.name,
        kcal: item.role === 'pantry' ? 0 : item.grams * item.kcalPer100g / 100,
        tag: item.tag,
      })),
    }
    capacityCache.set(hash, { result: response, expiresAt: Date.now() + CAPACITY_CACHE_TTL_MS })
    return res.json(response)
  } catch {
    return res.status(200).json({ ok: false, totalKcal: 0, items: [] })
  }
})

// ─── Shared-secret guard for server-to-server webhook routes ────────────────
// Senders (Supabase Database Webhooks / cron) must include the header
// `x-webhook-secret: <WEBHOOK_SECRET>`. Fails closed if the env var is unset.
function requireWebhookSecret(req, res, next) {
  const expected = process.env.WEBHOOK_SECRET
  if (!expected) {
    console.error('[Webhook Auth] WEBHOOK_SECRET not set — rejecting request')
    return res.status(500).json({ error: 'Webhook secret not configured' })
  }
  const provided = req.get('x-webhook-secret') || ''
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    console.warn('[Webhook Auth] ❌ Invalid or missing webhook secret')
    return res.status(401).json({ error: 'Unauthorized' })
  }
  next()
}

// 3-step plan pipeline proxy. Behind the same meal-plan limiter as /api/claude.
app.get('/api/plan/progress/:id', (req, res) => {
	if (!PLAN_PROGRESS_ID_PATTERN.test(req.params.id)) {
		return res.status(400).json({ error: 'Invalid progress id' })
	}

	prunePlanProgress()
	const progress = planProgress.get(req.params.id)
	if (!progress) return res.status(404).json({ error: 'Progress not found' })

	res.setHeader('Cache-Control', 'no-store')
	return res.json({ stage: progress.stage })
})

app.post('/api/plan', planLimiter, async (req, res) => {
	const progressId = req.body?.progressId
	if (progressId !== undefined && (typeof progressId !== 'string' || !PLAN_PROGRESS_ID_PATTERN.test(progressId))) {
		return res.status(400).json({ error: 'Invalid progress id' })
	}
	prunePlanProgress()
	if (progressId) {
		planProgress.set(progressId, { stage: 'meals', expiresAt: Date.now() + PLAN_PROGRESS_TTL_MS })
	}

	if (process.env.PLAN_PIPELINE_ENABLED !== 'true') {
		return res.status(404).json({ error: 'pipeline_disabled' })
	}

	const validated = validatePlanRequest(req.body)
	if (!validated.ok) {
		return res.status(400).json({ error: validated.reason })
	}

	const apiKey = process.env.CLAUDE_API_KEY || process.env.VITE_CLAUDE_API_KEY
	if (!apiKey || apiKey.trim() === '' || apiKey === 'your_key_here') {
		console.warn('[PlanPipeline] No valid Claude API key found.')
		return res.status(401).json({ error: 'Claude API key not configured' })
	}

	const controller = new AbortController()
	const totalTimer = setTimeout(() => {
		console.error(`[PlanPipeline] Overall timeout after ${PIPELINE_TOTAL_MS}ms`)
		controller.abort()
	}, PIPELINE_TOTAL_MS)

	res.status(200)
	res.setHeader('Content-Type', 'application/json')
	res.flushHeaders()

	const keepAlive = setInterval(() => {
		if (!res.writableEnded && !res.destroyed) res.write(' ')
	}, 10000)

	const abortIfDisconnected = () => {
		if (!res.writableEnded && (res.destroyed || !req.complete)) controller.abort()
	}
	req.on('close', abortIfDisconnected)
	res.on('close', abortIfDisconnected)

	try {
		const plan = await runPlanPipeline({
			items: validated.items,
			diet: validated.diet,
			days: validated.days,
			servings: validated.servings,
			apiKey,
			signal: controller.signal,
			onStepStart: ({ step }) => {
				if (step === 3) setPlanProgressStage(progressId, 'recipes')
			},
		})
		if (!res.writableEnded && !res.destroyed) res.end(JSON.stringify(plan))
	} catch (err) {
		const failedStep = Number.isInteger(err?.failedStep) ? err.failedStep : 0
		console.error(`[PlanPipeline] Failed at step ${failedStep}: ${err?.message || String(err)}`)
		if (!res.writableEnded && !res.destroyed) {
			res.end(JSON.stringify({ error: err?.message || 'pipeline failed', failedStep }))
		}
	} finally {
		clearTimeout(totalTimer)
		clearInterval(keepAlive)
		req.off('close', abortIfDisconnected)
		res.off('close', abortIfDisconnected)
	}
})

// ─── Claude API proxy ──────────────────────────────────────────────────────
app.post('/api/claude', planLimiter, async (req, res) => {
	try {
		const { prompt, days } = req.body

		if (!prompt) {
			return res.status(400).json({ error: 'Missing prompt' })
		}

		const apiKey = process.env.CLAUDE_API_KEY || process.env.VITE_CLAUDE_API_KEY
		if (!apiKey || apiKey.trim() === '' || apiKey === 'your_key_here') {
			console.warn('[Claude Backend] No valid Claude API key found.')
			return res.status(401).json({ error: 'Claude API key not configured' })
		}

		// Retry only on FAST, transient failures (HTTP 429 rate-limit or 5xx),
		// where a retry genuinely helps and is essentially instantaneous.
		// Do NOT retry after a full per-attempt timeout — a second attempt of an
		// identical, large request will just time out again (confirmed in prod:
		// attempt 1 burned the full window, then attempt 2 aborted in ~2s). For
		// those, fail fast so we fall through to Groq without added latency.
		// Each attempt gets its OWN fixed timeout; they do not share a budget.
		// That budget is no longer a single value for all plan sizes: it scales
		// with the requested days via the same claudePlanConfig() the frontend
		// uses for its own timer, so neither end can out-of-budget a generation
		// the other would finish. Grounded in real latency data: 13 clean serial
		// calls 2026-09-03 gave a median ~24s / max ~29s, and a live 7-day run
		// measured 35.5s (old fixed 37s cap had ~1.5s of headroom — the bug).
		// CLAUDE_ATTEMPT_TIMEOUT_MS env still wins as a global emergency override.
		const envOverride = parseInt(process.env.CLAUDE_ATTEMPT_TIMEOUT_MS || '', 10)
		const planCfg = claudePlanConfig(days)
		const ATTEMPT_TIMEOUT = Number.isFinite(envOverride) && envOverride > 0 ? envOverride : planCfg.attemptTimeoutMs

		let lastError = null

		for (let attempt = 1; attempt <= 2; attempt++) {
			const attemptController = new AbortController()
			const attemptTimeout = setTimeout(() => {
				console.error(`[Claude Backend] Attempt ${attempt} — TIMEOUT FIRED: aborting after ${ATTEMPT_TIMEOUT}ms`)
				attemptController.abort()
			}, ATTEMPT_TIMEOUT)

			try {
				console.log(`[Claude Backend] Attempt ${attempt} — plan size ${days} days, timeout ${ATTEMPT_TIMEOUT}ms, max_tokens ${planCfg.maxTokens}, sending to Claude...`)

				// NOTE: named claudeRes, NOT res — using `res` would shadow the
				// Express response parameter (server.mjs, app.post('/api/claude', ...))
				// and .json()/.text() on it would throw "Body has already been read"
				// on success, discarding every valid Claude response.
				const claudeRes = await fetch('https://api.anthropic.com/v1/messages', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'x-api-key': apiKey,
						'anthropic-version': '2023-06-01'
					},
					body: JSON.stringify({
						model: 'claude-haiku-4-5-20251001',
						max_tokens: planCfg.maxTokens,
						system: 'You output JSON only. No code fences. No commentary.',
						messages: [{ role: 'user', content: prompt }],
						temperature: 0.55
					}),
					signal: attemptController.signal
				})

				clearTimeout(attemptTimeout)

			if (claudeRes.ok) {
					const json = await claudeRes.json()

					const rawContent = json.content || ''
					let text

					if (Array.isArray(rawContent)) {
						const textBlock = rawContent.find((b) => b.type === 'text')
						text = textBlock?.text || rawContent[0]?.text || ''
					} else if (typeof rawContent === 'string') {
						text = rawContent
					} else {
						text = JSON.stringify(rawContent)
					}

					const cleanedText = typeof text === 'string'
						? text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()
						: text

					const outputTokens = Number(json?.usage?.output_tokens ?? 0)
					const stopReason = json?.stop_reason || null
					// A 200 is NOT automatically a success. If the response hit the
					// max_tokens ceiling mid-generation (stop_reason="max_tokens" or
					// output_tokens >= ceiling) the JSON is truncated and the frontend
					// will reject it and fall back to Groq — we log that as the failure
					// it is, not a success. Success requires a complete, valid JSON plan.
					const atCeiling = stopReason === 'max_tokens' || outputTokens >= planCfg.maxTokens
					let jsonParseOk = false
					try {
						JSON.parse(cleanedText)
						jsonParseOk = true
					} catch {
						jsonParseOk = false
					}

					if (atCeiling || !jsonParseOk) {
						console.warn(`[Claude Backend] Attempt ${attempt} INCOMPLETE — output_tokens ${outputTokens}/${planCfg.maxTokens} (stop_reason=${stopReason}), valid JSON: ${jsonParseOk} (${cleanedText.length} chars). Response is truncated/unusable — frontend will fall back to Groq`)
					} else {
						console.log(`[Claude Backend] Attempt ${attempt} succeeded — output_tokens: ${outputTokens}, stop_reason: ${stopReason}, response length: ${cleanedText.length} chars`)
					}

					return res.json({ content: [{ type: 'text', text: cleanedText }] })
				}

				const text = await claudeRes.text().catch(() => '')
			const shortBody = text.length > 100 ? text.substring(0, 100) + '...' : text
			console.error(`[Claude Backend] Attempt ${attempt} failed: HTTP ${claudeRes.status} — ${shortBody}`)

			// Fast transient failures: retry once. 4xx client errors: don't.
			const retryable = claudeRes.status === 429 || claudeRes.status >= 500
			if (retryable && attempt === 1) {
				console.warn(`[Claude Backend] Attempt ${attempt} failed with transient error (${claudeRes.status}) — retrying...`)
				await new Promise(r => setTimeout(r, 1000))
				continue
			}

			console.warn(`[Claude Backend] Attempt ${attempt} failed with non-retryable HTTP ${claudeRes.status} — falling back to Groq`)
			return res.status(claudeRes.status).json({ error: `Claude API error: ${claudeRes.status}`, details: text })
			} catch (err) {
				clearTimeout(attemptTimeout)
				// Timeout / abort = do NOT retry (a repeat of the same large request
				// won't be faster). Fall through to error so Groq takes over.
				if (err.name === 'AbortError' || err.message?.includes('aborted')) {
					console.error(`[Claude Backend] Attempt ${attempt} failed: timeout after ${ATTEMPT_TIMEOUT}ms — not retrying, falling back to Groq`)
					throw err
				}
				console.error(`[Claude Backend] Attempt ${attempt} failed: ${err?.message || String(err)}`)
				if (attempt === 1) {
					lastError = err
					await new Promise(r => setTimeout(r, 500))
					continue
				}
				throw err
			}
		}

		console.error('[Claude Backend] ❌ Both attempts exhausted — throwing to trigger fallback')
		throw lastError || new Error('Claude request failed')
	} catch (err) {
		console.error('[Claude Backend] Outer catch — final error:', err?.message || String(err), '— triggering frontend fallback')
		if (err.name === 'AbortError' || err.message?.includes('aborted') || err.message?.includes('timed out')) {
			console.error('[Claude Backend] ❌ FALLBACK TRIGGERED: Sending 504 (timeout) to frontend')
			return res.status(504).json({ error: 'Claude API timed out' })
		}
		console.error('[Claude Backend] ❌ FALLBACK TRIGGERED: Sending 500 (other error) to frontend')
		res.status(500).json({ error: err.message })
	}
})

// ─── Gemini API proxy (middle fallback: Claude → Gemini → Groq) ────────────
app.post('/api/gemini', planLimiter, async (req, res) => {
	try {
		const { prompt, days } = req.body
		if (!prompt) {
			return res.status(400).json({ error: 'Missing prompt' })
		}

		const apiKey = process.env.GEMINI_API_KEY
		if (!apiKey || apiKey.trim() === '') {
			console.warn('[Gemini Backend] No GEMINI_API_KEY found — frontend will fall through to Groq')
			return res.status(401).json({ error: 'Gemini API key not configured' })
		}

		// Dedicated ceiling (GEMINI_MAX_OUTPUT_TOKENS, default 20000) with env override.
		const envGeminiMax = parseInt(process.env.GEMINI_MAX_OUTPUT_TOKENS || '', 10)
		const geminiMaxOutput = Number.isFinite(envGeminiMax) && envGeminiMax > 0 ? envGeminiMax : GEMINI_MAX_OUTPUT_TOKENS

		const controller = new AbortController()
		const timeout = setTimeout(() => {
			console.error(`[Gemini Backend] Request timed out after ${TIMEOUTS.GEMINI_BACKEND_MS}ms`)
			controller.abort()
		}, TIMEOUTS.GEMINI_BACKEND_MS)

		try {
			const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`
			console.log(`[Gemini Backend] Sending ${days}-day plan to ${GEMINI_MODEL} (max_output_tokens ${geminiMaxOutput}, timeout ${TIMEOUTS.GEMINI_BACKEND_MS}ms)...`)

			const geminiRes = await fetch(url, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					system_instruction: { parts: [{ text: 'You output JSON only. No code fences. No commentary.' }] },
					contents: [{ role: 'user', parts: [{ text: prompt }] }],
					generationConfig: {
						// JSON mode is the reason Gemini works here where it failed before:
						// no markdown, no prose, plus thinking is disabled so reasoning
						// tokens never pollute the plan or inflate latency.
						responseMimeType: 'application/json',
						maxOutputTokens: geminiMaxOutput,
						temperature: 0.55,
						thinkingConfig: { thinkingBudget: 0 },
					},
				}),
				signal: controller.signal
			})

			clearTimeout(timeout)

			if (!geminiRes.ok) {
				const text = await geminiRes.text().catch(() => '')
				const shortBody = text.length > 200 ? text.substring(0, 200) + '...' : text
				console.error(`[Gemini Backend] HTTP ${geminiRes.status} — ${shortBody}`)
				return res.status(geminiRes.status).json({ error: `Gemini API error: ${geminiRes.status}`, details: text })
			}

			const json = await geminiRes.json()
			const candidate = json?.candidates?.[0]
			const finishReason = candidate?.finishReason || 'UNKNOWN'
			const rawText = candidate?.content?.parts?.map((p) => p.text || '').join('') || ''
			const outputTokens = Number(json?.usageMetadata?.candidatesTokenCount ?? 0)
			const cleanedText = rawText.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()

			// A 200 is NOT automatically a success (mirror Claude/Groq): success
			// requires a natural STOP (not MAX_TOKENS) AND cleanly parseable JSON.
			const atCeiling = finishReason !== 'STOP' || outputTokens >= geminiMaxOutput
			let jsonParseOk = false
			try {
				JSON.parse(cleanedText)
				jsonParseOk = true
			} catch {
				jsonParseOk = false
			}

			if (atCeiling || !jsonParseOk) {
				console.warn(`[Gemini Backend] INCOMPLETE — output_tokens ${outputTokens}/${geminiMaxOutput} (finish_reason=${finishReason}), valid JSON: ${jsonParseOk} (${cleanedText.length} chars). Response truncated/unusable — frontend will fall to Groq`)
			} else {
				console.log(`[Gemini Backend] Success — output_tokens: ${outputTokens}, finish_reason: ${finishReason}, response length: ${cleanedText.length} chars`)
			}

			// Same response contract as /api/claude so the frontend parses both identically.
			return res.json({ content: [{ type: 'text', text: cleanedText }] })
		} catch (err) {
			clearTimeout(timeout)
			if (err.name === 'AbortError' || err.message?.includes('aborted')) {
				console.error(`[Gemini Backend] Timed out after ${TIMEOUTS.GEMINI_BACKEND_MS}ms — frontend will fall to Groq`)
				return res.status(504).json({ error: 'Gemini API timed out' })
			}
			console.error('[Gemini Backend] Error:', err?.message || String(err))
			return res.status(500).json({ error: err.message })
		}
	} catch (err) {
		console.error('[Gemini Backend] Outer catch:', err?.message || String(err))
		return res.status(500).json({ error: err.message })
	}
})

// ─── OCR.space proxy ───────────────────────────────────────────────────────
app.post('/api/ocr', async (req, res) => {
	try {
		const apiKey = process.env.OCR_SPACE_API_KEY || process.env.VITE_OCR_SPACE_API_KEY
		if (!apiKey) {
			return res.status(500).json({ error: 'OCR.space API key not configured on server' })
		}

		// The frontend sends us base64 image data + options
		const { base64Image, language, ocrEngine } = req.body

		if (!base64Image) {
			return res.status(400).json({ error: 'Missing base64Image in request body' })
		}

		console.log('[OCR Proxy] Forwarding request to OCR.space...')

		const formBody = new URLSearchParams()
		formBody.append('base64Image', base64Image)
		formBody.append('language', language || 'eng')
		formBody.append('isOverlayRequired', 'false')
		formBody.append('detectOrientation', 'true')
		formBody.append('scale', 'true')
		formBody.append('OCREngine', ocrEngine || '2')

		const controller = new AbortController()
		const timeoutId = setTimeout(() => controller.abort(), TIMEOUTS.OCR_BACKEND_MS)

		const response = await fetch('https://api.ocr.space/parse/image', {
			method: 'POST',
			headers: {
				'apikey': apiKey,
				'Content-Type': 'application/x-www-form-urlencoded'
			},
			body: formBody.toString(),
			signal: controller.signal
		})
		clearTimeout(timeoutId)

		if (!response.ok) {
			const text = await response.text().catch(() => '')
			console.error(`[OCR Proxy] HTTP ${response.status}: ${text}`)
			return res.status(response.status).json({ error: `OCR.space API error: ${response.status}`, details: text })
		}

		const data = await response.json()
		console.log('[OCR Proxy] ✅ Success')
		res.json(data)

	} catch (err) {
		console.error('[OCR Proxy] Error:', err)
		if (err.name === 'AbortError') {
			return res.status(504).json({ error: 'OCR.space request timed out' })
		}
		res.status(500).json({ error: err.message })
	}
})

// ─── Groq API proxy ───────────────────────────────────────────────────────
// The limiter is chosen by the caller-provided `purpose` (see limiters above)
// so receipt parsing and meal-plan fallback each keep their own bucket.
app.post('/api/groq', (req, res, next) => {
	const limiter = req.body?.purpose === 'meal_plan' ? planLimiter : parseLimiter
	limiter(req, res, next)
}, async (req, res) => {
	const controller = new AbortController()
	const timeoutId = setTimeout(() => {
		controller.abort()
		console.warn(`[Groq Backend] Request timed out after ${TIMEOUTS.GROQ_BACKEND_MS}ms`)
	}, TIMEOUTS.GROQ_BACKEND_MS)

	try {
		const apiKey = process.env.GROQ_API_KEY
		if (!apiKey || apiKey.trim() === '') {
			clearTimeout(timeoutId)
			console.warn('[Groq Backend] No GROQ_API_KEY found in environment.')
			return res.status(401).json({ error: 'Groq API key not configured on server' })
		}

		const { messages, temperature, model } = req.body
		if (!messages || !Array.isArray(messages)) {
			clearTimeout(timeoutId)
			return res.status(400).json({ error: 'Missing or invalid messages array' })
		}

		// Explicit output ceiling (was previously omitted — behaviour silently fell
		// back to whatever the provider defaults to for the model). Sized to the
		// account's 8K TPM on_demand tier: input + max_tokens is checked as one
		// "Requested" budget at admission, so this must stay well under 8000 with
		// the worst realistic prompt (~800 input → ~7.0K total). GROQ_MAX_TOKENS
		// env override wins; see shared/timeouts.mjs.
		const envGroqMaxTokens = parseInt(process.env.GROQ_MAX_TOKENS || '', 10)
		const groqMaxTokens = Number.isFinite(envGroqMaxTokens) && envGroqMaxTokens > 0 ? envGroqMaxTokens : GROQ_MAX_TOKENS

		console.log(`[Groq Backend] Forwarding request to Groq... (max_tokens ${groqMaxTokens})`)
		console.log('[Groq Backend] API Key prefix:', apiKey.substring(0, 10) + '...')

		const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'Authorization': `Bearer ${apiKey.trim()}`
			},
			body: JSON.stringify({
				model: model || 'openai/gpt-oss-120b',
				messages,
				max_tokens: groqMaxTokens,
				temperature: temperature ?? 0.5,
				// NOTE: intentionally omitting response_format: { type: 'json_object' }.
				// Groq's strict JSON validation rejects large meal-plan outputs that
				// contain markdown, emoji (❤️), or escapable characters
				// ("json_validate_failed"). The prompt + client-side JSON.parse
				// already handle stripping fences and parsing, so the validator is
				// unnecessary and only causes failures.
			}),
			signal: controller.signal
		})

		clearTimeout(timeoutId)
		console.log('[Groq Backend] Response status:', response.status)

		if (!response.ok) {
			const text = await response.text().catch(() => '')
			// 429 / 413 are rate-limit rejections — surface the budget so we can
			// see (and size around) remaining TPM instead of guessing.
			const remainingTokens = response.headers.get('x-ratelimit-remaining-tokens')
			const limitTokens = response.headers.get('x-ratelimit-limit-tokens')
			const retryAfter = response.headers.get('retry-after')
			if (response.status === 429 || response.status === 413) {
				console.warn(`[Groq Backend] Rate limited: HTTP ${response.status} — TPM remaining ${remainingTokens ?? '?'}/${limitTokens ?? '?'}${retryAfter ? `, retry-after ${retryAfter}s` : ''}, body: ${text.slice(0, 200)}`)
			} else {
				console.error(`[Groq Backend] HTTP ${response.status}: ${text}`)
			}
			return res.status(response.status).json({ error: `Groq API error: ${response.status}`, details: text })
		}

		const json = await response.json()
		const usageTokens = Number(json?.usage?.completion_tokens ?? 0)
		const finishReason = json?.choices?.[0]?.finish_reason || null
		const content = json?.choices?.[0]?.message?.content ?? ''
		// A 200 is NOT automatically a success — mirror the Claude path. If the
		// model hit the ceiling (finish_reason="length" / completion_tokens >= cap)
		// the JSON is truncated and the frontend will reject it (and there is
		// nothing after Groq except AI_UNAVAILABLE), so log it as the failure it is.
		const atCeiling = finishReason === 'length' || usageTokens >= groqMaxTokens
		let jsonParseOk = false
		try {
			const stripped = typeof content === 'string'
				? content.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()
				: content
			JSON.parse(stripped)
			jsonParseOk = true
		} catch {
			jsonParseOk = false
		}

		if (atCeiling || !jsonParseOk) {
			console.warn(`[Groq Backend] INCOMPLETE — completion_tokens ${usageTokens}/${groqMaxTokens} (finish_reason=${finishReason}), valid JSON: ${jsonParseOk} (${typeof content === 'string' ? content.length : 0} chars). Output truncated/unusable — meal plan will fail`)
		} else {
			console.log(`[Groq Backend] Success — completion_tokens: ${usageTokens}, finish_reason: ${finishReason}, response length: ${typeof content === 'string' ? content.length : 0} chars`)
		}
		res.json(json)
	} catch (err) {
		clearTimeout(timeoutId)
		console.error('[Groq Backend] Error:', err)
		if (err.name === 'AbortError' || err.message?.includes('aborted')) {
			return res.status(504).json({ error: 'Groq API timed out' })
		}
		res.status(500).json({ error: err.message })
	}
})

// ─── Checkout ──────────────────────────────────────────────────────────────
app.post('/api/checkout', async (req, res) => {
	try {
		const { productType, userId, userEmail } = req.body
		if (!productType || !userId || !userEmail) {
			return res.status(400).json({ error: 'Missing required fields' })
		}

		const productMap = {
			'pro_monthly': process.env.DODO_PRODUCT_PRO_MONTHLY,
			'pro_annual': process.env.DODO_PRODUCT_PRO_ANNUAL,
			'founding': process.env.DODO_PRODUCT_FOUNDING
		}

		const productId = productMap[productType]
		if (!productId) {
			return res.status(400).json({ error: 'Invalid product type' })
		}

		const returnUrl = new URL(process.env.FRONTEND_URL || 'https://tryediblee.com')
		if (returnUrl.hostname === 'www.tryediblee.com') {
			returnUrl.hostname = 'tryediblee.com'
		}
		returnUrl.pathname = `${returnUrl.pathname.replace(/\/+$/, '')}/payment-success`
		returnUrl.search = ''
		returnUrl.hash = ''

		const session = await dodo.checkoutSessions.create({
			customer: { email: userEmail, name: userEmail.split('@')[0] },
			product_cart: [{ product_id: productId, quantity: 1 }],
			return_url: returnUrl.toString(),
			metadata: { user_id: userId, product_type: productType }
		})

		if (!session?.checkout_url) {
			throw new Error('Dodo Payments failed to generate a checkout URL')
		}

		res.json({ checkout_url: session.checkout_url })
	} catch (err) {
		console.error('[Checkout] ❌ Error:', err)
		res.status(500).json({ error: err.message })
	}
})

// ─── Webhook ──────────────────────────────────────────────────────────────
app.post('/api/webhooks/dodo', async (req, res) => {
  try {
    const payload = req.body
    const secret = process.env.DODO_WEBHOOK_SECRET
    if (!secret) {
      return res.status(500).json({ error: 'Webhook secret not configured' })
    }

    const headers = {
      'webhook-id': req.headers['webhook-id'],
      'webhook-signature': req.headers['webhook-signature'],
      'webhook-timestamp': req.headers['webhook-timestamp']
    }

    let event
    try {
      const wh = new Webhook(secret)
      event = wh.verify(payload, headers)
    } catch (err) {
      console.error('[Webhook] ❌ Invalid signature:', err.message)
      return res.status(401).json({ error: 'Invalid signature' })
    }

    console.log('[Webhook] ✅ Valid event received:', event.type)

    if (event.type === 'payment.succeeded') {
      const metadata = event.data?.metadata || {}
      const userId = metadata.user_id
      const productType = metadata.product_type
      if (!userId) return res.status(200).json({ received: true })

      const plan = productType === 'founding' ? 'founding' : 'pro'
      let planExpiresAt = null
      if (productType === 'pro_monthly') planExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
      else if (productType === 'pro_annual') planExpiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString()

      const { error } = await supabaseAdmin.from('profiles').update({
        plan, plan_expires_at: planExpiresAt,
        dodo_customer_id: event.data.customer?.customer_id || null,
        dodo_subscription_id: event.data.subscription_id || null
      }).eq('id', userId)

      if (error) {
        console.error('[Webhook] ❌ Supabase error:', error)
      } else {
        console.log(`[Webhook] ✅ User ${userId} upgraded to ${plan}`)
        capturePostHogEvent(userId, 'payment_succeeded', { plan: productType })

        // Send welcome email
        const userEmail = event.data.customer?.email
        if (userEmail) {
          try {
            await resend.emails.send({
              from: 'Edible <hello@tryediblee.com>',
              to: userEmail,
              subject: 'Welcome to Edible Pro 🎉',
              reply_to: 'hello@tryediblee.com',
              headers: {
                'X-Entity-Ref-ID': crypto.randomUUID(),
              },
              html: `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff;">
  <!-- Header -->
  <div style="background: linear-gradient(135deg, #7c3aed, #a855f7); padding: 40px 32px; text-align: center; border-radius: 12px 12px 0 0;">
    <div style="display: inline-flex; align-items: center; gap: 12px; justify-content: center;">
      <img src="https://tryediblee.com/logo.png" alt="Edible logo" width="48" height="48" style="border-radius: 10px; display: block;" />
      <h1 style="color: #ffffff; margin: 0; font-size: 28px; font-weight: 700; letter-spacing: -0.5px; line-height: 1;">Edible</h1>
    </div>
    <p style="color: #e9d5ff; margin: 10px 0 0; font-size: 15px;">AI-powered meal planning</p>
  </div>
  <!-- Body -->
  <div style="padding: 40px 32px; background: #fafafa;">
    <h2 style="color: #1a1a1a; font-size: 22px; margin: 0 0 16px;">Welcome to Edible Pro 🎉</h2>
    <p style="color: #555; font-size: 16px; line-height: 1.6; margin: 0 0 16px;">
      Hey! You're now on Edible Pro. Enjoy unlimited meal plans.
    </p>
  </div>
</div>`
            })
            console.log(`[Webhook] 📧 Welcome email sent to ${userEmail}`)
          } catch (emailErr) {
            console.error('[Webhook] ❌ Failed to send welcome email:', emailErr.message)
          }
        }
      }
    }

    if (event.type === 'subscription.cancelled' || event.type === 'subscription.expired') {
      const userId = event.data?.metadata?.user_id
      if (userId) {
        await supabaseAdmin.from('profiles').update({ plan: 'free', plan_expires_at: null }).eq('id', userId)
        console.log(`[Webhook] User ${userId} downgraded to free`)
      }
    }

    res.status(200).json({ received: true })
  } catch (err) {
    console.error('[Webhook] Unhandled error:', err)
    res.status(200).json({ error: err.message })
  }
})

// ─── Meal Image Pipeline ──────────────────────────────────────────────────
// DB cache (Supabase meal_images) → Pexels → Pixabay → Wikimedia → fallback
// All image fetching is server-side; no API keys exposed to the client.
import { normalizeMealTitle, generateMealImageSearchCandidates } from './server/lib/normalizeTitle.js'
import { getCachedImage, cacheImage } from './server/lib/imageCache.js'
import { fetchPexelsImage } from './server/lib/pexels.js'
import { fetchPixabayImage } from './server/lib/pixabay.js'
import { fetchWikimediaImage } from './server/lib/wikimedia.js'

app.post('/api/generate-meal-image', imageLimiter, async (req, res) => {
	const { mealTitle } = req.body

	if (!mealTitle || typeof mealTitle !== 'string') {
		return res.status(400).json({ error: 'Missing or invalid mealTitle' })
	}

	// ── Step 0: Build a tiered search plan instead of stripping early ───────
	const { raw, normalized } = normalizeMealTitle(mealTitle)
	if (!normalized) {
		return res.status(400).json({ error: 'Meal title too short after normalization' })
	}

	const searchCandidates = generateMealImageSearchCandidates(mealTitle)
	console.log(`[MealImages] Search candidates for "${raw}": ${searchCandidates.map(v => `"${v}"`).join(' -> ')}`)

	// ── Step 1: Check Supabase DB cache ──────────────────────────────────────
	try {
		const cached = await getCachedImage(normalized)
		if (cached) {
			console.log(`[MealImages] 💾 DB cache hit for: "${raw}" (source: ${cached.source})`)
			return res.json({
				imageUrl: cached.image_url,
				source: cached.source,
				attribution: cached.attribution || null,
				license: cached.license || null,
			})
		}
	} catch (err) {
		console.warn('[MealImages] DB cache read error:', err.message)
	}

	const providerSearches = [
		{ name: 'pexels', run: async (query) => fetchPexelsImage(`${query} food dish`) },
		{ name: 'pixabay', run: async (query) => fetchPixabayImage(`${query} food dish`, normalized) },
		{ name: 'wikimedia', run: async (query) => fetchWikimediaImage(query) },
	]

	for (const query of searchCandidates) {
		for (const provider of providerSearches) {
			try {
				console.log(`[MealImages] Trying ${provider.name} for query: "${query}"`)
				const result = await provider.run(query)
				if (!result) continue

				await cacheImage(normalized, {
					imageUrl: result.imageUrl,
					source: provider.name,
					attribution: result.attribution || null,
					license: result.license || null,
				})
				console.log(`[MealImages] ✅ ${provider.name} hit for: "${raw}" with query "${query}"`)
				return res.json({
					imageUrl: result.imageUrl,
					source: provider.name,
					attribution: result.attribution || null,
					license: result.license || null,
				})
			} catch (err) {
				console.warn(`[MealImages] ${provider.name} error for "${query}":`, err.message)
			}
		}
	}

	// ── Step 5: All sources exhausted — serve fallback (NOT cached) ──────────

	// ── Step 5: All sources exhausted — serve fallback (NOT cached) ──────────
	// Do NOT write to meal_images — the next request will retry the full pipeline.
	// This prevents being permanently stuck on fallback if an API's library grows.
	console.log(`[MealImages] ⚠️  All sources missed for: "${raw}" — serving uncached fallback`)
	res.json({
		imageUrl: null,
		source: 'fallback',
		attribution: null,
		license: null,
	})
})

// ─── Welcome Email ──────────────────────────────────────────────────────────
app.post('/api/send-welcome', async (req, res) => {
  const { email, name } = req.body
  if (!email) return res.status(400).json({ error: 'Missing email' })
  try {
    await resend.emails.send({
      from: 'Edible <hello@tryediblee.com>',
      to: email,
      subject: 'Welcome to Edible 🥗',
      reply_to: 'hello@tryediblee.com',
      headers: {
        'X-Entity-Ref-ID': crypto.randomUUID(),
      },
      html: `<div style="background: #F5F3EF; padding: 32px 16px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;">
        <div style="max-width: 560px; margin: 0 auto;">
          <div style="background: linear-gradient(135deg, #C6A0F6, #B58DF5); padding: 40px 32px; text-align: center; border-radius: 20px 20px 0 0;">
            <span style="color: #1a1a1a; font-size: 22px; font-weight: 800; letter-spacing: -0.3px;">Welcome to Edible 🥗</span>
          </div>
          <div style="background: #ffffff; border-radius: 0 0 20px 20px; box-shadow: 0 8px 30px rgba(0,0,0,0.04); padding: 36px 32px 40px;">
            <h2 style="color: #1a1a1a; font-size: 20px; font-weight: 800; margin: 0 0 20px; line-height: 1.3;">You're in, ${name ? name.split(' ')[0] : 'there'} 👋</h2>

            <p style="color: #555; font-size: 15.5px; line-height: 1.65; margin: 0 0 20px;">
              Welcome to Edible, so glad you're here.
            </p>

            <p style="color: #555; font-size: 15.5px; line-height: 1.65; margin: 0 0 16px;">
              We've all been there.
            </p>

            <div style="margin: 0 0 20px;">
              <p style="color: #555; font-size: 15.5px; line-height: 1.6; margin: 0 0 10px; padding-left: 18px; position: relative;"><span style="color:#C6A0F6; position:absolute; left:0;">▪</span>You want to cook but don't know what to make so you order takeout</p>
              <p style="color: #555; font-size: 15.5px; line-height: 1.6; margin: 0 0 10px; padding-left: 18px; position: relative;"><span style="color:#C6A0F6; position:absolute; left:0;">▪</span>You get home from work too tired to think of dinner</p>
              <p style="color: #555; font-size: 15.5px; line-height: 1.6; margin: 0; padding-left: 18px; position: relative;"><span style="color:#C6A0F6; position:absolute; left:0;">▪</span>You buy groceries with good intentions, then watch them go to waste</p>
            </div>

            <p style="color: #555; font-size: 15.5px; line-height: 1.65; margin: 0 0 16px;">
              That's exactly why I built Edible.
            </p>

            <p style="color: #555; font-size: 15.5px; line-height: 1.65; margin: 0 0 20px;">
              I got tired of staring into my fridge every night with no idea what to make from what I actually had.
            </p>

            <p style="color: #555; font-size: 15.5px; line-height: 1.65; margin: 0 0 16px;">
              Now I just upload a grocery receipt, or type out what's in my kitchen — and Edible turns it into a full week of meals.
            </p>

            <p style="color: #555; font-size: 15.5px; line-height: 1.65; margin: 0 0 28px;">
              No more wasted groceries. No more "what should we eat" panic.
            </p>

            <a href="https://tryediblee.com" style="background: #C6A0F6; color: #1a1a1a; text-decoration: none; padding: 13px 26px; border-radius: 10px; font-size: 14.5px; font-weight: 700; display: inline-block;">
              Generate your first meal plan →
            </a>
            <p style="color: #999; font-size: 13px; margin: 12px 0 0;">Takes less than a minute. Try it with whatever's in your fridge right now.</p>

            <hr style="border: none; border-top: 1px solid #F0EEEA; margin: 28px 0 24px;" />

            <p style="color: #555; font-size: 14px; line-height: 1.65; margin: 0 0 4px;">Got stuck, have an idea, or just want to say what you made? Reply here — I read everything.</p>

            <p style="color: #1a1a1a; font-size: 14px; font-weight: 700; margin: 16px 0 0;">Praise</p>
            <p style="color: #999; font-size: 13px; margin: 2px 0 0;">Founder, Edible</p>
          </div>
          <p style="text-align: center; color: #A8A29A; font-size: 12px; margin: 20px 0 0;">Edible — Turn groceries into meal plans, instantly.</p>
        </div>
      </div>`
    })
    console.log(`[Welcome Email] 📧 Sent to ${email}`)
    res.json({ success: true })
  } catch (err) {
    console.error('[Welcome Email] ❌ Failed:', err.message)
    res.status(500).json({ error: err.message })
  }
})

// ─── Plan Expiry Check (called daily by Supabase cron) ─────────────────────
app.post('/api/check-plan-expiry', requireWebhookSecret, async (req, res) => {
  try {
    const now = new Date()
    const todayStart = new Date(now); todayStart.setHours(0,0,0,0)
    const tomorrowStart = new Date(todayStart); tomorrowStart.setDate(tomorrowStart.getDate() + 1)

    const { data: plans, error } = await supabaseAdmin
      .from('meal_plans')
      .select('id, user_id, title, activated_at, plan_data')

    if (error) throw error

    let endingSoonCount = 0
    let expiredCount = 0

    const emailShell = (bannerText, title, body, ctaText) => `
      <div style="background: #F5F3EF; padding: 32px 16px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;">
        <div style="max-width: 560px; margin: 0 auto;">
          <div style="background: linear-gradient(135deg, #C6A0F6, #B58DF5); padding: 40px 32px; text-align: center; border-radius: 20px 20px 0 0;">
            <span style="color: #1a1a1a; font-size: 22px; font-weight: 800; letter-spacing: -0.3px;">${bannerText}</span>
          </div>
          <div style="background: #ffffff; border-radius: 0 0 20px 20px; box-shadow: 0 8px 30px rgba(0,0,0,0.04); padding: 36px 32px 40px;">
            <h2 style="color: #1a1a1a; font-size: 20px; font-weight: 800; margin: 0 0 12px; line-height: 1.3;">${title}</h2>
            <p style="color: #555; font-size: 15.5px; line-height: 1.65; margin: 0 0 28px;">${body}</p>
            <a href="https://tryediblee.com/dashboard" style="background: #C6A0F6; color: #1a1a1a; text-decoration: none; padding: 13px 26px; border-radius: 10px; font-size: 14.5px; font-weight: 700; display: inline-block;">${ctaText} →</a>
          </div>
          <p style="text-align: center; color: #A8A29A; font-size: 12px; margin: 20px 0 0;">Edible — Turn groceries into meal plans, instantly.</p>
        </div>
      </div>`

    for (const plan of plans || []) {
      if (!plan.activated_at) continue
      const dayCount = plan.plan_data?.days?.length || 7
      const start = new Date(plan.activated_at); start.setHours(0,0,0,0)
      const lastValidDay = new Date(start)
      lastValidDay.setDate(lastValidDay.getDate() + dayCount - 1)
      const expiredDay = new Date(lastValidDay)
      expiredDay.setDate(expiredDay.getDate() + 1)

      const { data: userData } = await supabaseAdmin.auth.admin.getUserById(plan.user_id)
      const email = userData?.user?.email
      if (!email) continue

      // Ending soon: today IS the last valid day
      if (lastValidDay >= todayStart && lastValidDay < tomorrowStart) {
        try {
          await resend.emails.send({
            from: 'Edible <hello@tryediblee.com>',
            to: email,
            subject: 'Your meal plan ends today',
            reply_to: 'hello@tryediblee.com',
            headers: { 'X-Entity-Ref-ID': crypto.randomUUID() },
            html: emailShell(
              'Your Plan Ends Today ⏰',
              `Your "${plan.title}" meal plan ends today`,
              'This is your last day on this plan. Generate your next one now so you\'re not left guessing what to cook tomorrow.',
              'Generate new plan'
            )
          })
          endingSoonCount++
        } catch (e) { console.error('[PlanExpiry] Failed ending-soon email:', e.message) }
      }

      // Expired: today is the day after the last valid day
      if (expiredDay >= todayStart && expiredDay < tomorrowStart) {
        try {
          await resend.emails.send({
            from: 'Edible <hello@tryediblee.com>',
            to: email,
            subject: 'Your meal plan has ended',
            reply_to: 'hello@tryediblee.com',
            headers: { 'X-Entity-Ref-ID': crypto.randomUUID() },
            html: emailShell(
              'Your Plan Has Ended 📭',
              `Your "${plan.title}" meal plan has finished`,
              'That\'s a wrap on this week\'s meals. Upload your groceries and get your next plan in seconds.',
              'Generate new plan'
            )
          })
          expiredCount++
        } catch (e) { console.error('[PlanExpiry] Failed expired email:', e.message) }
      }
    }

    console.log(`[PlanExpiry] Sent ${endingSoonCount} ending-soon, ${expiredCount} expired emails`)
    res.json({ success: true, endingSoonCount, expiredCount })
  } catch (err) {
    console.error('[PlanExpiry] Error:', err)
    res.status(500).json({ error: err.message })
  }
})

// ─── First Plan Milestone Email (called by Supabase webhook) ───────────────
app.post('/api/first-plan-check', requireWebhookSecret, async (req, res) => {
  try {
    const record = req.body?.record
    if (!record?.user_id) return res.status(400).json({ error: 'Missing record.user_id' })

    const { count } = await supabaseAdmin
      .from('meal_plans')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', record.user_id)

    if (count !== 1) return res.json({ skipped: true, reason: 'not first plan' })

    const { data: userData } = await supabaseAdmin.auth.admin.getUserById(record.user_id)
    const email = userData?.user?.email
    if (!email) return res.json({ skipped: true, reason: 'no email' })

    await resend.emails.send({
      from: 'Edible <hello@tryediblee.com>',
      to: email,
      subject: 'Your first meal plan is ready 🎉',
      reply_to: 'hello@tryediblee.com',
      headers: { 'X-Entity-Ref-ID': crypto.randomUUID() },
      html: `<div style="background: #F5F3EF; padding: 32px 16px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;">
        <div style="max-width: 560px; margin: 0 auto;">
          <div style="background: linear-gradient(135deg, #C6A0F6, #B58DF5); padding: 40px 32px; text-align: center; border-radius: 20px 20px 0 0;">
            <span style="color: #1a1a1a; font-size: 22px; font-weight: 800; letter-spacing: -0.3px;">Your First Plan is Ready 🎉</span>
          </div>
          <div style="background: #ffffff; border-radius: 0 0 20px 20px; box-shadow: 0 8px 30px rgba(0,0,0,0.04); padding: 36px 32px 40px;">
            <h2 style="color: #1a1a1a; font-size: 20px; font-weight: 800; margin: 0 0 12px; line-height: 1.3;">Your first plan is saved</h2>
            <p style="color: #555; font-size: 15.5px; line-height: 1.65; margin: 0 0 28px;">It's ready and waiting for you. Come back anytime to check today's meals, swap a recipe, or start your next week.</p>
            <a href="https://tryediblee.com/dashboard" style="background: #C6A0F6; color: #1a1a1a; text-decoration: none; padding: 13px 26px; border-radius: 10px; font-size: 14.5px; font-weight: 700; display: inline-block;">View your plan →</a>
          </div>
          <p style="text-align: center; color: #A8A29A; font-size: 12px; margin: 20px 0 0;">Edible — Turn groceries into meal plans, instantly.</p>
        </div>
      </div>`
    })

    console.log(`[FirstPlan] 📧 Milestone email sent to ${email}`)
    res.json({ success: true })
  } catch (err) {
    console.error('[FirstPlan] Error:', err)
    res.status(500).json({ error: err.message })
  }
})

// ─── New Signup Notification (called by Supabase trigger on auth.users) ────
app.post('/api/notify-signup', requireWebhookSecret, async (req, res) => {
  try {
    // Accept either a raw payload or a Supabase Database Webhook { record } envelope
    const record = req.body?.record ?? req.body ?? {}
    const email = record.email
    const createdAt = record.created_at || new Date().toISOString()
    const provider =
      record.provider ||
      record.raw_app_meta_data?.provider ||
      (Array.isArray(record.raw_app_meta_data?.providers) ? record.raw_app_meta_data.providers[0] : null) ||
      record.app_metadata?.provider ||
      'email'
    const userId = record.id || record.user_id || 'unknown'

    if (!email) return res.status(400).json({ error: 'Missing email in payload' })

    const authMethod = provider === 'google' ? 'Google OAuth' : 'Email/password'
    const escapeHtml = (value) =>
      String(value).replace(/[&<>"']/g, (character) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character])

    // Resend v6 resolves { data, error } instead of throwing on API errors
    // (unverified domain, test-mode recipient restriction, bad key). Check it,
    // otherwise a rejected send is silently reported as success.
    const { data, error } = await resend.emails.send({
      from: 'Edible <hello@tryediblee.com>',
      to: 'theketofeed.ceo@gmail.com',
      reply_to: email,
      subject: `Someone just signed up for Edible: ${email}`,
      text: [
        'Someone just signed up for Edible',
        '',
        `Email:      ${email}`,
        `Signed up:  ${createdAt}`,
        `Method:     ${authMethod}`,
        `User ID:    ${userId}`,
      ].join('\n'),
      html: `<div style="margin: 0; padding: 32px 16px; background-color: #f5f2fa; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif; color: #292238;">
  <div style="max-width: 560px; margin: 0 auto; overflow: hidden; background-color: #ffffff; border: 1px solid #e9e3f2; border-radius: 18px;">
    <div style="padding: 34px 28px 30px; text-align: center; background-color: #ddd6fe; background-image: linear-gradient(135deg, #e9e3ff 0%, #c4b5fd 100%);">
      <div style="margin-bottom: 16px; color: #5b4b78; font-size: 12px; font-weight: 700; letter-spacing: 1.8px; text-transform: uppercase;">Edible · New member</div>
      <h1 style="margin: 0; color: #302343; font-size: 27px; line-height: 1.25; font-weight: 700; letter-spacing: -0.6px;">Someone just signed up</h1>
      <p style="margin: 10px 0 0; color: #514365; font-size: 15px; line-height: 1.5;">A new member just joined your community.</p>
    </div>
    <div style="padding: 30px 28px 26px;">
      <p style="margin: 0 0 18px; color: #625b6d; font-size: 14px; line-height: 1.6;">Here are the signup details:</p>
      <table role="presentation" style="width: 100%; border: 1px solid #eeeaf3; border-radius: 12px; border-collapse: separate; border-spacing: 0; background-color: #fcfbfe; font-size: 14px; line-height: 1.5;">
        <tr>
          <td style="width: 112px; padding: 13px 14px; border-bottom: 1px solid #eeeaf3; color: #746c80; vertical-align: top;">Email</td>
          <td style="padding: 13px 14px; border-bottom: 1px solid #eeeaf3; color: #302a39; font-weight: 600; word-break: break-word;">${escapeHtml(email)}</td>
        </tr>
        <tr>
          <td style="padding: 13px 14px; border-bottom: 1px solid #eeeaf3; color: #746c80; vertical-align: top;">Signed up</td>
          <td style="padding: 13px 14px; border-bottom: 1px solid #eeeaf3; color: #302a39; font-weight: 600;">${escapeHtml(createdAt)}</td>
        </tr>
        <tr>
          <td style="padding: 13px 14px; border-bottom: 1px solid #eeeaf3; color: #746c80; vertical-align: top;">Method</td>
          <td style="padding: 13px 14px; border-bottom: 1px solid #eeeaf3; color: #302a39; font-weight: 600;">${escapeHtml(authMethod)}</td>
        </tr>
        <tr>
          <td style="padding: 13px 14px; color: #746c80; vertical-align: top;">User ID</td>
          <td style="padding: 13px 14px; color: #302a39; font-weight: 600; word-break: break-word;">${escapeHtml(userId)}</td>
        </tr>
      </table>
      <p style="margin: 22px 0 0; color: #8a8294; font-size: 12px; line-height: 1.5; text-align: center;">This is an automatic notification from Edible.</p>
    </div>
  </div>
</div>`,
    })

    if (error) {
      console.error('[Signup Notify] ❌ Resend rejected the send:', JSON.stringify(error))
      return res.status(502).json({ error: error.message || 'Resend send failed', resend: error })
    }

    console.log(`[Signup Notify] 📧 Notified owner about ${email} (${authMethod}) id=${data?.id}`)
    res.json({ success: true, id: data?.id })
  } catch (err) {
    console.error('[Signup Notify] ❌ Failed:', err.message)
    res.status(500).json({ error: err.message })
  }
})

// ─── Health check ──────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
	res.json({ status: 'ok', timestamp: new Date().toISOString() })
})

app.listen(PORT, () => {
	console.log(`✅ Backend running on http://localhost:${PORT}`)
	console.log(`📍 Claude proxy: http://localhost:${PORT}/api/claude`)
})
