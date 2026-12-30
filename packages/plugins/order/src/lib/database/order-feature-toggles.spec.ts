// `@gauzy/core` is doubled with the one module the data steps read from it: its barrel boots the whole
// application graph, and the migration helpers import nothing from it.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import type * as BetterSqlite3 from 'better-sqlite3';
import { QueryRunner } from 'typeorm';
import { DatabaseTypeEnum } from '@gauzy/config';
import { databaseScopedMysqlLockName } from '@gauzy/core';
import { ALL_ORDER_MIGRATIONS } from './order-migrations';
import { ORDER_FEATURE_CODE, ORDER_MIGRATIONS_LOCK } from './order-feature-toggles';
import { AddOrderTransactionPaymentFactUniqueIndex1791000000793 } from './migrations/1791000000793-AddOrderTransactionPaymentFactUniqueIndex';
import { EnableOrderFeatureForTenantsWithOrders1791000020180 } from './migrations/1791000020180-EnableOrderFeatureForTenantsWithOrders';
import { AddMissingOrderFeatureToggles1791000020185 } from './migrations/1791000020185-AddMissingOrderFeatureToggles';

// Required rather than imported (esModuleInterop is off), as the package's other SQLite specs do.
const Database: typeof import('better-sqlite3') = require('better-sqlite3');

/**
 * The two data steps that switch `FEATURE_ORDER` on before the order routes read it.
 *
 * Run on a real SQLite database (better-sqlite3) holding one tenant per case the task names, plus a tenant that sells
 * through carts and has no order yet, and read through a recording runner for the statements PostgreSQL and MySQL
 * are given.
 */

const ORDER_FEATURE = 'feature-order';
const CART_FEATURE = 'feature-cart';

/** Acme holds orders and stored the code off, tenant-wide and for one organization. */
const ACME = 'tenant-acme';
/** Bluebird holds no order and has no toggle row. */
const BLUEBIRD = 'tenant-bluebird';
/** Cedar holds no order and stored the code off. */
const CEDAR = 'tenant-cedar';
/** Dune holds orders and has no toggle row. */
const DUNE = 'tenant-dune';
/** Elm holds no order and stored the code off for one organization only. */
const ELM = 'tenant-elm';
/** Fern holds a cart, no order yet, and stored the code off. */
const FERN = 'tenant-fern';
/** Gale was soft-deleted, holds no order and has no toggle row. */
const GALE = 'tenant-gale';

const ACME_SHOP = 'organization-acme-shop';
const ELM_LAB = 'organization-elm-lab';

function sqliteRunner(db: BetterSqlite3.Database): QueryRunner {
	return {
		connection: { options: { type: 'better-sqlite3' } },
		query: async (sql: string, parameters: unknown[] = []) => {
			const statement = db.prepare(sql);
			if (statement.reader) return statement.all(...parameters);
			statement.run(...parameters);
			return [];
		}
	} as unknown as QueryRunner;
}

/** The slices of the five tables the data steps read and write, as the shipped migrations leave them on SQLite. */
function installation(): BetterSqlite3.Database {
	const db = new Database(':memory:');

	db.exec(`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "deletedAt" datetime)`);
	db.exec(`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "code" varchar NOT NULL)`);
	db.exec(
		`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "organizationId" varchar, "isEnabled" boolean NOT NULL DEFAULT (1), "featureId" varchar NOT NULL, "isActive" boolean DEFAULT (1), "isArchived" boolean DEFAULT (0), "deletedAt" datetime, "archivedAt" datetime)`
	);
	db.exec(
		`CREATE TABLE "order" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "organizationId" varchar, "deletedAt" datetime)`
	);
	db.exec(
		`CREATE TABLE "commerce_cart" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "organizationId" varchar, "deletedAt" datetime)`
	);

	const tenant = db.prepare(`INSERT INTO "tenant" ("id", "name") VALUES (?, ?)`);
	tenant.run(ACME, 'Acme');
	tenant.run(BLUEBIRD, 'Bluebird');
	tenant.run(CEDAR, 'Cedar');
	tenant.run(DUNE, 'Dune');
	tenant.run(ELM, 'Elm');
	tenant.run(FERN, 'Fern');
	db.prepare(`INSERT INTO "tenant" ("id", "name", "deletedAt") VALUES (?, ?, ?)`).run(
		GALE,
		'Gale',
		'2026-04-01 00:00:00'
	);

	const feature = db.prepare(`INSERT INTO "feature" ("id", "code") VALUES (?, ?)`);
	feature.run(ORDER_FEATURE, ORDER_FEATURE_CODE);
	feature.run(CART_FEATURE, 'FEATURE_CART');

	const toggle = db.prepare(
		`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "updatedAt") VALUES (?, ?, ?, ?, ?, '2026-01-01 00:00:00')`
	);
	toggle.run('acme-order-tenant', ACME, null, ORDER_FEATURE, 0);
	toggle.run('acme-order-shop', ACME, ACME_SHOP, ORDER_FEATURE, 0);
	toggle.run('acme-cart-tenant', ACME, null, CART_FEATURE, 0);
	toggle.run('cedar-order-tenant', CEDAR, null, ORDER_FEATURE, 0);
	toggle.run('elm-order-lab', ELM, ELM_LAB, ORDER_FEATURE, 0);
	toggle.run('fern-order-tenant', FERN, null, ORDER_FEATURE, 0);

	const order = db.prepare(
		`INSERT INTO "order" ("id", "tenantId", "organizationId", "deletedAt") VALUES (?, ?, ?, ?)`
	);
	order.run('order-acme-1', ACME, ACME_SHOP, null);
	order.run('order-dune-1', DUNE, 'organization-dune', '2026-02-01 00:00:00');

	db.prepare(`INSERT INTO "commerce_cart" ("id", "tenantId", "organizationId") VALUES (?, ?, ?)`).run(
		'cart-fern-1',
		FERN,
		'organization-fern'
	);

	return db;
}

