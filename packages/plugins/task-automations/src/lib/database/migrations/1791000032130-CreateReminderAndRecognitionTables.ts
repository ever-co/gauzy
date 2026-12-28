import { MigrationInterface, QueryRunner } from 'typeorm';
import {
	addForeignKeyIfMissing,
	createIndexIfMissing,
	dropTableIfExists,
	lockMigrations,
	MigrationColumnType,
	MigrationDialect,
	migrationDialect,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	quoteIdentifierFor,
	sqliteForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '@gauzy/core';

/** One lock for the migrations of the reminders, which every installation runs. */
export const REMINDERS_MIGRATION_LOCK = 'gauzy-reminders:migrations';

interface IColumnSpec {
	readonly name: string;
	readonly type: MigrationColumnType;
	readonly notNull?: boolean;
	/** Written the same way by every dialect, or spelled once per dialect. */
	readonly default?: string | MigrationColumnType;
}

interface ITableSpec {
	readonly name: string;
	readonly columns: readonly IColumnSpec[];
	/** The table's own indexes, besides its tenant and organization ones. */
	readonly indexes: readonly MigrationIndexSpec[];
	/** The table's own foreign keys, besides its tenant and organization ones. */
	readonly foreignKeys: readonly MigrationForeignKeySpec[];
}

const UUID: MigrationColumnType = { postgres: 'uuid', mysql: 'varchar(36)', sqlite: 'varchar' };
const TIMESTAMP: MigrationColumnType = { postgres: 'TIMESTAMP', mysql: 'datetime(6)', sqlite: 'datetime' };
const TEXT: MigrationColumnType = { postgres: 'text', mysql: 'text', sqlite: 'text' };
const INTEGER: MigrationColumnType = { postgres: 'integer', mysql: 'int', sqlite: 'integer' };
const BOOLEAN: MigrationColumnType = { postgres: 'boolean', mysql: 'tinyint', sqlite: 'boolean' };
const FALSE: MigrationColumnType = { postgres: 'false', mysql: '0', sqlite: '(0)' };

function varchar(length: number): MigrationColumnType {
	return { postgres: `character varying(${length})`, mysql: `varchar(${length})`, sqlite: `varchar(${length})` };
}

/** The platform's one generic reminder table: people's reminders, and those features and flows schedule. */
const REMINDER: ITableSpec = {
	name: 'reminder',
	columns: [
		{ name: 'ownerUserId', type: UUID },
		{ name: 'recipientUserId', type: UUID, notNull: true },
		{ name: 'recipientEmployeeId', type: UUID },
		{ name: 'recordType', type: varchar(64) },
		{ name: 'recordId', type: UUID },
		{ name: 'remindAt', type: TIMESTAMP, notNull: true },
		{ name: 'sourceRemindAt', type: TIMESTAMP },
		{ name: 'title', type: varchar(255), notNull: true },
		{ name: 'note', type: TEXT },
		{ name: 'category', type: varchar(64), notNull: true },
		{ name: 'status', type: varchar(16), notNull: true, default: "'PENDING'" },
		{ name: 'sentAt', type: TIMESTAMP },
		{ name: 'timesSet', type: INTEGER, notNull: true, default: '1' },
		{ name: 'source', type: varchar(16), notNull: true },
		{ name: 'sourceKey', type: varchar(160) },
		{ name: 'runId', type: UUID }
	],
	indexes: [
		// Once per source key of a tenant; a person's own reminder has none, and every dialect lets nulls repeat.
		{ name: 'UQ_reminder_source_key', columns: ['tenantId', 'sourceKey'], unique: true },
		{ name: 'IDX_reminder_status_remind_at', columns: ['status', 'remindAt'] },
		{ name: 'IDX_reminder_recipient_status', columns: ['tenantId', 'recipientUserId', 'status'] },
		// A person's list holds the reminders they set for others too.
		{ name: 'IDX_reminder_owner', columns: ['tenantId', 'ownerUserId'] },
		{ name: 'IDX_reminder_record', columns: ['tenantId', 'recordType', 'recordId'] }
	],
	foreignKeys: [
		{ name: 'FK_reminder_recipient_user', column: 'recipientUserId', references: 'user', onDelete: 'CASCADE' }
	]
};

/** Recognitions between colleagues and the points they move. */
const RECOGNITION_ENTRY: ITableSpec = {
	name: 'recognition_entry',
	columns: [
		{ name: 'giverEmployeeId', type: UUID },
		{ name: 'receiverEmployeeId', type: UUID, notNull: true },
		{ name: 'message', type: TEXT, notNull: true },
		{ name: 'points', type: INTEGER, notNull: true, default: '0' },
		{ name: 'recordType', type: varchar(64) },
		{ name: 'recordId', type: UUID },
		{ name: 'isPrivate', type: BOOLEAN, notNull: true, default: FALSE },
		{ name: 'source', type: varchar(16), notNull: true },
		{ name: 'flowId', type: UUID },
		{ name: 'period', type: varchar(7), notNull: true }
	],
	indexes: [
		{ name: 'IDX_recognition_entry_receiver_created', columns: ['tenantId', 'receiverEmployeeId', 'createdAt'] },
		{ name: 'IDX_recognition_entry_giver_period', columns: ['giverEmployeeId', 'period'] },
		{ name: 'IDX_recognition_entry_organization_period', columns: ['organizationId', 'period'] }
	],
	foreignKeys: [
		{ name: 'FK_recognition_entry_giver', column: 'giverEmployeeId', references: 'employee', onDelete: 'SET NULL' },
		{
			name: 'FK_recognition_entry_receiver',
			column: 'receiverEmployeeId',
			references: 'employee',
			onDelete: 'CASCADE'
		}
	]
};

const TABLES: readonly ITableSpec[] = [REMINDER, RECOGNITION_ENTRY];

function defaultClause(dialect: MigrationDialect, value: IColumnSpec['default']): string {
	if (value === undefined) {
		return '';
	}
	if (typeof value === 'string') {
		return ` DEFAULT ${value}`;
	}
	return ` DEFAULT ${value[dialect]}`;
}

function columnDefinition(dialect: MigrationDialect, column: IColumnSpec): string {
	const name = quoteIdentifierFor(dialect, column.name);
	const nullability = column.notNull ? 'NOT NULL' : 'NULL';
	return `${name} ${column.type[dialect]} ${nullability}${defaultClause(dialect, column.default)}`;
}

function foreignKeysOf(table: ITableSpec): MigrationForeignKeySpec[] {
	return [...tenantOrganizationForeignKeys(table.name), ...table.foreignKeys];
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
	// SQLite declares foreign keys in `CREATE TABLE` only.
	return `CREATE TABLE IF NOT EXISTS ${name} (${columns}, ${sqliteForeignKeys(foreignKeysOf(table))})`;
}

async function createTable(queryRunner: QueryRunner, table: ITableSpec): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	const exists = await queryRunner.hasTable(table.name);
	if (!exists) {
		await queryRunner.query(createTableStatement(dialect, table));
	}
	for (const index of [...tenantOrganizationBaseIndexes(table.name), ...table.indexes]) {
		await createIndexIfMissing(queryRunner, table.name, index);
	}
	for (const foreignKey of foreignKeysOf(table)) {
		await addForeignKeyIfMissing(queryRunner, table.name, foreignKey);
	}
}

/**
 * `reminder` and `recognition_entry`: new tables only, on PostgreSQL, MySQL and SQLite; a second run issues no DDL.
 * `RemindersPlugin` lists it on every installation, whatever the deployment switches, so another feature's reminders
 * have their table wherever the port is bound.
 */
export class CreateReminderAndRecognitionTables1791000032130 implements MigrationInterface {
	name = 'CreateReminderAndRecognitionTables1791000032130';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, REMINDERS_MIGRATION_LOCK);
		for (const table of TABLES) {
			await createTable(queryRunner, table);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, REMINDERS_MIGRATION_LOCK);
		for (const table of TABLES) {
			await dropTableIfExists(queryRunner, table.name);
		}
	}
}
