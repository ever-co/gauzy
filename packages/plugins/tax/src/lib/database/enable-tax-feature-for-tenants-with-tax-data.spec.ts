/**
 * The kernel barrel boots the whole application graph; the migration reads only the dialect helpers, so the
 * barrel is the helpers' own module here.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { QueryRunner } from 'typeorm';
import { EnableTaxFeatureForTenantsWithTaxData1791000078100 } from './migrations/1791000078100-EnableTaxFeatureForTenantsWithTaxData';
import { taxMysqlMigrationLockName } from './migration-support';
import { parameterMismatch } from './testing/bound-parameters';
import {
	ITaxFeatureToggleRow,
	TAX_FEATURE_ID,
	TaxFeatureDatabase,
	WAREHOUSE_FEATURE_ID
} from './testing/tax-feature-database';

/** Acme holds a rate, with the flag off for the tenant and for one organization. */
const ACME = 'tenant-acme';
/** Birch holds a category and no live tenant-wide toggle: only a soft-deleted one. */
const BIRCH = 'tenant-birch';
/** Cedar holds a regime it soft-deleted. */
const CEDAR = 'tenant-cedar';
/** Maple holds no tax data and switched the flag off. */
const MAPLE = 'tenant-maple';
/** Willow holds no tax data and has no toggle at all. */
const WILLOW = 'tenant-willow';
/** Pine holds no tax data and switched the flag off for one organization only. */
const PINE = 'tenant-pine';
/** Elm holds no tax data, has no toggle and is soft-deleted. */
const ELM = 'tenant-elm';

describe('EnableTaxFeatureForTenantsWithTaxData1791000078100 on SQLite', () => {
	let database: TaxFeatureDatabase;

	const taxTogglesOf = async (tenantId: string): Promise<ITaxFeatureToggleRow[]> =>
		(await database.toggles()).filter((row) => row.tenantId === tenantId && row.featureId === TAX_FEATURE_ID);

	const idsAndStates = (rows: ITaxFeatureToggleRow[]) => rows.map((row) => [row.id, row.isEnabled]);

	beforeEach(async () => {
		database = await TaxFeatureDatabase.open();
		for (const tenantId of [ACME, BIRCH, CEDAR, MAPLE, WILLOW, PINE]) {
			await database.addTenant(tenantId);
		}
		await database.addTenant(ELM, '2026-01-01 00:00:00');

		await database.addTaxRow('tax_rate', 'rate-acme', ACME);
		await database.addTaxRow('tax_category', 'category-birch', BIRCH);
		await database.addTaxRow('tax_regime', 'regime-cedar', CEDAR, '2026-01-01 00:00:00');

		await database.addToggle('acme-tenant', ACME, false);
		await database.addToggle('acme-org', ACME, false, { organizationId: 'acme-org-a' });
		await database.addToggle('acme-warehouse', ACME, false, { featureId: WAREHOUSE_FEATURE_ID });
		await database.addToggle('birch-deleted', BIRCH, false, { deletedAt: '2026-01-01 00:00:00' });
		await database.addToggle('cedar-tenant', CEDAR, false);
		await database.addToggle('maple-tenant', MAPLE, false);
		await database.addToggle('pine-org', PINE, false, { organizationId: 'pine-org-a' });
	});

	afterEach(async () => {
		await database?.close();
	});

	it('switches on every toggle of a tenant holding tax data, tenant-wide and per organization', async () => {
		await database.runDataStep('up');

		expect(idsAndStates(await taxTogglesOf(ACME))).toEqual([
			['acme-tenant', 1],
			['acme-org', 1]
		]);
	});

	it('adds an enabled tenant-wide toggle where a tenant holding tax data has no live one', async () => {
		await database.runDataStep('up');

		const birch = await taxTogglesOf(BIRCH);
		const live = birch.filter((row) => row.deletedAt === null);
		const deleted = birch.filter((row) => row.deletedAt !== null);

		expect(live).toHaveLength(1);
		expect(live[0]).toEqual(expect.objectContaining({ organizationId: null, isEnabled: 1 }));
		expect(idsAndStates(deleted)).toEqual([['birch-deleted', 0]]);
	});

	it('counts soft-deleted tax rows, which the recover routes still restore', async () => {
		await database.runDataStep('up');

		expect(idsAndStates(await taxTogglesOf(CEDAR))).toEqual([['cedar-tenant', 1]]);
	});

	it('leaves the toggle a tenant without tax data switched off as it is', async () => {
		await database.runDataStep('up');

		expect(idsAndStates(await taxTogglesOf(MAPLE))).toEqual([['maple-tenant', 0]]);
	});

	it('gives a live tenant without tax data and without a tenant-wide toggle an enabled one', async () => {
		await database.runDataStep('up');

		const willow = await taxTogglesOf(WILLOW);
		expect(willow).toHaveLength(1);
		expect(willow[0]).toEqual(expect.objectContaining({ organizationId: null, isEnabled: 1, deletedAt: null }));
	});

	it('adds the tenant-wide toggle beside an organization toggle switched off, which stays off', async () => {
		await database.runDataStep('up');

		const pine = await taxTogglesOf(PINE);
		const organizationToggle = pine.filter((row) => row.organizationId !== null);
		const tenantToggle = pine.filter((row) => row.organizationId === null);

		expect(idsAndStates(organizationToggle)).toEqual([['pine-org', 0]]);
		expect(tenantToggle).toEqual([expect.objectContaining({ isEnabled: 1 })]);
	});

	it('gives a soft-deleted tenant without tax data no toggle', async () => {
		await database.runDataStep('up');

		expect(await taxTogglesOf(ELM)).toEqual([]);
	});

	it('leaves the toggles of every other feature as they are', async () => {
		await database.runDataStep('up');

		const warehouse = (await database.toggles()).filter((row) => row.featureId === WAREHOUSE_FEATURE_ID);
		expect(idsAndStates(warehouse)).toEqual([['acme-warehouse', 0]]);
	});

	it('changes nothing on a second run', async () => {
		await database.runDataStep('up');
		const once = await database.toggles();

		await database.runDataStep('up');

		expect(await database.toggles()).toEqual(once);
	});

	it('writes nothing when the catalogue has no tax feature', async () => {
		await database.dataSource.query(`DELETE FROM "feature" WHERE "id" = ?`, [TAX_FEATURE_ID]);
		const before = await database.toggles();

		await database.runDataStep('up');

		expect(await database.toggles()).toEqual(before);
	});

	it('keeps every toggle on the way down', async () => {
		await database.runDataStep('up');
		const after = await database.toggles();

		await database.runDataStep('down');

		expect(await database.toggles()).toEqual(after);
	});
});