interface IToggleRow {
	id: string;
	organizationId: string | null;
	isEnabled: number;
	updatedAt: string;
}

/** A tenant's `FEATURE_ORDER` toggles, tenant-wide first. */
function orderToggles(db: BetterSqlite3.Database, tenantId: string): IToggleRow[] {
	return db
		.prepare(
			`SELECT "id", "organizationId", "isEnabled", "updatedAt" FROM "feature_organization" WHERE "tenantId" = ? AND "featureId" = ? ORDER BY "organizationId" IS NOT NULL, "organizationId"`
		)
		.all(tenantId, ORDER_FEATURE) as IToggleRow[];
}

function everyToggle(db: BetterSqlite3.Database): unknown[] {
	return db.prepare(`SELECT * FROM "feature_organization" ORDER BY "tenantId", "featureId", "organizationId"`).all();
}

async function runBoth(runner: QueryRunner): Promise<void> {
	await new EnableOrderFeatureForTenantsWithOrders1791000020180().up(runner);
	await new AddMissingOrderFeatureToggles1791000020185().up(runner);
}

describe('FEATURE_ORDER data steps on a real SQLite database', () => {
	let db: BetterSqlite3.Database;
	let runner: QueryRunner;

	beforeEach(() => {
		db = installation();
		runner = sqliteRunner(db);
	});

	afterEach(() => db.close());

	it('switches on every stored toggle of a tenant with orders, tenant-wide and per organization', async () => {
		await new EnableOrderFeatureForTenantsWithOrders1791000020180().up(runner);

		const toggles = orderToggles(db, ACME);
		expect(toggles.map(({ id, isEnabled }) => ({ id, isEnabled }))).toEqual([
			{ id: 'acme-order-tenant', isEnabled: 1 },
			{ id: 'acme-order-shop', isEnabled: 1 }
		]);
		expect(toggles.every((toggle) => toggle.updatedAt !== '2026-01-01 00:00:00')).toBe(true);
	});

	it('writes an enabled tenant-wide toggle for a tenant whose only orders are soft-deleted and that has no row', async () => {
		await new EnableOrderFeatureForTenantsWithOrders1791000020180().up(runner);

		expect(orderToggles(db, DUNE)).toEqual([expect.objectContaining({ organizationId: null, isEnabled: 1 })]);
		expect(orderToggles(db, DUNE)[0].id).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
		);
	});

	it('switches on the stored toggle of a tenant that holds a cart and no order yet', async () => {
		await new EnableOrderFeatureForTenantsWithOrders1791000020180().up(runner);

		expect(orderToggles(db, FERN)).toEqual([
			expect.objectContaining({ id: 'fern-order-tenant', organizationId: null, isEnabled: 1 })
		]);
	});

	it('leaves the tenants without orders or carts to the second step, and every other code alone', async () => {
		await new EnableOrderFeatureForTenantsWithOrders1791000020180().up(runner);

		expect(orderToggles(db, BLUEBIRD)).toEqual([]);
		expect(orderToggles(db, CEDAR)).toEqual([expect.objectContaining({ isEnabled: 0 })]);
		expect(
			db.prepare(`SELECT "isEnabled" FROM "feature_organization" WHERE "id" = 'acme-cart-tenant'`).get()
		).toEqual({
			isEnabled: 0
		});
	});

	it('gives a tenant with no order and no toggle row an enabled tenant-wide toggle, so its first order is answered', async () => {
		await runBoth(runner);

		expect(orderToggles(db, BLUEBIRD)).toEqual([expect.objectContaining({ organizationId: null, isEnabled: 1 })]);
	});

	it('writes no toggle for a soft-deleted tenant', async () => {
		await runBoth(runner);

		expect(orderToggles(db, GALE)).toEqual([]);
	});

	it('keeps a tenant without orders or carts whose toggle is stored off switched off', async () => {
		await runBoth(runner);

		expect(orderToggles(db, CEDAR)).toEqual([
			{ id: 'cedar-order-tenant', organizationId: null, isEnabled: 0, updatedAt: '2026-01-01 00:00:00' }
		]);
	});

	it('adds the tenant-wide toggle beside an organization toggle stored off, which keeps answering for its organization', async () => {
		await runBoth(runner);

		expect(orderToggles(db, ELM)).toEqual([
			expect.objectContaining({ organizationId: null, isEnabled: 1 }),
			{ id: 'elm-order-lab', organizationId: ELM_LAB, isEnabled: 0, updatedAt: '2026-01-01 00:00:00' }
		]);
	});

	it('writes a live tenant-wide toggle where the only one is soft-deleted, and leaves the soft-deleted row as it is', async () => {
		db.prepare(
			`UPDATE "feature_organization" SET "deletedAt" = '2026-03-01 00:00:00' WHERE "id" = 'cedar-order-tenant'`
		).run();

		await runBoth(runner);

		const toggles = orderToggles(db, CEDAR);
		expect(toggles).toHaveLength(2);
		expect(toggles.find((toggle) => toggle.id === 'cedar-order-tenant')).toEqual(
			expect.objectContaining({ isEnabled: 0 })
		);
		expect(toggles.find((toggle) => toggle.id !== 'cedar-order-tenant')).toEqual(
			expect.objectContaining({ organizationId: null, isEnabled: 1 })
		);
	});

	it('changes nothing when run again', async () => {
		await runBoth(runner);
		const once = everyToggle(db);

		await runBoth(runner);

		expect(everyToggle(db)).toEqual(once);
	});

	it('does nothing on an installation with no tenant yet', async () => {
		db.exec(`DELETE FROM "feature_organization"`);
		db.exec(`DELETE FROM "order"`);
		db.exec(`DELETE FROM "commerce_cart"`);
		db.exec(`DELETE FROM "tenant"`);

		await runBoth(runner);

		expect(everyToggle(db)).toEqual([]);
	});

	it('changes nothing on down', async () => {
		await runBoth(runner);
		const migrated = everyToggle(db);

		await new AddMissingOrderFeatureToggles1791000020185().down();
		await new EnableOrderFeatureForTenantsWithOrders1791000020180().down();

		expect(everyToggle(db)).toEqual(migrated);
	});
});

