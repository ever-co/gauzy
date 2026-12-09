import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, MigrationInterface } from 'typeorm';

/** The dialects the pricing data steps are run on for real. */
export type PricingTestDialect = 'sqlite' | 'postgres';

/** One stored feature toggle. */
export interface IStoredToggle {
	id: string;
	tenantId: string;
	organizationId: string | null;
	featureId: string;
	isEnabled: boolean;
	deletedAt: unknown;
}

/** Where a toggle applies, and whether it is soft-deleted. */
export interface IToggleOptions {
	organizationId?: string;
	deletedAt?: string;
}

/** The URL of an empty, disposable PostgreSQL database; the PostgreSQL cases are skipped without one. */
export const POSTGRES_TEST_URL = process.env['GAUZY_MIGRATION_TEST_POSTGRES_URL'];

/** SQLite always, and PostgreSQL when a test database is named. */
export function testDialects(): PricingTestDialect[] {
	if (POSTGRES_TEST_URL) {
		return ['sqlite', 'postgres'];
	}
	return ['sqlite'];
}

/** The pricing and promotion tables whose rows the data steps read by tenant alone. */
const OWNED_TABLES = ['price_preference', 'exchange_rate', 'gift_card', 'promotion', 'coupon', 'campaign'];

/** The column types that differ between the two dialects. */
const TYPES: Record<PricingTestDialect, { id: string; instant: string }> = {
	sqlite: { id: 'varchar', instant: 'datetime' },
	postgres: { id: 'uuid', instant: 'timestamp' }
};

/** Only the columns the data steps and the feature resolution read. */
function tables(dialect: PricingTestDialect): string[] {
	const { id, instant } = TYPES[dialect];
	return [
		`CREATE TABLE "tenant" ("id" ${id} PRIMARY KEY NOT NULL, "name" varchar, "deletedAt" ${instant})`,
		`CREATE TABLE "feature" ("id" ${id} PRIMARY KEY NOT NULL, "createdAt" ${instant} NOT NULL DEFAULT CURRENT_TIMESTAMP, ` +
			`"updatedAt" ${instant} NOT NULL DEFAULT CURRENT_TIMESTAMP, "name" varchar NOT NULL, "code" varchar NOT NULL, ` +
			`"description" varchar, "image" varchar, "link" varchar NOT NULL, "status" varchar, "icon" varchar, ` +
			`"isPaid" boolean NOT NULL DEFAULT FALSE, "deletedAt" ${instant})`,
		`CREATE TABLE "feature_organization" ("id" ${id} PRIMARY KEY NOT NULL, ` +
			`"createdAt" ${instant} NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" ${instant} NOT NULL DEFAULT CURRENT_TIMESTAMP, ` +
			`"tenantId" ${id}, "organizationId" ${id}, "isEnabled" boolean NOT NULL DEFAULT TRUE, "featureId" ${id} NOT NULL, ` +
			`"deletedAt" ${instant})`,
		`CREATE TABLE "organization" ("id" ${id} PRIMARY KEY NOT NULL, "tenantId" ${id}, "currency" varchar NOT NULL, ` +
			`"deletedAt" ${instant})`,
		`CREATE TABLE "product_price" ("id" ${id} PRIMARY KEY NOT NULL, "tenantId" ${id}, "organizationId" ${id}, ` +
			`"currency" varchar(3) NOT NULL, "minQuantity" numeric(20,6), "maxQuantity" numeric(20,6), "deletedAt" ${instant})`,
		`CREATE TABLE "price_list" ("id" ${id} PRIMARY KEY NOT NULL, "tenantId" ${id}, "organizationId" ${id}, ` +
			`"currency" varchar(3), "deletedAt" ${instant})`,
		...OWNED_TABLES.map(
			(table) =>
				`CREATE TABLE "${table}" ("id" ${id} PRIMARY KEY NOT NULL, "tenantId" ${id}, "organizationId" ${id}, ` +
				`"deletedAt" ${instant})`
		)
	];
}

/**
 * A throwaway database holding tenants and the feature catalogue with its toggles, on which the pricing data
 * steps run for real: a SQLite file, or a schema of its own in the PostgreSQL database `POSTGRES_TEST_URL` names.
 */
export class PricingFeatureDatabase {
	private constructor(
		readonly dataSource: DataSource,
		readonly dialect: PricingTestDialect,
		private readonly cleanUp: () => Promise<void>
	) {}

	/** The caller owns the database once it is returned; one whose schema fails is closed here, as nobody else can. */
	static async open(dialect: PricingTestDialect): Promise<PricingFeatureDatabase> {
		const database = await PricingFeatureDatabase.connect(dialect);
		try {
			await database.createTables();
		} catch (error) {
			await database.closeQuietly();
			throw error;
		}
		return database;
	}

	private async createTables(): Promise<void> {
		for (const statement of tables(this.dialect)) {
			await this.dataSource.query(statement);
		}
	}

