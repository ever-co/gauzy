import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	createIndexIfMissing,
	hasColumn,
	hasIndex,
	lockMigrations,
	MigrationDialect,
	migrationDialect,
	MigrationIndexSpec
} from '@gauzy/core';
import { placeholder, quoter, TAX_MIGRATION_LOCK, withTaxMysqlMigrationLock } from '../migration-support';

/** One column this migration adds: its table, its name, and the `ADD COLUMN` clause that adds it. */
interface ITaxEngineColumn {
	readonly table: string;
	readonly name: string;
	readonly clause: string;
}

/** One `ALTER TABLE` of `ADD_COLUMNS`: the text it starts with, and the columns it adds. */
interface ITaxEngineTableColumns {
	readonly head: string;
	readonly columns: readonly ITaxEngineColumn[];
}

/** One index this migration adds, and its table. */
interface ITaxEngineIndex {
	readonly table: string;
	readonly spec: MigrationIndexSpec;
}

/** `PURCHASE_ORDER_LINE` is 19 characters long, and `tax_line.ownerType` was created 16 wide. */
const OWNER_TYPE_LENGTH = 24;

/**
 * The columns this migration adds, one `ALTER TABLE` per table and database with one `ADD COLUMN` per line. JSON is
 * stored as text on every database. Only the lines whose column is missing run (see `addMissingColumns`), so a
 * second run issues no DDL: PostgreSQL and MySQL add them in one statement per table, and SQLite, which adds one
 * column per statement, runs each line as a statement of its own.
 */
