/**
 * The channel a location is assigned to, and the zone and bin a count is limited to, against a real database holding
 * two tenants.
 *
 * Both rows are saved on the transaction's manager, and none of the three columns is a relation, so no check of the
 * platform saw them: a caller could store the id of another tenant's channel, zone or bin on a row of its own.
 *
 * The services, the ownership check and the SQLite database are real; `@gauzy/core` is doubled at the module boundary
 * for the reason the package's other suites give.
 */
jest.mock('@gauzy/core', () => {
	const { assertPlainReferencesNotForeign } = jest.requireActual(
		'@gauzy/core/src/lib/core/crud/plain-reference-ownership.helper'
	);
	const decorator = () => () => undefined;

	class BaseEntity {}

	class TenantAwareCrudService {
		constructor(protected readonly typeOrmRepository: any) {}
	}

	return {
		...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
		assertPlainReferencesNotForeign,
		TenantAwareCrudService,
		BaseEntity,
		TenantBaseEntity: BaseEntity,
		TenantOrganizationBaseEntity: BaseEntity,
		TenantOrganizationBaseDTO: class {},
		MikroOrmBaseEntityRepository: class {},
		ColumnIndex: decorator,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		MultiORMManyToOne: decorator,
		MultiORMOneToMany: decorator,
		JsonColumn: decorator,
		ColumnNumericTransformerPipe: class {},
		BaseEvent: class {},
		EventBus: class {},
		Product: class Product {},
		ProductVariant: class ProductVariant {},
		Warehouse: class Warehouse {},
		WarehouseProduct: class WarehouseProduct {},
		WarehouseProductVariant: class WarehouseProductVariant {},
		User: class User {},
		Sequence: class Sequence {},
		RequestContext: {
			currentTenantId: () => 'tenant-a',
			currentOrganizationId: () => 'organization-a'
		}
	};
});
jest.mock('@gauzy/config', () => jest.requireActual('@gauzy/config/src/lib/database-helpers'));

import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { Warehouse } from '@gauzy/core';
import { ChannelWarehouse } from './channel-warehouse/channel-warehouse.entity';
import { ChannelWarehouseService } from './channel-warehouse/channel-warehouse.service';
import { StockCount } from './stock-count/stock-count.entity';
import { StockCountService } from './stock-count/stock-count.service';

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const scope = { tenantId: text, organizationId: text };

const target = (name: string, tableName: string) =>
	new EntitySchema<any>({ name, tableName, columns: { id, ...scope } });

const schemas = [
	target('Channel', 'channel'),
	target('WarehouseZone', 'warehouse_zone'),
	target('WarehouseBin', 'warehouse_bin'),
	new EntitySchema<any>({
		name: 'Warehouse',
		target: Warehouse,
		tableName: 'warehouse',
		columns: { id, ...scope }
	}),
	new EntitySchema<any>({
		name: 'ChannelWarehouse',
		target: ChannelWarehouse,
		tableName: 'channel_warehouse',
		columns: {
			id,
			...scope,
			channelId: text,
			warehouseId: text,
			isDefault: { type: 'boolean', default: false },
			priority: { type: 'int', default: 0 }
		}
	}),
	new EntitySchema<any>({
		name: 'StockCount',
		target: StockCount,
		tableName: 'stock_count',
		columns: { id, ...scope, warehouseId: text, zoneId: text, binId: text, number: text, status: text }
	})
];

describe('The inventory writes point only at channels, zones and bins the tenant may use', () => {
	let dataSource: DataSource;
	let warehouse: any;

	const rows = (name: string) => dataSource.getRepository<any>(name) as any;

	const writes = [
		{
			table: 'ChannelWarehouse',
			member: 'channelId',
			target: 'Channel',
			write: (channelId: string) =>
				new ChannelWarehouseService(rows('ChannelWarehouse'), undefined as any).assign({
					channelId,
					warehouseId: warehouse.id
				})
		},
		...[
			{ member: 'zoneId', target: 'WarehouseZone' },
			{ member: 'binId', target: 'WarehouseBin' }
		].map((reference) => ({
			...reference,
			table: 'StockCount',
			write: (rowId: string | null) => {
				const sequence: any = { allocate: async () => ({ formatted: 'COUNT-1' }) };
				const counts = new StockCountService(rows('StockCount'), undefined as any, sequence, undefined as any);

				return counts.createCount({ warehouseId: warehouse.id, [reference.member]: rowId } as any);
			}
		}))
	];

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: schemas,
			synchronize: true
		});
		await dataSource.initialize();
		warehouse = await rows('Warehouse').save({ tenantId: 'tenant-a', organizationId: 'organization-a' });
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	it.each(writes)('refuses $member of another tenant on $table, and writes nothing', async (current) => {
		const foreign = await rows(current.target).save({ tenantId: 'tenant-b' });

		await expect(current.write(foreign.id)).rejects.toBeInstanceOf(ForbiddenException);

		expect(await rows(current.table).count()).toBe(0);
	});

	it.each(
		writes.flatMap((write) => [
			{ ...write, tenantId: 'tenant-a' },
			{ ...write, tenantId: null }
		])
	)('stores $member of a row of $tenantId on $table', async (current) => {
		const row = await rows(current.target).save({ tenantId: current.tenantId });

		await current.write(row.id);

		expect(await rows(current.table).countBy({ [current.member]: row.id, tenantId: 'tenant-a' })).toBe(1);
	});

	it('creates a count of a whole location', async () => {
		const [, zoneCount] = writes;

		await zoneCount.write(null);

		expect(await rows('StockCount').find()).toMatchObject([
			{ warehouseId: warehouse.id, zoneId: null, binId: null }
		]);
	});
});
