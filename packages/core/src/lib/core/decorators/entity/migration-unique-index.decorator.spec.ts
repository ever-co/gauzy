import { getMetadataArgsStorage } from 'typeorm';
import { MetadataStorage } from '@mikro-orm/core';
import { ColumnIndex } from './column-index.decorator';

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
		restoreVariable('DB_TYPE', previousType);
	}
	return decorators as Decorators;
}

function restoreVariable(name: string, previous: string | undefined): void {
	if (previous === undefined) {
		delete process.env[name];
		return;
	}
	process.env[name] = previous;
}

/** The indexes TypeORM records for `target`. */
function typeOrmIndexesOf(target: object) {
	const indexes = getMetadataArgsStorage().indices.filter((index) => index.target === target);
	return indexes.map(({ name, columns, unique, where, synchronize }) => ({
		name,
		columns,
		unique,
		where,
		synchronize
	}));
}

/** The indexes TypeORM records for a class `decorate` decorates. */
function declaredBy(decorate: ClassDecorator) {
	class Target {}
	decorate(Target);
	return typeOrmIndexesOf(Target);
}

let decoratedClasses = 0;

/**
 * What each ORM records for a class `decorate` decorates while `DB_ORM` is `orm`. MikroORM keys its metadata by the
 * class name, so each class gets a name of its own.
 */
function declaredForBothBy(orm: string, decorate: ClassDecorator) {
	decoratedClasses += 1;
	const name = `Decorated${decoratedClasses}`;
	const Target = { [name]: class {} }[name];
	const previousOrm = process.env.DB_ORM;
	process.env.DB_ORM = orm;
	try {
		decorate(Target);
	} finally {
		restoreVariable('DB_ORM', previousOrm);
	}
	const { indexes, uniques } = MetadataStorage.getMetadataFromDecorator(Target);
	return { typeOrm: typeOrmIndexesOf(Target), mikroOrm: { indexes, uniques } };
}

/** The columns TypeORM records for a class `decorate` decorates, and whether the class gets a property for them. */
function columnsDeclaredBy(decorate: ClassDecorator) {
	class Target {}
	decorate(Target);
	const columns = getMetadataArgsStorage().columns.filter((column) => column.target === Target);
	return {
		columns: columns.map(({ propertyName, mode, options }) => ({ propertyName, mode, options })),
		properties: Object.getOwnPropertyNames(new Target())
	};
}

describe('the unique rules a migration holds in a form only some databases synchronize', () => {
	const WHERE = '"deletedAt" IS NULL';
	const TYPES = ['postgres', 'mysql', 'better-sqlite3', 'sqlite'];

	it('declares on MySQL only the generated key columns of the rules, never read or written', () => {
		const liveKey = {
			name: 'liveKey',
			type: 'varchar',
			length: 36,
			expression: "IF(`deletedAt` IS NULL, '0', `id`)",
			storage: 'STORED'
		} as const;
		const runningKey = {
			name: 'runningKey',
			type: 'tinyint',
			expression: 'IF(`isRunning` = 1, 1, NULL)',
			storage: 'VIRTUAL'
		} as const;
		const declared = TYPES.map((type) => [
			type,
			columnsDeclaredBy(decoratorsOn(type).MigrationKeyColumns(liveKey, runningKey))
		]);

		const neverReadOrWritten = { nullable: true, select: false, insert: false, update: false };
		const none = { columns: [], properties: [] };
		expect(declared).toEqual([
			['postgres', none],
			[
				'mysql',
				{
					columns: [
						{
							propertyName: 'liveKey',
							mode: 'regular',
							options: {
								type: 'varchar',
								length: 36,
								asExpression: "IF(`deletedAt` IS NULL, '0', `id`)",
								generatedType: 'STORED',
								...neverReadOrWritten
							}
						},
						{
							propertyName: 'runningKey',
							mode: 'regular',
							options: {
								type: 'tinyint',
								length: undefined,
								asExpression: 'IF(`isRunning` = 1, 1, NULL)',
								generatedType: 'VIRTUAL',
								...neverReadOrWritten
							}
						}
					],
					properties: []
				}
			],
			['better-sqlite3', none],
			['sqlite', none]
		]);
	});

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

	it('declares a partial rule on MySQL on the key columns the migration holds it on', () => {
		const declared = TYPES.map((type) => [
			type,
			declaredBy(
				decoratorsOn(type).MigrationPartialUniqueIndex('UQ_rule', ['first', 'second'], WHERE, [
					'first',
					'second',
					'liveKey'
				])
			)
		]);

		const rule = {
			name: 'UQ_rule',
			columns: ['first', 'second'],
			unique: true,
			where: WHERE,
			synchronize: true
		};
		const onKeyColumns = { ...rule, columns: ['first', 'second', 'liveKey'], where: undefined };
		expect(declared).toEqual([
			['postgres', [rule]],
			['mysql', [onKeyColumns]],
			['better-sqlite3', [rule]],
			['sqlite', [rule]]
		]);
	});

	it.each(['mikro-orm', 'typeorm'])(
		'declares a partial rule for MikroORM as ColumnIndex does under DB_ORM=%s, on every database',
		(orm) => {
			const declared = TYPES.map((type) => {
				const decorators = decoratorsOn(type);
				const columns = ['first', 'second'];
				const asColumnIndex = declaredForBothBy(
					orm,
					ColumnIndex('UQ_rule', columns, { unique: true, where: WHERE })
				);
				const asPartialRule = declaredForBothBy(
					orm,
					decorators.MultiORMPartialUniqueIndex('UQ_rule', columns, WHERE, ['first', 'second', 'liveKey'])
				);
				const asTypeOrmRule = declaredBy(
					decorators.MigrationPartialUniqueIndex('UQ_rule', columns, WHERE, ['first', 'second', 'liveKey'])
				);
				return {
					type,
					mikroOrm: asPartialRule.mikroOrm,
					typeOrm: asPartialRule.typeOrm,
					expected: { mikroOrm: asColumnIndex.mikroOrm, typeOrm: asTypeOrmRule }
				};
			});

			for (const { type, mikroOrm, typeOrm, expected } of declared) {
				expect({ type, mikroOrm, typeOrm }).toEqual({ type, ...expected });
			}
		}
	);

	it('declares a partial rule for MikroORM under DB_ORM=mikro-orm only', () => {
		const rule = decoratorsOn('postgres').MultiORMPartialUniqueIndex('UQ_rule', ['first', 'second'], WHERE, [
			'first',
			'second',
			'liveKey'
		]);

		expect({
			mikroOrm: declaredForBothBy('mikro-orm', rule).mikroOrm,
			typeOrm: declaredForBothBy('typeorm', rule).mikroOrm
		}).toEqual({
			mikroOrm: {
				indexes: [{ name: 'UQ_rule', properties: ['first', 'second'] }],
				uniques: [{ properties: ['first', 'second'] }]
			},
			typeOrm: { indexes: [], uniques: [] }
		});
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
