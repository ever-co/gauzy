import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { MikroOrmModuleOptions } from '@mikro-orm/nestjs';
import { EntityCaseNamingStrategy } from '@mikro-orm/core';
import { SoftDeleteHandler } from 'mikro-orm-soft-delete';
import { Options as MikroOrmBetterSqliteOptions } from '@mikro-orm/better-sqlite';
import { PostgreSqlDriver, Options as MikroOrmPostgreSqlOptions } from '@mikro-orm/postgresql';
import { Options as MikroOrmMySqlOptions, MySqlDriver } from '@mikro-orm/mysql';
import { DataSourceOptions } from 'typeorm';
import { KnexModuleOptions } from 'nest-knexjs';
import * as path from 'path';
import * as chalk from 'chalk';
import {
	assertValidDatabaseType,
	DatabaseTypeEnum,
	getLoggingMikroOptions,
	getLoggingOptions,
	getTlsOptions,
	MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
	parseIntEnv,
	resolveDatabaseType,
	TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
} from './database-helpers';
import { TypeOrmCompatibleBetterSqliteDriver } from './mikro-orm-sqlite.driver';

/**
 * Type representing the ORM types.
 */
export type MultiORM = 'typeorm' | 'mikro-orm';

/**
 * Enum representing different ORM types.
 */
enum MultiORMEnum {
	TypeORM = 'typeorm',
	MikroORM = 'mikro-orm'
}

/**
 * Gets the ORM type from the environment variable or returns the default value.
 *
 * @param {MultiORM} [defaultValue=MultiORMEnum.TypeORM] - The default ORM type if not specified in the environment variable.
 * @returns {MultiORM} - The ORM type.
 */
function getORMType(defaultValue: MultiORM = MultiORMEnum.TypeORM): MultiORM {
	return (process.env.DB_ORM as MultiORM) || defaultValue;
}

console.log(chalk.magenta(`NodeJs Version %s`), process.version);
console.log('Is DEMO: %s', process.env.DEMO);
console.log('NODE_ENV: %s', process.env.NODE_ENV);

const dbORM: MultiORM = getORMType();
console.log('DB ORM: %s', dbORM);

// An empty DB_TYPE falls back to better-sqlite3 exactly like an unset one, the same rule the
// isSqlite()/isBetterSqlite3() helpers use (see resolveDatabaseType).
const dbType = resolveDatabaseType();
// Fail fast on a typo'd/unsupported DB_TYPE instead of letting the switch below fall through
// silently and leave every connection config `undefined` (TASK 5 finding).
assertValidDatabaseType(dbType);

console.log(`Selected DB Type (DB_TYPE env var): ${dbType}`);
console.log('DB Synchronize: ' + process.env.DB_SYNCHRONIZE);

let typeOrmConnectionConfig: TypeOrmModuleOptions;
let mikroOrmConnectionConfig: MikroOrmModuleOptions;
let knexConnectionConfig: KnexModuleOptions;

/**
 * Connection pool sizes and timeouts of the networked databases (PostgreSQL / MySQL).
 */
interface ConnectionPoolSettings {
	dbPoolSize: number;
	dbPoolSizeKnex: number;
	dbConnectionTimeout: number;
	idleTimeoutMillis: number;
	dbSlowQueryLoggingTimeout: number;
	dbPoolMin: number;
}

/**
 * The idle timeout of every pool when DB_IDLE_TIMEOUT is unset.
 *
 * 10 s, with no connection kept open (DB_POOL_MIN 0), so that idle connections are released quickly.
 * This matters behind a SESSION-mode PgBouncer, which is how the hosted stage and production APIs reach
 * PostgreSQL: there every open client connection, idle or not, holds one of the pooler's few server
 * connections. With a warm pool (min 2) and a 30 s idle timeout, the stage API, worker and Teams API held
 * all 12 server connections of their pooler, and new connections waited up to 98 s in PgBouncer.
 *
 * Without such a pooler, a direct connection may set DB_POOL_MIN=2 and DB_IDLE_TIMEOUT=30000. The first
 * requests after a lull then skip a full reconnect: TCP, TLS (with the CA parsed again), a new PostgreSQL
 * backend and SCRAM authentication, whose key derivation runs on the libuv threadpool next to bcrypt and
 * DNS. A transaction-mode PgBouncer also lifts the constraint, because an idle client connection holds no
 * server connection there.
 */
