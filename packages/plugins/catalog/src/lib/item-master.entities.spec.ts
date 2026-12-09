/**
 * The item master entities, as TypeORM and MikroORM read their decorators: the same table, the same columns, the
 * same references with their delete rule, and the unique rules the migration creates.
 *
 * `@gauzy/core` is its real entity decorators, numeric transformer and repository base here; the base entities and
 * the core entities the tables reference are plain classes, because the barrel boots the whole application. So each
 * entity reads as its own columns, without the tenant and organization columns of its base.
 *
 * A class reads the database type when it is decorated: the entities below are decorated as on PostgreSQL and SQLite,
 * and loaded again as on MySQL where a test says so.
 */
const mockDatabase = { isMySQL: false };

jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	isMySQL: () => mockDatabase.isMySQL
}));

jest.mock('@gauzy/core', () => {
	class BaseEntity {}
	const numericPipe = jest.requireActual('@gauzy/core/src/lib/shared/pipes/column-numeric-transformer.pipe');

	return {
		...jest.requireActual('@gauzy/core/src/lib/core/decorators/entity'),
		...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
		ColumnNumericTransformerPipe: numericPipe.ColumnNumericTransformerPipe,
		roundToScale: numericPipe.roundToScale,
		MikroOrmBaseEntityRepository: class {},
		TenantOrganizationBaseEntity: BaseEntity,
		TranslatableBase: BaseEntity,
		TranslationBase: BaseEntity,
		ContactGroup: class ContactGroup {},
		ImageAsset: class ImageAsset {},
		OrganizationContact: class OrganizationContact {},
		Product: class Product {},
		ProductVariant: class ProductVariant {},
		Unit: class Unit {}
	};
});

import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EntityProperty, MetadataStorage, ReferenceKind } from '@mikro-orm/core';
import { validate } from 'class-validator';
import { QueryRunner, getMetadataArgsStorage } from 'typeorm';
import { tenantOrganizationBaseColumns } from '@gauzy/core';
import { CreateItemMasterTables1791000022110 } from './database/migrations/1791000022110-CreateItemMasterTables';
import { CreateItemCompletenessAndTranslationDraftTables1791000022160 } from './database/migrations/1791000022160-CreateItemCompletenessAndTranslationDraftTables';

type EntityClass = abstract new (...args: never[]) => object;

/** The migrations that create the tables of the entities below, with their unique rules. */
const MIGRATIONS = [
	new CreateItemMasterTables1791000022110(),
	new CreateItemCompletenessAndTranslationDraftTables1791000022160()
];

/** The statements the migrations run on a database without their tables, recorded without a server. */
async function migrationStatements(type: string): Promise<string[]> {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		hasTable: async () => false,
		query: async (sql: string) => {
			statements.push(sql);
			return [];
		}
	} as unknown as QueryRunner;
	jest.spyOn(console, 'log').mockImplementation(() => undefined);
	for (const migration of MIGRATIONS) {
		await migration.up(queryRunner);
	}
	return statements;
}

