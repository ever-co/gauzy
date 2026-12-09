/**
 * An in-memory SQLite database holding what the `FEATURE_INVENTORY` data step and the feature resolution read:
 * tenants, the catalogue rows of `FEATURE_INVENTORY` and `FEATURE_WAREHOUSE`, their toggles and every table of
 * inventory data, each reduced to the columns read. Used only by specs.
 */
import { DataSource, MigrationInterface } from 'typeorm';
import { INVENTORY_DATA_TABLES } from '../database/migrations/1791000085100-EnableInventoryForActiveTenants';

/** The catalogue id of `FEATURE_INVENTORY`. */
export const INVENTORY_FEATURE_ID = 'feature-inventory';

/** The catalogue id of `FEATURE_WAREHOUSE`, a code the data step leaves alone. */
export const WAREHOUSE_FEATURE_ID = 'feature-warehouse';

/** A `feature_organization` row as SQLite returns it: the boolean reads as 1 or 0. */
export interface IStoredToggle {
	id: string;
	tenantId: string;
	organizationId: string | null;
	featureId: string;
	isEnabled: number;
	deletedAt: string | null;
}

/** A toggle to store; it is tenant-wide, for `FEATURE_INVENTORY` and live unless stated otherwise. */
export interface IToggleSeed {
	id: string;
	tenantId: string;
	isEnabled: boolean;
	organizationId?: string;
	featureId?: string;
	deletedAt?: string;
}

const SCHEMA = [
	`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY, "deletedAt" datetime)`,
	`CREATE TABLE "feature" ("id" varchar PRIMARY KEY, "code" varchar, "deletedAt" datetime)`,
	`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY, "tenantId" varchar, "organizationId" varchar, "featureId" varchar, "isEnabled" boolean, "updatedAt" datetime, "deletedAt" datetime)`,
	...INVENTORY_DATA_TABLES.map(
		(table) => `CREATE TABLE "${table}" ("id" varchar PRIMARY KEY, "tenantId" varchar, "deletedAt" datetime)`
	)
];

export class InventoryFeatureDatabase {
	private constructor(readonly dataSource: DataSource) {}

	static async open(): Promise<InventoryFeatureDatabase> {
		const dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
		await dataSource.initialize();

		for (const statement of SCHEMA) {
			await dataSource.query(statement);
		}
		await dataSource.query(
			`INSERT INTO "feature" ("id", "code") VALUES (?, 'FEATURE_INVENTORY'), (?, 'FEATURE_WAREHOUSE')`,
			[INVENTORY_FEATURE_ID, WAREHOUSE_FEATURE_ID]
		);

		return new InventoryFeatureDatabase(dataSource);
	}

	async close(): Promise<void> {
		await this.dataSource.destroy();
	}

	async tenant(id: string, deletedAt: string | null = null): Promise<void> {
		await this.dataSource.query(`INSERT INTO "tenant" ("id", "deletedAt") VALUES (?, ?)`, [id, deletedAt]);
	}

	async stockRow(table: string, tenantId: string, deletedAt: string | null = null): Promise<void> {
		await this.dataSource.query(`INSERT INTO "${table}" ("id", "tenantId", "deletedAt") VALUES (?, ?, ?)`, [
			`${table}-${tenantId}`,
			tenantId,
			deletedAt
		]);
	}

	async toggle(seed: IToggleSeed): Promise<void> {
		const featureId = seed.featureId ?? INVENTORY_FEATURE_ID;

		await this.dataSource.query(
			`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") VALUES (?, ?, ?, ?, ?, ?)`,
			[
				seed.id,
				seed.tenantId,
				seed.organizationId ?? null,
				featureId,
				Number(seed.isEnabled),
				seed.deletedAt ?? null
			]
		);
	}

	async storedToggles(): Promise<IStoredToggle[]> {
		return await this.dataSource.query(
			`SELECT "id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt" FROM "feature_organization" ORDER BY "tenantId", "featureId", "organizationId", "id"`
		);
	}

	async migrate(step: MigrationInterface, direction: 'up' | 'down'): Promise<void> {
		const queryRunner = this.dataSource.createQueryRunner();
		try {
			await step[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	}
}