/** What the recording runner is told to answer: whether MySQL grants the named lock, and a statement that fails. */
interface IRecordingScript {
	lockGranted?: boolean;
	failOn?: RegExp;
}

const MYSQL_DATABASE = 'SELECT DATABASE() AS `database`';
const MYSQL_GET_LOCK = 'SELECT GET_LOCK(?, 120) AS `acquired`';
const MYSQL_RELEASE_LOCK = 'SELECT RELEASE_LOCK(?)';

/** The order lock of `gauzy_acme`, the database the MySQL runner answers. */
const MYSQL_ORDER_LOCK = databaseScopedMysqlLockName(ORDER_MIGRATIONS_LOCK, 'gauzy_acme');

/**
 * A query runner that records what a data step asked for, for the two dialects no database is run on here.
 *
 * @param type The dialect.
 * @param script What `GET_LOCK` answers (granted unless told otherwise) and which statement throws once recorded.
 */
function recordingRunner(type: DatabaseTypeEnum, script: IRecordingScript = {}) {
	const calls: Array<{ sql: string; parameters: unknown[] }> = [];
	const lockGranted = script.lockGranted ?? true;

	return {
		calls,
		connection: { options: { type } },
		query: async (sql: string, parameters: unknown[] = []) => {
			calls.push({ sql, parameters });
			if (script.failOn?.test(sql)) {
				throw new Error('Deadlock found when trying to get lock');
			}
			if (sql === MYSQL_DATABASE) {
				return [{ database: 'gauzy_acme' }];
			}
			if (sql === MYSQL_GET_LOCK) {
				return [{ acquired: Number(lockGranted) }];
			}
			return [];
		}
	};
}

