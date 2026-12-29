import { DataSource, QueryRunner } from 'typeorm';
import { tenantOrganizationBaseColumns } from './migration-helpers';
import { AddStockLevelProjection1791000085910 } from './migrations/1791000085910-AddStockLevelProjection';

const BASE = tenantOrganizationBaseColumns('sqlite');

/** The stock levels as they are before the migration, cut to the columns this spec reads. */
const FIXTURE = [
	`CREATE TABLE "warehouse_product_variant" (${BASE}, "quantity" numeric DEFAULT (0), "incomingQuantity" numeric DEFAULT (0), "variantId" varchar)`,
	`INSERT INTO "warehouse_product_variant" ("id", "quantity", "incomingQuantity", "variantId") VALUES ('beans-at-central', 12.5, 40, 'beans'), ('tea-at-central', NULL, NULL, 'tea')`
];

const ADDED = ['inTransitQuantity', 'requestedQuantity', 'plannedQuantity'];

describe('AddStockLevelProjection1791000085910', () => {
	let dataSource: DataSource;

	beforeEach(async () => {
		dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', synchronize: false });
		await dataSource.initialize();
		for (const statement of FIXTURE) {
			await dataSource.query(statement);
		}
	});

	afterEach(() => dataSource.destroy());

	const run = async (direction: 'up' | 'down') => {
		const queryRunner = dataSource.createQueryRunner();
		const statements = jest.spyOn(queryRunner, 'query');
		await new AddStockLevelProjection1791000085910()[direction](queryRunner);
		const ddl = statements.mock.calls.map(([sql]) => sql).filter((sql) => /^\s*(CREATE|ALTER|DROP)/i.test(sql));
		// SQLite has one query runner: the next run must not read this one's statements.
		statements.mockRestore();
		return ddl;
	};

	it('starts every existing level at zero, and keeps the figures it has', async () => {
		await run('up');

		expect(
			await dataSource.query(
				`SELECT "id", "quantity", "incomingQuantity", "inTransitQuantity", "requestedQuantity", "plannedQuantity" FROM "warehouse_product_variant" ORDER BY "id"`
			)
		).toEqual([
			{
				id: 'beans-at-central',
				quantity: 12.5,
				incomingQuantity: 40,
				inTransitQuantity: 0,
				requestedQuantity: 0,
				plannedQuantity: 0
			},
			{
				id: 'tea-at-central',
				quantity: null,
				incomingQuantity: null,
				inTransitQuantity: 0,
				requestedQuantity: 0,
				plannedQuantity: 0
			}
		]);
	});

	it('starts a level written without the new figures at zero', async () => {
		await run('up');
		await dataSource.query(`INSERT INTO "warehouse_product_variant" ("id", "variantId") VALUES ('mug', 'mug')`);

		expect(
			await dataSource.query(
				`SELECT "inTransitQuantity", "requestedQuantity", "plannedQuantity" FROM "warehouse_product_variant" WHERE "id" = 'mug'`
			)
		).toEqual([{ inTransitQuantity: 0, requestedQuantity: 0, plannedQuantity: 0 }]);
	});

	it('changes nothing the second time, and keeps the columns on down', async () => {
		expect(await run('up')).toHaveLength(3);
		expect(await run('up')).toEqual([]);
		expect(await run('down')).toEqual([]);

		const columns: Array<{ name: string }> = await dataSource.query(
			`PRAGMA table_info("warehouse_product_variant")`
		);
		expect(columns.map(({ name }) => name)).toEqual(expect.arrayContaining(ADDED));
	});

	it.each([
		[
			'postgres',
			(column: string) => `"warehouse_product_variant" ADD COLUMN "${column}" numeric(20,6) NOT NULL DEFAULT 0`
		],
		[
			'mysql',
			(column: string) =>
				`\`warehouse_product_variant\` ADD COLUMN \`${column}\` decimal(20,6) NOT NULL DEFAULT 0`
		]
	])('adds the three quantities on %s', async (type, addition) => {
		const statements: string[] = [];
		const queryRunner = {
			connection: { options: { type } },
			isTransactionActive: false,
			query: async (sql: string) => {
				statements.push(sql);
				return [];
			}
		} as unknown as QueryRunner;

		await new AddStockLevelProjection1791000085910().up(queryRunner);

		expect(statements.filter((sql) => sql.startsWith('ALTER'))).toEqual(
			ADDED.map((column) => `ALTER TABLE ${addition(column)}`)
		);
	});
});
