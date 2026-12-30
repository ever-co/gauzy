import { QueryRunner } from 'typeorm';
import { databaseScopedMysqlLockName } from '@gauzy/core/src/lib/database/migration-helpers';
import { isFeatureEnabledByDefault } from '@gauzy/core/src/lib/feature/feature-default-state';
import { EnableInventoryForActiveTenants1791000085100 } from './migrations/1791000085100-EnableInventoryForActiveTenants';
import {
	INVENTORY_FEATURE_ID,
	InventoryFeatureDatabase,
	WAREHOUSE_FEATURE_ID
} from '../testing/inventory-feature-database';

/** The data step that keeps the inventory routes open once they read `FEATURE_INVENTORY`, run on SQLite. */

const DELETED = '2026-01-15 10:00:00';

describe('EnableInventoryForActiveTenants1791000085100', () => {
	let database: InventoryFeatureDatabase;

	/** The toggles of one tenant and code, without the id of a row the step generated. */
	const togglesOf = async (tenantId: string, featureId = INVENTORY_FEATURE_ID) => {
		const rows = await database.storedToggles();
		const ofTenant = rows.filter((row) => row.tenantId === tenantId && row.featureId === featureId);

		return ofTenant.map(({ organizationId, isEnabled, deletedAt }) => ({ organizationId, isEnabled, deletedAt }));
	};

	const runStep = async (direction: 'up' | 'down') => {
		await database.migrate(new EnableInventoryForActiveTenants1791000085100(), direction);
	};

	beforeEach(async () => {
		database = await InventoryFeatureDatabase.open();

		// Acme moves stock and switched the code off tenant-wide and for its north organization.
		await database.tenant('acme');
		await database.stockRow('stock_movement', 'acme');
		await database.toggle({ id: 'acme-all', tenantId: 'acme', isEnabled: false });
		await database.toggle({ id: 'acme-north', tenantId: 'acme', organizationId: 'acme-north', isEnabled: false });
		await database.toggle({
			id: 'acme-old',
			tenantId: 'acme',
			organizationId: 'acme-old',
			isEnabled: false,
			deletedAt: DELETED
		});
		await database.toggle({
			id: 'acme-warehouse',
			tenantId: 'acme',
			featureId: WAREHOUSE_FEATURE_ID,
			isEnabled: false
		});

		// Birch holds only a count it deleted, and switched the code off.
		await database.tenant('birch');
		await database.stockRow('stock_count', 'birch', DELETED);
		await database.toggle({ id: 'birch-all', tenantId: 'birch', isEnabled: false });

		// Cedar only typed quantities on the Inventory screen, and switched the code off for one organization.
		await database.tenant('cedar');
		await database.stockRow('warehouse_product_variant', 'cedar');
		await database.toggle({ id: 'cedar-east', tenantId: 'cedar', organizationId: 'cedar-east', isEnabled: false });

		// Maple holds no stock and switched the code off; Willow holds no stock and has no toggle.
		await database.tenant('maple');
		await database.toggle({ id: 'maple-all', tenantId: 'maple', isEnabled: false });
		await database.tenant('willow');

		// Oak was deleted without stock; Pine was deleted holding an alert.
		await database.tenant('oak', DELETED);
		await database.tenant('pine', DELETED);
		await database.stockRow('stock_alert', 'pine');
	});

	afterEach(async () => {
		await database.close();
	});

	it('switches on every live toggle of a tenant holding stock, and leaves its deleted toggle and other codes', async () => {
		await runStep('up');

		expect(await togglesOf('acme')).toEqual([
			{ organizationId: null, isEnabled: 1, deletedAt: null },
			{ organizationId: 'acme-north', isEnabled: 1, deletedAt: null },
			{ organizationId: 'acme-old', isEnabled: 0, deletedAt: DELETED }
		]);
		expect(await togglesOf('acme', WAREHOUSE_FEATURE_ID)).toEqual([
			{ organizationId: null, isEnabled: 0, deletedAt: null }
		]);
	});

	it('counts a soft-deleted stock row and a stock level as inventory data', async () => {
		await runStep('up');

		expect(await togglesOf('birch')).toEqual([{ organizationId: null, isEnabled: 1, deletedAt: null }]);
		expect(await togglesOf('cedar')).toEqual([
			{ organizationId: null, isEnabled: 1, deletedAt: null },
			{ organizationId: 'cedar-east', isEnabled: 1, deletedAt: null }
		]);
	});

	it('keeps the off toggle of a tenant without stock, and gives a live tenant without a toggle an enabled one', async () => {
		// Settings > Features shows a code without a toggle as on: with the catalogue default on, the row written
		// here makes the server read what the page shows.
		expect(isFeatureEnabledByDefault('FEATURE_INVENTORY')).toBe(true);

		await runStep('up');

		expect(await togglesOf('maple')).toEqual([{ organizationId: null, isEnabled: 0, deletedAt: null }]);
		expect(await togglesOf('willow')).toEqual([{ organizationId: null, isEnabled: 1, deletedAt: null }]);
	});

	it('gives a deleted tenant a toggle only when it holds stock', async () => {
		await runStep('up');

		expect(await togglesOf('oak')).toEqual([]);
		expect(await togglesOf('pine')).toEqual([{ organizationId: null, isEnabled: 1, deletedAt: null }]);
	});

	it('changes nothing when run again, and nothing on the way down', async () => {
		await runStep('up');
		const afterFirstRun = await database.storedToggles();

		await runStep('up');
		expect(await database.storedToggles()).toEqual(afterFirstRun);

		await runStep('down');
		expect(await database.storedToggles()).toEqual(afterFirstRun);
	});

	it('writes nothing on an installation whose catalogue has no FEATURE_INVENTORY row', async () => {
		await database.dataSource.query(`DELETE FROM "feature" WHERE "id" = ?`, [INVENTORY_FEATURE_ID]);
		const before = await database.storedToggles();

		await runStep('up');

		expect(await database.storedToggles()).toEqual(before);
	});
});

