import { MigrationInterface, QueryRunner } from 'typeorm';
import { dropTableIfExists, lockMigrations } from '../migration-helpers';
import { baseEntityForeignKeys, baseEntityIndexes, createCoreTableIfMissing, ICoreTableSpec } from '../core-table';

/** Serialises concurrent runs of this migration on PostgreSQL. */
const LOCK_KEY = 'gauzy-core:poll-tables';

const POLL: ICoreTableSpec = {
	name: 'poll',
	primaryKey: 'PK_03b5cf19a7f562b231c3458527e',
	columns: {
		postgres: [
			`"entity" character varying NOT NULL`,
			`"entityId" character varying NOT NULL`,
			`"question" text NOT NULL`,
			`"multiple" boolean NOT NULL DEFAULT false`,
			`"maxChoices" integer`,
			`"anonymous" boolean NOT NULL DEFAULT false`,
			`"allowChange" boolean NOT NULL DEFAULT true`,
			`"resultsAfterClose" boolean NOT NULL DEFAULT false`,
			`"closesAt" TIMESTAMP`,
			`"status" character varying NOT NULL DEFAULT 'OPEN'`,
			`"totalVotes" integer NOT NULL DEFAULT 0`
		].join(', '),
		sqlite: [
			`"entity" varchar NOT NULL`,
			`"entityId" varchar NOT NULL`,
			`"question" text NOT NULL`,
			`"multiple" boolean NOT NULL DEFAULT (0)`,
			`"maxChoices" integer`,
			`"anonymous" boolean NOT NULL DEFAULT (0)`,
			`"allowChange" boolean NOT NULL DEFAULT (1)`,
			`"resultsAfterClose" boolean NOT NULL DEFAULT (0)`,
			`"closesAt" datetime`,
			`"status" varchar NOT NULL DEFAULT ('OPEN')`,
			`"totalVotes" integer NOT NULL DEFAULT (0)`
		].join(', '),
		mysql: [
			'`entity` varchar(255) NOT NULL',
			'`entityId` varchar(255) NOT NULL',
			'`question` text NOT NULL',
			'`multiple` tinyint NOT NULL DEFAULT 0',
			'`maxChoices` int NULL',
			'`anonymous` tinyint NOT NULL DEFAULT 0',
			'`allowChange` tinyint NOT NULL DEFAULT 1',
			'`resultsAfterClose` tinyint NOT NULL DEFAULT 0',
			'`closesAt` datetime NULL',
			"`status` varchar(255) NOT NULL DEFAULT 'OPEN'",
			'`totalVotes` int NOT NULL DEFAULT 0'
		].join(', ')
	},
	indexes: [
		...baseEntityIndexes({
			createdByUserId: 'IDX_6124dca6d2e72a93ad40d514df',
			updatedByUserId: 'IDX_d14f3c7569b01766794f324708',
			deletedByUserId: 'IDX_798287ccc985e95fb9c13a9145',
			isActive: 'IDX_6ce35eb690332f3e2266cb27c0',
			isArchived: 'IDX_6f77a3d0afa58db5a590f4ada4',
			tenantId: 'IDX_95f23774b53bd6d80b4162e18e',
			organizationId: 'IDX_d17a657556a016ad956df523e9'
		}),
		{ name: 'IDX_c8f959232021318ae8e73c5c5a', columns: ['entity'] },
		{ name: 'IDX_6958266f02daa69ecb83075c4a', columns: ['entityId'] }
	],
	foreignKeys: baseEntityForeignKeys({
		createdByUserId: 'FK_6124dca6d2e72a93ad40d514df6',
		updatedByUserId: 'FK_d14f3c7569b01766794f324708b',
		deletedByUserId: 'FK_798287ccc985e95fb9c13a91455',
		tenantId: 'FK_95f23774b53bd6d80b4162e18e7',
		organizationId: 'FK_d17a657556a016ad956df523e9b'
	})
};

const POLL_OPTION: ICoreTableSpec = {
	name: 'poll_option',
	primaryKey: 'PK_5fdd46d449ddcc8201aed9b5a1b',
	columns: {
		postgres: [
			`"label" character varying(255) NOT NULL`,
			`"position" integer NOT NULL`,
			`"votes" integer NOT NULL DEFAULT 0`,
			`"pollId" uuid NOT NULL`
		].join(', '),
		sqlite: [
			`"label" varchar(255) NOT NULL`,
			`"position" integer NOT NULL`,
			`"votes" integer NOT NULL DEFAULT (0)`,
			`"pollId" varchar NOT NULL`
		].join(', '),
		mysql: [
			'`label` varchar(255) NOT NULL',
			'`position` int NOT NULL',
			'`votes` int NOT NULL DEFAULT 0',
			'`pollId` varchar(36) NOT NULL'
		].join(', ')
	},
	indexes: [
		...baseEntityIndexes({
			createdByUserId: 'IDX_27dee09b5962c46edc91d19ddd',
			updatedByUserId: 'IDX_8466a01bf571adc89252b13921',
			deletedByUserId: 'IDX_ae2d99bd9499ad78ab01b4915b',
			isActive: 'IDX_bc4240dee8efdb3bbe966fc474',
			isArchived: 'IDX_f3729f6754a21d6cfb00884c5f',
			tenantId: 'IDX_81c70972bb5a60cf7974c00f5d',
			organizationId: 'IDX_5cb546ed964b240ea7429f8381'
		}),
		{ name: 'IDX_a1200fcfcdab6145351545f26e', columns: ['pollId'] }
	],
	foreignKeys: [
		...baseEntityForeignKeys({
			createdByUserId: 'FK_27dee09b5962c46edc91d19dddf',
			updatedByUserId: 'FK_8466a01bf571adc89252b13921e',
			deletedByUserId: 'FK_ae2d99bd9499ad78ab01b4915b0',
			tenantId: 'FK_81c70972bb5a60cf7974c00f5d5',
			organizationId: 'FK_5cb546ed964b240ea7429f83815'
		}),
		{ name: 'FK_a1200fcfcdab6145351545f26ea', column: 'pollId', references: 'poll', onDelete: 'CASCADE' }
	]
};

