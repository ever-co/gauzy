import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import { MigrationDialect, quoteIdentifierFor } from '@gauzy/core';
import { AI_AGENTS_FEATURE_ROW } from '../../ai-agents.features';
import { startAiAgentsMigration, withAiAgentsMysqlLock } from '../ai-agents-migration-start';

const DISABLED: Readonly<Record<MigrationDialect, string>> = { postgres: 'false', mysql: '0', sqlite: '0' };

/** The statements of one dialect: its quoting and its positional parameters. */
class SeedStatements {
	constructor(readonly dialect: MigrationDialect) {}

	name(identifier: string): string {
		return quoteIdentifierFor(this.dialect, identifier);
	}

	names(identifiers: string[]): string {
		return identifiers.map((identifier) => this.name(identifier)).join(', ');
	}

	/** The parameters at positions 1 to `count`. */
	parameters(count: number): string {
		const positions = Array.from({ length: count }, (_unused, index) => index + 1);
		return positions.map((position) => (this.dialect === 'postgres' ? `$${position}` : '?')).join(', ');
	}
}

/** Writes the catalogue row unless it is there, and answers its id. */
async function ensureFeatureRow(queryRunner: QueryRunner, sql: SeedStatements): Promise<string> {
	const [existing]: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${sql.name('id')} FROM ${sql.name('feature')} WHERE ${sql.name('code')} = ${sql.parameters(1)}`,
		[AI_AGENTS_FEATURE_ROW.code]
	);
	if (existing) {
		return existing.id;
	}
	const row: Record<string, string | null> = { id: randomUUID(), ...AI_AGENTS_FEATURE_ROW };
	const columns = Object.keys(row);
	await queryRunner.query(
		`INSERT INTO ${sql.name('feature')} (${sql.names(columns)}) VALUES (${sql.parameters(columns.length)})`,
		Object.values(row)
	);
	return row['id'];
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
	const sameFeature = `${toggle}.${sql.name('featureId')} = ${sql.parameters(1)}`;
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
	const columns = sql.names(['id', 'tenantId', 'featureId', 'isEnabled']);
	await queryRunner.query(
		`INSERT INTO ${sql.name('feature_organization')} (${columns}) VALUES (${sql.parameters(3)}, ${DISABLED[sql.dialect]})`,
		[randomUUID(), tenantId, featureId]
	);
}

/**
 * Gives an existing installation the `FEATURE_AI_AGENTS` catalogue row, and each of its live tenants a disabled
 * tenant-wide toggle.
 *
 * A fresh installation gets the row from the core feature catalogue, but an existing one ran the core feature seed
 * before this plugin existed: without the row the feature guard reads the feature as off and Settings > Features has
 * nothing to switch on. Settings > Features shows a code without a toggle row as on while the guard reads it off, so
 * each live tenant without a live tenant-wide toggle gets a disabled one; a toggle a tenant already has stays as it is.
 */
export class SeedAiAgentsFeature1791000081190 implements MigrationInterface {
	name = 'SeedAiAgentsFeature1791000081190';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const sql = new SeedStatements(await startAiAgentsMigration(queryRunner));
		await withAiAgentsMysqlLock(queryRunner, () => this.seed(queryRunner, sql));
	}

	public async down(): Promise<void> {
		// Changes nothing: on a fresh installation the core feature seed wrote this row, and administrators set its
		// toggles afterwards. Neither can be told apart from what `up` wrote, so removing them would take a catalogue
		// row and tenant choices this migration does not own.
	}

	/** Writes the catalogue row when it is missing, then a disabled toggle for each tenant that has none. */
	private async seed(queryRunner: QueryRunner, sql: SeedStatements): Promise<void> {
		const featureId = await ensureFeatureRow(queryRunner, sql);
		const tenantIds = await tenantsWithoutToggle(queryRunner, sql, featureId);
		for (const tenantId of tenantIds) {
			await insertDisabledToggle(queryRunner, sql, featureId, tenantId);
		}
	}
}
