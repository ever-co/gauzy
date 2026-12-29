/**
 * `uuid` ships ESM only, which Jest does not transform out of `node_modules`: a counter keeps the ids unique and the
 * module graph CommonJS, as `feature-flag-resolution.spec.ts` does.
 */
jest.mock('uuid', () => {
	let counter = 0;
	return { v4: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}` };
});

/** The configuration reads a `.env` file as it loads: a developer's own file must not bring the flag back. */
jest.mock('dotenv', () => ({ config: jest.fn(() => ({ parsed: {} })) }));

/**
 * The defaults under test are the code's own: a flag set where the tests run must not change them. It is unset before
 * anything below loads the configuration, and given back after the file.
 */
const flagWhereTestsRun = process.env.FEATURE_DRIVE;
delete process.env.FEATURE_DRIVE;
afterAll(() => {
	if (flagWhereTestsRun !== undefined) {
		process.env.FEATURE_DRIVE = flagWhereTestsRun;
	}
});

/** Loaded first, as the other feature specs do: the feature graph re-enters the entity graph. */
import '../core/entities/internal';

import { DataSource, QueryRunner } from 'typeorm';
import { gauzyToggleFeatures } from '@gauzy/config';
import { FeatureEnum } from '@gauzy/contracts';
import {
	DRIVE_FEATURE_ROW,
	SeedDriveFeature1791000046190
} from '../database/migrations/1791000046190-SeedDriveFeature';
import { DEFAULT_FEATURES } from './default-features';
import { isFeatureEnabledByDefault } from './feature-default-state';

const CODE = FeatureEnum.FEATURE_DRIVE;
const ACME = 'tenant-acme';
const GLOBEX = 'tenant-globex';

/** The secrets a production deployment does not start without, as values of this spec alone. */
const PRODUCTION_SECRETS = Object.fromEntries(
	['JWT_SECRET', 'JWT_REFRESH_TOKEN_SECRET', 'JWT_VERIFICATION_TOKEN_SECRET', 'EXPRESS_SESSION_SECRET'].map(
		(name) => [name, `${name} of drive-feature.spec.ts`]
	)
);

/**
 * Loads something afresh in a deployment that sets `FEATURE_DRIVE` to the value, or leaves it out. The value is given
 * either way: the Nest configuration module reads `.env` on its own, and by now it may have set the flag from there.
 */
function inDeployment<T>(value: string | undefined, load: () => T): T {
	const environment = jest.replaceProperty(process, 'env', {
		...process.env,
		...PRODUCTION_SECRETS,
		FEATURE_DRIVE: value
	});
	try {
		let loaded: T;
		jest.isolateModules(() => {
			loaded = load();
		});
		return loaded;
	} finally {
		environment.restore();
	}
}

describe('the drive feature', () => {
	it('is off unless the deployment sets exactly true', () => {
		const configuredWith = (value: string | undefined): boolean =>
			inDeployment(value, () => require('@gauzy/config').gauzyToggleFeatures[CODE]);

		expect(configuredWith(undefined)).toBe(false);
		expect(configuredWith('false')).toBe(false);
		expect(configuredWith('1')).toBe(false);
		expect(configuredWith('TRUE')).toBe(false);
		expect(configuredWith('true')).toBe(true);
	});

	it('is declared the same way in the production environment', () => {
		const productionFlag = (value: string | undefined): boolean =>
			inDeployment(
				value,
				() => require('@gauzy/config/src/lib/environments/environment.prod').gauzyToggleFeatures[CODE]
			);

		expect(productionFlag(undefined)).toBe(false);
		expect(productionFlag('1')).toBe(false);
		expect(productionFlag('true')).toBe(true);
	});

	it('is off in the catalogue and for a scope that never switched it', () => {
		const entries = DEFAULT_FEATURES.filter((feature) => feature.code === CODE);

		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ isEnabled: false });
		expect(gauzyToggleFeatures[CODE]).toBe(false);
		expect(isFeatureEnabledByDefault(CODE)).toBe(false);
	});

	it('seeds the same catalogue row as the fresh-install seed writes', () => {
		const { name, code, description, image, link, status, icon } = DEFAULT_FEATURES.find(
			(feature) => feature.code === CODE
		);

		expect({ name, code, description, image, link, status, icon }).toEqual(DRIVE_FEATURE_ROW);
	});
});

describe('the drive feature seed on SQLite', () => {
	let dataSource: DataSource;

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		await dataSource.query(
			`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL,
			"code" varchar NOT NULL, "description" varchar, "image" varchar, "link" varchar, "status" varchar, "icon" varchar)`
		);
		await dataSource.query(
			`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "featureId" varchar NOT NULL,
			"tenantId" varchar, "organizationId" varchar, "isEnabled" boolean NOT NULL DEFAULT (1), "deletedAt" datetime)`
		);
		await dataSource.query(`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`);
		await dataSource.query(
			`INSERT INTO "tenant" ("id", "deletedAt") VALUES (?, NULL), (?, NULL), ('tenant-gone', datetime('now'))`,
			[ACME, GLOBEX]
		);
		await dataSource.query(
			`INSERT INTO "feature" ("id", "name", "code") VALUES ('documents', 'Documents', 'FEATURE_DOCUMENTS')`
		);
		await dataSource.query(
			`INSERT INTO "feature_organization" ("id", "featureId", "tenantId") VALUES ('documents-on', 'documents', ?)`,
			[ACME]
		);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await dataSource.destroy();
	});

	const run = async (direction: 'up' | 'down', migration = new SeedDriveFeature1791000046190()) => {
		const queryRunner = dataSource.createQueryRunner();
		try {
			await migration[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	};

	const rows = (code: string) => dataSource.query(`SELECT * FROM "feature" WHERE "code" = ?`, [code]);
	const everything = async () => ({
		features: await dataSource.query(`SELECT * FROM "feature" ORDER BY "id"`),
		toggles: await dataSource.query(`SELECT * FROM "feature_organization" ORDER BY "id"`)
	});
	const toggles = (featureId: string) =>
		dataSource.query(
			`SELECT "tenantId", "organizationId", "isEnabled" FROM "feature_organization" WHERE "featureId" = ?
			ORDER BY "tenantId"`,
			[featureId]
		);

	it('adds the catalogue row, off for every live tenant', async () => {
		await run('up');

		const [row] = await rows(CODE);
		expect(row).toMatchObject(DRIVE_FEATURE_ROW);
		expect(await toggles(row.id)).toEqual([
			{ tenantId: ACME, organizationId: null, isEnabled: 0 },
			{ tenantId: GLOBEX, organizationId: null, isEnabled: 0 }
		]);
	});

	it('changes nothing when it runs again', async () => {
		await run('up');
		const once = await everything();

		await run('up');

		expect(await everything()).toEqual(once);
	});

	it('leaves a toggle a tenant set as it is', async () => {
		await run('up');
		const [{ id }] = await rows(CODE);
		await dataSource.query(
			`UPDATE "feature_organization" SET "isEnabled" = 1 WHERE "featureId" = ? AND "tenantId" = ?`,
			[id, ACME]
		);

		await run('up');

		expect(await toggles(id)).toEqual([
			{ tenantId: ACME, organizationId: null, isEnabled: 1 },
			{ tenantId: GLOBEX, organizationId: null, isEnabled: 0 }
		]);
	});

	it('writes no toggle where the deployment has the feature on by default', async () => {
		const migration = inDeployment('true', () => {
			const {
				SeedDriveFeature1791000046190: Seed
			} = require('../database/migrations/1791000046190-SeedDriveFeature');
			return new Seed() as SeedDriveFeature1791000046190;
		});

		await run('up', migration);

		const [row] = await rows(CODE);
		expect(row).toMatchObject(DRIVE_FEATURE_ROW);
		expect(await toggles(row.id)).toEqual([]);
	});

	it('removes the row and the toggles on it when reverted, and leaves the other features alone', async () => {
		const before = await everything();
		await run('up');

		await run('down');

		expect(await everything()).toEqual(before);
	});

	it('leaves a database without the catalogue alone', async () => {
		for (const table of ['feature_organization', 'feature', 'tenant']) {
			await dataSource.query(`DROP TABLE "${table}"`);
		}

		await run('up');
		await run('down');

		expect(await dataSource.query(`SELECT name FROM sqlite_master WHERE type = 'table'`)).toEqual([]);
	});
});

describe('the drive feature seed on the other databases, by its statements', () => {
	type Statement = [sql: string, parameters: unknown[]];

	/** A runner of the dialect over a catalogue without the row and one live tenant. */
	const recordingRunner = (type: 'postgres' | 'mysql') => {
		const statements: Statement[] = [];
		const answer = (sql: string): unknown[] => {
			if (sql.includes('GET_LOCK')) {
				return [{ acquired: 1 }];
			}
			if (sql.includes('DATABASE()')) {
				return [{ database: 'gauzy' }];
			}
			return sql.includes('NOT EXISTS') ? [{ tenantId: ACME }] : [];
		};
		const query = async (sql: string, parameters: unknown[] = []) => {
			statements.push([sql, parameters]);
			return answer(sql);
		};
		const queryRunner = {
			connection: { options: { type } },
			dataSource: { options: { type } },
			hasTable: async () => true,
			query
		} as unknown as QueryRunner;
		return { queryRunner, statements };
	};

	beforeEach(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	it('takes the core lock on PostgreSQL and writes with positional parameters', async () => {
		const { queryRunner, statements } = recordingRunner('postgres');

		await new SeedDriveFeature1791000046190().up(queryRunner);

		const [lock, find, insertFeature, findTenants, insertToggle, ...more] = statements;
		const featureId = insertFeature[1][0];
		expect(lock).toEqual(['SELECT pg_advisory_xact_lock(hashtext($1))', ['gauzy-core:migrations']]);
		expect(find).toEqual(['SELECT "id" FROM "feature" WHERE "code" = $1', [CODE]]);
		expect(insertFeature).toEqual([
			'INSERT INTO "feature" ("id", "name", "code", "description", "image", "link", "status", "icon") ' +
				'VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
			[
				featureId,
				DRIVE_FEATURE_ROW.name,
				CODE,
				DRIVE_FEATURE_ROW.description,
				DRIVE_FEATURE_ROW.image,
				DRIVE_FEATURE_ROW.link,
				DRIVE_FEATURE_ROW.status,
				DRIVE_FEATURE_ROW.icon
			]
		]);
		expect(findTenants).toEqual([
			'SELECT "t"."id" AS "tenantId" FROM "tenant" "t" WHERE "t"."deletedAt" IS NULL AND NOT EXISTS (' +
				'SELECT 1 FROM "feature_organization" "fo" WHERE "fo"."featureId" = $1 AND "fo"."tenantId" = "t"."id"' +
				' AND "fo"."organizationId" IS NULL AND "fo"."deletedAt" IS NULL)',
			[featureId]
		]);
		expect(insertToggle).toEqual([
			'INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ($1, $2, $3, false)',
			[expect.any(String), ACME, featureId]
		]);
		expect(more).toEqual([]);
	});

	it('does all of it under a named lock of the database on MySQL', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await new SeedDriveFeature1791000046190().up(queryRunner);

		const indexOf = (text: string) => statements.findIndex(([sql]) => sql.includes(text));
		expect(indexOf('GET_LOCK')).toBeGreaterThanOrEqual(0);
		expect(indexOf('GET_LOCK')).toBeLessThan(indexOf('SELECT `id` FROM `feature` WHERE `code` = ?'));
		expect(statements.at(-1)[0]).toContain('RELEASE_LOCK');
		expect(statements.map(([sql]) => sql)).toContain(
			'INSERT INTO `feature` (`id`, `name`, `code`, `description`, `image`, `link`, `status`, `icon`) ' +
				'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
		);
		expect(statements.map(([sql]) => sql)).toContain(
			'INSERT INTO `feature_organization` (`id`, `tenantId`, `featureId`, `isEnabled`) VALUES (?, ?, ?, 0)'
		);
	});
});
