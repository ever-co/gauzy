import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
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

/** The feature code the catalogue controllers start reading with this release. */
export const CATALOG_FEATURE_CODE = 'FEATURE_CATALOG';

/** The tables behind the nine catalogue controllers: a row in any of them means the tenant uses the catalogue. */
export const CATALOG_DATA_TABLES: readonly string[] = [
	'collection',
	'collection_channel',
	'collection_product',
	'collection_variant',
	'product_channel',
	'product_variant_channel',
	'product_relation',
	'product_variant_media',
	'tag_product_variant'
];

/**
 * Switches `FEATURE_CATALOG` on for every tenant that holds catalogue rows, before the catalogue routes read it.
 *
 * No route read the code until now, so a tenant whose toggle is off, or who has no toggle row (the guard answers
 * off for a missing row), still used every catalogue route. For each tenant with a row in one of the catalogue
 * tables, soft-deleted rows included, this gives the tenant a live tenant-wide toggle row and switches on every
 * live `FEATURE_CATALOG` row it has, organization rows included, so every organization keeps the routes it has
 * today. A tenant without catalogue rows keeps the toggles it has.
 *
 * `FEATURE_CATALOG` is on by default, yet a tenant with no tenant-wide row is answered from the deployment
 * configuration, which does not name the code, so the guard would refuse it. Every live tenant without a live
 * tenant-wide row therefore gets one, on, which is what a tenant created today is given. A row that exists and is
 * off, on a tenant without catalogue rows, stays off. Running it again changes nothing.
 */
export class EnableCatalogForActiveTenants1791000022140 implements MigrationInterface {
	name = 'EnableCatalogForActiveTenants1791000022140';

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
	 * Forward only: switching the code off again would refuse these tenants the routes they use, and the rows
	 * written here cannot be told apart from an administrator's own toggle.
	 */
	public async down(): Promise<void> {
		console.log(chalk.yellow(this.name + ' has nothing to revert'));
	}

	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.enableCatalog(queryRunner, POSTGRES_SQL);
	}

	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await withMysqlNamedLock(queryRunner, () => this.enableCatalog(queryRunner, MYSQL_SQL));
	}

	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.enableCatalog(queryRunner, SQLITE_SQL);
	}

	private async enableCatalog(queryRunner: QueryRunner, sql: IMigrationSql): Promise<void> {
		const featureId = await findCatalogFeatureId(queryRunner, sql);
		if (!featureId) {
			console.log(chalk.yellow(`${this.name}: no ${CATALOG_FEATURE_CODE} row, nothing to switch on`));
			return;
		}

		const tenantIds = await findTenantsHoldingCatalogRows(queryRunner, sql);
		for (const tenantId of tenantIds) {
			await enableCatalogForTenant(queryRunner, sql, featureId, tenantId);
		}

		const untoggledTenantIds = await findLiveTenantsWithoutTenantWideToggle(queryRunner, sql, featureId);
		for (const tenantId of untoggledTenantIds) {
			await insertTenantWideToggle(queryRunner, sql, { featureId, tenantId, state: sql.enabled });
		}
	}
}

/** The id of the `FEATURE_CATALOG` catalogue row, or null when the installation has none. */
async function findCatalogFeatureId(queryRunner: QueryRunner, sql: IMigrationSql): Promise<string | null> {
	const featureTablesExist = await hasFeatureTables(queryRunner);
	if (!featureTablesExist) {
		return null;
	}

	const { quote, parameter } = sql;
	const rows: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${quote('id')} FROM ${quote('feature')} WHERE ${quote('code')} = ${parameter(1)}`,
		[CATALOG_FEATURE_CODE]
	);

	return rows[0]?.id ?? null;
}

/** Every tenant with at least one row in a catalogue table. */
async function findTenantsHoldingCatalogRows(queryRunner: QueryRunner, sql: IMigrationSql): Promise<string[]> {
	const { quote } = sql;
	const tenantId = `${quote('tenant')}.${quote('id')}`;
	const holdsRows = CATALOG_DATA_TABLES.map(
		(table) => `EXISTS (SELECT 1 FROM ${quote(table)} WHERE ${quote(table)}.${quote('tenantId')} = ${tenantId})`
	).join(' OR ');
	const rows: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${tenantId} FROM ${quote('tenant')} WHERE ${holdsRows}`
	);

	return rows.map((row) => row.id);
}

/** Gives the tenant a live tenant-wide row when it has none, then switches on every live row it has. */
async function enableCatalogForTenant(
	queryRunner: QueryRunner,
	sql: IMigrationSql,
	featureId: string,
	tenantId: string
): Promise<void> {
	const { quote, parameter, enabled } = sql;
	const toggles = quote('feature_organization');
	const ofTenant = `${quote('featureId')} = ${parameter(1)} AND ${quote('tenantId')} = ${parameter(2)}`;
	const isLive = `${quote('deletedAt')} IS NULL`;

	const tenantWideRows: unknown[] = await queryRunner.query(
		`SELECT ${quote('id')} FROM ${toggles} WHERE ${ofTenant} AND ${quote('organizationId')} IS NULL AND ${isLive}`,
		[featureId, tenantId]
	);

	if (tenantWideRows.length === 0) {
		await insertTenantWideToggle(queryRunner, sql, { featureId, tenantId, state: enabled });
	}

	await queryRunner.query(
		`UPDATE ${toggles} SET ${quote('isEnabled')} = ${enabled} WHERE ${ofTenant} AND ${isLive} AND ${quote('isEnabled')} <> ${enabled}`,
		[featureId, tenantId]
	);
}
