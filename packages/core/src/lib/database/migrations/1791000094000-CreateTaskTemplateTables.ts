import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	addForeignKeyIfMissing,
	createIndexIfMissing,
	dropTableIfExists,
	lockMigrations,
	migrationDialect,
	MigrationDialect,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	quoteIdentifierFor,
	sqliteTenantOrganizationForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '../migration-helpers';

/** One table this migration creates: its own columns per dialect, its indexes and its foreign keys. */
interface ITaskTemplateTableSpec {
	readonly table: string;
	/** The prefix of the names of its base indexes and foreign keys. */
	readonly prefix: string;
	readonly columns: Readonly<Record<MigrationDialect, string>>;
	readonly indexes: readonly MigrationIndexSpec[];
	readonly foreignKeys: readonly MigrationForeignKeySpec[];
}

export const TASK_TEMPLATE_TABLE: ITaskTemplateTableSpec = {
	table: 'task_template',
	prefix: 'task_template',
	columns: {
		postgres: `"kind" character varying(24) NOT NULL, "name" character varying(255) NOT NULL, "description" text, "version" integer NOT NULL DEFAULT 1`,
		mysql: '`kind` varchar(24) NOT NULL, `name` varchar(255) NOT NULL, `description` text NULL, `version` int NOT NULL DEFAULT 1',
		sqlite: `"kind" varchar(24) NOT NULL, "name" varchar(255) NOT NULL, "description" text, "version" integer NOT NULL DEFAULT (1)`
	},
	indexes: [{ name: 'IDX_task_template_organization_kind', columns: ['organizationId', 'kind'] }],
	foreignKeys: []
};

export const TASK_TEMPLATE_TASK_TABLE: ITaskTemplateTableSpec = {
	table: 'task_template_task',
	prefix: 'task_template_task',
	columns: {
		postgres: `"templateId" uuid NOT NULL, "key" character varying(40) NOT NULL, "parentKey" character varying(40), "moduleKey" character varying(40), "title" character varying(255) NOT NULL, "description" text, "issueTypeId" uuid, "offsetDays" integer NOT NULL DEFAULT 0, "durationDays" integer NOT NULL DEFAULT 1, "estimate" numeric(12,2), "weight" numeric(9,4), "isMilestone" boolean NOT NULL DEFAULT false, "assigneeRoleId" uuid, "sortOrder" integer NOT NULL DEFAULT 0`,
		mysql: '`templateId` varchar(36) NOT NULL, `key` varchar(40) NOT NULL, `parentKey` varchar(40) NULL, `moduleKey` varchar(40) NULL, `title` varchar(255) NOT NULL, `description` text NULL, `issueTypeId` varchar(36) NULL, `offsetDays` int NOT NULL DEFAULT 0, `durationDays` int NOT NULL DEFAULT 1, `estimate` decimal(12,2) NULL, `weight` decimal(9,4) NULL, `isMilestone` tinyint NOT NULL DEFAULT 0, `assigneeRoleId` varchar(36) NULL, `sortOrder` int NOT NULL DEFAULT 0',
		sqlite: `"templateId" varchar NOT NULL, "key" varchar(40) NOT NULL, "parentKey" varchar(40), "moduleKey" varchar(40), "title" varchar(255) NOT NULL, "description" text, "issueTypeId" varchar, "offsetDays" integer NOT NULL DEFAULT (0), "durationDays" integer NOT NULL DEFAULT (1), "estimate" numeric(12,2), "weight" numeric(9,4), "isMilestone" boolean NOT NULL DEFAULT (0), "assigneeRoleId" varchar, "sortOrder" integer NOT NULL DEFAULT (0)`
	},
	indexes: [
		{ name: 'UQ_task_template_task_template_key', columns: ['templateId', 'key'], unique: true },
		{ name: 'IDX_task_template_task_issue_type', columns: ['issueTypeId'] },
		{ name: 'IDX_task_template_task_assignee_role', columns: ['assigneeRoleId'] }
	],
	foreignKeys: [
		{
			name: 'FK_task_template_task_template',
			column: 'templateId',
			references: 'task_template',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_task_template_task_issue_type',
			column: 'issueTypeId',
			references: 'issue_type',
			onDelete: 'SET NULL'
		},
		{
			name: 'FK_task_template_task_assignee_role',
			column: 'assigneeRoleId',
			references: 'role',
			onDelete: 'SET NULL'
		}
	]
};

export const TASK_TEMPLATE_DEPENDENCY_TABLE: ITaskTemplateTableSpec = {
	table: 'task_template_dependency',
	prefix: 'task_template_dependency',
	columns: {
		postgres: `"templateId" uuid NOT NULL, "fromKey" character varying(40) NOT NULL, "toKey" character varying(40) NOT NULL, "kind" character varying(2) NOT NULL DEFAULT 'FS', "lagDays" integer NOT NULL DEFAULT 0`,
		mysql: "`templateId` varchar(36) NOT NULL, `fromKey` varchar(40) NOT NULL, `toKey` varchar(40) NOT NULL, `kind` varchar(2) NOT NULL DEFAULT 'FS', `lagDays` int NOT NULL DEFAULT 0",
		sqlite: `"templateId" varchar NOT NULL, "fromKey" varchar(40) NOT NULL, "toKey" varchar(40) NOT NULL, "kind" varchar(2) NOT NULL DEFAULT ('FS'), "lagDays" integer NOT NULL DEFAULT (0)`
	},
	indexes: [
		{
			name: 'UQ_task_template_dependency_template_from_to',
			columns: ['templateId', 'fromKey', 'toKey'],
			unique: true
		}
	],
	foreignKeys: [
		{
			name: 'FK_task_template_dependency_template',
			column: 'templateId',
			references: 'task_template',
			onDelete: 'CASCADE'
		}
	]
};

