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
	const { DB_ORM, DB_TYPE } = process.env;

	afterEach(() => {
		for (const [name, value] of Object.entries({ DB_ORM, DB_TYPE })) {
			if (value === undefined) {
				delete process.env[name];
			} else {
				process.env[name] = value;
			}
		}
	});

	it.each(ENTITIES)(
		'%s maps the new columns under TypeORM as the migration writes them',
		(_name, target, columns) => {
			for (const [property, expected] of Object.entries(columns)) {
				const options = { ...typeOrmColumn(target, property), transformer: undefined };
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
		const { metadata: storage } = MikroOrmMetadataStorage as unknown as {
			metadata: Record<string, { properties: Record<string, { persist?: boolean; kind?: string }> }>;
		};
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

	// The migration writes the rule per database, so an entity that declares it otherwise would have it rebuilt.
	it.each([
		[
			'postgres',
			['parentId', 'nonSellablePurpose'],
			'"parentId" IS NOT NULL AND "nonSellablePurpose" IS NOT NULL AND "deletedAt" IS NULL',
			[]
		],
		[
			'mysql',
			['parentId', 'nonSellablePurpose', 'deletedKey'],
			undefined,
			["IF(`deletedAt` IS NULL, '0', `id`) STORED"]
		]
	])('declares one live location per purpose on %s as the migration writes it', (type, columns, where, keys) => {
		process.env.DB_TYPE = type;
		let entity: EntityClass | undefined;
		jest.isolateModules(() => {
			require('../core/entities/internal');
			entity = require('./warehouse.entity').Warehouse;
		});

		const { indices, columns: mapped } = getMetadataArgsStorage();
		const rules = indices.filter(({ target, unique }) => target === entity && unique);
		expect(rules.map((rule) => ({ name: rule.name, columns: rule.columns, where: rule.where }))).toEqual([
			{ name: 'UQ_warehouse_parent_purpose', columns, where }
		]);
		const generated = mapped.filter(({ target, options }) => target === entity && options.generatedType);
		expect(generated.map(({ options }) => `${options.asExpression} ${options.generatedType}`)).toEqual(keys);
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
