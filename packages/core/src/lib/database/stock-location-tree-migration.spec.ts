import { DataSource, QueryRunner } from 'typeorm';
import { tenantOrganizationBaseColumns } from './migration-helpers';
import { AddStockLocationTree1791000085900 } from './migrations/1791000085900-AddStockLocationTree';

const BASE = tenantOrganizationBaseColumns('sqlite');

/** The warehouse table as it is before the migration, cut to the columns this spec reads. */
const FIXTURE = [
	`CREATE TABLE "warehouse" (${BASE}, "name" varchar NOT NULL, "active" boolean NOT NULL DEFAULT (1), "type" varchar(16) NOT NULL DEFAULT ('WAREHOUSE'), "priority" integer NOT NULL DEFAULT (0))`,
	`INSERT INTO "warehouse" ("id", "tenantId", "organizationId", "name", "type", "priority") VALUES ('central', 'acme', 'acme-west', 'Central', 'WAREHOUSE', 1), ('kiosk', 'acme', 'acme-west', 'Kiosk', 'STORE', 5)`
];

const NULLABLE_COLUMNS = [
	'parentId',
	'path',
	'nonSellablePurpose',
	'inTransitWarehouseId',
	'expectedTransitDays',
	'ownerContactId',
	'ownerVendorId'
];

const FALSE_FLAGS = ['isGroup', 'isNonSellable'];

/** A statement that files a location with the given values, each written as SQL. */
function location(id: string, values: Readonly<Record<string, string>> = {}): string {
	const row = { id: `'${id}'`, organizationId: `'acme-west'`, name: `'${id}'`, ...values };
	const columns = Object.keys(row).map((column) => `"${column}"`);
	return `INSERT INTO "warehouse" (${columns.join(', ')}) VALUES (${Object.values(row).join(', ')})`;
}

describe('AddStockLocationTree1791000085900 on SQLite', () => {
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
		await new AddStockLocationTree1791000085900()[direction](queryRunner);
		const ddl = statements.mock.calls.map(([sql]) => sql).filter((sql) => /^\s*(CREATE|ALTER|DROP)/i.test(sql));
		// SQLite has one query runner: the next run must not read this one's statements.
		statements.mockRestore();
		return ddl;
	};

	const schema = () => dataSource.query(`SELECT "name", "sql" FROM "sqlite_master" ORDER BY "name"`);

	it('adds each column as nullable without a default, or as a mark defaulted to false', async () => {
		await run('up');

		const columns: Array<{ name: string; notnull: number; dflt_value: string | null }> =
			await dataSource.query(`PRAGMA table_info("warehouse")`);
		const shapeOf = (name: string) => {
			const { notnull, dflt_value } = columns.find((column) => column.name === name) ?? {};
			return { name, notnull, dflt_value };
		};
		expect(NULLABLE_COLUMNS.map(shapeOf)).toEqual(
			NULLABLE_COLUMNS.map((name) => ({ name, notnull: 0, dflt_value: null }))
		);
		expect(FALSE_FLAGS.map(shapeOf)).toEqual(FALSE_FLAGS.map((name) => ({ name, notnull: 1, dflt_value: '0' })));
	});

	it('leaves every warehouse as it was: a sellable location of its own at the top of the tree', async () => {
		const [central, kiosk] = await dataSource.query(`SELECT * FROM "warehouse" ORDER BY "id"`);

		await run('up');

		const added = {
			...Object.fromEntries(NULLABLE_COLUMNS.map((name) => [name, null])),
			...Object.fromEntries(FALSE_FLAGS.map((name) => [name, 0]))
		};
		expect(await dataSource.query(`SELECT * FROM "warehouse" ORDER BY "id"`)).toEqual([
			{ ...central, ...added },
			{ ...kiosk, ...added }
		]);
	});

	it('changes nothing the second time', async () => {
		expect(await run('up')).not.toEqual([]);
		const before = await schema();

		expect(await run('up')).toEqual([]);
		expect(await schema()).toEqual(before);
	});

	it('lets a location have a customer or a supplier as its owner, never both', async () => {
		await run('up');
		await dataSource.query(location('consigned', { ownerContactId: `'northwind'` }));
		await dataSource.query(location('at-subcontractor', { ownerVendorId: `'contoso'` }));

		await expect(
			dataSource.query(location('both', { ownerContactId: `'northwind'`, ownerVendorId: `'contoso'` }))
		).rejects.toThrow(/CHK_warehouse_single_owner/);
		await expect(
			dataSource.query(`UPDATE "warehouse" SET "ownerVendorId" = 'contoso' WHERE "id" = 'consigned'`)
		).rejects.toThrow(/CHK_warehouse_single_owner/);
	});

	it('keeps one live location per parent and non-sellable purpose', async () => {
		await run('up');
		const damageUnder = (id: string, parent: string) =>
			location(id, { parentId: `'${parent}'`, isNonSellable: '1', nonSellablePurpose: `'DAMAGE'` });
		await dataSource.query(damageUnder('central-damage', 'central'));

		await expect(dataSource.query(damageUnder('central-damage-2', 'central'))).rejects.toThrow(/UNIQUE/);

		// Another parent, a parent's sellable locations and the locations at the top are not limited.
		await dataSource.query(damageUnder('kiosk-damage', 'kiosk'));
		await dataSource.query(location('central-shelf-1', { parentId: `'central'` }));
		await dataSource.query(location('central-shelf-2', { parentId: `'central'` }));
		await dataSource.query(location('damage-1', { nonSellablePurpose: `'DAMAGE'` }));
		await dataSource.query(location('damage-2', { nonSellablePurpose: `'DAMAGE'` }));

		await dataSource.query(`UPDATE "warehouse" SET "deletedAt" = datetime('now') WHERE "id" = 'central-damage'`);
		await expect(dataSource.query(damageUnder('central-damage-2', 'central'))).resolves.toBeDefined();
	});

	it('keeps the additive columns on down, and runs up again', async () => {
		await run('up');
		const before = await schema();

		expect(await run('down')).toEqual([]);
		expect(await run('up')).toEqual([]);
		expect(await schema()).toEqual(before);
	});
});

