import { randomUUID } from 'node:crypto';
import type { EntityMetadata as MikroOrmEntityMetadata } from '@mikro-orm/core';
import type {
	DataSource,
	DataSourceOptions,
	EntityMetadata as TypeOrmEntityMetadata,
	MigrationInterface
} from 'typeorm';
import {
	AccountingProfileState,
	AccountingSetupStep,
	ChartTemplateOrigin,
	ChartTemplateReviewStatus,
	FiscalPeriodPattern,
	FiscalYearState,
	LedgerAccountClass,
	LedgerAccountKind
} from '@gauzy/contracts';
import type { AccountingDatabase } from './testing/accounting-database';
import type { IAccountingTable } from './database/accounting-migration-builders';

/**
 * The entities of the plugin against the tables its migrations create: TypeORM finds nothing to change on a migrated
 * database, both ORMs map every entity onto the same table and columns, with the same required columns and text
 * lengths, and each ORM reads a row the other one wrote.
 *
 * Under `DB_ORM=mikro-orm` both ORMs run on one database whose tables the migrations created, so a mapping that names
 * another column stops a statement or the boot. The entities are decorated here by the platform's own decorators,
 * which register both ORMs' metadata, and are declared anew for each database, as they read its type while they are.
 *
 * SQLite runs by default. PostgreSQL and MySQL run when `GAUZY_MIGRATION_TEST_POSTGRES_URL` or
 * `GAUZY_MIGRATION_TEST_MYSQL_URL` names an empty, throwaway database.
 */

const TIMEOUT = 120_000;

type Dialect = 'better-sqlite3' | 'postgres' | 'mysql';
type EntityClass = new (...args: never[]) => object;

interface IModules {
	readonly typeorm: typeof import('typeorm');
	readonly entities: EntityClass[];
	readonly tables: readonly IAccountingTable[];
	readonly migrations: Array<new () => MigrationInterface>;
	readonly database: typeof AccountingDatabase;
	readonly baseColumns: string[];
	readonly keyColumns: (table: IAccountingTable) => Array<{ name: string; type: string; expression: string }>;
}

interface IMappedColumn {
	readonly name: string;
	readonly required: boolean;
	readonly length?: number;
}

interface IMapping {
	readonly entity: string;
	readonly table: string;
	readonly columns: IMappedColumn[];
}

function byName(left: { name: string }, right: { name: string }): number {
	return left.name.localeCompare(right.name);
}

function mapped(name: string, required: boolean, length: number): IMappedColumn {
	return length > 0 ? { name, required, length } : { name, required };
}

/** Declares the entities anew for a type of database, with both ORMs on, and hands them over. */
async function withEntitiesFor<Answer>(type: Dialect, read: (modules: IModules) => Promise<Answer>): Promise<Answer> {
	const previous = { DB_TYPE: process.env['DB_TYPE'], DB_ORM: process.env['DB_ORM'] };
	process.env['DB_TYPE'] = type;
	process.env['DB_ORM'] = 'mikro-orm';
	try {
		const answers: Answer[] = [];
		await jest.isolateModulesAsync(async () => {
			const { BASE_COLUMNS, CORE_STAND_IN } = require('./testing/core-stand-in');
			jest.doMock('@gauzy/core', () => CORE_STAND_IN);
			const { ACCOUNTING_MIGRATIONS, ACCOUNTING_TABLES } = require('./database/accounting-migrations');
			answers.push(
				await read({
					typeorm: require('typeorm'),
					entities: require('./accounting-entities').ACCOUNTING_ENTITIES,
					tables: ACCOUNTING_TABLES,
					migrations: ACCOUNTING_MIGRATIONS.filter(({ name }: { name: string }) => name.startsWith('Create')),
					database: require('./testing/accounting-database').AccountingDatabase,
					baseColumns: BASE_COLUMNS,
					keyColumns: require('./database/accounting-migration-builders').mysqlKeyColumns
				})
			);
		});
		return answers[0];
	} finally {
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) {
				delete process.env[name];
			} else {
				process.env[name] = value;
			}
		}
	}
}

