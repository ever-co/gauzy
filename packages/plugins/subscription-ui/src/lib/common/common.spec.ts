import { OperationStatus } from '@gauzy/contracts';
import { ISubscription } from '../models/subscription.model';
import {
	apiError,
	billingRun,
	cycle,
	noAnswer,
	runLine,
	runPreview,
	subscription
} from '../testing/subscription-fixtures';
import { billingYears } from './billing-months';
import { dayAfter, dayOf, endOfDay, startOfDay } from './day';
import { percentOf, typeable, typedAmount, typedPercent, typedQuantity, typedWhole } from './decimal';
import { changeRefusalKey, refusalOf } from './refusal';
import { RetryKey } from './retry-key';
import { reasonKey, runOf } from './run-lines';
import { runErrorOf, runProgressOf, runResultOf } from './run-progress';
import { cycleActions, subscriptionActions } from './subscription-actions';
import { nextBillOf, stateNote } from './subscription-status';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

describe('Typed numbers', () => {
	it('keep every digit that was typed', () => {
		expect(typedAmount('0012,50', 'EUR')).toBe('12.5');
		expect(typedAmount('9007199254740993.01', 'USD')).toBe('9007199254740993.01');
		expect(typedQuantity('0.000001')).toBe('0.000001');
	});

	it.each([
		['more decimals than the currency has', typedAmount('10.5', 'JPY')],
		['a sign', typedAmount('-1', 'EUR')],
		['a word', typedAmount('ten', 'EUR')],
		['a quantity of nothing', typedQuantity('0,0')],
		['half a period', typedWhole('1.5', 1)],
		['less than the least', typedWhole('0', 1)],
		['more than the whole', typedPercent('100.1')]
	])('refuse %s', (_, typed) => expect(typed).toBeNull());

	it.each([
		['12.5', '0.125'],
		['100', '1'],
		['0,0001', '0.000001'],
		['7', '0.07']
	])('turn %s percent into %s and back', (percent, fraction) => {
		expect(typedPercent(percent)).toBe(fraction);
		expect(percentOf(fraction)).toBe(percent.replace(',', '.'));
	});

	it('are shown without the zeros the API adds', () => {
		expect(typeable('2.500000')).toBe('2.5');
		expect(typeable('30.000000')).toBe('30');
		expect(typeable(null)).toBe('');
	});

	it('are read right when a database hands over even the smallest ones as numbers', () => {
		expect(typeable(0.000001)).toBe('0.000001');
		expect(typedPercent(percentOf(0.000001))).toBe('0.000001');
		expect(typeable(30)).toBe('30');
	});
});

describe('Days', () => {
	const now = new Date(2026, 11, 31, 15, 30);

	it('begin and end in the time zone of the person', () => {
		expect(dayOf(now)).toBe('2026-12-31');
		expect(dayAfter(now)).toBe('2027-01-01');
		expect(startOfDay('2027-02-01')).toBe(new Date(2027, 1, 1).toISOString());
		expect(endOfDay('2026-12-30', now)).toBe(new Date(2026, 11, 30, 23, 59, 59, 999).toISOString());
	});

	it('say nothing for today, which the API takes as now', () => {
		expect(endOfDay('2026-12-31', now)).toBeUndefined();
		expect(startOfDay('')).toBeUndefined();
	});
});

describe('Refusals', () => {
	it.each([
		[apiError(403), 'permission'],
		[apiError(404, undefined, 'Cannot GET /api/subscriptions'), 'off'],
		[apiError(404, undefined, 'The requested record was not found'), 'not-found'],
		[apiError(500), 'failed'],
		[noAnswer(), 'failed']
	])('of a page are told apart (%#)', (error, refusal) => expect(refusalOf(error)).toBe(refusal));

	it.each([
		[apiError(412, 'ENTITY_VERSION_CONFLICT'), 'CHANGED_MEANWHILE'],
		[apiError(400, undefined, 'SUBSCRIPTION_CURRENCY_MISMATCH: the plan is priced in USD.'), 'OTHER_CURRENCY'],
		[apiError(409, 'SUBSCRIPTION_PLAN_CODE_TAKEN'), 'CODE_TAKEN'],
		[apiError(400), 'NOT_SAVED'],
		[noAnswer(), 'NO_ANSWER']
	])('of a change are put in words (%#)', (error, key) =>
		expect(changeRefusalKey(error)).toBe(`SUBSCRIPTIONS.ERRORS.${key}`)
	);
});

