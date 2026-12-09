import { MigrationInterface, QueryRunner } from 'typeorm';
import {
	addForeignKeyIfMissing,
	createIndexIfMissing,
	dropTableIfExists,
	lockMigrations,
	MigrationColumnType,
	MigrationDialect,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	migrationDialect,
	quoteIdentifierFor,
	sqliteTenantOrganizationForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '@gauzy/core';

/** One lock for every migration of this plugin, so the API and the worker never create a table twice at once. */
export const ADMIN_CONSOLE_MIGRATION_LOCK = 'gauzy-admin-console:migrations';

/** A value written the same way by every dialect, or spelled once per dialect. */
type ColumnDefault = string | MigrationColumnType;

interface IColumnSpec {
	readonly name: string;
	readonly type: MigrationColumnType;
	readonly notNull?: boolean;
	readonly default?: ColumnDefault;
}

interface ITableSpec {
	readonly name: string;
	readonly columns: readonly IColumnSpec[];
	readonly indexes: readonly MigrationIndexSpec[];
	/** The table's own foreign keys, besides its tenant and organization ones. */
	readonly foreignKeys: readonly MigrationForeignKeySpec[];
}

const UUID: MigrationColumnType = { postgres: 'uuid', mysql: 'varchar(36)', sqlite: 'varchar' };
const TIMESTAMP: MigrationColumnType = { postgres: 'TIMESTAMP', mysql: 'datetime(6)', sqlite: 'datetime' };
const JSON_DOCUMENT: MigrationColumnType = { postgres: 'jsonb', mysql: 'json', sqlite: 'text' };
const BOOLEAN: MigrationColumnType = { postgres: 'boolean', mysql: 'tinyint', sqlite: 'boolean' };
const TEXT: MigrationColumnType = { postgres: 'text', mysql: 'text', sqlite: 'text' };
const INTEGER: MigrationColumnType = { postgres: 'integer', mysql: 'int', sqlite: 'integer' };
const BIG_INTEGER: MigrationColumnType = { postgres: 'bigint', mysql: 'bigint', sqlite: 'bigint' };
const FALSE: MigrationColumnType = { postgres: 'false', mysql: '0', sqlite: '(0)' };

function varchar(length: number): MigrationColumnType {
	return { postgres: `character varying(${length})`, mysql: `varchar(${length})`, sqlite: `varchar(${length})` };
}

function char(length: number): MigrationColumnType {
	return { postgres: `character(${length})`, mysql: `char(${length})`, sqlite: `char(${length})` };
}

/** The base indexes of a tenant-scoped table, then its own. */
function indexesOf(table: string, own: MigrationIndexSpec[]): MigrationIndexSpec[] {
	return [...tenantOrganizationBaseIndexes(table), ...own];
}

/** Per job: last run, next run and success over 14 days, maintained from the run ledger. */
const JOB_SUMMARY: ITableSpec = {
	name: 'admin_job_summary',
	columns: [
		{ name: 'jobId', type: varchar(128), notNull: true },
		{ name: 'jobName', type: varchar(128), notNull: true },
		{ name: 'ownerPlugin', type: varchar(64) },
		{ name: 'scheduleDeclared', type: varchar(64) },
		{ name: 'lastRunAt', type: TIMESTAMP },
		{ name: 'lastStatus', type: varchar(24) },
		{ name: 'lastDurationMs', type: INTEGER },
		{ name: 'nextRunAt', type: TIMESTAMP },
		{ name: 'runs14d', type: INTEGER, notNull: true, default: '0' },
		{ name: 'failures14d', type: INTEGER, notNull: true, default: '0' },
		{ name: 'consecutiveFailures', type: INTEGER, notNull: true, default: '0' }
	],
	indexes: indexesOf('admin_job_summary', [{ name: 'UQ_admin_job_summary_job', columns: ['jobId'], unique: true }]),
	foreignKeys: []
};

/** The operator's pause and schedule override of a job. */
const JOB_CONTROL: ITableSpec = {
	name: 'admin_job_control',
	columns: [
		{ name: 'jobId', type: varchar(128), notNull: true },
		{ name: 'paused', type: BOOLEAN, notNull: true, default: FALSE },
		{ name: 'scheduleOverride', type: varchar(64) },
		{ name: 'reason', type: TEXT },
		{ name: 'changedById', type: UUID },
		{ name: 'version', type: INTEGER, notNull: true, default: '1' }
	],
	indexes: indexesOf('admin_job_control', [{ name: 'UQ_admin_job_control_job', columns: ['jobId'], unique: true }]),
	foreignKeys: []
};

/** A request to run a job now, taken by the process that holds the job. */
const JOB_RUN_REQUEST: ITableSpec = {
	name: 'admin_job_run_request',
	columns: [
		{ name: 'jobId', type: varchar(128), notNull: true },
		{ name: 'requestedById', type: UUID },
		{ name: 'status', type: varchar(16), notNull: true, default: "'PENDING'" },
		{ name: 'takenByNode', type: varchar(128) },
		{ name: 'executionId', type: UUID },
		{ name: 'idempotencyKey', type: varchar(255) }
	],
	indexes: indexesOf('admin_job_run_request', [
		{ name: 'UQ_admin_job_run_request_idempotency_key', columns: ['idempotencyKey'], unique: true },
		{ name: 'IDX_admin_job_run_request_status_created', columns: ['status', 'createdAt'] }
	]),
	foreignKeys: []
};

/** A process's latest report: its jobs, its queues and its plugins. */
const WORKER_HEARTBEAT: ITableSpec = {
	name: 'admin_worker_heartbeat',
	columns: [
		{ name: 'nodeId', type: varchar(128), notNull: true },
		{ name: 'processKind', type: varchar(16), notNull: true },
		{ name: 'release', type: varchar(40) },
		{ name: 'startedAt', type: TIMESTAMP, notNull: true },
		{ name: 'lastSeenAt', type: TIMESTAMP, notNull: true },
		{ name: 'jobs', type: JSON_DOCUMENT },
		{ name: 'queues', type: JSON_DOCUMENT },
		{ name: 'plugins', type: JSON_DOCUMENT }
	],
	indexes: indexesOf('admin_worker_heartbeat', [
		{ name: 'UQ_admin_worker_heartbeat_node', columns: ['nodeId'], unique: true },
		{ name: 'IDX_admin_worker_heartbeat_last_seen', columns: ['lastSeenAt'] }
	]),
	foreignKeys: []
};

/** A fingerprinted kind of error. */
const ERROR_GROUP: ITableSpec = {
	name: 'admin_error_group',
	columns: [
		{ name: 'fingerprint', type: char(64), notNull: true },
		{ name: 'kind', type: varchar(16), notNull: true },
		{ name: 'errorType', type: varchar(128), notNull: true },
		{ name: 'message', type: varchar(512), notNull: true },
		{ name: 'routeOrJob', type: varchar(255) },
		{ name: 'status', type: varchar(16), notNull: true, default: "'NEW'" },
		{ name: 'resolvedInRelease', type: varchar(40) },
		{ name: 'firstSeenAt', type: TIMESTAMP, notNull: true },
		{ name: 'lastSeenAt', type: TIMESTAMP, notNull: true },
		{ name: 'count', type: BIG_INTEGER, notNull: true, default: '0' },
		{ name: 'tenantsAffected', type: INTEGER, notNull: true, default: '0' },
		{ name: 'releases', type: JSON_DOCUMENT }
	],
	indexes: indexesOf('admin_error_group', [
		{ name: 'UQ_admin_error_group_fingerprint', columns: ['fingerprint'], unique: true },
		{ name: 'IDX_admin_error_group_status_last_seen', columns: ['status', 'lastSeenAt'] }
	]),
	foreignKeys: []
};

/** Each time an error happened; an occurrence goes with its group. */
const ERROR_OCCURRENCE: ITableSpec = {
	name: 'admin_error_occurrence',
	columns: [
		{ name: 'groupId', type: UUID, notNull: true },
		{ name: 'occurredAt', type: TIMESTAMP, notNull: true },
		{ name: 'traceId', type: varchar(64) },
		{ name: 'userId', type: UUID },
		{ name: 'httpStatus', type: INTEGER },
		{ name: 'method', type: varchar(16) },
		{ name: 'path', type: varchar(512) },
		{ name: 'recordType', type: varchar(64) },
		{ name: 'recordId', type: varchar(64) },
		{ name: 'jobExecutionId', type: UUID },
		{ name: 'deadLetterId', type: UUID },
		{ name: 'release', type: varchar(40) },
		{ name: 'stack', type: varchar(4096) }
	],
	indexes: indexesOf('admin_error_occurrence', [
		{ name: 'IDX_admin_error_occurrence_group_occurred', columns: ['groupId', 'occurredAt'] },
		{ name: 'IDX_admin_error_occurrence_tenant_occurred', columns: ['tenantId', 'occurredAt'] },
		{ name: 'IDX_admin_error_occurrence_trace', columns: ['traceId'] }
	]),
	foreignKeys: [
		{
			name: 'FK_admin_error_occurrence_group',
			column: 'groupId',
			references: 'admin_error_group',
			onDelete: 'CASCADE'
		}
	]
};

/** In creation order: a table comes after the table it references. */
const ADMIN_JOBS_AND_ERRORS_TABLES: readonly ITableSpec[] = [
	JOB_SUMMARY,
	JOB_CONTROL,
	JOB_RUN_REQUEST,
	WORKER_HEARTBEAT,
	ERROR_GROUP,
	ERROR_OCCURRENCE
];

function defaultClause(dialect: MigrationDialect, value: ColumnDefault | undefined): string {
	if (value === undefined) {
		return '';
	}
	if (typeof value === 'string') {
		return ` DEFAULT ${value}`;
	}
	return ` DEFAULT ${value[dialect]}`;
}

/** MySQL migrations of the platform state `NULL` on every nullable column. */
function nullClause(dialect: MigrationDialect, column: IColumnSpec): string {
	if (column.notNull) {
		return ' NOT NULL';
	}
	if (dialect === 'mysql') {
		return ' NULL';
	}
	return '';
}

function columnDefinition(dialect: MigrationDialect, column: IColumnSpec): string {
	const name = quoteIdentifierFor(dialect, column.name);
	const type = column.type[dialect];
	const nullability = nullClause(dialect, column);
	const defaultValue = defaultClause(dialect, column.default);
	return `${name} ${type}${nullability}${defaultValue}`;
}

/** The foreign keys of a table, inline, for SQLite, which cannot add one to an existing table. */
function sqliteForeignKeyClauses(table: ITableSpec): string {
	const clauses = table.foreignKeys.map((foreignKey) => {
		const name = quoteIdentifierFor('sqlite', foreignKey.name);
		const column = quoteIdentifierFor('sqlite', foreignKey.column);
		const references = quoteIdentifierFor('sqlite', foreignKey.references);
		return `CONSTRAINT ${name} FOREIGN KEY (${column}) REFERENCES ${references} ("id") ON DELETE ${foreignKey.onDelete} ON UPDATE NO ACTION`;
	});
	return [sqliteTenantOrganizationForeignKeys(table.name), ...clauses].join(', ');
}

function createTableStatement(dialect: MigrationDialect, table: ITableSpec): string {
	const name = quoteIdentifierFor(dialect, table.name);
	const own = table.columns.map((column) => columnDefinition(dialect, column)).join(', ');
	const columns = `${tenantOrganizationBaseColumns(dialect)}, ${own}`;
	if (dialect === 'postgres') {
		const primaryKey = quoteIdentifierFor(dialect, `PK_${table.name}`);
		return `CREATE TABLE IF NOT EXISTS ${name} (${columns}, CONSTRAINT ${primaryKey} PRIMARY KEY ("id"))`;
	}
	if (dialect === 'mysql') {
		return `CREATE TABLE IF NOT EXISTS ${name} (${columns}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`;
	}
	return `CREATE TABLE IF NOT EXISTS ${name} (${columns}, ${sqliteForeignKeyClauses(table)})`;
}

async function createTable(queryRunner: QueryRunner, table: ITableSpec): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	const exists = await queryRunner.hasTable(table.name);
	if (!exists) {
		await queryRunner.query(createTableStatement(dialect, table));
	}
	for (const index of table.indexes) {
		await createIndexIfMissing(queryRunner, table.name, index);
	}
	const foreignKeys = [...tenantOrganizationForeignKeys(table.name), ...table.foreignKeys];
	for (const foreignKey of foreignKeys) {
		await addForeignKeyIfMissing(queryRunner, table.name, foreignKey);
	}
}

/**
 * The console's jobs and error log tables: job summary, job control, run requests, worker heartbeats, error groups
 * and their occurrences. New tables only, on PostgreSQL, MySQL and SQLite; a second run issues no DDL.
 */
export class CreateAdminJobsAndErrorsTables1791000029100 implements MigrationInterface {
	name = 'CreateAdminJobsAndErrorsTables1791000029100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, ADMIN_CONSOLE_MIGRATION_LOCK);
		for (const table of ADMIN_JOBS_AND_ERRORS_TABLES) {
			await createTable(queryRunner, table);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, ADMIN_CONSOLE_MIGRATION_LOCK);
		const newestFirst = [...ADMIN_JOBS_AND_ERRORS_TABLES].reverse();
		for (const table of newestFirst) {
			await dropTableIfExists(queryRunner, table.name);
		}
	}
}