/** Both data steps, for the cases that hold for each. */
const DATA_STEPS = [
	[
		'EnableOrderFeatureForTenantsWithOrders1791000020180',
		() => new EnableOrderFeatureForTenantsWithOrders1791000020180()
	],
	['AddMissingOrderFeatureToggles1791000020185', () => new AddMissingOrderFeatureToggles1791000020185()]
] as const;

describe('FEATURE_ORDER data steps on PostgreSQL and MySQL', () => {
	it('takes the order lock, then enables and inserts with PostgreSQL parameters, booleans and ids', async () => {
		const runner = recordingRunner(DatabaseTypeEnum.postgres);

		await new EnableOrderFeatureForTenantsWithOrders1791000020180().up(runner as never);

		const [lock, update, insert] = runner.calls;
		expect(lock).toEqual({
			sql: 'SELECT pg_advisory_xact_lock(hashtext($1))',
			parameters: [ORDER_MIGRATIONS_LOCK]
		});
		expect(update.sql).toBe(
			`UPDATE "feature_organization" SET "isEnabled" = true, "updatedAt" = CURRENT_TIMESTAMP WHERE "isEnabled" = false AND "deletedAt" IS NULL AND "featureId" IN (SELECT "id" FROM "feature" WHERE "code" = $1) AND (EXISTS (SELECT 1 FROM "order" "held_order" WHERE "held_order"."tenantId" = "feature_organization"."tenantId") OR EXISTS (SELECT 1 FROM "commerce_cart" "held_cart" WHERE "held_cart"."tenantId" = "feature_organization"."tenantId"))`
		);
		expect(update.parameters).toEqual(['FEATURE_ORDER']);
		expect(insert.sql).toBe(
			`INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") SELECT gen_random_uuid(), "tenant"."id", "feature"."id", true FROM "tenant", "feature" WHERE "feature"."code" = $1 AND (EXISTS (SELECT 1 FROM "order" "held_order" WHERE "held_order"."tenantId" = "tenant"."id") OR EXISTS (SELECT 1 FROM "commerce_cart" "held_cart" WHERE "held_cart"."tenantId" = "tenant"."id")) AND NOT EXISTS (SELECT 1 FROM "feature_organization" "toggle" WHERE "toggle"."featureId" = "feature"."id" AND "toggle"."tenantId" = "tenant"."id" AND "toggle"."organizationId" IS NULL AND "toggle"."deletedAt" IS NULL)`
		);
		expect(insert.parameters).toEqual(['FEATURE_ORDER']);
		expect(runner.calls).toHaveLength(3);
	});

	it('writes the missing toggles for every live tenant on PostgreSQL, under the same lock', async () => {
		const runner = recordingRunner(DatabaseTypeEnum.postgres);

		await new AddMissingOrderFeatureToggles1791000020185().up(runner as never);

		const [lock, insert] = runner.calls;
		expect(lock.parameters).toEqual([ORDER_MIGRATIONS_LOCK]);
		expect(insert.sql).toBe(
			`INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") SELECT gen_random_uuid(), "tenant"."id", "feature"."id", true FROM "tenant", "feature" WHERE "feature"."code" = $1 AND "tenant"."deletedAt" IS NULL AND NOT EXISTS (SELECT 1 FROM "feature_organization" "toggle" WHERE "toggle"."featureId" = "feature"."id" AND "toggle"."tenantId" = "tenant"."id" AND "toggle"."organizationId" IS NULL AND "toggle"."deletedAt" IS NULL)`
		);
		expect(runner.calls).toHaveLength(2);
	});

	it('holds the MySQL named lock from before the update to after the insert, quoting with backticks', async () => {
		const runner = recordingRunner(DatabaseTypeEnum.mysql);

		await new EnableOrderFeatureForTenantsWithOrders1791000020180().up(runner as never);

		const [databaseRead, lock, update, insert, release] = runner.calls;
		expect(databaseRead.sql).toBe(MYSQL_DATABASE);
		expect(lock).toEqual({ sql: MYSQL_GET_LOCK, parameters: [MYSQL_ORDER_LOCK] });
		expect(release).toEqual({ sql: MYSQL_RELEASE_LOCK, parameters: [MYSQL_ORDER_LOCK] });
		expect(update.sql).toBe(
			'UPDATE `feature_organization` SET `isEnabled` = 1, `updatedAt` = CURRENT_TIMESTAMP WHERE `isEnabled` = 0 AND `deletedAt` IS NULL AND `featureId` IN (SELECT `id` FROM `feature` WHERE `code` = ?) AND (EXISTS (SELECT 1 FROM `order` `held_order` WHERE `held_order`.`tenantId` = `feature_organization`.`tenantId`) OR EXISTS (SELECT 1 FROM `commerce_cart` `held_cart` WHERE `held_cart`.`tenantId` = `feature_organization`.`tenantId`))'
		);
		expect(insert.sql).toBe(
			'INSERT INTO `feature_organization` (`id`, `tenantId`, `featureId`, `isEnabled`) SELECT (UUID()), `tenant`.`id`, `feature`.`id`, 1 FROM `tenant`, `feature` WHERE `feature`.`code` = ? AND (EXISTS (SELECT 1 FROM `order` `held_order` WHERE `held_order`.`tenantId` = `tenant`.`id`) OR EXISTS (SELECT 1 FROM `commerce_cart` `held_cart` WHERE `held_cart`.`tenantId` = `tenant`.`id`)) AND NOT EXISTS (SELECT 1 FROM `feature_organization` `toggle` WHERE `toggle`.`featureId` = `feature`.`id` AND `toggle`.`tenantId` = `tenant`.`id` AND `toggle`.`organizationId` IS NULL AND `toggle`.`deletedAt` IS NULL)'
		);
		expect(insert.parameters).toEqual(['FEATURE_ORDER']);
		expect(runner.calls).toHaveLength(5);
	});

	it('holds the MySQL named lock around the missing toggles of every live tenant', async () => {
		const runner = recordingRunner(DatabaseTypeEnum.mysql);

		await new AddMissingOrderFeatureToggles1791000020185().up(runner as never);

		const [databaseRead, lock, insert, release] = runner.calls;
		expect(databaseRead.sql).toBe(MYSQL_DATABASE);
		expect(lock).toEqual({ sql: MYSQL_GET_LOCK, parameters: [MYSQL_ORDER_LOCK] });
		expect(insert.sql).toMatch(
			/^INSERT INTO `feature_organization` .* AND `tenant`.`deletedAt` IS NULL AND NOT EXISTS/
		);
		expect(release).toEqual({ sql: MYSQL_RELEASE_LOCK, parameters: [MYSQL_ORDER_LOCK] });
		expect(runner.calls).toHaveLength(4);
	});

	it.each(DATA_STEPS)('%s releases the MySQL named lock last when a statement fails', async (_name, step) => {
		const runner = recordingRunner(DatabaseTypeEnum.mysql, { failOn: /^INSERT/ });

		await expect(step().up(runner as never)).rejects.toThrow('Deadlock found when trying to get lock');

		expect(runner.calls[1].sql).toBe(MYSQL_GET_LOCK);
		expect(runner.calls[runner.calls.length - 1]).toEqual({
			sql: MYSQL_RELEASE_LOCK,
			parameters: [MYSQL_ORDER_LOCK]
		});
	});

	it.each(DATA_STEPS)('%s writes nothing when MySQL does not grant the named lock', async (_name, step) => {
		const runner = recordingRunner(DatabaseTypeEnum.mysql, { lockGranted: false });

		await expect(step().up(runner as never)).rejects.toThrow(
			`Could not acquire the MySQL migration lock ${MYSQL_ORDER_LOCK}.`
		);

		expect(runner.calls).toEqual([
			{ sql: MYSQL_DATABASE, parameters: [] },
			{ sql: MYSQL_GET_LOCK, parameters: [MYSQL_ORDER_LOCK] }
		]);
	});

	it('refuses a dialect it has no statements for', async () => {
		const runner = recordingRunner('mongodb' as DatabaseTypeEnum);

		await expect(new AddMissingOrderFeatureToggles1791000020185().up(runner as never)).rejects.toThrow(
			/Unsupported database/
		);
	});
});

describe('FEATURE_ORDER data steps in the plugin set', () => {
	it('run right after the payment-fact index tick, the tenants that use orders first', () => {
		expect(ALL_ORDER_MIGRATIONS.slice(7, 10)).toEqual([
			AddOrderTransactionPaymentFactUniqueIndex1791000000793,
			EnableOrderFeatureForTenantsWithOrders1791000020180,
			AddMissingOrderFeatureToggles1791000020185
		]);
		expect(new EnableOrderFeatureForTenantsWithOrders1791000020180().name).toBe(
			EnableOrderFeatureForTenantsWithOrders1791000020180.name
		);
		expect(new AddMissingOrderFeatureToggles1791000020185().name).toBe(
			AddMissingOrderFeatureToggles1791000020185.name
		);
	});
});
