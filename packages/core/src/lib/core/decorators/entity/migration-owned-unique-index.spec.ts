import { IndexOptions } from 'typeorm';

type Helpers = typeof import('./migration-owned-unique-index');

/** The helpers as an installation on `type` reads them: the database type is read when the config module loads. */
function helpersOn(type: string): Helpers {
	const previousType = process.env.DB_TYPE;
	process.env.DB_TYPE = type;
	let helpers: Helpers | undefined;
	try {
		jest.isolateModules(() => {
			helpers = require('./migration-owned-unique-index');
		});
	} finally {
		restoreDatabaseType(previousType);
	}
	return helpers as Helpers;
}

function restoreDatabaseType(previousType: string | undefined): void {
	if (previousType === undefined) {
		delete process.env.DB_TYPE;
		return;
	}
	process.env.DB_TYPE = previousType;
}

/** What schema synchronization reads of the options. */
function synchronizeOf(options: IndexOptions): unknown {
	return (options as IndexOptions & { synchronize?: boolean }).synchronize;
}

describe('the unique rules a migration owns', () => {
	const WHERE = '"deletedAt" IS NULL';
	const TYPES = ['postgres', 'mysql', 'better-sqlite3', 'sqlite'];

	it('declares a unique rule among the rows `where` names, on every database', () => {
		for (const type of TYPES) {
			const helpers = helpersOn(type);
			for (const options of [
				helpers.migrationOwnedUniqueIndex(WHERE),
				helpers.migrationOwnedFoldedUniqueIndex(WHERE)
			]) {
				expect({ type, unique: options.unique, where: options.where }).toEqual({
					type,
					unique: true,
					where: WHERE
				});
			}
		}
	});

	it('leaves a rule on plain columns to its migration on MySQL only', () => {
		const synchronized = TYPES.map((type) => [
			type,
			synchronizeOf(helpersOn(type).migrationOwnedUniqueIndex(WHERE))
		]);

		expect(synchronized).toEqual([
			['postgres', true],
			['mysql', false],
			['better-sqlite3', true],
			['sqlite', true]
		]);
	});

	it('leaves a rule on folded scope columns to its migration on PostgreSQL and MySQL, and synchronizes it on SQLite', () => {
		const synchronized = TYPES.map((type) => [
			type,
			synchronizeOf(helpersOn(type).migrationOwnedFoldedUniqueIndex(WHERE))
		]);

		expect(synchronized).toEqual([
			['postgres', false],
			['mysql', false],
			['better-sqlite3', true],
			['sqlite', true]
		]);
	});
});
