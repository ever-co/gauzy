/**
 * On MySQL the catalog data step and the item master seed run under one named lock, from before they read the
 * tenants to after their last insert, so two instances upgrading one database run them one after the other.
 *
 * The statements are recorded from a query runner that answers as a MySQL connection would. `@gauzy/core` is
 * replaced by its migration helpers module, which is what the migrations import from it: the barrel boots the
 * whole application.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { MigrationInterface, QueryRunner } from 'typeorm';
import { databaseScopedMysqlLockName } from '@gauzy/core';
import { EnableCatalogForActiveTenants1791000022140 } from './migrations/1791000022140-EnableCatalogForActiveTenants';
import { SeedItemMasterFeature1791000022150 } from './migrations/1791000022150-SeedItemMasterFeature';

/** The catalog lock of `gauzy_acme`, the database the runner answers. */
const LOCK = databaseScopedMysqlLockName('gauzy-catalog:migrations', 'gauzy_acme');
const DATABASE_READ = 'SELECT DATABASE() AS `database`';

interface IRecordedRunner {
	readonly queryRunner: QueryRunner;
	readonly statements: string[];
}

/**
 * A MySQL query runner that records every statement. A tenant and a feature row exist, so both migrations reach
 * their inserts; `failOn` makes the first statement matching it throw.
 */
function mysqlRunner(options: { acquired?: number; failOn?: RegExp } = {}): IRecordedRunner {
	const statements: string[] = [];
	const query = async (sql: string) => {
		statements.push(sql);
		if (options.failOn?.test(sql)) {
			throw new Error('write refused');
		}
		if (sql === DATABASE_READ) {
			return [{ database: 'gauzy_acme' }];
		}
		if (sql.includes('GET_LOCK')) {
			return [{ acquired: options.acquired ?? 1 }];
		}
		if (sql.startsWith('SELECT `id` FROM `feature`')) {
			return [{ id: 'feature-1' }];
		}
		if (sql.startsWith('SELECT `tenant`.`id`')) {
			return [{ id: 'tenant-1' }];
		}
		return [];
	};
	const queryRunner = {
		connection: { options: { type: 'mysql' } },
		hasTable: async () => true,
		query
	} as unknown as QueryRunner;

	return { queryRunner, statements };
}

const MIGRATIONS: Array<[string, () => MigrationInterface]> = [
	['EnableCatalogForActiveTenants1791000022140', () => new EnableCatalogForActiveTenants1791000022140()],
	['SeedItemMasterFeature1791000022150', () => new SeedItemMasterFeature1791000022150()]
];

describe('the catalog data migrations on MySQL', () => {
	beforeEach(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it.each(MIGRATIONS)('%s takes the named lock first and releases it last', async (_name, migration) => {
		const { queryRunner, statements } = mysqlRunner();

		await migration().up(queryRunner);

		expect(statements[0]).toBe(DATABASE_READ);
		expect(statements[1]).toBe('SELECT GET_LOCK(?, 120) AS `acquired`');
		expect(statements[statements.length - 1]).toBe('SELECT RELEASE_LOCK(?)');
		expect(statements.some((sql) => sql.startsWith('INSERT INTO'))).toBe(true);
		expect(statements.filter((sql) => sql.includes('_LOCK('))).toHaveLength(2);
	});

	it.each(MIGRATIONS)('%s releases the lock when a write fails', async (_name, migration) => {
		const { queryRunner, statements } = mysqlRunner({ failOn: /^INSERT INTO/ });

		await expect(migration().up(queryRunner)).rejects.toThrow('write refused');

		expect(statements[1]).toBe('SELECT GET_LOCK(?, 120) AS `acquired`');
		expect(statements[statements.length - 1]).toBe('SELECT RELEASE_LOCK(?)');
	});

	it.each(MIGRATIONS)('%s writes nothing when the lock cannot be taken', async (_name, migration) => {
		const { queryRunner, statements } = mysqlRunner({ acquired: 0 });

		await expect(migration().up(queryRunner)).rejects.toThrow(LOCK);

		expect(statements).toEqual([DATABASE_READ, 'SELECT GET_LOCK(?, 120) AS `acquired`']);
	});
});
