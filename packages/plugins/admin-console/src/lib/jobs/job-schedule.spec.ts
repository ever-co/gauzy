/**
 * A schedule override is checked before it is stored: a cron expression the scheduler's library accepts, or an
 * interval within the bounds of a timer.
 *
 * `@gauzy/core` is the error catalogue here: its barrel boots the whole application graph.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/core/errors/api-error-codes'),
	...jest.requireActual('@gauzy/core/src/lib/core/errors/api-exception')
}));

import { HttpStatus } from '@nestjs/common';
import { ApiErrorCode, ApiException } from '@gauzy/core';
import { assertJobSchedule, JOB_INTERVAL_MAX_MS, scheduleOverrideOf } from './job-schedule';

/** The refusal an expression gets, or nothing when it is accepted. */
function refusalOf(expression: string): { status: number; code: string; details: Record<string, unknown> } | null {
	try {
		assertJobSchedule(expression);
		return null;
	} catch (error) {
		const refusal = error as ApiException;
		return { status: refusal.getStatus(), code: refusal.code, details: refusal.details ?? {} };
	}
}

describe('assertJobSchedule', () => {
	it.each(['*/5 * * * *', '0 */10 * * * *', '@daily', '0 2 * * MON', 'every:1000', 'every:60000'])(
		'accepts %s',
		(expression) => {
			expect(assertJobSchedule(expression)).toBe(expression);
		}
	);

	it('stores the expression trimmed', () => {
		expect(assertJobSchedule('  0 3 * * *  ')).toBe('0 3 * * *');
	});

	it.each([
		['61 * * * *', 'out of range'],
		['*/0 * * * *', 'step of zero'],
		['* * *', 'Too few fields'],
		['every five minutes', 'Unknown alias'],
		['every:999', 'from 1000'],
		[`every:${JOB_INTERVAL_MAX_MS + 1}`, 'from 1000'],
		['every:1.5', 'whole number'],
		['every:-5000', 'whole number'],
		['every:', 'whole number'],
		[`0 0 1 1 * ${'x'.repeat(60)}`, 'at most 64 characters']
	])('refuses %s with ADMIN_SCHEDULE_INVALID naming the problem', (expression, problem) => {
		const refusal = refusalOf(expression);

		expect(refusal).toEqual({
			status: HttpStatus.BAD_REQUEST,
			code: ApiErrorCode.ADMIN_SCHEDULE_INVALID,
			details: { scheduleOverride: expression.trim(), problem: expect.stringContaining(problem) }
		});
	});
});

describe('scheduleOverrideOf', () => {
	it('leaves the override alone when the change states none', () => {
		expect(scheduleOverrideOf(undefined)).toBeUndefined();
	});

	it('clears it for null or an empty text', () => {
		expect(scheduleOverrideOf(null)).toBeNull();
		expect(scheduleOverrideOf('   ')).toBeNull();
	});

	it('checks any other value before it is stored', () => {
		expect(scheduleOverrideOf('every:300000')).toBe('every:300000');
		expect(() => scheduleOverrideOf('every:10')).toThrow(ApiException);
	});
});
