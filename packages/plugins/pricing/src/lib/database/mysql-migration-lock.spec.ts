/**
 * The kernel barrel boots the whole application graph; the migrations read only the dialect helpers, so the
 * barrel is the helpers' own module here.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { MigrationInterface, QueryRunner } from 'typeorm';
import { databaseScopedMysqlLockName } from '@gauzy/core';
import { SeedPricingRulesFeature1791000023105 } from './migrations/1791000023105-SeedPricingRulesFeature';
import { EnableUsedCommerceSubFeatures1791000023120 } from './migrations/1791000023120-EnableUsedCommerceSubFeatures';
import { EnablePricingAndPromotionForTenantsUsingThem1791000023125 } from './migrations/1791000023125-EnablePricingAndPromotionForTenantsUsingThem';
import { PRICING_MIGRATIONS_LOCK } from './pricing-migration-sql';

/** The pricing lock of `gauzy_acme`, the database the runner answers. */
const LOCK = databaseScopedMysqlLockName(PRICING_MIGRATIONS_LOCK, 'gauzy_acme');

/**
 * On MySQL the pricing data steps run under a named lock, from before they look for tenants without a toggle to
 * after their last write: `lockMigrations` locks PostgreSQL only, so two processes starting together could both
 * write the same toggle. The statements are recorded instead of executed.
 */

interface IRecordedStatement {
	sql: string;
	parameters: unknown[];
}

interface IRecordingOptions {
	/** What `GET_LOCK` answers: 1 when the lock is taken, 0 when another process held it past the wait. */
	acquired?: number;
	/** A statement the database refuses. */
	refuses?: RegExp;
}

/** A MySQL query runner holding one catalogue row and one tenant without a toggle, recording each statement. */
function recordingMysqlRunner(options: IRecordingOptions = {}) {
	const recorded: IRecordedStatement[] = [];
	const queryRunner = {
		connection: { options: { type: 'mysql' } },
		hasTable: async () => true,
		query: async (sql: string, parameters: unknown[] = []) => {
			recorded.push({ sql, parameters });
			if (options.refuses?.test(sql)) {
				throw new Error('the database refused the statement');
			}
			if (sql.includes('DATABASE()')) {
				return [{ database: 'gauzy_acme' }];
			}
			if (sql.includes('GET_LOCK')) {
				return [{ acquired: options.acquired ?? 1 }];
			}
			if (sql.startsWith('SELECT `id` FROM `feature`')) {
				return [{ id: '00000000-0000-4000-8000-0000000f0001' }];
			}
			if (sql.includes('AS `tenantId` FROM `tenant`')) {
				return [{ tenantId: '00000000-0000-4000-8000-00000000a001' }];
			}
			return [];
		}
	};
	return { queryRunner: queryRunner as unknown as QueryRunner, recorded };
}

const MIGRATIONS: Array<[string, () => MigrationInterface]> = [
	['SeedPricingRulesFeature1791000023105', () => new SeedPricingRulesFeature1791000023105()],
	['EnableUsedCommerceSubFeatures1791000023120', () => new EnableUsedCommerceSubFeatures1791000023120()],
	[
		'EnablePricingAndPromotionForTenantsUsingThem1791000023125',
		() => new EnablePricingAndPromotionForTenantsUsingThem1791000023125()
	]
];

describe.each(MIGRATIONS)('%s on MySQL', (_name, migration) => {
	beforeEach(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	it('takes the named lock before its first statement and releases it after its last write', async () => {
		const { queryRunner, recorded } = recordingMysqlRunner();

		await migration().up(queryRunner);

		const [databaseRead, first] = recorded;
		const last = recorded[recorded.length - 1];
		const writes = recorded.filter((statement) => /^(INSERT|UPDATE)/.test(statement.sql));
		expect(databaseRead.sql).toBe('SELECT DATABASE() AS `database`');
		expect(first.sql).toContain('GET_LOCK');
		expect(first.parameters[0]).toBe(LOCK);
		expect(last).toEqual({ sql: 'SELECT RELEASE_LOCK(?)', parameters: [LOCK] });
		expect(writes.length).toBeGreaterThan(0);
		expect(recorded.filter((statement) => statement.sql.includes('_LOCK('))).toHaveLength(2);
	});

	it('releases the lock when a write fails, and fails with it', async () => {
		const { queryRunner, recorded } = recordingMysqlRunner({ refuses: /^INSERT INTO `feature_organization`/ });

		await expect(migration().up(queryRunner)).rejects.toThrow('the database refused the statement');

		expect(recorded[1].sql).toContain('GET_LOCK');
		expect(recorded[recorded.length - 1].sql).toBe('SELECT RELEASE_LOCK(?)');
	});

	it('writes nothing, and releases nothing, when another process holds the lock past the wait', async () => {
		const { queryRunner, recorded } = recordingMysqlRunner({ acquired: 0 });

		await expect(migration().up(queryRunner)).rejects.toThrow(/PRICING_MIGRATIONS_LOCKED/);

		expect(recorded.map((statement) => statement.sql)).toEqual([
			'SELECT DATABASE() AS `database`',
			expect.stringContaining('GET_LOCK')
		]);
	});
});