/** What the recording runner below is told to do besides recording. */
interface IRecordingOptions {
	/** The `acquired` value the MySQL named lock answers with. */
	lockAcquired?: number;
	/** A statement prefix that fails, as the database would. */
	failingStatement?: string;
	/** The database `DATABASE()` names, `gauzy_acme` unless stated. */
	database?: string;
}

/**
 * A query runner for one dialect that records every statement, answers the catalogue read with one row and the
 * tenant read with one tenant, and refuses a statement whose placeholders do not match its parameters.
 */
const recordingRunner = (type: string, options: IRecordingOptions = {}) => {
	const statements: Array<{ sql: string; parameters: unknown[] }> = [];
	const queryRunner = {
		connection: { options: { type } },
		query: async (sql: string, parameters: unknown[] = []) => {
			statements.push({ sql, parameters });
			const mismatch = parameterMismatch(type, sql, parameters);
			if (mismatch !== null) {
				throw new Error(`${mismatch} in: ${sql}`);
			}
			const failingStatement = options.failingStatement;
			const fails = failingStatement !== undefined && sql.startsWith(failingStatement);
			if (fails) {
				throw new Error(`${failingStatement} failed`);
			}
			const readsDatabase = sql.startsWith('SELECT DATABASE()');
			const takesLock = sql.includes('GET_LOCK');
			const readsCatalogue = sql.includes('code');
			const readsTenants = sql.startsWith('SELECT') && sql.includes('NOT EXISTS');
			if (readsDatabase) return [{ database: options.database ?? 'gauzy_acme' }];
			if (takesLock) return [{ acquired: options.lockAcquired ?? 1 }];
			if (readsCatalogue) return [{ id: TAX_FEATURE_ID }];
			if (readsTenants) return [{ id: ACME }];
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
};

/** PostgreSQL and MySQL, statement by statement. */
describe.each([
	['postgres', /\$1/, '"'],
	['mysql', /\?/, '`']
])('EnableTaxFeatureForTenantsWithTaxData1791000078100 on %s', (type, placeholderPattern, quote) => {
	it('binds every parameter, quotes for the dialect and inserts the missing tenant-wide toggle enabled', async () => {
		const { queryRunner, statements } = recordingRunner(type);

		await new EnableTaxFeatureForTenantsWithTaxData1791000078100().up(queryRunner);

		const update = statements.find((statement) => statement.sql.startsWith('UPDATE'));
		const insert = statements.find((statement) => statement.sql.startsWith('INSERT'));
		const tenantRead = statements.find((statement) => statement.sql.includes('NOT EXISTS'));

		expect(update?.sql).toMatch(placeholderPattern);
		expect(update?.sql).toContain(`${quote}tax_category${quote}`);
		expect(update?.sql).toContain(`${quote}tax_rate${quote}`);
		expect(update?.sql).toContain(`${quote}tax_regime${quote}`);
		expect(update?.parameters).toEqual([TAX_FEATURE_ID]);
		expect(tenantRead?.sql).toContain(`OR ${quote}tenant${quote}.${quote}deletedAt${quote} IS NULL`);
		expect(insert?.sql).toContain('TRUE');
		expect(insert?.parameters).toEqual([expect.any(String), ACME, TAX_FEATURE_ID]);
	});
});

/**
 * MySQL has no transaction-scoped lock, so two processes starting together could both find a tenant without a
 * toggle and both insert one. The whole MySQL path runs under one named lock for that database.
 */
describe('EnableTaxFeatureForTenantsWithTaxData1791000078100 named lock on MySQL', () => {
	const LOCK = taxMysqlMigrationLockName('gauzy_acme');
	const readsDatabase = (sql: string) => sql.startsWith('SELECT DATABASE()');
	const takesLock = (sql: string) => sql.includes('GET_LOCK');
	const releasesLock = (sql: string) => sql.includes('RELEASE_LOCK');

	it('takes the lock before the first read and releases it after the last insert', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await new EnableTaxFeatureForTenantsWithTaxData1791000078100().up(queryRunner);

		const [databaseRead, lock] = statements;
		const last = statements[statements.length - 1];
		const verbs = statements.map((statement) => statement.sql.split(/\s/)[0]);
		const lastInsert = verbs.lastIndexOf('INSERT');

		expect(readsDatabase(databaseRead.sql)).toBe(true);
		expect(takesLock(lock.sql)).toBe(true);
		expect(lock.parameters).toEqual([LOCK]);
		expect(releasesLock(last.sql)).toBe(true);
		expect(last.parameters).toEqual([LOCK]);
		expect(lastInsert).toBe(statements.length - 2);
		expect(statements.filter((statement) => takesLock(statement.sql))).toHaveLength(1);
		expect(statements.filter((statement) => releasesLock(statement.sql))).toHaveLength(1);
	});

	it('takes the lock of its own database, so two databases on one server do not wait for each other', async () => {
		const birch = recordingRunner('mysql', { database: 'gauzy_birch' });

		await new EnableTaxFeatureForTenantsWithTaxData1791000078100().up(birch.queryRunner);

		const lock = birch.statements.find((statement) => takesLock(statement.sql));
		expect(lock?.parameters).toEqual([taxMysqlMigrationLockName('gauzy_birch')]);
		expect(lock?.parameters).not.toEqual([LOCK]);
	});

	it('releases the lock when a statement fails, and reports the failure', async () => {
		const { queryRunner, statements } = recordingRunner('mysql', { failingStatement: 'INSERT' });

		await expect(new EnableTaxFeatureForTenantsWithTaxData1791000078100().up(queryRunner)).rejects.toThrow(
			'INSERT failed'
		);

		const last = statements[statements.length - 1];
		expect(takesLock(statements[1].sql)).toBe(true);
		expect(releasesLock(last.sql)).toBe(true);
		expect(last.parameters).toEqual([LOCK]);
	});

	it('runs nothing when the lock cannot be taken', async () => {
		const { queryRunner, statements } = recordingRunner('mysql', { lockAcquired: 0 });

		await expect(new EnableTaxFeatureForTenantsWithTaxData1791000078100().up(queryRunner)).rejects.toThrow(
			`Could not acquire the MySQL migration lock ${LOCK}.`
		);

		expect(statements).toHaveLength(2);
		expect(readsDatabase(statements[0].sql)).toBe(true);
		expect(takesLock(statements[1].sql)).toBe(true);
	});
});
