// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../core/entities/internal';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NotFoundException } from '@nestjs/common';
import { DataSource, IsNull, QueryRunner, Table } from 'typeorm';
import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { coreEntities } from '../core/entities';
import { ApiCallLog, OrganizationVendor, SharedEntity, SocialAccount } from '../core/entities/internal';
import { ManagedEmployeeService } from '../employee/managed-employee.service';
import { MikroOrmSharedEntityRepository } from '../shared-entity/repository/mikro-orm-shared-entity.repository';
import { TypeOrmSharedEntityRepository } from '../shared-entity/repository/type-orm-shared-entity.repository';
import { hashedLinkToken } from '../shared-entity/shared-entity.links';
import { SharedEntityService } from '../shared-entity/shared-entity.service';
import {
	API_CALL_LOG_CREDENTIAL_TABLE,
	ExtendSharedEntitySocialAccountAndApiCallLog1791000094200,
	SHARED_ENTITY_LINK_TABLE,
	SOCIAL_ACCOUNT_IDENTITY_TABLE
} from './migrations/1791000094200-ExtendSharedEntitySocialAccountAndApiCallLog';

const TIMEOUT = 5 * 60 * 1000;

const TENANT = '94200000-0000-4000-8000-00000000000a';
const ORGANIZATION = '94200000-0000-4000-8000-0000000000a1';
const AUTHOR = '94200000-0000-4000-8000-0000000000b1';
const MANAGER = '94200000-0000-4000-8000-0000000000b2';
const MEMBER = '94200000-0000-4000-8000-0000000000b3';
const LINK = '94200000-0000-4000-8000-0000000000c1';
const VENDOR_LINK = '94200000-0000-4000-8000-0000000000c2';
const HASHED_LINK = '94200000-0000-4000-8000-0000000000c3';
const VENDOR = '94200000-0000-4000-8000-0000000000d1';
const VENDOR_LEGACY_TOKEN = 'fedcba9876543210fedcba9876543210';

/** A token as every link created before this migration carries it: 32 hex characters, stored in clear. */
const LEGACY_TOKEN = '0123456789abcdef0123456789abcdef';

/** The columns of the base entity, as the SQLite migrations of the platform write them. */
const BASE_COLUMNS = `"deletedAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "createdByUserId" varchar, "updatedByUserId" varchar, "deletedByUserId" varchar, "id" varchar PRIMARY KEY NOT NULL, "isActive" boolean DEFAULT (1), "isArchived" boolean DEFAULT (0), "archivedAt" datetime, "tenantId" varchar`;

/** The three tables as they stand before this migration, on SQLite. */
const LEGACY_TABLES: readonly string[] = [
	`CREATE TABLE "shared_entity" (${BASE_COLUMNS}, "organizationId" varchar, "entity" varchar NOT NULL, "entityId" varchar NOT NULL, "token" varchar NOT NULL, "shareRules" text NOT NULL, "sharedOptions" text)`,
	`CREATE UNIQUE INDEX "IDX_efb101ff13d467e233a66f48e8" ON "shared_entity" ("token")`,
	`CREATE TABLE "social_account" (${BASE_COLUMNS}, "provider" varchar NOT NULL, "providerAccountId" varchar NOT NULL, "userId" varchar NOT NULL)`,
	`CREATE TABLE "api_call_log" (${BASE_COLUMNS}, "organizationId" varchar, "correlationId" varchar NOT NULL, "url" varchar NOT NULL, "method" varchar NOT NULL, "requestHeaders" text NOT NULL, "requestBody" text NOT NULL, "responseBody" text NOT NULL, "statusCode" integer NOT NULL, "requestTime" datetime NOT NULL, "responseTime" datetime NOT NULL, "ipAddress" varchar, "protocol" varchar, "userAgent" varchar, "origin" varchar, "userId" varchar)`
];

const ADDED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
	shared_entity: SHARED_ENTITY_LINK_TABLE.columns.map((column) => column.name),
	social_account: SOCIAL_ACCOUNT_IDENTITY_TABLE.columns.map((column) => column.name),
	api_call_log: API_CALL_LOG_CREDENTIAL_TABLE.columns.map((column) => column.name)
};

