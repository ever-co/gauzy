import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { MySqlDriver } from '@mikro-orm/mysql';
import { KnexModule } from 'nest-knexjs';
import {
	ConfigModule,
	ConfigService,
	DatabaseTypeEnum,
	TypeOrmCompatibleBetterSqliteDriver,
	waitsForMigrationsOnBoot
} from '@gauzy/config';
import { ConnectionEntityManager } from './connection-entity-manager';
import { SqlitePlannerStatisticsService } from './sqlite-planner-statistics.service';
import { serializeEmbeddedTransactions } from './embedded-transaction-queue';
import { MigrationLockingDataSource } from './migration-run-lock';
import { initializeOnceMigrationsAreApplied } from './pending-migrations';
import { pruneTypeOrmSkeletonMetadata } from './typeorm-skeleton-metadata';
import { applyTypeOrmReadPathPatches } from './typeorm-read-path.patches';
import { mikroOrmOptionsForActiveOrm } from './mikro-orm-options';

// Before any query is built: see typeorm-read-path.patches.ts.
applyTypeOrmReadPathPatches();

/**
 * Resolves the MikroORM driver class based on the DB_TYPE environment variable.
 * Defaults to the SQLite driver (matching the default DB_TYPE in database config), which is the one the SQLite
 * profile configures: MikroORM's better-sqlite3 driver storing dates as TypeORM does (see @gauzy/config).
 */
const mikroOrmDriverMap: Record<string, any> = {
	[DatabaseTypeEnum.postgres]: PostgreSqlDriver,
	[DatabaseTypeEnum.mysql]: MySqlDriver,
	[DatabaseTypeEnum.sqlite]: TypeOrmCompatibleBetterSqliteDriver,
	[DatabaseTypeEnum.betterSqlite3]: TypeOrmCompatibleBetterSqliteDriver
};

const mikroOrmDriver = mikroOrmDriverMap[process.env.DB_TYPE] || TypeOrmCompatibleBetterSqliteDriver;

/**
 * Import and provide base typeorm related classes.
 *
 * @module
 */
@Global()
@Module({
	imports: [
		/**
		 * Configuration for MikroORM database connection.
		 *
		 * @type {MikroORMModuleOptions}
		 */
		MikroOrmModule.forRootAsync({
			// Explicit driver option required by @mikro-orm/nestjs v6+ when using useFactory + inject.
			// See: https://github.com/mikro-orm/nestjs/pull/204
			driver: mikroOrmDriver,
			// Use useFactory, useClass, or useExisting
			useFactory: async (configService: ConfigService) => {
				const dbMikroOrmConnectionOptions = configService.getConfigValue('dbMikroOrmConnectionOptions');
				return mikroOrmOptionsForActiveOrm(dbMikroOrmConnectionOptions);
			},
			imports: [ConfigModule],
			inject: [ConfigService]
		}),
		/**
		 * Configuration for TypeORM database connection.
		 *
		 * @type {TypeOrmModuleOptions}
		 */
		TypeOrmModule.forRootAsync({
			// Use useFactory, useClass, or useExisting
			useFactory: async (configService: ConfigService) => {
				const dbConnectionOptions = configService.getConfigValue('dbConnectionOptions');
				return dbConnectionOptions;
			},
			// `migrationsRun` runs the pending migrations inside `initialize()`; the migration-locking data
			// source makes two processes booting against one Postgres or MySQL database run them one after the other
			// (see migration-run-lock.ts).
			//
			// With `DB_MIGRATIONS_RUN=false` this process runs none: one dedicated run applies them
			// (`node migration.js migration:run`), and this process connects and then waits until the database
			// holds every migration its build knows, so it never serves from a schema older than its code
			// (see pending-migrations.ts; `DB_MIGRATIONS_WAIT=false` skips the wait).
			//
			// On SQLite every transaction shares the data source's one query runner, so the queue installed
			// on it runs them one at a time; any other dialect keeps the data source as built. See
			// embedded-transaction-queue.ts.
			//
			// Under DB_ORM=mikro-orm TypeORM is still initialised, and its mapping is complete there too since
			// d739d81b25. The pass that removes raw TypeORM `@RelationId`, `@Index` and `@Unique` entries naming a
			// property TypeORM does not map stays as a safety net for any decorator that still registers with one
			// ORM alone; on the core entities it removes nothing. Under TypeORM (production) the call returns before
			// reading anything. See typeorm-skeleton-metadata.ts.
			dataSourceFactory: async (options) => {
				pruneTypeOrmSkeletonMetadata();
				const dataSource = serializeEmbeddedTransactions(new MigrationLockingDataSource(options));
				if (waitsForMigrationsOnBoot()) {
					await initializeOnceMigrationsAreApplied(dataSource);
				}
				return dataSource;
			},
			imports: [ConfigModule],
			inject: [ConfigService]
		}),
		/**
		 * Configure the Knex.js module for the application using asynchronous options.
		 */
		KnexModule.forRootAsync({
			// Use useFactory, useClass, or useExisting
			useFactory: async (configService: ConfigService) => {
				const dbKnexConnectionOptions = configService.getConfigValue('dbKnexConnectionOptions');
				return dbKnexConnectionOptions;
			},
			imports: [ConfigModule],
			inject: [ConfigService]
		})
	],
	providers: [ConnectionEntityManager, SqlitePlannerStatisticsService],
	exports: [ConnectionEntityManager, SqlitePlannerStatisticsService]
})
export class DatabaseModule {}