export const DEFAULT_DB_IDLE_TIMEOUT_MS = 10000;

/**
 * Connections the active ORM's pool keeps open when DB_POOL_MIN is unset. See DEFAULT_DB_IDLE_TIMEOUT_MS
 * for why this is 0, and when a higher value is safe.
 */
export const DEFAULT_DB_POOL_MIN = 0;

/**
 * Per-connection settings shared by the three PostgreSQL clients (TypeORM's pg pool, MikroORM's and Knex's).
 *
 * - TCP keep-alive (DB_KEEP_ALIVE, on unless set to `false`): a connection a load balancer or a database
 *   failover silently dropped is detected by the kernel instead of hanging the next query on it.
 * - `application_name` (DB_APPLICATION_NAME, default `gauzy`): the API's connections are named in
 *   `pg_stat_activity`, which is where a stuck query or an exhausted pool is diagnosed.
 * - DB_STATEMENT_TIMEOUT / DB_LOCK_TIMEOUT / DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT (milliseconds, unset =
 *   PostgreSQL's own default, i.e. none): server-side limits that stop one runaway query, lock wait or
 *   abandoned transaction from holding pool connections forever. Opt-in, because a transaction-mode
 *   PgBouncer refuses them as startup parameters, and because a long report may legitimately need more.
 *   The migrations do not run under DB_STATEMENT_TIMEOUT: their session gets DB_MIGRATIONS_STATEMENT_TIMEOUT
 *   (default: no limit) for the run, see `migrationsStatementTimeoutMs`.
 */
export function postgresConnectionExtras(env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
	const extras: Record<string, unknown> = {};
	if (
		String(env.DB_KEEP_ALIVE ?? '')
			.trim()
			.toLowerCase() !== 'false'
	) {
		extras.keepAlive = true;
		extras.keepAliveInitialDelayMillis = 10000;
	}
	const applicationName = env.DB_APPLICATION_NAME === undefined ? 'gauzy' : env.DB_APPLICATION_NAME.trim();
	if (applicationName) {
		extras.application_name = applicationName;
	}
	const timeouts: Array<[string, string]> = [
		['DB_STATEMENT_TIMEOUT', 'statement_timeout'],
		['DB_LOCK_TIMEOUT', 'lock_timeout'],
		['DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT', 'idle_in_transaction_session_timeout']
	];
	for (const [name, key] of timeouts) {
		const value = parseIntEnv(name, env[name], 0, { onInvalid: 'warn' });
		if (value > 0) {
			extras[key] = value;
		}
	}
	return extras;
}

/**
 * Reads the connection pool sizes and timeouts from the environment. Only the PostgreSQL and MySQL
 * branches below call this: SQLite never used any of these settings, so a value it ignored must not
 * abort its startup.
 *
 * Each setting keeps the `Number.parseInt` semantics (see `parseIntEnv`). A value that does not parse
 * (`NaN`) or is negative throws, and so does a 0 timeout that tarn refused at startup anyway (see
 * below); every other number is passed on exactly as before.
 *
 * @param type - The networked database being configured.
 * @returns The parsed settings.
 * @throws {Error} naming the variable and its value when a setting is invalid.
 */
