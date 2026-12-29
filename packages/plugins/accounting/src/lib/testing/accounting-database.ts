import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, DataSourceOptions, MigrationInterface } from 'typeorm';
import { MigrationDialect, migrationDialect, quoteIdentifierFor } from '@gauzy/core';

type Row = Record<string, unknown>;
type Migration = new () => MigrationInterface;

/** The platform tables every table of the plugin names, as stand-ins with the one column it references. */
const PLATFORM_TABLES = ['tenant', 'organization'];

const PLATFORM_ID_TYPE: Readonly<Record<MigrationDialect, string>> = {
	postgres: 'uuid',
	mysql: 'varchar(36)',
	sqlite: 'varchar'
};

/** `now` as each dialect states it in a statement. */
const NOW: Readonly<Record<MigrationDialect, string>> = {
	postgres: 'now()',
	mysql: 'NOW(6)',
	sqlite: `datetime('now')`
};

/** A real database with the platform tables the plugin's own tables name, one tenant and one organization. */
export class AccountingDatabase {
	readonly dialect: MigrationDialect;
	readonly tenantId = randomUUID();
	readonly organizationId = randomUUID();
	/** The connections opened beside the first one. */
	private readonly others: DataSource[] = [];

	private constructor(
		readonly dataSource: DataSource,
		/** The folder of a SQLite file; none for a database on a server. */
		private readonly directory?: string
	) {
		this.dialect = migrationDialect(dataSource.createQueryRunner());
	}

	/** A SQLite file of its own, removed when the database is closed. */
	static onSqlite(): Promise<AccountingDatabase> {
		const directory = mkdtempSync(join(tmpdir(), 'gauzy-accounting-'));
		return AccountingDatabase.open(
			{ type: 'better-sqlite3', database: join(directory, 'accounting.sqlite3') },
			directory
		);
	}

	/** An empty, throwaway database on a server, emptied again when it is closed. */
	static onServer(type: 'postgres' | 'mysql', url: string): Promise<AccountingDatabase> {
		return AccountingDatabase.open({ type, url });
	}

	private static async open(options: DataSourceOptions, directory?: string): Promise<AccountingDatabase> {
		const dataSource = await new DataSource(options).initialize();
		const database = new AccountingDatabase(dataSource, directory);
		const created: string[] = [];
		try {
			for (const table of PLATFORM_TABLES) {
				await dataSource.query(
					`CREATE TABLE ${database.quote(table)} (${database.quote('id')} ${PLATFORM_ID_TYPE[database.dialect]} PRIMARY KEY NOT NULL)`
				);
				created.push(table);
			}
			await database.write('tenant', { id: database.tenantId });
			await database.write('organization', { id: database.organizationId });
		} catch (error) {
			// Only what this attempt created: a table that was there before is not this fixture's to drop.
			// The first error is the one to report, whatever the clean-up meets.
			await database.disconnect(created).catch(() => undefined);
			throw error;
		}
		return database;
	}

	/** Disconnects, and removes the SQLite file or, on a server, the platform's tables and the ones given. */
	close(tables: readonly string[]): Promise<void> {
		return this.disconnect([...PLATFORM_TABLES, ...tables]);
	}

	private async disconnect(created: readonly string[]): Promise<void> {
		for (const other of this.others) {
			await other.destroy();
		}
		if (this.directory) {
			await this.dataSource.destroy();
			rmSync(this.directory, { recursive: true, force: true });
			return;
		}
		const dependentFirst = [...created].reverse();
		try {
			for (const table of dependentFirst) {
				await this.dataSource.query(`DROP TABLE IF EXISTS ${this.quote(table)}`);
			}
		} finally {
			await this.dataSource.destroy();
		}
	}

	/** A second connection to the same database. */
	async connect(): Promise<DataSource> {
		const other = await new DataSource(this.dataSource.options).initialize();
		this.others.push(other);
		return other;
	}

	quote(name: string): string {
		return quoteIdentifierFor(this.dialect, name);
	}

