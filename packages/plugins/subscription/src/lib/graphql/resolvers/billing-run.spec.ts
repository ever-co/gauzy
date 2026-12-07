/**
 * `runSubscriptionBilling` and `subscriptionBillingRunPreview`, beside their REST twin `POST /subscriptions/billing-run`.
 *
 * The mutation's input and payload only gain members, every one optional: the input it has always taken runs the pass
 * it has always run and answers as it always has, while a list of subscriptions, a plan or a customer records the run
 * as an operation, as the route does. The preview is a read of what that run would do, under the run's grant.
 *
 * Nothing is doubled here but the services: the resolver and the document are the real ones.
 */

import { PERMISSIONS_METADATA } from '@gauzy/constants';
import {
	FieldDefinitionNode,
	InputObjectTypeDefinitionNode,
	ObjectTypeDefinitionNode,
	ObjectTypeExtensionNode,
	TypeNode
} from 'graphql';
import { SubscriptionPermissions } from '../../subscription.permissions';
import { schemaExtensions } from '../schema-extensions';
import { SubscriptionResolver } from './subscription.resolver';

const SUBSCRIPTION = '00000000-0000-4000-8000-000000000701';
const OTHER = '00000000-0000-4000-8000-000000000702';
const RUN = '00000000-0000-4000-8000-000000000703';
const NOVEMBER_26 = new Date('2026-11-26T00:00:00.000Z');

/** What today's pass answers. */
const PASSED = { examined: 1, billed: 1, failed: 0, skipped: 0, results: [] };

/** One object type, extension or input of the document, by name. */
function definitionOf(
	name: string
): ObjectTypeDefinitionNode | ObjectTypeExtensionNode | InputObjectTypeDefinitionNode {
	const found = schemaExtensions.definitions.find(
		(
			definition
		): definition is ObjectTypeDefinitionNode | ObjectTypeExtensionNode | InputObjectTypeDefinitionNode =>
			(definition.kind === 'ObjectTypeDefinition' ||
				definition.kind === 'ObjectTypeExtension' ||
				definition.kind === 'InputObjectTypeDefinition') &&
			definition.name.value === name
	);

	if (!found) {
		throw new Error(`the subscription document declares nothing named "${name}"`);
	}

	return found;
}

/** The type a member of a definition is declared with, printed as the document states it. */
function declaredTypeOf(definition: string, member: string): string {
	const fields = (definitionOf(definition).fields ?? []) as readonly { name: { value: string }; type: TypeNode }[];
	const field = fields.find((candidate) => candidate.name.value === member);

	if (!field) {
		throw new Error(`"${definition}" declares no member named "${member}"`);
	}

	return printed(field.type);
}

/** A type reference, printed. */
function printed(type: TypeNode): string {
	if (type.kind === 'NonNullType') {
		return `${printed(type.type)}!`;
	}

	if (type.kind === 'ListType') {
		return `[${printed(type.type)}]`;
	}

	return type.name.value;
}

/** The query field, by name. */
function queryField(name: string): FieldDefinitionNode | undefined {
	return (definitionOf('Query') as ObjectTypeExtensionNode).fields?.find((field) => field.name.value === name);
}

/** The resolver over two stubbed services. */
function resolverOf() {
	const service = { runBilling: jest.fn(async () => PASSED) };
	const runs = {
		preview: jest.fn(async () => ({ preview: true, examined: 0, totals: [], lines: [] })),
		run: jest.fn(async () => ({ ...PASSED, operationId: RUN, held: 1, refused: 0, refusals: [] }))
	};
	const resolver = new SubscriptionResolver(service as never, {} as never, {} as never, runs as never);

	return { service, runs, resolver };
}

describe('the subscription document — a billing run gains members, and loses none', () => {
	it('keeps the input and the payload the mutation has always had', () => {
		expect(declaredTypeOf('RunSubscriptionBillingInput', 'subscriptionId')).toBe('ID');
		expect(declaredTypeOf('RunSubscriptionBillingInput', 'limit')).toBe('Int');
		expect(declaredTypeOf('RunSubscriptionBillingInput', 'asOf')).toBe('DateTime');
		expect(declaredTypeOf('SubscriptionBillingRunPayload', 'examined')).toBe('Int!');
		expect(declaredTypeOf('SubscriptionBillingRunPayload', 'results')).toBe(
			'[SubscriptionBillingOutcomePayload!]!'
		);
		expect(declaredTypeOf('SubscriptionBillingRunPayload', 'userErrors')).toBe('[UserError!]!');
	});

	it('adds only optional members, so a client that sends nothing new is answered the same', () => {
		expect(declaredTypeOf('RunSubscriptionBillingInput', 'subscriptionIds')).toBe('[ID!]');
		expect(declaredTypeOf('RunSubscriptionBillingInput', 'planId')).toBe('ID');
		expect(declaredTypeOf('RunSubscriptionBillingInput', 'customerId')).toBe('ID');
		expect(declaredTypeOf('SubscriptionBillingRunPayload', 'operationId')).toBe('ID');
		expect(declaredTypeOf('SubscriptionBillingRunPayload', 'held')).toBe('Int');
		expect(declaredTypeOf('SubscriptionBillingRunPayload', 'refused')).toBe('Int');
		expect(declaredTypeOf('SubscriptionBillingRunPayload', 'refusals')).toBe('[SubscriptionBillingRunLine!]');
	});

	it('declares the preview with the run’s input, its money as Decimal', () => {
		const field = queryField('subscriptionBillingRunPreview');

		expect(field?.arguments?.map((argument) => `${argument.name.value}: ${printed(argument.type)}`)).toEqual([
			'input: RunSubscriptionBillingInput'
		]);
		expect(field && printed(field.type)).toBe('SubscriptionBillingRunPreview!');
		expect(declaredTypeOf('SubscriptionBillingRunTotal', 'amount')).toBe('Decimal!');
		expect(declaredTypeOf('SubscriptionBillingRunLine', 'amount')).toBe('Decimal');
	});
});

