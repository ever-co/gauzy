/**
 * What the warehouse rows point at without a relation, against a real database holding two tenants.
 *
 * The order and the shipment of a list and of a slip, the lines and the variant of a pick, the channel of a wave and
 * the units of a bin are no relations, so no check of the platform saw them: a caller could store a row of another
 * tenant in one, and a pick line then kept that tenant from deleting its variant.
 *
 * The services, the ownership check and the SQLite database are real; `@gauzy/core` is doubled at the module boundary
 * for the reason the package's other suites give.
 */
const mockCaller = { tenantId: 'tenant-a' as string | null };

jest.mock('@gauzy/core', () => {
	const { assertPlainReferencesNotForeign } = jest.requireActual(
		'@gauzy/core/src/lib/core/crud/plain-reference-ownership.helper'
	);
	const decorator = () => () => undefined;

	class BaseEntity {}

	class TenantAwareCrudService {
		constructor(protected readonly typeOrmRepository: any) {}

		get ormType(): string {
			return 'typeorm';
		}

		async create(entity: any): Promise<any> {
			return this.typeOrmRepository.save(this.typeOrmRepository.create(entity));
		}

		async update(criteria: any, partial: any): Promise<any> {
			return this.typeOrmRepository.update(criteria, partial);
		}
	}

	return {
		assertPlainReferencesNotForeign,
		MultiORMEnum: { TypeORM: 'typeorm', MikroORM: 'mikro-orm' },
		TenantAwareCrudService,
		BaseEntity,
		TenantBaseEntity: BaseEntity,
		TenantOrganizationBaseEntity: BaseEntity,
		TenantOrganizationBaseDTO: class {},
		MikroOrmBaseEntityRepository: class {},
		ColumnIndex: decorator,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		MultiORMOneToMany: decorator,
		MultiORMManyToOne: decorator,
		JsonColumn: decorator,
		VersionedColumn: decorator,
		ColumnNumericTransformerPipe: class {},
		User: class User {},
		Warehouse: class Warehouse {},
		EventOutboxService: class {},
		SequenceService: class SequenceService {},
		RequestContext: {
			currentUserId: () => null,
			currentTenantId: () => mockCaller.tenantId,
			currentOrganizationId: () => 'organization-a'
		}
	};
});

import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { PackSlip } from './pack-slip/pack-slip.entity';
import { PackSlipService } from './pack-slip/pack-slip.service';
import { PickList } from './pick-list/pick-list.entity';
import { PickListService } from './pick-list/pick-list.service';
import { PickListLine } from './pick-list-line/pick-list-line.entity';
import { PickListLineService } from './pick-list-line/pick-list-line.service';
import { PickWave } from './pick-wave/pick-wave.entity';
import { PickWaveService } from './pick-wave/pick-wave.service';
import { WarehouseBin } from './warehouse-bin/warehouse-bin.entity';
import { WarehouseBinService } from './warehouse-bin/warehouse-bin.service';
import { PickListStatus, PickWaveStatus } from './warehouse.types';

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const scope = { tenantId: text, organizationId: text };

const schema = (name: string, tableName: string, columns: string[] = [], target?: new () => unknown) =>
	new EntitySchema<any>({
		name,
		target,
		tableName,
		columns: { id, ...scope, ...Object.fromEntries(columns.map((column) => [column, text])) }
	});

const document = ['number', 'status', 'warehouseId', 'orderId', 'fulfillmentId'];

const schemas = [
	schema('Order', 'order'),
	schema('OrderLine', 'order_line'),
	schema('Fulfillment', 'fulfillment'),
	schema('FulfillmentLine', 'fulfillment_line'),
	schema('ProductVariant', 'product_variant'),
	schema('Channel', 'channel'),
	schema('Unit', 'unit'),
	schema('PackSlip', 'pack_slip', [...document, 'pickListId'], PackSlip),
	schema('PickList', 'pick_list', [...document, 'waveId'], PickList),
	schema(
		'PickListLine',
		'pick_list_line',
		['pickListId', 'orderLineId', 'fulfillmentLineId', 'variantId', 'quantityRequested', 'status'],
		PickListLine
	),
	schema('PickWave', 'pick_wave', ['number', 'status', 'warehouseId', 'strategy', 'channelId'], PickWave),
	schema(
		'WarehouseBin',
		'warehouse_bin',
		['warehouseId', 'code', 'capacityUnits', 'capacityUnitId', 'maxWeightUnitId', 'maxVolumeUnitId'],
		WarehouseBin
	)
];

interface IWrite {
	name: string;
	table: string;
	column: string;
	names: string;
	write: (value: string) => Promise<unknown>;
}

