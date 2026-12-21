import { MigrationInterface, QueryRunner } from 'typeorm';
import { randomUUID } from 'node:crypto';
import * as chalk from 'chalk';
import {
	lockMigrations,
	MigrationDialect,
	migrationDialect,
	quoteIdentifierFor,
	readDatabaseScopedMysqlLockName
} from '@gauzy/core';
import { InventoryFeature } from '../../inventory.features';

/**
 * The tables the inventory routes read. A stock level is a `warehouse_product_variant` row, which the kernel's
 * Inventory screen writes too, so a tenant that only typed quantities there holds inventory data as well.
 */
export const INVENTORY_DATA_TABLES: readonly string[] = [
	'warehouse_product_variant',
	'stock_movement',
	'stock_reservation',
	'stock_transfer',
	'stock_transfer_line',
	'stock_alert',
	'stock_adjustment',
	'stock_count',
	'stock_count_line',
	'channel_warehouse'
];

/** The lock the inventory migrations take: advisory on PostgreSQL, named on MySQL (at most 64 characters there). */
export const INVENTORY_MIGRATIONS_LOCK = 'gauzy-inventory:migrations';

/**
 * Switches `FEATURE_INVENTORY` on for every tenant holding inventory data, before the inventory routes read it.
 *
 * No inventory route read the code until now, so a tenant whose toggle is off still used every one of them. A
 * tenant with a row in one of the tables above, soft-deleted rows included, gets every live toggle of the code
 * switched on, tenant-wide and per organization, and an enabled tenant-wide toggle when it has none.
 *
 * The catalogue default of the code is on, yet a tenant without a tenant-wide toggle is answered from the
 * deployment configuration, which does not name it, so the guard would refuse that tenant: every live tenant
 * without one gets an enabled one too, the toggle a tenant created today is given. A toggle stored off by a
 * tenant without inventory data stays off. Running it again changes nothing.
 */
export class EnableInventoryForActiveTenants1791000085100 implements MigrationInterface {
	name = 'EnableInventoryForActiveTenants1791000085100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		await lockMigrations(queryRunner, INVENTORY_MIGRATIONS_LOCK);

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
	 * Changes nothing: switching the code off again would refuse these tenants the routes they use, and a toggle
	 * written here cannot be told apart from one an administrator wrote.
	 */
	public async down(): Promise<void> {
		console.log(chalk.yellow(this.name + ' has nothing to revert'));
	}

	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await new InventoryFeatureToggles(queryRunner, 'postgres').enable();
	}

	/**
	 * The advisory lock does nothing on MySQL, so two processes booting together could both find a tenant without
	 * a tenant-wide toggle and both insert one: a named lock makes the selection and the inserts one critical
	 * section.
	 */
	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await withMysqlNamedLock(queryRunner, () => new InventoryFeatureToggles(queryRunner, 'mysql').enable());
	}

	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await new InventoryFeatureToggles(queryRunner, 'sqlite').enable();
	}
}

/** Runs `work` holding the inventory migrations' MySQL named lock, released whether `work` succeeds or fails. */
async function withMysqlNamedLock(queryRunner: QueryRunner, work: () => Promise<void>): Promise<void> {
	const lockName = await readDatabaseScopedMysqlLockName(queryRunner, INVENTORY_MIGRATIONS_LOCK);
	const [row] = await queryRunner.query(`SELECT GET_LOCK(?, 120) AS \`acquired\``, [lockName]);
	const acquired = Number(row?.acquired) === 1;
	if (!acquired) {
		throw new Error(`Could not acquire the MySQL migration lock ${lockName}.`);
	}

	try {
		await work();
	} finally {
		await queryRunner.query(`SELECT RELEASE_LOCK(?)`, [lockName]);
	}
}

/** The `FEATURE_INVENTORY` toggles of one database, written in its dialect. */
class InventoryFeatureToggles {
	constructor(
		private readonly queryRunner: QueryRunner,
		private readonly dialect: MigrationDialect
	) {}

