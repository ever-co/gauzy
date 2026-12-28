// Must stay first: loads the entity graph before anything else pulls an entity.
import 'reflect-metadata';
import '../core/entities/internal';

import { MetadataStorage as MikroOrmMetadataStorage } from '@mikro-orm/core';
import { getMetadataStorage, validate } from 'class-validator';
import { getMetadataArgsStorage } from 'typeorm';
import { WarehouseNonSellablePurpose } from '@gauzy/contracts';
import { WarehouseType } from '../core/enums/kernel-extension.enums';
import { CreateWarehouseDTO, UpdateWarehouseDTO } from './dto';
import { WarehouseProductVariant } from './warehouse-product-variant.entity';
import { Warehouse } from './warehouse.entity';

/**
 * The stock location tree and the level projection on the two core entities, as `AddStockLocationTree1791000085900` and
 * `AddStockLevelProjection1791000085910` add them: mapped by both ORMs, written by no existing route, and with at most
 * one owner per location.
 */
type EntityClass = new () => object;

const FALSE_FLAG = { type: 'boolean', default: false };
const ID_COLUMN = { type: 'uuid', nullable: true };
const QUANTITY = { type: 'numeric', default: 0, precision: 20, scale: 6 };

const LOCATION_COLUMNS: Readonly<Record<string, object>> = {
	parentId: ID_COLUMN,
	isGroup: FALSE_FLAG,
	path: { type: 'varchar', length: 1024, nullable: true },
	isNonSellable: FALSE_FLAG,
	nonSellablePurpose: { type: 'varchar', length: 24, nullable: true },
	inTransitWarehouseId: ID_COLUMN,
	expectedTransitDays: { type: 'int', nullable: true },
	ownerContactId: ID_COLUMN,
	ownerVendorId: ID_COLUMN
};

const PROJECTION_COLUMNS: Readonly<Record<string, object>> = {
	inTransitQuantity: QUANTITY,
	requestedQuantity: QUANTITY,
	plannedQuantity: QUANTITY
};

const ENTITIES: ReadonlyArray<[string, EntityClass, Readonly<Record<string, object>>]> = [
	['Warehouse', Warehouse, LOCATION_COLUMNS],
	['WarehouseProductVariant', WarehouseProductVariant, PROJECTION_COLUMNS]
];

function typeOrmColumn(target: EntityClass, propertyName: string) {
	return getMetadataArgsStorage().columns.find(
		(column) => column.target === target && column.propertyName === propertyName
	)?.options;
}

function locationOwnedBy(owners: Partial<Warehouse>): Warehouse {
	return Object.assign(new Warehouse(), owners);
}

async function refusedOwnerRules(owners: Partial<Warehouse>): Promise<string[]> {
	const errors = await validate(locationOwnedBy(owners), { skipMissingProperties: true });
	return errors.flatMap((error) => Object.keys(error.constraints ?? {}));
}

describe('stock location and level projection columns', () => {
	const originalOrm = process.env.DB_ORM;

	afterAll(() => {
		if (originalOrm === undefined) {
			delete process.env.DB_ORM;
		} else {
			process.env.DB_ORM = originalOrm;
		}
	});

	it.each(ENTITIES)(
		'%s maps the new columns under TypeORM as the migration writes them',
		(_name, target, columns) => {
			for (const [property, expected] of Object.entries(columns)) {
				const { transformer: _transformer, ...options } = typeOrmColumn(target, property) ?? {};
				expect({ property, ...options }).toEqual({ property, ...expected });
			}
		}
	);

	it('both entities map the new columns under MikroORM as columns it reads and writes', () => {
		process.env.DB_ORM = 'mikro-orm';
		jest.isolateModules(() => {
			require('../core/entities/internal');
		});

		// By key: MikroORM files an entity under `<class name>-<hash of its file>`, not under the class.
		const storage: Record<string, { properties: Record<string, { persist?: boolean; kind?: string }> }> = (
			MikroOrmMetadataStorage as any
		).metadata;
		for (const [name, , columns] of ENTITIES) {
			const mapped = Object.entries(storage).filter(([key]) => key.startsWith(`${name}-`));
			expect(mapped).not.toEqual([]);
			for (const [, { properties }] of mapped) {
				for (const property of Object.keys(columns)) {
					expect({ property, kind: properties[property]?.kind }).toEqual({ property, kind: 'scalar' });
					expect({ property, persist: properties[property].persist ?? true }).toEqual({
						property,
						persist: true
					});
				}
			}
		}
	});

	it('has an in-transit location kind that fits the kind column', () => {
		expect(WarehouseType.TRANSIT).toBe('TRANSIT');
		expect(typeOrmColumn(Warehouse, 'type')?.enum).toBe(WarehouseType);
	});

	it('takes a customer or a supplier as the owner of a location, never both', async () => {
		const customer = '00000000-0000-4000-8000-000000000001';
		const supplier = '00000000-0000-4000-8000-000000000002';

		expect(await refusedOwnerRules({})).toEqual([]);
		expect(await refusedOwnerRules({ ownerContactId: customer })).toEqual([]);
		expect(await refusedOwnerRules({ ownerVendorId: supplier })).toEqual([]);
		expect(await refusedOwnerRules({ ownerContactId: null, ownerVendorId: supplier })).toEqual([]);
		expect(await refusedOwnerRules({ ownerContactId: customer, ownerVendorId: supplier })).toEqual([
			'SingleLocationOwner'
		]);
	});

	it('accepts the five non-sellable purposes only', async () => {
		for (const nonSellablePurpose of Object.values(WarehouseNonSellablePurpose)) {
			expect(nonSellablePurpose.length).toBeLessThanOrEqual(24);
			expect(await refusedOwnerRules({ nonSellablePurpose })).toEqual([]);
		}
		expect(await refusedOwnerRules({ nonSellablePurpose: 'SPARE' as WarehouseNonSellablePurpose })).toEqual([
			'isEnum'
		]);
	});

	it('leaves the bodies of the existing warehouse routes as they are', () => {
		for (const dto of [CreateWarehouseDTO, UpdateWarehouseDTO]) {
			const accepted = getMetadataStorage()
				.getTargetValidationMetadatas(dto, '', true, false)
				.map((metadata) => metadata.propertyName);
			expect(accepted).toContain('code');
			expect(accepted.filter((property) => property in LOCATION_COLUMNS)).toEqual([]);
		}
	});
});
