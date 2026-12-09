import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	MigrationColumnType,
	MigrationDialect,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	addColumnIfMissing,
	addForeignKeyIfMissing,
	createIndexIfMissing,
	dropTableIfExists,
	hasColumn,
	hasIndex,
	lockMigrations,
	migrationDialect,
	quoteIdentifierFor,
	sqliteForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '../migration-helpers';

/** One column this migration adds to an existing table. */
interface IAddedColumn {
	readonly name: string;
	readonly type: MigrationColumnType;
}

const UUID: MigrationColumnType = { postgres: 'uuid', mysql: 'varchar(36) NULL', sqlite: 'varchar' };
const TIMESTAMP: MigrationColumnType = { postgres: 'TIMESTAMP', mysql: 'datetime NULL', sqlite: 'datetime' };
const INTEGER: MigrationColumnType = { postgres: 'integer', mysql: 'int NULL', sqlite: 'integer' };
const TEXT: MigrationColumnType = { postgres: 'text', mysql: 'text NULL', sqlite: 'text' };
const QUANTITY: MigrationColumnType = numeric(20, 6);
const PERCENT: MigrationColumnType = numeric(9, 6);
const FALSE_FLAG: MigrationColumnType = {
	postgres: 'boolean NOT NULL DEFAULT false',
	mysql: 'tinyint NOT NULL DEFAULT 0',
	sqlite: 'boolean NOT NULL DEFAULT (0)'
};

function numeric(precision: number, scale: number): MigrationColumnType {
	return {
		postgres: `numeric(${precision},${scale})`,
		mysql: `decimal(${precision},${scale}) NULL`,
		sqlite: `numeric(${precision},${scale})`
	};
}

function varchar(length: number): MigrationColumnType {
	return {
		postgres: `character varying(${length})`,
		mysql: `varchar(${length}) NULL`,
		sqlite: `varchar(${length})`
	};
}

function column(name: string, type: MigrationColumnType): IAddedColumn {
	return { name, type };
}

/**
 * The columns each core item table gains. Every one is nullable or defaulted to the value today's rows mean: no row
 * is rewritten and no existing answer changes. References to tables of other sets (`brandId` to the catalog plugin's
 * `brand`, `withholdingCategoryId` to the tax set, `attributeId` and `attributeValueId` to the catalog plugin's
 * attributes) carry no foreign key here: the set that creates the target adds it.
 */
const ADDED_COLUMNS: Readonly<Record<string, readonly IAddedColumn[]>> = {
	product: [
		column('brandId', UUID),
		column('endOfLifeAt', TIMESTAMP),
		column('warrantyDays', INTEGER),
		column('shelfLifeDays', INTEGER),
		column('minOrderQuantity', QUANTITY),
		column('orderMultiple', QUANTITY),
		column('leadTimeDays', INTEGER),
		column('leadTimeBufferDays', INTEGER),
		column('maxDiscountPercent', PERCENT),
		column('overDeliveryAllowancePercent', PERCENT),
		column('overBillingAllowancePercent', PERCENT),
		column('deferredRevenueMonths', INTEGER),
		column('deferredExpenseMonths', INTEGER),
		column('withholdingCategoryId', UUID),
		column('variantBasis', varchar(16)),
		column('hasVariants', FALSE_FLAG),
		column('normalizedName', varchar(255)),
		column('plainSummary', TEXT)
	],
	product_variant_setting: [
		column('isService', FALSE_FLAG),
		column('isFixedAsset', FALSE_FLAG),
		column('isCustomerProvided', FALSE_FLAG),
		column('isSubcontracted', FALSE_FLAG),
		column('usedInManufacturing', FALSE_FLAG),
		column('isDropShip', FALSE_FLAG),
		column('allowsAlternatives', FALSE_FLAG),
		column('isCommissionEligible', FALSE_FLAG),
		column('isBundle', FALSE_FLAG),
		column('isKit', FALSE_FLAG),
		column('priceOnList', FALSE_FLAG)
	],
	product_variant: [column('localFields', TEXT)],
	product_option_group: [column('attributeId', UUID)],
	product_option: [column('attributeValueId', UUID)],
	unit: [column('commonCode', varchar(8))]
};

const LIVE_ROWS = { postgres: '"deletedAt" IS NULL', sqlite: '"deletedAt" IS NULL' };

