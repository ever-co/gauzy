/**
 * The instants the subscription routes take in a JSON body, read through the pipe those routes state.
 *
 * A JSON body carries an instant as RFC 3339 text or a millisecond count, never as a `Date`, and `@IsDate()` alone
 * refuses both ("must be a Date instance"). Each member below is read as a `Date` before it is validated, as the
 * billing run's `asOf` always was; a `Date`, a missing member and null keep reaching the handler as they did.
 *
 * Unlike `asOf`, these members read only ISO 8601 text on a real day and a millisecond count. A boolean, a list or an
 * object was refused before they were read at all, and still is: the engine's own conversion turns `true` into an
 * instant in 1970.
 *
 * `@gauzy/core` boots the whole application graph from its barrel; the DTOs read only the money layer and the base
 * DTO's class from it, and the base DTO's tenant members are not what these cases are about.
 */
jest.mock('@gauzy/core', () => ({
	Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
	TenantOrganizationBaseDTO: class TenantOrganizationBaseDTO {}
}));

import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { PauseSubscriptionDTO, RunSubscriptionBillingDTO } from './subscription/dto/subscription-action.dto';
import {
	CreateSubscriptionBillingDTO,
	PaySubscriptionBillingDTO,
	UpdateSubscriptionBillingDTO
} from './subscription-billing/dto';

const SUBSCRIPTION = '00000000-0000-4000-8000-000000000901';
const NOVEMBER_26 = new Date('2026-11-26T00:00:00.000Z');
const DECEMBER_26 = new Date('2026-12-26T00:00:00.000Z');

/** November 26 in each form a JSON body carries it. */
const SENT_FORMS: [string, string | number][] = [
	['RFC 3339 text', NOVEMBER_26.toISOString()],
	['a millisecond count', NOVEMBER_26.getTime()]
];

/** November 26 in each form the members read by the subscription instant rule take it. */
const INSTANT_FORMS: [string, string | number][] = [
	...SENT_FORMS,
	['RFC 3339 text with spaces around it', ` ${NOVEMBER_26.toISOString()} `],
	['date-time text with no zone', '2026-11-26T00:00:00']
];

/** Values a JSON body can carry in an instant's place that name no instant. */
const NOT_INSTANTS: [string, unknown][] = [
	['a boolean', true],
	['a one-item list of RFC 3339 text', [NOVEMBER_26.toISOString()]],
	['an object', { at: NOVEMBER_26.toISOString() }],
	['a day the calendar does not have', '2026-02-30'],
	['text that is not ISO 8601', 'November 26, 2026'],
	['the basic ISO 8601 form', '20261126T000000Z']
];

/** The pipe every one of these routes states: `@UseValidationPipe({ transform: true, whitelist: true })`. */
const ROUTE_PIPE = new ValidationPipe({ transform: true, whitelist: true });

/**
 * @param metatype The DTO the route declares for its body.
 * @param body The body a caller sent.
 * @returns The body as the route's pipe hands it to the handler.
 * @throws BadRequestException when the pipe refuses the body.
 */
async function readByRoutePipe<T>(metatype: new () => T, body: Record<string, unknown>): Promise<T> {
	return await ROUTE_PIPE.transform(body, { type: 'body', metatype, data: '' });
}

describe('POST /subscriptions/:id/pause', () => {
	it.each(INSTANT_FORMS)('reads an until sent as %s as that instant', async (_form, sent) => {
		const read = await readByRoutePipe(PauseSubscriptionDTO, { until: sent, reason: 'Marie is away.' });

		expect(read.until).toEqual(NOVEMBER_26);
		expect(read.reason).toBe('Marie is away.');
	});

	it('takes a Date, null or no until as it did', async () => {
		await expect(readByRoutePipe(PauseSubscriptionDTO, { until: NOVEMBER_26 })).resolves.toEqual({
			until: NOVEMBER_26
		});
		await expect(readByRoutePipe(PauseSubscriptionDTO, { until: null })).resolves.toEqual({ until: null });
		await expect(readByRoutePipe(PauseSubscriptionDTO, { reason: 'Marie is away.' })).resolves.toEqual({
			reason: 'Marie is away.'
		});
	});

	it('still refuses text that names no instant', async () => {
		await expect(readByRoutePipe(PauseSubscriptionDTO, { until: 'next week' })).rejects.toThrow(
			BadRequestException
		);
	});

	it.each(NOT_INSTANTS)('refuses an until sent as %s', async (_form, sent) => {
		await expect(readByRoutePipe(PauseSubscriptionDTO, { until: sent })).rejects.toThrow(BadRequestException);
	});
});