describe('RetryKey', () => {
	it('stays the same until the API has answered, or something else is asked', () => {
		const key = new RetryKey();
		const first = key.for({ planId: 'plan-2' });
		key.failed(noAnswer());
		expect(key.for({ planId: 'plan-2' })).toBe(first);
		key.failed(apiError(409, 'IDEMPOTENCY_IN_PROGRESS'));
		expect(key.for({ planId: 'plan-2' })).toBe(first);
		const other = key.for({ planId: 'plan-3' });
		expect(other).not.toBe(first);
		key.failed(apiError(400));
		expect(key.for({ planId: 'plan-3' })).not.toBe(other);
	});
});

describe('Actions', () => {
	it.each([
		['PENDING', ['activate', 'changePlan', 'cancel', 'expire']],
		['ACTIVE', ['changePlan', 'pause', 'cancel', 'expire']],
		['PAUSED', ['resume', 'changePlan', 'cancel', 'expire']],
		['FAILED', ['changePlan', 'cancel', 'expire']],
		['CANCELED', []],
		['EXPIRED', []]
	] as const)('of a subscription that is %s', (status, actions) => {
		expect(subscriptionActions(subscription({ status }), true)).toEqual(actions);
		expect(subscriptionActions(subscription({ status }), false)).toEqual([]);
	});

	it('take a cancellation back only while it waits', () => {
		const waiting = { metadata: { cancelAtPeriodEnd: true } };
		expect(subscriptionActions(subscription(waiting), true)).toContain('undoCancellation');
		expect(subscriptionActions(subscription({ ...waiting, status: 'CANCELED' }), true)).toEqual([]);
	});

	it.each([
		['PENDING', ['pay', 'waive']],
		['INVOICED', ['pay']],
		['FAILED', ['pay', 'waive']],
		['PAID', ['refund']],
		['WAIVED', []],
		['REFUNDED', []]
	] as const)('of a period that is %s', (status, actions) => {
		expect(cycleActions(cycle({ status }), true)).toEqual(actions);
		expect(cycleActions(cycle({ status }), false)).toEqual([]);
	});
});

describe('The note beside a state', () => {
	const now = new Date('2026-12-28T12:00:00.000Z');

	it.each([
		[{ metadata: { cancelAtPeriodEnd: true } }, 'ENDS_ON', '2027-01-01T12:00:00.000Z'],
		[{ status: 'PAUSED', pausedUntil: '2027-03-01T00:00:00.000Z' }, 'RESUMES_ON', '2027-03-01T00:00:00.000Z'],
		[{ metadata: { trialEndsAt: '2027-01-10T00:00:00.000Z' } }, 'TRIAL_UNTIL', '2027-01-10T00:00:00.000Z']
	] as const)('names the date that matters (%#)', (overrides, key, date) => {
		expect(stateNote(subscription(overrides), now)).toEqual({ key: `SUBSCRIPTIONS.NOTE.${key}`, date });
	});

	it.each([
		{},
		{ metadata: { trialEndsAt: '2026-12-01T00:00:00.000Z' } },
		{ status: 'CANCELED', metadata: { cancelAtPeriodEnd: true } }
	] as const)('is left out when there is nothing to wait for (%#)', (overrides) => {
		expect(stateNote(subscription(overrides), now)).toBeNull();
	});
});

describe('The months of the billing history', () => {
	const now = new Date(2026, 1, 15);
	const inMonth = (year: number, month: number, status: 'PAID' | 'FAILED' | 'WAIVED') =>
		cycle({ id: `${year}-${month}-${status}`, status, periodStart: new Date(year, month, 10).toISOString() });

	it('are the last 36, the newest year first', () => {
		const years = billingYears([], now);
		expect(years.map((year) => year.year)).toEqual([2026, 2025, 2024, 2023]);
		const months = years.flatMap((year) => year.months.filter(Boolean));
		expect(months).toHaveLength(36);
		expect(years[0].months[2]).toBeNull();
		expect(years[3].months.findIndex(Boolean)).toBe(2);
	});

	it('show the outcome that most needs somebody', () => {
		const [year] = billingYears(
			[inMonth(2026, 0, 'PAID'), inMonth(2026, 0, 'FAILED'), inMonth(2026, 1, 'WAIVED')],
			now
		);
		expect(year.months[0]).toMatchObject({ key: '2026-01', outcome: 'FAILED' });
		expect(year.months[0]?.cycles).toHaveLength(2);
		expect(year.months[1]?.outcome).toBe('WAIVED');
	});
});

