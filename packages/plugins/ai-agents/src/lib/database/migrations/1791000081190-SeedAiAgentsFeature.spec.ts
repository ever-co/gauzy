/**
 * The feature's catalogue row and the disabled toggles, written on a real SQLite database whose catalogue predates
 * the plugin, and spelled for PostgreSQL and MySQL through runners that record each statement.
 */
// The core barrel boots the whole application graph; the migration calls only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { DataSource, QueryRunner } from 'typeorm';
import { databaseScopedMysqlLockName } from '@gauzy/core';
import { AI_AGENTS_FEATURE_ROW } from '../../ai-agents.features';
import { SeedAiAgentsFeature1791000081190 } from './1791000081190-SeedAiAgentsFeature';

type Catalogue = typeof import('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const { COMMERCE_CATALOGUE } = jest.requireActual<Catalogue>('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const CODE = 'FEATURE_AI_AGENTS';
const LOCK = 'gauzy-ai-agents:migrations';
/** The MySQL lock of `gauzy_acme`, the database the recording runner answers. */
const MYSQL_LOCK = databaseScopedMysqlLockName(LOCK, 'gauzy_acme');

interface IRecorded {
	sql: string;
	parameters: unknown[];
}

interface IRunnerScript {
	/** The live tenants without a toggle. */
	tenantIds: string[];
	/** The error the catalogue insert fails with, if any. */
	insertError?: string;
	/** What `GET_LOCK` answers on MySQL. */
	acquired?: number;
}

/** A runner of a dialect without a server here, over a catalogue without the row: it records each statement. */
function recordingRunner(type: 'postgres' | 'mysql', script: IRunnerScript) {
	const statements: IRecorded[] = [];
	const query = async (sql: string, parameters: unknown[] = []) => {
		statements.push({ sql, parameters });
		if (sql.startsWith('SELECT DATABASE()')) {
			return [{ database: 'gauzy_acme' }];
		}
		if (sql.startsWith('SELECT GET_LOCK')) {
			return [{ acquired: script.acquired ?? 1 }];
		}
		if (/AS ["`]tenantId["`]/.test(sql)) {
			return script.tenantIds.map((tenantId) => ({ tenantId }));
		}
		if (script.insertError && /^INSERT INTO ["`]feature["`] /.test(sql)) {
			throw new Error(script.insertError);
		}
		return [];
	};
	const queryRunner = { connection: { options: { type } }, query } as unknown as QueryRunner;
	return { queryRunner, statements };
}

function inserts(statements: IRecorded[]): IRecorded[] {
	return statements.filter(({ sql }) => sql.startsWith('INSERT'));
}

const migration = () => new SeedAiAgentsFeature1791000081190();

describe('SeedAiAgentsFeature1791000081190', () => {
	it('writes the row the core feature catalogue holds for the feature, off by default', () => {
		expect(COMMERCE_CATALOGUE.find(({ code }) => code === CODE)).toEqual({
			...AI_AGENTS_FEATURE_ROW,
			defaultEnabled: false
		});
	});

	describe('on SQLite', () => {
		let dataSource: DataSource;
		let queryRunner: QueryRunner;

		const features = () =>
			dataSource.query(
				`SELECT "id", "name", "code", "description", "image", "link", "status", "icon" FROM "feature" ORDER BY "code"`
			);
		const toggles = () =>
			dataSource.query(
				`SELECT "fo"."tenantId", "fo"."organizationId", "fo"."isEnabled" FROM "feature_organization" "fo" JOIN "feature" "f" ON "f"."id" = "fo"."featureId" WHERE "f"."code" = ? ORDER BY "fo"."tenantId", "fo"."isEnabled"`,
				[CODE]
			);
		/** The row as an earlier seed left it. */
		const addFeatureRow = () =>
			dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-ai', 'AI agents', ?, 'Written by the seed.', 'pages/ai/agents')`,
				[CODE]
			);

		beforeEach(async () => {
			dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', logging: false });
			await dataSource.initialize();
			await dataSource.query(`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`);
			await dataSource.query(
				`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "name" varchar NOT NULL, "code" varchar NOT NULL, "description" varchar NOT NULL, "image" varchar, "link" varchar NOT NULL, "status" varchar, "icon" varchar, "isPaid" boolean NOT NULL DEFAULT (0))`
			);
			await dataSource.query(
				`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime, "tenantId" varchar, "organizationId" varchar, "featureId" varchar NOT NULL, "isEnabled" boolean NOT NULL DEFAULT (1))`
			);
			await dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-search', 'Global search', 'FEATURE_SEARCH', 'The search endpoints.', 'pages/search')`
			);
			queryRunner = dataSource.createQueryRunner();
		});

		afterEach(async () => {
			await queryRunner.release();
			await dataSource.destroy();
		});

		it('adds the row beside the existing catalogue, and no toggle on an installation without tenants', async () => {
			await migration().up(queryRunner);

			const [row, ...others] = await features();
			expect(row).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), ...AI_AGENTS_FEATURE_ROW });
			expect(others.map(({ code }: { code: string }) => code)).toEqual(['FEATURE_SEARCH']);
			expect(await toggles()).toEqual([]);
		});

		it('disables the feature for each live tenant without a live tenant-wide toggle, and keeps every other toggle', async () => {
			await addFeatureRow();
			await dataSource.query(
				`INSERT INTO "tenant" ("id", "deletedAt") VALUES ('acme', NULL), ('bluebird', NULL), ('cedar', datetime('now')), ('dune', NULL), ('ember', NULL)`
			);
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") VALUES ('b1', 'bluebird', NULL, 'f-ai', 1, NULL), ('d1', 'dune', 'org-1', 'f-ai', 1, NULL), ('e1', 'ember', NULL, 'f-ai', 1, datetime('now')), ('a1', 'acme', NULL, 'f-search', 1, NULL)`
			);

			await migration().up(queryRunner);

			expect(await toggles()).toEqual([
				{ tenantId: 'acme', organizationId: null, isEnabled: 0 },
				{ tenantId: 'bluebird', organizationId: null, isEnabled: 1 },
				{ tenantId: 'dune', organizationId: null, isEnabled: 0 },
				{ tenantId: 'dune', organizationId: 'org-1', isEnabled: 1 },
				{ tenantId: 'ember', organizationId: null, isEnabled: 0 },
				{ tenantId: 'ember', organizationId: null, isEnabled: 1 }
			]);
			expect(
				await dataSource.query(`SELECT "id" FROM "feature_organization" WHERE "featureId" = 'f-search'`)
			).toEqual([{ id: 'a1' }]);
		});

		it('leaves a row the fresh-install seed wrote as it is', async () => {
			await addFeatureRow();

			await migration().up(queryRunner);

			const own = (await features()).filter(({ code }: { code: string }) => code === CODE);
			expect(own).toEqual([expect.objectContaining({ id: 'f-ai', description: 'Written by the seed.' })]);
		});

		it('writes nothing when it runs a second time, and nothing on the way down', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('bluebird')`);
			await migration().up(queryRunner);
			const before = [await features(), await toggles()];
			const query = jest.spyOn(queryRunner, 'query');

			await migration().up(queryRunner);
			await migration().down();

			expect(query.mock.calls.filter(([sql]) => !String(sql).startsWith('SELECT'))).toEqual([]);
			expect([await features(), await toggles()]).toEqual(before);
			expect(before[1]).toHaveLength(2);
		});
	});

	describe('on PostgreSQL', () => {
		it('takes the lock of the set first, then writes the row and a disabled toggle with numbered parameters', async () => {
			const { queryRunner, statements } = recordingRunner('postgres', { tenantIds: ['acme'] });

			await migration().up(queryRunner);

			expect(statements[0]).toEqual({ sql: 'SELECT pg_advisory_xact_lock(hashtext($1))', parameters: [LOCK] });
			const [row, toggle] = inserts(statements);
			expect(row.sql).toBe(
				'INSERT INTO "feature" ("id", "name", "code", "description", "image", "link", "status", "icon") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)'
			);
			expect(row.parameters.slice(1)).toEqual([
				'AI agents',
				CODE,
				AI_AGENTS_FEATURE_ROW.description,
				null,
				'pages/ai/agents',
				'info',
				'bulb-outline'
			]);
			expect(toggle.sql).toBe(
				'INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ($1, $2, $3, false)'
			);
			expect(toggle.parameters.slice(1)).toEqual(['acme', row.parameters[0]]);
			const tenants = statements.find(({ sql }) => sql.includes('AS "tenantId"'));
			expect(tenants.sql).toContain('"t"."deletedAt" IS NULL');
			expect(tenants.sql).toContain('"fo"."organizationId" IS NULL AND "fo"."deletedAt" IS NULL');
		});

		it('rejects with the error of a failed insert and sends nothing after it into the aborted transaction', async () => {
			const { queryRunner, statements } = recordingRunner('postgres', {
				tenantIds: ['acme'],
				insertError: 'duplicate key value violates unique constraint'
			});

			await expect(migration().up(queryRunner)).rejects.toThrow('duplicate key value violates unique constraint');

			expect(statements[statements.length - 1].sql).toMatch(/^INSERT INTO "feature" /);
		});
	});

	describe('on MySQL', () => {
		const lockTaken = { sql: 'SELECT GET_LOCK(?, ?) AS `acquired`', parameters: [MYSQL_LOCK, 120] };
		const lockReleased = { sql: 'SELECT RELEASE_LOCK(?)', parameters: [MYSQL_LOCK] };

		it('holds a named lock scoped to the database around the row and the toggles, released last', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', { tenantIds: ['acme'] });

			await migration().up(queryRunner);

			expect(statements[1]).toEqual(lockTaken);
			expect(statements[statements.length - 1]).toEqual(lockReleased);
			expect(inserts(statements).map(({ sql }) => sql)).toEqual([
				'INSERT INTO `feature` (`id`, `name`, `code`, `description`, `image`, `link`, `status`, `icon`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
				'INSERT INTO `feature_organization` (`id`, `tenantId`, `featureId`, `isEnabled`) VALUES (?, ?, ?, 0)'
			]);
		});

		it('releases the named lock when the seed fails', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', { tenantIds: [], insertError: 'disk full' });

			await expect(migration().up(queryRunner)).rejects.toThrow('disk full');

			expect(statements[1]).toEqual(lockTaken);
			expect(statements[statements.length - 1]).toEqual(lockReleased);
		});

		it('writes nothing when the named lock cannot be taken', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', { acquired: 0, tenantIds: ['acme'] });

			await expect(migration().up(queryRunner)).rejects.toThrow(
				`Could not acquire the MySQL migration lock ${MYSQL_LOCK}.`
			);

			expect(inserts(statements)).toEqual([]);
			expect(statements[statements.length - 1]).toEqual(lockTaken);
		});
	});
});
