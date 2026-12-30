import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import {
	lockMigrations,
	MigrationDialect,
	migrationDialect,
	quoteIdentifierFor,
	readDatabaseScopedMysqlLockName
} from '@gauzy/core';
import { ADMIN_CONSOLE_FEATURE_ROW } from '../../admin-console.features';
import { ADMIN_CONSOLE_MIGRATION_LOCK } from './1791000029100-CreateAdminJobsAndErrorsTables';

const FEATURE_COLUMNS = ['id', 'name', 'code', 'description', 'image', 'link', 'status', 'icon'];

const DISABLED: Readonly<Record<MigrationDialect, string>> = { postgres: 'false', mysql: '0', sqlite: '0' };

function placeholder(dialect: MigrationDialect, position: number): string {
	if (dialect === 'postgres') {
		return `$${position}`;
	}
	return '?';
}

/** The id of the console's catalogue row, or none while the catalogue does not hold it. */
async function findFeatureId(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string | undefined> {
	const table = quoteIdentifierFor(dialect, 'feature');
	const id = quoteIdentifierFor(dialect, 'id');
	const code = quoteIdentifierFor(dialect, 'code');
	const rows: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${id} FROM ${table} WHERE ${code} = ${placeholder(dialect, 1)}`,
		[ADMIN_CONSOLE_FEATURE_ROW.code]
	);
	return rows[0]?.id;
}

async function insertFeatureRow(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	const table = quoteIdentifierFor(dialect, 'feature');
	const columns = FEATURE_COLUMNS.map((column) => quoteIdentifierFor(dialect, column)).join(', ');
	const values = FEATURE_COLUMNS.map((_column, index) => placeholder(dialect, index + 1)).join(', ');
	const { name, code, description, image, link, status, icon } = ADMIN_CONSOLE_FEATURE_ROW;
	await queryRunner.query(`INSERT INTO ${table} (${columns}) VALUES (${values})`, [
		randomUUID(),
		name,
		code,
		description,
		image,
		link,
		status,
		icon
	]);
}

/** Writes the catalogue row unless it is there, and answers its id. */
async function ensureFeatureRow(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string> {
	const existing = await findFeatureId(queryRunner, dialect);
	if (existing) {
		return existing;
	}
	try {
		await insertFeatureRow(queryRunner, dialect);
	} catch (error) {
		// The API processes start together: another one may have written the row between the probe and here.
		const writtenMeanwhile = await findFeatureId(queryRunner, dialect);
		if (!writtenMeanwhile) {
			throw error;
		}
		return writtenMeanwhile;
	}
	return findFeatureId(queryRunner, dialect);
}

/** The live tenants without a live tenant-wide toggle row for the feature. */
async function tenantsWithoutToggle(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	featureId: string
): Promise<string[]> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const tenant = q('tenant');
	const toggle = q('fo');
	const liveTenant = `${tenant}.${q('deletedAt')} IS NULL`;
	const sameFeatureAndTenant = `${toggle}.${q('featureId')} = ${placeholder(dialect, 1)} AND ${toggle}.${q('tenantId')} = ${tenant}.${q('id')}`;
	const liveTenantWide = `${toggle}.${q('organizationId')} IS NULL AND ${toggle}.${q('deletedAt')} IS NULL`;
	const toggled = `SELECT 1 FROM ${q('feature_organization')} ${toggle} WHERE ${sameFeatureAndTenant} AND ${liveTenantWide}`;
	const rows: Array<{ tenantId: string }> = await queryRunner.query(
		`SELECT ${tenant}.${q('id')} AS ${q('tenantId')} FROM ${tenant} WHERE ${liveTenant} AND NOT EXISTS (${toggled})`,
		[featureId]
	);
	return rows.map((row) => row.tenantId);
}

async function insertDisabledToggle(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	featureId: string,
	tenantId: string
): Promise<void> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const columns = [q('id'), q('tenantId'), q('featureId'), q('isEnabled')].join(', ');
	const parameters = [placeholder(dialect, 1), placeholder(dialect, 2), placeholder(dialect, 3)];
	const values = [...parameters, DISABLED[dialect]].join(', ');
	await queryRunner.query(`INSERT INTO ${q('feature_organization')} (${columns}) VALUES (${values})`, [
		randomUUID(),
		tenantId,
		featureId
	]);
}

/** Writes the catalogue row when it is missing, then a disabled toggle for each tenant that has none. */
async function seedFeature(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	const featureId = await ensureFeatureRow(queryRunner, dialect);
	const tenantIds = await tenantsWithoutToggle(queryRunner, dialect, featureId);
	for (const tenantId of tenantIds) {
		await insertDisabledToggle(queryRunner, dialect, featureId, tenantId);
	}
}

/**
 * Runs `work` while holding a MySQL named lock (`GET_LOCK`), so that two processes running the same migration
 * concurrently run its check and its inserts one after the other. The lock is session-level and released in `finally`.
 */
async function withMysqlNamedLock(
	queryRunner: QueryRunner,
	lockName: string,
	work: () => Promise<void>
): Promise<void> {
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
 * Gives an existing installation the `FEATURE_ADMIN_CONSOLE` catalogue row, and each of its tenants a disabled
 * tenant-wide toggle.
 *
 * A fresh installation gets the row from the core feature catalogue, but an installation that exists already ran the
 * core feature seed before the console existed. Without the row the feature guard reads the console as off and
 * Settings → Features has nothing to switch on. Without a toggle row Settings → Features shows the console on while
 * the guard reads it off, so each live tenant that has no tenant-wide toggle of its own gets a disabled one; a toggle
 * a tenant already set is left as it is.
 */
export class SeedAdminConsoleFeature1791000029170 implements MigrationInterface {
	name = 'SeedAdminConsoleFeature1791000029170';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, ADMIN_CONSOLE_MIGRATION_LOCK);
		const seed = () => seedFeature(queryRunner, dialect);
		if (dialect === 'mysql') {
			const lockName = await readDatabaseScopedMysqlLockName(queryRunner, ADMIN_CONSOLE_MIGRATION_LOCK);
			await withMysqlNamedLock(queryRunner, lockName, seed);
			return;
		}
		await seed();
	}

	public async down(): Promise<void> {
		// Changes nothing: on a fresh installation the core feature seed writes this row, and administrators set
		// toggles for it afterwards. Neither can be told apart from what `up` wrote, so removing them would take a
		// catalogue row and tenant choices this migration does not own.
	}
}
