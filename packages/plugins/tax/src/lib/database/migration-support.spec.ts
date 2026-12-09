// The kernel barrel boots the whole application graph; this module reads only the dialect helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { taxMysqlMigrationLockName } from './migration-support';

/** MySQL refuses a named lock whose name is longer than this. */
const MYSQL_LOCK_NAME_LIMIT = 64;

describe('taxMysqlMigrationLockName', () => {
	it('gives two databases on one server two locks', () => {
		expect(taxMysqlMigrationLockName('gauzy_acme')).not.toBe(taxMysqlMigrationLockName('gauzy_birch'));
	});

	it('gives one database the same lock in every process', () => {
		expect(taxMysqlMigrationLockName('gauzy_acme')).toBe(taxMysqlMigrationLockName('gauzy_acme'));
	});

	it('names the package and stays within the length MySQL accepts, however long the database name', () => {
		const name = taxMysqlMigrationLockName('gauzy_'.repeat(20));

		expect(name.startsWith('gauzy-tax:migrations:')).toBe(true);
		expect(name.length).toBeLessThanOrEqual(MYSQL_LOCK_NAME_LIMIT);
	});
});
