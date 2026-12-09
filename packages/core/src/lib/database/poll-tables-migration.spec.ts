import '../core/entities/internal';

import { DataSource, DataSourceOptions } from 'typeorm';
import { BaseEntityEnum, PollStatusEnum } from '@gauzy/contracts';
import { isMySQL, isPostgres } from '@gauzy/config';
import { coreEntities } from '../core/entities';
import { Organization, Poll, PollOption, PollVote, Tenant } from '../core/entities/internal';
import { isUniqueViolation } from '../core/errors/unique-violation';
import { insertRow } from './testing/insert-row';
import { CreatePollTables1791000064390 } from './migrations/1791000064390-CreatePollTables';

/**
 * `1791000064390-CreatePollTables` run on a real database: the schema every other entity gives is built first (TypeORM's
 * synchronize), the three tables are dropped, and the migration creates them again. The tables must be the ones the
 * entities declare (TypeORM's schema diff finds nothing to change), `up` twice must be harmless, a voter must be counted
 * once, a poll must take its options and votes with it, and `down` must drop the tables.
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
const TABLES = ['poll', 'poll_option', 'poll_vote'];

const TENANT = '64390000-0000-4000-8000-00000000000a';
const ORGANIZATION = '64390000-0000-4000-8000-0000000000a1';
const DISCUSSION = '64390000-0000-4000-8000-0000000000d1';
const POLL = '64390000-0000-4000-8000-0000000000e1';
const FRIDAY = '64390000-0000-4000-8000-0000000000f1';
const MONDAY = '64390000-0000-4000-8000-0000000000f2';
const MARIE = '64390000-0000-4000-8000-0000000000b1';
const PAUL = '64390000-0000-4000-8000-0000000000b2';

/** `describe` when the condition holds, `describe.skip` otherwise. */
function describeWhen(condition: boolean): jest.Describe {
	if (condition) {
		return describe;
	}
	return describe.skip;
}

/** Whether every table exists, read on a query runner of its own that is released again. */
async function tablesPresent(dataSource: DataSource): Promise<boolean[]> {
	const queryRunner = dataSource.createQueryRunner();
	try {
		const present: boolean[] = [];
		for (const table of TABLES) {
			present.push(await queryRunner.hasTable(table));
		}
		return present;
	} finally {
		await queryRunner.release();
	}
}

