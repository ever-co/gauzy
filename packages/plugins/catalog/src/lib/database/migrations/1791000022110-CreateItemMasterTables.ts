import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	MigrationDialect,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	addForeignKeyIfMissing,
	createIndexIfMissing,
	dropTableIfExists,
	lockMigrations,
	migrationDialect,
	quoteIdentifierFor,
	sqliteForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '@gauzy/core';

/**
 * A unique rule held among the rows that are not deleted. `flag` narrows it to the rows whose boolean is set (one
 * primary barcode per variant); a row whose `unlessNull` column is null is outside the rule.
 */
interface ILiveUniqueRule {
	readonly name: string;
	readonly columns: readonly string[];
	readonly flag?: string;
	readonly unlessNull?: string;
}

/** A table's keys as the list below states them; `table` adds what every table carries. */
interface IItemMasterTableKeys {
	readonly unique: readonly ILiveUniqueRule[];
	readonly indexes?: readonly MigrationIndexSpec[];
	readonly foreignKeys?: readonly MigrationForeignKeySpec[];
}

interface IItemMasterTable extends IItemMasterTableKeys {
	readonly name: string;
	readonly indexes: readonly MigrationIndexSpec[];
	readonly foreignKeys: readonly MigrationForeignKeySpec[];
}

/** The name part of a reference column, as the platform names its keys: `contactGroupId` is `contact_group`. */
function referenceName(columnName: string): string {
	const withoutId = columnName.replace(/Id$/, '');
	return withoutId.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function references(
	tableName: string,
	columnName: string,
	target: string,
	onDelete: MigrationForeignKeySpec['onDelete']
): MigrationForeignKeySpec {
	return { name: `FK_${tableName}_${referenceName(columnName)}`, column: columnName, references: target, onDelete };
}

function indexOn(tableName: string, columnName: string): MigrationIndexSpec {
	return { name: `IDX_${tableName}_${referenceName(columnName)}`, columns: [columnName] };
}

/**
 * A table's base indexes, an index on each column it references, and its own; its tenant and organization foreign
 * keys before its own.
 */
function table(name: string, keys: IItemMasterTableKeys): IItemMasterTable {
	const foreignKeys = keys.foreignKeys ?? [];
	const referenceIndexes = foreignKeys.map((foreignKey) => indexOn(name, foreignKey.column));
	return {
		...keys,
		name,
		indexes: [...tenantOrganizationBaseIndexes(name), ...referenceIndexes, ...(keys.indexes ?? [])],
		foreignKeys: [...tenantOrganizationForeignKeys(name), ...foreignKeys]
	};
}

/*
 * The unique rules below that name the organization read a column `TenantOrganizationBaseEntity` leaves nullable:
 * the catalogue writes these rows for the organization of the request only, so a row without one is never written.
 * null-exempt: organizationId
 */
const ITEM_MASTER_TABLES: readonly IItemMasterTable[] = [
	table('brand', {
		unique: [{ name: 'UQ_brand_org_code', columns: ['organizationId', 'code'] }],
		foreignKeys: [references('brand', 'logoId', 'image_asset', 'SET NULL')]
	}),
	table('brand_translation', {
		unique: [{ name: 'UQ_brand_translation_language', columns: ['referenceId', 'languageCode'] }],
		foreignKeys: [references('brand_translation', 'referenceId', 'brand', 'CASCADE')]
	}),
	table('manufacturer', {
		unique: [{ name: 'UQ_manufacturer_org_short_name', columns: ['organizationId', 'shortName'] }],
		foreignKeys: [references('manufacturer', 'logoId', 'image_asset', 'SET NULL')]
	}),
	table('item_manufacturer_part', {
		unique: [
			{ name: 'UQ_item_manufacturer_part_number', columns: ['organizationId', 'manufacturerId', 'partNumber'] },
			{ name: 'UQ_item_manufacturer_part_default', columns: ['variantId'], flag: 'isDefault' }
		],
		foreignKeys: [
			references('item_manufacturer_part', 'variantId', 'product_variant', 'CASCADE'),
			references('item_manufacturer_part', 'manufacturerId', 'manufacturer', 'RESTRICT')
		]
	}),
	table('item_barcode', {
		unique: [
			{ name: 'UQ_item_barcode_org_code', columns: ['organizationId', 'code'] },
			{ name: 'UQ_item_barcode_primary', columns: ['variantId'], flag: 'isPrimary' }
		],
		foreignKeys: [
			references('item_barcode', 'variantId', 'product_variant', 'CASCADE'),
			references('item_barcode', 'unitId', 'unit', 'SET NULL')
		]
	}),
	table('item_attribute', {
		unique: [{ name: 'UQ_item_attribute_org_code', columns: ['organizationId', 'code'] }]
	}),
	table('item_attribute_translation', {
		unique: [{ name: 'UQ_item_attribute_translation_language', columns: ['referenceId', 'languageCode'] }],
		foreignKeys: [references('item_attribute_translation', 'referenceId', 'item_attribute', 'CASCADE')]
	}),
	table('item_attribute_value', {
		unique: [
			{ name: 'UQ_item_attribute_value_value', columns: ['attributeId', 'value'] },
			{
				name: 'UQ_item_attribute_value_abbreviation',
				columns: ['attributeId', 'abbreviation'],
				unlessNull: 'abbreviation'
			}
		],
		foreignKeys: [references('item_attribute_value', 'attributeId', 'item_attribute', 'CASCADE')]
	}),
	table('item_attribute_value_translation', {
		unique: [{ name: 'UQ_item_attribute_value_translation_language', columns: ['referenceId', 'languageCode'] }],
		foreignKeys: [references('item_attribute_value_translation', 'referenceId', 'item_attribute_value', 'CASCADE')]
	}),
	table('item_variant_attribute', {
		unique: [{ name: 'UQ_item_variant_attribute', columns: ['variantId', 'attributeId'] }],
		foreignKeys: [
			references('item_variant_attribute', 'variantId', 'product_variant', 'CASCADE'),
			references('item_variant_attribute', 'attributeId', 'item_attribute', 'RESTRICT')
		]
	}),
	table('item_customer_code', {
		unique: [{ name: 'UQ_item_customer_code_owner_code', columns: ['organizationId', 'ownerKey', 'code'] }],
		indexes: [{ name: 'IDX_item_customer_code_org_code', columns: ['organizationId', 'code'] }],
		foreignKeys: [
			references('item_customer_code', 'productId', 'product', 'CASCADE'),
			references('item_customer_code', 'variantId', 'product_variant', 'CASCADE'),
			references('item_customer_code', 'contactId', 'organization_contact', 'CASCADE'),
			references('item_customer_code', 'contactGroupId', 'contact_group', 'CASCADE')
		]
	}),
	table('item_code_alias', {
		unique: [{ name: 'UQ_item_code_alias_product_code', columns: ['organizationId', 'productId', 'code'] }],
		indexes: [{ name: 'IDX_item_code_alias_org_code', columns: ['organizationId', 'code'] }],
		foreignKeys: [references('item_code_alias', 'productId', 'product', 'CASCADE')]
	}),
	table('item_bundle', {
		unique: [{ name: 'UQ_item_bundle_active', columns: ['productId', 'kind'], flag: 'isActive' }],
		foreignKeys: [references('item_bundle', 'productId', 'product', 'CASCADE')]
	}),
	table('item_bundle_component', {
		unique: [],
		foreignKeys: [
			references('item_bundle_component', 'bundleId', 'item_bundle', 'CASCADE'),
			references('item_bundle_component', 'variantId', 'product_variant', 'RESTRICT'),
			references('item_bundle_component', 'unitId', 'unit', 'SET NULL')
		]
	}),
	table('item_default', {
		unique: [{ name: 'UQ_item_default_owner_field', columns: ['organizationId', 'ownerType', 'ownerId', 'field'] }]
	})
];

const LOCK_KEY = 'gauzy-catalog:migrations';

/** The predicate of a live unique rule on PostgreSQL and SQLite, which both read `true` as a boolean. */
function liveRulePredicate(rule: ILiveUniqueRule): string {
	const quote = (name: string) => quoteIdentifierFor('postgres', name);
	const parts: string[] = [];
	if (rule.flag) {
		parts.push(`${quote(rule.flag)} = true`);
	}
	parts.push(`${quote('deletedAt')} IS NULL`);
	if (rule.unlessNull) {
		parts.push(`${quote(rule.unlessNull)} IS NOT NULL`);
	}
	return parts.join(' AND ');
}

/**
 * MySQL has no partial index. A live rule there adds `deletedKey` (`'0'` on a live row, the row's id once deleted);
 * a flagged rule adds the flag's stored key instead (1 on a live row whose flag is set, null otherwise, so no other
 * row collides). A null `unlessNull` column exempts the row on MySQL by itself.
 */
function uniqueIndexSpec(dialect: MigrationDialect, rule: ILiveUniqueRule): MigrationIndexSpec {
	if (dialect === 'mysql') {
		return { name: rule.name, columns: [...rule.columns, mysqlLiveKey(rule)], unique: true };
	}
	const predicate = liveRulePredicate(rule);
	return { name: rule.name, columns: rule.columns, unique: true, where: { postgres: predicate, sqlite: predicate } };
}

function mysqlLiveKey(rule: ILiveUniqueRule): string {
	if (rule.flag) {
		return `${rule.flag}Key`;
	}
	return 'deletedKey';
}

/** SQLite takes foreign keys in `CREATE TABLE` only: the table's own, from the list above. */
function sqliteForeignKeysOf(tableName: string): string {
	const definition = ITEM_MASTER_TABLES.find((entry) => entry.name === tableName);
	return sqliteForeignKeys(definition?.foreignKeys ?? []);
}

function postgresTables(): Readonly<Record<string, string>> {
	const base = tenantOrganizationBaseColumns('postgres');
	return {
		brand: `CREATE TABLE IF NOT EXISTS "brand" (${base}, "code" character varying(64) NOT NULL, "name" character varying(255) NOT NULL, "description" text, "website" character varying(512), "logoId" uuid, CONSTRAINT "PK_brand_id" PRIMARY KEY ("id"))`,
		brand_translation: `CREATE TABLE IF NOT EXISTS "brand_translation" (${base}, "referenceId" uuid NOT NULL, "languageCode" character varying(8) NOT NULL, "name" character varying(255) NOT NULL, "description" text, CONSTRAINT "PK_brand_translation_id" PRIMARY KEY ("id"))`,
		manufacturer: `CREATE TABLE IF NOT EXISTS "manufacturer" (${base}, "shortName" character varying(64) NOT NULL, "fullName" character varying(255), "website" character varying(512), "countryCode" character varying(2), "logoId" uuid, CONSTRAINT "PK_manufacturer_id" PRIMARY KEY ("id"))`,
		item_manufacturer_part: `CREATE TABLE IF NOT EXISTS "item_manufacturer_part" (${base}, "variantId" uuid NOT NULL, "manufacturerId" uuid NOT NULL, "partNumber" character varying(128) NOT NULL, "isDefault" boolean NOT NULL DEFAULT false, CONSTRAINT "PK_item_manufacturer_part_id" PRIMARY KEY ("id"))`,
		item_barcode: `CREATE TABLE IF NOT EXISTS "item_barcode" (${base}, "variantId" uuid NOT NULL, "code" character varying(64) NOT NULL, "type" character varying(16) NOT NULL, "unitId" uuid, "isPrimary" boolean NOT NULL DEFAULT false, CONSTRAINT "PK_item_barcode_id" PRIMARY KEY ("id"))`,
		item_attribute: `CREATE TABLE IF NOT EXISTS "item_attribute" (${base}, "code" character varying(64) NOT NULL, "name" character varying(255) NOT NULL, "kind" character varying(16) NOT NULL, "rangeMin" numeric(20,6), "rangeMax" numeric(20,6), "rangeStep" numeric(20,6), "position" integer NOT NULL DEFAULT 0, CONSTRAINT "PK_item_attribute_id" PRIMARY KEY ("id"))`,
		item_attribute_translation: `CREATE TABLE IF NOT EXISTS "item_attribute_translation" (${base}, "referenceId" uuid NOT NULL, "languageCode" character varying(8) NOT NULL, "name" character varying(255) NOT NULL, CONSTRAINT "PK_item_attribute_translation_id" PRIMARY KEY ("id"))`,
		item_attribute_value: `CREATE TABLE IF NOT EXISTS "item_attribute_value" (${base}, "attributeId" uuid NOT NULL, "value" character varying(255) NOT NULL, "abbreviation" character varying(32), "position" integer NOT NULL DEFAULT 0, CONSTRAINT "PK_item_attribute_value_id" PRIMARY KEY ("id"))`,
		item_attribute_value_translation: `CREATE TABLE IF NOT EXISTS "item_attribute_value_translation" (${base}, "referenceId" uuid NOT NULL, "languageCode" character varying(8) NOT NULL, "value" character varying(255) NOT NULL, CONSTRAINT "PK_item_attribute_value_translation_id" PRIMARY KEY ("id"))`,
		item_variant_attribute: `CREATE TABLE IF NOT EXISTS "item_variant_attribute" (${base}, "variantId" uuid NOT NULL, "attributeId" uuid NOT NULL, "numericValue" numeric(20,6), "textValue" character varying(255), CONSTRAINT "CHK_item_variant_attribute_one_value" CHECK (("numericValue" IS NOT NULL AND "textValue" IS NULL) OR ("numericValue" IS NULL AND "textValue" IS NOT NULL)), CONSTRAINT "PK_item_variant_attribute_id" PRIMARY KEY ("id"))`,
		item_customer_code: `CREATE TABLE IF NOT EXISTS "item_customer_code" (${base}, "productId" uuid NOT NULL, "variantId" uuid, "contactId" uuid, "contactGroupId" uuid, "ownerKey" character varying(48) NOT NULL, "code" character varying(128) NOT NULL, "description" character varying(512), CONSTRAINT "CHK_item_customer_code_one_owner" CHECK (("contactId" IS NOT NULL AND "contactGroupId" IS NULL) OR ("contactId" IS NULL AND "contactGroupId" IS NOT NULL)), CONSTRAINT "PK_item_customer_code_id" PRIMARY KEY ("id"))`,
		item_code_alias: `CREATE TABLE IF NOT EXISTS "item_code_alias" (${base}, "productId" uuid NOT NULL, "code" character varying(128) NOT NULL, "retiredAt" TIMESTAMP, CONSTRAINT "PK_item_code_alias_id" PRIMARY KEY ("id"))`,
		item_bundle: `CREATE TABLE IF NOT EXISTS "item_bundle" (${base}, "productId" uuid NOT NULL, "kind" character varying(8) NOT NULL, "name" character varying(120) NOT NULL, "version" integer NOT NULL DEFAULT 1, CONSTRAINT "PK_item_bundle_id" PRIMARY KEY ("id"))`,
		item_bundle_component: `CREATE TABLE IF NOT EXISTS "item_bundle_component" (${base}, "bundleId" uuid NOT NULL, "variantId" uuid NOT NULL, "quantity" numeric(20,6) NOT NULL, "unitId" uuid, "priceShare" numeric(9,6), "description" character varying(255), "position" integer NOT NULL DEFAULT 0, CONSTRAINT "CHK_item_bundle_component_positive_quantity" CHECK ("quantity" > 0), CONSTRAINT "PK_item_bundle_component_id" PRIMARY KEY ("id"))`,
		item_default: `CREATE TABLE IF NOT EXISTS "item_default" (${base}, "ownerType" character varying(16) NOT NULL, "ownerId" uuid NOT NULL, "field" character varying(64) NOT NULL, "value" character varying(255) NOT NULL, CONSTRAINT "PK_item_default_id" PRIMARY KEY ("id"))`
	};
}

function mysqlTables(): Readonly<Record<string, string>> {
	const base = tenantOrganizationBaseColumns('mysql');
	const deletedKey = "`deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED";
	return {
		brand: `CREATE TABLE IF NOT EXISTS \`brand\` (${base}, \`code\` varchar(64) NOT NULL, \`name\` varchar(255) NOT NULL, \`description\` text NULL, \`website\` varchar(512) NULL, \`logoId\` varchar(36) NULL, ${deletedKey}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		brand_translation: `CREATE TABLE IF NOT EXISTS \`brand_translation\` (${base}, \`referenceId\` varchar(36) NOT NULL, \`languageCode\` varchar(8) NOT NULL, \`name\` varchar(255) NOT NULL, \`description\` text NULL, ${deletedKey}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		manufacturer: `CREATE TABLE IF NOT EXISTS \`manufacturer\` (${base}, \`shortName\` varchar(64) NOT NULL, \`fullName\` varchar(255) NULL, \`website\` varchar(512) NULL, \`countryCode\` varchar(2) NULL, \`logoId\` varchar(36) NULL, ${deletedKey}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		item_manufacturer_part: `CREATE TABLE IF NOT EXISTS \`item_manufacturer_part\` (${base}, \`variantId\` varchar(36) NOT NULL, \`manufacturerId\` varchar(36) NOT NULL, \`partNumber\` varchar(128) NOT NULL, \`isDefault\` tinyint NOT NULL DEFAULT 0, ${deletedKey}, \`isDefaultKey\` tinyint GENERATED ALWAYS AS (IF(\`isDefault\` = 1 AND \`deletedAt\` IS NULL, 1, NULL)) STORED, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		item_barcode: `CREATE TABLE IF NOT EXISTS \`item_barcode\` (${base}, \`variantId\` varchar(36) NOT NULL, \`code\` varchar(64) NOT NULL, \`type\` varchar(16) NOT NULL, \`unitId\` varchar(36) NULL, \`isPrimary\` tinyint NOT NULL DEFAULT 0, ${deletedKey}, \`isPrimaryKey\` tinyint GENERATED ALWAYS AS (IF(\`isPrimary\` = 1 AND \`deletedAt\` IS NULL, 1, NULL)) STORED, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		item_attribute: `CREATE TABLE IF NOT EXISTS \`item_attribute\` (${base}, \`code\` varchar(64) NOT NULL, \`name\` varchar(255) NOT NULL, \`kind\` varchar(16) NOT NULL, \`rangeMin\` decimal(20,6) NULL, \`rangeMax\` decimal(20,6) NULL, \`rangeStep\` decimal(20,6) NULL, \`position\` int NOT NULL DEFAULT 0, ${deletedKey}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		item_attribute_translation: `CREATE TABLE IF NOT EXISTS \`item_attribute_translation\` (${base}, \`referenceId\` varchar(36) NOT NULL, \`languageCode\` varchar(8) NOT NULL, \`name\` varchar(255) NOT NULL, ${deletedKey}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		item_attribute_value: `CREATE TABLE IF NOT EXISTS \`item_attribute_value\` (${base}, \`attributeId\` varchar(36) NOT NULL, \`value\` varchar(255) NOT NULL, \`abbreviation\` varchar(32) NULL, \`position\` int NOT NULL DEFAULT 0, ${deletedKey}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		item_attribute_value_translation: `CREATE TABLE IF NOT EXISTS \`item_attribute_value_translation\` (${base}, \`referenceId\` varchar(36) NOT NULL, \`languageCode\` varchar(8) NOT NULL, \`value\` varchar(255) NOT NULL, ${deletedKey}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		item_variant_attribute: `CREATE TABLE IF NOT EXISTS \`item_variant_attribute\` (${base}, \`variantId\` varchar(36) NOT NULL, \`attributeId\` varchar(36) NOT NULL, \`numericValue\` decimal(20,6) NULL, \`textValue\` varchar(255) NULL, ${deletedKey}, CONSTRAINT \`CHK_item_variant_attribute_one_value\` CHECK ((\`numericValue\` IS NOT NULL AND \`textValue\` IS NULL) OR (\`numericValue\` IS NULL AND \`textValue\` IS NOT NULL)), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		item_customer_code: `CREATE TABLE IF NOT EXISTS \`item_customer_code\` (${base}, \`productId\` varchar(36) NOT NULL, \`variantId\` varchar(36) NULL, \`contactId\` varchar(36) NULL, \`contactGroupId\` varchar(36) NULL, \`ownerKey\` varchar(48) NOT NULL, \`code\` varchar(128) NOT NULL, \`description\` varchar(512) NULL, ${deletedKey}, CONSTRAINT \`CHK_item_customer_code_one_owner\` CHECK ((\`contactId\` IS NOT NULL AND \`contactGroupId\` IS NULL) OR (\`contactId\` IS NULL AND \`contactGroupId\` IS NOT NULL)), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		item_code_alias: `CREATE TABLE IF NOT EXISTS \`item_code_alias\` (${base}, \`productId\` varchar(36) NOT NULL, \`code\` varchar(128) NOT NULL, \`retiredAt\` datetime NULL, ${deletedKey}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		item_bundle: `CREATE TABLE IF NOT EXISTS \`item_bundle\` (${base}, \`productId\` varchar(36) NOT NULL, \`kind\` varchar(8) NOT NULL, \`name\` varchar(120) NOT NULL, \`version\` int NOT NULL DEFAULT 1, ${deletedKey}, \`isActiveKey\` tinyint GENERATED ALWAYS AS (IF(\`isActive\` = 1 AND \`deletedAt\` IS NULL, 1, NULL)) STORED, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		item_bundle_component: `CREATE TABLE IF NOT EXISTS \`item_bundle_component\` (${base}, \`bundleId\` varchar(36) NOT NULL, \`variantId\` varchar(36) NOT NULL, \`quantity\` decimal(20,6) NOT NULL, \`unitId\` varchar(36) NULL, \`priceShare\` decimal(9,6) NULL, \`description\` varchar(255) NULL, \`position\` int NOT NULL DEFAULT 0, ${deletedKey}, CONSTRAINT \`CHK_item_bundle_component_positive_quantity\` CHECK (\`quantity\` > 0), PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		item_default: `CREATE TABLE IF NOT EXISTS \`item_default\` (${base}, \`ownerType\` varchar(16) NOT NULL, \`ownerId\` varchar(36) NOT NULL, \`field\` varchar(64) NOT NULL, \`value\` varchar(255) NOT NULL, ${deletedKey}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`
	};
}

function sqliteTables(): Readonly<Record<string, string>> {
	const base = tenantOrganizationBaseColumns('sqlite');
	return {
		brand: `CREATE TABLE IF NOT EXISTS "brand" (${base}, "code" varchar(64) NOT NULL, "name" varchar(255) NOT NULL, "description" text, "website" varchar(512), "logoId" varchar, ${sqliteForeignKeysOf('brand')})`,
		brand_translation: `CREATE TABLE IF NOT EXISTS "brand_translation" (${base}, "referenceId" varchar NOT NULL, "languageCode" varchar(8) NOT NULL, "name" varchar(255) NOT NULL, "description" text, ${sqliteForeignKeysOf('brand_translation')})`,
		manufacturer: `CREATE TABLE IF NOT EXISTS "manufacturer" (${base}, "shortName" varchar(64) NOT NULL, "fullName" varchar(255), "website" varchar(512), "countryCode" varchar(2), "logoId" varchar, ${sqliteForeignKeysOf('manufacturer')})`,
		item_manufacturer_part: `CREATE TABLE IF NOT EXISTS "item_manufacturer_part" (${base}, "variantId" varchar NOT NULL, "manufacturerId" varchar NOT NULL, "partNumber" varchar(128) NOT NULL, "isDefault" boolean NOT NULL DEFAULT (0), ${sqliteForeignKeysOf('item_manufacturer_part')})`,
		item_barcode: `CREATE TABLE IF NOT EXISTS "item_barcode" (${base}, "variantId" varchar NOT NULL, "code" varchar(64) NOT NULL, "type" varchar(16) NOT NULL, "unitId" varchar, "isPrimary" boolean NOT NULL DEFAULT (0), ${sqliteForeignKeysOf('item_barcode')})`,
		item_attribute: `CREATE TABLE IF NOT EXISTS "item_attribute" (${base}, "code" varchar(64) NOT NULL, "name" varchar(255) NOT NULL, "kind" varchar(16) NOT NULL, "rangeMin" numeric(20,6), "rangeMax" numeric(20,6), "rangeStep" numeric(20,6), "position" integer NOT NULL DEFAULT (0), ${sqliteForeignKeysOf('item_attribute')})`,
		item_attribute_translation: `CREATE TABLE IF NOT EXISTS "item_attribute_translation" (${base}, "referenceId" varchar NOT NULL, "languageCode" varchar(8) NOT NULL, "name" varchar(255) NOT NULL, ${sqliteForeignKeysOf('item_attribute_translation')})`,
		item_attribute_value: `CREATE TABLE IF NOT EXISTS "item_attribute_value" (${base}, "attributeId" varchar NOT NULL, "value" varchar(255) NOT NULL, "abbreviation" varchar(32), "position" integer NOT NULL DEFAULT (0), ${sqliteForeignKeysOf('item_attribute_value')})`,
		item_attribute_value_translation: `CREATE TABLE IF NOT EXISTS "item_attribute_value_translation" (${base}, "referenceId" varchar NOT NULL, "languageCode" varchar(8) NOT NULL, "value" varchar(255) NOT NULL, ${sqliteForeignKeysOf('item_attribute_value_translation')})`,
		item_variant_attribute: `CREATE TABLE IF NOT EXISTS "item_variant_attribute" (${base}, "variantId" varchar NOT NULL, "attributeId" varchar NOT NULL, "numericValue" numeric(20,6), "textValue" varchar(255), CONSTRAINT "CHK_item_variant_attribute_one_value" CHECK (("numericValue" IS NOT NULL AND "textValue" IS NULL) OR ("numericValue" IS NULL AND "textValue" IS NOT NULL)), ${sqliteForeignKeysOf('item_variant_attribute')})`,
		item_customer_code: `CREATE TABLE IF NOT EXISTS "item_customer_code" (${base}, "productId" varchar NOT NULL, "variantId" varchar, "contactId" varchar, "contactGroupId" varchar, "ownerKey" varchar(48) NOT NULL, "code" varchar(128) NOT NULL, "description" varchar(512), CONSTRAINT "CHK_item_customer_code_one_owner" CHECK (("contactId" IS NOT NULL AND "contactGroupId" IS NULL) OR ("contactId" IS NULL AND "contactGroupId" IS NOT NULL)), ${sqliteForeignKeysOf('item_customer_code')})`,
		item_code_alias: `CREATE TABLE IF NOT EXISTS "item_code_alias" (${base}, "productId" varchar NOT NULL, "code" varchar(128) NOT NULL, "retiredAt" datetime, ${sqliteForeignKeysOf('item_code_alias')})`,
		item_bundle: `CREATE TABLE IF NOT EXISTS "item_bundle" (${base}, "productId" varchar NOT NULL, "kind" varchar(8) NOT NULL, "name" varchar(120) NOT NULL, "version" integer NOT NULL DEFAULT (1), ${sqliteForeignKeysOf('item_bundle')})`,
		item_bundle_component: `CREATE TABLE IF NOT EXISTS "item_bundle_component" (${base}, "bundleId" varchar NOT NULL, "variantId" varchar NOT NULL, "quantity" numeric(20,6) NOT NULL, "unitId" varchar, "priceShare" numeric(9,6), "description" varchar(255), "position" integer NOT NULL DEFAULT (0), CONSTRAINT "CHK_item_bundle_component_positive_quantity" CHECK (ROUND("quantity", 6) > 0), ${sqliteForeignKeysOf('item_bundle_component')})`,
		item_default: `CREATE TABLE IF NOT EXISTS "item_default" (${base}, "ownerType" varchar(16) NOT NULL, "ownerId" varchar NOT NULL, "field" varchar(64) NOT NULL, "value" varchar(255) NOT NULL, ${sqliteForeignKeysOf('item_default')})`
	};
}

/**
 * The catalogue tables of the item master: brands and manufacturers, a variant's barcodes, manufacturer parts and
 * attribute values, attributes with their values, customer codes, old codes, bundle and kit versions with their
 * components, and the defaults of brands and item groups.
 *
 * New tables only: no existing table, column or row is touched, so every existing route answers as before. A
 * reference to a kernel table (variant, item, unit, contact, contact group, image) carries its foreign key here.
 * Every step checks first, so running `up` again issues no DDL; the PostgreSQL run holds the catalogue set's
 * advisory lock. `down` drops the tables, the referencing ones first.
 */
export class CreateItemMasterTables1791000022110 implements MigrationInterface {
	name = 'CreateItemMasterTables1791000022110';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		await lockMigrations(queryRunner, LOCK_KEY);

		switch (migrationDialect(queryRunner)) {
			case 'postgres':
				await this.postgresUpQueryRunner(queryRunner);
				break;
			case 'mysql':
				await this.mysqlUpQueryRunner(queryRunner);
				break;
			case 'sqlite':
				await this.sqliteUpQueryRunner(queryRunner);
				break;
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));
		await lockMigrations(queryRunner, LOCK_KEY);

		for (const definition of [...ITEM_MASTER_TABLES].reverse()) {
			await dropTableIfExists(queryRunner, definition.name);
		}
	}

	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.createTables(queryRunner, 'postgres', postgresTables());
	}

	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.createTables(queryRunner, 'mysql', mysqlTables());
	}

	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.createTables(queryRunner, 'sqlite', sqliteTables());
	}

	private async createTables(
		queryRunner: QueryRunner,
		dialect: MigrationDialect,
		statements: Readonly<Record<string, string>>
	): Promise<void> {
		for (const definition of ITEM_MASTER_TABLES) {
			// `IF NOT EXISTS` as well: the API and the worker may both find the table missing when they start together.
			if (!(await queryRunner.hasTable(definition.name))) {
				await queryRunner.query(statements[definition.name]);
			}
			const uniqueIndexes = definition.unique.map((rule) => uniqueIndexSpec(dialect, rule));
			for (const index of [...definition.indexes, ...uniqueIndexes]) {
				await createIndexIfMissing(queryRunner, definition.name, index);
			}
			for (const foreignKey of definition.foreignKeys) {
				await addForeignKeyIfMissing(queryRunner, definition.name, foreignKey);
			}
		}
	}
}
