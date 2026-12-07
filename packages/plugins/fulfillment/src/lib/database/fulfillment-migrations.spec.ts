/**
 * The tick that states the version column of the fulfilment aggregate.
 *
 * A migration is judged by what it issues on a database in each of the states a real installation
 * reaches, so the runner below is a recording double rather than a database: the statements are
 * asserted, the catalogue probes are answered, and nothing is executed. What the suite pins is
 * therefore the whole of the file's contract — the column and its default are stated where they are
 * missing, nothing at all is issued where they are already there, `down` reverses exactly what `up`
 * can have changed, and a dialect the file has no statements for is refused rather than silently
 * skipped.
 *
 * `@gauzy/core` is doubled at the module boundary for the reason the package's other suites state: its
 * barrel boots the whole application graph, which importing the migration set would otherwise do. The
 * double is the kernel's own migration helpers, the one module of it a migration of this set calls.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import type * as BetterSqlite3 from 'better-sqlite3';
import { MigrationInterface, QueryRunner } from 'typeorm';
import { DatabaseTypeEnum } from '@gauzy/config';
import { databaseScopedMysqlLockName } from '@gauzy/core';
import { ALL_FULFILLMENT_MIGRATIONS } from './fulfillment-migrations';
import { AddFulfillmentVersionColumn1791000000610 } from './migrations/1791000000610-AddFulfillmentVersionColumn';
import { EnableFulfillmentForActiveTenants1791000021150 } from './migrations/1791000021150-EnableFulfillmentForActiveTenants';

// Required rather than imported (esModuleInterop is off), as the package's index rebuild spec does.
const Database: typeof import('better-sqlite3') = require('better-sqlite3');

/**
 * A query runner that records what a migration asked for.
 *
 * @param state The dialect, the tables and columns the database has, and the default its catalogue
 * reports for the version column.
 */
function recordingRunner(state: {
	type: DatabaseTypeEnum;
	tables?: string[];
	columns?: Record<string, string[]>;
	versionDefault?: string;
}) {
	const statements: string[] = [];
	const tables = state.tables ?? ['fulfillment'];
	const columns = state.columns ?? { fulfillment: ['version'] };

	return {
		statements,
		connection: { options: { type: state.type } },
		hasTable: async (table: string) => tables.includes(table),
		hasColumn: async (table: string, column: string) => (columns[table] ?? []).includes(column),
		query: async (sql: string) => {
			statements.push(sql);

			// The default probe is the only read this file makes. It answers with what the dialect
			// stores — PostgreSQL reports an integer default as the expression `'1'::integer` — or with
			// nothing at all when the column carries no default.
			if (/FROM information_schema\.columns/.test(sql)) {
				return state.versionDefault === undefined ? [] : [{ column_default: state.versionDefault }];
			}

			return [];
		}
	};
}

/**
 * The statements that change the schema, with the catalogue reads left out.
 *
 * A probe is a read and not a change, and the file's own contract is that `up` run twice issues probes
 * and no DDL — which is only assertable when the two are told apart.
 *
 * @param runner The recording runner.
 * @returns The statements that are not catalogue reads.
 */
const ddlOf = (runner: { statements: string[] }): string[] =>
	runner.statements.filter((statement) => !statement.startsWith('SELECT '));