const ADD_COLUMNS: Readonly<Record<MigrationDialect, readonly string[]>> = {
	postgres: [
		`ALTER TABLE "tax_rate"
			ADD COLUMN "calculationBasis" character varying(24) NOT NULL DEFAULT 'NET',
			ADD COLUMN "basisRateCodes" text,
			ADD COLUMN "perUnitMeasure" character varying(16),
			ADD COLUMN "distributionKey" character varying(16),
			ADD COLUMN "costTreatment" character varying(24) NOT NULL DEFAULT 'PAYABLE',
			ADD COLUMN "zeroKind" character varying(24),
			ADD COLUMN "zeroReasonCode" character varying(64),
			ADD COLUMN "isEnabled" boolean NOT NULL DEFAULT true,
			ADD COLUMN "supersededById" uuid,
			ADD COLUMN "sourcePackKey" character varying(64),
			ADD COLUMN "sourcePackVersion" character varying(32),
			ADD COLUMN "isLocallyModified" boolean NOT NULL DEFAULT false`,
		`ALTER TABLE "tax_rate_part"
			ADD COLUMN "recoverablePercent" numeric(9,6) NOT NULL DEFAULT 100,
			ADD COLUMN "legKind" character varying(24)`,
		`ALTER TABLE "tax_regime"
			ADD COLUMN "kind" character varying(24) NOT NULL DEFAULT 'STANDARD',
			ADD COLUMN "taxPointBasis" character varying(16) NOT NULL DEFAULT 'DOCUMENT_DATE',
			ADD COLUMN "legalMention" text,
			ADD COLUMN "defaultForDirection" character varying(8),
			ADD COLUMN "channelIds" text,
			ADD COLUMN "isEnabled" boolean NOT NULL DEFAULT true,
			ADD COLUMN "sourcePackKey" character varying(64),
			ADD COLUMN "sourcePackVersion" character varying(32),
			ADD COLUMN "isLocallyModified" boolean NOT NULL DEFAULT false`,
		`ALTER TABLE "tax_line"
			ADD COLUMN "documentType" character varying(48),
			ADD COLUMN "documentId" uuid,
			ADD COLUMN "lineKind" character varying(16),
			ADD COLUMN "zeroKind" character varying(24),
			ADD COLUMN "organizationCurrency" character varying(3),
			ADD COLUMN "organizationBaseAmount" numeric(20,6),
			ADD COLUMN "organizationAmount" numeric(20,6),
			ADD COLUMN "nonRecoverableAmount" numeric(20,6),
			ADD COLUMN "costAmount" numeric(20,6),
			ADD COLUMN "exchangeRate" numeric(20,10),
			ADD COLUMN "ledgerAccountId" uuid,
			ADD COLUMN "isManual" boolean NOT NULL DEFAULT false,
			ADD COLUMN "overriddenById" uuid,
			ADD COLUMN "overrideReason" text,
			ADD COLUMN "trace" text`
	],
	mysql: [
		`ALTER TABLE \`tax_rate\`
			ADD COLUMN \`calculationBasis\` varchar(24) NOT NULL DEFAULT 'NET',
			ADD COLUMN \`basisRateCodes\` text NULL,
			ADD COLUMN \`perUnitMeasure\` varchar(16) NULL,
			ADD COLUMN \`distributionKey\` varchar(16) NULL,
			ADD COLUMN \`costTreatment\` varchar(24) NOT NULL DEFAULT 'PAYABLE',
			ADD COLUMN \`zeroKind\` varchar(24) NULL,
			ADD COLUMN \`zeroReasonCode\` varchar(64) NULL,
			ADD COLUMN \`isEnabled\` tinyint NOT NULL DEFAULT 1,
			ADD COLUMN \`supersededById\` varchar(36) NULL,
			ADD COLUMN \`sourcePackKey\` varchar(64) NULL,
			ADD COLUMN \`sourcePackVersion\` varchar(32) NULL,
			ADD COLUMN \`isLocallyModified\` tinyint NOT NULL DEFAULT 0`,
		`ALTER TABLE \`tax_rate_part\`
			ADD COLUMN \`recoverablePercent\` decimal(9,6) NOT NULL DEFAULT 100,
			ADD COLUMN \`legKind\` varchar(24) NULL`,
		`ALTER TABLE \`tax_regime\`
			ADD COLUMN \`kind\` varchar(24) NOT NULL DEFAULT 'STANDARD',
			ADD COLUMN \`taxPointBasis\` varchar(16) NOT NULL DEFAULT 'DOCUMENT_DATE',
			ADD COLUMN \`legalMention\` text NULL,
			ADD COLUMN \`defaultForDirection\` varchar(8) NULL,
			ADD COLUMN \`channelIds\` text NULL,
			ADD COLUMN \`isEnabled\` tinyint NOT NULL DEFAULT 1,
			ADD COLUMN \`sourcePackKey\` varchar(64) NULL,
			ADD COLUMN \`sourcePackVersion\` varchar(32) NULL,
			ADD COLUMN \`isLocallyModified\` tinyint NOT NULL DEFAULT 0`,
		`ALTER TABLE \`tax_line\`
			ADD COLUMN \`documentType\` varchar(48) NULL,
			ADD COLUMN \`documentId\` varchar(36) NULL,
			ADD COLUMN \`lineKind\` varchar(16) NULL,
			ADD COLUMN \`zeroKind\` varchar(24) NULL,
			ADD COLUMN \`organizationCurrency\` varchar(3) NULL,
			ADD COLUMN \`organizationBaseAmount\` decimal(20,6) NULL,
			ADD COLUMN \`organizationAmount\` decimal(20,6) NULL,
			ADD COLUMN \`nonRecoverableAmount\` decimal(20,6) NULL,
			ADD COLUMN \`costAmount\` decimal(20,6) NULL,
			ADD COLUMN \`exchangeRate\` decimal(20,10) NULL,
			ADD COLUMN \`ledgerAccountId\` varchar(36) NULL,
			ADD COLUMN \`isManual\` tinyint NOT NULL DEFAULT 0,
			ADD COLUMN \`overriddenById\` varchar(36) NULL,
			ADD COLUMN \`overrideReason\` text NULL,
			ADD COLUMN \`trace\` text NULL`
	],
	sqlite: [
		`ALTER TABLE "tax_rate"
			ADD COLUMN "calculationBasis" varchar(24) NOT NULL DEFAULT ('NET'),
			ADD COLUMN "basisRateCodes" text,
			ADD COLUMN "perUnitMeasure" varchar(16),
			ADD COLUMN "distributionKey" varchar(16),
			ADD COLUMN "costTreatment" varchar(24) NOT NULL DEFAULT ('PAYABLE'),
			ADD COLUMN "zeroKind" varchar(24),
			ADD COLUMN "zeroReasonCode" varchar(64),
			ADD COLUMN "isEnabled" boolean NOT NULL DEFAULT (1),
			ADD COLUMN "supersededById" varchar,
			ADD COLUMN "sourcePackKey" varchar(64),
			ADD COLUMN "sourcePackVersion" varchar(32),
			ADD COLUMN "isLocallyModified" boolean NOT NULL DEFAULT (0)`,
		`ALTER TABLE "tax_rate_part"
			ADD COLUMN "recoverablePercent" numeric(9,6) NOT NULL DEFAULT (100),
			ADD COLUMN "legKind" varchar(24)`,
		`ALTER TABLE "tax_regime"
			ADD COLUMN "kind" varchar(24) NOT NULL DEFAULT ('STANDARD'),
			ADD COLUMN "taxPointBasis" varchar(16) NOT NULL DEFAULT ('DOCUMENT_DATE'),
			ADD COLUMN "legalMention" text,
			ADD COLUMN "defaultForDirection" varchar(8),
			ADD COLUMN "channelIds" text,
			ADD COLUMN "isEnabled" boolean NOT NULL DEFAULT (1),
			ADD COLUMN "sourcePackKey" varchar(64),
			ADD COLUMN "sourcePackVersion" varchar(32),
			ADD COLUMN "isLocallyModified" boolean NOT NULL DEFAULT (0)`,
		`ALTER TABLE "tax_line"
			ADD COLUMN "documentType" varchar(48),
			ADD COLUMN "documentId" varchar,
			ADD COLUMN "lineKind" varchar(16),
			ADD COLUMN "zeroKind" varchar(24),
			ADD COLUMN "organizationCurrency" varchar(3),
			ADD COLUMN "organizationBaseAmount" numeric(20,6),
			ADD COLUMN "organizationAmount" numeric(20,6),
			ADD COLUMN "nonRecoverableAmount" numeric(20,6),
			ADD COLUMN "costAmount" numeric(20,6),
			ADD COLUMN "exchangeRate" numeric(20,10),
			ADD COLUMN "ledgerAccountId" varchar,
			ADD COLUMN "isManual" boolean NOT NULL DEFAULT (0),
			ADD COLUMN "overriddenById" varchar,
			ADD COLUMN "overrideReason" text,
			ADD COLUMN "trace" text`
	]
};

