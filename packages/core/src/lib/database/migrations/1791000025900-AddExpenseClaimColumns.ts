import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	MigrationColumnType,
	MigrationDialect,
	MigrationIndexSpec,
	addColumnIfMissing,
	createIndexIfMissing,
	hasColumn,
	hasIndex,
	lockMigrations,
	migrationDialect,
	quoteIdentifierFor
} from '../migration-helpers';

const EXPENSE = 'expense';

const SHORT_CODE: MigrationColumnType = {
	postgres: 'character varying(16)',
	mysql: 'varchar(16) NULL',
	sqlite: 'varchar(16)'
};

const UUID: MigrationColumnType = { postgres: 'uuid', mysql: 'varchar(36) NULL', sqlite: 'varchar' };

/** The columns this migration adds, in the order it adds them. */
const COLUMNS: ReadonlyArray<readonly [string, MigrationColumnType]> = [
	['approvalState', SHORT_CODE],
	['source', SHORT_CODE],
	['expenseClaimId', UUID]
];

const INDEXES: readonly MigrationIndexSpec[] = [
	{ name: 'IDX_expense_organization_approval_state', columns: ['organizationId', 'approvalState'] },
	{ name: 'IDX_expense_expense_claim', columns: ['expenseClaimId'] }
];

/** The PostgreSQL lock shared by the core migrations written on the migration helpers. */
const LOCK_KEY = 'gauzy-core:migrations';

/**
 * Lets an expense belong to an expense claim: `approvalState` (where the line stands in its approval), `source` (how
 * it came to be recorded) and `expenseClaimId` (the claim that owns it, whose table belongs to a plugin, so there is
 * no foreign key), with the two indexes the expense reads and the claim use.
 *
 * Purely additive, and nothing is backfilled: the three columns are empty on every existing row, which reads as a
 * direct expense, so every list, total and edit answers as before. Each column and index is looked for first, so
 * running `up` again issues no DDL. `down` drops the two indexes and the three columns, and nothing else.
 */
export class AddExpenseClaimColumns1791000025900 implements MigrationInterface {
	name = 'AddExpenseClaimColumns1791000025900';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		if (!(await queryRunner.hasTable(EXPENSE))) {
			return;
		}
		for (const [column, type] of COLUMNS) {
			await addColumnIfMissing(queryRunner, EXPENSE, column, type);
		}
		for (const index of INDEXES) {
			await createIndexIfMissing(queryRunner, EXPENSE, index);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, LOCK_KEY);
		if (!(await queryRunner.hasTable(EXPENSE))) {
			return;
		}
		// The indexes first: SQLite refuses to drop a column an index still names.
		for (const { name } of INDEXES) {
			if (await hasIndex(queryRunner, EXPENSE, name)) {
				await queryRunner.query(dropIndexDdl(dialect, name));
			}
		}
		for (const [column] of [...COLUMNS].reverse()) {
			if (await hasColumn(queryRunner, EXPENSE, column)) {
				const table = quoteIdentifierFor(dialect, EXPENSE);
				await queryRunner.query(`ALTER TABLE ${table} DROP COLUMN ${quoteIdentifierFor(dialect, column)}`);
			}
		}
	}
}

/** MySQL names the table an index is dropped from; the other two name the index alone. */
function dropIndexDdl(dialect: MigrationDialect, name: string): string {
	const index = quoteIdentifierFor(dialect, name);
	return dialect === 'mysql'
		? `DROP INDEX ${index} ON ${quoteIdentifierFor(dialect, EXPENSE)}`
		: `DROP INDEX ${index}`;
}