function readConnectionPoolSettings(type: DatabaseTypeEnum.postgres | DatabaseTypeEnum.mysql): ConnectionPoolSettings {
	// We set default pool size as 40. Usually PG has 100 connections max by default.
	// 0 stays valid: knex (which MikroORM runs on) creates no pool for max 0, pg-pool then falls back
	// to 10 connections and mysql2 treats 0 as "no limit".
	const poolSize = parseIntEnv('DB_POOL_SIZE', process.env.DB_POOL_SIZE, 40);

	// For now we limit Knex to 10 connections max because it's only used in few places and we don't want to overload the DB.
	// 0 stays valid for the same reason: knex then creates no pool.
	const knexPoolSize = parseIntEnv('DB_POOL_SIZE_KNEX', process.env.DB_POOL_SIZE_KNEX, 10);

	// Reduce connection timeout in development to fail faster and avoid long startup delays
	const defaultConnectionTimeout = process.env.NODE_ENV === 'production' ? 5000 : 2000; // 2 seconds for dev, 5 seconds for prod

	// tarn, the pool behind knex and MikroORM, refuses to start with a timeout that is not > 0. It only
	// sees the timeouts when a pool is created: the Knex pool, or the MikroORM pool on PostgreSQL (the
	// MySQL one gets no timeouts). With both of those disabled only pg-pool reads them, and there 0
	// means "no timeout", so 0 stays valid in that case.
	const timeoutsReachTarn = knexPoolSize !== 0 || (type === DatabaseTypeEnum.postgres && poolSize !== 0);
	const minTimeout = timeoutsReachTarn ? 1 : 0;

	// With no tarn pool an unparsable or negative timeout never stopped startup (pg-pool ignored it), so it only
	// warns there; where tarn sees it, it already crashed startup and now fails with a readable error instead.
	const onInvalidTimeout = timeoutsReachTarn ? 'throw' : 'warn';

	const connectionTimeout = parseIntEnv(
		'DB_CONNECTION_TIMEOUT',
		process.env.DB_CONNECTION_TIMEOUT,
		defaultConnectionTimeout,
		{ min: minTimeout, onInvalid: onInvalidTimeout }
	);

	const idleTimeout = parseIntEnv('DB_IDLE_TIMEOUT', process.env.DB_IDLE_TIMEOUT, DEFAULT_DB_IDLE_TIMEOUT_MS, {
		min: minTimeout,
		onInvalid: onInvalidTimeout
	});

	// Connections the active ORM's pool keeps open even when idle, so that a request after a quiet spell
	// does not pay for a new connection. Default 0: every idle connection closes. Raise it only without a
	// session-mode PgBouncer (see DEFAULT_DB_IDLE_TIMEOUT_MS).
	// parseIntEnv only warns about an invalid value and still returns it, so a negative or unparsable one falls back
	// to the default here instead of reaching the pool as -1 or NaN.
	const parsedPoolMin = parseIntEnv('DB_POOL_MIN', process.env.DB_POOL_MIN, DEFAULT_DB_POOL_MIN, {
		onInvalid: 'warn'
	});
	const poolMin = Math.min(
		Number.isFinite(parsedPoolMin) && parsedPoolMin >= 0 ? parsedPoolMin : DEFAULT_DB_POOL_MIN,
		poolSize
	);

	// 0 turns TypeORM's slow-query warning off: it only logs when maxQueryExecutionTime is truthy. An
	// unparsable value also switched it off and a negative one logged every query, but neither stopped
	// startup, so both only warn.
	const slowQueryLoggingTimeout = parseIntEnv(
		'DB_SLOW_QUERY_LOGGING_TIMEOUT',
		process.env.DB_SLOW_QUERY_LOGGING_TIMEOUT,
		10000, // 10 seconds default
		{ onInvalid: 'warn' }
	);

	console.log('DB ORM Pool Size: ' + poolSize);
	console.log('DB Knex Pool Size: ' + knexPoolSize);

	console.log('DB Connection Timeout: ' + connectionTimeout);
	console.log('DB Idle Timeout: ' + idleTimeout);
	console.log('DB Slow Query Logging Timeout: ' + slowQueryLoggingTimeout);
	console.log('DB Pool Min: ' + poolMin);

	return {
		dbPoolSize: poolSize,
		dbPoolSizeKnex: knexPoolSize,
		dbConnectionTimeout: connectionTimeout,
		idleTimeoutMillis: idleTimeout,
		dbSlowQueryLoggingTimeout: slowQueryLoggingTimeout,
		dbPoolMin: poolMin
	};
}

/**
 * Prints the same five pool/timeout startup lines as `readConnectionPoolSettings` for SQLite, which never
 * uses these settings. The values are parsed with plain `Number.parseInt` and are never validated, so a
 * value SQLite ignores can never abort its startup: an unparsable one prints as `NaN`, as it always did.
 */
