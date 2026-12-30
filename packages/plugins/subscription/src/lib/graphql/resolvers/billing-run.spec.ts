/**
 * `runSubscriptionBilling` and `subscriptionBillingRunPreview`, beside their REST twins `POST /subscriptions/billing-run`
 * and `POST /subscriptions/billing-run/preview`.
 *
 * The mutation's input and payload only gain members, every one optional: the input it has always taken runs the pass
 * it has always run and answers as it always has, while a list of subscriptions, a plan or a customer records the run
 * as an operation, as the route does. The preview is a read of what that run would do, under the run's grant; over
 * REST it has a route of its own that can only preview, which an API from before the preview answers `404`.
 *
 * Nothing is doubled here but the services: the controller, the resolver and the document are the real ones.
 */

import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { featureFlagsOf } from '@gauzy/common';
import { FEATURE_METADATA, PERMISSIONS_METADATA } from '@gauzy/constants';
import { IDEMPOTENT_METADATA_KEY, VERSIONED_METADATA_KEY } from '@gauzy/core';
import {
	FieldDefinitionNode,
	InputObjectTypeDefinitionNode,
	ObjectTypeDefinitionNode,
	ObjectTypeExtensionNode,
	TypeNode
} from 'graphql';
import { SubscriptionFeatures } from '../../subscription.features';
import { SubscriptionPermissions } from '../../subscription.permissions';
import { SubscriptionController } from '../../subscription/subscription.controller';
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

describe('POST /subscriptions/billing-run/preview — the route that only previews', () => {
	const route = SubscriptionController.prototype.billingRunPreview;
	const runRoute = SubscriptionController.prototype.billingRun;

	/** The names of the guards a handler runs under: its class's chain, then any it states itself. */
	const guardNamesOf = (handler: object): string[] =>
		[
			...(Reflect.getMetadata('__guards__', SubscriptionController) ?? []),
			...(Reflect.getMetadata('__guards__', handler) ?? [])
		].map((guard: Function) => guard.name);

	/** The feature codes a handler is gated by: its own when it states any, else its class's. */
	const featuresOf = (handler: object): string[] =>
		featureFlagsOf(
			Reflect.getMetadata(FEATURE_METADATA, handler) ??
				Reflect.getMetadata(FEATURE_METADATA, SubscriptionController)
		);

	it('is a POST of its own under the run route, which an API without it cannot match', () => {
		expect(Reflect.getMetadata(PATH_METADATA, SubscriptionController)).toBe('/subscriptions');
		expect(Reflect.getMetadata(PATH_METADATA, route)).toBe('billing-run/preview');
		expect(Reflect.getMetadata(METHOD_METADATA, route)).toBe(RequestMethod.POST);
		expect(Reflect.getMetadata(PATH_METADATA, runRoute)).toBe('billing-run');

		// No other POST of the controller matches the path: each takes one segment, or an id and a fixed word that is
		// not `preview`. So `POST /subscriptions/billing-run/preview` reaches this handler or, before it existed, none.
		const posts = Object.getOwnPropertyNames(SubscriptionController.prototype)
			.map((name) => (SubscriptionController.prototype as unknown as Record<string, object>)[name])
			.filter((handler) => typeof handler === 'function' && handler !== route)
			.filter((handler) => Reflect.getMetadata(METHOD_METADATA, handler) === RequestMethod.POST)
			.map((handler) => String(Reflect.getMetadata(PATH_METADATA, handler)));

		expect(posts).toContain('billing-run');
		expect(posts.filter((path) => path.split('/').length === 2 && path.endsWith('/preview'))).toEqual([]);
	});

	it('answers 200, as the run route answers its preview', () => {
		expect(Reflect.getMetadata(HTTP_CODE_METADATA, route)).toBe(200);
	});

	it('runs under the grant the run needs, the grant of the run route and of the GraphQL preview', () => {
		const grant = Reflect.getMetadata(PERMISSIONS_METADATA, route);

		expect(grant).toEqual([SubscriptionPermissions.SUBSCRIPTIONS_BILL]);
		expect(grant).toEqual(Reflect.getMetadata(PERMISSIONS_METADATA, runRoute));
		expect(grant).toEqual(
			Reflect.getMetadata(
				PERMISSIONS_METADATA,
				(SubscriptionResolver.prototype as unknown as Record<string, object>)['subscriptionBillingRunPreview']
			)
		);
		// Not the class's read grant: the preview lists what each subscription would be charged.
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, SubscriptionController)).toEqual([
			SubscriptionPermissions.SUBSCRIPTIONS_VIEW
		]);
	});

	it('runs in the caller’s tenant, under the run route’s guards and feature code, and states none of its own', () => {
		expect(guardNamesOf(route)).toEqual(['TenantPermissionGuard', 'PermissionGuard', 'FeatureFlagGuard']);
		expect(guardNamesOf(route)).toEqual(guardNamesOf(runRoute));
		expect(Reflect.getMetadata('__guards__', route)).toBeUndefined();
		expect(featuresOf(route)).toEqual([SubscriptionFeatures.SUBSCRIPTION]);
		expect(featuresOf(route)).toEqual(featuresOf(runRoute));
	});

	it('claims no retry key and no version: it records nothing a retry or a stale read could repeat', () => {
		expect(Reflect.getMetadata(IDEMPOTENT_METADATA_KEY, route)).toBeUndefined();
		expect(Reflect.getMetadata(VERSIONED_METADATA_KEY, route)).toBeUndefined();
	});

	it('reaches the preview the GraphQL field reaches, with the same selection, and nothing that bills', async () => {
		const service = { runBilling: jest.fn(async () => PASSED) };
		const runs = {
			preview: jest.fn(async () => ({ preview: true, examined: 0, totals: [], lines: [] })),
			start: jest.fn(),
			run: jest.fn()
		};
		const controller = new SubscriptionController(service as never, runs as never);
		const resolver = new SubscriptionResolver(service as never, {} as never, {} as never, runs as never);
		const selection = { subscriptionIds: [SUBSCRIPTION, OTHER], planId: OTHER };

		const overRest = await controller.billingRunPreview(selection);
		const overGraphql = await resolver.subscriptionBillingRunPreview(selection);

		expect(overRest).toEqual(overGraphql);
		expect(runs.preview.mock.calls).toEqual([[selection], [selection]]);
		expect(runs.run).not.toHaveBeenCalled();
		expect(runs.start).not.toHaveBeenCalled();
		expect(service.runBilling).not.toHaveBeenCalled();
	});
});
