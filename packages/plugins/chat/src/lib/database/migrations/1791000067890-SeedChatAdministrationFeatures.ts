import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import { withDatabaseScopedMysqlLock } from '@gauzy/core';
import { CHAT_ADMINISTRATION_FEATURE_ROWS, IChatFeatureRow } from '../../chat.features';
import { ChatDialect, dialectOf, lockMigrations, param, q } from '../migration-helpers';

/** The MySQL lock of this seed: MySQL has no advisory lock of a transaction, which `lockMigrations` takes on Postgres. */
const SEED_LOCK = 'gauzy-chat:migrations';

/**
 * Gives an existing installation the catalogue rows of `FEATURE_CHAT_ADMINISTRATION` and
 * `FEATURE_TEAMS_COLLABORATION_CLIENTS`, and each of its live tenants a disabled tenant-wide toggle for each.
 *
 * A fresh installation gets the rows from the core feature catalogue, but an existing one ran the core feature seed
 * before these codes were in it: without a row the feature guard reads the feature as off and Settings > Features has
 * nothing to switch on. Settings > Features shows a code without a toggle row as on while the guard reads it off, so
 * each live tenant without a live tenant-wide toggle gets a disabled one; a toggle a tenant already has stays as it is.
 *
 * Running it again writes nothing: a row and a toggle are written only where they are missing.
 */
export class SeedChatAdministrationFeatures1791000067890 implements MigrationInterface {
	name = 'SeedChatAdministrationFeatures1791000067890';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner);
		await withDatabaseScopedMysqlLock(queryRunner, SEED_LOCK, async () => {
			for (const row of CHAT_ADMINISTRATION_FEATURE_ROWS) {
				const featureId = await ensureFeatureRow(queryRunner, row);
				await disableWhereUnset(queryRunner, featureId);
			}
		});
	}

	public async down(): Promise<void> {
		// Changes nothing: on a fresh installation the core feature seed wrote these rows, and administrators set their
		// toggles afterwards. Neither can be told apart from what `up` wrote, so removing them would take catalogue rows
		// and tenant choices this migration does not own.
	}
}

/** The id of the feature's catalogue row, written first where it is missing. */
async function ensureFeatureRow(queryRunner: QueryRunner, row: IChatFeatureRow): Promise<string> {
	const d = dialectOf(queryRunner);
	const found: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${q(d, 'id')} FROM ${q(d, 'feature')} WHERE ${q(d, 'code')} = ${param(d, 1)}`,
		[row.code]
	);
	if (found.length) return found[0].id;
	const id = randomUUID();
	await insert(queryRunner, 'feature', { id, ...row });
	return id;
}

/** Writes a disabled tenant-wide toggle for every live tenant that has no live one for the feature. */
async function disableWhereUnset(queryRunner: QueryRunner, featureId: string): Promise<void> {
	const d = dialectOf(queryRunner);
	const tenant = (column: string) => `${q(d, 't')}.${q(d, column)}`;
	const toggle = (column: string) => `${q(d, 'fo')}.${q(d, column)}`;
	const toggles =
		`SELECT 1 FROM ${q(d, 'feature_organization')} ${q(d, 'fo')} WHERE ${toggle('tenantId')} = ${tenant('id')} ` +
		`AND ${toggle('featureId')} = ${param(d, 1)} AND ${toggle('organizationId')} IS NULL AND ${toggle('deletedAt')} IS NULL`;
	const tenants: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${tenant('id')} AS ${q(d, 'id')} FROM ${q(d, 'tenant')} ${q(d, 't')} WHERE ${tenant('deletedAt')} IS NULL AND NOT EXISTS (${toggles})`,
		[featureId]
	);
	for (const { id: tenantId } of tenants) {
		await insert(queryRunner, 'feature_organization', {
			id: randomUUID(),
			tenantId,
			featureId,
			isEnabled: disabled(d)
		});
	}
}

/** `false` as the driver binds it: SQLite takes no boolean. */
function disabled(dialect: ChatDialect): boolean | number {
	return dialect === 'postgres' ? false : 0;
}

/** Inserts one row: constant column names, bound values. */
async function insert(queryRunner: QueryRunner, table: string, row: object): Promise<void> {
	const d = dialectOf(queryRunner);
	const columns = Object.keys(row);
	await queryRunner.query(
		`INSERT INTO ${q(d, table)} (${columns.map((column) => q(d, column)).join(', ')}) VALUES (${columns.map((_column, index) => param(d, index + 1)).join(', ')})`,
		Object.values(row)
	);
}
