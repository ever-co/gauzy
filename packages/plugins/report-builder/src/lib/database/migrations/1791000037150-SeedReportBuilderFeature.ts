import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import { MigrationDialect, quoteIdentifierFor, readDatabaseScopedMysqlLockName } from '@gauzy/core';
import { REPORT_BUILDER_FEATURE_ROW } from '../../report-builder.features';
import {
	parameterFor,
	REPORT_BUILDER_MIGRATION_LOCK,
	startReportBuilderMigration,
	withMysqlNamedLock
} from '../report-builder-migration-start';

const FEATURE_COLUMNS = ['id', 'name', 'code', 'description', 'image', 'link', 'status', 'icon'];

/** `false` as each dialect stores a boolean; SQLite binds no boolean parameter, so it is written inline. */
const DISABLED: Readonly<Record<MigrationDialect, string>> = { postgres: 'false', mysql: '0', sqlite: '0' };

/**
 * Gives an existing installation the `FEATURE_REPORT_BUILDER` catalogue row, and each of its live tenants a disabled
 * tenant-wide toggle.
 *
 * A fresh installation gets the row from the core feature catalogue, but an installation that exists already ran the
 * core feature seed before the report builder existed: without the row the feature guard reads it as off and
 * Settings > Features has nothing to switch on. Without a toggle row Settings > Features shows the feature on while
 * the guard reads it off, so each live tenant without a live tenant-wide toggle of its own gets a disabled one. A
 * toggle a tenant already has is left as it is, and running the migration again writes nothing. Two processes
 * starting together run it one after the other: under the set's lock on PostgreSQL, under a named lock on MySQL.
 *
 * Reverting it changes nothing: the row may be the one the core seed wrote on a fresh installation, and the toggles
 * are the administrators' own choices by then.
 */
export class SeedReportBuilderFeature1791000037150 implements MigrationInterface {
	name = 'SeedReportBuilderFeature1791000037150';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = await startReportBuilderMigration(queryRunner);
		const seed = () => seedFeature(queryRunner, dialect);
		if (dialect === 'mysql') {
			const lockName = await readDatabaseScopedMysqlLockName(queryRunner, REPORT_BUILDER_MIGRATION_LOCK);
			await withMysqlNamedLock(queryRunner, lockName, seed);
			return;
		}
		await seed();
	}

	public async down(): Promise<void> {
		return;
	}
}

/** Writes the catalogue row when it is missing, and a disabled toggle for each live tenant without one. */
async function seedFeature(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	const featureId = await ensureFeatureRow(queryRunner, dialect);
	const tenantIds = await tenantsWithoutToggle(queryRunner, dialect, featureId);
	for (const tenantId of tenantIds) {
		await insertDisabledToggle(queryRunner, dialect, featureId, tenantId);
	}
}

/** The id of the catalogue row, or none while the catalogue does not hold it. */
async function findFeatureId(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string | undefined> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const rows: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${q('id')} FROM ${q('feature')} WHERE ${q('code')} = ${parameterFor(dialect, 1)}`,
		[REPORT_BUILDER_FEATURE_ROW.code]
	);
	return rows[0]?.id;
}

async function insertFeatureRow(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	const columns = FEATURE_COLUMNS.map((column) => quoteIdentifierFor(dialect, column)).join(', ');
	const values = FEATURE_COLUMNS.map((_column, index) => parameterFor(dialect, index + 1)).join(', ');
	const { name, code, description, image, link, status, icon } = REPORT_BUILDER_FEATURE_ROW;
	await queryRunner.query(`INSERT INTO ${quoteIdentifierFor(dialect, 'feature')} (${columns}) VALUES (${values})`, [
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
	const written = await findFeatureId(queryRunner, dialect);
	if (!written) {
		throw new Error(`The ${REPORT_BUILDER_FEATURE_ROW.code} catalogue row was not written.`);
	}
	return written;
}

/** The live tenants without a live tenant-wide toggle of the feature. */
async function tenantsWithoutToggle(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	featureId: string
): Promise<string[]> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const tenant = q('tenant');
	const toggle = q('report_builder_toggle');
	const sameFeature = `${toggle}.${q('featureId')} = ${parameterFor(dialect, 1)}`;
	const sameTenant = `${toggle}.${q('tenantId')} = ${tenant}.${q('id')}`;
	const tenantWide = `${toggle}.${q('organizationId')} IS NULL`;
	const liveToggle = `${toggle}.${q('deletedAt')} IS NULL`;
	const toggled = `SELECT 1 FROM ${q('feature_organization')} ${toggle} WHERE ${sameFeature} AND ${sameTenant} AND ${tenantWide} AND ${liveToggle}`;
	const liveTenant = `${tenant}.${q('deletedAt')} IS NULL`;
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
	const columns = ['id', 'tenantId', 'featureId', 'isEnabled'].map((column) => quoteIdentifierFor(dialect, column));
	const values = [parameterFor(dialect, 1), parameterFor(dialect, 2), parameterFor(dialect, 3), DISABLED[dialect]];
	await queryRunner.query(
		`INSERT INTO ${quoteIdentifierFor(dialect, 'feature_organization')} (${columns.join(', ')}) VALUES (${values.join(', ')})`,
		[randomUUID(), tenantId, featureId]
	);
}
