// cspell:ignore dflt
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { tenantOrganizationBaseColumns } from './migration-helpers';
import { AddCrmColumnsToContactsAndDeals1791000051100 } from './migrations/1791000051100-AddCrmColumnsToContactsAndDeals';

const BASE = tenantOrganizationBaseColumns('sqlite');

/** The core tables as they are before the migration, cut to the columns it reads or indexes. */
const FIXTURE_TABLES = [
	'CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)',
	'CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)',
	`CREATE TABLE "organization_contact" (${BASE}, "name" varchar NOT NULL, "contactType" varchar NOT NULL DEFAULT ('CLIENT'), "acquiredChannel" varchar(64), "notes" varchar)`,
	`CREATE TABLE "contact" (${BASE}, "firstName" varchar, "lastName" varchar)`,
	`CREATE TABLE "pipeline" (${BASE}, "name" varchar NOT NULL)`,
	`CREATE TABLE "pipeline_stage" (${BASE}, "name" varchar NOT NULL, "index" integer NOT NULL, "pipelineId" varchar NOT NULL)`,
	`CREATE TABLE "deal" (${BASE}, "title" varchar NOT NULL, "probability" integer, "stageId" varchar NOT NULL)`,
	`CREATE TABLE "contact_buyer" (${BASE}, "companyCustomerId" varchar NOT NULL, "buyerCustomerId" varchar NOT NULL, "role" varchar(16) NOT NULL DEFAULT ('PURCHASER'))`
];

const SCOPE = `'acme', 'acme-west'`;

const FIXTURE_ROWS = [
	`INSERT INTO "tenant" VALUES ('acme')`,
	`INSERT INTO "organization" VALUES ('acme-west'), ('acme-east')`,
	`INSERT INTO "organization_contact" ("id", "tenantId", "organizationId", "name", "contactType", "notes") VALUES ('luz', ${SCOPE}, 'Luz', 'LEAD', 'Call back'), ('mill', ${SCOPE}, 'The Mill', 'CLIENT', NULL)`,
	`INSERT INTO "contact" ("id", "tenantId", "organizationId", "firstName") VALUES ('luz-details', ${SCOPE}, 'Luz')`,
	`INSERT INTO "pipeline" ("id", "tenantId", "organizationId", "name") VALUES ('sales', ${SCOPE}, 'Sales'), ('partners', ${SCOPE}, 'Partners')`,
	`INSERT INTO "pipeline_stage" ("id", "tenantId", "organizationId", "name", "index", "pipelineId") VALUES ('new', ${SCOPE}, 'New', 1, 'sales'), ('talk', ${SCOPE}, 'Talk', 1, 'partners')`,
	`INSERT INTO "contact_buyer" ("id", "tenantId", "organizationId", "companyCustomerId", "buyerCustomerId") VALUES ('luz-at-mill', ${SCOPE}, 'mill', 'luz')`
];

/** `[id, stage, 0–5 rating, deleted]` of the deals that exist before the migration. */
const DEALS: ReadonlyArray<readonly [string, string, number | null, boolean]> = [
	['deal-0', 'new', 0, false],
	['deal-3', 'new', 3, false],
	['deal-5', 'talk', 5, false],
	['deal-deleted', 'talk', 2, true],
	['deal-stage-gone', 'removed-stage', 1, false],
	['deal-too-high', 'new', 75, false],
	['deal-too-low', 'new', -1, false],
	['deal-unrated', 'new', null, false]
];

const NULLABLE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
	organization_contact: [
		'ownerUserId',
		'leadStageId',
		'qualifiedByUserId',
		'convertedByUserId',
		'convertedDealId',
		'territoryId',
		'campaignId',
		'jobTitle',
		'companyName',
		'leadScore',
		'leadTemperature',
		'qualification',
		'qualifiedAt',
		'convertedAt',
		'employeeBand',
		'annualRevenue',
		'annualRevenueCurrency',
		'socialLinks',
		'languageCode',
		'intake',
		'reference',
		'phoneKey',
		'websiteDomain',
		'nameKey'
	],
	contact: ['middleName', 'salutationId'],
	deal: [
		'ownerUserId',
		'dealTypeId',
		'sourceId',
		'campaignId',
		'territoryId',
		'sourceLeadId',
		'pipelineId',
		'lostAtStageId',
		'wonQuotationId',
		'amount',
		'currency',
		'probabilityPercent',
		'probabilitySetInStageId',
		'expectedCloseDate',
		'nextStepDueAt',
		'closedAt',
		'stageEnteredAt',
		'lastActivityAt',
		'amountFromLines',
		'nextStep',
		'description',
		'lostNote',
		'reference',
		'externalId'
	],
	pipeline_stage: ['color', 'probability', 'staleAfterDays', 'requiredFields'],
	contact_buyer: ['jobTitle', 'department', 'reportsToBuyerId', 'endedAt']
};

