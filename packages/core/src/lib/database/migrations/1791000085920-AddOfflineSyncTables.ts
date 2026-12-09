import { MigrationInterface, QueryRunner } from 'typeorm';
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
	sqliteTenantOrganizationForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '../migration-helpers';

const OPERATION_TABLE = 'offline_operation';
const EXCEPTION_TABLE = 'offline_exception';
const LOCK_KEY = 'gauzy-core:offline-sync';

const UUID: Readonly<Record<MigrationDialect, string>> = { postgres: 'uuid', mysql: 'varchar(36)', sqlite: 'varchar' };
const INTEGER: Readonly<Record<MigrationDialect, string>> = { postgres: 'integer', mysql: 'int', sqlite: 'integer' };
const TIMESTAMP: Readonly<Record<MigrationDialect, string>> = {
	postgres: 'TIMESTAMP',
	mysql: 'datetime',
	sqlite: 'datetime'
};
const JSON_DOCUMENT: Readonly<Record<MigrationDialect, string>> = { postgres: 'jsonb', mysql: 'json', sqlite: 'text' };
const NULLABLE: Readonly<Record<MigrationDialect, string>> = { postgres: '', mysql: ' NULL', sqlite: '' };
const OPEN_BY_DEFAULT: Readonly<Record<MigrationDialect, string>> = {
	postgres: `DEFAULT 'OPEN'`,
	mysql: `DEFAULT 'OPEN'`,
	sqlite: `DEFAULT ('OPEN')`
};

const OPERATION_INDEXES: MigrationIndexSpec[] = [
	...tenantOrganizationBaseIndexes(OPERATION_TABLE),
	// null-exempt: tenantId. The offline sync refuses a batch without a tenant, so every operation row carries one.
	{ name: 'UQ_offline_operation_client_operation', columns: ['tenantId', 'clientOperationId'], unique: true },
	{ name: 'IDX_offline_operation_owner_sequence', columns: ['ownerType', 'ownerId', 'sequence'] }
];

const EXCEPTION_INDEXES: MigrationIndexSpec[] = [
	...tenantOrganizationBaseIndexes(EXCEPTION_TABLE),
	{ name: 'UQ_offline_exception_operation', columns: ['operationId'], unique: true },
	{ name: 'IDX_offline_exception_owner_status', columns: ['organizationId', 'ownerType', 'status'] }
];

/** An exception goes with the operation it was raised for. */
const EXCEPTION_OPERATION_FOREIGN_KEY: MigrationForeignKeySpec = {
	name: 'FK_offline_exception_operation',
	column: 'operationId',
	references: OPERATION_TABLE,
	onDelete: 'CASCADE'
};

function varchar(dialect: MigrationDialect, length: number): string {
	if (dialect === 'postgres') {
		return `character varying(${length})`;
	}
	return `varchar(${length})`;
}

function column(dialect: MigrationDialect, name: string, definition: string): string {
	return `${quoteIdentifierFor(dialect, name)} ${definition}`;
}

/**
 * The byte-for-byte NO PAD collations, MariaDB's name first: MariaDB 11.4.5 also answers to `utf8mb4_0900_bin`, as an
 * alias of the padding `utf8mb4_bin` (MDEV-36361). An older server gets `utf8mb4_bin`, which is case-sensitive.
 */
const BYTE_EXACT_COLLATIONS = ['utf8mb4_nopad_bin', 'utf8mb4_0900_bin'] as const;

/**
 * MySQL's default collations ignore letter case and trailing spaces, so two client operation ids that differ only there
 * would be one operation of the tenant, and two device ids one device queue. PostgreSQL and SQLite compare text byte
 * for byte already, as the service compares device ids.
 */
