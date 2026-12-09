import { HttpStatus } from '@nestjs/common';
import { validateCronExpression } from 'cron';
import { ApiErrorCode, ApiException } from '@gauzy/core';

/** The longest expression the control's `scheduleOverride` column holds. */
export const JOB_SCHEDULE_MAX_LENGTH = 64;

/** The shortest interval an override may set: a pass every second at most. */
export const JOB_INTERVAL_MIN_MS = 1_000;

/** The longest delay a Node.js timer keeps; a longer one fires at once instead. */
export const JOB_INTERVAL_MAX_MS = 2_147_483_647;

const INTERVAL_PREFIX = 'every:';
const WHOLE_NUMBER = /^\d+$/;

/** Why an expression cannot be a job's schedule, or nothing when it can. */
type ScheduleProblem = string | null;

function intervalProblem(milliseconds: string): ScheduleProblem {
	if (!WHOLE_NUMBER.test(milliseconds)) {
		return `an interval is "${INTERVAL_PREFIX}" followed by a whole number of milliseconds`;
	}
	const value = Number(milliseconds);
	const tooShort = value < JOB_INTERVAL_MIN_MS;
	const tooLong = value > JOB_INTERVAL_MAX_MS;
	if (tooShort || tooLong) {
		return `an interval runs from ${JOB_INTERVAL_MIN_MS} to ${JOB_INTERVAL_MAX_MS} milliseconds`;
	}
	return null;
}

/** The cron syntax the scheduler hands its timers, checked by the library that runs them. */
function cronProblem(expression: string): ScheduleProblem {
	const check = validateCronExpression(expression);
	if (check.valid) {
		return null;
	}
	return check.error?.message ?? 'not a cron expression';
}

function scheduleProblem(expression: string): ScheduleProblem {
	if (expression.length > JOB_SCHEDULE_MAX_LENGTH) {
		return `a schedule holds at most ${JOB_SCHEDULE_MAX_LENGTH} characters`;
	}
	if (expression.startsWith(INTERVAL_PREFIX)) {
		return intervalProblem(expression.slice(INTERVAL_PREFIX.length));
	}
	return cronProblem(expression);
}

/**
 * The schedule an override sets, checked before it is stored: a cron expression the scheduler can run, or
 * `every:<ms>` from one second to the longest delay a timer keeps.
 *
 * @param expression The override as the operator wrote it.
 * @returns The expression, trimmed.
 * @throws ApiException 400 `ADMIN_SCHEDULE_INVALID` naming the expression and what is wrong with it.
 */
export function assertJobSchedule(expression: string): string {
	const trimmed = expression.trim();
	const problem = scheduleProblem(trimmed);
	if (problem === null) {
		return trimmed;
	}
	throw new ApiException(
		HttpStatus.BAD_REQUEST,
		ApiErrorCode.ADMIN_SCHEDULE_INVALID,
		`"${trimmed}" is not a schedule a job can run on: ${problem}.`,
		{ scheduleOverride: trimmed, problem }
	);
}

/**
 * What a control change does to the override: `undefined` leaves it as it is, `null` or an empty text clears it
 * (the declared schedule applies again), and anything else must be a schedule a job can run on.
 *
 * @param value The `scheduleOverride` of the change.
 * @returns The override to store, `null` to clear it, or `undefined` to leave it.
 */
export function scheduleOverrideOf(value: string | null | undefined): string | null | undefined {
	if (value === undefined) {
		return undefined;
	}
	if (value === null) {
		return null;
	}
	const isBlank = value.trim().length === 0;
	if (isBlank) {
		return null;
	}
	return assertJobSchedule(value);
}
