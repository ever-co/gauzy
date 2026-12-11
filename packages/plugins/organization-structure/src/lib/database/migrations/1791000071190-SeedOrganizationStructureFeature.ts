import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import { MigrationDialect, quoteIdentifierFor, readDatabaseScopedMysqlLockName } from '@gauzy/core';
import { ORGANIZATION_STRUCTURE_FEATURE_ROW } from '../../organization-structure.features';
import {
	ORGANIZATION_STRUCTURE_MIGRATION_LOCK,
	startOrganizationStructureMigration
} from '../organization-structure-migration-start';

const FEATURE_COLUMNS = ['id', 'name', 'code', 'description', 'image', 'link', 'status', 'icon'];

const DISABLED: Readonly<Record<MigrationDialect, string>> = { postgres: 'false', mysql: '0', sqlite: '0' };

/** Seconds a process waits for the MySQL named lock while another one seeds the feature. */
const MYSQL_LOCK_WAIT_SECONDS = 120;

/** The statements of one dialect: its quoting and its positional parameters. */
class SeedStatements {
	constructor(readonly dialect: MigrationDialect) {}

	name(identifier: string): string {
		return quoteIdentifierFor(this.dialect, identifier);
	}

	parameter(position: number): string {
		if (this.dialect === 'postgres') {
			return `$${position}`;
		}
		return '?';
	}

	parameters(count: number): string {
		const positions = Array.from({ length: count }, (_unused, index) => index + 1);
		return positions.map((position) => this.parameter(position)).join(', ');
	}
}

/** The id of the feature's catalogue row, or none while the catalogue lacks it. */
async function findFeatureId(queryRunner: QueryRunner, sql: SeedStatements): Promise<string | undefined> {
	const rows: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${sql.name('id')} FROM ${sql.name('feature')} WHERE ${sql.name('code')} = ${sql.parameter(1)}`,
		[ORGANIZATION_STRUCTURE_FEATURE_ROW.code]
	);
	return rows[0]?.id;
}

async function insertFeatureRow(queryRunner: QueryRunner, sql: SeedStatements): Promise<void> {
	const columns = FEATURE_COLUMNS.map((column) => sql.name(column)).join(', ');
	const values = sql.parameters(FEATURE_COLUMNS.length);
	const { name, code, description, image, link, status, icon } = ORGANIZATION_STRUCTURE_FEATURE_ROW;
	await queryRunner.query(`INSERT INTO ${sql.name('feature')} (${columns}) VALUES (${values})`, [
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
async function ensureFeatureRow(queryRunner: QueryRunner, sql: SeedStatements): Promise<string> {
	const existing = await findFeatureId(queryRunner, sql);
	if (existing) {
		return existing;
	}
	await insertFeatureRow(queryRunner, sql);
	return findFeatureId(queryRunner, sql);
}

/** The live tenants that have no live tenant-wide toggle row for the feature. */
async function tenantsWithoutToggle(
	queryRunner: QueryRunner,
	sql: SeedStatements,
	featureId: string
): Promise<string[]> {
	const tenant = sql.name('t');
	const toggle = sql.name('fo');
	const sameTenant = `${toggle}.${sql.name('tenantId')} = ${tenant}.${sql.name('id')}`;
	const sameFeature = `${toggle}.${sql.name('featureId')} = ${sql.parameter(1)}`;
	const tenantWide = `${toggle}.${sql.name('organizationId')} IS NULL`;
	const liveToggle = `${toggle}.${sql.name('deletedAt')} IS NULL`;
	const toggles = `SELECT 1 FROM ${sql.name('feature_organization')} ${toggle} WHERE ${sameTenant} AND ${sameFeature} AND ${tenantWide} AND ${liveToggle}`;
	const liveTenant = `${tenant}.${sql.name('deletedAt')} IS NULL`;
	const rows: Array<{ tenantId: string }> = await queryRunner.query(
		`SELECT ${tenant}.${sql.name('id')} AS ${sql.name('tenantId')} FROM ${sql.name('tenant')} ${tenant} WHERE ${liveTenant} AND NOT EXISTS (${toggles})`,
		[featureId]
	);
	return rows.map((row) => row.tenantId);
}

async function insertDisabledToggle(
	queryRunner: QueryRunner,
	sql: SeedStatements,
	featureId: string,
	tenantId: string
): Promise<void> {
	const columns = ['id', 'tenantId', 'featureId', 'isEnabled'].map((column) => sql.name(column)).join(', ');
	const values = `${sql.parameters(3)}, ${DISABLED[sql.dialect]}`;
	await queryRunner.query(`INSERT INTO ${sql.name('feature_organization')} (${columns}) VALUES (${values})`, [
		randomUUID(),
		tenantId,
		featureId
	]);
}

/** Writes the catalogue row when it is missing, then a disabled toggle for each tenant that has none. */
async function seedFeature(queryRunner: QueryRunner, sql: SeedStatements): Promise<void> {
	const featureId = await ensureFeatureRow(queryRunner, sql);
	const tenantIds = await tenantsWithoutToggle(queryRunner, sql, featureId);
	for (const tenantId of tenantIds) {
		await insertDisabledToggle(queryRunner, sql, featureId, tenantId);
	}
}

/**
 * Runs `work` under a MySQL named lock, so two processes that run this migration at once check and insert one after
 * the other: the set's migration lock is a PostgreSQL advisory lock and does nothing on MySQL. The lock belongs to the
 * session and is released on every exit path.
 */
async function underMysqlNamedLock(queryRunner: QueryRunner, work: () => Promise<void>): Promise<void> {
	const lockName = await readDatabaseScopedMysqlLockName(queryRunner, ORGANIZATION_STRUCTURE_MIGRATION_LOCK);
	const [row] = await queryRunner.query(`SELECT GET_LOCK(?, ${MYSQL_LOCK_WAIT_SECONDS}) AS \`acquired\``, [lockName]);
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
 * Gives an existing installation the `FEATURE_ORGANIZATION_STRUCTURE` catalogue row, and each of its live tenants a
 * disabled tenant-wide toggle.
 *
 * A fresh installation gets the row from the core feature catalogue, but an existing one ran the core feature seed
 * before this plugin existed: without the row the feature guard reads the feature as off and Settings > Features has
 * nothing to switch on. Settings > Features shows a code without a toggle row as on while the guard reads it off, so
 * each live tenant without a live tenant-wide toggle gets a disabled one; a toggle a tenant already has stays as it is.
 */
export class SeedOrganizationStructureFeature1791000071190 implements MigrationInterface {
	name = 'SeedOrganizationStructureFeature1791000071190';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = await startOrganizationStructureMigration(queryRunner);
		const sql = new SeedStatements(dialect);
		const seed = () => seedFeature(queryRunner, sql);
		if (dialect === 'mysql') {
			await underMysqlNamedLock(queryRunner, seed);
			return;
		}
		await seed();
	}

	public async down(): Promise<void> {
		// Changes nothing: on a fresh installation the core feature seed wrote this row, and administrators set its
		// toggles afterwards. Neither can be told apart from what `up` wrote, so removing them would take a catalogue
		// row and tenant choices this migration does not own.
	}
}
