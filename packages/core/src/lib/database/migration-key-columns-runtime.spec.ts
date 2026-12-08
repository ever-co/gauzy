import 'reflect-metadata';
import { randomBytes, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	DataSource,
	DataSourceOptions,
	In,
	InsertResult,
	Logger,
	ObjectLiteral,
	QueryFailedError,
	Repository
} from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { MigrationLockingDataSource } from './migration-run-lock';

/**
 * The eleven tables whose unique rules a migration holds in a form only some databases synchronize, used at runtime
 * on a database the migrations built, with no schema synchronization. On MySQL their entities map the key columns of
 * the rules, which no statement may read or write, not even when TypeORM reads a written row back; on PostgreSQL and
 * SQLite the mapping is the one it was.
 *
 * Each table gets rows through `save` and `insert`, changed through `save` and `update`, read through `find`,
 * `findOne` and a query builder, soft deleted and restored. Every row reads back as written, no statement names a key
 * column, and each unique rule refuses a duplicate of a live row and lets it in once that row is deleted. No module of
 * the eleven tables upserts.
 *
 * Every migration goes through ts-jest, so the spec is left out of `nx test core`, like the migration smoke test, and
 * runs with `nx run core:test-migration-runtime`: on SQLite always, on PostgreSQL and MySQL when
 * `GAUZY_MIGRATION_TEST_POSTGRES_URL` and `GAUZY_MIGRATION_TEST_MYSQL_URL` name a server, on a database it creates on
 * that server and drops.
 */

const TIMEOUT = 60 * 60 * 1000;

/** Every core migration, as the application finds them. */
const MIGRATIONS = path.join(__dirname, 'migrations', '*{.ts,.js}');

/** The generated key columns the MySQL migrations index for the unique rules of the eleven tables. */
const KEY_COLUMNS = [
	'deletedKey',
	'isDefaultKey',
	'isPrimaryKey',
	'isReferenceKey',
	'noChannelKey',
	'organizationKey',
	'runningTimerKey',
	'tenantKey'
];

const NAMES_A_KEY_COLUMN = new RegExp(`[\`"](${KEY_COLUMNS.join('|')})[\`"]`);

const STARTED_AT = new Date('2026-03-02T09:00:00.000Z');

const EXPIRES_AT = new Date('2026-03-03T09:00:00.000Z');

/** The rows the eleven tables point to. */
interface References {
	tenant: string;
	organization: string;
	employee: string;
	unitCategory: string;
	address: string;
	channel: string;
	/** Regions by the row number that uses them. */
	regions: Record<number, string>;
	/** Countries by the row number that uses them. */
	countries: Record<number, string>;
}

interface RuntimeCase {
	table: string;
	/** A row the unique rules let in beside the other numbers' rows. */
	row: (references: References, n: number) => ObjectLiteral;
	/** A change no unique rule reads. */
	change: ObjectLiteral;
	/** Rows each refused by one unique rule while the first row is live, and let in once it is deleted. */
	duplicates: (references: References) => ObjectLiteral[];
	/** A row without a tenant or an organization, which a second copy of collides with: the rule folds the scope. */
	withoutScope?: (references: References) => ObjectLiteral;
}

/** The tenant and organization of a row. */
function scopeOf(references: References): ObjectLiteral {
	return { tenantId: references.tenant, organizationId: references.organization };
}

const NO_SCOPE = { tenantId: null, organizationId: null };

const ADDRESS_ROLES: Record<number, string> = { 1: 'BILLING', 2: 'SHIPPING' };