function logConnectionPoolSettingsUnvalidated(): void {
	const poolSize = process.env.DB_POOL_SIZE ? Number.parseInt(process.env.DB_POOL_SIZE) : 40;
	const knexPoolSize = process.env.DB_POOL_SIZE_KNEX ? Number.parseInt(process.env.DB_POOL_SIZE_KNEX) : 10;
	const defaultConnectionTimeout = process.env.NODE_ENV === 'production' ? 5000 : 2000;
	const connectionTimeout = process.env.DB_CONNECTION_TIMEOUT
		? Number.parseInt(process.env.DB_CONNECTION_TIMEOUT)
		: defaultConnectionTimeout;
	const idleTimeout = process.env.DB_IDLE_TIMEOUT
		? Number.parseInt(process.env.DB_IDLE_TIMEOUT)
		: DEFAULT_DB_IDLE_TIMEOUT_MS;
	const slowQueryLoggingTimeout = process.env.DB_SLOW_QUERY_LOGGING_TIMEOUT
		? Number.parseInt(process.env.DB_SLOW_QUERY_LOGGING_TIMEOUT)
		: 10000;

	console.log('DB ORM Pool Size: ' + poolSize);
	console.log('DB Knex Pool Size: ' + knexPoolSize);

	console.log('DB Connection Timeout: ' + connectionTimeout);
	console.log('DB Idle Timeout: ' + idleTimeout);
	console.log('DB Slow Query Logging Timeout: ' + slowQueryLoggingTimeout);
}

// Assigned by the PostgreSQL / MySQL branches of the switch below (see readConnectionPoolSettings).
let dbPoolSize: number;
let dbPoolSizeKnex: number;
let dbConnectionTimeout: number;
let idleTimeoutMillis: number;
let dbSlowQueryLoggingTimeout: number;
let dbPoolMin: number;

const dbSslMode = process.env.DB_SSL_MODE === 'true';

console.log('DB SSL Mode: ' + process.env.DB_SSL_MODE);
console.log('DB SSL MODE ENABLE: ' + dbSslMode);