/** An identifier as the statements above quote it, without its quotes. */
function unquoted(identifier: string): string {
	return identifier.replace(/["`]/g, '');
}

/** The columns of one `ALTER TABLE` above, each with its own `ADD COLUMN` clause. */
function tableColumnsOf(alterTable: string): ITaxEngineTableColumns {
	const lines = alterTable.split('\n').map((line) => line.trim());
	const head = lines[0];
	const table = unquoted(head.replace('ALTER TABLE ', ''));
	const columns = lines.slice(1).map((line) => {
		const clause = line.replace(/,$/, '');
		const name = unquoted(clause.split(' ')[2]);
		return { table, name, clause };
	});
	return { head, columns };
}

function addedTables(dialect: MigrationDialect): ITaxEngineTableColumns[] {
	return ADD_COLUMNS[dialect].map(tableColumnsOf);
}

function addedColumns(dialect: MigrationDialect): ITaxEngineColumn[] {
	return addedTables(dialect).flatMap((tableColumns) => tableColumns.columns);
}

const DEFAULT_REGIME_PREDICATE = `"defaultForDirection" IS NOT NULL AND "deletedAt" IS NULL`;
const DOCUMENT_TAX_LINE_PREDICATE = `"documentId" IS NOT NULL`;

const INDEXES: readonly ITaxEngineIndex[] = [
	{
		table: 'tax_regime',
		spec: {
			// One default regime per organization and direction. MySQL has no partial index, so there it is a plain
			// index and the regime service keeps the rule. null-exempt: organizationId, as `UQ_tax_regime_org_code`
			// reads it: a regime of no organization is the default of none.
			name: 'UQ_tax_regime_org_default_direction',
			columns: ['organizationId', 'defaultForDirection'],
			unique: true,
			where: { postgres: DEFAULT_REGIME_PREDICATE, sqlite: DEFAULT_REGIME_PREDICATE }
		}
	},
	{
		table: 'tax_line',
		spec: {
			// The tax lines of one document. A cart or an order line names no document, so its rows stay out.
			name: 'IDX_tax_line_document',
			columns: ['tenantId', 'organizationId', 'documentType', 'documentId'],
			where: { postgres: DOCUMENT_TAX_LINE_PREDICATE, sqlite: DOCUMENT_TAX_LINE_PREDICATE }
		}
	}
];

/**
 * Adds the tax engine's columns to `tax_rate`, `tax_rate_part`, `tax_regime` and the kernel's `tax_line`, as this
 * package's earlier migrations add theirs, and widens `tax_line.ownerType` so the longer owner types fit.
 *
 * Every column is nullable or has a default that reads as today: a rate is applied to its net, is payable and
 * enabled; a part is fully recoverable; a regime is standard, reportable at the document date and enabled; a tax
 * line is not a manual one. Widening a `varchar` keeps every value.
 *
 * The one data step fills `tax_rate.calculationBasis` from the two columns that say it today, and writes nothing
 * else (see `backfillCalculationBasis`).
 *
 * Idempotent: every column and index is probed first, the owner type is widened only while it is narrower, and the
 * backfill writes only rows still at the default.
 */
export class AddTaxEngineColumns1791000078110 implements MigrationInterface {
	name = 'AddTaxEngineColumns1791000078110';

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

	/** `tax_line.ownerType` stays wide: narrowing it would refuse, or on MySQL cut, a longer owner type written since. */
	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		await lockMigrations(queryRunner, TAX_MIGRATION_LOCK);

		switch (migrationDialect(queryRunner)) {
			case 'sqlite':
				await this.sqliteDownQueryRunner(queryRunner);
				break;
			case 'postgres':
				await this.postgresDownQueryRunner(queryRunner);
				break;
			case 'mysql':
				await this.mysqlDownQueryRunner(queryRunner);
				break;
		}
	}

	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await addTaxEngineColumns(queryRunner, 'postgres');
	}

	public async postgresDownQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await removeTaxEngineColumns(queryRunner, 'postgres');
	}

	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await addTaxEngineColumns(queryRunner, 'sqlite');
	}

	public async sqliteDownQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await removeTaxEngineColumns(queryRunner, 'sqlite');
	}

	/**
	 * `lockMigrations` takes no lock on MySQL, which has no transactional DDL either, so without this named lock two
	 * processes could both find a column missing and both add it.
	 */
	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await withTaxMysqlMigrationLock(queryRunner, () => addTaxEngineColumns(queryRunner, 'mysql'));
	}

	public async mysqlDownQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await withTaxMysqlMigrationLock(queryRunner, () => removeTaxEngineColumns(queryRunner, 'mysql'));
	}
}