/** The indexes the item search, the duplicate scan and the brand filter read on `product`. */
const PRODUCT_INDEXES: readonly MigrationIndexSpec[] = [
	{ name: 'IDX_product_org_normalized_name', columns: ['organizationId', 'normalizedName'], where: LIVE_ROWS },
	{ name: 'IDX_product_org_brand', columns: ['organizationId', 'brandId'] }
];

const UNIT_CONVERSION = 'unit_conversion';

/** One live conversion per unit and scope: the scope key folds the two nullable ids into one value. */
const UNIT_CONVERSION_SCOPE_COLUMNS: readonly string[] = ['organizationId', 'scopeKey', 'unitId'];

const UNIT_CONVERSION_INDEXES: readonly MigrationIndexSpec[] = [
	...tenantOrganizationBaseIndexes(UNIT_CONVERSION),
	{ name: 'IDX_unit_conversion_product', columns: ['productId'] },
	{ name: 'IDX_unit_conversion_variant', columns: ['variantId'] },
	{ name: 'IDX_unit_conversion_unit', columns: ['unitId'] }
];

/**
 * Deleting an item, a variant or a unit removes its conversions. Units are only soft-deleted by the API, so a unit
 * row goes away with its organization or tenant, whose own cascade removes the conversions in the same statement;
 * `RESTRICT` there would make that delete depend on the order the cascades run in.
 */
const UNIT_CONVERSION_FOREIGN_KEYS: readonly MigrationForeignKeySpec[] = [
	...tenantOrganizationForeignKeys(UNIT_CONVERSION),
	{ name: 'FK_unit_conversion_product', column: 'productId', references: 'product', onDelete: 'CASCADE' },
	{ name: 'FK_unit_conversion_variant', column: 'variantId', references: 'product_variant', onDelete: 'CASCADE' },
	{ name: 'FK_unit_conversion_unit', column: 'unitId', references: 'unit', onDelete: 'CASCADE' }
];

const UNIT_CONVERSION_COLUMNS: Readonly<Record<MigrationDialect, string>> = {
	postgres: `"productId" uuid, "variantId" uuid, "unitId" uuid NOT NULL, "factor" numeric(24,12) NOT NULL, "isWholeNumber" boolean, "scopeKey" character varying(48) NOT NULL, CONSTRAINT "CHK_unit_conversion_factor_positive" CHECK ("factor" > 0), CONSTRAINT "PK_unit_conversion_id" PRIMARY KEY ("id")`,
	mysql: "`productId` varchar(36) NULL, `variantId` varchar(36) NULL, `unitId` varchar(36) NOT NULL, `factor` decimal(24,12) NOT NULL, `isWholeNumber` tinyint NULL, `scopeKey` varchar(48) NOT NULL, `deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED, CONSTRAINT `CHK_unit_conversion_factor_positive` CHECK (`factor` > 0), PRIMARY KEY (`id`)",
	sqlite: `"productId" varchar, "variantId" varchar, "unitId" varchar NOT NULL, "factor" numeric(24,12) NOT NULL, "isWholeNumber" boolean, "scopeKey" varchar(48) NOT NULL, CONSTRAINT "CHK_unit_conversion_factor_positive" CHECK ("factor" > 0)`
};

/**
 * MySQL has no partial index: its unique index adds `deletedKey`, a stored generated column that is `'0'` on a live
 * row and the row's own id once it is deleted, so only live rows collide, as `WHERE "deletedAt" IS NULL` does on the
 * other two databases.
 */
function unitConversionScopeIndex(dialect: MigrationDialect): MigrationIndexSpec {
	const name = 'UQ_unit_conversion_scope_unit';
	if (dialect === 'mysql') {
		return { name, columns: [...UNIT_CONVERSION_SCOPE_COLUMNS, 'deletedKey'], unique: true };
	}
	return { name, columns: UNIT_CONVERSION_SCOPE_COLUMNS, unique: true, where: LIVE_ROWS };
}

function unitConversionTableDdl(dialect: MigrationDialect): string {
	const table = quoteIdentifierFor(dialect, UNIT_CONVERSION);
	const columns = `${tenantOrganizationBaseColumns(dialect)}, ${UNIT_CONVERSION_COLUMNS[dialect]}`;
	if (dialect === 'sqlite') {
		return `CREATE TABLE IF NOT EXISTS ${table} (${columns}, ${sqliteForeignKeys(UNIT_CONVERSION_FOREIGN_KEYS)})`;
	}
	if (dialect === 'mysql') {
		return `CREATE TABLE IF NOT EXISTS ${table} (${columns}) ENGINE=InnoDB`;
	}
	return `CREATE TABLE IF NOT EXISTS ${table} (${columns})`;
}