/** TypeORM's metadata of the entities, which needs no connection. */
async function typeOrmMetadataOf(modules: IModules, options: DataSourceOptions): Promise<TypeOrmEntityMetadata[]> {
	const dataSource = new modules.typeorm.DataSource({ ...options, entities: modules.entities } as DataSourceOptions);
	await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
	return modules.entities.map((entity) => dataSource.getMetadata(entity));
}

async function mikroOrmMetadataOf(entities: EntityClass[]): Promise<MikroOrmEntityMetadata[]> {
	const { EntityCaseNamingStrategy, MikroORM } = require('@mikro-orm/core');
	const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
	const orm = await MikroORM.init({
		driver: BetterSqliteDriver,
		dbName: ':memory:',
		entities,
		namingStrategy: EntityCaseNamingStrategy,
		connect: false,
		allowGlobalContext: true,
		discovery: { warnWhenNoEntities: false }
	});
	try {
		return entities.map((entity) => orm.getMetadata().find(entity.name));
	} finally {
		await orm.close(true);
	}
}

/** The own columns a migration creates, as both ORMs should map them. */
function migratedColumns(table: IAccountingTable): IMappedColumn[] {
	return table.columns
		.map(({ name, type, nullable }) =>
			mapped(name, nullable !== true, Number(/^varchar\((\d+)\)$/.exec(type.sqlite)?.[1] ?? 0))
		)
		.sort(byName);
}

function typeOrmMapping(metadata: TypeOrmEntityMetadata): IMapping {
	const columns = metadata.columns.map((column) =>
		mapped(column.databaseName, !column.isNullable, Number(column.length))
	);
	return { entity: metadata.name, table: metadata.tableName, columns: columns.sort(byName) };
}

/** MikroORM keeps a reference and its id as two properties of one column; the id says how the column is declared. */
function mikroOrmMapping(metadata: MikroOrmEntityMetadata): IMapping {
	const columns = new Map<string, IMappedColumn>();
	const properties = Object.values(metadata.properties);
	const references = properties.filter((property) => property.kind !== 'scalar');
	const scalars = properties.filter((property) => property.kind === 'scalar');
	for (const property of [...references, ...scalars]) {
		// An id has the length of its type, not one the entity declares.
		const length = property.type === 'uuid' ? 0 : Number(property.length ?? 0);
		for (const name of property.fieldNames ?? []) {
			columns.set(name, mapped(name, property.nullable !== true, length));
		}
	}
	return { entity: metadata.className, table: metadata.tableName, columns: [...columns.values()].sort(byName) };
}

/** The columns MikroORM writes for a reference, each with whether the reference may be empty. */
function referencesOf(metadata: MikroOrmEntityMetadata): string[] {
	return Object.values(metadata.properties)
		.filter((property) => property.kind !== 'scalar')
		.flatMap((property) => (property.fieldNames ?? []).map((name) => `${name} ${property.nullable === true}`));
}

describe('the accounting entities under both ORMs', () => {
	let modules: IModules;
	let typeOrm: IMapping[];
	let mikroOrm: IMapping[];
	let references: Record<string, string[]>;

	beforeAll(async () => {
		await withEntitiesFor('better-sqlite3', async (loaded) => {
			modules = loaded;
			const metadata = await typeOrmMetadataOf(loaded, { type: 'better-sqlite3', database: ':memory:' });
			typeOrm = metadata.map(typeOrmMapping);
			const mikroOrmMetadata = await mikroOrmMetadataOf(loaded.entities);
			mikroOrm = mikroOrmMetadata.map(mikroOrmMapping);
			references = Object.fromEntries(mikroOrmMetadata.map((entity) => [entity.tableName, referencesOf(entity)]));
		});
	}, TIMEOUT);

	it('map one entity to each table, the same ones in both ORMs', () => {
		expect(typeOrm.map(({ table }) => table).sort()).toEqual(modules.tables.map(({ name }) => name).sort());
		expect(mikroOrm.map(({ entity, table }) => ({ entity, table }))).toEqual(
			typeOrm.map(({ entity, table }) => ({ entity, table }))
		);
	});

	it.each(['TypeORM', 'MikroORM'])(
		'map the base columns and each migrated column in %s, with its nullability and length',
		(orm) => {
			const mappings = orm === 'TypeORM' ? typeOrm : mikroOrm;
			for (const table of modules.tables) {
				const mapping = mappings.find((candidate) => candidate.table === table.name);
				const own = mapping?.columns.filter(({ name }) => !modules.baseColumns.includes(name));

				expect({ table: table.name, columns: own }).toEqual({
					table: table.name,
					columns: migratedColumns(table)
				});
				expect(mapping?.columns).toHaveLength(modules.baseColumns.length + table.columns.length);
			}
		}
	);

	it('let a reference be empty in MikroORM exactly where its column may be', () => {
		for (const table of modules.tables) {
			const expected = (table.foreignKeys ?? []).map(({ column }) => {
				const nullable = table.columns.find(({ name }) => name === column)?.nullable === true;
				return `${column} ${nullable}`;
			});

			expect({ table: table.name, references: [...references[table.name]].sort() }).toEqual({
				table: table.name,
				references: expected.sort()
			});
		}
	});
});

