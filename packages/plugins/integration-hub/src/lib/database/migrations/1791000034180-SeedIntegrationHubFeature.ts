import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import { INTEGRATION_HUB_FEATURE_ROW } from '../../integration-hub.features';
import { startIntegrationHubMigration } from '../integration-hub-migration-start';
import { SeedStatements, liveTenantIdsWithout, runDataStep } from '../integration-hub-seed-statements';

const FEATURE_COLUMNS = ['id', 'name', 'code', 'description', 'image', 'link', 'status', 'icon'];

/** The id of the feature's catalogue row, or none while the catalogue lacks it. */
async function findFeatureId(queryRunner: QueryRunner, sql: SeedStatements): Promise<string | undefined> {
	const rows: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${sql.name('id')} FROM ${sql.name('feature')} WHERE ${sql.name('code')} = ${sql.parameter(1)}`,
		[INTEGRATION_HUB_FEATURE_ROW.code]
	);
	return rows[0]?.id;
}

async function insertFeatureRow(queryRunner: QueryRunner, sql: SeedStatements): Promise<void> {
	const columns = FEATURE_COLUMNS.map((column) => sql.name(column)).join(', ');
	const values = sql.parameters(FEATURE_COLUMNS.length);
	const { name, code, description, image, link, status, icon } = INTEGRATION_HUB_FEATURE_ROW;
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
	try {
		await insertFeatureRow(queryRunner, sql);
	} catch (error) {
		// The API and the worker start together: the other one may have written the row since the probe.
		const writtenMeanwhile = await findFeatureId(queryRunner, sql);
		if (!writtenMeanwhile) {
			throw error;
		}
		return writtenMeanwhile;
	}
	return findFeatureId(queryRunner, sql);
}

/** The live tenants that have no live tenant-wide toggle row for the feature. */
function tenantsWithoutToggle(queryRunner: QueryRunner, sql: SeedStatements, featureId: string): Promise<string[]> {
	const sameFeature = `${sql.column('existing', 'featureId')} = ${sql.parameter(1)}`;
	return liveTenantIdsWithout(queryRunner, sql, 'feature_organization', sameFeature, [featureId]);
}

async function insertDisabledToggle(
	queryRunner: QueryRunner,
	sql: SeedStatements,
	featureId: string,
	tenantId: string
): Promise<void> {
	const columns = ['id', 'tenantId', 'featureId', 'isEnabled'].map((column) => sql.name(column)).join(', ');
	const values = `${sql.parameters(3)}, ${sql.falseLiteral}`;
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
 * Gives an existing installation the `FEATURE_INTEGRATION_HUB` catalogue row, and each of its live tenants a disabled
 * tenant-wide toggle.
 *
 * A fresh installation gets the row from the core feature catalogue, but an existing one ran the core feature seed
 * before this plugin existed: without the row the feature guard reads the feature as off and Settings > Features has
 * nothing to switch on. Settings > Features shows a code without a toggle row as on while the guard reads it off, so
 * each live tenant without a live tenant-wide toggle gets a disabled one; a toggle a tenant already has stays as it is.
 */
export class SeedIntegrationHubFeature1791000034180 implements MigrationInterface {
	name = 'SeedIntegrationHubFeature1791000034180';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = await startIntegrationHubMigration(queryRunner);
		const sql = new SeedStatements(dialect);
		await runDataStep(queryRunner, sql, () => seedFeature(queryRunner, sql));
	}

	public async down(): Promise<void> {
		// Changes nothing: on a fresh installation the core feature seed wrote this row, and administrators set its
		// toggles afterwards. Neither can be told apart from what `up` wrote, so removing them would take a catalogue
		// row and tenant choices this migration does not own.
	}
}
