import type { MealPlanResult } from '../utils/types'
import { beforeEach, describe, expect, it } from 'vitest'
import { clearPlanDraft, getPlanDraftKey, PLAN_DRAFT_MAX_AGE_MS, readPlanDraft, writePlanDraft } from './planDraft'

const result: MealPlanResult = {
	sourceItems: [],
	sourceText: '',
	diet: 'Balanced',
	totalDays: 1,
	days: [{ day: 'Day 1', Breakfast: { title: 'Breakfast', servings: 1, prepTime: 0, cookTime: 0, totalTime: 0, instructions: [], ingredients: [] } }],
}

describe('plan drafts', () => {
	beforeEach(() => localStorage.clear())

	it('stores a user-scoped draft and reads it until its seven-day limit', () => {
		const userId = 'user-1'
		const createdAt = new Date('2026-12-01T10:00:00.000Z')
		writePlanDraft(userId, result, 'My plan', createdAt)

		expect(readPlanDraft(userId, new Date(createdAt.getTime() + PLAN_DRAFT_MAX_AGE_MS - 1))).toMatchObject({
			title: 'My plan',
			result,
			createdAt: createdAt.toISOString(),
		})
		expect(readPlanDraft('user-2', createdAt)).toBeNull()
	})

	it('removes a draft at seven days', () => {
		const userId = 'user-1'
		const createdAt = new Date('2026-12-01T10:00:00.000Z')
		writePlanDraft(userId, result, 'My plan', createdAt)

		expect(readPlanDraft(userId, new Date(createdAt.getTime() + PLAN_DRAFT_MAX_AGE_MS))).toBeNull()
		expect(localStorage.getItem(getPlanDraftKey(userId))).toBeNull()
	})

	it('clears only the requested user draft', () => {
		writePlanDraft('user-1', result, 'My plan')
		writePlanDraft('user-2', result, 'Other plan')

		clearPlanDraft('user-1')

		expect(readPlanDraft('user-1')).toBeNull()
		expect(readPlanDraft('user-2')?.title).toBe('Other plan')
	})
})