describe('The warehouse rows point only at rows the tenant may use', () => {
	let dataSource: DataSource;
	let slips: PackSlipService;
	let lists: PickListService;
	let lines: PickListLineService;
	let waves: PickWaveService;
	let bins: WarehouseBinService;

	const rows = (name: string) => dataSource.getRepository<any>(name) as any;
	const owned = { tenantId: 'tenant-a', organizationId: 'organization-a', warehouseId: 'warehouse-1' };
	const unitColumns = ['capacityUnitId', 'maxWeightUnitId', 'maxVolumeUnitId'];

	const writes: IWrite[] = [
		...[
			{ column: 'orderId', names: 'Order' },
			{ column: 'fulfillmentId', names: 'Fulfillment' }
		].flatMap(({ column, names }) => [
			{
				name: `the ${column} of a slip`,
				table: 'PackSlip',
				column,
				names,
				write: async (value: string) =>
					slips.create({ warehouseId: 'warehouse-1', pickListId: 'list-1', [column]: value })
			},
			{
				name: `the ${column} of a list`,
				table: 'PickList',
				column,
				names,
				write: async (value: string) => lists.create({ warehouseId: 'warehouse-1', [column]: value })
			}
		]),
		{
			name: 'the shipment a list is derived from',
			table: 'PickList',
			column: 'fulfillmentId',
			names: 'Fulfillment',
			write: async (value) => lists.create({ warehouseId: 'warehouse-1', fulfillmentIds: [value] })
		},
		...[
			{ column: 'orderLineId', names: 'OrderLine' },
			{ column: 'fulfillmentLineId', names: 'FulfillmentLine' },
			{ column: 'variantId', names: 'ProductVariant' }
		].map(({ column, names }) => ({
			name: `the ${column} of a pick line`,
			table: 'PickListLine',
			column,
			names,
			write: async (value: string) =>
				lines.create({
					pickListId: 'list-1',
					variantId: 'variant-1',
					quantityRequested: '1',
					[column]: value
				} as any)
		})),
		{
			name: 'the channel of a wave',
			table: 'PickWave',
			column: 'channelId',
			names: 'Channel',
			write: async (value) => waves.create({ warehouseId: 'warehouse-1', channelId: value })
		},
		{
			name: 'the changed channel of a wave',
			table: 'PickWave',
			column: 'channelId',
			names: 'Channel',
			write: async (value) => {
				const wave = await rows('PickWave').save({ ...owned, status: PickWaveStatus.DRAFT });
				jest.spyOn(waves, 'findOneScoped').mockResolvedValue(wave);

				return waves.update(wave.id, { channelId: value });
			}
		},
		...unitColumns.flatMap((column) => [
			{
				name: `the ${column} of a bin`,
				table: 'WarehouseBin',
				column,
				names: 'Unit',
				write: async (value: string) =>
					bins.create({
						warehouseId: 'warehouse-1',
						code: 'A-01',
						capacityUnits: '5',
						capacityUnitId: 'unit-1',
						[column]: value
					} as any)
			},
			{
				name: `the changed ${column} of a bin`,
				table: 'WarehouseBin',
				column,
				names: 'Unit',
				write: async (value: string) => {
					const bin = await rows('WarehouseBin').save({ ...owned, code: 'A-01', capacityUnits: '5' });
					jest.spyOn(bins, 'findOneScoped').mockResolvedValue(bin);

					return bins.update(bin.id, { [column]: value });
				}
			}
		])
	];

	const placeholders = ['variant-1', 'unit-1'];
	const stored = async (table: string, column: string) =>
		(await rows(table).find())
			.map((row: any) => row[column])
			.filter((value: string | null) => value && !placeholders.includes(value));

	beforeEach(async () => {
		mockCaller.tenantId = 'tenant-a';
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: schemas,
			synchronize: true
		});
		await dataSource.initialize();

		const none: any = undefined;
		const sequence: any = { allocate: async () => ({ value: 1, formatted: '1' }) };
		const outbox: any = { append: async () => undefined };
		const picked: any = { findOneScoped: async () => ({ id: 'list-1', status: PickListStatus.PICKED }) };
		const attached: any = { attachToPackSlip: async () => [] };

		lines = new PickListLineService(rows('PickListLine'), none, rows('PickList'), outbox);
		slips = new PackSlipService(rows('PackSlip'), none, picked, attached, sequence);
		lists = new PickListService(rows('PickList'), none, lines, none, none, none, sequence, none, outbox);
		waves = new PickWaveService(rows('PickWave'), none, none, none, sequence, lines, outbox);
		bins = new WarehouseBinService(rows('WarehouseBin'), none, none);

		const answers = (service: any, members: Record<string, unknown>) => {
			for (const [member, answer] of Object.entries(members)) {
				jest.spyOn(service, member).mockResolvedValue(answer as never);
			}
		};
		answers(slips, { findOneDetailed: {} });
		answers(lists, { planLines: [], writeLines: none, refreshCaches: none, announce: none, findOneScoped: {} });
		answers(lists, { findOneDetailed: {} });
		answers(lines, { findListOrFail: { id: 'list-1', status: PickListStatus.PENDING }, refreshListCounters: none });
		answers(bins, { assertCodeIsFree: none, assertZoneBelongsToLocation: none, assertParentIsUsable: none });
		answers(bins, { linkIntoClosure: none });
		jest.spyOn(bins as any, 'commitBinUpdate').mockImplementation((bin: any, patch: any) =>
			rows('WarehouseBin').update(bin.id, patch)
		);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	it.each(writes)('refuses a row of another tenant as $name', async ({ table, column, names, write }) => {
		const foreign = await rows(names).save({ tenantId: 'tenant-b' });

		await expect(write(foreign.id)).rejects.toThrow('A related record belongs to another tenant');

		expect(await stored(table, column)).toEqual([]);
	});

	it.each(
		writes.flatMap((write) => [
			{ ...write, tenantId: 'tenant-a' },
			{ ...write, tenantId: null }
		])
	)('stores a row of $tenantId as $name', async ({ table, column, names, tenantId, write }) => {
		const row = await rows(names).save({ tenantId });

		await write(row.id);

		expect(await stored(table, column)).toEqual([row.id]);
	});

	it.each(writes)('checks nothing for $name when no tenant is calling', async ({ table, column, names, write }) => {
		const foreign = await rows(names).save({ tenantId: 'tenant-b' });
		mockCaller.tenantId = null;

		await write(foreign.id);

		expect(await stored(table, column)).toEqual([foreign.id]);
	});
});