const LOCK_KEY = 'gauzy-core:migrations';

/**
 * The item master columns of the core item tables, and the `unit_conversion` table: how many stock units one unit
 * holds for an item, a variant or the whole organization (a case of 12 pieces, a bag of 25 kg).
 *
 * Additive only: new nullable columns, boolean marks defaulted to `false`, two indexes on `product` and a new table.
 * No existing column, index or constraint is touched, so every existing row reads and every existing route answers
 * as before, with the new fields empty. `unit.isActive` is not added: every unit already has it from its base entity.
 *
 * Every step checks first, so running `up` again issues no DDL; the PostgreSQL run holds the core set's advisory
 * lock. `down` drops the table on every database, and the indexes and columns on PostgreSQL and MySQL; SQLite keeps
 * its additive columns, as every additive column of the platform is kept on the embedded database.
 */
export class ExtendItemMasterColumns1791000022900 implements MigrationInterface {
	name = 'ExtendItemMasterColumns1791000022900';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, LOCK_KEY);

		await this.addColumns(queryRunner);
		await this.createIndexes(queryRunner, 'product', PRODUCT_INDEXES);
		await this.createUnitConversionTable(queryRunner, dialect);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));
		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, LOCK_KEY);

		await dropTableIfExists(queryRunner, UNIT_CONVERSION);
		if (dialect === 'sqlite') {
			console.log(chalk.gray(`${this.name}: the embedded database keeps its additive columns.`));
			return;
		}
		await this.dropIndexes(queryRunner, dialect, 'product', PRODUCT_INDEXES);
		await this.dropColumns(queryRunner, dialect);
	}

	private async addColumns(queryRunner: QueryRunner): Promise<void> {
		for (const [table, columns] of Object.entries(ADDED_COLUMNS)) {
			if (!(await queryRunner.hasTable(table))) {
				continue;
			}
			for (const added of columns) {
				await addColumnIfMissing(queryRunner, table, added.name, added.type);
			}
		}
	}

	private async createIndexes(
		queryRunner: QueryRunner,
		table: string,
		indexes: readonly MigrationIndexSpec[]
	): Promise<void> {
		if (!(await queryRunner.hasTable(table))) {
			return;
		}
		for (const index of indexes) {
			await createIndexIfMissing(queryRunner, table, index);
		}
	}

	private async createUnitConversionTable(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
		// `IF NOT EXISTS` as well: the API and the worker may both find the table missing when they start together.
		if (!(await queryRunner.hasTable(UNIT_CONVERSION))) {
			await queryRunner.query(unitConversionTableDdl(dialect));
		}
		await this.createIndexes(queryRunner, UNIT_CONVERSION, [
			...UNIT_CONVERSION_INDEXES,
			unitConversionScopeIndex(dialect)
		]);
		for (const foreignKey of UNIT_CONVERSION_FOREIGN_KEYS) {
			await addForeignKeyIfMissing(queryRunner, UNIT_CONVERSION, foreignKey);
		}
	}

	private async dropIndexes(
		queryRunner: QueryRunner,
		dialect: MigrationDialect,
		table: string,
		indexes: readonly MigrationIndexSpec[]
	): Promise<void> {
		for (const index of indexes) {
			if (!(await hasIndex(queryRunner, table, index.name))) {
				continue;
			}
			await queryRunner.query(dropIndexDdl(dialect, table, index.name));
		}
	}

	private async dropColumns(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
		for (const [table, columns] of Object.entries(ADDED_COLUMNS)) {
			for (const added of columns) {
				if (!(await hasColumn(queryRunner, table, added.name))) {
					continue;
				}
				const tableName = quoteIdentifierFor(dialect, table);
				const columnName = quoteIdentifierFor(dialect, added.name);
				await queryRunner.query(`ALTER TABLE ${tableName} DROP COLUMN ${columnName}`);
			}
		}
	}
}

function dropIndexDdl(dialect: MigrationDialect, table: string, name: string): string {
	const indexName = quoteIdentifierFor(dialect, name);
	if (dialect === 'mysql') {
		return `DROP INDEX ${indexName} ON ${quoteIdentifierFor(dialect, table)}`;
	}
	return `DROP INDEX ${indexName}`;
}
