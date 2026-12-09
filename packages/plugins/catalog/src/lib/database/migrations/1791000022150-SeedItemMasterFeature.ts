import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { randomUUID } from 'node:crypto';
import { lockMigrations, migrationDialect } from '@gauzy/core';
import {
	CATALOG_MIGRATION_LOCK,
	findLiveTenantsWithoutTenantWideToggle,
	hasFeatureTables,
	IMigrationSql,
	insertTenantWideToggle,
	MYSQL_SQL,
	POSTGRES_SQL,
	SQLITE_SQL,
	withMysqlNamedLock
} from '../migration-support';

/** The `FEATURE_ITEM_MASTER` catalogue row, as the fresh-install seed writes it. */
export const ITEM_MASTER_FEATURE_ROW = {
	name: 'Item master',
	code: 'FEATURE_ITEM_MASTER',
	description: 'Item kinds, brands, inherited defaults, barcodes, attributes and bundles.',
	image: null,
	link: 'settings/features',
	status: 'info',
	icon: 'grid-outline'
} as const;

/** The columns of the row, in the order they are written. */
const FEATURE_COLUMNS = ['id', 'name', 'code', 'description', 'image', 'link', 'status', 'icon'];

/**
 * Gives an existing installation the `FEATURE_ITEM_MASTER` catalogue row.
 *
 * The core feature seed wrote its catalogue rows before this code existed and does not run again, so only a fresh
 * installation would have the row, and Settings → Features would show nothing to switch on. The row is inserted
 * only when the code is absent. Settings → Features shows a feature without a toggle row as on while the guard
 * reads it as off, so every live tenant without a live tenant-wide toggle also gets one, switched off, which is
 * what a tenant created today is given; a toggle a tenant already has is left as it is. Running it again changes
 * nothing.
 */
export class SeedItemMasterFeature1791000022150 implements MigrationInterface {
	name = 'SeedItemMasterFeature1791000022150';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		await lockMigrations(queryRunner, CATALOG_MIGRATION_LOCK);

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

	/**
	 * Forward only: on a fresh installation the core seed writes the row and this migration writes nothing, and the
	 * rows it writes elsewhere cannot be told apart from the core seed's or from toggles an administrator set later.
	 */
	public async down(): Promise<void> {
		console.log(chalk.yellow(this.name + ' has nothing to revert'));
	}

	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await seedItemMaster(queryRunner, POSTGRES_SQL);
	}

	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await withMysqlNamedLock(queryRunner, () => seedItemMaster(queryRunner, MYSQL_SQL));
	}

	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await seedItemMaster(queryRunner, SQLITE_SQL);
	}
}

/** Writes the catalogue row when the code is absent, then a switched-off tenant toggle where a tenant has none. */
async function seedItemMaster(queryRunner: QueryRunner, sql: IMigrationSql): Promise<void> {
	const featureTablesExist = await hasFeatureTables(queryRunner);
	if (!featureTablesExist) {
		return;
	}

	let featureId = await findItemMasterFeatureId(queryRunner, sql);
	if (!featureId) {
		featureId = await insertItemMasterRow(queryRunner, sql);
	}

	const untoggledTenantIds = await findLiveTenantsWithoutTenantWideToggle(queryRunner, sql, featureId);
	for (const tenantId of untoggledTenantIds) {
		await insertTenantWideToggle(queryRunner, sql, { featureId, tenantId, state: sql.disabled });
	}
}

/** The id of the `FEATURE_ITEM_MASTER` catalogue row, or null when the installation has none. */
async function findItemMasterFeatureId(queryRunner: QueryRunner, sql: IMigrationSql): Promise<string | null> {
	const { quote, parameter } = sql;
	const rows: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${quote('id')} FROM ${quote('feature')} WHERE ${quote('code')} = ${parameter(1)}`,
		[ITEM_MASTER_FEATURE_ROW.code]
	);

	return rows[0]?.id ?? null;
}

/** Writes the catalogue row and answers its id. */
async function insertItemMasterRow(queryRunner: QueryRunner, sql: IMigrationSql): Promise<string> {
	const { quote, parameter } = sql;
	const columns = FEATURE_COLUMNS.map(quote).join(', ');
	const values = FEATURE_COLUMNS.map((_column, index) => parameter(index + 1)).join(', ');
	const { name, code, description, image, link, status, icon } = ITEM_MASTER_FEATURE_ROW;
	const id = randomUUID();

	await queryRunner.query(`INSERT INTO ${quote('feature')} (${columns}) VALUES (${values})`, [
		id,
		name,
		code,
		description,
		image,
		link,
		status,
		icon
	]);

	return id;
}