	/**
	 * Runs the migrations one after the other as the application does: each in a transaction, between the steps with
	 * which TypeORM turns the foreign keys of SQLite off and on again.
	 */
	async run(direction: 'up' | 'down', migrations: readonly Migration[]): Promise<void> {
		const ordered = direction === 'up' ? migrations : [...migrations].reverse();
		const queryRunner = this.dataSource.createQueryRunner();
		await queryRunner.beforeMigration();
		try {
			for (const migration of ordered) {
				await queryRunner.startTransaction();
				await new migration()[direction](queryRunner);
				await queryRunner.commitTransaction();
			}
		} finally {
			if (queryRunner.isTransactionActive) {
				await queryRunner.rollbackTransaction();
			}
			await queryRunner.afterMigration();
			await queryRunner.release();
		}
	}

	/** Adds an organization to the tenant and answers its id. */
	async addOrganization(): Promise<string> {
		const id = randomUUID();
		await this.write('organization', { id });
		return id;
	}

	/** Inserts a row of the organization and answers its id. */
	async insert(table: string, values: Row): Promise<string> {
		const id = randomUUID();
		await this.write(table, { id, tenantId: this.tenantId, organizationId: this.organizationId, ...values });
		return id;
	}

	private async write(table: string, row: Row): Promise<void> {
		const columns = Object.keys(row).map((column) => this.quote(column));
		const parameters = columns.map((_column, index) => this.parameter(index + 1));
		await this.dataSource.query(
			`INSERT INTO ${this.quote(table)} (${columns.join(', ')}) VALUES (${parameters.join(', ')})`,
			Object.values(row).map((value) => this.bound(value))
		);
	}

	/** Changes one column of one row, on the first connection or on the one given. */
	async update(table: string, id: string, column: string, value: unknown, on = this.dataSource): Promise<void> {
		await on.query(
			`UPDATE ${this.quote(table)} SET ${this.quote(column)} = ${this.parameter(1)} WHERE ${this.quote('id')} = ${this.parameter(2)}`,
			[this.bound(value), id]
		);
	}

	async softDelete(table: string, id: string): Promise<void> {
		await this.dataSource.query(
			`UPDATE ${this.quote(table)} SET ${this.quote('deletedAt')} = ${NOW[this.dialect]} WHERE ${this.quote('id')} = ${this.parameter(1)}`,
			[id]
		);
	}

	async remove(table: string, id: string): Promise<void> {
		await this.dataSource.query(
			`DELETE FROM ${this.quote(table)} WHERE ${this.quote('id')} = ${this.parameter(1)}`,
			[id]
		);
	}

	rows(table: string, columns: readonly string[]): Promise<Row[]> {
		const names = columns.map((column) => this.quote(column)).join(', ');
		return this.dataSource.query(`SELECT ${names} FROM ${this.quote(table)} ORDER BY ${this.quote('createdAt')}`);
	}

	/** The table as the database describes it, or undefined where there is none. */
	async definitionOf(table: string): Promise<string | undefined> {
		if (this.dialect === 'mysql') {
			return this.mysqlDefinitionOf(table);
		}
		const queryRunner = this.dataSource.createQueryRunner();
		try {
			const found = await queryRunner.getTable(table);
			return found && JSON.stringify([found.columns, found.indices, found.foreignKeys, found.uniques]);
		} finally {
			await queryRunner.release();
		}
	}

	private async mysqlDefinitionOf(table: string): Promise<string | undefined> {
		const found: unknown[] = await this.dataSource.query('SHOW TABLES LIKE ?', [table]);
		if (found.length === 0) {
			return undefined;
		}
		const [definition] = await this.dataSource.query(`SHOW CREATE TABLE ${this.quote(table)}`);
		return definition['Create Table'];
	}

	/** The positional parameter at `position` (from 1), as the dialect writes it. */
	private parameter(position: number): string {
		return this.dialect === 'postgres' ? `$${position}` : '?';
	}

	/** SQLite binds no boolean. */
	private bound(value: unknown): unknown {
		return this.dialect === 'sqlite' && typeof value === 'boolean' ? Number(value) : value;
	}
}