describe('AddFulfillmentVersionColumn1791000000610 — what it issues', () => {
	it('adds the version column, and its default, only where the database carries neither', async () => {
		const runner = recordingRunner({ type: DatabaseTypeEnum.postgres, columns: { fulfillment: [] } });

		await new AddFulfillmentVersionColumn1791000000610().up(runner as never);

		expect(ddlOf(runner)).toEqual([
			'ALTER TABLE "fulfillment" ADD COLUMN "version" integer NOT NULL DEFAULT 1',
			'ALTER TABLE "fulfillment" ALTER COLUMN "version" SET DEFAULT 1'
		]);
	});

	it('issues no DDL at all on a database that already carries the column and its default', async () => {
		// The state every installation the create tick has reached is in, and the property that makes
		// `up` safe to run twice. The catalogue reports the default the way PostgreSQL stores it, which
		// is the form the comparison has to read.
		const runner = recordingRunner({ type: DatabaseTypeEnum.postgres, versionDefault: "'1'::integer" });

		await new AddFulfillmentVersionColumn1791000000610().up(runner as never);
		await new AddFulfillmentVersionColumn1791000000610().up(runner as never);

		expect(ddlOf(runner)).toEqual([]);
		expect(runner.statements.length).toBeGreaterThan(0);
	});

	it('states the default in each dialect’s own form, and skips it where the dialect cannot', async () => {
		const mysql = recordingRunner({ type: DatabaseTypeEnum.mysql, columns: { fulfillment: [] } });

		await new AddFulfillmentVersionColumn1791000000610().up(mysql as never);

		expect(ddlOf(mysql)).toContain('ALTER TABLE `fulfillment` MODIFY COLUMN `version` int NOT NULL DEFAULT 1');

		const sqlite = recordingRunner({ type: DatabaseTypeEnum.betterSqlite3, columns: { fulfillment: [] } });

		await new AddFulfillmentVersionColumn1791000000610().up(sqlite as never);

		expect(ddlOf(sqlite)).toContain('ALTER TABLE "fulfillment" ADD COLUMN "version" integer NOT NULL DEFAULT 1');
		// SQLite has no `ALTER COLUMN` at all, and the entity's declaration is what a row receives there.
		expect(ddlOf(sqlite).some((statement) => statement.includes('ALTER COLUMN'))).toBe(false);
	});

	it('leaves a database without the table entirely alone', async () => {
		// A set may be run against a database whose tables an earlier tick of the same set has not
		// created yet in a partial restore; issuing DDL against a table that is not there is the one
		// failure a guard of this kind exists to avoid.
		const runner = recordingRunner({ type: DatabaseTypeEnum.postgres, tables: [] });

		await new AddFulfillmentVersionColumn1791000000610().up(runner as never);

		expect(ddlOf(runner)).toEqual([]);
	});

	it('reverses the default, and leaves the column the create tick owns', async () => {
		const runner = recordingRunner({ type: DatabaseTypeEnum.postgres });

		await new AddFulfillmentVersionColumn1791000000610().down(runner as never);

		expect(ddlOf(runner)).toEqual(['ALTER TABLE "fulfillment" ALTER COLUMN "version" DROP DEFAULT']);
		// `fulfillment.version` is the counter the create tick declares and every transition increments,
		// so dropping it would destroy a fact this tick never created.
		expect(ddlOf(runner).some((statement) => statement.includes('DROP COLUMN'))).toBe(false);
	});

	it('refuses a dialect it has no statements for', async () => {
		const runner = recordingRunner({ type: 'oracle' as DatabaseTypeEnum });

		await expect(new AddFulfillmentVersionColumn1791000000610().up(runner as never)).rejects.toThrow(
			/Unsupported database/
		);
	});

	it('runs after every tick the set held when it shipped, and the set stays in timestamp order', () => {
		// A migration's timestamp is frozen once it has shipped, so this one runs after every file the
		// set already held and cannot be inserted between two of them; a later tick (the seller column the
		// marketplace used to be the only one to create, review R5-14) is appended after it.
		const timestamps = ALL_FULFILLMENT_MIGRATIONS.map((migration) => Number(/(\d{13})$/.exec(migration.name)?.[1]));

		expect(ALL_FULFILLMENT_MIGRATIONS).toContain(AddFulfillmentVersionColumn1791000000610);
		expect(ALL_FULFILLMENT_MIGRATIONS.indexOf(AddFulfillmentVersionColumn1791000000610)).toBe(2);
		expect(timestamps).toEqual([...timestamps].sort((left, right) => left - right));
	});
});

/**
 * The data step that switches `FEATURE_FULFILLMENT` on before the fulfilment routes read it.
 *
 * Run on a real SQLite database (better-sqlite3) holding one tenant per case, and read through a recording runner
 * for what PostgreSQL and MySQL are sent. A code resolves the way the platform's feature resolution reads it: the
 * organization's live toggle, then the tenant-wide live toggle, and off when neither exists. The guard's answer for
 * an off code, a `404`, is pinned in `../graphql/feature-gates.spec.ts`.
 */
