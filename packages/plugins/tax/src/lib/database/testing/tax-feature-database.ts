import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { EnableTaxFeatureForTenantsWithTaxData1791000078100 } from '../migrations/1791000078100-EnableTaxFeatureForTenantsWithTaxData';

/** One row of `feature_organization`, as SQLite returns it. */
export interface ITaxFeatureToggleRow {
	id: string;
	tenantId: string;
	organizationId: string | null;
	featureId: string;
	isEnabled: number;
	deletedAt: string | null;
}

/** Where a toggle row applies and whether it is soft-deleted. */
export interface ITaxFeatureToggleOptions {
	organizationId?: string;
	featureId?: string;
	deletedAt?: string;
}

/** The catalogue id the database gives `FEATURE_TAX`. */
export const TAX_FEATURE_ID = 'feature-tax';

/** The catalogue id the database gives `FEATURE_WAREHOUSE`, a code the data step must leave alone. */
export const WAREHOUSE_FEATURE_ID = 'feature-warehouse';

/** Only the columns the data step and the feature resolution read, as the platform's own SQLite schema names them. */
const TABLES = [
	`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar, "deletedAt" datetime)`,
	`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "code" varchar NOT NULL, "deletedAt" datetime)`,
	`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "organizationId" varchar, "isEnabled" boolean NOT NULL DEFAULT (1), "featureId" varchar NOT NULL, "isActive" boolean DEFAULT (1), "isArchived" boolean DEFAULT (0), "deletedAt" datetime)`,
	...['tax_category', 'tax_rate', 'tax_regime'].map(
		(table) =>
			`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "organizationId" varchar, "deletedAt" datetime)`
	)
];

/**
 * A throwaway SQLite database holding tenants, the feature catalogue and its toggles, and the three tax tables,
 * for the specs that run the data step of `EnableTaxFeatureForTenantsWithTaxData1791000078100` for real.
 */
export class TaxFeatureDatabase {
	private constructor(
		readonly dataSource: DataSource,
		private readonly file: string
	) {}

	/** Creates the database with the catalogue rows of `FEATURE_TAX` and `FEATURE_WAREHOUSE`. */
	static async open(): Promise<TaxFeatureDatabase> {
		const file = path.join(os.tmpdir(), `gauzy-tax-feature-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		const dataSource = new DataSource({
			type: 'better-sqlite3',
			database: file,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		for (const statement of TABLES) {
			await dataSource.query(statement);
		}
		await dataSource.query(
			`INSERT INTO "feature" ("id", "code") VALUES (?, 'FEATURE_TAX'), (?, 'FEATURE_WAREHOUSE')`,
			[TAX_FEATURE_ID, WAREHOUSE_FEATURE_ID]
		);
		return new TaxFeatureDatabase(dataSource, file);
	}

	async close(): Promise<void> {
		if (this.dataSource.isInitialized) {
			await this.dataSource.destroy();
		}
		fs.rmSync(this.file, { force: true });
	}

	async addTenant(tenantId: string, deletedAt: string | null = null): Promise<void> {
		await this.dataSource.query(`INSERT INTO "tenant" ("id", "name", "deletedAt") VALUES (?, ?, ?)`, [
			tenantId,
			tenantId,
			deletedAt
		]);
	}

	async addTaxRow(table: string, id: string, tenantId: string, deletedAt: string | null = null): Promise<void> {
		await this.dataSource.query(
			`INSERT INTO "${table}" ("id", "tenantId", "organizationId", "deletedAt") VALUES (?, ?, ?, ?)`,
			[id, tenantId, `${tenantId}-org`, deletedAt]
		);
	}

	async addToggle(
		id: string,
		tenantId: string,
		isEnabled: boolean,
		options: ITaxFeatureToggleOptions = {}
	): Promise<void> {
		await this.dataSource.query(
			`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") VALUES (?, ?, ?, ?, ?, ?)`,
			[
				id,
				tenantId,
				options.organizationId ?? null,
				options.featureId ?? TAX_FEATURE_ID,
				Number(isEnabled),
				options.deletedAt ?? null
			]
		);
	}

	async toggles(): Promise<ITaxFeatureToggleRow[]> {
		return await this.dataSource.query(
			`SELECT "id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt" FROM "feature_organization" ORDER BY "tenantId", "featureId", "organizationId", "id"`
		);
	}

	async runDataStep(direction: 'up' | 'down'): Promise<void> {
		const queryRunner = this.dataSource.createQueryRunner();
		try {
			await new EnableTaxFeatureForTenantsWithTaxData1791000078100()[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	}
}
