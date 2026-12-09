/**
 * `FEATURE_INVENTORY` gates every inventory route and GraphQL root field, and a tenant holding inventory data keeps
 * its routes.
 *
 * The guard, the decorator and the feature resolution are the platform's own; only the cache, the two reads the
 * resolution makes and the request scope are doubled. Which toggles the data step writes is its own suite's
 * (`database/enable-inventory-for-active-tenants.spec.ts`).
 */
import { NotFoundException, Type } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { MetadataScanner, Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { featureFlagsOf } from '@gauzy/common';
import { FEATURE_METADATA } from '@gauzy/constants';
import { FeatureEnum } from '@gauzy/contracts';
import {
	FEATURE_GRAPHQL,
	FeatureFlagGuard,
	FeatureModule,
	FeatureService,
	PermissionGuard,
	RequestContext,
	TenantPermissionGuard
} from '@gauzy/core';
import { isFeatureEnabledByDefault } from '@gauzy/core/src/lib/feature/feature-default-state';
import { EnableInventoryForActiveTenants1791000085100 } from './database/migrations/1791000085100-EnableInventoryForActiveTenants';
import {
	ChannelWarehouseResolver,
	StockAdjustmentResolver,
	StockAlertResolver,
	StockCountLineResolver,
	StockCountResolver,
	StockLevelResolver,
	StockMovementResolver,
	StockReservationResolver,
	StockTransferLineResolver,
	StockTransferResolver
} from './graphql';
import { FEATURE_INVENTORY, InventoryFeature } from './inventory.features';
import { INVENTORY_FEATURE_ID, InventoryFeatureDatabase, IStoredToggle } from './testing/inventory-feature-database';
import { ChannelWarehouseController } from './channel-warehouse/channel-warehouse.controller';
import { ChannelWarehouseModule } from './channel-warehouse/channel-warehouse.module';
import { StockAdjustmentController } from './stock-adjustment/stock-adjustment.controller';
import { StockAdjustmentModule } from './stock-adjustment/stock-adjustment.module';
import { StockAlertController } from './stock-alert/stock-alert.controller';
import { StockAlertModule } from './stock-alert/stock-alert.module';
import { StockCountController } from './stock-count/stock-count.controller';
import { StockCountModule } from './stock-count/stock-count.module';
import { StockCountLineController } from './stock-count-line/stock-count-line.controller';
import { StockCountLineModule } from './stock-count-line/stock-count-line.module';
import { StockLevelController } from './stock-level/stock-level.controller';
import { StockLevelModule } from './stock-level/stock-level.module';
import { StockMovementController } from './stock-movement/stock-movement.controller';
import { StockMovementModule } from './stock-movement/stock-movement.module';
import { StockReservationController } from './stock-reservation/stock-reservation.controller';
import { StockReservationModule } from './stock-reservation/stock-reservation.module';
import { StockTransferController } from './stock-transfer/stock-transfer.controller';
import { StockTransferModule } from './stock-transfer/stock-transfer.module';
import { StockTransferLineController } from './stock-transfer-line/stock-transfer-line.controller';
import { StockTransferLineModule } from './stock-transfer-line/stock-transfer-line.module';

type Handler = (...args: unknown[]) => unknown;

/** Every inventory controller, with the module that hosts it. */
const HOSTED_CONTROLLERS: Array<[Type<unknown>, Type<unknown>]> = [
	[StockLevelController, StockLevelModule],
	[StockMovementController, StockMovementModule],
	[StockAdjustmentController, StockAdjustmentModule],
	[StockAlertController, StockAlertModule],
	[StockCountController, StockCountModule],
	[StockCountLineController, StockCountLineModule],
	[StockReservationController, StockReservationModule],
	[StockTransferController, StockTransferModule],
	[StockTransferLineController, StockTransferLineModule],
	[ChannelWarehouseController, ChannelWarehouseModule]
];

const CONTROLLERS = HOSTED_CONTROLLERS.map(([controller, module]) => [controller.name, controller, module] as const);

const RESOLVERS = [
	StockLevelResolver,
	StockMovementResolver,
	StockAdjustmentResolver,
	StockAlertResolver,
	StockCountResolver,
	StockCountLineResolver,
	StockReservationResolver,
	StockTransferResolver,
	StockTransferLineResolver,
	ChannelWarehouseResolver
].map((resolver) => [resolver.name, resolver] as const);

/** The metadata key the GraphQL module writes `Query`, `Mutation` or `Subscription` under on a root field. */
const RESOLVER_TYPE_METADATA = 'graphql:resolver_type';

/** The methods of a class that carry the metadata key: the guard runs on these only. */
function handlersWith(target: Type<unknown>, metadataKey: string): Handler[] {
	const prototype = target.prototype as Record<string, Handler>;
	const names = new MetadataScanner().getAllMethodNames(prototype);
	const handlers = names.map((name) => prototype[name]);

	return handlers.filter((handler) => Reflect.getMetadata(metadataKey, handler) !== undefined);
}

/** The methods of a class that Nest serves as routes. */
function routesOf(controller: Type<unknown>): Handler[] {
	return handlersWith(controller, PATH_METADATA);
}

/** The execution context of one root field: root value, arguments, context and the field being resolved. */
function operationOn(resolver: Type<unknown>, handler: Handler): ExecutionContextHost {
	const host = new ExecutionContextHost([{}, {}, {}, { fieldName: handler.name }], resolver, handler);
	host.setType('graphql');

	return host;
}

/** The execution context of one request to a route. */
function requestTo(controller: Type<unknown>, handler: Handler): ExecutionContextHost {
	const method = Reflect.getMetadata(METHOD_METADATA, handler);
	const url = Reflect.getMetadata(PATH_METADATA, controller);

	return new ExecutionContextHost([{ method, url }, {}, () => undefined], controller, handler);
}

/** The platform guard over a cache that keeps nothing, so every request asks the feature service. */
function guardOver(featureService: Pick<FeatureService, 'isFeatureEnabled'>): FeatureFlagGuard {
	const cache = { get: async () => undefined, set: async () => undefined };

	return new FeatureFlagGuard(cache as never, new Reflector(), featureService as FeatureService);
}

/** A feature service that answers on for the codes named and off for every other. */
function enabling(...codes: FeatureEnum[]): Pick<FeatureService, 'isFeatureEnabled'> {
	return { isFeatureEnabled: async (code: FeatureEnum) => codes.includes(code) };
}

/** `true` when the guard let the request through, else what it threw. */
async function answerOf(guard: FeatureFlagGuard, context: ExecutionContextHost): Promise<unknown> {
	try {
		return await guard.canActivate(context);
	} catch (error) {
		return error;
	}
}

it('gates on the code the data step switches on', () => {
	expect(String(FEATURE_INVENTORY)).toBe(InventoryFeature.FEATURE_INVENTORY);
});

describe.each(CONTROLLERS)('%s', (_name, controller, module) => {
	const routes = routesOf(controller);

	it('is hosted by a module that imports the feature module the guard reads', () => {
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, module)).toContain(controller);
		expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, module)).toContain(FeatureModule);
	});

	it('states FEATURE_INVENTORY, read by the feature guard after the two permission guards', () => {
		expect(featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, controller))).toEqual([FEATURE_INVENTORY]);
		expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toEqual([
			TenantPermissionGuard,
			PermissionGuard,
			FeatureFlagGuard
		]);
	});

	it('answers 404 on every route while FEATURE_INVENTORY is off', async () => {
		const guard = guardOver(enabling(FEATURE_GRAPHQL));

		expect(routes.length).toBeGreaterThan(0);
		for (const route of routes) {
			expect(await answerOf(guard, requestTo(controller, route))).toBeInstanceOf(NotFoundException);
		}
	});

	it('serves every route while FEATURE_INVENTORY is on', async () => {
		const guard = guardOver(enabling(FEATURE_INVENTORY));

		for (const route of routes) {
			expect(await answerOf(guard, requestTo(controller, route))).toBe(true);
		}
	});
});

