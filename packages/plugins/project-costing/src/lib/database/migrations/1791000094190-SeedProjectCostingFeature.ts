import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import { MigrationDialect, quoteIdentifierFor, withDatabaseScopedMysqlLock } from '@gauzy/core';
import { PROJECT_COSTING_FEATURE_ROW } from '../../project-costing.features';
import { PROJECT_COSTING_MIGRATION_LOCK, startProjectCostingMigration } from '../project-costing-migration-start';

const FEATURE_COLUMNS = ['name', 'code', 'description', 'image', 'link', 'status', 'icon'] as const;

/** `false` as each dialect stores a boolean; SQLite binds no boolean parameter, so it is written inline. */
const DISABLED: Readonly<Record<MigrationDialect, string>> = { postgres: 'false', mysql: '0', sqlite: '0' };

/**
 * Gives an existing installation the `FEATURE_PROJECT_COSTING` catalogue row, and each of its live tenants a disabled
 * tenant-wide toggle.
 *
 * A fresh installation gets the row from the core feature catalogue, but one that ran the core feature seed before
 * project costing existed has nothing to switch on in Settings > Features. Without a toggle that page shows a feature
 * as on while the guard reads it as off, so each live tenant without a live tenant-wide toggle gets a disabled one. A
 * row and a toggle that exist stay as they are, and running the migration again writes nothing. Two processes starting
 * together run it one after the other: under the set's lock on PostgreSQL, under a named lock on MySQL.
 *
 * Reverting it changes nothing: the row may be the one the core seed wrote on a fresh installation, and the toggles
 * are the administrators' own choices by then.
 */
export class SeedProjectCostingFeature1791000094190 implements MigrationInterface {
	name = 'SeedProjectCostingFeature1791000094190';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = await startProjectCostingMigration(queryRunner);
		await withDatabaseScopedMysqlLock(queryRunner, PROJECT_COSTING_MIGRATION_LOCK, async () => {
			const featureId = await ensureFeature(queryRunner, dialect);
			const tenantIds = await tenantsWithoutToggle(queryRunner, dialect, featureId);
			for (const tenantId of tenantIds) {
				await switchOff(queryRunner, dialect, featureId, tenantId);
			}
		});
	}

	public async down(): Promise<void> {
		return;
	}
}

/** The positional parameter at `position` (from 1), as the dialect writes it. */
function parameterFor(dialect: MigrationDialect, position: number): string {
	if (dialect === 'postgres') {
		return `$${position}`;
	}
	return '?';
}

/** The id of the catalogue row, written first when the catalogue does not hold it. */
async function ensureFeature(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const [existing]: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${q('id')} FROM ${q('feature')} WHERE ${q('code')} = ${parameterFor(dialect, 1)}`,
		[PROJECT_COSTING_FEATURE_ROW.code]
	);
	if (existing) {
		return existing.id;
	}
	const id = randomUUID();
	const columns = ['id', ...FEATURE_COLUMNS];
	const values = columns.map((_column, index) => parameterFor(dialect, index + 1));
	await queryRunner.query(
		`INSERT INTO ${q('feature')} (${columns.map(q).join(', ')}) VALUES (${values.join(', ')})`,
		[id, ...FEATURE_COLUMNS.map((column) => PROJECT_COSTING_FEATURE_ROW[column])]
	);
	return id;
}

/** The live tenants without a live tenant-wide toggle of the feature. */
async function tenantsWithoutToggle(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	featureId: string
): Promise<string[]> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const sameFeature = `${q('fo')}.${q('featureId')} = ${parameterFor(dialect, 1)}`;
	const sameTenant = `${q('fo')}.${q('tenantId')} = ${q('t')}.${q('id')}`;
	const tenantWide = `${q('fo')}.${q('organizationId')} IS NULL`;
	const liveToggle = `${q('fo')}.${q('deletedAt')} IS NULL`;
	const toggle = `SELECT 1 FROM ${q('feature_organization')} ${q('fo')} WHERE ${sameFeature} AND ${sameTenant} AND ${tenantWide} AND ${liveToggle}`;
	const rows: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${q('t')}.${q('id')} FROM ${q('tenant')} ${q('t')} WHERE ${q('t')}.${q('deletedAt')} IS NULL AND NOT EXISTS (${toggle})`,
		[featureId]
	);
	return rows.map(({ id }) => id);
}

async function switchOff(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	featureId: string,
	tenantId: string
): Promise<void> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const columns = ['id', 'tenantId', 'featureId', 'isEnabled'].map(q).join(', ');
	const parameters = [1, 2, 3].map((position) => parameterFor(dialect, position)).join(', ');
	await queryRunner.query(
		`INSERT INTO ${q('feature_organization')} (${columns}) VALUES (${parameters}, ${DISABLED[dialect]})`,
		[randomUUID(), tenantId, featureId]
	);
}