describe('EnableFulfillmentForActiveTenants1791000021150', () => {
	const FULFILLMENT = 'feature-fulfillment';
	const RETURNS = 'feature-returns';
	/** Holds a fulfilment and stored the code off, tenant-wide and for its warehouse. */
	const ACME = 'tenant-acme';
	const ACME_WAREHOUSE = 'organization-acme-warehouse';
	/** Holds a shipping option only; its one tenant-wide toggle was soft-deleted. */
	const BLUEBIRD = 'tenant-bluebird';
	/** Holds a soft-deleted shipping profile only, and stored the code off for one organization. */
	const CEDAR = 'tenant-cedar';
	const CEDAR_DEPOT = 'organization-cedar-depot';
	/** Holds no fulfilment data and stored the code off. */
	const DUNE = 'tenant-dune';
	/** Holds no fulfilment data and has no toggle. */
	const ELM = 'tenant-elm';
	/** Holds no fulfilment data and stored the code off for one organization only. */
	const GALE = 'tenant-gale';
	const GALE_SHOP = 'organization-gale-shop';
	/** Was soft-deleted, holds no fulfilment data and has no toggle. */
	const FERN = 'tenant-fern';

	interface IToggle {
		id: string;
		isEnabled: number;
		deletedAt: string | null;
	}

	let db: BetterSqlite3.Database;

	function sqliteRunner(): QueryRunner {
		return {
			connection: { options: { type: DatabaseTypeEnum.betterSqlite3 } },
			query: async (sql: string, parameters: unknown[] = []) => {
				const statement = db.prepare(sql);
				if (statement.reader) {
					return statement.all(...parameters);
				}
				statement.run(...parameters);
				return [];
			}
		} as unknown as QueryRunner;
	}

	/** The columns the step reads and writes, as the shipped migrations leave them on SQLite. */
	function installation(): BetterSqlite3.Database {
		const database = new Database(':memory:');
		database.exec(`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`);
		database.exec(
			`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "code" varchar NOT NULL, "deletedAt" datetime)`
		);
		database.exec(
			`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "organizationId" varchar, "isEnabled" boolean NOT NULL DEFAULT (1), "featureId" varchar NOT NULL, "deletedAt" datetime)`
		);
		for (const table of ['fulfillment', 'shipping_option', 'shipping_profile']) {
			database.exec(
				`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "deletedAt" datetime)`
			);
		}

		for (const tenant of [ACME, BLUEBIRD, CEDAR, DUNE, ELM, GALE]) {
			database.prepare(`INSERT INTO "tenant" ("id") VALUES (?)`).run(tenant);
		}
		database.prepare(`INSERT INTO "tenant" ("id", "deletedAt") VALUES (?, '2026-04-01 00:00:00')`).run(FERN);
		database
			.prepare(`INSERT INTO "feature" ("id", "code") VALUES (?, ?), (?, ?)`)
			.run(FULFILLMENT, 'FEATURE_FULFILLMENT', RETURNS, 'FEATURE_RETURNS');

		const toggle = database.prepare(
			`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "updatedAt", "deletedAt") VALUES (?, ?, ?, ?, 0, '2026-01-01 00:00:00', ?)`
		);
		toggle.run('acme-tenant-wide', ACME, null, FULFILLMENT, null);
		toggle.run('acme-warehouse', ACME, ACME_WAREHOUSE, FULFILLMENT, null);
		toggle.run('acme-returns', ACME, null, RETURNS, null);
		toggle.run('bluebird-retired', BLUEBIRD, null, FULFILLMENT, '2026-02-01 00:00:00');
		toggle.run('cedar-depot', CEDAR, CEDAR_DEPOT, FULFILLMENT, null);
		toggle.run('dune-tenant-wide', DUNE, null, FULFILLMENT, null);
		toggle.run('gale-shop', GALE, GALE_SHOP, FULFILLMENT, null);

		database.prepare(`INSERT INTO "fulfillment" ("id", "tenantId") VALUES ('fulfillment-acme', ?)`).run(ACME);
		database
			.prepare(`INSERT INTO "shipping_option" ("id", "tenantId") VALUES ('option-bluebird', ?)`)
			.run(BLUEBIRD);
		database
			.prepare(`INSERT INTO "shipping_profile" ("id", "tenantId", "deletedAt") VALUES ('profile-cedar', ?, ?)`)
			.run(CEDAR, '2026-03-01 00:00:00');

		return database;
	}

	/** Whether the code is on for a tenant, in one organization or tenant-wide. */
	function resolvesOn(tenantId: string, organizationId: string | null): boolean {
		const live = db
			.prepare(
				`SELECT "organizationId", "isEnabled" FROM "feature_organization" WHERE "tenantId" = ? AND "featureId" = ? AND "deletedAt" IS NULL`
			)
			.all(tenantId, FULFILLMENT) as Array<{ organizationId: string | null; isEnabled: number }>;
		const isAskedInOrganization = organizationId !== null;
		const ownToggle = live.find((row) => isAskedInOrganization && row.organizationId === organizationId);
		const tenantWideToggle = live.find((row) => row.organizationId === null);
		const read = ownToggle ?? tenantWideToggle;

		return read?.isEnabled === 1;
	}

	function togglesOf(tenantId: string): IToggle[] {
		return db
			.prepare(
				`SELECT "id", "isEnabled", "deletedAt" FROM "feature_organization" WHERE "tenantId" = ? AND "featureId" = ? ORDER BY "deletedAt" IS NULL, "id"`
			)
			.all(tenantId, FULFILLMENT) as IToggle[];
	}

	/** A tenant's live tenant-wide toggle of the code, the row Settings > Features reads for the tenant. */
	function tenantWideToggleOf(tenantId: string): unknown {
		return db
			.prepare(
				`SELECT "isEnabled" FROM "feature_organization" WHERE "tenantId" = ? AND "featureId" = ? AND "organizationId" IS NULL AND "deletedAt" IS NULL`
			)
			.get(tenantId, FULFILLMENT);
	}

	function everyToggle(): unknown[] {
		return db.prepare(`SELECT * FROM "feature_organization" ORDER BY "id"`).all();
	}

	beforeEach(() => {
		db = installation();
	});

	afterEach(() => db.close());

	it('keeps the routes of a tenant with fulfilment data, live or soft-deleted, at every scope', async () => {
		expect(resolvesOn(ACME, ACME_WAREHOUSE)).toBe(false);
		expect(resolvesOn(BLUEBIRD, null)).toBe(false);
		expect(resolvesOn(CEDAR, CEDAR_DEPOT)).toBe(false);

		await new EnableFulfillmentForActiveTenants1791000021150().up(sqliteRunner());

		expect(resolvesOn(ACME, ACME_WAREHOUSE)).toBe(true);
		expect(resolvesOn(ACME, null)).toBe(true);
		expect(resolvesOn(BLUEBIRD, null)).toBe(true);
		expect(resolvesOn(CEDAR, CEDAR_DEPOT)).toBe(true);
		expect(resolvesOn(CEDAR, 'organization-cedar-shop')).toBe(true);
	});

	it('keeps the routes of a tenant without fulfilment data too, whether it stored the code off or has no toggle', async () => {
		expect(resolvesOn(DUNE, null)).toBe(false);
		expect(resolvesOn(ELM, null)).toBe(false);
		expect(resolvesOn(GALE, GALE_SHOP)).toBe(false);

		await new EnableFulfillmentForActiveTenants1791000021150().up(sqliteRunner());

		expect(resolvesOn(DUNE, null)).toBe(true);
		expect(resolvesOn(ELM, null)).toBe(true);
		expect(resolvesOn(GALE, GALE_SHOP)).toBe(true);
		expect(resolvesOn(GALE, null)).toBe(true);
	});

	it('switches on the stored disabled toggle of a tenant without fulfilment data', async () => {
		// Until now no route read the code, so Dune answered every fulfilment route despite its stored toggle.
		await new EnableFulfillmentForActiveTenants1791000021150().up(sqliteRunner());

		expect(togglesOf(DUNE)).toEqual([{ id: 'dune-tenant-wide', isEnabled: 1, deletedAt: null }]);
		const switched = db
			.prepare(`SELECT "isEnabled", "updatedAt" FROM "feature_organization" WHERE "id" = 'gale-shop'`)
			.get() as { isEnabled: number; updatedAt: string };
		expect(switched.isEnabled).toBe(1);
		expect(switched.updatedAt).not.toBe('2026-01-01 00:00:00');
	});

	it('gives a live tenant without fulfilment data and without a tenant-wide toggle an enabled one', async () => {
		// The guard reads a code with no toggle row as off, while Settings > Features shows it as on.
		await new EnableFulfillmentForActiveTenants1791000021150().up(sqliteRunner());

		const [written] = togglesOf(ELM);
		expect(togglesOf(ELM)).toEqual([expect.objectContaining({ isEnabled: 1, deletedAt: null })]);
		expect(written.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(tenantWideToggleOf(ELM)).toEqual({ isEnabled: 1 });
		expect(tenantWideToggleOf(GALE)).toEqual({ isEnabled: 1 });
		expect(togglesOf(DUNE)).toEqual([{ id: 'dune-tenant-wide', isEnabled: 1, deletedAt: null }]);
		expect(togglesOf(FERN)).toEqual([]);
	});

	it('switches live toggles on, writes the missing tenant-wide one, and leaves retired toggles and other codes', async () => {
		await new EnableFulfillmentForActiveTenants1791000021150().up(sqliteRunner());

		expect(togglesOf(ACME)).toEqual([
			{ id: 'acme-tenant-wide', isEnabled: 1, deletedAt: null },
			{ id: 'acme-warehouse', isEnabled: 1, deletedAt: null }
		]);
		const [retired, written] = togglesOf(BLUEBIRD);
		expect(retired).toEqual({ id: 'bluebird-retired', isEnabled: 0, deletedAt: '2026-02-01 00:00:00' });
		expect(written).toEqual(expect.objectContaining({ isEnabled: 1, deletedAt: null }));
		expect(written.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(togglesOf(CEDAR)).toHaveLength(2);
		expect(
			db.prepare(`SELECT "isEnabled", "updatedAt" FROM "feature_organization" WHERE "id" = 'acme-returns'`).get()
		).toEqual({ isEnabled: 0, updatedAt: '2026-01-01 00:00:00' });
	});

	it('changes nothing when it runs again, or when it is reverted', async () => {
		const migration: MigrationInterface = new EnableFulfillmentForActiveTenants1791000021150();
		await migration.up(sqliteRunner());
		const afterFirstRun = everyToggle();

		await migration.up(sqliteRunner());
		await migration.down(sqliteRunner());

		expect(everyToggle()).toEqual(afterFirstRun);
	});

	interface IRecordedCall {
		sql: string;
		parameters: unknown[];
	}

	/** The MySQL lock of `gauzy_acme`, the database the recording runner answers. */
	const MYSQL_LOCK_NAME = databaseScopedMysqlLockName('gauzy-fulfillment:migrations', 'gauzy_acme');
	const MYSQL_DATABASE = { sql: 'SELECT DATABASE() AS `database`', parameters: [] };
	const MYSQL_LOCK = {
		sql: 'SELECT GET_LOCK(?, ?) AS `acquired`',
		parameters: [MYSQL_LOCK_NAME, 120]
	};
	const MYSQL_UNLOCK = { sql: 'SELECT RELEASE_LOCK(?)', parameters: [MYSQL_LOCK_NAME] };

	/**
	 * A runner that records every statement and answers the reads: the catalogue row, Bluebird among the tenants
	 * with data, Elm among the live tenants without a toggle, and the MySQL lock as granted unless told otherwise.
	 */
	function recordingRunner(
		type: DatabaseTypeEnum,
		options: { lockGranted?: number; failingStatement?: string } = {}
	): { runner: QueryRunner; calls: IRecordedCall[] } {
		const calls: IRecordedCall[] = [];
		const answer = (sql: string) => {
			if (sql.startsWith('SELECT DATABASE()')) {
				return [{ database: 'gauzy_acme' }];
			}
			if (sql.includes('GET_LOCK')) {
				return [{ acquired: options.lockGranted ?? 1 }];
			}
			if (/FROM .feature. WHERE/.test(sql)) {
				return [{ id: FULFILLMENT }];
			}
			const selectsTenants = sql.includes('NOT EXISTS');
			if (selectsTenants && sql.includes('UNION')) {
				return [{ id: BLUEBIRD }];
			}
			if (selectsTenants) {
				return [{ id: ELM }];
			}
			return [];
		};
		const runner = {
			connection: { options: { type } },
			query: async (sql: string, parameters: unknown[] = []) => {
				calls.push({ sql, parameters });
				const isFailing = options.failingStatement !== undefined && sql.startsWith(options.failingStatement);
				if (isFailing) {
					throw new Error('Deadlock found when trying to get lock');
				}
				return answer(sql);
			}
		} as unknown as QueryRunner;

		return { runner, calls };
	}

	async function sent(type: DatabaseTypeEnum): Promise<IRecordedCall[]> {
		const { runner, calls } = recordingRunner(type);
		await new EnableFulfillmentForActiveTenants1791000021150().up(runner);
		return calls;
	}

	it('sends PostgreSQL the same step under the set lock, and MySQL its own quoting under a named lock', async () => {
		const postgres = await sent(DatabaseTypeEnum.postgres);
		expect(postgres[0]).toEqual({
			sql: 'SELECT pg_advisory_xact_lock(hashtext($1))',
			parameters: ['gauzy-fulfillment:migrations']
		});
		expect(postgres.slice(1).map(({ parameters }) => parameters.slice(1))).toEqual([
			[],
			[],
			[],
			[BLUEBIRD, FULFILLMENT],
			[],
			[ELM, FULFILLMENT]
		]);
		expect(postgres[1].sql).toContain('WHERE "code" = $1 AND "deletedAt" IS NULL');
		// Every live stored toggle of the code is switched on, the tenant holding fulfilment data or not.
		expect(postgres[2].sql).toMatch(/"deletedAt" IS NULL$/);
		expect(postgres[2].sql).not.toContain('UNION');
		expect(postgres[3].sql).toContain(
			'SELECT "tenantId" FROM "fulfillment" UNION SELECT "tenantId" FROM "shipping_option" UNION SELECT "tenantId" FROM "shipping_profile"'
		);
		expect(postgres[4].sql).toContain('VALUES ($1, $2, $3, TRUE)');
		expect(postgres[5].sql).toContain('WHERE "tenant"."deletedAt" IS NULL AND NOT EXISTS');
		expect(postgres[6].sql).toContain('VALUES ($1, $2, $3, TRUE)');

		const mysql = await sent(DatabaseTypeEnum.mysql);
		expect(mysql).toHaveLength(9);
		expect(mysql[0]).toEqual(MYSQL_DATABASE);
		expect(mysql[1]).toEqual(MYSQL_LOCK);
		expect(mysql[3].sql).toContain('UPDATE `feature_organization` SET `isEnabled` = TRUE');
		expect(mysql[5].sql).toContain('VALUES (?, ?, ?, TRUE)');
		expect(mysql[7].sql).toContain('VALUES (?, ?, ?, TRUE)');
		expect(mysql[8]).toEqual(MYSQL_UNLOCK);
	});

	it('releases the MySQL lock when the step fails part way', async () => {
		const { runner, calls } = recordingRunner(DatabaseTypeEnum.mysql, { failingStatement: 'INSERT INTO' });

		await expect(new EnableFulfillmentForActiveTenants1791000021150().up(runner)).rejects.toThrow(/Deadlock/);

		expect(calls[1]).toEqual(MYSQL_LOCK);
		expect(calls[calls.length - 1]).toEqual(MYSQL_UNLOCK);
		expect(calls.filter(({ sql }) => sql.includes('RELEASE_LOCK'))).toHaveLength(1);
	});

	it('refuses a MySQL run whose lock times out, before reading or writing a toggle', async () => {
		const { runner, calls } = recordingRunner(DatabaseTypeEnum.mysql, { lockGranted: 0 });

		await expect(new EnableFulfillmentForActiveTenants1791000021150().up(runner)).rejects.toThrow(
			`Could not acquire the MySQL migration lock ${MYSQL_LOCK_NAME} within 120 seconds`
		);

		expect(calls).toEqual([MYSQL_DATABASE, MYSQL_LOCK]);
	});

	it('refuses a dialect it has no statements for, before sending anything', async () => {
		const query = jest.fn();
		const runner = { connection: { options: { type: 'oracle' } }, query } as unknown as QueryRunner;

		await expect(new EnableFulfillmentForActiveTenants1791000021150().up(runner)).rejects.toThrow(
			/Unsupported database/
		);
		expect(query).not.toHaveBeenCalled();
	});

	it('runs last in the set, after the kernel step that writes the catalogue row it reads', () => {
		const migration = new EnableFulfillmentForActiveTenants1791000021150();
		const timestamp = Number(/(\d{13})$/.exec(migration.name)?.[1]);

		expect(ALL_FULFILLMENT_MIGRATIONS[ALL_FULFILLMENT_MIGRATIONS.length - 1]).toBe(
			EnableFulfillmentForActiveTenants1791000021150
		);
		// `SeedCoreFeatures1791000000510` writes the `FEATURE_FULFILLMENT` catalogue row on an existing installation.
		expect(timestamp).toBeGreaterThan(1791000000510);
	});
});