const POLL_VOTE: ICoreTableSpec = {
	name: 'poll_vote',
	primaryKey: 'PK_fd002d371201c472490ba89c6a0',
	columns: {
		postgres: [
			`"choiceIndex" integer NOT NULL DEFAULT 0`,
			`"voterUserId" uuid`,
			`"voterKeyHash" character varying(64)`,
			`"pollId" uuid NOT NULL`,
			`"optionId" uuid NOT NULL`
		].join(', '),
		sqlite: [
			`"choiceIndex" integer NOT NULL DEFAULT (0)`,
			`"voterUserId" varchar`,
			`"voterKeyHash" varchar(64)`,
			`"pollId" varchar NOT NULL`,
			`"optionId" varchar NOT NULL`
		].join(', '),
		mysql: [
			'`choiceIndex` int NOT NULL DEFAULT 0',
			'`voterUserId` varchar(36) NULL',
			'`voterKeyHash` varchar(64) NULL',
			'`pollId` varchar(36) NOT NULL',
			'`optionId` varchar(36) NOT NULL'
		].join(', ')
	},
	indexes: [
		...baseEntityIndexes({
			createdByUserId: 'IDX_b4dec17ce4069e5a446af45c74',
			updatedByUserId: 'IDX_bec49b5fc4b1293f83d7df24f8',
			deletedByUserId: 'IDX_b5090968bc282109a3a4c6a90a',
			isActive: 'IDX_ed2da48b0d07ce32eb068c6d4e',
			isArchived: 'IDX_5b0592a6bfd8357da521af930f',
			tenantId: 'IDX_2c8c14cd3f0d9ddeeb315fd0e4',
			organizationId: 'IDX_4b8045f683be799a285fb21522'
		}),
		{ name: 'IDX_4eb1dba828c2eb1242c95ea658', columns: ['optionId'] },
		// One person once: an option at most once per voter, and one numbered choice per voter (a single answer is 0).
		{ name: 'IDX_poll_vote_user_option', columns: ['pollId', 'optionId', 'voterUserId'], unique: true },
		{ name: 'IDX_poll_vote_key_option', columns: ['pollId', 'optionId', 'voterKeyHash'], unique: true },
		{ name: 'IDX_poll_vote_user_choice', columns: ['pollId', 'voterUserId', 'choiceIndex'], unique: true },
		{ name: 'IDX_poll_vote_key_choice', columns: ['pollId', 'voterKeyHash', 'choiceIndex'], unique: true }
	],
	foreignKeys: [
		...baseEntityForeignKeys({
			createdByUserId: 'FK_b4dec17ce4069e5a446af45c740',
			updatedByUserId: 'FK_bec49b5fc4b1293f83d7df24f8a',
			deletedByUserId: 'FK_b5090968bc282109a3a4c6a90a9',
			tenantId: 'FK_2c8c14cd3f0d9ddeeb315fd0e4d',
			organizationId: 'FK_4b8045f683be799a285fb215226'
		}),
		{ name: 'FK_99f9db6d3dae2a0aebebbf8e10a', column: 'pollId', references: 'poll', onDelete: 'CASCADE' },
		{ name: 'FK_4eb1dba828c2eb1242c95ea6586', column: 'optionId', references: 'poll_option', onDelete: 'CASCADE' }
	]
};

/** In creation order: each table after the tables it references. */
const TABLES: readonly ICoreTableSpec[] = [POLL, POLL_OPTION, POLL_VOTE];

/**
 * Creates `poll`, `poll_option` and `poll_vote`: polls on any record whose type has a host access policy, their options
 * with their counts, and the voters' choices.
 *
 * Purely additive: three new, empty tables; no existing table, column or row is touched. Every statement is guarded
 * (`IF NOT EXISTS`, or a probe of the catalogue for the indexes and foreign keys), so running `up` again issues no DDL,
 * and an advisory lock serialises two processes booting together on PostgreSQL. `down` drops the three tables.
 */
export class CreatePollTables1791000064390 implements MigrationInterface {
	name = 'CreatePollTables1791000064390';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, LOCK_KEY);
		for (const table of TABLES) {
			await createCoreTableIfMissing(queryRunner, table);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, LOCK_KEY);
		for (const table of [...TABLES].reverse()) {
			await dropTableIfExists(queryRunner, table.name);
		}
	}
}