	async enable(): Promise<void> {
		const featureIds = await this.findFeatureIds();

		for (const featureId of featureIds) {
			await this.switchOnForTenantsHoldingStock(featureId);
			await this.addMissingTenantWideToggles(featureId);
		}
	}

	private async findFeatureIds(): Promise<string[]> {
		const rows: Array<{ id: string }> = await this.queryRunner.query(
			`SELECT ${this.name('id')} FROM ${this.name('feature')} WHERE ${this.name('code')} = ${this.parameter(1)} AND ${this.name('deletedAt')} IS NULL`,
			[InventoryFeature.FEATURE_INVENTORY]
		);

		return rows.map((row) => row.id);
	}

	/** A soft-deleted toggle is left as it is: the feature resolution never reads it. */
	private async switchOnForTenantsHoldingStock(featureId: string): Promise<void> {
		const toggleTenantId = `${this.name('feature_organization')}.${this.name('tenantId')}`;

		await this.queryRunner.query(
			`UPDATE ${this.name('feature_organization')} SET ${this.name('isEnabled')} = TRUE, ${this.name('updatedAt')} = CURRENT_TIMESTAMP` +
				` WHERE ${this.name('featureId')} = ${this.parameter(1)} AND ${this.name('isEnabled')} = FALSE` +
				` AND ${this.name('deletedAt')} IS NULL AND ${this.holdsStock(toggleTenantId)}`,
			[featureId]
		);
	}

	private async addMissingTenantWideToggles(featureId: string): Promise<void> {
		const tenantId = `${this.name('tenant')}.${this.name('id')}`;
		const isLiveTenant = `${this.name('tenant')}.${this.name('deletedAt')} IS NULL`;
		const tenants: Array<{ id: string }> = await this.queryRunner.query(
			`SELECT ${tenantId} FROM ${this.name('tenant')}` +
				` WHERE (${isLiveTenant} OR ${this.holdsStock(tenantId)}) AND NOT ${this.hasLiveTenantWideToggle(tenantId)}`,
			[featureId]
		);
		const columns = ['id', 'tenantId', 'featureId', 'isEnabled'].map((column) => this.name(column)).join(', ');
		const values = `${this.parameter(1)}, ${this.parameter(2)}, ${this.parameter(3)}, TRUE`;

		for (const tenant of tenants) {
			await this.queryRunner.query(
				`INSERT INTO ${this.name('feature_organization')} (${columns}) VALUES (${values})`,
				[randomUUID(), tenant.id, featureId]
			);
		}
	}

	/** Whether the tenant the column names has a row in any inventory table, the row soft-deleted or not. */
	private holdsStock(tenantColumn: string): string {
		const holdings = INVENTORY_DATA_TABLES.map(
			(table) =>
				`EXISTS (SELECT 1 FROM ${this.name(table)} WHERE ${this.name(table)}.${this.name('tenantId')} = ${tenantColumn})`
		);

		return `(${holdings.join(' OR ')})`;
	}

	/** Whether the tenant the column names has a live tenant-wide toggle for the catalogue row of parameter one. */
	private hasLiveTenantWideToggle(tenantColumn: string): string {
		const toggle = this.name('tenant_wide');
		const conditions = [
			`${toggle}.${this.name('featureId')} = ${this.parameter(1)}`,
			`${toggle}.${this.name('tenantId')} = ${tenantColumn}`,
			`${toggle}.${this.name('organizationId')} IS NULL`,
			`${toggle}.${this.name('deletedAt')} IS NULL`
		];

		return `EXISTS (SELECT 1 FROM ${this.name('feature_organization')} ${toggle} WHERE ${conditions.join(' AND ')})`;
	}

	private name(identifier: string): string {
		return quoteIdentifierFor(this.dialect, identifier);
	}

	private parameter(position: number): string {
		if (this.dialect === 'postgres') {
			return `$${position}`;
		}

		return '?';
	}
}