describe('The next bill', () => {
	const day = '2027-01-01T12:00:00.000Z';
	const ending = { metadata: { cancelAtPeriodEnd: true } };

	it.each([
		['of an active subscription is on its day', {}, day],
		['comes when a trial is over', { status: 'PENDING', metadata: { trialEndsAt: day } }, day],
		[
			'still comes when the subscription ends after it',
			{ ...ending, currentPeriodEnd: '2027-02-01T12:00:00.000Z' },
			day
		],
		['does not come when the subscription ends first', ending, null],
		['does not come while the subscription is paused', { status: 'PAUSED' }, null],
		['does not come before the subscription is activated', { status: 'PENDING' }, null]
	] as [string, Partial<ISubscription>, string | null][])('%s', (_, overrides, expected) => {
		expect(nextBillOf(subscription(overrides))).toBe(expected);
	});
});

describe('Billing runs', () => {
	it('do what the preview showed: its subscriptions, at its moment', () => {
		const preview = runPreview({
			lines: [
				runLine({ subscriptionId: 'bill', decision: 'BILL' }),
				runLine({ subscriptionId: 'hold', decision: 'HOLD' }),
				runLine({ subscriptionId: 'expire', decision: 'EXPIRE' }),
				runLine({ subscriptionId: 'refuse', decision: 'REFUSE' }),
				runLine({ subscriptionId: 'cancel', decision: 'CANCEL' }),
				runLine({ subscriptionId: 'fail', decision: 'FAIL' }),
				runLine({ subscriptionId: 'skip', decision: 'SKIP' }),
				runLine({ subscriptionId: 'resume', decision: 'SKIP', resumes: true })
			]
		});
		// A run records a charge that fails, for the next attempt to follow, and ends a pause that has run out.
		expect(runOf(preview)).toEqual({
			asOf: preview.asOf,
			subscriptionIds: ['bill', 'expire', 'cancel', 'fail', 'resume']
		});
	});

	it('are as far as their bill step came, also when it stopped before its deadline', () => {
		const steps = [
			{ name: 'select', output: { subscriptionIds: ['a', 'b', 'c'] } },
			// A subscription that could not be chosen has an outcome too, and is none of those that were.
			{
				name: 'bill',
				status: 'COMPLETED',
				output: { outcomes: [{ subscriptionId: 'x' }, { subscriptionId: 'a' }] }
			}
		] as never;
		expect(runProgressOf(billingRun({ steps, state: null }))).toEqual({ done: 1, total: 3 });
	});

	it('have words for the reasons they know, and leave the others to the API', () => {
		expect(reasonKey('SUBSCRIPTION_PAUSED')).toBe('SUBSCRIPTIONS.REASONS.SUBSCRIPTION_PAUSED');
		expect(reasonKey('SOMETHING_NEW')).toBeNull();
		expect(reasonKey(undefined)).toBeNull();
	});

	it('say how far they are once the subscriptions are chosen', () => {
		const steps = [{ name: 'select', output: { subscriptionIds: ['a', 'b', 'c'] } }] as never;
		const state = { variables: { billingOutcomes: [{ subscriptionId: 'a' }, { subscriptionId: 'b' }] } } as never;
		expect(runProgressOf(billingRun({ status: OperationStatus.RUNNING }))).toBeNull();
		expect(runProgressOf(billingRun({ steps, state }))).toEqual({ done: 2, total: 3 });
	});

	it('are read from the output of the operation, and their error from its message', () => {
		expect(runResultOf(billingRun({}, { examined: 3, billed: 2, failed: 1 }))).toMatchObject({
			billed: 2,
			failed: 1
		});
		expect(runResultOf(billingRun())).toBeNull();
		expect(runErrorOf(billingRun({ lastError: '{"message":"The database went away."}' }))).toBe(
			'The database went away.'
		);
		expect(runErrorOf(billingRun({ lastError: 'Stopped.' }))).toBe('Stopped.');
	});
});