async function byteExactIdType(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string> {
	if (dialect !== 'mysql') {
		return `${varchar(dialect, 64)} NOT NULL`;
	}
	const rows: Array<{ collationName?: string }> = await queryRunner.query(
		'SELECT COLLATION_NAME AS collationName FROM information_schema.COLLATIONS WHERE COLLATION_NAME IN (?, ?)',
		[...BYTE_EXACT_COLLATIONS]
	);
	const available = new Set(rows.map((row) => row.collationName));
	const collation = BYTE_EXACT_COLLATIONS.find((name) => available.has(name)) ?? 'utf8mb4_bin';
	return `varchar(64) CHARACTER SET utf8mb4 COLLATE ${collation} NOT NULL`;
}

function operationColumns(dialect: MigrationDialect, byteExactId: string): string {
	const nullable = NULLABLE[dialect];
	return [
		column(dialect, 'clientOperationId', byteExactId),
		column(dialect, 'kind', `${varchar(dialect, 48)} NOT NULL`),
		column(dialect, 'ownerType', `${varchar(dialect, 32)} NOT NULL`),
		column(dialect, 'ownerId', `${UUID[dialect]} NOT NULL`),
		column(dialect, 'deviceId', byteExactId),
		column(dialect, 'sequence', `${INTEGER[dialect]} NOT NULL`),
		column(dialect, 'payload', `${JSON_DOCUMENT[dialect]} NOT NULL`),
		column(dialect, 'capturedAt', `${TIMESTAMP[dialect]} NOT NULL`),
		column(dialect, 'receivedAt', `${TIMESTAMP[dialect]} NOT NULL`),
		column(dialect, 'outcome', `${varchar(dialect, 16)}${nullable}`),
		column(dialect, 'result', `${JSON_DOCUMENT[dialect]}${nullable}`),
		column(dialect, 'error', `text${nullable}`),
		column(dialect, 'idempotencyKeyId', `${UUID[dialect]}${nullable}`)
	].join(', ');
}

function exceptionColumns(dialect: MigrationDialect): string {
	const nullable = NULLABLE[dialect];
	return [
		column(dialect, 'operationId', `${UUID[dialect]} NOT NULL`),
		column(dialect, 'kind', `${varchar(dialect, 48)} NOT NULL`),
		column(dialect, 'ownerType', `${varchar(dialect, 32)} NOT NULL`),
		column(dialect, 'ownerId', `${UUID[dialect]} NOT NULL`),
		column(dialect, 'reason', `${varchar(dialect, 32)} NOT NULL`),
		column(dialect, 'detail', `${JSON_DOCUMENT[dialect]}${nullable}`),
		column(dialect, 'choices', `${JSON_DOCUMENT[dialect]} NOT NULL`),
		column(dialect, 'status', `${varchar(dialect, 16)} NOT NULL ${OPEN_BY_DEFAULT[dialect]}`),
		column(dialect, 'resolution', `${varchar(dialect, 32)}${nullable}`),
		column(dialect, 'resolvedByUserId', `${UUID[dialect]}${nullable}`),
		column(dialect, 'resolvedAt', `${TIMESTAMP[dialect]}${nullable}`)
	].join(', ');
}

/** The inline foreign key SQLite needs, since it cannot add one after `CREATE TABLE`. */
function sqliteForeignKey(foreignKey: MigrationForeignKeySpec): string {
	const name = quoteIdentifierFor('sqlite', foreignKey.name);
	const own = quoteIdentifierFor('sqlite', foreignKey.column);
	const references = quoteIdentifierFor('sqlite', foreignKey.references);
	return `CONSTRAINT ${name} FOREIGN KEY (${own}) REFERENCES ${references} ("id") ON DELETE ${foreignKey.onDelete} ON UPDATE NO ACTION`;
}

async function createTableIfMissing(
	queryRunner: QueryRunner,
	table: string,
	ownColumns: string,
	sqliteForeignKeys: string[]
): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	const name = quoteIdentifierFor(dialect, table);
	const columns = `${tenantOrganizationBaseColumns(dialect)}, ${ownColumns}`;
	const primaryKey = quoteIdentifierFor(dialect, `PK_${table}`);
	const statements: Record<MigrationDialect, string> = {
		postgres: `CREATE TABLE IF NOT EXISTS ${name} (${columns}, CONSTRAINT ${primaryKey} PRIMARY KEY ("id"))`,
		mysql: `CREATE TABLE IF NOT EXISTS ${name} (${columns}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`,
		sqlite: `CREATE TABLE IF NOT EXISTS ${name} (${columns}, ${sqliteForeignKeys.join(', ')})`
	};
	await queryRunner.query(statements[dialect]);
}

async function createIndexes(queryRunner: QueryRunner, table: string, indexes: MigrationIndexSpec[]): Promise<void> {
	for (const index of indexes) {
		await createIndexIfMissing(queryRunner, table, index);
	}
}

async function addForeignKeys(
	queryRunner: QueryRunner,
	table: string,
	foreignKeys: MigrationForeignKeySpec[]
): Promise<void> {
	for (const foreignKey of foreignKeys) {
		await addForeignKeyIfMissing(queryRunner, table, foreignKey);
	}
}

/**
 * Creates `offline_operation`, the log of the actions devices captured offline (one row per client operation id in a
 * tenant), and `offline_exception`, the operations that could no longer apply and wait for one of their choices.
 *
 * Additive: two new tables, read and written only by the offline sync routes. Idempotent on PostgreSQL, MySQL and
 * SQLite (`IF NOT EXISTS` and the probes of the shared helpers, so a second run issues no DDL), serialised on
 * PostgreSQL, and reversible: `down` drops both tables.
 */
export class AddOfflineSyncTables1791000085920 implements MigrationInterface {
	name = 'AddOfflineSyncTables1791000085920';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, LOCK_KEY);
		const dialect = migrationDialect(queryRunner);
		const byteExactId = await byteExactIdType(queryRunner, dialect);

		await createTableIfMissing(queryRunner, OPERATION_TABLE, operationColumns(dialect, byteExactId), [
			sqliteTenantOrganizationForeignKeys(OPERATION_TABLE)
		]);
		await createIndexes(queryRunner, OPERATION_TABLE, OPERATION_INDEXES);
		await addForeignKeys(queryRunner, OPERATION_TABLE, tenantOrganizationForeignKeys(OPERATION_TABLE));

		await createTableIfMissing(queryRunner, EXCEPTION_TABLE, exceptionColumns(dialect), [
			sqliteTenantOrganizationForeignKeys(EXCEPTION_TABLE),
			sqliteForeignKey(EXCEPTION_OPERATION_FOREIGN_KEY)
		]);
		await createIndexes(queryRunner, EXCEPTION_TABLE, EXCEPTION_INDEXES);
		await addForeignKeys(queryRunner, EXCEPTION_TABLE, [
			...tenantOrganizationForeignKeys(EXCEPTION_TABLE),
			EXCEPTION_OPERATION_FOREIGN_KEY
		]);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, LOCK_KEY);
		await dropTableIfExists(queryRunner, EXCEPTION_TABLE);
		await dropTableIfExists(queryRunner, OPERATION_TABLE);
	}
}