describe.each(RESOLVERS)('%s', (_name, resolver) => {
	const rootFields = handlersWith(resolver, RESOLVER_TYPE_METADATA);

	/** What the guard answers on every root field of the resolver. */
	const answersWith = async (...codes: FeatureEnum[]) => {
		const guard = guardOver(enabling(...codes));
		const answers: unknown[] = [];
		for (const field of rootFields) {
			answers.push(await answerOf(guard, operationOn(resolver, field)));
		}

		return answers;
	};

	it('states the GraphQL code and FEATURE_INVENTORY, read by the feature guard', () => {
		expect(featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, resolver))).toEqual([
			FEATURE_GRAPHQL,
			FEATURE_INVENTORY
		]);
		expect(Reflect.getMetadata(GUARDS_METADATA, resolver)).toEqual([
			TenantPermissionGuard,
			PermissionGuard,
			FeatureFlagGuard
		]);
	});

	it('refuses every root field while FEATURE_INVENTORY is off', async () => {
		expect(rootFields.length).toBeGreaterThan(0);
		for (const answer of await answersWith(FEATURE_GRAPHQL)) {
			expect(answer).toBeInstanceOf(NotFoundException);
		}
	});

	it('refuses every root field while GraphQL is off and FEATURE_INVENTORY is on', async () => {
		for (const answer of await answersWith(FEATURE_INVENTORY)) {
			expect(answer).toBeInstanceOf(NotFoundException);
		}
	});

	it('serves every root field while both codes are on', async () => {
		expect(await answersWith(FEATURE_GRAPHQL, FEATURE_INVENTORY)).toEqual(rootFields.map(() => true));
	});
});

