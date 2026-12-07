import { getMetadataArgsStorage } from 'typeorm';

type Decorators = typeof import('./migration-unique-index.decorator');

/** The decorators as an installation on `type` reads them: the database type is read when the config module loads. */
function decoratorsOn(type: string): Decorators {
	const previousType = process.env.DB_TYPE;
	process.env.DB_TYPE = type;
	let decorators: Decorators | undefined;
	try {
		jest.isolateModules(() => {
			decorators = require('./migration-unique-index.decorator');
		});
	} finally {
		restoreDatabaseType(previousType);
	}
	return decorators as Decorators;
}

function restoreDatabaseType(previousType: string | undefined): void {
	if (previousType === undefined) {
		delete process.env.DB_TYPE;
		return;
	}
	process.env.DB_TYPE = previousType;
}

/** The indexes TypeORM records for a class `decorate` decorates. */
function declaredBy(decorate: ClassDecorator) {
	class Target {}
	decorate(Target);
	const indexes = getMetadataArgsStorage().indices.filter((index) => index.target === Target);
	return indexes.map(({ name, columns, unique, where, synchronize }) => ({
		name,
		columns,
		unique,
		where,
		synchronize
	}));
}

describe('the unique rules a migration holds in a form only some databases synchronize', () => {
	const WHERE = '"deletedAt" IS NULL';
	const TYPES = ['postgres', 'mysql', 'better-sqlite3', 'sqlite'];

	it('declares a rule the migration holds as a partial index on PostgreSQL and SQLite, and none on MySQL', () => {
		const declared = TYPES.map((type) => [
			type,
			declaredBy(decoratorsOn(type).MigrationPartialUniqueIndex('UQ_rule', ['first', 'second'], WHERE))
		]);

		const rule = {
			name: 'UQ_rule',
			columns: ['first', 'second'],
			unique: true,
			where: WHERE,
			synchronize: true
		};
		expect(declared).toEqual([
			['postgres', [rule]],
			['mysql', []],
			['better-sqlite3', [rule]],
			['sqlite', [rule]]
		]);
	});

	it('declares a rule folding a nullable scope on PostgreSQL only, left to its migration', () => {
		const declared = TYPES.map((type) => [
			type,
			declaredBy(decoratorsOn(type).MigrationFoldedUniqueIndex('UQ_rule', ['organizationId', 'code'], WHERE))
		]);

		const rule = {
			name: 'UQ_rule',
			columns: ['organizationId', 'code'],
			unique: true,
			where: WHERE,
			synchronize: false
		};
		expect(declared).toEqual([
			['postgres', [rule]],
			['mysql', []],
			['better-sqlite3', []],
			['sqlite', []]
		]);
	});
});
