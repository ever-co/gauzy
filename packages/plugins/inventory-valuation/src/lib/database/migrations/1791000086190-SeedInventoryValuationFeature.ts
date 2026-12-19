import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import {
	lockMigrations,
	MigrationDialect,
	migrationDialect,
	quoteIdentifierFor,
	readDatabaseScopedMysqlLockName
} from '@gauzy/core';
import { INVENTORY_VALUATION_FEATURE_ROW } from '../../inventory-valuation.features';
import { INVENTORY_VALUATION_MIGRATION_LOCK } from '../migration-lock';

const FEATURE_COLUMNS = ['id', 'name', 'code', 'description', 'image', 'link', 'status', 'icon'];

/** The positional parameter `position` (from 1) as the dialect writes it. */
function placeholder(dialect: MigrationDialect, position: number): string {
	if (dialect === 'postgres') {
		return `$${position}`;
	}
	return '?';
}

/** `false` as the dialect stores a boolean column: SQLite and MySQL keep booleans as 0 and 1. */
function disabledLiteral(dialect: MigrationDialect): string {
	if (dialect === 'postgres') {
		return 'false';
	}
	return '0';
}

/** The id of the catalogue row, or null while the installation has none. */
async function findFeatureId(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string | null> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const rows: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${q('id')} FROM ${q('feature')} WHERE ${q('code')} = ${placeholder(dialect, 1)}`,
		[INVENTORY_VALUATION_FEATURE_ROW.code]
	);
	if (rows.length === 0) {
		return null;
	}
	return rows[0].id;
}

/** The id of the catalogue row, written first when the installation has none. */
async function ensureFeatureRow(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string> {
	const existing = await findFeatureId(queryRunner, dialect);
	if (existing !== null) {
		return existing;
	}
	const id = randomUUID();
	const { name, code, description, image, link, status, icon } = INVENTORY_VALUATION_FEATURE_ROW;
	const columns = FEATURE_COLUMNS.map((column) => quoteIdentifierFor(dialect, column)).join(', ');
	const values = FEATURE_COLUMNS.map((_column, index) => placeholder(dialect, index + 1)).join(', ');
	await queryRunner.query(`INSERT INTO ${quoteIdentifierFor(dialect, 'feature')} (${columns}) VALUES (${values})`, [
		id,
		name,
		code,
		description,
		image,
		link,
		status,
		icon
	]);
	return id;
}

/** The live tenants without a live tenant-wide toggle for the feature. */
async function tenantsWithoutToggle(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	featureId: string
): Promise<string[]> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const rows: Array<{ tenantId: string }> = await queryRunner.query(
		`SELECT ${q('t')}.${q('id')} AS ${q('tenantId')} FROM ${q('tenant')} ${q('t')}
		 WHERE ${q('t')}.${q('deletedAt')} IS NULL
		   AND NOT EXISTS (
			SELECT 1 FROM ${q('feature_organization')} ${q('fo')}
			WHERE ${q('fo')}.${q('featureId')} = ${placeholder(dialect, 1)}
			  AND ${q('fo')}.${q('tenantId')} = ${q('t')}.${q('id')}
			  AND ${q('fo')}.${q('organizationId')} IS NULL
			  AND ${q('fo')}.${q('deletedAt')} IS NULL
		   )`,
		[featureId]
	);
	return rows.map((row) => row.tenantId);
}

/** Writes the catalogue row when it is missing, then a disabled tenant-wide toggle for each tenant without one. */
async function seedFeature(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const featureId = await ensureFeatureRow(queryRunner, dialect);
	const tenantIds = await tenantsWithoutToggle(queryRunner, dialect, featureId);
	const columns = ['id', 'tenantId', 'featureId', 'isEnabled'].map(q).join(', ');
	const values = [1, 2, 3].map((position) => placeholder(dialect, position)).join(', ');
	for (const tenantId of tenantIds) {
		await queryRunner.query(
			`INSERT INTO ${q('feature_organization')} (${columns}) VALUES (${values}, ${disabledLiteral(dialect)})`,
			[randomUUID(), tenantId, featureId]
		);
	}
}

/**
 * Runs `work` while holding a MySQL named lock (`GET_LOCK`), so that two processes running this migration at once
 * run its check and its inserts one after the other. The lock is session-level and released in `finally`.
 */
async function withMysqlNamedLock(queryRunner: QueryRunner, work: () => Promise<void>): Promise<void> {
	const lockName = await readDatabaseScopedMysqlLockName(queryRunner, INVENTORY_VALUATION_MIGRATION_LOCK);
	const [row] = await queryRunner.query(`SELECT GET_LOCK(?, 120) AS \`acquired\``, [lockName]);
	if (Number(row?.acquired) !== 1) {
		throw new Error(`Could not acquire the MySQL migration lock ${lockName}.`);
	}
	try {
		await work();
	} finally {
		await queryRunner.query(`SELECT RELEASE_LOCK(?)`, [lockName]);
	}
}

/**
 * Gives an existing installation the `FEATURE_INVENTORY_VALUATION` catalogue row, and every live tenant a disabled
 * tenant-wide toggle.
 *
 * An installation that exists already ran the core feature seed before this code was in the catalogue, so it has no
 * row, and without one Settings > Features has nothing to switch on. The server reads a missing toggle as off, while
 * Settings > Features shows a feature without a toggle as on, so each live tenant without a live tenant-wide toggle
 * gets a disabled one and both read off until an administrator switches it on; a toggle a tenant already has is left
 * as it is. A fresh installation gets the row from the core seed, and a tenant created later gets its toggle off from
 * the catalogue default.
 */
export class SeedInventoryValuationFeature1791000086190 implements MigrationInterface {
	name = 'SeedInventoryValuationFeature1791000086190';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, INVENTORY_VALUATION_MIGRATION_LOCK);
		const seed = () => seedFeature(queryRunner, dialect);
		// `feature.code` has no unique index, and the advisory lock above is a no-op on MySQL: two instances upgrading
		// one MySQL database would both find no row and both insert one. SQLite has a single writer.
		if (dialect === 'mysql') {
			await withMysqlNamedLock(queryRunner, seed);
			return;
		}
		await seed();
	}

	/**
	 * Changes nothing. The row and the toggles this migration wrote cannot be told apart from the row the core feature
	 * seed writes on a fresh installation and the toggles administrators set later, so removing them would take away a
	 * catalogue row and every choice made about it.
	 */
	public async down(): Promise<void> {
		return;
	}
}