describe('EnableInventoryForActiveTenants1791000085100 on PostgreSQL', () => {
	it('takes the inventory migration lock before it reads the catalogue', async () => {
		const statements: string[] = [];
		const queryRunner = {
			connection: { options: { type: 'postgres' } },
			query: async (statement: string) => {
				statements.push(statement);
				return [];
			}
		};

		await new EnableInventoryForActiveTenants1791000085100().up(queryRunner as unknown as QueryRunner);

		expect(statements).toEqual([
			'SELECT pg_advisory_xact_lock(hashtext($1))',
			`SELECT "id" FROM "feature" WHERE "code" = $1 AND "deletedAt" IS NULL`
		]);
	});
});

describe('EnableInventoryForActiveTenants1791000085100 on MySQL', () => {
	const DATABASE_READ = 'SELECT DATABASE() AS `database`';
	const LOCK = `SELECT GET_LOCK(?, 120) AS \`acquired\``;
	const RELEASE = 'SELECT RELEASE_LOCK(?)';

	/**
	 * A MySQL connection that records every statement: the catalogue holds `FEATURE_INVENTORY` and Acme has no
	 * tenant-wide toggle, so the step inserts one. `failing` names the first word of a statement that fails.
	 */
	const mysqlRecording = (acquired: number, failing?: string) => {
		const statements: string[] = [];
		const answerTo = (statement: string): unknown[] => {
			if (statement === DATABASE_READ) {
				return [{ database: 'gauzy_acme' }];
			}
			if (statement === LOCK) {
				return [{ acquired }];
			}
			if (statement.startsWith('SELECT `id` FROM `feature`')) {
				return [{ id: INVENTORY_FEATURE_ID }];
			}
			if (statement.startsWith('SELECT `tenant`.`id`')) {
				return [{ id: 'acme' }];
			}
			return [];
		};
		const queryRunner = {
			connection: { options: { type: 'mysql' } },
			query: async (statement: string) => {
				statements.push(statement);
				if (failing && statement.startsWith(failing)) {
					throw new Error('Deadlock found when trying to get lock');
				}
				return answerTo(statement);
			}
		};

		return { statements, queryRunner: queryRunner as unknown as QueryRunner };
	};

	it('takes the named lock before the tenant selection and releases it after the inserts', async () => {
		const { statements, queryRunner } = mysqlRecording(1);

		await new EnableInventoryForActiveTenants1791000085100().up(queryRunner);

		const selection = statements.findIndex((statement) => statement.startsWith('SELECT `tenant`.`id`'));
		const insert = statements.findIndex((statement) => statement.startsWith('INSERT INTO `feature_organization`'));
		expect(statements[0]).toBe(DATABASE_READ);
		expect(statements[1]).toBe(LOCK);
		expect(selection).toBeGreaterThan(1);
		expect(insert).toBeGreaterThan(selection);
		expect(statements[statements.length - 1]).toBe(RELEASE);
		expect(statements.filter((statement) => statement === RELEASE)).toHaveLength(1);
	});

	it('releases the named lock when a statement fails', async () => {
		const { statements, queryRunner } = mysqlRecording(1, 'INSERT');

		await expect(new EnableInventoryForActiveTenants1791000085100().up(queryRunner)).rejects.toThrow('Deadlock');

		expect(statements[1]).toBe(LOCK);
		expect(statements[statements.length - 1]).toBe(RELEASE);
	});

	it('writes nothing when the named lock cannot be taken', async () => {
		const { statements, queryRunner } = mysqlRecording(0);

		await expect(new EnableInventoryForActiveTenants1791000085100().up(queryRunner)).rejects.toThrow(
			`Could not acquire the MySQL migration lock ${databaseScopedMysqlLockName('gauzy-inventory:migrations', 'gauzy_acme')}.`
		);

		expect(statements).toEqual([DATABASE_READ, LOCK]);
	});
});