/** The columns a `CREATE TABLE` statement, or a list of column definitions in parentheses, declares. */
function columnsDeclaredIn(definition: string): string[] {
	const definitions = definition.matchAll(/(?:\(|, )[`"](\w+)[`"] (?=[a-z]|TIMESTAMP)/g);
	return [...definitions].map((match) => match[1]);
}

/** The columns each table gets from the migrations on a database, by table, beside the ones of its base entity. */
async function migrationTableColumns(type: string): Promise<Map<string, string[]>> {
	const baseColumns = columnsDeclaredIn(`(${tenantOrganizationBaseColumns('postgres')})`);
	const tables = new Map<string, string[]>();
	for (const sql of await migrationStatements(type)) {
		const [, table] = /^CREATE TABLE IF NOT EXISTS [`"](\w+)[`"]/.exec(sql) ?? [];
		if (table) {
			const columns = columnsDeclaredIn(sql);
			tables.set(
				table,
				columns.filter((column) => !baseColumns.includes(column))
			);
		}
	}
	return tables;
}

/** The unique indexes the migrations create on a database, by name, with their columns, recorded without a server. */
async function migrationUniqueIndexes(type: string) {
	const statements = await migrationStatements(type);
	const indexes = new Map<string, string[]>();
	for (const sql of statements) {
		const [, name, tuple] = /^CREATE UNIQUE INDEX [`"](\w+)[`"] ON [`"]\w+[`"] \(([^)]*)\)/.exec(sql) ?? [];
		if (name) {
			indexes.set(name, tuple.replace(/[`"]/g, '').split(', '));
		}
	}
	return indexes;
}

/** What the migration creates for one entity, as both ORMs must map it. */
interface IExpectedEntity {
	readonly table: string;
	/** Every column of the entity's own, in any order. */
	readonly columns: readonly string[];
	/** Each reference, by its relation, with its delete rule. */
	readonly references: Readonly<Record<string, string>>;
	/** Each unique rule, by its name, with its columns and the rows it holds for. */
	readonly unique: Readonly<Record<string, { columns: readonly string[]; where: string }>>;
}

const LIVE = '"deletedAt" IS NULL';

/** The entity modules, loaded with the MikroORM half of every decorator on: it runs only under that ORM. */
async function loadEntities() {
	process.env.DB_ORM = 'mikro-orm';

	return {
		...(await import('./brand/brand.entity')),
		...(await import('./brand/brand-translation.entity')),
		...(await import('./manufacturer/manufacturer.entity')),
		...(await import('./item-manufacturer-part/item-manufacturer-part.entity')),
		...(await import('./item-barcode/item-barcode.entity')),
		...(await import('./item-attribute/item-attribute.entity')),
		...(await import('./item-attribute/item-attribute-translation.entity')),
		...(await import('./item-attribute-value/item-attribute-value.entity')),
		...(await import('./item-attribute-value/item-attribute-value-translation.entity')),
		...(await import('./item-variant-attribute/item-variant-attribute.entity')),
		...(await import('./item-customer-code/item-customer-code.entity')),
		...(await import('./item-code-alias/item-code-alias.entity')),
		...(await import('./item-bundle/item-bundle.entity')),
		...(await import('./item-bundle-component/item-bundle-component.entity')),
		...(await import('./item-default/item-default.entity')),
		...(await import('./item-completeness/item-completeness.entity')),
		...(await import('./item-translation-draft/item-translation-draft.entity'))
	};
}

type LoadedEntities = Awaited<ReturnType<typeof loadEntities>>;

/** The entity modules loaded again, beside the ones the other tests read, and decorated as on MySQL. */
async function loadEntitiesOnMySql(): Promise<LoadedEntities> {
	let loaded: LoadedEntities | undefined;
	mockDatabase.isMySQL = true;
	try {
		await jest.isolateModulesAsync(async () => {
			loaded = await loadEntities();
		});
	} finally {
		mockDatabase.isMySQL = false;
	}
	return loaded as LoadedEntities;
}

/** The unique indexes TypeORM records for the named entities of `loaded`. */
function declaredUniqueIndexes(loaded: LoadedEntities, names: readonly string[]) {
	const targets = names.map((name) => loaded[name as keyof LoadedEntities] as EntityClass);
	return getMetadataArgsStorage().indices.filter(
		(index) => targets.includes(index.target as EntityClass) && index.unique
	);
}

function typeOrmTable(entity: EntityClass): string | undefined {
	return getMetadataArgsStorage().tables.find((table) => table.target === entity)?.name;
}

function typeOrmColumns(entity: EntityClass): string[] {
	const columns = getMetadataArgsStorage().columns.filter((column) => column.target === entity);

	return columns.map((column) => column.propertyName).sort();
}

/** The columns the migrations give the entity's table that the entity does not map. */
function unmappedColumns(entity: EntityClass, tables: Map<string, string[]>): string[] {
	const mapped = typeOrmColumns(entity);
	const created = tables.get(String(typeOrmTable(entity))) ?? [];
	return created.filter((column) => !mapped.includes(column));
}

function isSynchronized(entity: EntityClass): boolean {
	const table = getMetadataArgsStorage().tables.find((entry) => entry.target === entity);
	return table?.synchronize !== false;
}

function typeOrmReferences(entity: EntityClass): Record<string, string | undefined> {
	const relations = getMetadataArgsStorage().relations.filter((relation) => relation.target === entity);
	const manyToOne = relations.filter((relation) => relation.relationType === 'many-to-one');

	return Object.fromEntries(manyToOne.map((relation) => [relation.propertyName, relation.options.onDelete]));
}

function typeOrmUniqueRules(entity: EntityClass): Record<string, { columns: unknown; where: unknown }> {
	const indices = getMetadataArgsStorage().indices.filter((index) => index.target === entity && index.unique);

	return Object.fromEntries(indices.map((index) => [index.name, { columns: index.columns, where: index.where }]));
}

function mikroOrmProperties(entity: EntityClass): EntityProperty[] {
	const metadata = MetadataStorage.getMetadataFromDecorator(entity as never);

	return Object.values(metadata.properties) as EntityProperty[];
}

/** A many-to-one as its decorator states it, before discovery turns `joinColumn` into `joinColumns`. */
type DecoratedProperty = EntityProperty & { joinColumn?: string };

/** A persisted scalar is a column; a many-to-one writes its join column. */
function mikroOrmColumns(entity: EntityClass): string[] {
	const columns: string[] = [];
	for (const property of mikroOrmProperties(entity) as DecoratedProperty[]) {
		const isPersistedScalar = property.kind === ReferenceKind.SCALAR && property.persist !== false;
		if (isPersistedScalar) {
			columns.push(property.name);
		}
		if (property.kind === ReferenceKind.MANY_TO_ONE) {
			columns.push(String(property.joinColumn));
		}
	}

	return columns.sort();
}

function mikroOrmReferences(entity: EntityClass): Record<string, string | undefined> {
	const manyToOne = mikroOrmProperties(entity).filter((property) => property.kind === ReferenceKind.MANY_TO_ONE);

	return Object.fromEntries(manyToOne.map((property) => [property.name, property.deleteRule]));
}

function lowerCaseRules(references: Readonly<Record<string, string>>): Record<string, string> {
	return Object.fromEntries(Object.entries(references).map(([name, rule]) => [name, rule.toLowerCase()]));
}

describe('the item master entities', () => {
	const previousOrm = process.env.DB_ORM;
	let entities: Awaited<ReturnType<typeof loadEntities>>;
	let expected: Array<[string, EntityClass, IExpectedEntity]>;

	beforeAll(async () => {
		entities = await loadEntities();
		expected = [
			[
				'Brand',
				entities.Brand,
				{
					table: 'brand',
					columns: ['code', 'name', 'description', 'website', 'logoId'],
					references: { logo: 'SET NULL' },
					unique: { UQ_brand_org_code: { columns: ['organizationId', 'code'], where: LIVE } }
				}
			],
			[
				'BrandTranslation',
				entities.BrandTranslation,
				{
					table: 'brand_translation',
					columns: ['languageCode', 'name', 'description', 'referenceId'],
					references: { reference: 'CASCADE' },
					unique: {
						UQ_brand_translation_language: { columns: ['referenceId', 'languageCode'], where: LIVE }
					}
				}
			],
			[
				'Manufacturer',
				entities.Manufacturer,
				{
					table: 'manufacturer',
					columns: ['shortName', 'fullName', 'website', 'countryCode', 'logoId'],
					references: { logo: 'SET NULL' },
					unique: {
						UQ_manufacturer_org_short_name: { columns: ['organizationId', 'shortName'], where: LIVE }
					}
				}
			],
			[
				'ItemManufacturerPart',
				entities.ItemManufacturerPart,
				{
					table: 'item_manufacturer_part',
					columns: ['variantId', 'manufacturerId', 'partNumber', 'isDefault'],
					references: { variant: 'CASCADE', manufacturer: 'RESTRICT' },
					unique: {
						UQ_item_manufacturer_part_number: {
							columns: ['organizationId', 'manufacturerId', 'partNumber'],
							where: LIVE
						},
						UQ_item_manufacturer_part_default: {
							columns: ['variantId'],
							where: `"isDefault" = true AND ${LIVE}`
						}
					}
				}
			],
			[
				'ItemBarcode',
				entities.ItemBarcode,
				{
					table: 'item_barcode',
					columns: ['variantId', 'code', 'type', 'unitId', 'isPrimary'],
					references: { variant: 'CASCADE', unit: 'SET NULL' },
					unique: {
						UQ_item_barcode_org_code: { columns: ['organizationId', 'code'], where: LIVE },
						UQ_item_barcode_primary: { columns: ['variantId'], where: `"isPrimary" = true AND ${LIVE}` }
					}
				}
			],
			[
				'ItemAttribute',
				entities.ItemAttribute,
				{
					table: 'item_attribute',
					columns: ['code', 'name', 'kind', 'rangeMin', 'rangeMax', 'rangeStep', 'position'],
					references: {},
					unique: { UQ_item_attribute_org_code: { columns: ['organizationId', 'code'], where: LIVE } }
				}
			],
			[
				'ItemAttributeTranslation',
				entities.ItemAttributeTranslation,
				{
					table: 'item_attribute_translation',
					columns: ['languageCode', 'name', 'referenceId'],
					references: { reference: 'CASCADE' },
					unique: {
						UQ_item_attribute_translation_language: {
							columns: ['referenceId', 'languageCode'],
							where: LIVE
						}
					}
				}
			],
			[
				'ItemAttributeValue',
				entities.ItemAttributeValue,
				{
					table: 'item_attribute_value',
					columns: ['attributeId', 'value', 'abbreviation', 'position'],
					references: { attribute: 'CASCADE' },
					unique: {
						UQ_item_attribute_value_value: { columns: ['attributeId', 'value'], where: LIVE },
						UQ_item_attribute_value_abbreviation: {
							columns: ['attributeId', 'abbreviation'],
							where: `${LIVE} AND "abbreviation" IS NOT NULL`
						}
					}
				}
			],
			[
				'ItemAttributeValueTranslation',
				entities.ItemAttributeValueTranslation,
				{
					table: 'item_attribute_value_translation',
					columns: ['languageCode', 'value', 'referenceId'],
					references: { reference: 'CASCADE' },
					unique: {
						UQ_item_attribute_value_translation_language: {
							columns: ['referenceId', 'languageCode'],
							where: LIVE
						}
					}
				}
			],
			[
				'ItemVariantAttribute',
				entities.ItemVariantAttribute,
				{
					table: 'item_variant_attribute',
					columns: ['variantId', 'attributeId', 'numericValue', 'textValue'],
					references: { variant: 'CASCADE', attribute: 'RESTRICT' },
					unique: { UQ_item_variant_attribute: { columns: ['variantId', 'attributeId'], where: LIVE } }
				}
			],
			[
				'ItemCustomerCode',
				entities.ItemCustomerCode,
				{
					table: 'item_customer_code',
					columns: [
						'productId',
						'variantId',
						'contactId',
						'contactGroupId',
						'ownerKey',
						'code',
						'description'
					],
					references: { product: 'CASCADE', variant: 'CASCADE', contact: 'CASCADE', contactGroup: 'CASCADE' },
					unique: {
						UQ_item_customer_code_owner_code: {
							columns: ['organizationId', 'ownerKey', 'code'],
							where: LIVE
						}
					}
				}
			],
			[
				'ItemCodeAlias',
				entities.ItemCodeAlias,
				{
					table: 'item_code_alias',
					columns: ['productId', 'code', 'retiredAt'],
					references: { product: 'CASCADE' },
					unique: {
						UQ_item_code_alias_product_code: {
							columns: ['organizationId', 'productId', 'code'],
							where: LIVE
						}
					}
				}
			],
			[
				'ItemBundle',
				entities.ItemBundle,
				{
					table: 'item_bundle',
					columns: ['productId', 'kind', 'name', 'version'],
					references: { product: 'CASCADE' },
					unique: {
						UQ_item_bundle_active: {
							columns: ['productId', 'kind'],
							where: `"isActive" = true AND ${LIVE}`
						}
					}
				}
			],
			[
				'ItemBundleComponent',
				entities.ItemBundleComponent,
				{
					table: 'item_bundle_component',
					columns: ['bundleId', 'variantId', 'quantity', 'unitId', 'priceShare', 'description', 'position'],
					references: { bundle: 'CASCADE', variant: 'RESTRICT', unit: 'SET NULL' },
					unique: {}
				}
			],
			[
				'ItemDefault',
				entities.ItemDefault,
				{
					table: 'item_default',
					columns: ['ownerType', 'ownerId', 'field', 'value'],
					references: {},
					unique: {
						UQ_item_default_owner_field: {
							columns: ['organizationId', 'ownerType', 'ownerId', 'field'],
							where: LIVE
						}
					}
				}
			],
			[
				'ItemCompleteness',
				entities.ItemCompleteness,
				{
					table: 'item_completeness',
					columns: ['productId', 'channelId', 'languageCode', 'score', 'missing', 'computedAt'],
					references: { product: 'CASCADE' },
					unique: {
						UQ_item_completeness_channel: {
							columns: ['productId', 'channelId', 'languageCode'],
							where: `"channelId" IS NOT NULL AND ${LIVE}`
						},
						UQ_item_completeness_all_channels: {
							columns: ['productId', 'languageCode'],
							where: `"channelId" IS NULL AND ${LIVE}`
						}
					}
				}
			],
			[
				'ItemTranslationDraft',
				entities.ItemTranslationDraft,
				{
					table: 'item_translation_draft',
					columns: ['entityType', 'entityId', 'languageCode', 'field', 'value', 'status', 'createdById'],
					references: {},
					unique: {
						UQ_item_translation_draft_open: {
							columns: ['entityType', 'entityId', 'languageCode', 'field'],
							where: `"status" = 'DRAFT' AND ${LIVE}`
						}
					}
				}
			]
		];
	});

	const entityNames = () => expected.map(([name]) => name);

	afterAll(() => {
		if (previousOrm === undefined) {
			delete process.env.DB_ORM;
			return;
		}
		process.env.DB_ORM = previousOrm;
	});

	it('maps each entity to its table on both ORMs', () => {
		for (const [name, entity, entry] of expected) {
			expect({ name, typeOrm: typeOrmTable(entity) }).toEqual({ name, typeOrm: entry.table });
			const mikroOrmTable = MetadataStorage.getMetadataFromDecorator(entity as never).tableName;
			expect({ name, mikroOrm: mikroOrmTable }).toEqual({ name, mikroOrm: entry.table });
		}
	});

	it('maps the same columns on both ORMs, the ones the migration creates', () => {
		for (const [name, entity, entry] of expected) {
			const columns = [...entry.columns].sort();
			expect({ name, typeOrm: typeOrmColumns(entity) }).toEqual({ name, typeOrm: columns });
			expect({ name, mikroOrm: mikroOrmColumns(entity) }).toEqual({ name, mikroOrm: columns });
		}
	});

	it('gives each reference the delete rule of its foreign key on both ORMs', () => {
		for (const [name, entity, entry] of expected) {
			expect({ name, typeOrm: typeOrmReferences(entity) }).toEqual({ name, typeOrm: entry.references });
			const mikroOrm = mikroOrmReferences(entity);
			expect({ name, mikroOrm }).toEqual({ name, mikroOrm: lowerCaseRules(entry.references) });
		}
	});

	it('declares the unique rules of the migration, among the rows that are not deleted', () => {
		for (const [name, entity, entry] of expected) {
			expect({ name, unique: typeOrmUniqueRules(entity) }).toEqual({ name, unique: entry.unique });
		}
	});

	it('refuses a bundle component quantity that its column would store as zero', async () => {
		const quantityErrors = async (quantity: number): Promise<string[]> => {
			const component = Object.assign(new entities.ItemBundleComponent(), { quantity });
			const errors = await validate(component);
			const quantityError = errors.find((error) => error.property === 'quantity');
			const failed = Object.keys(quantityError?.constraints ?? {});
			return failed.sort();
		};

		await expect(quantityErrors(0.0000001)).resolves.toEqual(['isPositiveAtScale']);
		await expect(quantityErrors(0)).resolves.toEqual(['isPositive', 'isPositiveAtScale']);
		await expect(quantityErrors(0.000001)).resolves.toEqual([]);
		await expect(quantityErrors(2.5)).resolves.toEqual([]);
	});

	it('refuses a completeness score outside 0 to 1', async () => {
		const scoreErrors = async (score: number): Promise<string[]> => {
			const completeness = Object.assign(new entities.ItemCompleteness(), { score });
			const errors = await validate(completeness);
			const scoreError = errors.find((error) => error.property === 'score');
			return Object.keys(scoreError?.constraints ?? {});
		};

		await expect(scoreErrors(1.5)).resolves.toEqual(['max']);
		await expect(scoreErrors(-0.25)).resolves.toEqual(['min']);
		await expect(scoreErrors(0)).resolves.toEqual([]);
		await expect(scoreErrors(1)).resolves.toEqual([]);
	});

	it('keeps the missing fields of a score as JSON text on both ORMs, as the migration creates the column', () => {
		const typeOrmColumn = getMetadataArgsStorage().columns.find(
			(column) => column.target === entities.ItemCompleteness && column.propertyName === 'missing'
		);
		const mikroOrmProperty = mikroOrmProperties(entities.ItemCompleteness).find(
			(property) => property.name === 'missing'
		);
		const mikroOrmType = mikroOrmProperty?.type as unknown as { getColumnType(): string };

		expect(typeOrmColumn?.options.type).toBe('text');
		expect(mikroOrmType.getColumnType()).toBe('text');
	});

	it('stores a new translation as a draft on both ORMs, as the migration defaults the column', () => {
		const typeOrmStatus = getMetadataArgsStorage().columns.find(
			(column) => column.target === entities.ItemTranslationDraft && column.propertyName === 'status'
		);
		const mikroOrmStatus = mikroOrmProperties(entities.ItemTranslationDraft).find(
			(property) => property.name === 'status'
		);

		expect(typeOrmStatus?.options.default).toBe('DRAFT');
		expect(mikroOrmStatus?.default).toBe('DRAFT');
	});

	it('leaves to the migration each unique rule MySQL holds through a key column the entity does not map', async () => {
		const mysqlIndexes = await migrationUniqueIndexes('mysql');
		const declared = declaredUniqueIndexes(await loadEntitiesOnMySql(), entityNames());

		expect(declared.map((index) => index.name).sort()).toEqual([...mysqlIndexes.keys()].sort());
		for (const index of declared) {
			const sameColumns = JSON.stringify(mysqlIndexes.get(String(index.name))) === JSON.stringify(index.columns);
			const leftToMigration = sameColumns || index.synchronize === false;
			expect({ name: index.name, leftToMigration }).toEqual({ name: index.name, leftToMigration: true });
		}
	});

	it('leaves each unique rule to synchronization on PostgreSQL and SQLite, whose migration indexes its columns', async () => {
		const declared = declaredUniqueIndexes(entities, entityNames());

		for (const type of ['postgres', 'better-sqlite3']) {
			const indexes = await migrationUniqueIndexes(type);
			expect({ type, names: declared.map((index) => index.name).sort() }).toEqual({
				type,
				names: [...indexes.keys()].sort()
			});
			for (const index of declared) {
				const columns = indexes.get(String(index.name));
				const synchronized = index.synchronize;
				expect({ type, name: index.name, columns, synchronized }).toEqual({
					type,
					name: index.name,
					columns: index.columns,
					synchronized: true
				});
			}
		}
	});

	it('leaves to the migration each table MySQL gives a key column the entity does not map', async () => {
		const tables = await migrationTableColumns('mysql');
		const onMySql = await loadEntitiesOnMySql();
		const keyColumns = new Set<string>();

		for (const name of entityNames()) {
			const entity = onMySql[name as keyof LoadedEntities] as EntityClass;
			const unmapped = unmappedColumns(entity, tables);
			unmapped.forEach((column) => keyColumns.add(column));
			const leftToMigration = unmapped.length === 0 || !isSynchronized(entity);
			expect({ name, unmapped, leftToMigration }).toEqual({ name, unmapped, leftToMigration: true });
		}
		expect([...keyColumns].sort()).toEqual([
			'allChannelsKey',
			'deletedKey',
			'isActiveKey',
			'isDefaultKey',
			'isPrimaryKey',
			'openDraftKey'
		]);
	});

	it('synchronizes each table on PostgreSQL and SQLite, whose migration creates only the columns the entity maps', async () => {
		const entityTables = expected.map(([, entity]) => String(typeOrmTable(entity)));

		for (const type of ['postgres', 'better-sqlite3']) {
			const tables = await migrationTableColumns(type);
			expect({ type, tables: [...tables.keys()].sort() }).toEqual({ type, tables: [...entityTables].sort() });
			for (const [name, entity] of expected) {
				const unmapped = unmappedColumns(entity, tables);
				const synchronized = isSynchronized(entity);
				expect({ type, name, unmapped, synchronized }).toEqual({
					type,
					name,
					unmapped: [],
					synchronized: true
				});
			}
		}
	});

	it('registers every entity with the plugin', () => {
		const plugin = readFileSync(join(__dirname, 'catalog.plugin.ts'), 'utf8');
		const registered = /entities:\s*\[([^\]]*)\]/.exec(plugin)?.[1] ?? '';
		const names = registered.split(',').map((name) => name.trim());

		for (const [name] of expected) {
			expect({ name, registered: names.includes(name) }).toEqual({ name, registered: true });
		}
	});
});