const CASES: RuntimeCase[] = [
	{
		table: 'sequence',
		row: (references, n) => ({ ...scopeOf(references), key: `invoice-${n}`, channelId: references.channel }),
		change: { description: 'Changed' },
		duplicates: (references) => [{ ...scopeOf(references), key: 'invoice-1', channelId: references.channel }],
		withoutScope: () => ({ ...NO_SCOPE, key: 'invoice-7' })
	},
	{
		table: 'unit',
		row: (references, n) => ({
			...scopeOf(references),
			categoryId: references.unitCategory,
			code: `u${n}`,
			name: `Unit ${n}`,
			isReference: n === 1
		}),
		change: { name: 'Changed' },
		duplicates: (references) => [
			{
				...scopeOf(references),
				categoryId: references.unitCategory,
				code: 'u1',
				name: 'Code',
				isReference: false
			},
			{
				...scopeOf(references),
				categoryId: references.unitCategory,
				code: 'u9',
				name: 'Reference',
				isReference: true
			}
		],
		withoutScope: (references) => ({ ...NO_SCOPE, categoryId: references.unitCategory, code: 'u7', name: 'Unit 7' })
	},
	{
		table: 'payment_term',
		row: (references, n) => ({ ...scopeOf(references), name: `Net ${n}`, code: `net-${n}`, isDefault: n === 1 }),
		change: { name: 'Changed' },
		duplicates: (references) => [
			{ ...scopeOf(references), name: 'Code', code: 'net-1', isDefault: false },
			{ ...scopeOf(references), name: 'Default', code: 'net-9', isDefault: true }
		],
		withoutScope: () => ({ ...NO_SCOPE, name: 'Net 7', code: 'net-7' })
	},
	{
		table: 'address_role',
		row: (references, n) => ({ ...scopeOf(references), addressId: references.address, role: ADDRESS_ROLES[n] }),
		change: { isDefault: true },
		duplicates: (references) => [{ ...scopeOf(references), addressId: references.address, role: 'BILLING' }]
	},
	{
		table: 'idempotency_key',
		row: (references, n) => ({
			...scopeOf(references),
			key: `key-${n}`,
			scope: 'checkout.complete',
			requestHash: 'hash',
			expiresAt: EXPIRES_AT
		}),
		change: { status: 'COMPLETED' },
		duplicates: (references) => [
			{
				...scopeOf(references),
				key: 'key-1',
				scope: 'checkout.complete',
				requestHash: 'hash',
				expiresAt: EXPIRES_AT
			}
		],
		withoutScope: () => ({
			...NO_SCOPE,
			key: 'key-7',
			scope: 'checkout.complete',
			requestHash: 'hash',
			expiresAt: EXPIRES_AT
		})
	},
	{
		table: 'channel',
		row: (references, n) => ({
			...scopeOf(references),
			name: `Channel ${n}`,
			code: `web-${n}`,
			isDefault: n === 1
		}),
		change: { name: 'Changed' },
		duplicates: (references) => [
			{ ...scopeOf(references), name: 'Code', code: 'web-1', isDefault: false },
			{ ...scopeOf(references), name: 'Default', code: 'web-9', isDefault: true }
		],
		withoutScope: () => ({ ...NO_SCOPE, name: 'Channel 7', code: 'web-7' })
	},
	{
		table: 'region',
		row: (references, n) => ({
			...scopeOf(references),
			name: `Region ${n}`,
			code: `eu-${n}`,
			currency: 'EUR',
			isDefault: n === 1
		}),
		change: { name: 'Changed' },
		duplicates: (references) => [
			{ ...scopeOf(references), name: 'Code', code: 'eu-1', currency: 'EUR', isDefault: false },
			{ ...scopeOf(references), name: 'Default', code: 'eu-9', currency: 'EUR', isDefault: true }
		],
		withoutScope: () => ({ ...NO_SCOPE, name: 'Region 7', code: 'eu-7', currency: 'EUR' })
	},
	{
		table: 'channel_domain',
		row: (references, n) => ({
			...scopeOf(references),
			channelId: references.channel,
			hostname: `shop-${n}.example.com`,
			isPrimary: n === 1
		}),
		change: { isSslEnabled: false },
		duplicates: (references) => [
			{ ...scopeOf(references), channelId: references.channel, hostname: 'shop-1.example.com', isPrimary: false },
			{ ...scopeOf(references), channelId: references.channel, hostname: 'shop-9.example.com', isPrimary: true }
		]
	},
	{
		table: 'channel_region',
		row: (references, n) => ({
			...scopeOf(references),
			channelId: references.channel,
			regionId: references.regions[n],
			isDefault: n === 1
		}),
		change: { isArchived: true },
		duplicates: (references) => [
			{
				...scopeOf(references),
				channelId: references.channel,
				regionId: references.regions[1],
				isDefault: false
			},
			{ ...scopeOf(references), channelId: references.channel, regionId: references.regions[9], isDefault: true }
		]
	},
	{
		table: 'region_country',
		row: (references, n) => ({
			...scopeOf(references),
			regionId: references.regions[1],
			countryId: references.countries[n]
		}),
		change: { isTaxExempt: true },
		duplicates: (references) => [
			{ ...scopeOf(references), regionId: references.regions[1], countryId: references.countries[1] }
		]
	},
	{
		table: 'time_log',
		row: (references, n) => ({
			...scopeOf(references),
			employeeId: references.employee,
			startedAt: STARTED_AT,
			isRunning: n === 1,
			source: 'BROWSER'
		}),
		change: { description: 'Changed' },
		duplicates: (references) => [
			{
				...scopeOf(references),
				employeeId: references.employee,
				startedAt: STARTED_AT,
				isRunning: true,
				source: 'BROWSER'
			}
		]
	}
];

