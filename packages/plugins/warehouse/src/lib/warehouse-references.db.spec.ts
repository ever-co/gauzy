/**
 * Whom a pick list may be assigned to, and which bin a substitute may come from, against a real database holding two
 * tenants.
 *
 * Both writes move the row themselves, in the transaction that appends their event, past the `update` of the CRUD base
 * and so past the cross-tenant check it runs. A list could be assigned to a user of another tenant, and a line point at
 * a bin of one, and both be read back through `relations[]`.
 *
 * The services, the ownership check and the SQLite database are real. `@gauzy/core` is doubled at the module boundary
 * for the reason the package's other suites give, and its CRUD base runs the check the way the platform's does.
 */
jest.mock('@gauzy/core', () => {
	const { assertGraphNotForeign } = jest.requireActual(
		'@gauzy/core/src/lib/core/crud/nested-graph-ownership.helper'
	);
	const decorator = () => () => undefined;

	class BaseEntity {}

	class TenantAwareCrudService {
		constructor(
			protected readonly typeOrmRepository: any,
			protected readonly mikroOrmRepository?: any
		) {}

		get ormType(): string {
			return 'typeorm';
		}

		protected async assertNestedGraphNotForeign(entities: unknown[], tenantId: string | null): Promise<void> {
			const { manager, metadata } = this.typeOrmRepository;

			await assertGraphNotForeign(manager, metadata, entities, tenantId);
		}
	}

	return {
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
		User: class User {},
		Warehouse: class Warehouse {},
		SequenceService: class SequenceService {},
		RequestContext: {
			currentUserId: () => null,
			currentTenantId: () => 'tenant-a',
			currentOrganizationId: () => 'organization-a'
		}
	};
});

import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { PickList } from './pick-list/pick-list.entity';
import { PickListService } from './pick-list/pick-list.service';
import { PickListLine } from './pick-list-line/pick-list-line.entity';
import { PickListLineService } from './pick-list-line/pick-list-line.service';
import { PickListLineStatus, PickListStatus } from './warehouse.types';

const SCOPE = { tenantId: 'tenant-a', organizationId: 'organization-a' };

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const date: EntitySchemaColumnOptions = { type: 'datetime', nullable: true };
const count: EntitySchemaColumnOptions = { type: 'int', default: 0 };
const scope = { tenantId: text, organizationId: text };

const UserSchema = new EntitySchema<any>({ name: 'User', tableName: 'user', columns: { id, tenantId: text } });

const BinSchema = new EntitySchema<any>({
	name: 'WarehouseBin',
	tableName: 'warehouse_bin',
	columns: { id, tenantId: text }
});

const PickListSchema = new EntitySchema<any>({
	name: 'PickList',
	target: PickList,
	tableName: 'pick_list',
	columns: {
		id,
		...scope,
		waveId: text,
		warehouseId: text,
		status: text,
		assignedToUserId: text,
		lineCount: count,
		pickedCount: count,
		shortCount: count,
		startedAt: date,
		version: { type: 'int', default: 1 }
	},
	relations: { assignee: { type: 'many-to-one', target: 'User', joinColumn: { name: 'assignedToUserId' } } }
});

const PickListLineSchema = new EntitySchema<any>({
	name: 'PickListLine',
	target: PickListLine,
	tableName: 'pick_list_line',
	columns: {
		id,
		...scope,
		pickListId: text,
		variantId: text,
		binId: text,
		quantityRequested: text,
		quantityShort: text,
		status: text,
		substituteVariantId: text,
		substituteQuantity: text,
		substitutionReason: text,
		pickedAt: date,
		pickedByUserId: text,
		note: text
	},
	relations: { bin: { type: 'many-to-one', target: 'WarehouseBin', joinColumn: { name: 'binId' } } }
});

describe('A pick points only at users and bins the tenant may use', () => {
	let dataSource: DataSource;
	let lists: PickListService;
	let lines: PickListLineService;
	let list: any;
	let line: any;

	const rows = (target: string) => dataSource.getRepository<any>(target);
	const listRow = () => rows('PickList').findOneBy({ id: list.id });
	const lineRow = () => rows('PickListLine').findOneBy({ id: line.id });
	const substitute = (binId?: string) =>
		lines.recordSubstitution(line.id, { substituteVariantId: 'variant-2', substituteQuantity: '1', binId } as any);

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [UserSchema, BinSchema, PickListSchema, PickListLineSchema],
			synchronize: true
		});
		await dataSource.initialize();

		const bin = await rows('WarehouseBin').save({ tenantId: 'tenant-a' });
		list = await rows('PickList').save({ ...SCOPE, warehouseId: 'warehouse-1', status: PickListStatus.PENDING });
		line = await rows('PickListLine').save({
			...SCOPE,
			pickListId: list.id,
			variantId: 'variant-1',
			binId: bin.id,
			quantityRequested: '5',
			status: PickListLineStatus.PENDING
		});

		const none: any = undefined;
		const outbox: any = { append: async () => undefined };
		const ledger: any = { recordMovement: async () => ({ id: 'movement-1' }) };
		lines = new PickListLineService(rows('PickListLine') as any, none, rows('PickList') as any, outbox, ledger);
		lists = new PickListService(rows('PickList') as any, none, lines, none, none, none, none, none, outbox);
		jest.spyOn(lists, 'findOneDetailed').mockImplementation(listRow);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	it('does not assign a list to a user of another tenant', async () => {
		const stranger = await rows('User').save({ tenantId: 'tenant-b' });

		await expect(lists.assign(list.id, stranger.id)).rejects.toBeInstanceOf(ForbiddenException);

		expect(await listRow()).toMatchObject({ assignedToUserId: null, status: PickListStatus.PENDING, version: 1 });
	});

	it('assigns a list to a user of the tenant', async () => {
		const picker = await rows('User').save({ tenantId: 'tenant-a' });

		await lists.assign(list.id, picker.id);

		expect(await listRow()).toMatchObject({ assignedToUserId: picker.id, status: PickListStatus.ASSIGNED });
	});

	it('does not take a substitute from a bin of another tenant', async () => {
		const bin = await rows('WarehouseBin').save({ tenantId: 'tenant-b' });

		await expect(substitute(bin.id)).rejects.toBeInstanceOf(ForbiddenException);

		expect(await lineRow()).toMatchObject({ binId: line.binId, status: PickListLineStatus.PENDING });
	});

	it.each(['tenant-a', null])('takes a substitute from another bin (bin of %s)', async (tenantId) => {
		const bin = await rows('WarehouseBin').save({ tenantId });

		await substitute(bin.id);

		expect(await lineRow()).toMatchObject({ binId: bin.id, status: PickListLineStatus.PICKED });
	});

	it('keeps the bin of the line when the picker names none', async () => {
		await substitute();

		expect(await lineRow()).toMatchObject({ binId: line.binId, status: PickListLineStatus.PICKED });
	});
});