/**
 * A runner for a database this spec has no server for. It records each statement, and finds every object the
 * migration asks for (`finds: true`, as on a migrated database) or none of them.
 */
function recordingRunner(type: string, finds: boolean): { queryRunner: QueryRunner; ddl: () => string[] } {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		isTransactionActive: false,
		query: async (sql: string) => {
			statements.push(sql);
			return finds ? [{ present: 1 }] : [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, ddl: () => statements.filter((sql) => !/^SELECT 1/.test(sql)) };
}

describe('AddStockLocationTree1791000085900 on PostgreSQL and MySQL', () => {
	it('runs these statements on PostgreSQL, under the core lock', async () => {
		const { queryRunner, ddl } = recordingRunner('postgres', false);

		await new AddStockLocationTree1791000085900().up(queryRunner);

		expect(ddl()).toEqual([
			'SELECT pg_advisory_xact_lock(hashtext($1))',
			'ALTER TABLE "warehouse" ADD COLUMN "parentId" uuid',
			'ALTER TABLE "warehouse" ADD COLUMN "isGroup" boolean NOT NULL DEFAULT false',
			'ALTER TABLE "warehouse" ADD COLUMN "path" character varying(1024)',
			'ALTER TABLE "warehouse" ADD COLUMN "isNonSellable" boolean NOT NULL DEFAULT false',
			'ALTER TABLE "warehouse" ADD COLUMN "nonSellablePurpose" character varying(24)',
			'ALTER TABLE "warehouse" ADD COLUMN "inTransitWarehouseId" uuid',
			'ALTER TABLE "warehouse" ADD COLUMN "expectedTransitDays" integer',
			'ALTER TABLE "warehouse" ADD COLUMN "ownerContactId" uuid',
			'ALTER TABLE "warehouse" ADD COLUMN "ownerVendorId" uuid CONSTRAINT "CHK_warehouse_single_owner" CHECK ("ownerContactId" IS NULL OR "ownerVendorId" IS NULL)',
			'CREATE INDEX "IDX_warehouse_org_parent" ON "warehouse" ("organizationId", "parentId")',
			'CREATE UNIQUE INDEX "UQ_warehouse_parent_purpose" ON "warehouse" ("parentId", "nonSellablePurpose") WHERE "parentId" IS NOT NULL AND "nonSellablePurpose" IS NOT NULL AND "deletedAt" IS NULL',
			'ALTER TABLE "warehouse" ADD CONSTRAINT "FK_warehouse_parent" FOREIGN KEY ("parentId") REFERENCES "warehouse"("id") ON DELETE RESTRICT ON UPDATE NO ACTION',
			'ALTER TABLE "warehouse" ADD CONSTRAINT "FK_warehouse_in_transit" FOREIGN KEY ("inTransitWarehouseId") REFERENCES "warehouse"("id") ON DELETE SET NULL ON UPDATE NO ACTION',
			'ALTER TABLE "warehouse" ADD CONSTRAINT "FK_warehouse_owner_contact" FOREIGN KEY ("ownerContactId") REFERENCES "organization_contact"("id") ON DELETE SET NULL ON UPDATE NO ACTION',
			'ALTER TABLE "warehouse" ADD CONSTRAINT "FK_warehouse_owner_vendor" FOREIGN KEY ("ownerVendorId") REFERENCES "organization_vendor"("id") ON DELETE SET NULL ON UPDATE NO ACTION'
		]);
	});

	it('holds the purpose rule on a generated key on MySQL, and asks for no check MySQL would refuse', async () => {
		const { queryRunner, ddl } = recordingRunner('mysql', false);

		await new AddStockLocationTree1791000085900().up(queryRunner);

		const statements = ddl();
		expect(statements).toContain('ALTER TABLE `warehouse` ADD COLUMN `isGroup` tinyint NOT NULL DEFAULT 0');
		expect(statements).toContain('ALTER TABLE `warehouse` ADD COLUMN `ownerVendorId` varchar(36) NULL');
		expect(statements.filter((sql) => sql.includes('CHECK'))).toEqual([]);
		// The key column comes before the index that reads it.
		expect(statements.slice(9, 12)).toEqual([
			"ALTER TABLE `warehouse` ADD COLUMN `deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED",
			'CREATE INDEX `IDX_warehouse_org_parent` ON `warehouse` (`organizationId`, `parentId`)',
			'CREATE UNIQUE INDEX `UQ_warehouse_parent_purpose` ON `warehouse` (`parentId`, `nonSellablePurpose`, `deletedKey`)'
		]);
		expect(statements.slice(12)).toHaveLength(4);
		expect(statements[12]).toBe(
			'ALTER TABLE `warehouse` ADD CONSTRAINT `FK_warehouse_parent` FOREIGN KEY (`parentId`) REFERENCES `warehouse`(`id`) ON DELETE RESTRICT ON UPDATE NO ACTION'
		);
	});

	it.each(['postgres', 'mysql'])('issues no DDL on a migrated %s database', async (type) => {
		const { queryRunner, ddl } = recordingRunner(type, true);

		await new AddStockLocationTree1791000085900().up(queryRunner);

		expect(ddl().filter((sql) => !sql.includes('pg_advisory_xact_lock'))).toEqual([]);
	});

	it('drops the keys, then the indexes, then the columns on down', async () => {
		const { queryRunner, ddl } = recordingRunner('mysql', true);

		await new AddStockLocationTree1791000085900().down(queryRunner);

		const statements = ddl();
		expect(statements.slice(0, 6)).toEqual([
			'ALTER TABLE `warehouse` DROP FOREIGN KEY `FK_warehouse_parent`',
			'ALTER TABLE `warehouse` DROP FOREIGN KEY `FK_warehouse_in_transit`',
			'ALTER TABLE `warehouse` DROP FOREIGN KEY `FK_warehouse_owner_contact`',
			'ALTER TABLE `warehouse` DROP FOREIGN KEY `FK_warehouse_owner_vendor`',
			'DROP INDEX `IDX_warehouse_org_parent` ON `warehouse`',
			'DROP INDEX `UQ_warehouse_parent_purpose` ON `warehouse`'
		]);
		expect(statements.slice(6)).toEqual(
			[
				'parentId',
				'isGroup',
				'path',
				'isNonSellable',
				'nonSellablePurpose',
				'inTransitWarehouseId',
				'expectedTransitDays',
				'ownerContactId',
				'ownerVendorId',
				'deletedKey'
			].map((column) => `ALTER TABLE \`warehouse\` DROP COLUMN \`${column}\``)
		);
	});
});
