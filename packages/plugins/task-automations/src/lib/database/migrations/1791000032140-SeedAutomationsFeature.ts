import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import {
	lockMigrations,
	MigrationDialect,
	migrationDialect,
	quoteIdentifierFor,
	withDatabaseScopedMysqlLock
} from '@gauzy/core';
import { AUTOMATIONS_FEATURE_ROW } from '../../task-automations.features';

/** The lock this seed takes, so two processes starting together write one row. */
export const AUTOMATIONS_FEATURE_LOCK = 'gauzy-automations:feature';

const FEATURE_COLUMNS = ['id', 'name', 'code', 'description', 'image', 'link', 'status', 'icon'];

/** `false` as a boolean column of the dialect stores it: SQLite and MySQL keep booleans as 0 and 1. */
function disabledLiteral(dialect: MigrationDialect): string {
	if (dialect === 'postgres') {
		return 'false';
	}
	return '0';
}

/** The positional parameter `position` (from 1) as the dialect writes it. */
function placeholder(dialect: MigrationDialect, position: number): string {
	if (dialect === 'postgres') {
		return `$${position}`;
	}
	return '?';
}

/**
 * Gives an existing installation the `FEATURE_AUTOMATIONS` catalogue row, and every live tenant a disabled tenant-wide
 * toggle.
 *
 * An installation that ran the core feature seed before this code was in the catalogue has no row, and without one
 * Settings > Features shows nothing to switch on. The server reads a missing toggle as off, but Settings > Features
 * shows a feature with no disabled toggle as on, so each live tenant without a tenant-wide toggle gets a disabled one:
 * both then read off until an administrator switches it on. A fresh installation gets the row from the core seed first,
 * and its tenants get their toggles when they are created.
 *
 * Listed by `TaskAutomationsPlugin`, so the row comes with the routes it opens.
 */
export class SeedAutomationsFeature1791000032140 implements MigrationInterface {
	name = 'SeedAutomationsFeature1791000032140';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, AUTOMATIONS_FEATURE_LOCK);
		// Two instances upgrading one MySQL database would both find no row and both insert one: `feature.code` has no
		// unique index. PostgreSQL already waits on the lock above, and SQLite has one writer.
		await withDatabaseScopedMysqlLock(queryRunner, AUTOMATIONS_FEATURE_LOCK, async () => {
			const featureId = await this.ensureRow(queryRunner, dialect);
			await this.disableForTenantsWithoutToggle(queryRunner, dialect, featureId);
		});
	}

	/**
	 * Changes nothing. The row and the toggles this migration wrote cannot be told apart from the ones the core feature
	 * seed writes on a fresh installation or from the toggles administrators set later, so removing them would take away
	 * a flag and every choice made about it.
	 */
	public async down(_queryRunner: QueryRunner): Promise<void> {
		return;
	}

	/** The id of the catalogue row, written first when the installation has none. */
	private async ensureRow(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string> {
		const q = (name: string) => quoteIdentifierFor(dialect, name);
		const row = AUTOMATIONS_FEATURE_ROW;
		const existing: Array<{ id: string }> = await queryRunner.query(
			`SELECT ${q('id')} FROM ${q('feature')} WHERE ${q('code')} = ${placeholder(dialect, 1)}`,
			[row.code]
		);
		if (existing.length > 0) {
			return existing[0].id;
		}
		const id = randomUUID();
		const columns = FEATURE_COLUMNS.map(q).join(', ');
		const values = FEATURE_COLUMNS.map((_column, index) => placeholder(dialect, index + 1)).join(', ');
		await queryRunner.query(`INSERT INTO ${q('feature')} (${columns}) VALUES (${values})`, [
			id,
			row.name,
			row.code,
			row.description,
			row.image,
			row.link,
			row.status,
			row.icon
		]);
		return id;
	}

	/** Writes a disabled tenant-wide toggle for each live tenant that has no live one. */
	private async disableForTenantsWithoutToggle(
		queryRunner: QueryRunner,
		dialect: MigrationDialect,
		featureId: string
	): Promise<void> {
		const q = (name: string) => quoteIdentifierFor(dialect, name);
		const tenants: Array<{ tenantId: string }> = await queryRunner.query(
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
		const columns = ['id', 'tenantId', 'featureId', 'isEnabled'].map(q).join(', ');
		const values = [1, 2, 3].map((position) => placeholder(dialect, position)).join(', ');
		for (const { tenantId } of tenants) {
			await queryRunner.query(
				`INSERT INTO ${q('feature_organization')} (${columns}) VALUES (${values}, ${disabledLiteral(dialect)})`,
				[randomUUID(), tenantId, featureId]
			);
		}
	}
}