async function addTaxEngineColumns(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	for (const tableColumns of addedTables(dialect)) {
		await addMissingColumns(queryRunner, dialect, tableColumns);
	}
	for (const index of INDEXES) {
		await createIndexIfMissing(queryRunner, index.table, index.spec);
	}
	await widenTaxLineOwnerType(queryRunner, dialect);
	await backfillCalculationBasis(queryRunner, dialect);
}

async function removeTaxEngineColumns(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	for (const index of INDEXES) {
		await dropIndexIfPresent(queryRunner, dialect, index);
	}
	for (const column of addedColumns(dialect)) {
		await dropColumnIfPresent(queryRunner, dialect, column);
	}
}

/**
 * The probes and the statements do not race: PostgreSQL and MySQL run this under the package's lock, and SQLite has
 * one writer.
 */
async function addMissingColumns(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	tableColumns: ITaxEngineTableColumns
): Promise<void> {
	const clauses = await missingColumnClauses(queryRunner, tableColumns.columns);
	if (dialect === 'sqlite') {
		for (const clause of clauses) {
			await queryRunner.query(`${tableColumns.head} ${clause}`);
		}
		return;
	}
	const hasMissingColumns = clauses.length > 0;
	if (!hasMissingColumns) {
		return;
	}
	await queryRunner.query(`${tableColumns.head} ${clauses.join(', ')}`);
}

/** The `ADD COLUMN` clauses of the columns the table does not have yet. */
async function missingColumnClauses(queryRunner: QueryRunner, columns: readonly ITaxEngineColumn[]): Promise<string[]> {
	const clauses: string[] = [];
	for (const column of columns) {
		const isPresent = await hasColumn(queryRunner, column.table, column.name);
		if (!isPresent) {
			clauses.push(column.clause);
		}
	}
	return clauses;
}