/** What a DDL statement starts with. */
const DDL = /^\s*(CREATE|ALTER|DROP)\b/i;

/**
 * `1791000094200-ExtendSharedEntitySocialAccountAndApiCallLog` run for real on SQLite (up, up again, down, up), and
 * against recording PostgreSQL and MySQL runners for the statements each of them gets.
 */
describe('shared_entity, social_account and api_call_log extension on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(
			os.tmpdir(),
			`gauzy-extend-shared-entity-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
		);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		for (const statement of LEGACY_TABLES) {
			await dataSource.query(statement);
		}
		await insertLegacyRows();
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	/** One row per table, written before the migration. */
	const insertLegacyRows = async () => {
		await dataSource.query(
			`INSERT INTO "shared_entity" ("id", "tenantId", "organizationId", "createdByUserId", "entity", "entityId", "token", "shareRules") VALUES (?, ?, ?, ?, 'Invoice', 'invoice-1', ?, '{"fields":["invoiceNumber"]}')`,
			[LINK, TENANT, ORGANIZATION, AUTHOR, LEGACY_TOKEN]
		);
		await dataSource.query(
			`INSERT INTO "social_account" ("id", "tenantId", "provider", "providerAccountId", "userId") VALUES ('social-1', ?, 'google', 'marie-google', ?)`,
			[TENANT, AUTHOR]
		);
		await dataSource.query(
			`INSERT INTO "api_call_log" ("id", "tenantId", "correlationId", "url", "method", "requestHeaders", "requestBody", "responseBody", "statusCode", "requestTime", "responseTime") VALUES ('call-1', ?, 'correlation-1', '/api/invoices', 'GET', '{}', '{}', '{}', 200, '2026-11-29 09:00:00', '2026-11-29 09:00:01')`,
			[TENANT]
		);
	};

	/** Runs one direction of the migration and answers the statements it sent. */
	const run = async (direction: 'up' | 'down'): Promise<string[]> => {
		const queryRunner = dataSource.createQueryRunner();
		const statements: string[] = [];
		const query = queryRunner.query.bind(queryRunner);
		queryRunner.query = (async (sql: string, parameters?: unknown[]) => {
			statements.push(sql);
			return query(sql, parameters);
		}) as QueryRunner['query'];
		try {
			await new ExtendSharedEntitySocialAccountAndApiCallLog1791000094200()[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
		return statements;
	};

	const columnsOf = async (table: string) => {
		const rows: Array<{ name: string; notnull: number; dflt_value: string | null; type: string }> =
			await dataSource.query(`PRAGMA table_info(${table})`);
		return rows;
	};

	const columnNamesOf = async (table: string): Promise<string[]> => {
		const rows = await columnsOf(table);
		return rows.map((row) => row.name);
	};

	const uniqueIndexesOf = async (table: string): Promise<string[]> => {
		const rows: Array<{ name: string; unique: number }> = await dataSource.query(`PRAGMA index_list(${table})`);
		return rows.filter((row) => row.unique === 1).map((row) => row.name);
	};

	const legacyLink = async () => {
		const [row] = await dataSource.query(`SELECT * FROM "shared_entity" WHERE "id" = ?`, [LINK]);
		return row;
	};

	it('adds every column nullable, with the defaults the plan states, and the two unique indexes', async () => {
		await run('up');

		for (const [table, added] of Object.entries(ADDED_COLUMNS)) {
			const columns = await columnsOf(table);
			for (const name of added) {
				const column = columns.find((it) => it.name === name);
				expect({ table, name, present: Boolean(column), notnull: column?.notnull }).toEqual({
					table,
					name,
					present: true,
					notnull: 0
				});
			}
		}
		const linkColumns = await columnsOf('shared_entity');
		expect(linkColumns.find((it) => it.name === 'viewCount')?.dflt_value).toBe('0');
		expect(linkColumns.find((it) => it.name === 'requireCode')?.dflt_value).toBe('0');
		const logColumns = await columnsOf('api_call_log');
		expect(logColumns.find((it) => it.name === 'bodiesLogged')?.dflt_value).toBe('1');
		expect(await uniqueIndexesOf('shared_entity')).toEqual(
			expect.arrayContaining(['IDX_shared_entity_token_hash', 'IDX_efb101ff13d467e233a66f48e8'])
		);
		expect(await uniqueIndexesOf('social_account')).toContain('IDX_social_account_identity_provider_account');
	});

	it('changes no existing row: the link created before keeps its token and gets no hash', async () => {
		const before = await legacyLink();

		await run('up');

		const after = await legacyLink();
		for (const [name, value] of Object.entries(before)) {
			expect({ name, value: after[name] }).toEqual({ name, value });
		}
		expect(after.token).toBe(LEGACY_TOKEN);
		expect(after.tokenHash).toBeNull();
		expect(after.tokenPrefix).toBeNull();
		expect(after.tokenEncrypted).toBeNull();
		expect(after.expiresAt).toBeNull();
		expect(after.revokedAt).toBeNull();
		expect(after.lastViewedAt).toBeNull();
		expect(after.recipientEmailHash).toBeNull();
		const [account] = await dataSource.query(`SELECT * FROM "social_account"`);
		expect(account).toEqual(
			expect.objectContaining({ providerAccountId: 'marie-google', identityProviderId: null, email: null })
		);
		const [call] = await dataSource.query(`SELECT "credentialRef", "bodiesLogged" FROM "api_call_log"`);
		expect(call).toEqual({ credentialRef: null, bodiesLogged: 1 });
	});

	it('still resolves the link created before by its token, and shows it to its author and managers only', async () => {
		await run('up');

		const [found] = await dataSource.query(
			`SELECT * FROM "shared_entity" WHERE "token" = ? AND "tokenHash" IS NULL`,
			[LEGACY_TOKEN]
		);
		expect(found?.id).toBe(LINK);

		const service = Object.create(SharedEntityService.prototype) as SharedEntityService;
		const share = found as SharedEntity;
		signedInAs(AUTHOR);
		expect(service.withTokenForManager(share).token).toBe(LEGACY_TOKEN);
		signedInAs(MANAGER, [PermissionsEnum.ALL_ORG_EDIT]);
		expect(service.withTokenForManager(share).token).toBe(LEGACY_TOKEN);
		signedInAs(MEMBER);
		expect(service.withTokenForManager(share)).not.toHaveProperty('token');
	});

	it('changes nothing when up runs a second time', async () => {
		const first = await run('up');
		const rowAfterFirst = await legacyLink();

		const second = await run('up');

		expect(first.filter((sql) => DDL.test(sql)).length).toBeGreaterThan(0);
		expect(second.filter((sql) => DDL.test(sql))).toEqual([]);
		expect(await legacyLink()).toEqual(rowAfterFirst);
	});

	it('keeps one link per token hash while any number of links have none', async () => {
		await run('up');
		const insertLink = (id: string, token: string, tokenHash: string | null) =>
			dataSource.query(
				`INSERT INTO "shared_entity" ("id", "tenantId", "entity", "entityId", "token", "shareRules", "tokenHash") VALUES (?, ?, 'Invoice', 'invoice-2', ?, '{"fields":[]}', ?)`,
				[id, TENANT, token, tokenHash]
			);

		await insertLink('link-2', 'legacy-token-2', null);
		await insertLink('link-3', 'gzl_hashed-token-3', 'a'.repeat(64));

		await expect(insertLink('link-4', 'gzl_hashed-token-4', 'a'.repeat(64))).rejects.toThrow(/UNIQUE/);
		const count = await dataSource.query(`SELECT COUNT(*) AS "count" FROM "shared_entity"`);
		expect(Number(count[0].count)).toBe(3);
	});

	it('keeps one identity per tenant provider and account, and any number of social identities', async () => {
		await run('up');
		const insertAccount = (id: string, identityProviderId: string | null) =>
			dataSource.query(
				`INSERT INTO "social_account" ("id", "tenantId", "provider", "providerAccountId", "userId", "identityProviderId") VALUES (?, ?, 'google', 'marie-google', ?, ?)`,
				[id, TENANT, AUTHOR, identityProviderId]
			);

		await insertAccount('social-2', null);
		await insertAccount('social-3', 'provider-acme');

		await expect(insertAccount('social-4', 'provider-acme')).rejects.toThrow(/UNIQUE/);
	});

	it('drops only what it added on down, and adds it again on the next up', async () => {
		const legacyColumns: Record<string, string[]> = {};
		for (const table of Object.keys(ADDED_COLUMNS)) {
			legacyColumns[table] = await columnNamesOf(table);
		}
		const legacyLinkIndexes = await uniqueIndexesOf('shared_entity');
		const legacyAccountIndexes = await uniqueIndexesOf('social_account');
		const before = await legacyLink();
		await run('up');

		await run('down');

		for (const table of Object.keys(ADDED_COLUMNS)) {
			expect(await columnNamesOf(table)).toEqual(legacyColumns[table]);
		}
		expect(await uniqueIndexesOf('shared_entity')).toEqual(legacyLinkIndexes);
		expect(await uniqueIndexesOf('social_account')).toEqual(legacyAccountIndexes);
		expect(legacyLinkIndexes).toContain('IDX_efb101ff13d467e233a66f48e8');
		expect(await legacyLink()).toEqual(before);

		await run('up');
		const linkColumns = await columnNamesOf('shared_entity');
		expect(linkColumns).toEqual([...legacyColumns['shared_entity'], ...ADDED_COLUMNS['shared_entity']]);
	});
});

describe('the entities of the three extended tables', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeAll(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-extend-shared-entity-map-${process.pid}-${Date.now()}.sqlite3`);
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: dbPath,
			entities: coreEntities,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		for (const statement of LEGACY_TABLES) {
			await dataSource.query(statement);
		}
		const queryRunner = dataSource.createQueryRunner();
		try {
			await new ExtendSharedEntitySocialAccountAndApiCallLog1791000094200().up(queryRunner);
		} finally {
			await queryRunner.release();
		}
	}, TIMEOUT);

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	it.each([
		[SharedEntity, 'shared_entity'],
		[SocialAccount, 'social_account'],
		[ApiCallLog, 'api_call_log']
	] as const)(
		'%p maps exactly the columns of %s after the migration, the new ones nullable',
		async (entity, table) => {
			const metadata = dataSource.getMetadata(entity);
			const rows: Array<{ name: string }> = await dataSource.query(`PRAGMA table_info(${table})`);

			const mapped = metadata.columns.map((column) => column.databaseName).sort();
			const created = rows.map((row) => row.name).sort();
			expect(metadata.tableName).toBe(table);
			expect(mapped).toEqual(created);
			for (const name of ADDED_COLUMNS[table]) {
				expect({ name, nullable: metadata.findColumnWithDatabaseName(name)?.isNullable }).toEqual({
					name,
					nullable: true
				});
			}
		}
	);

	it('names the unique indexes as the migration creates them', () => {
		const indexesOf = (entity: typeof SharedEntity | typeof SocialAccount) =>
			dataSource.getMetadata(entity).indices.map((index) => ({
				name: index.name,
				unique: index.isUnique,
				columns: index.columns.map((column) => column.databaseName)
			}));

		expect(indexesOf(SharedEntity)).toContainEqual({
			name: 'IDX_shared_entity_token_hash',
			unique: true,
			columns: ['tokenHash']
		});
		expect(indexesOf(SocialAccount)).toContainEqual({
			name: 'IDX_social_account_identity_provider_account',
			unique: true,
			columns: ['identityProviderId', 'providerAccountId']
		});
	});

	it('reads a link created before by its token with no hash', async () => {
		const repository = dataSource.getRepository(SharedEntity);
		await dataSource.query(
			`INSERT INTO "shared_entity" ("id", "tenantId", "entity", "entityId", "token", "shareRules") VALUES (?, ?, 'Invoice', 'invoice-1', ?, '{"fields":[]}')`,
			[LINK, TENANT, LEGACY_TOKEN]
		);

		const legacy = await repository.findOne({ where: { token: LEGACY_TOKEN, tokenHash: IsNull() } });

		expect(legacy?.id).toBe(LINK);
		expect(legacy?.tokenHash).toBeNull();
		expect(legacy?.expiresAt).toBeNull();
		expect(legacy?.revokedAt).toBeNull();
	});

	it('opens through the real repository a link created before by its token, and a hashed link by its token only', async () => {
		const vendorMetadata = dataSource.getMetadata(OrganizationVendor);
		const queryRunner = dataSource.createQueryRunner();
		try {
			await queryRunner.createTable(Table.create(vendorMetadata, dataSource.driver), true);
		} finally {
			await queryRunner.release();
		}
		await dataSource.query(
			`INSERT INTO "${vendorMetadata.tableName}" ("id", "tenantId", "organizationId", "name") VALUES (?, ?, ?, 'Acme Supplies')`,
			[VENDOR, TENANT, ORGANIZATION]
		);
		const hashed = hashedLinkToken();
		const insertVendorLink = (id: string, token: string, tokenHash: string | null, tokenPrefix: string | null) =>
			dataSource.query(
				`INSERT INTO "shared_entity" ("id", "tenantId", "organizationId", "entity", "entityId", "token", "tokenHash", "tokenPrefix", "shareRules") VALUES (?, ?, ?, 'OrganizationVendor', ?, ?, ?, ?, '{"fields":["name"]}')`,
				[id, TENANT, ORGANIZATION, VENDOR, token, tokenHash, tokenPrefix]
			);
		await insertVendorLink(VENDOR_LINK, VENDOR_LEGACY_TOKEN, null, null);
		await insertVendorLink(HASHED_LINK, hashed.token, hashed.tokenHash, hashed.tokenPrefix);
		const service = new SharedEntityService(
			dataSource,
			new TypeOrmSharedEntityRepository(dataSource.getRepository(SharedEntity)),
			{} as unknown as MikroOrmSharedEntityRepository,
			{} as unknown as ManagedEmployeeService
		);

		expect(await service.getSharedEntityByToken(VENDOR_LEGACY_TOKEN)).toEqual({ name: 'Acme Supplies' });
		expect(await service.getSharedEntityByToken(hashed.token)).toEqual({ name: 'Acme Supplies' });
		await expect(service.getSharedEntityByToken(hashed.tokenHash)).rejects.toBeInstanceOf(NotFoundException);
		await expect(service.getSharedEntityByToken(hashed.tokenPrefix)).rejects.toBeInstanceOf(NotFoundException);
		const counted = await dataSource.query(
			`SELECT "id", "viewCount" FROM "shared_entity" WHERE "id" IN (?, ?) ORDER BY "id"`,
			[VENDOR_LINK, HASHED_LINK]
		);
		expect(counted).toEqual([
			{ id: VENDOR_LINK, viewCount: 1 },
			{ id: HASHED_LINK, viewCount: 1 }
		]);
	});
});

