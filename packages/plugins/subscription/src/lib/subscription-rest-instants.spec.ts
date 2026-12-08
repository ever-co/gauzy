/**
 * The instants the subscription routes take in a JSON body, read through the pipe those routes state.
 *
 * A JSON body carries an instant as RFC 3339 text or a millisecond count, never as a `Date`, and `@IsDate()` alone
 * refuses both ("must be a Date instance"). Each member below is read as a `Date` before it is validated, as the
 * billing run's `asOf` always was; a `Date`, a missing member and null keep reaching the handler as they did.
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
	it.each(SENT_FORMS)('reads an until sent as %s as that instant', async (_form, sent) => {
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
});

describe('POST /subscription-billings', () => {
	it.each(SENT_FORMS)('reads a period and a due date sent as %s as those instants', async (_form, sent) => {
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
});

describe('PUT /subscription-billings/:id', () => {
	it.each(SENT_FORMS)('reads a due date sent as %s as that instant', async (_form, sent) => {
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
});

describe('POST /subscription-billings/:id/pay', () => {
	it.each(SENT_FORMS)('reads a paidAt sent as %s as that instant', async (_form, sent) => {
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
});

describe('POST /subscriptions/billing-run', () => {
	it.each(SENT_FORMS)('reads an asOf sent as %s as that instant', async (_form, sent) => {
		const read = await readByRoutePipe(RunSubscriptionBillingDTO, { asOf: sent, limit: 25 });

		expect(read).toEqual({ asOf: NOVEMBER_26, limit: 25 });
	});
});
