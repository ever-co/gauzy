/**
 * Every catalogue route answers `404` while `FEATURE_CATALOG` is off for the caller and is served while it is on,
 * and every catalogue GraphQL operation is refused and served alongside it, so GraphQL never answers what REST
 * refuses.
 *
 * The controllers are the real ones over the kernel's own `CrudController`, so the routes they inherit are
 * gated as well, the resolvers are the real ones, and the guard is the kernel's `FeatureFlagGuard`: only the
 * feature service behind it answers from a set of enabled codes. Which tenants hold the code after the release is
 * the data step's suite (`database/enable-catalog-for-active-tenants.migration.spec.ts`): a tenant with catalogue
 * rows has it on.
 */
import { NotFoundException, Type } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { MetadataScanner, Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { Cache } from 'cache-manager';
import { FEATURE_GRAPHQL, FeatureFlagGuard, FeatureService, PermissionGuard, TenantPermissionGuard } from '@gauzy/core';
import { CatalogFeatures } from './catalog.features';
import { CatalogModule } from './catalog.module';
import {
	BrandResolver,
	ItemAttributeResolver,
	ItemAttributeValueResolver,
	ItemVariantAttributeResolver,
	ManufacturerResolver,
	resolvers
} from './graphql/resolvers';
import { CollectionController } from './collection/collection.controller';
import { CollectionChannelController } from './collection-channel/collection-channel.controller';
import { CollectionProductController } from './collection-product/collection-product.controller';
import { CollectionVariantController } from './collection-variant/collection-variant.controller';
import { ProductChannelController } from './product-channel/product-channel.controller';
import { ProductRelationController } from './product-relation/product-relation.controller';
import { ProductVariantChannelController } from './product-variant-channel/product-variant-channel.controller';
import { ProductVariantMediaController } from './product-variant-media/product-variant-media.controller';
import { TagProductVariantController } from './tag-product-variant/tag-product-variant.controller';
import { BrandController } from './brand/brand.controller';
import { ItemAttributeController } from './item-attribute/item-attribute.controller';
import { ItemAttributeValueController } from './item-attribute-value/item-attribute-value.controller';
import { ItemVariantAttributeController } from './item-variant-attribute/item-variant-attribute.controller';
import { ManufacturerController } from './manufacturer/manufacturer.controller';

/** A route handler as Nest reads it off a controller prototype. */
type RouteHandler = (...args: unknown[]) => unknown;

const CATALOGUE_CONTROLLERS: Array<Type<unknown>> = [
	CollectionController,
	CollectionChannelController,
	CollectionProductController,
	CollectionVariantController,
	ProductChannelController,
	ProductRelationController,
	ProductVariantChannelController,
	ProductVariantMediaController,
	TagProductVariantController
];

/** Each controller under its name, for the case titles. */
const CASES = CATALOGUE_CONTROLLERS.map((controller) => [controller.name, controller] as const);

/** The controllers of the item master, which need its own code besides that of the catalogue. */
const ITEM_MASTER_CONTROLLERS: Array<Type<unknown>> = [
	BrandController,
	ManufacturerController,
	ItemAttributeController,
	ItemAttributeValueController,
	ItemVariantAttributeController
];

/** Each item master controller under its name, for the case titles. */
const ITEM_MASTER_CASES = ITEM_MASTER_CONTROLLERS.map((controller) => [controller.name, controller] as const);

/** The resolvers of the item master, which need its own code as well. */
const ITEM_MASTER_RESOLVERS: Array<Type<unknown>> = [
	BrandResolver,
	ManufacturerResolver,
	ItemAttributeResolver,
	ItemAttributeValueResolver,
	ItemVariantAttributeResolver
];

/** Each item master resolver under its name, for the case titles. */
const ITEM_MASTER_RESOLVER_CASES = ITEM_MASTER_RESOLVERS.map((resolver) => [resolver.name, resolver] as const);

/** Each other catalogue resolver under its name, for the case titles. */
const RESOLVER_CASES = resolvers
	.map((resolver) => resolver as Type<unknown>)
	.filter((resolver) => !ITEM_MASTER_RESOLVERS.includes(resolver))
	.map((resolver) => [resolver.name, resolver] as const);

/** The operation kinds the guard runs on; a field resolver runs no guard. */
const GRAPHQL_OPERATIONS = ['Query', 'Mutation', 'Subscription'];

/** Every route handler Nest registers for the controller, inherited ones included. */
function routeHandlersOf(controller: Type<unknown>): RouteHandler[] {
	const prototype = controller.prototype as Record<string, RouteHandler>;
	const names = new MetadataScanner().getAllMethodNames(prototype);
	const routes = names.filter((name) => Reflect.getMetadata(PATH_METADATA, prototype[name]) !== undefined);

	return routes.map((name) => prototype[name]);
}

/** Every query, mutation and subscription the resolver declares, with the field name it is served under. */
function operationsOf(resolver: Type<unknown>): Array<{ fieldName: string; handler: RouteHandler }> {
	const prototype = resolver.prototype as Record<string, RouteHandler>;
	const names = new MetadataScanner().getAllMethodNames(prototype);
	const operations = names.filter((name) =>
		GRAPHQL_OPERATIONS.includes(Reflect.getMetadata('graphql:resolver_type', prototype[name]))
	);

	return operations.map((name) => ({ fieldName: name, handler: prototype[name] }));
}

/** The GraphQL execution context of one operation: root, arguments, context and the field being resolved. */
function operationOf(resolver: Type<unknown>, fieldName: string, handler: RouteHandler): ExecutionContextHost {
	const host = new ExecutionContextHost([{}, {}, {}, { fieldName }], resolver, handler);
	host.setType('graphql');

	return host;
}

/** A cache that keeps nothing, so every request asks the feature service. */
function emptyCache(): Cache {
	const cache = { get: async () => undefined, set: async () => undefined, del: async () => true };
	return cache as unknown as Cache;
}

/** The kernel guard over a feature service that answers on for the given codes only. */
function guardEnabling(codes: string[]): { guard: FeatureFlagGuard; asked: string[] } {
	const asked: string[] = [];
	const featureService = {
		isFeatureEnabled: async (code: string) => {
			asked.push(code);
			return codes.includes(code);
		}
	};
	const guard = new FeatureFlagGuard(emptyCache(), new Reflector(), featureService as unknown as FeatureService);

	return { guard, asked };
}

/** The request context of one route. */
function requestTo(controller: Type<unknown>, handler: RouteHandler): ExecutionContextHost {
	const method = Reflect.getMetadata(METHOD_METADATA, handler);
	const request = { method, url: `/${String(Reflect.getMetadata(PATH_METADATA, controller))}` };

	return new ExecutionContextHost([request, {}, () => undefined], controller, handler);
}

describe('the catalogue feature gate', () => {
	it.each([...CASES, ...ITEM_MASTER_CASES])(
		'runs the feature guard on %s after the tenant and permission guards',
		(_name, controller) => {
			expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toEqual([
				TenantPermissionGuard,
				PermissionGuard,
				FeatureFlagGuard
			]);
		}
	);

	it.each(CASES)('answers 404 on every route of %s while FEATURE_CATALOG is off', async (_name, controller) => {
		const { guard } = guardEnabling([]);
		const handlers = routeHandlersOf(controller);

		expect(handlers.length).toBeGreaterThan(0);
		for (const handler of handlers) {
			await expect(guard.canActivate(requestTo(controller, handler))).rejects.toBeInstanceOf(NotFoundException);
		}
	});

	it.each(CASES)('serves every route of %s while FEATURE_CATALOG is on', async (_name, controller) => {
		const { guard, asked } = guardEnabling([CatalogFeatures.CATALOG]);

		for (const handler of routeHandlersOf(controller)) {
			await expect(guard.canActivate(requestTo(controller, handler))).resolves.toBe(true);
		}
		expect([...new Set(asked)]).toEqual(['FEATURE_CATALOG']);
	});

	describe.each(ITEM_MASTER_CASES)('on %s', (_name, controller) => {
		it.each([
			['both codes are off', []],
			['only FEATURE_CATALOG is on', [CatalogFeatures.CATALOG]],
			['only FEATURE_ITEM_MASTER is on', [CatalogFeatures.ITEM_MASTER]]
		])('answers 404 on every route while %s', async (_case, codes) => {
			const { guard } = guardEnabling(codes);
			const handlers = routeHandlersOf(controller);

			expect(handlers.length).toBeGreaterThan(0);
			for (const handler of handlers) {
				await expect(guard.canActivate(requestTo(controller, handler))).rejects.toBeInstanceOf(
					NotFoundException
				);
			}
		});

		it('serves every route while both codes are on', async () => {
			const { guard, asked } = guardEnabling([CatalogFeatures.CATALOG, CatalogFeatures.ITEM_MASTER]);

			for (const handler of routeHandlersOf(controller)) {
				await expect(guard.canActivate(requestTo(controller, handler))).resolves.toBe(true);
			}
			expect([...new Set(asked)].sort()).toEqual(['FEATURE_CATALOG', 'FEATURE_ITEM_MASTER']);
		});
	});

	it('gates every controller the catalogue module registers', async () => {
		const controllers: Array<Type<unknown>> = Reflect.getMetadata('controllers', CatalogModule);
		const { guard } = guardEnabling([]);

		expect(controllers).toEqual(expect.arrayContaining([...CATALOGUE_CONTROLLERS, ...ITEM_MASTER_CONTROLLERS]));
		for (const controller of controllers) {
			const [firstRoute] = routeHandlersOf(controller);
			await expect(guard.canActivate(requestTo(controller, firstRoute))).rejects.toBeInstanceOf(
				NotFoundException
			);
		}
	});

	it.each(RESOLVER_CASES)(
		'refuses every operation of %s while FEATURE_CATALOG is off and GraphQL is on',
		async (_name, resolver) => {
			const { guard } = guardEnabling([FEATURE_GRAPHQL]);
			const operations = operationsOf(resolver);

			expect(operations.length).toBeGreaterThan(0);
			for (const { fieldName, handler } of operations) {
				await expect(guard.canActivate(operationOf(resolver, fieldName, handler))).rejects.toBeInstanceOf(
					NotFoundException
				);
			}
		}
	);

	it.each(RESOLVER_CASES)('serves every operation of %s while both codes are on', async (_name, resolver) => {
		const { guard, asked } = guardEnabling([FEATURE_GRAPHQL, CatalogFeatures.CATALOG]);

		for (const { fieldName, handler } of operationsOf(resolver)) {
			await expect(guard.canActivate(operationOf(resolver, fieldName, handler))).resolves.toBe(true);
		}
		expect([...new Set(asked)].sort()).toEqual(['FEATURE_CATALOG', 'FEATURE_GRAPHQL']);
	});

	describe.each(ITEM_MASTER_RESOLVER_CASES)('over GraphQL, on %s', (_name, resolver) => {
		it.each([
			['FEATURE_ITEM_MASTER is off', [FEATURE_GRAPHQL, CatalogFeatures.CATALOG]],
			['FEATURE_CATALOG is off', [FEATURE_GRAPHQL, CatalogFeatures.ITEM_MASTER]],
			['FEATURE_GRAPHQL is off', [CatalogFeatures.CATALOG, CatalogFeatures.ITEM_MASTER]]
		])('refuses every operation while %s', async (_case, codes) => {
			const { guard } = guardEnabling(codes);
			const operations = operationsOf(resolver);

			expect(operations.length).toBeGreaterThan(0);
			for (const { fieldName, handler } of operations) {
				await expect(guard.canActivate(operationOf(resolver, fieldName, handler))).rejects.toBeInstanceOf(
					NotFoundException
				);
			}
		});

		it('serves every operation while all three codes are on', async () => {
			const { guard } = guardEnabling([FEATURE_GRAPHQL, CatalogFeatures.CATALOG, CatalogFeatures.ITEM_MASTER]);

			for (const { fieldName, handler } of operationsOf(resolver)) {
				await expect(guard.canActivate(operationOf(resolver, fieldName, handler))).resolves.toBe(true);
			}
		});
	});

	it('covers every resolver the catalogue module provides', () => {
		const providers: unknown[] = Reflect.getMetadata('providers', CatalogModule);

		expect(providers).toEqual(expect.arrayContaining(resolvers));
		expect(resolvers).toHaveLength(13);
	});
});
