import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import {
	lockMigrations,
	MigrationDialect,
	migrationDialect,
	quoteIdentifierFor,
	withDatabaseScopedMysqlLock
} from '@gauzy/core';
import { HUBSTAFF_SYNC_RUNS_FEATURE_ROW } from '../../hubstaff.features';
import { HUBSTAFF_MIGRATION_LOCK } from './1791000095310-CreateHubstaffSyncState';

const FEATURE_COLUMNS = ['id', 'name', 'code', 'description', 'image', 'link', 'status', 'icon'] as const;

const OFF: Readonly<Record<MigrationDialect, string>> = { postgres: 'false', mysql: '0', sqlite: '0' };

/** A statement's positional parameters, as the dialect writes them. */
function parameters(dialect: MigrationDialect, count: number, from = 1): string[] {
	return Array.from({ length: count }, (_, index) => (dialect === 'postgres' ? `$${from + index}` : '?'));
}

/** The id of the feature's catalogue row, or none while the catalogue does not hold it. */
async function featureId(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string | undefined> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const [code] = parameters(dialect, 1);
	const rows: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${q('id')} FROM ${q('feature')} WHERE ${q('code')} = ${code}`,
		[HUBSTAFF_SYNC_RUNS_FEATURE_ROW.code]
	);
	return rows[0]?.id;
}

/** Writes the catalogue row unless it is there, and answers its id. */
async function ensureFeatureRow(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string> {
	const existing = await featureId(queryRunner, dialect);
	if (existing) {
		return existing;
	}
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const row = HUBSTAFF_SYNC_RUNS_FEATURE_ROW;
	try {
		await queryRunner.query(
			`INSERT INTO ${q('feature')} (${FEATURE_COLUMNS.map(q).join(', ')}) VALUES (${parameters(
				dialect,
				FEATURE_COLUMNS.length
			).join(', ')})`,
			[randomUUID(), row.name, row.code, row.description, row.image, row.link, row.status, row.icon]
		);
	} catch (error) {
		// The API and the worker start together: the other one may have written the row since the probe.
		const written = await featureId(queryRunner, dialect);
		if (!written) {
			throw error;
		}
		return written;
	}
	return featureId(queryRunner, dialect);
}

/** Gives each live tenant without a tenant-wide toggle of the feature a toggle that is off. */
async function switchOffForTenants(queryRunner: QueryRunner, dialect: MigrationDialect, feature: string): Promise<void> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const [featureParameter] = parameters(dialect, 1);
	const tenants: Array<{ tenantId: string }> = await queryRunner.query(
		`SELECT ${q('t')}.${q('id')} AS ${q('tenantId')} FROM ${q('tenant')} ${q('t')} WHERE ${q('t')}.${q('deletedAt')} IS NULL AND NOT EXISTS (SELECT 1 FROM ${q('feature_organization')} ${q('fo')} WHERE ${q('fo')}.${q('featureId')} = ${featureParameter} AND ${q('fo')}.${q('tenantId')} = ${q('t')}.${q('id')} AND ${q('fo')}.${q('organizationId')} IS NULL AND ${q('fo')}.${q('deletedAt')} IS NULL)`,
		[feature]
	);
	const columns = ['id', 'tenantId', 'featureId', 'isEnabled'].map(q).join(', ');
	const values = [...parameters(dialect, 3), OFF[dialect]].join(', ');
	for (const { tenantId } of tenants) {
		await queryRunner.query(`INSERT INTO ${q('feature_organization')} (${columns}) VALUES (${values})`, [
			randomUUID(),
			tenantId,
			feature
		]);
	}
}

/**
 * Gives an existing installation the `FEATURE_HUBSTAFF_SYNC_RUNS` catalogue row, and each of its live tenants a
 * tenant-wide toggle that is off.
 *
 * An installation that exists already seeded its catalogue before the feature existed: without the row Settings →
 * Features has nothing to switch on. Without a toggle Settings → Features would show the feature on while the guard
 * reads it off, so each tenant without a tenant-wide toggle gets one that is off; a toggle a tenant set is left as it
 * is. Running `up` again writes nothing.
 */
export class SeedHubstaffSyncRunsFeature1791000095320 implements MigrationInterface {
	name = 'SeedHubstaffSyncRunsFeature1791000095320';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, HUBSTAFF_MIGRATION_LOCK);
		await withDatabaseScopedMysqlLock(queryRunner, HUBSTAFF_MIGRATION_LOCK, async () => {
			const feature = await ensureFeatureRow(queryRunner, dialect);
			await switchOffForTenants(queryRunner, dialect, feature);
		});
	}

	public async down(): Promise<void> {
		// Changes nothing: on a fresh installation the platform's feature seed writes this row, and administrators set
		// toggles for it afterwards. Neither can be told apart from what `up` wrote, so removing them would take a
		// catalogue row and tenant choices this migration does not own.
	}
}