switch (dbType) {
	case DatabaseTypeEnum.mongodb:
		// A real Error, not a bare string: `throw`ing a string loses the stack trace and fails
		// `instanceof Error` checks anywhere upstream that might otherwise handle this gracefully.
		throw new Error('DB_TYPE=mongodb is not supported yet.');

	case DatabaseTypeEnum.mysql:
		// Read here rather than at module level so SQLite never validates them (see readConnectionPoolSettings).
		// DB_PORT below accepts 0 as before: like an unset port, it makes every driver use its default port.
		({ dbPoolSize, dbPoolSizeKnex, dbConnectionTimeout, idleTimeoutMillis, dbSlowQueryLoggingTimeout } =
			readConnectionPoolSettings(dbType));

		// MikroORM DB Config (MySQL)
		const mikroOrmMySqlOptions: MikroOrmMySqlOptions = {
			driver: MySqlDriver,
			host: process.env.DB_HOST || 'localhost',
			port: parseIntEnv('DB_PORT', process.env.DB_PORT, 3306, { radix: 10, onInvalid: 'warn' }),
			dbName: process.env.DB_NAME || 'mysql',
			user: process.env.DB_USER || 'root',
			password: process.env.DB_PASS || 'root',
			migrations: {
				path: 'src/modules/not-exists/*.migration{.ts,.js}'
			},
			entities: ['src/modules/not-exists/*.entity{.ts,.js}'],
			driverOptions: {
				connection: {
					ssl: getTlsOptions(dbSslMode)
				}
			},
			pool: {
				min: 0,
				max: dbPoolSize
			},
			persistOnCreate: true,
			extensions: [SoftDeleteHandler],
			// Join only what a read populates, as TypeORM does; see database-helpers.ts.
			autoJoinRefsForFilters: MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
			namingStrategy: EntityCaseNamingStrategy,
			debug: getLoggingMikroOptions(process.env.DB_LOGGING) // by default set to false only
		};
		mikroOrmConnectionConfig = mikroOrmMySqlOptions;

		// TypeORM DB Config (MySQL)
		const typeOrmMySqlOptions: DataSourceOptions = {
			type: dbType,
			// null -> IS NULL, undefined -> key omitted. Never 'ignore' for null (GHSA-44pv-34gx-q9p4); see database-helpers.ts.
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR,
			ssl: getTlsOptions(dbSslMode),
			host: process.env.DB_HOST || 'localhost',
			port: parseIntEnv('DB_PORT', process.env.DB_PORT, 3306, { radix: 10, onInvalid: 'warn' }),
			database: process.env.DB_NAME || 'mysql',
			username: process.env.DB_USER || 'root',
			password: process.env.DB_PASS || 'root',
			// forcing typeorm to use (mysql2) if both (mysql/mysql2) packages found, it prioritize to load (mysql)
			logging: getLoggingOptions(process.env.DB_LOGGING), // by default set to error only
			logger: 'advanced-console',
			// log queries that take more than 10 sec as warnings
			maxQueryExecutionTime: dbSlowQueryLoggingTimeout,
			synchronize: process.env.DB_SYNCHRONIZE === 'true', // We are using migrations, synchronize should be set to false.
			poolSize: dbPoolSize,
			migrations: ['src/modules/not-exists/*.migration{.ts,.js}'],
			entities: ['src/modules/not-exists/*.entity{.ts,.js}'],
			extra: {
				connectionLimit: dbPoolSize,
				maxIdle: dbPoolSize
			}
		};
		typeOrmConnectionConfig = typeOrmMySqlOptions;

		// Get TLS (Transport Layer Security) options based on the specified SSL mode.
		const tlsMySqlOptions = getTlsOptions(dbSslMode);

		// Knex DB Config (MySQL)
		const knexMySqlOptions: KnexModuleOptions = {
			config: {
				client: 'mysql2', // Database client (MySQL in this case)
				connection: {
					ssl: tlsMySqlOptions
						? { ca: tlsMySqlOptions.ca, rejectUnauthorized: tlsMySqlOptions.rejectUnauthorized }
						: false,
					host: process.env.DB_HOST || 'localhost', // Database host (default: localhost)
					port: parseIntEnv('DB_PORT', process.env.DB_PORT, 3306, { radix: 10, onInvalid: 'warn' }), // Database port (default: 3306)
					database: process.env.DB_NAME || 'mysql', // Database name (default: mysql)
					user: process.env.DB_USER || 'root', // Database username (default: mysql)
					password: process.env.DB_PASS || 'root' // Database password (default: root)
				},
				// Connection pool settings
				pool: {
					min: 0, // Minimum number of connections in the pool
					max: dbPoolSizeKnex, // Maximum number of connections in the pool
					// Number of milliseconds a client must sit idle in the pool
					// before it is disconnected from the backend and discarded
					idleTimeoutMillis: idleTimeoutMillis,
					// Connection timeout - number of milliseconds to wait before timing out
					// when connecting a new client
					acquireTimeoutMillis: dbConnectionTimeout
				},
				useNullAsDefault: true // Specify whether to use null as the default for unspecified fields
			}
		};

		knexConnectionConfig = knexMySqlOptions;

		break;

	case DatabaseTypeEnum.postgres:
		// Read here rather than at module level so SQLite never validates them (see readConnectionPoolSettings).
		// DB_PORT below accepts 0 as before: like an unset port, it makes every driver use its default port.
		({ dbPoolSize, dbPoolSizeKnex, dbConnectionTimeout, idleTimeoutMillis, dbSlowQueryLoggingTimeout, dbPoolMin } =
			readConnectionPoolSettings(dbType));

		// keep-alive, application_name and the opt-in server-side timeouts, for every PostgreSQL client.
		const pgConnectionExtras = postgresConnectionExtras();

		// MikroORM DB Config (PostgreSQL)
		const mikroOrmPostgresOptions: MikroOrmPostgreSqlOptions = {
			driver: PostgreSqlDriver,
			host: process.env.DB_HOST || 'localhost',
			port: parseIntEnv('DB_PORT', process.env.DB_PORT, 5432, { radix: 10, onInvalid: 'warn' }),
			dbName: process.env.DB_NAME || 'postgres',
			user: process.env.DB_USER || 'postgres',
			password: process.env.DB_PASS || 'root',
			migrations: {
				path: 'src/modules/not-exists/*.migration{.ts,.js}'
			},
			entities: ['src/modules/not-exists/*.entity{.ts,.js}'],
			driverOptions: {
				connection: {
					ssl: getTlsOptions(dbSslMode),
					...pgConnectionExtras
				}
			},
			pool: {
				// MikroORM's pool only serves requests under DB_ORM=mikro-orm; under TypeORM it keeps nothing open.
				min: dbORM === MultiORMEnum.MikroORM ? dbPoolMin : 0,
				max: dbPoolSize,
				// number of milliseconds a client must sit idle in the pool and not be checked out
				// before it is disconnected from the backend and discarded
				idleTimeoutMillis: idleTimeoutMillis,
				// connection timeout - number of milliseconds to wait before timing out when connecting a new client
				acquireTimeoutMillis: dbConnectionTimeout
			},
			persistOnCreate: true,
			extensions: [SoftDeleteHandler],
			// Join only what a read populates, as TypeORM does; see database-helpers.ts.
			autoJoinRefsForFilters: MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
			namingStrategy: EntityCaseNamingStrategy,
			debug: getLoggingMikroOptions(process.env.DB_LOGGING) // by default set to false only
		};
		mikroOrmConnectionConfig = mikroOrmPostgresOptions;

		// TypeORM DB Config (PostgreSQL)
		const typeOrmPostgresOptions: DataSourceOptions = {
			type: dbType,
			// null -> IS NULL, undefined -> key omitted. Never 'ignore' for null (GHSA-44pv-34gx-q9p4); see database-helpers.ts.
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR,
			ssl: getTlsOptions(dbSslMode),
			host: process.env.DB_HOST || 'localhost',
			port: parseIntEnv('DB_PORT', process.env.DB_PORT, 5432, { radix: 10, onInvalid: 'warn' }),
			database: process.env.DB_NAME || 'postgres',
			username: process.env.DB_USER || 'postgres',
			password: process.env.DB_PASS || 'root',
			logging: getLoggingOptions(process.env.DB_LOGGING), // by default set to error only
			logger: 'advanced-console',
			// log queries that take more than 10 sec as warnings
			maxQueryExecutionTime: dbSlowQueryLoggingTimeout,
			synchronize: process.env.DB_SYNCHRONIZE === 'true', // We are using migrations, synchronize should be set to false.
			uuidExtension: 'pgcrypto',
			migrations: ['src/modules/not-exists/*.migration{.ts,.js}'],
			entities: ['src/modules/not-exists/*.entity{.ts,.js}'],
			// See https://typeorm.io/data-source-options#common-data-source-options
			poolSize: dbPoolSize,
			extra: {
				// based on  https://node-postgres.com/api/pool max connection pool size
				max: dbPoolSize,
				// pg-pool reads `min` (the two keys below it are not pg-pool options and are ignored by it).
				min: dbORM === MultiORMEnum.TypeORM ? dbPoolMin : 0,
				minConnection: 0,
				maxConnection: dbPoolSize,
				poolSize: dbPoolSize,
				...pgConnectionExtras,
				// connection timeout - number of milliseconds to wait before timing out when connecting a new client
				connectionTimeoutMillis: dbConnectionTimeout,
				// number of milliseconds a client must sit idle in the pool and not be checked out
				// before it is disconnected from the backend and discarded
				idleTimeoutMillis: idleTimeoutMillis
			}
		};
		typeOrmConnectionConfig = typeOrmPostgresOptions;

		// Get TLS (Transport Layer Security) options based on the specified SSL mode.
		const tlsPostgresOptions = getTlsOptions(dbSslMode);

		// Knex DB Config (PostgreSQL)
		const knexPostgresOptions: KnexModuleOptions = {
			config: {
				client: 'pg', // Database client (PostgreSQL in this case)
				connection: {
					ssl: tlsPostgresOptions
						? { ca: tlsPostgresOptions.ca, rejectUnauthorized: tlsPostgresOptions.rejectUnauthorized }
						: false,
					host: process.env.DB_HOST || 'localhost', // Database host (default: localhost)
					port: parseIntEnv('DB_PORT', process.env.DB_PORT, 5432, { radix: 10, onInvalid: 'warn' }), // Database port (default: 5432)
					database: process.env.DB_NAME || 'postgres', // Database name (default: postgres)
					user: process.env.DB_USER || 'postgres', // Database username (default: postgres)
					password: process.env.DB_PASS || 'root', // Database password (default: root)
					...pgConnectionExtras
				},
				// Connection pool settings
				pool: {
					min: 0, // Minimum number of connections in the pool
					max: dbPoolSizeKnex, // Maximum number of connections in the pool
					// Number of milliseconds a client must sit idle in the pool
					// before it is disconnected from the backend and discarded
					idleTimeoutMillis: idleTimeoutMillis,
					// Connection timeout - number of milliseconds to wait before timing out
					// when connecting a new client
					acquireTimeoutMillis: dbConnectionTimeout
				},
				useNullAsDefault: true // Specify whether to use null as the default for unspecified fields
			}
		};

		knexConnectionConfig = knexPostgresOptions;

		break;

	case DatabaseTypeEnum.sqlite:
	case DatabaseTypeEnum.betterSqlite3:
		// SQLite never uses the pool/timeout settings and must not validate them, but they are still printed
		// at startup like for every other DB_TYPE (see logConnectionPoolSettingsUnvalidated).
		logConnectionPoolSettingsUnvalidated();

		// Determine if running from dist or source
		const isDist = __dirname.includes('dist');

		console.log('Better Sqlite3 Path isDist: ->', isDist);
		console.log('Better Sqlite3 Path process.cwd(): ->', process.cwd());
		console.log('Better Sqlite3 Path __dirname: ->', __dirname);

		const dbPath = isDist
			? path.resolve(process.cwd(), 'apps/api/data/gauzy.sqlite3') // For dist structure
			: path.resolve(__dirname, '../../../../apps/api/data/gauzy.sqlite3'); // For src structure

		const sqlitePath = process.env.DB_PATH || dbPath;
		console.log('Better Sqlite DB Path: ' + sqlitePath);

		// MikroORM DB Config (Better-SQLite3)
		const mikroOrmBetterSqliteConfig: MikroOrmBetterSqliteOptions = {
			// Stores and compares dates as TypeORM does on the same file, and reads its text as UTC; see
			// mikro-orm-sqlite.driver.ts.
			driver: TypeOrmCompatibleBetterSqliteDriver,
			forceUtcTimezone: true,
			dbName: sqlitePath,
			persistOnCreate: true,
			extensions: [SoftDeleteHandler],
			// Join only what a read populates, as TypeORM does; see database-helpers.ts.
			autoJoinRefsForFilters: MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
			namingStrategy: EntityCaseNamingStrategy,
			debug: getLoggingMikroOptions(process.env.DB_LOGGING) // by default set to false only
		};
		mikroOrmConnectionConfig = mikroOrmBetterSqliteConfig;

		// TypeORM DB Config (Better-SQLite3)
		const typeOrmBetterSqliteConfig: DataSourceOptions = {
			type: DatabaseTypeEnum.betterSqlite3,
			// null -> IS NULL, undefined -> key omitted. Never 'ignore' for null (GHSA-44pv-34gx-q9p4); see database-helpers.ts.
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR,
			database: sqlitePath,
			logging: getLoggingOptions(process.env.DB_LOGGING),
			logger: 'file', // Removes console logging, instead logs all queries in a file ormlogs.log
			synchronize: process.env.DB_SYNCHRONIZE === 'true', // We are using migrations, synchronize should be set to false.
			prepareDatabase: (db) => {
				if (!process.env.IS_ELECTRON) {
					// Enhance performance
					db.pragma('journal_mode = WAL');
				}
			}
		};
		typeOrmConnectionConfig = typeOrmBetterSqliteConfig;

		// Knex DB Config (Better-SQLite3)
		const knexBetterSqliteConfig: KnexModuleOptions = {
			config: {
				client: 'better-sqlite3',
				connection: {
					filename: sqlitePath
				},
				useNullAsDefault: true // Specify whether to use null as the default for unspecified fields
			}
		};
		knexConnectionConfig = knexBetterSqliteConfig;

		break;
}

/**
 * TypeORM DB connection configuration.
 */
export const dbTypeOrmConnectionConfig = typeOrmConnectionConfig;

/**
 * MikroORM DB connection configuration.
 */
export const dbMikroOrmConnectionConfig = mikroOrmConnectionConfig;

/**
 * Knex DB connection configuration.
 */
export const dbKnexConnectionConfig = knexConnectionConfig;
