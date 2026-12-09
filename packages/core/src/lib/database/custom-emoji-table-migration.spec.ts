import '../core/entities/internal';

import { DataSource, DataSourceOptions } from 'typeorm';
import { isMySQL, isPostgres } from '@gauzy/config';
import { coreEntities } from '../core/entities';
import { CustomEmoji, ImageAsset, Organization, Tenant } from '../core/entities/internal';
import { isUniqueViolation } from '../core/errors/unique-violation';
import { insertRow } from './testing/insert-row';
import { CreateCustomEmojiTable1791000064391 } from './migrations/1791000064391-CreateCustomEmojiTable';

/**
 * `1791000064391-CreateCustomEmojiTable` run on a real database: the schema every other entity gives is built first
 * (TypeORM's synchronize), the table is dropped, and the migration creates it again. The table must be the one the entity
 * declares (TypeORM's schema diff finds nothing to change), `up` twice must be harmless, a shortcode must name one emoji of
 * an organization, archived or not, an emoji must outlive its picture, and `down` must drop the table.
 *
 * SQLite runs by default. Postgres and MySQL run when the entities are mapped for them and an empty, throwaway database
 * is given (the spec builds the whole schema in it):
 *
 *   DB_TYPE=postgres GAUZY_MIGRATION_TEST_POSTGRES_URL=postgres://user:password@host:port/empty_database \
 *     node --experimental-vm-modules node_modules/jest/bin/jest.js -c packages/core/jest.config.ts <this file>
 *   DB_TYPE=mysql GAUZY_MIGRATION_TEST_MYSQL_URL=mysql://user:password@host:port/empty_database \
 *     node --experimental-vm-modules node_modules/jest/bin/jest.js -c packages/core/jest.config.ts <this file>
 */

const TIMEOUT = 15 * 60 * 1000;
const TABLE = 'custom_emoji';

const TENANT = '64391000-0000-4000-9000-00000000000a';
const ACME = '64391000-0000-4000-9000-0000000000a1';
const GLOBEX = '64391000-0000-4000-9000-0000000000a2';
const PICTURE = '64391000-0000-4000-9000-0000000000c1';

/** `describe` when the condition holds, `describe.skip` otherwise. */
function describeWhen(condition: boolean): jest.Describe {
	if (condition) {
		return describe;
	}
	return describe.skip;
}

/** Whether the table exists, read on a query runner of its own that is released again. */
async function hasTable(dataSource: DataSource): Promise<boolean> {
	const queryRunner = dataSource.createQueryRunner();
	try {
		return await queryRunner.hasTable(TABLE);
	} finally {
		await queryRunner.release();
	}
}

/** The statements TypeORM would still run to make the table match the entity: none, when the migration made it. */
async function driftOf(dataSource: DataSource): Promise<string[]> {
	const log = await dataSource.driver.createSchemaBuilder().log();
	return log.upQueries.map((query) => query.query).filter((query) => query.includes(TABLE));
}

/** The error an insert fails with, or null when it succeeds. */
async function failureOf(insert: Promise<unknown>): Promise<unknown> {
	try {
		await insert;
		return null;
	} catch (error) {
		return error;
	}
}

