import type { MealPlanResult } from '../utils/types'

export interface PlanDraft {
	result: MealPlanResult
	title: string
	createdAt: string
}

export const PLAN_DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const PLAN_DRAFT_CHANGE_EVENT = 'edible:plan-draft-change'

export function getPlanDraftKey(userId: string): string {
	return `edible_plan_draft_${userId}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPlanDraft(value: unknown): value is PlanDraft {
	if (!isRecord(value) || !isRecord(value.result)) return false
	return typeof value.title === 'string'
		&& typeof value.createdAt === 'string'
		&& typeof value.result.diet === 'string'
		&& typeof value.result.totalDays === 'number'
		&& Array.isArray(value.result.days)
}

function notifyPlanDraftChanged(): void {
	window.dispatchEvent(new Event(PLAN_DRAFT_CHANGE_EVENT))
}

export function readPlanDraft(userId: string, now = new Date()): PlanDraft | null {
	const key = getPlanDraftKey(userId)
	const stored = localStorage.getItem(key)
	if (!stored) return null

	let parsed: unknown
	try {
		parsed = JSON.parse(stored)
	} catch (error) {
		console.error('Failed to parse saved plan draft:', error)
		localStorage.removeItem(key)
		notifyPlanDraftChanged()
		return null
	}

	if (!isPlanDraft(parsed)) {
		localStorage.removeItem(key)
		notifyPlanDraftChanged()
		return null
	}

	const createdAt = Date.parse(parsed.createdAt)
	if (!Number.isFinite(createdAt) || now.getTime() - createdAt >= PLAN_DRAFT_MAX_AGE_MS) {
		localStorage.removeItem(key)
		notifyPlanDraftChanged()
		return null
	}

	return parsed
}

export function writePlanDraft(
	userId: string,
	result: MealPlanResult,
	title: string,
	createdAt = new Date()
): PlanDraft {
	const draft: PlanDraft = { result, title, createdAt: createdAt.toISOString() }
	localStorage.setItem(getPlanDraftKey(userId), JSON.stringify(draft))
	notifyPlanDraftChanged()
	return draft
}

export function clearPlanDraft(userId: string): void {
	localStorage.removeItem(getPlanDraftKey(userId))
	notifyPlanDraftChanged()
}
