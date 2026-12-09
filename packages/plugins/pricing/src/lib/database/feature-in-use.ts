import { randomUUID } from 'node:crypto';
import { QueryRunner } from 'typeorm';
import { MigrationDialect } from '@gauzy/core';
import { parameterAt, quoterFor } from './pricing-migration-sql';

/** Quotes a table or column name for the dialect a statement runs on. */
export type Quote = (name: string) => string;

/** Rows of one table that show a tenant uses a capability. */
export interface ITenantEvidence {
	/** The table whose rows count; a table this installation lacks shows nothing. */
	readonly table: string;
	/** Narrows the rows that count, written against the alias `held`; every row counts without one. */
	readonly condition?: (q: Quote) => string;
}

/** A feature code a data step keeps on for every tenant that uses what it gates. */
export interface IFeatureInUse {
	/** The code as text: a data step writes the value it shipped with, whatever the constants say later. */
	readonly code: string;
	readonly evidence: readonly ITenantEvidence[];
	/**
	 * Whether the catalogue switches the code on for a new tenant. Every live tenant still without a tenant-wide
	 * toggle gets one in that state: a missing row resolves as off, while Settings > Features shows it as on.
	 */
	readonly onByDefault: boolean;
}

/**
 * Keeps a feature code on, before a route starts reading it, for every tenant that uses what it gates.
 *
 * Each stored toggle of such a tenant, tenant-wide and per organization, is switched on, and a tenant-wide one is
 * written where the tenant has none. Soft-deleted rows count as use, because the recover routes bring them back;
 * a soft-deleted toggle is left alone, because the resolution never reads it. A tenant that uses nothing keeps
 * its stored toggles as they are, and a live one without a tenant-wide toggle gets one at the catalogue default.
 */
export async function keepFeatureOnForTenantsUsingIt(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	feature: IFeatureInUse
): Promise<void> {
	const tenantsUsingIt = await tenantsUsingItQuery(queryRunner, dialect, feature.evidence);

	const q = quoterFor(dialect);

	for (const featureId of await catalogueIdsOf(queryRunner, dialect, feature.code)) {
		if (tenantsUsingIt) {
			await switchOnStoredToggles(queryRunner, dialect, featureId, tenantsUsingIt);
			await addTenantWideToggles(
				queryRunner,
				dialect,
				featureId,
				`${q('tenant')}.${q('id')} IN (${tenantsUsingIt})`,
				true
			);
		}
		await addTenantWideToggles(queryRunner, dialect, featureId, liveTenant(q), feature.onByDefault);
	}
}

/**
 * Gives every live tenant without a live tenant-wide toggle of a code one in the given state; a toggle already
 * stored, at either scope and in either state, is left as it is.
 */
export async function addTenantWideTogglesForLiveTenants(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	code: string,
	isEnabled: boolean
): Promise<void> {
	const q = quoterFor(dialect);

	for (const featureId of await catalogueIdsOf(queryRunner, dialect, code)) {
		await addTenantWideToggles(queryRunner, dialect, featureId, liveTenant(q), isEnabled);
	}
}

function liveTenant(q: Quote): string {
	return `${q('tenant')}.${q('deletedAt')} IS NULL`;
}

/** The ids of the live catalogue rows of a code; the toggles hang off them. */
async function catalogueIdsOf(queryRunner: QueryRunner, dialect: MigrationDialect, code: string): Promise<string[]> {
	const q = quoterFor(dialect);
	const rows: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${q('id')} FROM ${q('feature')} WHERE ${q('code')} = ${parameterAt(dialect, 1)} AND ${q('deletedAt')} IS NULL`,
		[code]
	);
	return rows.map((row) => row.id);
}

/** Selects the id of each tenant holding a row of the evidence, or is null when none of its tables exists. */
async function tenantsUsingItQuery(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	evidence: readonly ITenantEvidence[]
): Promise<string | null> {
	const q = quoterFor(dialect);
	const selects: string[] = [];

	for (const held of evidence) {
		if (!(await queryRunner.hasTable(held.table))) {
			continue;
		}
		const conditions = [`${q('held')}.${q('tenantId')} IS NOT NULL`];
		if (held.condition) {
			conditions.push(`(${held.condition(q)})`);
		}
		selects.push(
			`SELECT ${q('held')}.${q('tenantId')} FROM ${q(held.table)} ${q('held')} WHERE ${conditions.join(' AND ')}`
		);
	}

	if (selects.length === 0) {
		return null;
	}
	return selects.join(' UNION ');
}

async function switchOnStoredToggles(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	featureId: string,
	tenantsUsingIt: string
): Promise<void> {
	const q = quoterFor(dialect);
	await queryRunner.query(
		`UPDATE ${q('feature_organization')} SET ${q('isEnabled')} = TRUE, ${q('updatedAt')} = CURRENT_TIMESTAMP ` +
			`WHERE ${q('featureId')} = ${parameterAt(dialect, 1)} AND ${q('isEnabled')} = FALSE ` +
			`AND ${q('deletedAt')} IS NULL AND ${q('tenantId')} IN (${tenantsUsingIt})`,
		[featureId]
	);
}

/** Writes a tenant-wide toggle in the given state for each tenant the condition selects that has no live one. */
async function addTenantWideToggles(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	featureId: string,
	tenantCondition: string,
	isEnabled: boolean
): Promise<void> {
	const q = quoterFor(dialect);
	const tenantId = `${q('tenant')}.${q('id')}`;
	const hasTenantWideToggle =
		`SELECT 1 FROM ${q('feature_organization')} ${q('toggle')} ` +
		`WHERE ${q('toggle')}.${q('featureId')} = ${parameterAt(dialect, 1)} AND ${q('toggle')}.${q('tenantId')} = ${tenantId} ` +
		`AND ${q('toggle')}.${q('organizationId')} IS NULL AND ${q('toggle')}.${q('deletedAt')} IS NULL`;
	const tenants: Array<{ tenantId: string }> = await queryRunner.query(
		`SELECT ${tenantId} AS ${q('tenantId')} FROM ${q('tenant')} ` +
			`WHERE ${tenantCondition} AND NOT EXISTS (${hasTenantWideToggle})`,
		[featureId]
	);

	const columns = ['id', 'tenantId', 'featureId'].map(q).join(', ');
	const values = [1, 2, 3].map((position) => parameterAt(dialect, position)).join(', ');
	for (const tenant of tenants) {
		await queryRunner.query(
			`INSERT INTO ${q('feature_organization')} (${columns}, ${q('isEnabled')}) VALUES (${values}, ${booleanLiteral(isEnabled)})`,
			[randomUUID(), tenant.tenantId, featureId]
		);
	}
}

function booleanLiteral(value: boolean): string {
	if (value) {
		return 'TRUE';
	}
	return 'FALSE';
}