/** Keeps the statements TypeORM runs while it records. */
class StatementRecorder implements Logger {
	readonly statements: string[] = [];

	recording = false;

	logQuery(query: string): void {
		if (this.recording) {
			this.statements.push(query);
		}
	}

	logQueryError(): void {
		return undefined;
	}

	logQuerySlow(): void {
		return undefined;
	}

	logSchemaBuild(): void {
		return undefined;
	}

	logMigration(): void {
		return undefined;
	}

	log(): void {
		return undefined;
	}
}

/** An empty database of one type, created for the spec and dropped after it. */
interface ThrowawayDatabase {
	/** The value of `DB_TYPE` the entities are mapped for. */
	type: string;
	create: () => Promise<DataSourceOptions>;
	drop: () => Promise<void>;
}

function sqliteDatabase(): ThrowawayDatabase {
	const file = path.join(os.tmpdir(), `gauzy-migration-runtime-${process.pid}-${Date.now()}.sqlite3`);
	return {
		type: 'better-sqlite3',
		create: async () => ({ type: 'better-sqlite3', database: file }),
		drop: async () => fs.rmSync(file, { force: true })
	};
}

/** A database created on the server `url` names, under a name only this run uses, and dropped only once created. */
function serverDatabase(type: 'mysql' | 'postgres', url: string): ThrowawayDatabase {
	const database = `gauzy_sync_runtime_${randomBytes(6).toString('hex')}`;
	const server = new DataSource({ type, url, logging: false });
	let created = false;
	return {
		type,
		create: async () => {
			await server.initialize();
			await server.query(`CREATE DATABASE ${quotedName(type, database)}`);
			created = true;
			return { type, url: withDatabase(url, database) };
		},
		drop: async () => {
			if (!server.isInitialized) {
				return;
			}
			if (created) {
				await closeOtherSessions(server, type, database);
				await server.query(`DROP DATABASE IF EXISTS ${quotedName(type, database)}`);
			}
			await server.destroy();
		}
	};
}

function quotedName(type: string, name: string): string {
	if (type === 'mysql') {
		return `\`${name}\``;
	}
	return `"${name}"`;
}

function withDatabase(url: string, database: string): string {
	const target = new URL(url);
	target.pathname = `/${database}`;
	return target.toString();
}

/** PostgreSQL refuses to drop a database a session still uses. */
async function closeOtherSessions(server: DataSource, type: string, database: string): Promise<void> {
	if (type !== 'postgres') {
		return;
	}
	await server.query(
		'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
		[database]
	);
}

/** A data source on `options`, its entities mapped for `type`, after every migration ran. */
async function migratedDataSource(type: string, options: DataSourceOptions, logger: Logger): Promise<DataSource> {
	const previousType = process.env.DB_TYPE;
	process.env.DB_TYPE = type;
	let dataSource: DataSource | undefined;
	try {
		await jest.isolateModulesAsync(async () => {
			require('../core/entities/internal');
			const entities = require('../core/entities').coreEntities;
			const source = new MigrationLockingDataSource({
				...options,
				...postgresOptions(type),
				entities,
				migrations: [MIGRATIONS],
				logging: ['query'],
				logger
			} as DataSourceOptions);
			await source.initialize();
			await runMigrationsOrClose(source);
			dataSource = source;
		});
	} finally {
		restoreDatabaseType(previousType);
	}
	return dataSource as DataSource;
}