function exercise(options: () => DataSourceOptions) {
	let dataSource: DataSource;
	const migration = new CreateCustomEmojiTable1791000064391();

	beforeAll(async () => {
		dataSource = new DataSource({
			...options(),
			entities: coreEntities,
			synchronize: true,
			logging: false
		} as DataSourceOptions);
		await dataSource.initialize();
		await dataSource.query(`DROP TABLE ${dataSource.driver.escape(TABLE)}`);
	}, TIMEOUT);

	afterAll(async () => {
		await dataSource?.destroy();
	});

	const up = async (inTransaction: boolean) => {
		const queryRunner = dataSource.createQueryRunner();
		try {
			if (inTransaction) await queryRunner.startTransaction();
			await migration.up(queryRunner);
			if (inTransaction) await queryRunner.commitTransaction();
		} catch (error) {
			if (queryRunner.isTransactionActive) await queryRunner.rollbackTransaction();
			throw error;
		} finally {
			await queryRunner.release();
		}
	};

	it(
		'creates the table the entity declares, and running it again changes nothing',
		async () => {
			expect(await hasTable(dataSource)).toBe(false);

			await up(true);

			expect(await hasTable(dataSource)).toBe(true);
			expect(await driftOf(dataSource)).toEqual([]);

			await up(true);
			await up(false);
			expect(await driftOf(dataSource)).toEqual([]);
		},
		TIMEOUT
	);

	it(
		'keeps a shortcode for one emoji of an organization, archived or not, and keeps an emoji whose picture is deleted',
		async () => {
			await insertRow(dataSource, Tenant, { id: TENANT, name: 'Acme' });
			await insertRow(dataSource, Organization, { id: ACME, tenantId: TENANT, name: 'Acme Studio' });
			await insertRow(dataSource, Organization, { id: GLOBEX, tenantId: TENANT, name: 'Globex' });
			await insertRow(dataSource, ImageAsset, {
				id: PICTURE,
				tenantId: TENANT,
				organizationId: ACME,
				url: 'party.png'
			});

			const emoji = dataSource.getRepository(CustomEmoji);
			await emoji.insert({
				tenantId: TENANT,
				organizationId: ACME,
				shortcode: 'party',
				fileId: PICTURE,
				isArchived: true
			});
			await emoji.insert({ tenantId: TENANT, organizationId: GLOBEX, shortcode: 'party', fileId: PICTURE });

			const again = emoji.insert({ tenantId: TENANT, organizationId: ACME, shortcode: 'party', fileId: PICTURE });
			expect(isUniqueViolation(await failureOf(again))).toBe(true);

			await dataSource.createQueryBuilder().delete().from(ImageAsset).where({ id: PICTURE }).execute();

			const kept = await emoji.find({ where: { tenantId: TENANT }, order: { organizationId: 'ASC' } });
			expect(kept.map((row) => [row.organizationId, row.shortcode, row.fileId])).toEqual([
				[ACME, 'party', null],
				[GLOBEX, 'party', null]
			]);
		},
		TIMEOUT
	);

	it(
		'drops the table on down, and up builds it again',
		async () => {
			const queryRunner = dataSource.createQueryRunner();
			try {
				await migration.down(queryRunner);
				expect(await queryRunner.hasTable(TABLE)).toBe(false);
				await migration.up(queryRunner);
				expect(await queryRunner.hasTable(TABLE)).toBe(true);
			} finally {
				await queryRunner.release();
			}
			expect(await driftOf(dataSource)).toEqual([]);
		},
		TIMEOUT
	);
}

const postgresUrl = process.env.GAUZY_MIGRATION_TEST_POSTGRES_URL;
const mysqlUrl = process.env.GAUZY_MIGRATION_TEST_MYSQL_URL;
const isServerDialect = isPostgres() || isMySQL();

describeWhen(!isServerDialect)('CreateCustomEmojiTable1791000064391 on SQLite', () => {
	exercise(() => ({ type: 'better-sqlite3', database: ':memory:' }));
});

describeWhen(isPostgres() && !!postgresUrl)('CreateCustomEmojiTable1791000064391 on Postgres', () => {
	exercise(() => ({ type: 'postgres', url: postgresUrl }));
});

describeWhen(isMySQL() && !!mysqlUrl)('CreateCustomEmojiTable1791000064391 on MySQL', () => {
	exercise(() => ({ type: 'mysql', url: mysqlUrl }));
});

describe('CreateCustomEmojiTable1791000064391 statements', () => {
	it('creates the table, its unique shortcode and its picture key on MySQL', async () => {
		const statements: string[] = [];
		const queryRunner = {
			isTransactionActive: false,
			connection: { options: { type: 'mysql' } },
			query: jest.fn(async (sql: string) => {
				statements.push(sql);
				return [];
			})
		};

		await new CreateCustomEmojiTable1791000064391().up(queryRunner as never);

		expect(statements[0]).toMatch(/^CREATE TABLE IF NOT EXISTS `custom_emoji` \(.*\) ENGINE=InnoDB$/);
		expect(statements).toContain(
			'CREATE UNIQUE INDEX `IDX_custom_emoji_shortcode` ON `custom_emoji` (`tenantId`, `organizationId`, `shortcode`)'
		);
		expect(statements).toContain(
			'ALTER TABLE `custom_emoji` ADD CONSTRAINT `FK_b46ccee0d0ecf743106c8de268a` FOREIGN KEY (`fileId`) REFERENCES `image_asset`(`id`) ON DELETE SET NULL ON UPDATE NO ACTION'
		);
	});

	it('takes the advisory lock and drops the table on down, on Postgres', async () => {
		const statements: Array<{ sql: string; params?: unknown[] }> = [];
		const queryRunner = {
			isTransactionActive: true,
			connection: { options: { type: 'postgres' } },
			query: jest.fn(async (sql: string, params?: unknown[]) => {
				statements.push({ sql, params });
				return [];
			})
		};

		await new CreateCustomEmojiTable1791000064391().down(queryRunner as never);

		expect(statements).toEqual([
			{ sql: 'SELECT pg_advisory_xact_lock(hashtext($1))', params: ['gauzy-core:custom-emoji-table'] },
			{ sql: 'DROP TABLE IF EXISTS "custom_emoji"', params: undefined }
		]);
	});
});