/** `table.column` and the default every existing row gets. */
const DEFAULTED_COLUMNS: Readonly<Record<string, string>> = {
	'deal.outcome': `'OPEN'`,
	'pipeline.kind': `'DEAL'`,
	'pipeline.isDefault': '0',
	'pipeline_stage.kind': `'OPEN'`,
	'contact_buyer.isPrimary': '0'
};

const INDEXES: Readonly<Record<string, readonly string[]>> = {
	organization_contact: [
		'IDX_organization_contact_domain_lookup',
		'IDX_organization_contact_org_acquired',
		'IDX_organization_contact_org_campaign',
		'IDX_organization_contact_org_converted',
		'IDX_organization_contact_org_name_key',
		'IDX_organization_contact_org_owner',
		'IDX_organization_contact_org_type_stage',
		'IDX_organization_contact_phone_lookup',
		'UQ_organization_contact_org_reference'
	],
	deal: [
		'IDX_deal_org_campaign',
		'IDX_deal_org_expected_close',
		'IDX_deal_org_owner',
		'IDX_deal_org_pipeline',
		'UQ_deal_org_external',
		'UQ_deal_org_reference'
	],
	pipeline: ['IDX_pipeline_org_kind_default'],
	contact_buyer: ['IDX_contact_buyer_company_primary']
};

const INDEX_COUNT = Object.values(INDEXES).flat().length;
const COLUMN_COUNT = Object.values(NULLABLE_COLUMNS).flat().length + Object.keys(DEFAULTED_COLUMNS).length;

interface ITableColumn {
	name: string;
	notnull: number;
	dflt_value: string | null;
}