/** Runs every migration on `dataSource`, and closes it when one fails: the caller only gets it to close once migrated. */
async function runMigrationsOrClose(dataSource: DataSource): Promise<void> {
	try {
		await dataSource.runMigrations({ transaction: 'each' });
	} catch (error) {
		await dataSource.destroy();
		throw error;
	}
}

/** The application's PostgreSQL options a migrated database needs. */
function postgresOptions(type: string): ObjectLiteral {
	if (type !== 'postgres') {
		return {};
	}
	return { installExtensions: false, uuidExtension: 'pgcrypto' };
}

function restoreDatabaseType(previousType: string | undefined): void {
	if (previousType === undefined) {
		delete process.env.DB_TYPE;
		return;
	}
	process.env.DB_TYPE = previousType;
}

/** Writes a row the eleven tables point to, a placeholder in every column it requires that `values` leaves out. */
async function writeReference(dataSource: DataSource, table: string, values: ObjectLiteral): Promise<string> {
	const repository = dataSource.getRepository<ObjectLiteral>(table);
	const saved = await repository.save(repository.create({ ...placeholdersFor(repository), ...values }));
	return saved.id;
}

function placeholdersFor(repository: Repository<ObjectLiteral>): ObjectLiteral {
	const row: ObjectLiteral = {};
	for (const column of repository.metadata.columns.filter(isRequiredFromTheWriter)) {
		row[column.propertyName] = placeholderOf(column);
	}
	return row;
}

/** A column a write must fill: not nullable, without a default, and not filled by TypeORM or the database. */
function isRequiredFromTheWriter(column: ColumnMetadata): boolean {
	const filledByTheWriter = !column.isNullable && column.default === undefined;
	const filledForTheWriter = [
		column.isPrimary,
		column.isGenerated,
		column.isCreateDate,
		column.isUpdateDate,
		column.isDeleteDate,
		column.isVersion,
		column.isVirtual
	].some(Boolean);
	return filledByTheWriter && !filledForTheWriter;
}

function placeholderOf(column: ColumnMetadata): unknown {
	if (Array.isArray(column.enum)) {
		return column.enum[0];
	}
	const type = typeNameOf(column);
	if (/json/.test(type)) {
		return {};
	}
	if (/int|number|numeric|decimal|real|float|double/.test(type)) {
		return 0;
	}
	if (/bool/.test(type)) {
		return false;
	}
	if (/date|time/.test(type)) {
		return STARTED_AT;
	}
	if (type === 'uuid') {
		return randomUUID();
	}
	return textPlaceholderOf(column);
}

const PLACEHOLDER = 'placeholder';

/** The placeholder text, cut to the column's length. */
function textPlaceholderOf(column: ColumnMetadata): string {
	const length = Number(column.length);
	if (length > 0) {
		return PLACEHOLDER.slice(0, length);
	}
	return PLACEHOLDER;
}

function typeNameOf(column: ColumnMetadata): string {
	if (typeof column.type === 'function') {
		return column.type.name.toLowerCase();
	}
	return String(column.type).toLowerCase();
}

async function writeReferences(dataSource: DataSource): Promise<References> {
	const tenant = await writeReference(dataSource, 'tenant', { name: 'Example Tenant' });
	const scope = { tenantId: tenant };
	const organization = await writeReference(dataSource, 'organization', {
		...scope,
		name: 'Example Organization',
		currency: 'USD'
	});
	const withOrganization = { ...scope, organizationId: organization };
	const user = await writeReference(dataSource, 'user', { ...scope, email: 'runtime@example.com' });
	const channel = await writeReference(dataSource, 'channel', { ...withOrganization, name: 'Store', code: 'store' });
	const regions: Record<number, string> = {};
	for (const n of [1, 2, 9]) {
		regions[n] = await writeReference(dataSource, 'region', {
			...withOrganization,
			name: `Area ${n}`,
			code: `area-${n}`,
			currency: 'EUR'
		});
	}
	const countries: Record<number, string> = {};
	for (const [n, isoCode] of [
		[1, 'XA'],
		[2, 'XB']
	] as const) {
		countries[n] = await writeReference(dataSource, 'country', { isoCode, country: isoCode });
	}
	const employee = await writeReference(dataSource, 'employee', { ...withOrganization, userId: user });
	const unitCategory = await writeReference(dataSource, 'unit_category', { ...withOrganization, code: 'length' });
	const address = await writeReference(dataSource, 'address', withOrganization);
	return { tenant, organization, employee, unitCategory, address, channel, regions, countries };
}