/** SQLite enforces no declared length, and the kernel's SQLite table declares none, so it has nothing to widen. */
async function widenTaxLineOwnerType(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	if (dialect === 'sqlite') {
		return;
	}
	const length = await ownerTypeLength(queryRunner, dialect);
	// A column with no declared length is unbounded already, so it is never narrowed to one.
	const hasNoLength = length === null;
	if (hasNoLength) {
		return;
	}
	const isWideEnough = length >= OWNER_TYPE_LENGTH;
	if (isWideEnough) {
		return;
	}
	const c = quoter(dialect);
	if (dialect === 'postgres') {
		await queryRunner.query(
			`ALTER TABLE ${c('tax_line')} ALTER COLUMN ${c('ownerType')} TYPE character varying(${OWNER_TYPE_LENGTH})`
		);
		return;
	}
	// MySQL's MODIFY replaces the whole definition, so it restates the column as the kernel created it.
	await queryRunner.query(
		`ALTER TABLE ${c('tax_line')} MODIFY ${c('ownerType')} varchar(${OWNER_TYPE_LENGTH}) NOT NULL DEFAULT 'CART_LINE'`
	);
}

/** The declared length of `tax_line.ownerType`, or null when it declares none. */
async function ownerTypeLength(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<number | null> {
	let rows: Array<{ length: number | string | null }>;
	if (dialect === 'postgres') {
		rows = await queryRunner.query(
			`SELECT character_maximum_length AS "length" FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
			['tax_line', 'ownerType']
		);
	} else {
		rows = await queryRunner.query(
			'SELECT CHARACTER_MAXIMUM_LENGTH AS `length` FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
			['tax_line', 'ownerType']
		);
	}
	const length = rows[0]?.length;
	if (length === undefined || length === null) {
		return null;
	}
	return Number(length);
}

/**
 * Today a rate says what it is applied to through two columns: a fixed-amount rate is applied per unit, and a
 * compound one to the running total. A rate that is both is taken as per unit, the arithmetic its amount type
 * declares; its `isCompound` stays as it is. Every row is written, soft-deleted ones too, since the recover routes
 * restore them; only rows still at the default are, so a second run changes nothing.
 *
 * One statement reads both columns of each row, so a rate the running API changes meanwhile gets the basis of one
 * of its two states, never one taken from each.
 *
 * MySQL refreshes `updatedAt` on every row an `UPDATE` changes unless the statement assigns it, so the statement
 * assigns it its own value: the backfill writes only the new column.
 */
async function backfillCalculationBasis(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	const c = quoter(dialect);
	const p = (index: number) => placeholder(dialect, index);
	const fixedFirstBasis = `CASE WHEN ${c('amountType')} = ${p(1)} THEN ${p(2)} ELSE ${p(3)} END`;
	const isFixedOrCompound = `(${c('amountType')} = ${p(5)} OR ${c('isCompound')} = TRUE)`;
	await queryRunner.query(
		`UPDATE ${c('tax_rate')} SET ${c('calculationBasis')} = ${fixedFirstBasis}, ${c('updatedAt')} = ${c('updatedAt')}
		 WHERE ${c('calculationBasis')} = ${p(4)} AND ${isFixedOrCompound}`,
		['FIXED', 'PER_UNIT', 'RUNNING_TOTAL', 'NET', 'FIXED']
	);
}

async function dropIndexIfPresent(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	index: ITaxEngineIndex
): Promise<void> {
	const isPresent = await hasIndex(queryRunner, index.table, index.spec.name);
	if (!isPresent) {
		return;
	}
	const c = quoter(dialect);
	if (dialect === 'mysql') {
		await queryRunner.query(`DROP INDEX ${c(index.spec.name)} ON ${c(index.table)}`);
		return;
	}
	await queryRunner.query(`DROP INDEX ${c(index.spec.name)}`);
}

async function dropColumnIfPresent(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	column: ITaxEngineColumn
): Promise<void> {
	const isPresent = await hasColumn(queryRunner, column.table, column.name);
	if (!isPresent) {
		return;
	}
	const c = quoter(dialect);
	await queryRunner.query(`ALTER TABLE ${c(column.table)} DROP COLUMN ${c(column.name)}`);
}