describe('shared_entity, social_account and api_call_log extension on PostgreSQL and MySQL', () => {
	/** A runner that records each statement; `present` answers every table, column and index probe "there". */
	const recordingRunner = (type: 'postgres' | 'mysql', present: boolean) => {
		const statements: string[] = [];
		const queryRunner = {
			connection: { options: { type } },
			isTransactionActive: true,
			hasTable: async () => true,
			query: async (sql: string) => {
				statements.push(sql.replace(/\s+/g, ' ').trim());
				const isProbe = sql.startsWith('SELECT 1');
				if (present && isProbe) {
					return [{ found: 1 }];
				}
				return [];
			}
		} as unknown as QueryRunner;
		return { statements, queryRunner };
	};

	it('adds the columns and the unique indexes on PostgreSQL, under the core migration lock', async () => {
		const { statements, queryRunner } = recordingRunner('postgres', false);

		await new ExtendSharedEntitySocialAccountAndApiCallLog1791000094200().up(queryRunner);

		expect(statements[0]).toContain('pg_advisory_xact_lock');
		expect(statements).toEqual(
			expect.arrayContaining([
				'ALTER TABLE "shared_entity" ADD COLUMN "tokenHash" character varying(64)',
				'ALTER TABLE "shared_entity" ADD COLUMN "expiresAt" TIMESTAMP',
				'ALTER TABLE "shared_entity" ADD COLUMN "viewCount" integer DEFAULT 0',
				'ALTER TABLE "shared_entity" ADD COLUMN "requireCode" boolean DEFAULT false',
				'CREATE UNIQUE INDEX "IDX_shared_entity_token_hash" ON "shared_entity" ("tokenHash")',
				'ALTER TABLE "social_account" ADD COLUMN "identityProviderId" uuid',
				'CREATE UNIQUE INDEX "IDX_social_account_identity_provider_account" ON "social_account" ("identityProviderId", "providerAccountId")',
				'ALTER TABLE "api_call_log" ADD COLUMN "bodiesLogged" boolean DEFAULT true'
			])
		);
		const notNull = statements.filter((sql) => sql.includes('NOT NULL'));
		expect(notNull).toEqual([]);
	});

	it('adds the columns and the unique indexes on MySQL, every column nullable', async () => {
		const { statements, queryRunner } = recordingRunner('mysql', false);

		await new ExtendSharedEntitySocialAccountAndApiCallLog1791000094200().up(queryRunner);

		expect(statements).toEqual(
			expect.arrayContaining([
				'ALTER TABLE `shared_entity` ADD COLUMN `tokenHash` varchar(64) NULL',
				'ALTER TABLE `shared_entity` ADD COLUMN `viewCount` int NULL DEFAULT 0',
				'ALTER TABLE `shared_entity` ADD COLUMN `requireCode` tinyint NULL DEFAULT 0',
				'CREATE UNIQUE INDEX `IDX_shared_entity_token_hash` ON `shared_entity` (`tokenHash`)',
				'ALTER TABLE `social_account` ADD COLUMN `groups` text NULL',
				'CREATE UNIQUE INDEX `IDX_social_account_identity_provider_account` ON `social_account` (`identityProviderId`, `providerAccountId`)',
				'ALTER TABLE `api_call_log` ADD COLUMN `credentialRef` varchar(64) NULL',
				'ALTER TABLE `api_call_log` ADD COLUMN `bodiesLogged` tinyint NULL DEFAULT 1'
			])
		);
		const added = statements.filter((sql) => sql.includes('ADD COLUMN'));
		expect(added).toHaveLength(15);
		for (const statement of added) {
			expect(statement).toContain(' NULL');
		}
	});

	it.each(['postgres', 'mysql'] as const)('sends no DDL on %s when every column and index is there', async (type) => {
		const { statements, queryRunner } = recordingRunner(type, true);

		await new ExtendSharedEntitySocialAccountAndApiCallLog1791000094200().up(queryRunner);

		expect(statements.filter((sql) => DDL.test(sql))).toEqual([]);
	});

	it('drops the two indexes, then the fifteen columns, on down', async () => {
		const postgres = recordingRunner('postgres', true);
		await new ExtendSharedEntitySocialAccountAndApiCallLog1791000094200().down(postgres.queryRunner);
		const postgresDdl = postgres.statements.filter((sql) => DDL.test(sql));
		expect(postgresDdl[0]).toBe('DROP INDEX "IDX_shared_entity_token_hash"');
		expect(postgresDdl).toContain('ALTER TABLE "shared_entity" DROP COLUMN "tokenHash"');
		expect(postgresDdl.filter((sql) => sql.includes('DROP COLUMN'))).toHaveLength(15);

		const mysql = recordingRunner('mysql', true);
		await new ExtendSharedEntitySocialAccountAndApiCallLog1791000094200().down(mysql.queryRunner);
		const mysqlDdl = mysql.statements.filter((sql) => DDL.test(sql));
		expect(mysqlDdl).toContain('DROP INDEX `IDX_social_account_identity_provider_account` ON `social_account`');
		expect(mysqlDdl.filter((sql) => sql.includes('DROP COLUMN'))).toHaveLength(15);
		const touchesOtherColumns = mysqlDdl.some((sql) => sql.includes('`token`') || sql.includes('`provider`'));
		expect(touchesOtherColumns).toBe(false);
	});
});

function signedInAs(userId: string, permissions: PermissionsEnum[] = []) {
	jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(userId);
	jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) => permissions.includes(permission));
}
