/**
 * The catalogue rows of the two features and their disabled toggles, written on a real SQLite database whose catalogue
 * predates them, and spelled for PostgreSQL and MySQL through runners that record each statement.
 */
// The core barrel boots the whole application graph; the migration calls only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { CHAT_ADMINISTRATION_FEATURE_ROWS } from '../../chat.features';
import { CHAT_MIGRATIONS } from '../chat-migrations';
import { SeedChatAdministrationFeatures1791000067890 } from './1791000067890-SeedChatAdministrationFeatures';

type Row = Record<string, unknown>;

const ADMINISTRATION = 'FEATURE_CHAT_ADMINISTRATION';
const TEAMS = 'FEATURE_TEAMS_COLLABORATION_CLIENTS';

const migration = () => new SeedChatAdministrationFeatures1791000067890();

describe('SeedChatAdministrationFeatures1791000067890', () => {
	it('is registered with the plugin once, in the order of the timestamps', () => {
		const names = CHAT_MIGRATIONS.map((entry) => entry.name);
		expect(names.filter((name) => name === SeedChatAdministrationFeatures1791000067890.name)).toHaveLength(1);
		const stamps = names.map((name) => Number(name.slice(-13)));
		expect(stamps).toEqual([...stamps].sort((a, b) => a - b));
	});

	describe('on SQLite', () => {
		let directory: string;
		let dataSource: DataSource;

		const up = async () => {
			const queryRunner = dataSource.createQueryRunner();
			try {
				await migration().up(queryRunner);
			} finally {
				await queryRunner.release();
			}
		};
		const features = (): Promise<Row[]> =>
			dataSource.query(
				`SELECT "id", "name", "code", "description", "image", "link", "status", "icon" FROM "feature" ORDER BY "code"`
			);
		const toggles = (): Promise<Row[]> =>
			dataSource.query(
				`SELECT "fo"."tenantId", "f"."code", "fo"."organizationId", "fo"."isEnabled" FROM "feature_organization" "fo" JOIN "feature" "f" ON "f"."id" = "fo"."featureId" ORDER BY "fo"."tenantId", "f"."code", "fo"."isEnabled", "fo"."organizationId"`
			);
		const everything = async () => ({
			features: await dataSource.query(`SELECT * FROM "feature" ORDER BY "id"`),
			toggles: await dataSource.query(`SELECT * FROM "feature_organization" ORDER BY "id"`)
		});
		const toggle = (tenantId: string, code: string, isEnabled = 0, organizationId: string | null = null) => ({
			tenantId,
			code,
			organizationId,
			isEnabled
		});

		beforeAll(() => {
			directory = mkdtempSync(join(tmpdir(), 'chat-administration-feature-seed-'));
		});

		afterAll(() => rmSync(directory, { recursive: true, force: true }));

		beforeEach(async () => {
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: join(directory, `${randomUUID()}.sqlite3`),
				logging: false
			});
			await dataSource.initialize();
			await dataSource.query(`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`);
			await dataSource.query(
				`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "name" varchar NOT NULL, "code" varchar NOT NULL, "description" varchar NOT NULL, "image" varchar, "link" varchar NOT NULL, "status" varchar, "icon" varchar, "isPaid" boolean NOT NULL DEFAULT (0))`
			);
			await dataSource.query(
				`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime, "tenantId" varchar, "organizationId" varchar, "featureId" varchar NOT NULL, "isEnabled" boolean NOT NULL DEFAULT (1))`
			);
			await dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-chat', 'Chat', 'FEATURE_CHAT', 'Chat.', 'pages/chat')`
			);
			await dataSource.query(
				`INSERT INTO "tenant" ("id", "deletedAt") VALUES ('acme', NULL), ('bluebird', NULL), ('cedar', datetime('now'))`
			);
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ('t-chat', 'acme', 'f-chat', 1)`
			);
		});

		afterEach(() => dataSource.destroy());

		it('adds the two rows and a disabled tenant-wide toggle of each for every live tenant', async () => {
			await up();

			const written = (await features()).filter((row) => row['code'] !== 'FEATURE_CHAT');
			expect(written.map(({ id, ...row }) => row)).toEqual([...CHAT_ADMINISTRATION_FEATURE_ROWS]);
			for (const { id } of written) expect(id).toMatch(/^[0-9a-f-]{36}$/);
			expect(await toggles()).toEqual([
				toggle('acme', 'FEATURE_CHAT', 1),
				toggle('acme', ADMINISTRATION),
				toggle('acme', TEAMS),
				toggle('bluebird', ADMINISTRATION),
				toggle('bluebird', TEAMS)
			]);
		});

		it('writes nothing the second time', async () => {
			await up();
			const before = await everything();

			await up();

			expect(await everything()).toEqual(before);
		});

		it('keeps the row of a fresh installation and what an administrator chose, and fills in the rest', async () => {
			await dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-admin', 'Chat administration', ?, 'Written by the seed.', 'pages/chat/settings')`,
				[ADMINISTRATION]
			);
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") VALUES ('a1', 'acme', NULL, 'f-admin', 1, NULL), ('b1', 'bluebird', 'org-1', 'f-admin', 1, NULL), ('b2', 'bluebird', NULL, 'f-admin', 1, datetime('now'))`
			);

			await up();

			const [row] = (await features()).filter((feature) => feature['code'] === ADMINISTRATION);
			expect(row).toMatchObject({ id: 'f-admin', description: 'Written by the seed.' });
			expect((await toggles()).filter((entry) => entry['code'] === ADMINISTRATION)).toEqual([
				toggle('acme', ADMINISTRATION, 1),
				// A switched-off tenant default beside the organization's own choice; the deleted toggle counts for nothing.
				toggle('bluebird', ADMINISTRATION),
				toggle('bluebird', ADMINISTRATION, 1),
				toggle('bluebird', ADMINISTRATION, 1, 'org-1')
			]);
		});

		it('takes nothing back: the rows and the choices may not be its own', async () => {
			await up();
			const before = await everything();

			await migration().down();

			expect(await everything()).toEqual(before);
		});
	});

	describe.each(['postgres', 'mysql'] as const)('on %s', (type) => {
		/** Runs `up` over a server double: no row yet, two live tenants, the lock granted or not. */
		const record = async (acquired = 1) => {
			const statements: Array<{ sql: string; parameters: unknown[] }> = [];
			const query = async (sql: string, parameters: unknown[] = []) => {
				statements.push({ sql, parameters });
				if (sql.startsWith('SELECT DATABASE()')) return [{ database: 'gauzy_acme' }];
				if (sql.startsWith('SELECT GET_LOCK')) return [{ acquired }];
				return /FROM ["`]tenant["`]/.test(sql) ? [{ id: 'acme' }, { id: 'bluebird' }] : [];
			};
			const queryRunner = { connection: { options: { type } }, query } as unknown as QueryRunner;
			let error: Error | undefined;
			await migration()
				.up(queryRunner)
				.catch((reason: Error) => (error = reason));
			return { statements, error };
		};

		it('writes both rows and a disabled toggle per tenant, quoted and bound for the dialect', async () => {
			const { statements, error } = await record();
			expect(error).toBeUndefined();
			const inserts = statements.filter(({ sql }) => sql.startsWith('INSERT'));
			const [quote, foreignQuote] = type === 'postgres' ? ['"', '`'] : ['`', '"'];
			expect(inserts).toHaveLength(6);
			for (const { sql, parameters } of statements) {
				if (sql.startsWith('INSERT') || sql.includes('FROM')) expect(sql).toContain(quote);
				expect(sql).not.toContain(foreignQuote);
				const placeholders = type === 'postgres' ? (sql.match(/\$\d+/g) ?? []) : (sql.match(/\?/g) ?? []);
				expect(placeholders).toHaveLength(parameters.length);
			}
			const off = type === 'postgres' ? false : 0;
			const toggles = inserts.filter(({ sql }) => sql.includes('feature_organization'));
			expect(toggles.map(({ parameters }) => [parameters[1], parameters[3]])).toEqual([
				['acme', off],
				['bluebird', off],
				['acme', off],
				['bluebird', off]
			]);
		});

		it('writes under the lock of the chat migrations', async () => {
			const { statements } = await record();
			const sql = statements.map((statement) => statement.sql);
			const firstWrite = sql.findIndex((statement) => statement.startsWith('INSERT'));
			if (type === 'postgres') {
				expect(statements[0]).toEqual({
					sql: 'SELECT pg_advisory_xact_lock(hashtext($1))',
					parameters: ['gauzy-chat:migrations']
				});
				return;
			}
			const taken = sql.findIndex((statement) => statement.startsWith('SELECT GET_LOCK'));
			expect(taken).toBeGreaterThanOrEqual(0);
			expect(taken).toBeLessThan(firstWrite);
			expect(sql[sql.length - 1]).toContain('RELEASE_LOCK');
		});
	});

	it('writes nothing on MySQL when another process keeps the lock', async () => {
		const statements: string[] = [];
		const query = async (sql: string) => {
			statements.push(sql);
			if (sql.startsWith('SELECT DATABASE()')) return [{ database: 'gauzy_acme' }];
			return sql.startsWith('SELECT GET_LOCK') ? [{ acquired: 0 }] : [];
		};
		const queryRunner = { connection: { options: { type: 'mysql' } }, query } as unknown as QueryRunner;

		await expect(migration().up(queryRunner)).rejects.toThrow();
		expect(statements.filter((sql) => sql.startsWith('INSERT'))).toEqual([]);
	});
});