/**
 * The feature service the platform runs, its two reads answered from the database as TypeORM answers them: a
 * soft-deleted row is not read, and a boolean reads as a boolean.
 */
function featureServiceOver(database: InventoryFeatureDatabase): FeatureService {
	const catalogue = {
		findOneBy: async ({ code }: { code: string }) => {
			const rows = await database.dataSource.query(
				`SELECT "id", "code" FROM "feature" WHERE "code" = ? AND "deletedAt" IS NULL`,
				[code]
			);
			return rows[0] ?? null;
		}
	};
	const toggles = {
		find: async ({ where }: { where: { tenantId: string; featureId: string } }) => {
			const isRead = (row: IStoredToggle) => {
				const ofTenant = row.tenantId === where.tenantId;
				const ofFeature = row.featureId === where.featureId;
				const isLive = row.deletedAt === null;
				return ofTenant && ofFeature && isLive;
			};
			const rows = await database.storedToggles();

			return rows.filter(isRead).map((row) => ({ ...row, isEnabled: row.isEnabled === 1 }));
		}
	};

	return new FeatureService(catalogue as never, {} as never, toggles as never, {} as never);
}

describe('the inventory routes of a tenant that existed before the release', () => {
	let database: InventoryFeatureDatabase;

	const reservationsAnswer = async (tenantId: string, organizationId: string | null) => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(tenantId);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(organizationId);
		const [listReservations] = routesOf(StockReservationController);

		return await answerOf(
			guardOver(featureServiceOver(database)),
			requestTo(StockReservationController, listReservations)
		);
	};

	beforeEach(async () => {
		database = await InventoryFeatureDatabase.open();

		// Acme holds reservations and switched the code off, tenant-wide and for its north organization.
		await database.tenant('acme');
		await database.stockRow('stock_reservation', 'acme');
		await database.toggle({ id: 'acme-all', tenantId: 'acme', isEnabled: false });
		await database.toggle({ id: 'acme-north', tenantId: 'acme', organizationId: 'acme-north', isEnabled: false });

		// Maple holds no inventory data and switched the code off.
		await database.tenant('maple');
		await database.toggle({ id: 'maple-all', tenantId: 'maple', isEnabled: false });
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await database.close();
	});

	it('would lose them to the guard alone', async () => {
		expect(await reservationsAnswer('acme', 'acme-north')).toBeInstanceOf(NotFoundException);
	});

	it('keeps them once the data step has run, tenant-wide and in every organization', async () => {
		await database.migrate(new EnableInventoryForActiveTenants1791000085100(), 'up');

		expect(await reservationsAnswer('acme', null)).toBe(true);
		expect(await reservationsAnswer('acme', 'acme-north')).toBe(true);
		expect(await reservationsAnswer('acme', 'acme-south')).toBe(true);
	});

	it('stay refused to a tenant without inventory data whose toggle is off', async () => {
		await database.migrate(new EnableInventoryForActiveTenants1791000085100(), 'up');

		expect(await reservationsAnswer('maple', null)).toBeInstanceOf(NotFoundException);
	});

	it('are served to a tenant created afterwards, whose toggle starts at the catalogue default', async () => {
		await database.migrate(new EnableInventoryForActiveTenants1791000085100(), 'up');
		await database.tenant('birch');
		await database.toggle({
			id: 'birch-all',
			tenantId: 'birch',
			featureId: INVENTORY_FEATURE_ID,
			isEnabled: isFeatureEnabledByDefault(InventoryFeature.FEATURE_INVENTORY)
		});

		expect(await reservationsAnswer('birch', null)).toBe(true);
	});
});