describe('runSubscriptionBilling', () => {
	it('runs today’s pass for today’s input and answers as it always has', async () => {
		const { service, runs, resolver } = resolverOf();

		const payload = await resolver.runSubscriptionBilling({ limit: 25, subscriptionId: SUBSCRIPTION });

		expect(service.runBilling).toHaveBeenCalledWith({ asOf: undefined, limit: 25, subscriptionId: SUBSCRIPTION });
		expect(runs.run).not.toHaveBeenCalled();
		expect(payload).toEqual({ ...PASSED, userErrors: [] });
	});

	it('records a run narrowed to a list, and names its operation', async () => {
		const { service, runs, resolver } = resolverOf();
		const input = { subscriptionIds: [SUBSCRIPTION, OTHER] };

		const payload = await resolver.runSubscriptionBilling(input);

		expect(runs.run).toHaveBeenCalledWith(input);
		expect(service.runBilling).not.toHaveBeenCalled();
		expect(payload).toMatchObject({ billed: 1, operationId: RUN, held: 1, refused: 0, userErrors: [] });
	});

	it('hands a recorded run the instant the DateTime scalar keeps as sent, read as a Date', async () => {
		const { runs, resolver } = resolverOf();

		await resolver.runSubscriptionBilling({ planId: OTHER, asOf: NOVEMBER_26.toISOString() as never });
		await resolver.runSubscriptionBilling({ planId: OTHER, asOf: NOVEMBER_26.getTime() as never });

		expect(runs.run.mock.calls).toEqual([
			[{ planId: OTHER, asOf: NOVEMBER_26 }],
			[{ planId: OTHER, asOf: NOVEMBER_26 }]
		]);
	});

	it('refuses an empty list as a user error, billing nothing', async () => {
		const { service, runs, resolver } = resolverOf();

		const payload = await resolver.runSubscriptionBilling({ subscriptionIds: [] });

		expect(payload.userErrors.map((error) => error.code)).toEqual(['SUBSCRIPTION_BILLING_RUN_NAMED_INVALID']);
		expect(runs.run).not.toHaveBeenCalled();
		expect(service.runBilling).not.toHaveBeenCalled();
	});
});

describe('subscriptionBillingRunPreview', () => {
	it('answers the run’s preview for the run’s filters', async () => {
		const { service, runs, resolver } = resolverOf();
		const input = { planId: OTHER };

		await expect(resolver.subscriptionBillingRunPreview(input)).resolves.toEqual({
			preview: true,
			examined: 0,
			totals: [],
			lines: []
		});
		expect(runs.preview).toHaveBeenCalledWith(input);
		expect(service.runBilling).not.toHaveBeenCalled();
	});

	it('previews as of the instant the DateTime scalar keeps as sent, read as a Date, and as of now without one', async () => {
		const { runs, resolver } = resolverOf();

		await resolver.subscriptionBillingRunPreview({ asOf: NOVEMBER_26.toISOString() as never });
		await resolver.subscriptionBillingRunPreview({ asOf: null as never });

		expect(runs.preview.mock.calls).toEqual([[{ asOf: NOVEMBER_26 }], [{ asOf: null }]]);
	});

	it('runs under the grant the run itself needs, because it lists what each subscription would be charged', () => {
		const handler = (SubscriptionResolver.prototype as unknown as Record<string, object>)[
			'subscriptionBillingRunPreview'
		];

		expect(Reflect.getMetadata(PERMISSIONS_METADATA, handler)).toEqual([
			SubscriptionPermissions.SUBSCRIPTIONS_BILL
		]);
	});

	it('refuses a list over 200, previewing nothing', async () => {
		const { runs, resolver } = resolverOf();
		const subscriptionIds = Array.from({ length: 201 }, () => SUBSCRIPTION);

		await expect(resolver.subscriptionBillingRunPreview({ subscriptionIds })).rejects.toThrow(
			/^SUBSCRIPTION_BILLING_RUN_NAMED_INVALID:/
		);
		expect(runs.preview).not.toHaveBeenCalled();
	});
});