describe('the accounting entities on MySQL', () => {
	it(
		'map the generated columns of the live rules, the unique indexes over them and the MySQL-only types',
		async () => {
			await withEntitiesFor('mysql', async (modules) => {
				const metadata = await typeOrmMetadataOf(modules, { type: 'mysql', database: 'gauzy' });

				for (const table of modules.tables) {
					const entity = metadata.find(({ tableName }) => tableName === table.name);
					const generated = entity?.columns
						.filter(({ asExpression }) => asExpression)
						.map(({ databaseName, asExpression }) => ({ name: databaseName, expression: asExpression }));
					const uniques = entity?.indices
						.filter(({ isUnique }) => isUnique)
						.map(
							({ name, columns }) =>
								`${name} (${columns.map((column) => column.databaseName).join(', ')})`
						);
					const created = [
						...(table.indexes ?? []).filter(({ unique }) => unique),
						...(table.partialUniques ?? []).map(({ name, columns, among }) => ({
							name,
							columns: [...columns, among.mysqlKey.name]
						}))
					];

					expect({ table: table.name, generated }).toEqual({
						table: table.name,
						generated: modules.keyColumns(table).map(({ name, expression }) => ({ name, expression }))
					});
					expect(uniques?.sort()).toEqual(
						created.map(({ name, columns }) => `${name} (${columns.join(', ')})`).sort()
					);
				}

				const column = (table: string, name: string) =>
					metadata
						.find(({ tableName }) => tableName === table)
						?.columns.find(({ databaseName }) => databaseName === name);
				expect(column('chart_template', 'document')?.type).toBe('json');
				expect(column('ledger_account', 'path')?.charset).toBe('ascii');
			});
		},
		TIMEOUT
	);
});

/**
 * Gives the entities what the platform's own base entity adds and its stand-in leaves out: the tenant and the
 * organization, and the indexes, under the names the migrations write.
 */
function completeBaseEntity({ typeorm, entities, tables }: IModules): EntityClass[] {
	const { Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } = typeorm;
	class Tenant {}
	class Organization {}
	for (const [name, platform] of Object.entries({ tenant: Tenant, organization: Organization })) {
		PrimaryColumn('uuid')(platform.prototype, 'id');
		Entity(name)(platform);
	}
	entities.forEach((entity, position) => {
		const table = typeorm.getMetadataArgsStorage().tables.find(({ target }) => target === entity)?.name;
		if (!tables.some(({ name }) => name === table)) {
			throw new Error(`Entity ${position} maps no migrated table.`);
		}
		for (const [property, platform] of Object.entries({ tenant: Tenant, organization: Organization })) {
			ManyToOne(() => platform, { nullable: true, onDelete: 'CASCADE' })(entity.prototype, property);
			JoinColumn({ foreignKeyConstraintName: `FK_${table}_${property}` })(entity.prototype, property);
			Index(`IDX_${table}_${property}`, [`${property}Id`])(entity);
		}
		Index(`IDX_${table}_is_active`, ['isActive'])(entity);
		Index(`IDX_${table}_is_archived`, ['isArchived'])(entity);
	});
	return [...entities, Tenant, Organization];
}