	/** A failure to close after a failed setup would replace the setup error, which is the one that says what broke. */
	private async closeQuietly(): Promise<void> {
		try {
			await this.close();
		} catch {
			return;
		}
	}

	private static async connect(dialect: PricingTestDialect): Promise<PricingFeatureDatabase> {
		if (dialect === 'postgres') {
			return await PricingFeatureDatabase.connectPostgres();
		}
		const file = path.join(
			os.tmpdir(),
			`gauzy-pricing-feature-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
		);
		const dataSource = new DataSource({ type: 'better-sqlite3', database: file });
		await dataSource.initialize();
		return new PricingFeatureDatabase(dataSource, dialect, async () => {
			await dataSource.destroy();
			fs.rmSync(file, { force: true });
		});
	}

	/**
	 * The schema is created first, then named both to the driver (which `hasTable` reads) and as the search path
	 * of every connection (which the unqualified statements read).
	 */
	private static async connectPostgres(): Promise<PricingFeatureDatabase> {
		const schema = `pricing_spec_${process.pid}_${Date.now()}`;
		const setUp = new DataSource({ type: 'postgres', url: POSTGRES_TEST_URL });
		await setUp.initialize();
		await setUp.query(`CREATE SCHEMA "${schema}"`);
		const dataSource = new DataSource({
			type: 'postgres',
			url: POSTGRES_TEST_URL,
			schema,
			extra: { options: `-c search_path=${schema}` }
		});
		await dataSource.initialize();
		return new PricingFeatureDatabase(dataSource, 'postgres', async () => {
			await dataSource.destroy();
			await setUp.query(`DROP SCHEMA "${schema}" CASCADE`);
			await setUp.destroy();
		});
	}

	async close(): Promise<void> {
		await this.cleanUp();
	}

	/** Runs a statement written with `?` placeholders, numbered for PostgreSQL. */
	async run(sql: string, parameters: unknown[] = []): Promise<Array<Record<string, unknown>>> {
		let position = 0;
		const numbered = sql.replace(/\?/g, () => {
			position += 1;
			return `$${position}`;
		});
		if (this.dialect === 'postgres') {
			return await this.dataSource.query(numbered, parameters);
		}
		return await this.dataSource.query(sql, parameters);
	}

	async addTenant(id: string, deletedAt: string | null = null): Promise<void> {
		await this.run(`INSERT INTO "tenant" ("id", "name", "deletedAt") VALUES (?, ?, ?)`, [id, id, deletedAt]);
	}

	async addOrganization(id: string, tenantId: string, currency: string): Promise<void> {
		await this.addRow('organization', { id, tenantId, currency });
	}

	/** Writes one row of a data table; `deletedAt` and the other columns default to null. */
	async addRow(table: string, row: Record<string, unknown>): Promise<void> {
		const columns = Object.keys(row);
		const quoted = columns.map((column) => `"${column}"`).join(', ');
		const placeholders = columns.map(() => '?').join(', ');
		await this.run(`INSERT INTO "${table}" (${quoted}) VALUES (${placeholders})`, Object.values(row));
	}

	async addFeature(id: string, code: string): Promise<void> {
		await this.run(`INSERT INTO "feature" ("id", "name", "code", "link") VALUES (?, ?, ?, ?)`, [
			id,
			code,
			code,
			'settings/features'
		]);
	}

	async addToggle(
		id: string,
		tenantId: string,
		featureId: string,
		isEnabled: boolean,
		options: IToggleOptions = {}
	): Promise<void> {
		await this.run(
			`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") ` +
				`VALUES (?, ?, ?, ?, ?, ?)`,
			[
				id,
				tenantId,
				options.organizationId ?? null,
				featureId,
				this.storedBoolean(isEnabled),
				options.deletedAt ?? null
			]
		);
	}

	/** SQLite binds no boolean: it stores one as 0 or 1. */
	private storedBoolean(value: boolean): boolean | number {
		if (this.dialect === 'sqlite') {
			return Number(value);
		}
		return value;
	}

	async features(): Promise<Array<Record<string, unknown>>> {
		return await this.run(
			`SELECT "id", "name", "code", "description", "image", "link", "status", "icon" FROM "feature" ORDER BY "code"`
		);
	}

	async toggles(): Promise<IStoredToggle[]> {
		const rows = await this.run(
			`SELECT "id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt" FROM "feature_organization" ` +
				`ORDER BY "tenantId", "featureId", "organizationId", "id"`
		);
		return rows.map(
			(row) => ({ ...row, isEnabled: row['isEnabled'] === true || row['isEnabled'] === 1 }) as IStoredToggle
		);
	}

	async migrate(migration: MigrationInterface, direction: 'up' | 'down'): Promise<void> {
		const queryRunner = this.dataSource.createQueryRunner();
		try {
			await migration[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	}
}