/** What `read` holds of the properties `written` sets, a date read as its instant. */
function readBack(read: ObjectLiteral | null, written: ObjectLiteral): ObjectLiteral {
	const picked: ObjectLiteral = {};
	for (const [property, value] of Object.entries(written)) {
		picked[property] = comparable(read?.[property], value);
	}
	return picked;
}

function asWritten(written: ObjectLiteral): ObjectLiteral {
	return readBack(written, written);
}

function comparable(read: unknown, written: unknown): unknown {
	if (written instanceof Date) {
		return new Date(read as string | Date).getTime();
	}
	return read;
}

const REFUSED_AS_DUPLICATE = 'refused as a duplicate';

const WRITTEN = 'written';

/**
 * Inserts a copy of `row`: `insert` writes the generated id and defaults back into the object it is given, and a
 * second insert of that object would then collide on the id rather than on a unique rule.
 */
function insertCopy(repository: Repository<ObjectLiteral>, row: ObjectLiteral): Promise<InsertResult> {
	return repository.insert({ ...row });
}

/** Whether the database wrote `row`, refused it as a duplicate, or failed otherwise, with the reason. */
async function outcomeOfInserting(repository: Repository<ObjectLiteral>, row: ObjectLiteral): Promise<string> {
	try {
		await insertCopy(repository, row);
		return WRITTEN;
	} catch (error) {
		if (isUniqueViolation(error)) {
			return REFUSED_AS_DUPLICATE;
		}
		return String(error);
	}
}

/** The unique violation of each database: MySQL's, PostgreSQL's and SQLite's. */
const UNIQUE_VIOLATIONS = ['ER_DUP_ENTRY', '23505', 'SQLITE_CONSTRAINT_UNIQUE'];

function isUniqueViolation(error: unknown): boolean {
	if (!(error instanceof QueryFailedError)) {
		return false;
	}
	const code = (error.driverError as { code?: string } | undefined)?.code;
	return UNIQUE_VIOLATIONS.includes(String(code));
}

function keyColumnsOf(dataSource: DataSource, table: string): ColumnMetadata[] {
	return dataSource.getMetadata(table).columns.filter((column) => KEY_COLUMNS.includes(column.databaseName));
}

/** Whether a statement may name the column: TypeORM reads a generated column back after each write. */
function isNamedByStatements(column: ColumnMetadata): boolean {
	return [column.isSelect, column.isInsert, column.isUpdate, column.generatedType !== undefined].some(Boolean);
}

function namesOf(columns: ColumnMetadata[]): string[] {
	return columns.map((column) => column.databaseName);
}

