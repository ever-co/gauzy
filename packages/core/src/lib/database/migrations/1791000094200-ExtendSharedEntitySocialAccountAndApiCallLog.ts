import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	addColumnIfMissing,
	createIndexIfMissing,
	hasColumn,
	hasIndex,
	lockMigrations,
	migrationDialect,
	MigrationColumnType,
	MigrationIndexSpec,
	quoteIdentifierFor
} from '../migration-helpers';

/** One column this migration adds: its name and its type on each dialect, nullable everywhere. */
interface IAddedColumn {
	readonly name: string;
	readonly type: MigrationColumnType;
}

/** One table this migration extends: the columns it adds and the indexes over them. */
interface IExtendedTable {
	readonly table: string;
	readonly columns: readonly IAddedColumn[];
	readonly indexes: readonly MigrationIndexSpec[];
}

const VARCHAR_64: MigrationColumnType = {
	postgres: 'character varying(64)',
	mysql: 'varchar(64) NULL',
	sqlite: 'varchar(64)'
};

const TIMESTAMP: MigrationColumnType = {
	postgres: 'TIMESTAMP',
	mysql: 'datetime NULL',
	sqlite: 'datetime'
};

const TEXT: MigrationColumnType = {
	postgres: 'text',
	mysql: 'text NULL',
	sqlite: 'text'
};

/**
 * The public link columns of `shared_entity`. A link created before keeps its `token` and gets no hash, so it opens by
 * its token as before; `tokenHash` is written only for links created while the access feature is on.
 */
export const SHARED_ENTITY_LINK_TABLE: IExtendedTable = {
	table: 'shared_entity',
	columns: [
		{ name: 'tokenHash', type: VARCHAR_64 },
		{
			name: 'tokenPrefix',
			type: { postgres: 'character varying(12)', mysql: 'varchar(12) NULL', sqlite: 'varchar(12)' }
		},
		{ name: 'tokenEncrypted', type: TEXT },
		{ name: 'expiresAt', type: TIMESTAMP },
		{ name: 'revokedAt', type: TIMESTAMP },
		{
			name: 'viewCount',
			type: { postgres: 'integer DEFAULT 0', mysql: 'int NULL DEFAULT 0', sqlite: 'integer DEFAULT (0)' }
		},
		{ name: 'lastViewedAt', type: TIMESTAMP },
		{
			name: 'requireCode',
			type: { postgres: 'boolean DEFAULT false', mysql: 'tinyint NULL DEFAULT 0', sqlite: 'boolean DEFAULT (0)' }
		},
		{ name: 'recipientEmailHash', type: VARCHAR_64 }
	],
	// null-exempt: shared_entity.tokenHash, every link created before has none and opens by its token.
	indexes: [{ name: 'IDX_shared_entity_token_hash', columns: ['tokenHash'], unique: true }]
};

/** The identity a tenant's own provider gives a user, beside the social provider identities kept today. */
export const SOCIAL_ACCOUNT_IDENTITY_TABLE: IExtendedTable = {
	table: 'social_account',
	columns: [
		{ name: 'identityProviderId', type: { postgres: 'uuid', mysql: 'varchar(36) NULL', sqlite: 'varchar' } },
		{
			name: 'email',
			type: { postgres: 'character varying(255)', mysql: 'varchar(255) NULL', sqlite: 'varchar(255)' }
		},
		{ name: 'groups', type: TEXT },
		{ name: 'lastSignInAt', type: TIMESTAMP }
	],
	// null-exempt: social_account.identityProviderId, a social provider identity has no tenant provider.
	indexes: [
		{
			name: 'IDX_social_account_identity_provider_account',
			columns: ['identityProviderId', 'providerAccountId'],
			unique: true
		}
	]
};