/** The statements TypeORM would still run to make the tables match the entities: none, when the migration made them. */
async function driftOf(dataSource: DataSource): Promise<string[]> {
	const log = await dataSource.driver.createSchemaBuilder().log();
	return log.upQueries
		.map((query) => query.query)
		.filter((query) => TABLES.some((table) => query.includes(`${table}"`) || query.includes(`${table}\``)));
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
	const migration = new CreatePollTables1791000064390();

	beforeAll(async () => {
		dataSource = new DataSource({
			...options(),
			entities: coreEntities,
			synchronize: true,
			logging: false
		} as DataSourceOptions);
		await dataSource.initialize();
		for (const table of [...TABLES].reverse()) {
			await dataSource.query(`DROP TABLE ${dataSource.driver.escape(table)}`);
		}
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
		'creates the tables the entities declare, and running it again changes nothing',
		async () => {
			expect(await tablesPresent(dataSource)).toEqual([false, false, false]);

			await up(true);

			expect(await tablesPresent(dataSource)).toEqual([true, true, true]);
			expect(await driftOf(dataSource)).toEqual([]);

			await up(true);
			await up(false);
			expect(await driftOf(dataSource)).toEqual([]);
		},
		TIMEOUT
	);

	it(
		'counts a voter once, lets voters without a user share the null, and takes options and votes with their poll',
		async () => {
			const scope = { tenantId: TENANT, organizationId: ORGANIZATION };
			await insertRow(dataSource, Tenant, { id: TENANT, name: 'Acme' });
			await insertRow(dataSource, Organization, { id: ORGANIZATION, tenantId: TENANT, name: 'Acme Studio' });
			await dataSource.getRepository(Poll).insert({
				...scope,
				id: POLL,
				entity: BaseEntityEnum.Comment,
				entityId: DISCUSSION,
				question: 'Offsite date?'
			});
			const options = dataSource.getRepository(PollOption);
			await options.insert({ ...scope, id: FRIDAY, pollId: POLL, label: 'Friday', position: 0 });
			await options.insert({ ...scope, id: MONDAY, pollId: POLL, label: 'Monday', position: 1 });

			const stored = await dataSource.getRepository(Poll).findOneBy({ id: POLL });
			expect(stored).toMatchObject({
				status: PollStatusEnum.OPEN,
				multiple: false,
				anonymous: false,
				allowChange: true,
				resultsAfterClose: false,
				totalVotes: 0,
				maxChoices: null,
				closesAt: null
			});

			const votes = dataSource.getRepository(PollVote);
			const vote = (optionId: string, voter: Partial<PollVote>, choiceIndex = 0) =>
				votes.insert({ ...scope, pollId: POLL, optionId, choiceIndex, ...voter });

			await vote(FRIDAY, { voterUserId: MARIE });
			await vote(FRIDAY, { voterUserId: PAUL });
			// Marie's second answer on a single-answer ballot, from another device at the same moment.
			expect(isUniqueViolation(await failureOf(vote(MONDAY, { voterUserId: MARIE })))).toBe(true);
			// Friday twice on Marie's ballot of several answers.
			expect(isUniqueViolation(await failureOf(vote(FRIDAY, { voterUserId: MARIE }, 1)))).toBe(true);

			await vote(FRIDAY, { voterKeyHash: 'a'.repeat(64) });
			await vote(FRIDAY, { voterKeyHash: 'b'.repeat(64) });
			expect(isUniqueViolation(await failureOf(vote(MONDAY, { voterKeyHash: 'a'.repeat(64) })))).toBe(true);
			expect(await votes.count({ where: { pollId: POLL } })).toBe(4);

			await dataSource.createQueryBuilder().delete().from(Poll).where({ id: POLL }).execute();

			expect(await options.count({ where: { pollId: POLL } })).toBe(0);
			expect(await votes.count({ where: { pollId: POLL } })).toBe(0);
		},
		TIMEOUT
	);

	it(
		'drops the tables on down, and up builds them again',
		async () => {
			const queryRunner = dataSource.createQueryRunner();
			try {
				await migration.down(queryRunner);
				expect(await tablesPresent(dataSource)).toEqual([false, false, false]);
				await migration.up(queryRunner);
				expect(await tablesPresent(dataSource)).toEqual([true, true, true]);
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

describeWhen(!isServerDialect)('CreatePollTables1791000064390 on SQLite', () => {
	exercise(() => ({ type: 'better-sqlite3', database: ':memory:' }));
});

describeWhen(isPostgres() && !!postgresUrl)('CreatePollTables1791000064390 on Postgres', () => {
	exercise(() => ({ type: 'postgres', url: postgresUrl }));
});

describeWhen(isMySQL() && !!mysqlUrl)('CreatePollTables1791000064390 on MySQL', () => {
	exercise(() => ({ type: 'mysql', url: mysqlUrl }));
});

describe('CreatePollTables1791000064390 statements', () => {
	it('takes the advisory lock in the migration transaction on Postgres, and adds only the keys that are missing', async () => {
		const statements: Array<{ sql: string; params?: unknown[] }> = [];
		const queryRunner = {
			isTransactionActive: true,
			connection: { options: { type: 'postgres' } },
			query: jest.fn(async (sql: string, params?: unknown[]) => {
				statements.push({ sql, params });
				// Every index and foreign key exists but the vote's key on its option.
				if (sql.startsWith('SELECT 1 FROM pg_constraint')) {
					return params?.[1] === 'FK_4eb1dba828c2eb1242c95ea6586' ? [] : [{}];
				}
				if (sql.startsWith('SELECT 1 FROM pg_indexes')) {
					return [{}];
				}
				return [];
			})
		};

		await new CreatePollTables1791000064390().up(queryRunner as never);

		expect(statements[0]).toEqual({
			sql: 'SELECT pg_advisory_xact_lock(hashtext($1))',
			params: ['gauzy-core:poll-tables']
		});
		const created = statements.map(({ sql }) => sql).filter((sql) => sql.startsWith('CREATE TABLE'));
		expect(created.map((sql) => sql.split(' (')[0])).toEqual([
			'CREATE TABLE IF NOT EXISTS "poll"',
			'CREATE TABLE IF NOT EXISTS "poll_option"',
			'CREATE TABLE IF NOT EXISTS "poll_vote"'
		]);
		const altered = statements.map(({ sql }) => sql).filter((sql) => sql.startsWith('ALTER TABLE'));
		expect(altered).toEqual([
			'ALTER TABLE "poll_vote" ADD CONSTRAINT "FK_4eb1dba828c2eb1242c95ea6586" FOREIGN KEY ("optionId") REFERENCES "poll_option"("id") ON DELETE CASCADE ON UPDATE NO ACTION'
		]);
	});

	it('creates the tables and their keys on MySQL, the organization key following a change of its id', async () => {
		const statements: string[] = [];
		const queryRunner = {
			isTransactionActive: false,
			connection: { options: { type: 'mysql' } },
			query: jest.fn(async (sql: string) => {
				statements.push(sql);
				return [];
			})
		};

		await new CreatePollTables1791000064390().up(queryRunner as never);

		expect(statements[0]).toMatch(/^CREATE TABLE IF NOT EXISTS `poll` \(.*\) ENGINE=InnoDB$/);
		expect(statements).toContain(
			'CREATE UNIQUE INDEX `IDX_poll_vote_user_choice` ON `poll_vote` (`pollId`, `voterUserId`, `choiceIndex`)'
		);
		expect(statements).toContain(
			'ALTER TABLE `poll` ADD CONSTRAINT `FK_d17a657556a016ad956df523e9b` FOREIGN KEY (`organizationId`) REFERENCES `organization`(`id`) ON DELETE CASCADE ON UPDATE CASCADE'
		);
	});
});
