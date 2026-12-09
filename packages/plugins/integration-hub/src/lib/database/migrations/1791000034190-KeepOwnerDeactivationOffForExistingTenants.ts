import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import { INTEGRATION_HUB_SETTING_KEYS } from '@gauzy/contracts';
import { startIntegrationHubMigration } from '../integration-hub-migration-start';
import { SeedStatements, liveTenantIdsWithout, runDataStep } from '../integration-hub-seed-statements';

const SETTING_COLUMNS = ['id', 'tenantId', 'name', 'value', 'scope'];

/** The live tenants that have no live tenant-wide value of the setting. */
function tenantsWithoutValue(queryRunner: QueryRunner, sql: SeedStatements): Promise<string[]> {
	const sameSetting = `${sql.column('existing', 'name')} = ${sql.parameter(1)}`;
	return liveTenantIdsWithout(queryRunner, sql, 'tenant_setting', sameSetting, [
		INTEGRATION_HUB_SETTING_KEYS.STOP_ON_OWNER_DEACTIVATION
	]);
}

async function insertOffValue(queryRunner: QueryRunner, sql: SeedStatements, tenantId: string): Promise<void> {
	const columns = SETTING_COLUMNS.map((column) => sql.name(column)).join(', ');
	const values = sql.parameters(SETTING_COLUMNS.length);
	await queryRunner.query(`INSERT INTO ${sql.name('tenant_setting')} (${columns}) VALUES (${values})`, [
		randomUUID(),
		tenantId,
		INTEGRATION_HUB_SETTING_KEYS.STOP_ON_OWNER_DEACTIVATION,
		'false',
		'TENANT'
	]);
}

async function keepOffForExistingTenants(queryRunner: QueryRunner, sql: SeedStatements): Promise<void> {
	const tenantIds = await tenantsWithoutValue(queryRunner, sql);
	for (const tenantId of tenantIds) {
		await insertOffValue(queryRunner, sql, tenantId);
	}
}

/**
 * Stores `integration-hub.stopOnOwnerDeactivation` off for every live tenant that exists when the plugin is first
 * loaded and has no value of its own.
 *
 * The setting's declared default is on, which is what a tenant created afterwards reads. A tenant that existed before
 * keeps today's behaviour, where a connection keeps working after the person who made it is deactivated, until an
 * administrator turns the setting on. A value a tenant already stored stays as it is.
 */
export class KeepOwnerDeactivationOffForExistingTenants1791000034190 implements MigrationInterface {
	name = 'KeepOwnerDeactivationOffForExistingTenants1791000034190';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = await startIntegrationHubMigration(queryRunner);
		const sql = new SeedStatements(dialect);
		await runDataStep(queryRunner, sql, () => keepOffForExistingTenants(queryRunner, sql));
	}

	public async down(): Promise<void> {
		// Changes nothing: an administrator may have changed a value this migration wrote since, and the two cannot be
		// told apart, so removing them would take tenant choices this migration does not own.
	}
}