/** The request log per credential. Every row written before logged its bodies, which `bodiesLogged` reads as true. */
export const API_CALL_LOG_CREDENTIAL_TABLE: IExtendedTable = {
	table: 'api_call_log',
	columns: [
		{ name: 'credentialRef', type: VARCHAR_64 },
		{
			name: 'bodiesLogged',
			type: { postgres: 'boolean DEFAULT true', mysql: 'tinyint NULL DEFAULT 1', sqlite: 'boolean DEFAULT (1)' }
		}
	],
	indexes: []
};

const EXTENDED_TABLES: readonly IExtendedTable[] = [
	SHARED_ENTITY_LINK_TABLE,
	SOCIAL_ACCOUNT_IDENTITY_TABLE,
	API_CALL_LOG_CREDENTIAL_TABLE
];

/** The PostgreSQL lock shared by the core migrations written on the migration helpers. */
const LOCK_KEY = 'gauzy-core:migrations';

/**
 * Adds nullable columns to three core tables, for the access feature:
 *
 * - `shared_entity`: a hashed token beside the kept token, its prefix, a sealed copy of the token, expiry, revocation,
 *   view count and last view, whether the link asks for an emailed code and the hash of its recipient;
 * - `social_account`: the tenant identity provider an identity came from, its email, groups and last sign-in;
 * - `api_call_log`: the credential a request was made with, and whether its bodies were logged.
 *
 * Purely additive: no existing column, index or row is changed. A link created before keeps its token and gets no hash.
 * Each column and index is looked for first, so running `up` again issues no DDL and completes a run MySQL stopped half
 * way. `down` drops the two indexes and the fifteen columns, and nothing else.
 */
export class ExtendSharedEntitySocialAccountAndApiCallLog1791000094200 implements MigrationInterface {
	name = 'ExtendSharedEntitySocialAccountAndApiCallLog1791000094200';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		for (const spec of EXTENDED_TABLES) {
			await extendTable(queryRunner, spec);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		for (const spec of EXTENDED_TABLES) {
			await revertTable(queryRunner, spec);
		}
	}
}

/** Adds each missing column, then each missing index. A table that is not there is left alone. */
async function extendTable(queryRunner: QueryRunner, spec: IExtendedTable): Promise<void> {
	const exists = await queryRunner.hasTable(spec.table);
	if (!exists) {
		return;
	}
	for (const column of spec.columns) {
		await addColumnIfMissing(queryRunner, spec.table, column.name, column.type);
	}
	for (const index of spec.indexes) {
		await createIndexIfMissing(queryRunner, spec.table, index);
	}
}

/** Drops the indexes first, as SQLite refuses to drop an indexed column, then the columns that are there. */
async function revertTable(queryRunner: QueryRunner, spec: IExtendedTable): Promise<void> {
	const exists = await queryRunner.hasTable(spec.table);
	if (!exists) {
		return;
	}
	for (const index of spec.indexes) {
		await dropIndexIfPresent(queryRunner, spec.table, index.name);
	}
	for (const column of spec.columns) {
		await dropColumnIfPresent(queryRunner, spec.table, column.name);
	}
}

async function dropIndexIfPresent(queryRunner: QueryRunner, table: string, name: string): Promise<void> {
	const present = await hasIndex(queryRunner, table, name);
	if (!present) {
		return;
	}
	const dialect = migrationDialect(queryRunner);
	const indexName = quoteIdentifierFor(dialect, name);
	if (dialect === 'mysql') {
		await queryRunner.query(`DROP INDEX ${indexName} ON ${quoteIdentifierFor(dialect, table)}`);
		return;
	}
	await queryRunner.query(`DROP INDEX ${indexName}`);
}

async function dropColumnIfPresent(queryRunner: QueryRunner, table: string, column: string): Promise<void> {
	const present = await hasColumn(queryRunner, table, column);
	if (!present) {
		return;
	}
	const dialect = migrationDialect(queryRunner);
	const tableName = quoteIdentifierFor(dialect, table);
	const columnName = quoteIdentifierFor(dialect, column);
	await queryRunner.query(`ALTER TABLE ${tableName} DROP COLUMN ${columnName}`);
}
