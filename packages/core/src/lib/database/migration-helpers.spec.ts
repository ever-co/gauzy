import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import {
	addColumnIfMissing,
	addForeignKeyIfMissing,
	createIndexIfMissing,
	databaseScopedMysqlLockName,
	dropTableIfExists,
	hasColumn,
	hasConstraint,
	hasIndex,
	lockMigrations,
	migrationDialect,
	quoteIdentifierFor,
	rebuildSqliteTable,
	sqliteForeignKeys,
	sqliteTenantOrganizationForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys,
	withDatabaseScopedMysqlLock,
	withMysqlNamedLock,
	MYSQL_MIGRATION_LOCK_TIMEOUT_SECONDS
} from './migration-helpers';

/** A runner for a dialect this machine has no server for: it records each statement and answers every probe "absent". */
function recordingRunner(type: string): { queryRunner: QueryRunner; statements: string[] } {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		query: async (sql: string) => {
			statements.push(sql);
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

/**
 * A PostgreSQL runner inside a transaction, as the server behaves: after a failed statement every statement but
 * `ROLLBACK TO SAVEPOINT` is refused with 25P02 until the transaction is rolled back to a savepoint.
 */
function postgresTransactionRunner(ddlError: Error, presentAfterFailure: boolean) {
	const statements: string[] = [];
	let aborted = false;
	let failed = false;
	const queryRunner = {
		connection: { options: { type: 'postgres' } },
		isTransactionActive: true,
		query: async (sql: string) => {
			statements.push(sql);
			if (sql.startsWith('ROLLBACK TO SAVEPOINT')) {
				aborted = false;
				return [];
			}
			if (aborted) {
				throw new Error('current transaction is aborted, commands ignored until end of transaction block');
			}
			if (sql.startsWith('CREATE') || sql.startsWith('ALTER')) {
				aborted = true;
				failed = true;
				throw ddlError;
			}
			if (sql.startsWith('SELECT 1') && failed && presentAfterFailure) {
				return [{ '?column?': 1 }];
			}
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

describe('migration helpers', () => {
	describe('migrationDialect', () => {
		it.each([
			['postgres', 'postgres'],
			['sqlite', 'sqlite'],
			['better-sqlite3', 'sqlite'],
			['sqljs', 'sqlite'],
			['mysql', 'mysql'],
			['mariadb', 'mysql']
		])('reads the %s driver as %s', (type, dialect) => {
			expect(migrationDialect(recordingRunner(type).queryRunner)).toBe(dialect);
		});

		it('refuses a driver Gauzy does not support', () => {
			expect(() => migrationDialect(recordingRunner('mongodb').queryRunner)).toThrow(
				'Unsupported database: mongodb'
			);
		});
	});

	describe('quoteIdentifierFor', () => {
		it('uses backticks on MySQL and double quotes on PostgreSQL and SQLite', () => {
			expect(quoteIdentifierFor('mysql', 'purchase_order')).toBe('`purchase_order`');
			expect(quoteIdentifierFor('postgres', 'purchase_order')).toBe('"purchase_order"');
			expect(quoteIdentifierFor('sqlite', 'purchase_order')).toBe('"purchase_order"');
		});

		it('doubles a delimiter that is part of the name', () => {
			expect(quoteIdentifierFor('postgres', 'order"archive')).toBe('"order""archive"');
			expect(quoteIdentifierFor('mysql', 'order`archive')).toBe('`order``archive`');
		});
	});

	describe('withMysqlNamedLock', () => {
		/** A MySQL runner that answers GET_LOCK with `acquired` and records every statement with its parameters. */
		function mysqlRunner(acquired: number): { queryRunner: QueryRunner; statements: unknown[][] } {
			const statements: unknown[][] = [];
			const queryRunner = {
				connection: { options: { type: 'mysql' } },
				query: async (sql: string, parameters?: unknown[]) => {
					statements.push([sql, parameters]);
					if (sql.startsWith('SELECT GET_LOCK')) {
						return [{ acquired }];
					}
					return [];
				}
			} as unknown as QueryRunner;
			return { queryRunner, statements };
		}

		it('runs the work between GET_LOCK and RELEASE_LOCK on MySQL, and answers what it answers', async () => {
			const { queryRunner, statements } = mysqlRunner(1);

			const answer = await withMysqlNamedLock(queryRunner, 'gauzy-acme:migrations', async () => {
				await queryRunner.query('INSERT INTO `acme` (`id`) VALUES (?)', ['a']);
				return 'written';
			});

			expect(answer).toBe('written');
			expect(statements).toEqual([
				[
					'SELECT GET_LOCK(?, ?) AS `acquired`',
					['gauzy-acme:migrations', MYSQL_MIGRATION_LOCK_TIMEOUT_SECONDS]
				],
				['INSERT INTO `acme` (`id`) VALUES (?)', ['a']],
				['SELECT RELEASE_LOCK(?)', ['gauzy-acme:migrations']]
			]);
		});

		it('releases the lock when the work fails, and keeps the work error', async () => {
			const { queryRunner, statements } = mysqlRunner(1);
			const failure = new Error('duplicate entry');

			await expect(
				withMysqlNamedLock(queryRunner, 'gauzy-acme:migrations', async () => {
					throw failure;
				})
			).rejects.toBe(failure);
			expect(statements[statements.length - 1]).toEqual(['SELECT RELEASE_LOCK(?)', ['gauzy-acme:migrations']]);
		});

		it('refuses to run the work when another process keeps the lock past the timeout', async () => {
			const { queryRunner, statements } = mysqlRunner(0);
			const work = jest.fn(async () => 'written');

			await expect(withMysqlNamedLock(queryRunner, 'gauzy-acme:migrations', work)).rejects.toThrow(
				/gauzy-acme:migrations/
			);
			expect(work).not.toHaveBeenCalled();
			expect(statements).toHaveLength(1);
		});

		it.each(['postgres', 'better-sqlite3'])('runs the work at once on %s, with no lock statement', async (type) => {
			const { queryRunner, statements } = recordingRunner(type);

			expect(await withMysqlNamedLock(queryRunner, 'gauzy-acme:migrations', async () => 'written')).toBe(
				'written'
			);
			expect(statements).toEqual([]);
		});
	});

	describe('databaseScopedMysqlLockName', () => {
		const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

		it('names the lock after the key and a digest of the database', () => {
			expect(databaseScopedMysqlLockName('gauzy-acme:migrations', 'gauzy_acme')).toBe(
				`gauzy-acme:migrations:${sha256('gauzy_acme').slice(0, 40)}`
			);
		});

		it('gives each database its own lock, and one database always the same', () => {
			const acme = databaseScopedMysqlLockName('gauzy-acme:migrations', 'gauzy_acme');

			expect(databaseScopedMysqlLockName('gauzy-acme:migrations', 'gauzy_globex')).not.toBe(acme);
			expect(databaseScopedMysqlLockName('gauzy-acme:migrations', 'gauzy_acme')).toBe(acme);
		});

		it('cuts the digest so a long key still names a lock under 64 characters', () => {
			const name = databaseScopedMysqlLockName('gauzy-organization-structure:migrations', 'gauzy_'.repeat(20));

			expect(name).toBe(`gauzy-organization-structure:migrations:${sha256('gauzy_'.repeat(20)).slice(0, 23)}`);
			expect(name.length).toBeLessThan(64);
		});

		it('refuses a key that leaves too little room for the digest', () => {
			expect(() => databaseScopedMysqlLockName(`gauzy-${'a'.repeat(50)}:migrations`, 'gauzy_acme')).toThrow(
				/too long/
			);
		});
	});

	describe('withDatabaseScopedMysqlLock', () => {
		/** A MySQL runner on `database` that grants GET_LOCK and records every statement with its parameters. */
		function mysqlRunner(database: string): { queryRunner: QueryRunner; statements: unknown[][] } {
			const statements: unknown[][] = [];
			const queryRunner = {
				connection: { options: { type: 'mysql' } },
				query: async (sql: string, parameters?: unknown[]) => {
					statements.push([sql, parameters]);
					if (sql.startsWith('SELECT DATABASE()')) {
						return [{ database }];
					}
					if (sql.startsWith('SELECT GET_LOCK')) {
						return [{ acquired: 1 }];
					}
					return [];
				}
			} as unknown as QueryRunner;
			return { queryRunner, statements };
		}

		it("runs the work under the lock of the session's database, and answers what it answers", async () => {
			const { queryRunner, statements } = mysqlRunner('gauzy_acme');
			const name = databaseScopedMysqlLockName('gauzy-acme:migrations', 'gauzy_acme');

			const answer = await withDatabaseScopedMysqlLock(queryRunner, 'gauzy-acme:migrations', async () => {
				await queryRunner.query('INSERT INTO `acme` (`id`) VALUES (?)', ['a']);
				return 'written';
			});

			expect(answer).toBe('written');
			expect(statements).toEqual([
				['SELECT DATABASE() AS `database`', undefined],
				['SELECT GET_LOCK(?, ?) AS `acquired`', [name, MYSQL_MIGRATION_LOCK_TIMEOUT_SECONDS]],
				['INSERT INTO `acme` (`id`) VALUES (?)', ['a']],
				['SELECT RELEASE_LOCK(?)', [name]]
			]);
		});

		it('takes another lock on another database of the same server', async () => {
			const acme = mysqlRunner('gauzy_acme');
			const globex = mysqlRunner('gauzy_globex');
			const lockOf = (statements: unknown[][]) => statements[1][1];

			await withDatabaseScopedMysqlLock(acme.queryRunner, 'gauzy-acme:migrations', async () => 'written');
			await withDatabaseScopedMysqlLock(globex.queryRunner, 'gauzy-acme:migrations', async () => 'written');

			expect(lockOf(globex.statements)).not.toEqual(lockOf(acme.statements));
		});

		it('releases the lock when the work fails, and keeps the work error', async () => {
			const { queryRunner, statements } = mysqlRunner('gauzy_acme');
			const name = databaseScopedMysqlLockName('gauzy-acme:migrations', 'gauzy_acme');
			const failure = new Error('duplicate entry');

			await expect(
				withDatabaseScopedMysqlLock(queryRunner, 'gauzy-acme:migrations', async () => {
					throw failure;
				})
			).rejects.toBe(failure);
			expect(statements[statements.length - 1]).toEqual(['SELECT RELEASE_LOCK(?)', [name]]);
		});

		it.each(['postgres', 'better-sqlite3'])('runs the work at once on %s, with no statement', async (type) => {
			const { queryRunner, statements } = recordingRunner(type);

			expect(await withDatabaseScopedMysqlLock(queryRunner, 'gauzy-acme:migrations', async () => 'written')).toBe(
				'written'
			);
			expect(statements).toEqual([]);
		});
	});

	describe('DDL inside a PostgreSQL transaction', () => {
		const spec = { name: 'IDX_purchase_order_number', columns: ['number'] };

		it('accepts an index another process created, after rolling back to the savepoint', async () => {
			const { queryRunner, statements } = postgresTransactionRunner(new Error('relation already exists'), true);

			await createIndexIfMissing(queryRunner, 'purchase_order', spec);

			expect(statements.filter((sql) => /SAVEPOINT/.test(sql))).toEqual([
				expect.stringMatching(/^SAVEPOINT gauzy_migration_ddl_\d+$/),
				expect.stringMatching(/^ROLLBACK TO SAVEPOINT gauzy_migration_ddl_\d+$/),
				expect.stringMatching(/^RELEASE SAVEPOINT gauzy_migration_ddl_\d+$/)
			]);
		});

		it('reports the statement’s own error when the object is still missing', async () => {
			const { queryRunner } = postgresTransactionRunner(
				new Error('permission denied for table purchase_order'),
				false
			);

			await expect(
				addColumnIfMissing(queryRunner, 'purchase_order', 'vendorReference', {
					postgres: 'varchar',
					mysql: 'varchar(255) NULL',
					sqlite: 'varchar'
				})
			).rejects.toThrow('permission denied for table purchase_order');
		});

		it('releases the savepoint when the statement succeeds', async () => {
			const statements: string[] = [];
			const queryRunner = {
				connection: { options: { type: 'postgres' } },
				isTransactionActive: true,
				query: async (sql: string) => {
					statements.push(sql);
					return [];
				}
			} as unknown as QueryRunner;

			await addForeignKeyIfMissing(queryRunner, 'purchase_order', {
				name: 'FK_purchase_order_tenant',
				column: 'tenantId',
				references: 'tenant',
				onDelete: 'CASCADE'
			});

			expect(statements.slice(-3)).toEqual([
				expect.stringMatching(/^SAVEPOINT /),
				expect.stringMatching(/^ALTER TABLE "purchase_order" ADD CONSTRAINT/),
				expect.stringMatching(/^RELEASE SAVEPOINT /)
			]);
		});

		it('takes no savepoint outside a transaction', async () => {
			const { queryRunner, statements } = recordingRunner('postgres');

			await createIndexIfMissing(queryRunner, 'purchase_order', spec);

			expect(statements.some((sql) => /SAVEPOINT/.test(sql))).toBe(false);
		});
	});

	describe('on PostgreSQL and MySQL', () => {
		it('takes the advisory lock of the named set on PostgreSQL', async () => {
			const { queryRunner } = recordingRunner('postgres');
			const query = jest.spyOn(queryRunner, 'query');

			await lockMigrations(queryRunner, 'gauzy-procurement:migrations');

			expect(query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [
				'gauzy-procurement:migrations'
			]);
		});

		it('takes no lock on MySQL', async () => {
			const { queryRunner, statements } = recordingRunner('mysql');

			await lockMigrations(queryRunner, 'gauzy-procurement:migrations');

			expect(statements).toEqual([]);
		});

		it('creates a partial unique index as a plain index on MySQL, which has no partial indexes', async () => {
			const { queryRunner, statements } = recordingRunner('mysql');

			await createIndexIfMissing(queryRunner, 'purchase_order', {
				name: 'UQ_purchase_order_number',
				columns: ['organizationId', 'number'],
				unique: true,
				where: { postgres: '"deletedAt" IS NULL', sqlite: '"deletedAt" IS NULL' }
			});

			expect(statements[statements.length - 1]).toBe(
				'CREATE INDEX `UQ_purchase_order_number` ON `purchase_order` (`organizationId`, `number`)'
			);
		});

		it('keeps the predicate of a partial unique index on PostgreSQL', async () => {
			const { queryRunner, statements } = recordingRunner('postgres');

			await createIndexIfMissing(queryRunner, 'purchase_order', {
				name: 'UQ_purchase_order_number',
				columns: ['organizationId', 'number'],
				unique: true,
				where: { postgres: '"deletedAt" IS NULL', sqlite: '"deletedAt" IS NULL' }
			});

			expect(statements[statements.length - 1]).toBe(
				'CREATE UNIQUE INDEX "UQ_purchase_order_number" ON "purchase_order" ("organizationId", "number") WHERE "deletedAt" IS NULL'
			);
		});

		it('adds a missing foreign key on PostgreSQL', async () => {
			const { queryRunner, statements } = recordingRunner('postgres');

			await addForeignKeyIfMissing(queryRunner, 'purchase_order', {
				name: 'FK_purchase_order_tenant',
				column: 'tenantId',
				references: 'tenant',
				onDelete: 'CASCADE'
			});

			expect(statements[statements.length - 1]).toBe(
				'ALTER TABLE "purchase_order" ADD CONSTRAINT "FK_purchase_order_tenant" FOREIGN KEY ("tenantId") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE NO ACTION'
			);
		});

		it('adds a foreign key with the update rule it states, on MySQL', async () => {
			const { queryRunner, statements } = recordingRunner('mysql');

			await addForeignKeyIfMissing(queryRunner, 'purchase_order', {
				name: 'FK_purchase_order_organization',
				column: 'organizationId',
				references: 'organization',
				onDelete: 'CASCADE',
				onUpdate: 'CASCADE'
			});

			expect(statements[statements.length - 1]).toBe(
				'ALTER TABLE `purchase_order` ADD CONSTRAINT `FK_purchase_order_organization` FOREIGN KEY (`organizationId`) REFERENCES `organization`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
			);
		});

		it('adds a foreign key that refuses deleting a referenced row on MySQL', async () => {
			const { queryRunner, statements } = recordingRunner('mysql');

			await addForeignKeyIfMissing(queryRunner, 'purchase_order_line', {
				name: 'FK_purchase_order_line_variant',
				column: 'variantId',
				references: 'product_variant',
				onDelete: 'RESTRICT'
			});

			expect(statements[statements.length - 1]).toBe(
				'ALTER TABLE `purchase_order_line` ADD CONSTRAINT `FK_purchase_order_line_variant` FOREIGN KEY (`variantId`) REFERENCES `product_variant`(`id`) ON DELETE RESTRICT ON UPDATE NO ACTION'
			);
		});
	});

	describe('on SQLite', () => {
		let dataSource: DataSource;
		let queryRunner: QueryRunner;
		let dbPath: string;

		const tableNames = async (): Promise<string[]> =>
			(await dataSource.query(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)).map(
				(row: { name: string }) => row.name
			);

		beforeEach(async () => {
			dbPath = path.join(
				os.tmpdir(),
				`gauzy-migration-helpers-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
			);
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: dbPath,
				synchronize: false,
				logging: false
			});
			await dataSource.initialize();
			await dataSource.query('PRAGMA foreign_keys = ON');
			await dataSource.query('CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)');
			await dataSource.query('CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)');
			await dataSource.query('CREATE TABLE "vendor_note" ("id" varchar PRIMARY KEY NOT NULL, "text" varchar)');
			queryRunner = dataSource.createQueryRunner();
		});

		afterEach(async () => {
			await queryRunner?.release();
			if (dataSource?.isInitialized) {
				await dataSource.destroy();
			}
			fs.rmSync(dbPath, { force: true });
		});

		it('reads the connection as SQLite', () => {
			expect(migrationDialect(queryRunner)).toBe('sqlite');
		});

		it('takes no lock', async () => {
			const query = jest.spyOn(queryRunner, 'query');

			await lockMigrations(queryRunner, 'gauzy-procurement:migrations');

			expect(query).not.toHaveBeenCalled();
		});

		it('finds the columns a table has and no other', async () => {
			expect(await hasColumn(queryRunner, 'vendor_note', 'text')).toBe(true);
			expect(await hasColumn(queryRunner, 'vendor_note', 'author')).toBe(false);
			expect(await hasColumn(queryRunner, 'missing_table', 'text')).toBe(false);
		});

		it('finds a generated column, and a column or index spelled in another ASCII case, as SQLite does', async () => {
			await dataSource.query(
				`CREATE TABLE "vendor_total" ("id" varchar PRIMARY KEY NOT NULL, "net" integer, "gross" integer GENERATED ALWAYS AS ("net" * 2) VIRTUAL)`
			);
			await dataSource.query('CREATE INDEX "IDX_vendor_note_text" ON "vendor_note" ("text")');

			expect(await hasColumn(queryRunner, 'vendor_total', 'gross')).toBe(true);
			expect(await hasColumn(queryRunner, 'vendor_note', 'TEXT')).toBe(true);
			expect(await hasIndex(queryRunner, 'VENDOR_NOTE', 'idx_vendor_note_text')).toBe(true);
		});

		it('adds a column once, then leaves it alone', async () => {
			const type = { postgres: 'varchar', mysql: 'varchar(255) NULL', sqlite: 'varchar' };

			await addColumnIfMissing(queryRunner, 'vendor_note', 'author', type);
			await addColumnIfMissing(queryRunner, 'vendor_note', 'author', type);

			expect(await hasColumn(queryRunner, 'vendor_note', 'author')).toBe(true);
			const columns = await dataSource.query(`PRAGMA table_info("vendor_note")`);
			expect(columns.filter((column: { name: string }) => column.name === 'author')).toHaveLength(1);
		});

		it('finds an index by table and name', async () => {
			await dataSource.query('CREATE INDEX "IDX_vendor_note_text" ON "vendor_note" ("text")');

			expect(await hasIndex(queryRunner, 'vendor_note', 'IDX_vendor_note_text')).toBe(true);
			expect(await hasIndex(queryRunner, 'vendor_note', 'IDX_vendor_note_author')).toBe(false);
			expect(await hasIndex(queryRunner, 'tenant', 'IDX_vendor_note_text')).toBe(false);
		});

		it('creates an index once, so a second run issues no DDL', async () => {
			const spec = { name: 'IDX_vendor_note_text', columns: ['text'] };

			await createIndexIfMissing(queryRunner, 'vendor_note', spec);
			const query = jest.spyOn(queryRunner, 'query');
			await createIndexIfMissing(queryRunner, 'vendor_note', spec);

			expect(await hasIndex(queryRunner, 'vendor_note', 'IDX_vendor_note_text')).toBe(true);
			const ddl = query.mock.calls.filter(([sql]) => String(sql).startsWith('CREATE'));
			expect(ddl).toEqual([]);
		});

		it('enforces a partial unique index only on the rows its predicate selects', async () => {
			await addColumnIfMissing(queryRunner, 'vendor_note', 'deletedAt', {
				postgres: 'TIMESTAMP',
				mysql: 'datetime NULL',
				sqlite: 'datetime'
			});
			await createIndexIfMissing(queryRunner, 'vendor_note', {
				name: 'UQ_vendor_note_text',
				columns: ['text'],
				unique: true,
				where: { postgres: '"deletedAt" IS NULL', sqlite: '"deletedAt" IS NULL' }
			});

			await dataSource.query(`INSERT INTO "vendor_note" VALUES ('n1', 'net 30', '2026-01-01')`);
			await dataSource.query(`INSERT INTO "vendor_note" VALUES ('n2', 'net 30', NULL)`);

			await expect(dataSource.query(`INSERT INTO "vendor_note" VALUES ('n3', 'net 30', NULL)`)).rejects.toThrow(
				/UNIQUE/
			);
		});

		it('builds a tenant-scoped table whose rows go when their organization is deleted', async () => {
			const columns = tenantOrganizationBaseColumns('sqlite');
			const foreignKeys = sqliteTenantOrganizationForeignKeys('vendor_term');
			await queryRunner.query(`CREATE TABLE "vendor_term" (${columns}, "days" integer, ${foreignKeys})`);
			for (const index of tenantOrganizationBaseIndexes('vendor_term')) {
				await createIndexIfMissing(queryRunner, 'vendor_term', index);
			}

			await dataSource.query(`INSERT INTO "tenant" VALUES ('acme')`);
			await dataSource.query(`INSERT INTO "organization" VALUES ('acme-west'), ('acme-east')`);
			await dataSource.query(
				`INSERT INTO "vendor_term" ("id", "tenantId", "organizationId", "days") VALUES ('t1', 'acme', 'acme-west', 30), ('t2', 'acme', 'acme-east', 45)`
			);
			await dataSource.query(`DELETE FROM "organization" WHERE "id" = 'acme-west'`);

			const remaining = await dataSource.query(`SELECT "id", "isActive", "isArchived" FROM "vendor_term"`);
			expect(remaining).toEqual([{ id: 't2', isActive: 1, isArchived: 0 }]);
			for (const index of tenantOrganizationBaseIndexes('vendor_term')) {
				expect(await hasIndex(queryRunner, 'vendor_term', index.name)).toBe(true);
			}
		});

		it('writes any foreign key inline, so a row goes with the row it references', async () => {
			const columns = tenantOrganizationBaseColumns('sqlite');
			const foreignKeys = sqliteForeignKeys([
				{ name: 'FK_vendor_term_note', column: 'noteId', references: 'vendor_note', onDelete: 'CASCADE' },
				{ name: 'FK_vendor_term_tenant', column: 'tenantId', references: 'tenant', onDelete: 'SET NULL' }
			]);
			await queryRunner.query(`CREATE TABLE "vendor_term" (${columns}, "noteId" varchar, ${foreignKeys})`);

			await dataSource.query(`INSERT INTO "tenant" VALUES ('acme')`);
			await dataSource.query(`INSERT INTO "vendor_note" VALUES ('n1', 'net 30'), ('n2', 'net 45')`);
			await dataSource.query(
				`INSERT INTO "vendor_term" ("id", "tenantId", "noteId") VALUES ('t1', 'acme', 'n1'), ('t2', 'acme', 'n2')`
			);
			await dataSource.query(`DELETE FROM "vendor_note" WHERE "id" = 'n1'`);
			await dataSource.query(`DELETE FROM "tenant" WHERE "id" = 'acme'`);

			expect(await dataSource.query(`SELECT "id", "tenantId" FROM "vendor_term"`)).toEqual([
				{ id: 't2', tenantId: null }
			]);
			expect(sqliteTenantOrganizationForeignKeys('vendor_term')).toBe(
				sqliteForeignKeys(tenantOrganizationForeignKeys('vendor_term'))
			);
		});

		it('writes the foreign keys a table names inline, each with its update rule', async () => {
			const foreignKeys = sqliteForeignKeys([
				{ name: 'FK_vendor_rate_tenant', column: 'tenantId', references: 'tenant', onDelete: 'CASCADE' },
				{
					name: 'FK_vendor_rate_organization',
					column: 'organizationId',
					references: 'organization',
					onDelete: 'CASCADE',
					onUpdate: 'CASCADE'
				}
			]);
			await queryRunner.query(
				`CREATE TABLE "vendor_rate" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "organizationId" varchar, ${foreignKeys})`
			);

			const rules: Array<{ table: string; on_update: string; on_delete: string }> = await dataSource.query(
				`PRAGMA foreign_key_list("vendor_rate")`
			);
			const ruleOf = (table: string) => rules.find((rule) => rule.table === table);
			expect(ruleOf('tenant')).toMatchObject({ on_update: 'NO ACTION', on_delete: 'CASCADE' });
			expect(ruleOf('organization')).toMatchObject({ on_update: 'CASCADE', on_delete: 'CASCADE' });
		});

		it('rebuilds a table with a changed definition, and keeps its rows, indexes, triggers and references', async () => {
			await dataSource.query('PRAGMA foreign_keys = OFF');
			await dataSource.query(
				'CREATE TABLE "vendor" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "slug" varchar AS (lower("name")) STORED)'
			);
			await dataSource.query('CREATE UNIQUE INDEX "UQ_vendor_name" ON "vendor" ("name")');
			await dataSource.query('CREATE TABLE "vendor_bill" ("vendorId" varchar REFERENCES "vendor" ("id"))');
			await dataSource.query('CREATE TABLE "vendor_log" ("vendorId" varchar)');
			await dataSource.query(
				'CREATE TRIGGER "TR_vendor_log" AFTER INSERT ON "vendor" BEGIN INSERT INTO "vendor_log" VALUES (NEW."id"); END'
			);
			await dataSource.query(`INSERT INTO "vendor" ("id", "name") VALUES ('v1', 'Acme')`);

			await rebuildSqliteTable(queryRunner, 'vendor', (definition) =>
				definition.replace('"name" varchar NOT NULL', '"name" varchar')
			);

			await dataSource.query(`INSERT INTO "vendor" ("id") VALUES ('v2')`);
			expect(await dataSource.query('SELECT * FROM "vendor" ORDER BY "id"')).toEqual([
				{ id: 'v1', name: 'Acme', slug: 'acme' },
				{ id: 'v2', name: null, slug: null }
			]);
			expect(await hasIndex(queryRunner, 'vendor', 'UQ_vendor_name')).toBe(true);
			const [reference] = await dataSource.query('PRAGMA foreign_key_list("vendor_bill")');
			expect(reference).toMatchObject({ table: 'vendor' });
			// The trigger is there again, and copying the rows did not fire it.
			expect(await dataSource.query('SELECT "vendorId" FROM "vendor_log"')).toEqual([
				{ vendorId: 'v1' },
				{ vendorId: 'v2' }
			]);
			expect(await tableNames()).toEqual([
				'organization',
				'tenant',
				'vendor',
				'vendor_bill',
				'vendor_log',
				'vendor_note'
			]);
		});

		it('refuses to rebuild a missing table, or one whose definition stays the same', async () => {
			await expect(
				rebuildSqliteTable(queryRunner, 'vendor', (definition) => `${definition} STRICT`)
			).rejects.toThrow('Cannot rebuild vendor: the table was not found.');
			await expect(rebuildSqliteTable(queryRunner, 'vendor_note', (definition) => definition)).rejects.toThrow(
				/Cannot rebuild vendor_note: its definition holds nothing to change/
			);
		});

		it('adds no foreign key and reports none, since SQLite declares them in CREATE TABLE only', async () => {
			const query = jest.spyOn(queryRunner, 'query');

			await addForeignKeyIfMissing(queryRunner, 'vendor_note', {
				name: 'FK_vendor_note_tenant',
				column: 'id',
				references: 'tenant',
				onDelete: 'CASCADE'
			});

			expect(query).not.toHaveBeenCalled();
			expect(await hasConstraint(queryRunner, 'vendor_note', 'FK_vendor_note_tenant')).toBe(false);
		});

		it('drops a table, and a second drop is harmless', async () => {
			await dropTableIfExists(queryRunner, 'vendor_note');
			await dropTableIfExists(queryRunner, 'vendor_note');

			expect(await tableNames()).toEqual(['organization', 'tenant']);
		});
	});
});
