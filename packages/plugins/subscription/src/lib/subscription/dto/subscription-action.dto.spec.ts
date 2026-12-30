/**
 * `@gauzy/core` boots the whole application graph from its barrel; the DTO reads only the run's bound through the
 * billing run rules, which read only the money layer from it.
 */
jest.mock('@gauzy/core', () => ({
	Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money
}));

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RunSubscriptionBillingDTO } from './subscription-action.dto';

const SUBSCRIPTION = '00000000-0000-4000-8000-000000000101';
const PLAN = '00000000-0000-4000-8000-000000000501';
const CUSTOMER = '00000000-0000-4000-8000-000000000601';

/**
 * @param body The body a caller sent.
 * @returns The members the validation refused.
 */
async function refusedMembersOf(body: Record<string, unknown>): Promise<string[]> {
	const errors = await validate(plainToInstance(RunSubscriptionBillingDTO, body));

	return errors.map((error) => error.property);
}

/** A list of distinct subscription ids. */
function subscriptionIdsOf(count: number): string[] {
	return Array.from({ length: count }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
}

describe('RunSubscriptionBillingDTO', () => {
	it('takes the body the route has always taken', async () => {
		await expect(
			refusedMembersOf({ asOf: '2026-11-26T00:00:00.000Z', limit: 25, subscriptionId: SUBSCRIPTION })
		).resolves.toEqual([]);
	});

	it('takes a run narrowed to a list, a plan and a customer, previewed or started', async () => {
		await expect(
			refusedMembersOf({
				subscriptionIds: subscriptionIdsOf(200),
				planId: PLAN,
				customerId: CUSTOMER,
				preview: true,
				async: false
			})
		).resolves.toEqual([]);
	});

	it('takes an empty list as no list, as the body took it before it declared the member', async () => {
		await expect(refusedMembersOf({ subscriptionIds: [] })).resolves.toEqual([]);
	});

	it('refuses a list over 200 and an id that is not one', async () => {
		await expect(refusedMembersOf({ subscriptionIds: subscriptionIdsOf(201) })).resolves.toEqual(['subscriptionIds']);
		await expect(refusedMembersOf({ subscriptionIds: [SUBSCRIPTION, 'acme'] })).resolves.toEqual(['subscriptionIds']);
	});

	it('refuses a plan, a customer, a preview or an async that is not what it names', async () => {
		await expect(
			refusedMembersOf({ planId: 'basic', customerId: 'marie', preview: 'yes', async: 1 })
		).resolves.toEqual(['planId', 'customerId', 'preview', 'async']);
	});
});
