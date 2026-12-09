import { MigrationInterface, QueryRunner } from 'typeorm';
import { randomUUID } from 'node:crypto';
import * as chalk from 'chalk';
import { lockMigrations, MigrationDialect, migrationDialect } from '@gauzy/core';
import { TaxFeatures } from '../../tax.features';
import { placeholder, quoter, TAX_MIGRATION_LOCK, withTaxMysqlMigrationLock } from '../migration-support';

/** The tables whose rows mean a tenant uses tax today: categories, rates and regimes. */
const TAX_DATA_TABLES: readonly string[] = ['tax_category', 'tax_rate', 'tax_regime'];

/**
 * Switches `FEATURE_TAX` on for every tenant that holds tax categories, rates or regimes.
 *
 * Until now no tax route checked the flag, so a tenant that switched it off kept every route. The guard that
 * follows refuses those routes when the flag is off, so this data step runs first and keeps access for every
 * tenant with tax data: each of its toggle rows for the code, tenant-wide and per organization, is switched on,
 * and a tenant-wide row is added when it has none. Soft-deleted tax rows count, because the recover routes
 * restore them. A tenant without tax data keeps its toggle as it is.
 *
 * A live tenant with no tenant-wide toggle at all also gets an enabled one, tax data or not: the flag is on by
 * default in the catalogue, but a missing row resolves as off, so that tenant would lose routes it answers today
 * only because its row is missing.
 *
 * Idempotent: a second run finds every toggle on and every tenant-wide row present.
 */
export class EnableTaxFeatureForTenantsWithTaxData1791000078100 implements MigrationInterface {
	name = 'EnableTaxFeatureForTenantsWithTaxData1791000078100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		await lockMigrations(queryRunner, TAX_MIGRATION_LOCK);

		switch (migrationDialect(queryRunner)) {
			case 'sqlite':
				await this.sqliteUpQueryRunner(queryRunner);
				break;
			case 'postgres':
				await this.postgresUpQueryRunner(queryRunner);
				break;
			case 'mysql':
				await this.mysqlUpQueryRunner(queryRunner);
				break;
		}
	}

	/** A toggle switched on here cannot be told apart from one an administrator switched on, so nothing is undone. */
	public async down(): Promise<void> {
		return;
	}

	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await enableTaxFeature(queryRunner, 'postgres');
	}

	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await enableTaxFeature(queryRunner, 'sqlite');
	}

	/**
	 * `lockMigrations` takes no lock on MySQL, so without this named lock two processes could both find a tenant
	 * without a toggle and both insert one.
	 */
	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await withTaxMysqlMigrationLock(queryRunner, () => enableTaxFeature(queryRunner, 'mysql'));
	}
}

/** The three dialects differ only in how a name is quoted and a parameter is written. */
async function enableTaxFeature(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	const featureIds = await findTaxFeatureIds(queryRunner, dialect);

	for (const featureId of featureIds) {
		await enableTogglesOfTenantsWithTaxData(queryRunner, dialect, featureId);
		await addMissingTenantToggles(queryRunner, dialect, featureId);
	}
}

async function findTaxFeatureIds(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string[]> {
	const c = quoter(dialect);
	const rows: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${c('id')} FROM ${c('feature')} WHERE ${c('code')} = ${placeholder(dialect, 1)} AND ${c('deletedAt')} IS NULL`,
		[String(TaxFeatures.TAX)]
	);
	return rows.map((row) => row.id);
}

async function enableTogglesOfTenantsWithTaxData(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	featureId: string
): Promise<void> {
	const c = quoter(dialect);
	await queryRunner.query(
		`UPDATE ${c('feature_organization')} SET ${c('isEnabled')} = TRUE
		 WHERE ${c('featureId')} = ${placeholder(dialect, 1)}
		   AND ${c('deletedAt')} IS NULL
		   AND ${c('isEnabled')} = FALSE
		   AND ${c('tenantId')} IN (${tenantsWithTaxData(dialect)})`,
		[featureId]
	);
}

async function addMissingTenantToggles(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	featureId: string
): Promise<void> {
	const c = quoter(dialect);
	const tenants: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${c('tenant')}.${c('id')} FROM ${c('tenant')}
		 WHERE (${c('tenant')}.${c('id')} IN (${tenantsWithTaxData(dialect)}) OR ${c('tenant')}.${c('deletedAt')} IS NULL)
		   AND NOT EXISTS (
			SELECT 1 FROM ${c('feature_organization')} ${c('toggle')}
			WHERE ${c('toggle')}.${c('featureId')} = ${placeholder(dialect, 1)}
			  AND ${c('toggle')}.${c('tenantId')} = ${c('tenant')}.${c('id')}
			  AND ${c('toggle')}.${c('organizationId')} IS NULL
			  AND ${c('toggle')}.${c('deletedAt')} IS NULL
		   )`,
		[featureId]
	);

	const columns = ['id', 'tenantId', 'featureId', 'isEnabled'].map(c).join(', ');
	const values = [1, 2, 3].map((index) => placeholder(dialect, index)).join(', ');

	for (const tenant of tenants) {
		await queryRunner.query(`INSERT INTO ${c('feature_organization')} (${columns}) VALUES (${values}, TRUE)`, [
			randomUUID(),
			tenant.id,
			featureId
		]);
	}
}

function tenantsWithTaxData(dialect: MigrationDialect): string {
	const c = quoter(dialect);
	return TAX_DATA_TABLES.map(
		(table) => `SELECT ${c('tenantId')} FROM ${c(table)} WHERE ${c('tenantId')} IS NOT NULL`
	).join(' UNION ');
}