/** The statements TypeORM would still run to make a migrated database match the entities. */
function driftOn(type: Dialect, url: string): Promise<string[]> {
	return withEntitiesFor(type, async (modules) => {
		const entities = completeBaseEntity(modules);
		const database =
			type === 'better-sqlite3' ? await modules.database.onSqlite() : await modules.database.onServer(type, url);
		let dataSource: DataSource | undefined;
		try {
			await database.run('up', modules.migrations);
			dataSource = await new modules.typeorm.DataSource({
				...database.dataSource.options,
				entities
			} as DataSourceOptions).initialize();
			const { upQueries } = await dataSource.driver.createSchemaBuilder().log();
			return upQueries.map(({ query }) => query);
		} finally {
			await dataSource?.destroy();
			await database.close(modules.tables.map(({ name }) => name));
		}
	});
}

type Row = Record<string, unknown>;

/** A row of each entity, by its name, for one organization, with every reference, JSON column and calendar date filled. */
function rowsOf(tenantId: string, organizationId: string): Array<[string, Row]> {
	const [category, root, cash, year] = Array.from({ length: 4 }, () => randomUUID());
	const scope = () => ({ id: randomUUID(), tenantId, organizationId });
	const tree = { class: LedgerAccountClass.ASSET, position: 0 };
	return [
		[
			'AccountingProfile',
			{
				...scope(),
				state: AccountingProfileState.LIVE,
				goLiveDate: '2027-01-01',
				ledgerCurrency: 'EUR',
				setupState: { completedSteps: [AccountingSetupStep.CHART] }
			}
		],
		['LedgerAccountCategory', { ...scope(), ...tree, id: category, name: 'Liquid funds' }],
		[
			'LedgerAccount',
			{
				...scope(),
				...tree,
				id: root,
				name: 'Assets',
				kind: LedgerAccountKind.GROUP,
				isRoot: true,
				parentKey: '*',
				path: root,
				depth: 0
			}
		],
		[
			'LedgerAccount',
			{
				...scope(),
				...tree,
				id: cash,
				code: '1000A',
				codeKey: '1000a',
				name: 'Cash',
				nameTranslations: { de: 'Bank' },
				kind: LedgerAccountKind.POSTING,
				isRoot: false,
				parentId: root,
				parentKey: root,
				path: `${root}/${cash}`,
				depth: 1,
				isRestricted: true,
				categoryId: category,
				sourceAccountId: root,
				mergedIntoId: root
			}
		],
		['LedgerAccountDesignation', { ...scope(), role: 'PETTY_CASH', validFrom: '2027-01-01', accountId: cash }],
		[
			'ChartTemplate',
			{
				...scope(),
				organizationId: null,
				key: organizationId,
				version: '1',
				name: 'Agency',
				languages: ['en', 'de'],
				reviewStatus: ChartTemplateReviewStatus.NOT_REVIEWED,
				origin: ChartTemplateOrigin.TENANT,
				organizationAllowList: [organizationId],
				document: { accounts: [{ key: 'assets', name: 'Assets \u00e4 "1"', ...tree, children: [] }] }
			}
		],
		[
			'FiscalYear',
			{
				...scope(),
				id: year,
				name: '2027',
				startDate: '2027-01-01',
				endDate: '2027-12-31',
				pattern: FiscalPeriodPattern.MONTHS,
				state: FiscalYearState.OPEN
			}
		],
		[
			'FiscalPeriod',
			{
				...scope(),
				fiscalYearId: year,
				number: 1,
				name: 'January',
				startDate: '2027-01-01',
				endDate: '2027-01-31'
			}
		],
		['LedgerBook', { ...scope(), code: 'MAIN', name: 'Main', isPrimary: true }]
	];
}