describe('AddCrmColumnsToContactsAndDeals1791000051100 on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-crm-columns-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query('PRAGMA foreign_keys = ON');
		for (const statement of [...FIXTURE_TABLES, ...FIXTURE_ROWS]) {
			await dataSource.query(statement);
		}
		for (const [id, stageId, probability, deleted] of DEALS) {
			await dataSource.query(
				`INSERT INTO "deal" ("id", "tenantId", "organizationId", "title", "probability", "stageId", "updatedAt", "deletedAt") VALUES (?, ${SCOPE}, ?, ?, ?, '2026-01-05 10:00:00', ?)`,
				[id, `The ${id}`, probability, stageId, deleted ? '2026-02-01 00:00:00' : null]
			);
		}
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	const run = async (direction: 'up' | 'down', spy?: (queryRunner: QueryRunner) => void) => {
		const queryRunner = dataSource.createQueryRunner();
		try {
			spy?.(queryRunner);
			await new AddCrmColumnsToContactsAndDeals1791000051100()[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	};

	const columnsOf = async (table: string): Promise<ITableColumn[]> =>
		dataSource.query(`PRAGMA table_info("${table}")`);

	const indexNames = async (table: string): Promise<string[]> =>
		(
			await dataSource.query(
				`SELECT "name" FROM "sqlite_master" WHERE "type" = 'index' AND "tbl_name" = ? AND "sql" IS NOT NULL ORDER BY "name"`,
				[table]
			)
		).map((index: { name: string }) => index.name);

	it('adds each column as nullable without a default, or with the value today’s rows mean', async () => {
		const before = Object.fromEntries(
			await Promise.all(
				Object.keys(NULLABLE_COLUMNS)
					.concat('pipeline')
					.map(async (table): Promise<[string, string[]]> => [table, (await columnsOf(table)).map((it) => it.name)])
			)
		);

		await run('up');

		for (const [table, existing] of Object.entries(before)) {
			const added = (await columnsOf(table)).filter((it) => !existing.includes(it.name));
			const nullable = added.filter((it) => it.notnull === 0);
			const defaulted = added.filter((it) => it.notnull === 1);

			expect(nullable.map((it) => it.name).sort()).toEqual([...(NULLABLE_COLUMNS[table] ?? [])].sort());
			expect(nullable.filter((it) => it.dflt_value !== null)).toEqual([]);
			expect(Object.fromEntries(defaulted.map((it) => [`${table}.${it.name}`, it.dflt_value]))).toEqual(
				Object.fromEntries(Object.entries(DEFAULTED_COLUMNS).filter(([name]) => name.startsWith(`${table}.`)))
			);
		}
	});

	it('fills the outcome, the pipeline and the percentage of every deal, deleted ones included', async () => {
		await run('up');

		expect(
			await dataSource.query(
				`SELECT "id", "outcome", "pipelineId", "probabilityPercent", "probability" FROM "deal" ORDER BY "id"`
			)
		).toEqual([
			{ id: 'deal-0', outcome: 'OPEN', pipelineId: 'sales', probabilityPercent: 0, probability: 0 },
			{ id: 'deal-3', outcome: 'OPEN', pipelineId: 'sales', probabilityPercent: 60, probability: 3 },
			{ id: 'deal-5', outcome: 'OPEN', pipelineId: 'partners', probabilityPercent: 100, probability: 5 },
			{ id: 'deal-deleted', outcome: 'OPEN', pipelineId: 'partners', probabilityPercent: 40, probability: 2 },
			{ id: 'deal-stage-gone', outcome: 'OPEN', pipelineId: null, probabilityPercent: 20, probability: 1 },
			{ id: 'deal-too-high', outcome: 'OPEN', pipelineId: 'sales', probabilityPercent: 100, probability: 75 },
			{ id: 'deal-too-low', outcome: 'OPEN', pipelineId: 'sales', probabilityPercent: 0, probability: -1 },
			{ id: 'deal-unrated', outcome: 'OPEN', pipelineId: 'sales', probabilityPercent: null, probability: null }
		]);
	});

	it('keeps every row and every value there was', async () => {
		const read = async () => ({
			deals: await dataSource.query(`SELECT "id", "title", "stageId", "updatedAt" FROM "deal" ORDER BY "id"`),
			contacts: await dataSource.query(
				`SELECT "id", "name", "contactType", "notes" FROM "organization_contact" ORDER BY "id"`
			),
			details: await dataSource.query(`SELECT "id", "firstName" FROM "contact"`),
			stages: await dataSource.query(`SELECT "id", "name", "pipelineId" FROM "pipeline_stage" ORDER BY "id"`),
			buyers: await dataSource.query(`SELECT "id", "role", "companyCustomerId" FROM "contact_buyer"`)
		});
		const before = await read();
		expect(before.deals).toHaveLength(DEALS.length);

		await run('up');

		expect(await read()).toEqual(before);
	});

	it('creates the indexes of the lists and of the duplicate lookups', async () => {
		await run('up');

		for (const [table, names] of Object.entries(INDEXES)) {
			expect(await indexNames(table)).toEqual(expect.arrayContaining([...names]));
		}
	});

	it('takes a reference once per organization, and any number of records without one', async () => {
		await run('up');
		const refer = (id: string, reference: string) =>
			dataSource.query(`UPDATE "organization_contact" SET "reference" = ? WHERE "id" = ?`, [reference, id]);

		await refer('luz', 'LEAD-1');
		await expect(refer('mill', 'LEAD-1')).rejects.toThrow(/UNIQUE/);
		await expect(refer('mill', 'LEAD-2')).resolves.toBeDefined();

		const insertDeal = (id: string, organizationId: string, externalId: string | null) =>
			dataSource.query(
				`INSERT INTO "deal" ("id", "tenantId", "organizationId", "title", "stageId", "externalId") VALUES (?, 'acme', ?, 'Imported', 'new', ?)`,
				[id, organizationId, externalId]
			);
		await insertDeal('imported-1', 'acme-west', 'row-1');
		await expect(insertDeal('imported-2', 'acme-west', 'row-1')).rejects.toThrow(/UNIQUE/);
		await expect(insertDeal('imported-3', 'acme-east', 'row-1')).resolves.toBeDefined();
		await expect(insertDeal('imported-4', 'acme-west', null)).resolves.toBeDefined();
	});

	it('keeps a membership whose manager’s membership is removed', async () => {
		await run('up');
		await dataSource.query(
			`INSERT INTO "contact_buyer" ("id", "tenantId", "organizationId", "companyCustomerId", "buyerCustomerId", "reportsToBuyerId") VALUES ('sam-at-mill', ${SCOPE}, 'mill', 'sam', 'luz-at-mill')`
		);

		await dataSource.query(`DELETE FROM "contact_buyer" WHERE "id" = 'luz-at-mill'`);

		expect(await dataSource.query(`SELECT "id", "reportsToBuyerId" FROM "contact_buyer"`)).toEqual([
			{ id: 'sam-at-mill', reportsToBuyerId: null }
		]);
	});

	it('issues no DDL and rewrites no filled value the second time', async () => {
		await run('up');
		await dataSource.query(
			`UPDATE "deal" SET "outcome" = 'WON', "pipelineId" = 'partners', "probabilityPercent" = 35.5 WHERE "id" = 'deal-3'`
		);
		const before = {
			schema: await dataSource.query(`SELECT "name", "sql" FROM "sqlite_master" ORDER BY "name"`),
			deals: await dataSource.query(`SELECT * FROM "deal" ORDER BY "id"`)
		};
		const statements: string[] = [];

		await run('up', (queryRunner) => {
			const query = queryRunner.query.bind(queryRunner);
			jest.spyOn(queryRunner, 'query').mockImplementation(async (sql: string, parameters?: unknown[]) => {
				statements.push(sql);
				return query(sql, parameters);
			});
		});

		expect(statements.filter((sql) => /^\s*(CREATE|ALTER|DROP)/i.test(sql))).toEqual([]);
		expect({
			schema: await dataSource.query(`SELECT "name", "sql" FROM "sqlite_master" ORDER BY "name"`),
			deals: await dataSource.query(`SELECT * FROM "deal" ORDER BY "id"`)
		}).toEqual(before);
	});

	it('drops the indexes on down and keeps the additive columns, then runs up again', async () => {
		await run('up');
		await run('down');

		for (const [table, names] of Object.entries(INDEXES)) {
			expect((await indexNames(table)).filter((name) => names.includes(name))).toEqual([]);
		}
		expect((await columnsOf('deal')).map((it) => it.name)).toEqual(expect.arrayContaining(['outcome', 'amount']));

		await expect(run('up')).resolves.toBeUndefined();
		expect(await indexNames('deal')).toEqual(expect.arrayContaining([...INDEXES['deal']]));
	});
});

/**
 * A runner for a database this machine has no server for: it records each statement and finds the tables without any
 * of the new columns, indexes or keys. `notes` is still a `varchar`.
 */
function recordingRunner(type: string): { queryRunner: QueryRunner; statements: string[] } {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		isTransactionActive: false,
		hasTable: async () => true,
		query: async (sql: string) => {
			statements.push(sql);
			return /data_type IN/.test(sql) ? [{ present: 1 }] : [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

const ddlOf = (statements: readonly string[]) => statements.filter((sql) => /^(CREATE|ALTER|DROP)/.test(sql));

describe('AddCrmColumnsToContactsAndDeals1791000051100 on PostgreSQL and MySQL, by its statements', () => {
	it('takes the core lock first, then adds the columns and the keys on PostgreSQL', async () => {
		const { queryRunner, statements } = recordingRunner('postgres');

		await new AddCrmColumnsToContactsAndDeals1791000051100().up(queryRunner);

		expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
		expect(statements.filter((sql) => / ADD COLUMN /.test(sql))).toHaveLength(COLUMN_COUNT);
		expect(statements.filter((sql) => /^CREATE (UNIQUE )?INDEX /.test(sql))).toHaveLength(INDEX_COUNT);
		expect(statements).toEqual(
			expect.arrayContaining([
				`ALTER TABLE "deal" ADD COLUMN "outcome" character varying(8) NOT NULL DEFAULT 'OPEN'`,
				'ALTER TABLE "deal" ADD COLUMN "amount" numeric(20,6)',
				'ALTER TABLE "deal" ADD COLUMN "probabilityPercent" numeric(5,2)',
				'ALTER TABLE "deal" ADD COLUMN "expectedCloseDate" date',
				'ALTER TABLE "deal" ADD COLUMN "pipelineId" uuid',
				'ALTER TABLE "pipeline" ADD COLUMN "isDefault" boolean NOT NULL DEFAULT false',
				'ALTER TABLE "contact_buyer" ADD CONSTRAINT "FK_contact_buyer_reports_to" FOREIGN KEY ("reportsToBuyerId") REFERENCES "contact_buyer"("id") ON DELETE SET NULL ON UPDATE NO ACTION',
				'ALTER TABLE "organization_contact" ALTER COLUMN "notes" TYPE text',
				'CREATE UNIQUE INDEX "UQ_deal_org_reference" ON "deal" ("organizationId", "reference") WHERE "reference" IS NOT NULL',
				'CREATE UNIQUE INDEX "UQ_deal_org_external" ON "deal" ("organizationId", "externalId") WHERE "externalId" IS NOT NULL',
				'CREATE UNIQUE INDEX "UQ_organization_contact_org_reference" ON "organization_contact" ("organizationId", "reference") WHERE "reference" IS NOT NULL'
			])
		);
	});

	it('adds the columns and the keys on MySQL, where a unique index takes any number of empty values', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await new AddCrmColumnsToContactsAndDeals1791000051100().up(queryRunner);

		expect(statements.filter((sql) => / ADD COLUMN /.test(sql))).toHaveLength(COLUMN_COUNT);
		expect(statements.filter((sql) => /^CREATE (UNIQUE )?INDEX /.test(sql))).toHaveLength(INDEX_COUNT);
		expect(statements).toEqual(
			expect.arrayContaining([
				"ALTER TABLE `deal` ADD COLUMN `outcome` varchar(8) NOT NULL DEFAULT 'OPEN'",
				'ALTER TABLE `deal` ADD COLUMN `amount` decimal(20,6) NULL',
				'ALTER TABLE `deal` ADD COLUMN `amountFromLines` tinyint NULL',
				'ALTER TABLE `organization_contact` MODIFY COLUMN `notes` text NULL',
				'CREATE UNIQUE INDEX `UQ_deal_org_reference` ON `deal` (`organizationId`, `reference`)'
			])
		);
	});

	it.each([
		['postgres', '"', false],
		['mysql', '`', true]
	])(
		'fills the deals of today in one statement on %s, after the columns and before the indexes',
		async (type, q, keepsTime) => {
			const { queryRunner, statements } = recordingRunner(type);

			await new AddCrmColumnsToContactsAndDeals1791000051100().up(queryRunner);

			const fills = statements.filter((sql) => sql.startsWith('UPDATE '));
			expect(fills).toHaveLength(1);
			const [fill] = fills;
			expect(fill.replaceAll(q, '')).toBe(
				'UPDATE deal SET pipelineId = COALESCE(pipelineId, (SELECT pipeline_stage.pipelineId FROM pipeline_stage WHERE pipeline_stage.id = deal.stageId)), ' +
					'probabilityPercent = COALESCE(probabilityPercent, (CASE WHEN probability < 0 THEN 0 WHEN probability > 5 THEN 5 ELSE probability END) * 20)' +
					// MySQL moves `updatedAt` on every update that does not state it.
					(keepsTime ? ', updatedAt = updatedAt' : '') +
					' WHERE pipelineId IS NULL OR probabilityPercent IS NULL'
			);
			const position = statements.indexOf(fill);
			const lastColumn = statements.reduce((last, sql, index) => (/ ADD COLUMN /.test(sql) ? index : last), -1);
			const firstIndex = statements.findIndex((sql) => /^CREATE (UNIQUE )?INDEX /.test(sql));
			expect(position).toBeGreaterThan(lastColumn);
			expect(position).toBeLessThan(firstIndex);
		}
	);

	it.each([
		['postgres', 'ALTER TABLE "contact_buyer" DROP CONSTRAINT "FK_contact_buyer_reports_to"'],
		['mysql', 'ALTER TABLE `contact_buyer` DROP FOREIGN KEY `FK_contact_buyer_reports_to`']
	])('drops the indexes, then the foreign key, then the columns on down on %s', async (type, dropForeignKey) => {
		const statements: string[] = [];
		const queryRunner = {
			connection: { options: { type } },
			query: async (sql: string) => {
				statements.push(sql);
				return [{ present: 1 }];
			}
		} as unknown as QueryRunner;

		await new AddCrmColumnsToContactsAndDeals1791000051100().down(queryRunner);

		const ddl = ddlOf(statements);
		expect(ddl.slice(0, INDEX_COUNT).every((sql) => sql.startsWith('DROP INDEX '))).toBe(true);
		expect(ddl[INDEX_COUNT]).toBe(dropForeignKey);
		expect(ddl.slice(INDEX_COUNT + 1)).toHaveLength(COLUMN_COUNT);
		expect(ddl.slice(INDEX_COUNT + 1).every((sql) => / DROP COLUMN /.test(sql))).toBe(true);
	});

	it('refuses a database it was not written for before running anything', async () => {
		const { queryRunner, statements } = recordingRunner('mssql');

		await expect(new AddCrmColumnsToContactsAndDeals1791000051100().up(queryRunner)).rejects.toThrow(
			'Unsupported database'
		);
		expect(statements).toEqual([]);
	});
});
