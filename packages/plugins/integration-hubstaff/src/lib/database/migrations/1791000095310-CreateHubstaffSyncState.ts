import { MigrationInterface, QueryRunner } from 'typeorm';
import {
	addForeignKeyIfMissing,
	createIndexIfMissing,
	dropTableIfExists,
	lockMigrations,
	MigrationDialect,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	migrationDialect,
	sqliteForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '@gauzy/core';

/** The advisory lock every Hubstaff migration runs under on PostgreSQL. */
export const HUBSTAFF_MIGRATION_LOCK = 'gauzy-integration-hubstaff:migrations';

export const HUBSTAFF_SYNC_STATE_TABLE = 'hubstaff_sync_state';

const INDEXES: MigrationIndexSpec[] = [
	...tenantOrganizationBaseIndexes(HUBSTAFF_SYNC_STATE_TABLE),
	/** One state per connection. */
	{ name: 'UQ_hubstaff_sync_state_integration', columns: ['integrationId'], unique: true }
];

const FOREIGN_KEYS: MigrationForeignKeySpec[] = [
	...tenantOrganizationForeignKeys(HUBSTAFF_SYNC_STATE_TABLE),
	{
		name: 'FK_hubstaff_sync_state_integration',
		column: 'integrationId',
		references: 'integration_tenant',
		onDelete: 'CASCADE'
	}
];

/** The table's `CREATE TABLE`, per dialect. */
function createTableStatement(dialect: MigrationDialect): string {
	const base = tenantOrganizationBaseColumns(dialect);
	switch (dialect) {
		case 'postgres':
			return `CREATE TABLE IF NOT EXISTS "hubstaff_sync_state" (${base}, "integrationId" uuid NOT NULL, "syncMode" character varying(16) NOT NULL DEFAULT 'RANGE', "updateMarginHours" integer NOT NULL DEFAULT 48, "fullRunEveryDays" integer NOT NULL DEFAULT 7, "linkClientsByName" boolean NOT NULL DEFAULT false, "linkClientsConfirmedAt" TIMESTAMP, "timeWatermark" TIMESTAMP, "lastFullRunAt" TIMESTAMP, "hubstaffOrganizationId" character varying(64), "lastRunId" character varying(36), "authorizationState" character varying(16) NOT NULL DEFAULT 'OK', "tokenExpiresAt" TIMESTAMP, CONSTRAINT "PK_hubstaff_sync_state_id" PRIMARY KEY ("id"))`;
		case 'mysql':
			return `CREATE TABLE IF NOT EXISTS \`hubstaff_sync_state\` (${base}, \`integrationId\` varchar(36) NOT NULL, \`syncMode\` varchar(16) NOT NULL DEFAULT 'RANGE', \`updateMarginHours\` int NOT NULL DEFAULT 48, \`fullRunEveryDays\` int NOT NULL DEFAULT 7, \`linkClientsByName\` tinyint NOT NULL DEFAULT 0, \`linkClientsConfirmedAt\` datetime NULL, \`timeWatermark\` datetime NULL, \`lastFullRunAt\` datetime NULL, \`hubstaffOrganizationId\` varchar(64) NULL, \`lastRunId\` varchar(36) NULL, \`authorizationState\` varchar(16) NOT NULL DEFAULT 'OK', \`tokenExpiresAt\` datetime NULL, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`;
		case 'sqlite':
			return `CREATE TABLE IF NOT EXISTS "hubstaff_sync_state" (${base}, "integrationId" varchar NOT NULL, "syncMode" varchar(16) NOT NULL DEFAULT ('RANGE'), "updateMarginHours" integer NOT NULL DEFAULT (48), "fullRunEveryDays" integer NOT NULL DEFAULT (7), "linkClientsByName" boolean NOT NULL DEFAULT (0), "linkClientsConfirmedAt" datetime, "timeWatermark" datetime, "lastFullRunAt" datetime, "hubstaffOrganizationId" varchar(64), "lastRunId" varchar(36), "authorizationState" varchar(16) NOT NULL DEFAULT ('OK'), "tokenExpiresAt" datetime, ${sqliteForeignKeys(FOREIGN_KEYS)})`;
	}
}

/**
 * The sync state of Hubstaff connections (`hubstaff_sync_state`): the options a person chose for a connection's
 * runs, how far its last run that succeeded read, and whether Hubstaff still accepts its authorization. It holds no
 * credential.
 *
 * A new table only: no existing table, column or row is touched, and a connection without a row reads the defaults,
 * so every existing route answers as before. Every step checks first, so running `up` again issues no DDL; the
 * PostgreSQL run holds the plugin's advisory lock. `down` drops the table and nothing else.
 */
export class CreateHubstaffSyncState1791000095310 implements MigrationInterface {
	name = 'CreateHubstaffSyncState1791000095310';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, HUBSTAFF_MIGRATION_LOCK);
		const dialect = migrationDialect(queryRunner);
		// `IF NOT EXISTS` as well: the API and the worker may both find the table missing when they start together.
		if (!(await queryRunner.hasTable(HUBSTAFF_SYNC_STATE_TABLE))) {
			await queryRunner.query(createTableStatement(dialect));
		}
		for (const index of INDEXES) {
			await createIndexIfMissing(queryRunner, HUBSTAFF_SYNC_STATE_TABLE, index);
		}
		// SQLite declares its foreign keys in the `CREATE TABLE` only
		if (dialect !== 'sqlite') {
			for (const foreignKey of FOREIGN_KEYS) {
				await addForeignKeyIfMissing(queryRunner, HUBSTAFF_SYNC_STATE_TABLE, foreignKey);
			}
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, HUBSTAFF_MIGRATION_LOCK);
		await dropTableIfExists(queryRunner, HUBSTAFF_SYNC_STATE_TABLE);
	}
}