function exercise(database: () => ThrowawayDatabase) {
	const recorder = new StatementRecorder();
	let throwaway: ThrowawayDatabase;
	let dataSource: DataSource;
	let references: References;

	beforeAll(async () => {
		throwaway = database();
		const options = await throwaway.create();
		dataSource = await migratedDataSource(throwaway.type, options, recorder);
		references = await writeReferences(dataSource);
	}, TIMEOUT);

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		await throwaway?.drop();
	}, TIMEOUT);

	it('maps the key columns on MySQL only, as columns no statement names', () => {
		for (const runtimeCase of CASES) {
			const keyColumns = keyColumnsOf(dataSource, runtimeCase.table);
			const mapsKeyColumns = keyColumns.length > 0;
			const named = namesOf(keyColumns.filter(isNamedByStatements));
			expect({ table: runtimeCase.table, mapsKeyColumns, named }).toEqual({
				table: runtimeCase.table,
				mapsKeyColumns: throwaway.type === 'mysql',
				named: []
			});
		}
	});

	it.each(CASES.map((runtimeCase) => [runtimeCase.table, runtimeCase] as const))(
		'writes, reads, changes and deletes %s rows the unique rules check, naming no key column',
		async (table, runtimeCase) => {
			const repository = dataSource.getRepository<ObjectLiteral>(table);
			const first = runtimeCase.row(references, 1);
			const second = runtimeCase.row(references, 2);
			const changedFirst = { ...first, ...runtimeCase.change };
			recorder.statements.length = 0;
			recorder.recording = true;
			try {
				const saved = await repository.save(repository.create(first));
				const inserted = await insertCopy(repository, second);
				const secondId = inserted.identifiers[0].id;

				expect(readBack(await repository.findOneBy({ id: saved.id }), first)).toEqual(asWritten(first));
				const queried = await repository
					.createQueryBuilder('row')
					.where('row.id = :id', { id: secondId })
					.getOne();
				expect(readBack(queried, second)).toEqual(asWritten(second));
				expect(await repository.count({ where: { id: In([saved.id, secondId]) } })).toBe(2);

				await repository.save({ ...saved, ...runtimeCase.change });
				await repository.update(secondId, runtimeCase.change);
				const changed = await repository.find({ where: { id: In([saved.id, secondId]) } });
				const changedRows = changed.map((row) => readBack(row, runtimeCase.change));
				expect(changedRows).toEqual([asWritten(runtimeCase.change), asWritten(runtimeCase.change)]);

				for (const duplicate of runtimeCase.duplicates(references)) {
					expect({ duplicate, outcome: await outcomeOfInserting(repository, duplicate) }).toEqual({
						duplicate,
						outcome: REFUSED_AS_DUPLICATE
					});
				}

				await repository.softDelete(saved.id);
				const deleted = await repository.findOne({ where: { id: saved.id }, withDeleted: true });
				expect({ live: await repository.findOneBy({ id: saved.id }), kept: deleted?.id }).toEqual({
					live: null,
					kept: saved.id
				});
				await repository.restore(saved.id);
				const restored = await repository.findOneBy({ id: saved.id });
				expect(readBack(restored, changedFirst)).toEqual(asWritten(changedFirst));

				await repository.softDelete(saved.id);
				for (const duplicate of runtimeCase.duplicates(references)) {
					expect({ duplicate, outcome: await outcomeOfInserting(repository, duplicate) }).toEqual({
						duplicate,
						outcome: WRITTEN
					});
				}
			} finally {
				recorder.recording = false;
			}

			const namingKeyColumns = recorder.statements.filter((statement) => NAMES_A_KEY_COLUMN.test(statement));
			expect({ table, statements: recorder.statements.length > 0, namingKeyColumns }).toEqual({
				table,
				statements: true,
				namingKeyColumns: []
			});
		},
		TIMEOUT
	);

	it.each(
		CASES.filter((runtimeCase) => runtimeCase.withoutScope).map(
			(runtimeCase) => [runtimeCase.table, runtimeCase] as const
		)
	)('refuses a second %s row without a tenant or an organization', async (table, runtimeCase) => {
		const repository = dataSource.getRepository<ObjectLiteral>(table);
		const row = runtimeCase.withoutScope?.(references) ?? {};

		expect(await outcomeOfInserting(repository, row)).toBe(WRITTEN);
		expect(await outcomeOfInserting(repository, row)).toBe(REFUSED_AS_DUPLICATE);
	});
}

const postgresUrl = process.env.GAUZY_MIGRATION_TEST_POSTGRES_URL;

const mysqlUrl = process.env.GAUZY_MIGRATION_TEST_MYSQL_URL;

/** `describe` when the server is named, `describe.skip` otherwise. */
function describeWith(url: string | undefined): jest.Describe {
	if (url) {
		return describe;
	}
	return describe.skip;
}

describe('the eleven tables whose unique rules a migration holds, used on a database the migrations built', () => {
	describe('on SQLite', () => {
		exercise(sqliteDatabase);
	});

	describeWith(postgresUrl)('on PostgreSQL', () => {
		exercise(() => serverDatabase('postgres', String(postgresUrl)));
	});

	describeWith(mysqlUrl)('on MySQL', () => {
		exercise(() => serverDatabase('mysql', String(mysqlUrl)));
	});
});