describe('POST /subscription-billings', () => {
	/**
	 * @param members The members that replace the cycle's own.
	 * @returns A cycle body with a readable period, an amount and a currency.
	 */
	function cycleBody(members: Record<string, unknown>): Record<string, unknown> {
		return {
			subscriptionId: SUBSCRIPTION,
			periodStart: NOVEMBER_26.toISOString(),
			periodEnd: DECEMBER_26.toISOString(),
			amount: '120.000000',
			currency: 'USD',
			...members
		};
	}

	it.each(INSTANT_FORMS)('reads a period and a due date sent as %s as those instants', async (_form, sent) => {
		const read = await readByRoutePipe(CreateSubscriptionBillingDTO, {
			subscriptionId: SUBSCRIPTION,
			periodStart: sent,
			periodEnd: DECEMBER_26.toISOString(),
			amount: '120.000000',
			currency: 'USD',
			dueAt: sent
		});

		expect(read).toMatchObject({ periodStart: NOVEMBER_26, periodEnd: DECEMBER_26, dueAt: NOVEMBER_26 });
	});

	it('takes Dates, and no due date, as it did', async () => {
		const read = await readByRoutePipe(CreateSubscriptionBillingDTO, {
			subscriptionId: SUBSCRIPTION,
			periodStart: NOVEMBER_26,
			periodEnd: DECEMBER_26,
			amount: '120.000000',
			currency: 'USD'
		});

		expect(read).toEqual({
			subscriptionId: SUBSCRIPTION,
			periodStart: NOVEMBER_26,
			periodEnd: DECEMBER_26,
			amount: '120.000000',
			currency: 'USD'
		});
	});

	it('still refuses a period it cannot read', async () => {
		await expect(
			readByRoutePipe(CreateSubscriptionBillingDTO, {
				subscriptionId: SUBSCRIPTION,
				periodStart: 'soon',
				periodEnd: DECEMBER_26,
				amount: '120.000000',
				currency: 'USD'
			})
		).rejects.toThrow(BadRequestException);
	});

	it.each(NOT_INSTANTS)('refuses a period start sent as %s', async (_form, sent) => {
		await expect(readByRoutePipe(CreateSubscriptionBillingDTO, cycleBody({ periodStart: sent }))).rejects.toThrow(
			BadRequestException
		);
	});

	it.each(NOT_INSTANTS)('refuses a period end sent as %s', async (_form, sent) => {
		await expect(readByRoutePipe(CreateSubscriptionBillingDTO, cycleBody({ periodEnd: sent }))).rejects.toThrow(
			BadRequestException
		);
	});

	it.each(NOT_INSTANTS)('refuses a due date sent as %s', async (_form, sent) => {
		await expect(readByRoutePipe(CreateSubscriptionBillingDTO, cycleBody({ dueAt: sent }))).rejects.toThrow(
			BadRequestException
		);
	});
});

describe('PUT /subscription-billings/:id', () => {
	it.each(INSTANT_FORMS)('reads a due date sent as %s as that instant', async (_form, sent) => {
		const read = await readByRoutePipe(UpdateSubscriptionBillingDTO, { amount: '90.000000', dueAt: sent });

		expect(read).toEqual({ amount: '90.000000', dueAt: NOVEMBER_26 });
	});

	it('takes a Date, null or no due date as it did', async () => {
		await expect(readByRoutePipe(UpdateSubscriptionBillingDTO, { dueAt: NOVEMBER_26 })).resolves.toEqual({
			dueAt: NOVEMBER_26
		});
		await expect(readByRoutePipe(UpdateSubscriptionBillingDTO, { dueAt: null })).resolves.toEqual({ dueAt: null });
		await expect(readByRoutePipe(UpdateSubscriptionBillingDTO, { amount: '90.000000' })).resolves.toEqual({
			amount: '90.000000'
		});
	});

	it.each(NOT_INSTANTS)('refuses a due date sent as %s', async (_form, sent) => {
		await expect(readByRoutePipe(UpdateSubscriptionBillingDTO, { dueAt: sent })).rejects.toThrow(
			BadRequestException
		);
	});
});

describe('POST /subscription-billings/:id/pay', () => {
	it.each(INSTANT_FORMS)('reads a paidAt sent as %s as that instant', async (_form, sent) => {
		const read = await readByRoutePipe(PaySubscriptionBillingDTO, {
			paidAt: sent,
			note: 'Bank transfer from Acme.'
		});

		expect(read).toEqual({ paidAt: NOVEMBER_26, note: 'Bank transfer from Acme.' });
	});

	it('takes a Date, null or no paidAt as it did', async () => {
		await expect(readByRoutePipe(PaySubscriptionBillingDTO, { paidAt: NOVEMBER_26 })).resolves.toEqual({
			paidAt: NOVEMBER_26
		});
		await expect(readByRoutePipe(PaySubscriptionBillingDTO, { paidAt: null })).resolves.toEqual({ paidAt: null });
		await expect(readByRoutePipe(PaySubscriptionBillingDTO, {})).resolves.toEqual({});
	});

	it.each(NOT_INSTANTS)('refuses a paidAt sent as %s', async (_form, sent) => {
		await expect(readByRoutePipe(PaySubscriptionBillingDTO, { paidAt: sent })).rejects.toThrow(BadRequestException);
	});
});

describe('POST /subscriptions/billing-run', () => {
	it.each(SENT_FORMS)('reads an asOf sent as %s as that instant', async (_form, sent) => {
		const read = await readByRoutePipe(RunSubscriptionBillingDTO, { asOf: sent, limit: 25 });

		expect(read).toEqual({ asOf: NOVEMBER_26, limit: 25 });
	});
});
