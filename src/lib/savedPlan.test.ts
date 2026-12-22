import { describe, expect, it } from 'vitest'
import { getPlanDaysRemaining, isPlanActive } from './savedPlan'

describe('plan activity', () => {
	const plan = {
		activatedAt: '2026-12-09T14:30:00.000Z',
		days: Array.from({ length: 7 }, () => ({})),
	}

	it('marks the plan active through its last planned day', () => {
		expect(isPlanActive(plan, new Date('2026-12-15T12:00:00.000Z'))).toBe(true)
		expect(getPlanDaysRemaining(plan, new Date('2026-12-15T12:00:00.000Z'))).toBe(1)
	})

	it('marks the Dec 9 plan inactive after its seven planned days', () => {
		expect(isPlanActive(plan, new Date('2026-12-22T12:00:00.000Z'))).toBe(false)
		expect(getPlanDaysRemaining(plan, new Date('2026-12-22T12:00:00.000Z'))).toBe(0)
	})
})