/** MikroORM on the database, set up as the platform sets it up for the dialect. */
function mikroOrmOn(type: Dialect, entities: EntityClass[], database: AccountingDatabase, url: string) {
	const { EntityCaseNamingStrategy, MikroORM } = require('@mikro-orm/core');
	const connections = {
		'better-sqlite3': () => ({
			driver: require('@gauzy/config').TypeOrmCompatibleBetterSqliteDriver,
			forceUtcTimezone: true,
			dbName: database.dataSource.options.database
		}),
		postgres: () => ({ driver: require('@mikro-orm/postgresql').PostgreSqlDriver, clientUrl: url }),
		mysql: () => ({ driver: require('@mikro-orm/mysql').MySqlDriver, clientUrl: url })
	};
	return MikroORM.init({
		...connections[type](),
		entities,
		namingStrategy: EntityCaseNamingStrategy,
		allowGlobalContext: true
	});
}

/** What a row was read with, of the columns another one states. */
function columnsOf(stated: Row, read: object | null): Row {
	return Object.fromEntries(Object.keys(stated).map((column) => [column, (read as Row | null)?.[column]]));
}

/** Writes a row of each entity with one ORM and reads it with the other, in both directions. */
function exchangedOn(type: Dialect, url: string): Promise<Array<{ read: Row; written: Row }>> {
	return withEntitiesFor(type, async (modules) => {
		const database =
			type === 'better-sqlite3' ? await modules.database.onSqlite() : await modules.database.onServer(type, url);
		const entityOf = (name: string) => modules.entities.find((entity) => entity.name === name) as EntityClass;
		let typeOrm: DataSource | undefined;
		let mikroOrm: Awaited<ReturnType<typeof mikroOrmOn>> | undefined;
		try {
			await database.run('up', modules.migrations);
			typeOrm = await new modules.typeorm.DataSource({
				...database.dataSource.options,
				entities: modules.entities
			} as DataSourceOptions).initialize();
			mikroOrm = await mikroOrmOn(type, modules.entities, database, url);
			const exchanged: Array<{ read: Row; written: Row }> = [];

			const byTypeOrm = rowsOf(database.tenantId, database.organizationId);
			for (const [name, row] of byTypeOrm) {
				await typeOrm.getRepository(entityOf(name)).insert({ ...row });
				const read = await mikroOrm.em.fork().findOne(entityOf(name), { id: row['id'] });
				exchanged.push({ read: columnsOf(row, read), written: row });
			}

			const byMikroOrm = rowsOf(database.tenantId, await database.addOrganization());
			for (const [name, row] of byMikroOrm) {
				const { relations } = typeOrm.getMetadata(entityOf(name));
				const references = relations.map(({ propertyName }) => [propertyName, row[`${propertyName}Id`]]);
				const now = new Date();
				const em = mikroOrm.em.fork();
				em.persist(
					em.create(
						entityOf(name),
						{ ...row, ...Object.fromEntries(references), createdAt: now, updatedAt: now },
						{ partial: true }
					)
				);
				await em.flush();
				const read = await typeOrm.getRepository(entityOf(name)).findOneBy({ id: row['id'] });
				exchanged.push({ read: columnsOf(row, read), written: row });
			}
			return exchanged;
		} finally {
			await mikroOrm?.close(true);
			await typeOrm?.destroy();
			await database.close(modules.tables.map(({ name }) => name));
		}
	});
}

const DATABASES: Array<[string, Dialect, string | undefined]> = [
	['SQLite', 'better-sqlite3', 'a file of its own'],
	['PostgreSQL', 'postgres', process.env['GAUZY_MIGRATION_TEST_POSTGRES_URL']],
	['MySQL', 'mysql', process.env['GAUZY_MIGRATION_TEST_MYSQL_URL']]
];

describe('the migrated accounting tables', () => {
	for (const [name, type, url] of DATABASES) {
		const run = url ? it : it.skip;
		run(
			`are the ones the entities declare on ${name}`,
			async () => {
				expect(await driftOn(type, url ?? '')).toEqual([]);
			},
			TIMEOUT
		);
		run(
			`hold what either ORM writes and the other one reads on ${name}`,
			async () => {
				for (const { read, written } of await exchangedOn(type, url ?? '')) {
					expect(read).toEqual(written);
				}
			},
			TIMEOUT
		);
	}
});