/** In creation order: a table comes after the tables its foreign keys reference. */
export const TASK_TEMPLATE_TABLES: readonly ITaskTemplateTableSpec[] = [
	TASK_TEMPLATE_TABLE,
	TASK_TEMPLATE_TASK_TABLE,
	TASK_TEMPLATE_DEPENDENCY_TABLE
];

/** The key that serialises concurrent runs of this migration on PostgreSQL. */
const LOCK_KEY = 'gauzy-core:task-template:migrations';

/**
 * Creates the core task templates: `task_template`, its tasks `task_template_task` and the dependencies between them
 * `task_template_dependency`. Project templates and employee onboarding and separation share them; the features
 * that own a kind add their own facts in tables of their own, whose migrations run after this one.
 *
 * Purely additive: three new, empty tables with their indexes and foreign keys; no existing table, column or row is
 * touched. Every statement is guarded (the table, each index and each foreign key is looked for first), so running
 * `up` again issues no DDL and completes a run MySQL stopped half way. `down` drops the three tables, the dependent
 * ones first.
 */
export class CreateTaskTemplateTables1791000094000 implements MigrationInterface {
	name = 'CreateTaskTemplateTables1791000094000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		for (const spec of TASK_TEMPLATE_TABLES) {
			await createTableIfMissing(queryRunner, spec);
			await createIndexes(queryRunner, spec);
			await addForeignKeys(queryRunner, spec);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		const dependentFirst = [...TASK_TEMPLATE_TABLES].reverse();
		for (const spec of dependentFirst) {
			await dropTableIfExists(queryRunner, spec.table);
		}
	}
}

/**
 * Creates the table unless it exists. `IF NOT EXISTS` as well: the API and the worker may boot together, and MySQL
 * takes no migration lock.
 */
async function createTableIfMissing(queryRunner: QueryRunner, spec: ITaskTemplateTableSpec): Promise<void> {
	if (await queryRunner.hasTable(spec.table)) {
		return;
	}
	const dialect = migrationDialect(queryRunner);
	await queryRunner.query(createTableStatement(dialect, spec));
}

function createTableStatement(dialect: MigrationDialect, spec: ITaskTemplateTableSpec): string {
	const table = quoteIdentifierFor(dialect, spec.table);
	const columns = `${tenantOrganizationBaseColumns(dialect)}, ${spec.columns[dialect]}`;
	if (dialect === 'mysql') {
		return `CREATE TABLE IF NOT EXISTS ${table} (${columns}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`;
	}
	if (dialect === 'postgres') {
		const primaryKey = quoteIdentifierFor(dialect, `PK_${spec.prefix}_id`);
		return `CREATE TABLE IF NOT EXISTS ${table} (${columns}, CONSTRAINT ${primaryKey} PRIMARY KEY ("id"))`;
	}
	return `CREATE TABLE IF NOT EXISTS ${table} (${columns}, ${sqliteForeignKeys(spec)})`;
}

/** SQLite declares every foreign key inside `CREATE TABLE`: it cannot add one to an existing table. */
function sqliteForeignKeys(spec: ITaskTemplateTableSpec): string {
	const own = spec.foreignKeys.map((foreignKey) => sqliteForeignKeyClause(foreignKey));
	return [sqliteTenantOrganizationForeignKeys(spec.prefix), ...own].join(', ');
}

function sqliteForeignKeyClause(foreignKey: MigrationForeignKeySpec): string {
	const name = quoteIdentifierFor('sqlite', foreignKey.name);
	const column = quoteIdentifierFor('sqlite', foreignKey.column);
	const references = quoteIdentifierFor('sqlite', foreignKey.references);
	return `CONSTRAINT ${name} FOREIGN KEY (${column}) REFERENCES ${references} ("id") ON DELETE ${foreignKey.onDelete} ON UPDATE NO ACTION`;
}

async function createIndexes(queryRunner: QueryRunner, spec: ITaskTemplateTableSpec): Promise<void> {
	const indexes = [...tenantOrganizationBaseIndexes(spec.prefix), ...spec.indexes];
	for (const index of indexes) {
		await createIndexIfMissing(queryRunner, spec.table, index);
	}
}

/** PostgreSQL and MySQL only: the helper skips SQLite, which declared them with the table. */
async function addForeignKeys(queryRunner: QueryRunner, spec: ITaskTemplateTableSpec): Promise<void> {
	const foreignKeys = [...tenantOrganizationForeignKeys(spec.prefix), ...spec.foreignKeys];
	for (const foreignKey of foreignKeys) {
		await addForeignKeyIfMissing(queryRunner, spec.table, foreignKey);
	}
}
