import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { lockMigrations, MigrationDialect, migrationDialect } from '@gauzy/core';
import { addTenantWideTogglesForLiveTenants } from '../feature-in-use';
import { parameterAt, PRICING_MIGRATIONS_LOCK, quoterFor, withMysqlMigrationLock } from '../pricing-migration-sql';

/** The catalogue row of `FEATURE_PRICING_RULES` as this step shipped it, the row the core catalogue seeds. */
export const PRICING_RULES_FEATURE_ROW = {
	name: 'Pricing rules',
	code: 'FEATURE_PRICING_RULES',
	description: 'Pricing rules, list chains, price guards and the basket quote on selling and buying documents.',
	image: null,
	link: 'settings/features',
	status: 'info',
	icon: 'options-2-outline'
} as const;

/** The columns written, each with the type its value has in the PostgreSQL schema. */
const FEATURE_COLUMNS: ReadonlyArray<{ name: string; postgresType: string }> = [
	{ name: 'id', postgresType: 'uuid' },
	{ name: 'name', postgresType: 'varchar' },
	{ name: 'code', postgresType: 'varchar' },
	{ name: 'description', postgresType: 'varchar' },
	{ name: 'image', postgresType: 'varchar' },
	{ name: 'link', postgresType: 'varchar' },
	{ name: 'status', postgresType: 'varchar' },
	{ name: 'icon', postgresType: 'varchar' }
];

/**
 * Gives an installation that already exists the `FEATURE_PRICING_RULES` catalogue row.
 *
 * Such an installation ran the core feature seed before the code was in the catalogue, so without this row the
 * code resolves off with nothing an administrator can switch on. A fresh installation gets the row from the core
 * seed first, and this step then finds it and writes no second one.
 *
 * Every live tenant without a live tenant-wide toggle of the code gets a disabled one: the feature resolution reads
 * a missing row as off, while Settings > Features shows a code without a toggle as on. A toggle already stored is
 * left as it is, so a tenant that switched the pricing rules on keeps them.
 */
export class SeedPricingRulesFeature1791000023105 implements MigrationInterface {
	name = 'SeedPricingRulesFeature1791000023105';

	/**
	 * Up Migration
	 *
	 * @param queryRunner
	 */
	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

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

	/**
	 * Down Migration
	 *
	 * Changes nothing: on a fresh installation the core seed wrote the same row, the toggles an administrator stored
	 * hang off it, and a disabled toggle written here reads as the missing row did.
	 */
	public async down(): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));
	}

	/**
	 * PostgresDB Up Migration
	 *
	 * @param queryRunner
	 */
	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, PRICING_MIGRATIONS_LOCK);
		await seedPricingRules(queryRunner, 'postgres');
	}

	/**
	 * SqliteDB and BetterSQlite3DB Up Migration
	 *
	 * @param queryRunner
	 */
	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await seedPricingRules(queryRunner, 'sqlite');
	}

	/**
	 * MySQL Up Migration
	 *
	 * @param queryRunner
	 */
	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await withMysqlMigrationLock(queryRunner, () => seedPricingRules(queryRunner, 'mysql'));
	}
}

async function seedPricingRules(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	await insertCatalogueRowWhenAbsent(queryRunner, dialect);
	await addTenantWideTogglesForLiveTenants(queryRunner, dialect, PRICING_RULES_FEATURE_ROW.code, false);
}

/** One statement, so the probe and the write cannot be split by another process starting at the same time. */
async function insertCatalogueRowWhenAbsent(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	const q = quoterFor(dialect);
	const row = PRICING_RULES_FEATURE_ROW;
	const values = [randomUUID(), row.name, row.code, row.description, row.image, row.link, row.status, row.icon];
	const columns = FEATURE_COLUMNS.map((column) => q(column.name)).join(', ');
	const selected = FEATURE_COLUMNS.map((column, index) => selectedValue(dialect, index + 1, column.postgresType));
	const codeParameter = parameterAt(dialect, values.length + 1);

	await queryRunner.query(
		`INSERT INTO ${q('feature')} (${columns}) SELECT ${selected.join(', ')}${withoutTable(dialect)} ` +
			`WHERE NOT EXISTS (SELECT 1 FROM ${q('feature')} WHERE ${q('code')} = ${codeParameter})`,
		[...values, row.code]
	);
}

/**
 * PostgreSQL types a parameter of a `SELECT` list on its own, before it meets the column it is inserted into,
 * and refuses to write such text into a `uuid` column; the type is therefore stated.
 */
function selectedValue(dialect: MigrationDialect, position: number, postgresType: string): string {
	const parameter = parameterAt(dialect, position);
	if (dialect === 'postgres') {
		return `CAST(${parameter} AS ${postgresType})`;
	}
	return parameter;
}

/** MySQL needs a table to put a `WHERE` on a `SELECT` of constants. */
function withoutTable(dialect: MigrationDialect): string {
	if (dialect === 'mysql') {
		return ' FROM DUAL';
	}
	return '';
}
