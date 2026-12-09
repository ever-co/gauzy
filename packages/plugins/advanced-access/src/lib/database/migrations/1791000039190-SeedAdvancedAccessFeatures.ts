import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import { MigrationDialect, quoteIdentifierFor } from '@gauzy/core';
import { ADVANCED_ACCESS_FEATURE_ROWS, IAdvancedAccessFeatureRow } from '../../advanced-access.features';
import { startAdvancedAccessMigration, withAdvancedAccessMysqlLock } from '../advanced-access-migration-start';

const FEATURE_COLUMNS = ['id', 'name', 'code', 'description', 'image', 'link', 'status', 'icon'];
const TOGGLE_COLUMNS = ['id', 'tenantId', 'featureId'];

/** A live tenant that has no live tenant-wide toggle for one of the features. */
interface IMissingToggle {
	tenantId: string;
	featureId: string;
}

/** The SQL of one dialect: its quoting, its positional parameters and the stored form of `false`. */
class FeatureSeedSql {
	constructor(private readonly dialect: MigrationDialect) {}

	quote(identifier: string): string {
		return quoteIdentifierFor(this.dialect, identifier);
	}

	/** A column of a table alias, both quoted. */
	qualified(alias: string, identifier: string): string {
		return `${this.quote(alias)}.${this.quote(identifier)}`;
	}

	/** The parameters at positions `first` to `first + count - 1`. */
	placeholders(first: number, count: number): string[] {
		const positions = Array.from({ length: count }, (_unused, offset) => first + offset);
		return positions.map((position) => this.placeholder(position));
	}

	get disabled(): string {
		if (this.dialect === 'postgres') {
			return 'false';
		}
		return '0';
	}

	private placeholder(position: number): string {
		if (this.dialect === 'postgres') {
			return `$${position}`;
		}
		return '?';
	}
}

/**
 * Gives an existing installation the catalogue rows of `FEATURE_ADVANCED_ACCESS`, `FEATURE_ACCESS_RECORD_RULES`,
 * `FEATURE_ACCESS_DIRECTORY` and `FEATURE_ACCESS_PRIVACY`, and each of its live tenants a disabled tenant-wide toggle
 * for each of them.
 *
 * A fresh installation gets the rows from the core feature catalogue, but an existing one ran the core feature seed
 * before these codes were in it: without a row the feature guard reads the feature as off and Settings > Features has
 * nothing to switch on. Settings > Features shows a code without a toggle row as on while the guard reads it off, so
 * each live tenant without a live tenant-wide toggle gets a disabled one; a toggle a tenant already has stays as it
 * is. A tenant created later gets its four toggles, off, when the platform creates it.
 */
export class SeedAdvancedAccessFeatures1791000039190 implements MigrationInterface {
	name = 'SeedAdvancedAccessFeatures1791000039190';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = await startAdvancedAccessMigration(queryRunner);
		const sql = new FeatureSeedSql(dialect);
		await withAdvancedAccessMysqlLock(queryRunner, () => this.seed(queryRunner, sql));
	}

	public async down(): Promise<void> {
		// Changes nothing: on a fresh installation the core feature seed wrote these rows, and administrators set their
		// toggles afterwards. Neither can be told apart from what `up` wrote, so removing them would take catalogue rows
		// and tenant choices this migration does not own.
	}

	/** Writes each missing catalogue row, then a disabled toggle for every tenant that has none. */
	private async seed(queryRunner: QueryRunner, sql: FeatureSeedSql): Promise<void> {
		for (const row of ADVANCED_ACCESS_FEATURE_ROWS) {
			await this.insertRowWhenAbsent(queryRunner, sql, row);
		}
		const missing = await this.missingToggles(queryRunner, sql);
		for (const toggle of missing) {
			await this.insertDisabledToggle(queryRunner, sql, toggle);
		}
	}

	private async insertRowWhenAbsent(
		queryRunner: QueryRunner,
		sql: FeatureSeedSql,
		row: IAdvancedAccessFeatureRow
	): Promise<void> {
		const found: unknown[] = await queryRunner.query(
			`SELECT ${sql.quote('id')} FROM ${sql.quote('feature')} WHERE ${sql.quote('code')} = ${sql.placeholders(1, 1)[0]}`,
			[row.code]
		);
		if (found.length > 0) {
			return;
		}
		const columns = FEATURE_COLUMNS.map((column) => sql.quote(column)).join(', ');
		const values = sql.placeholders(1, FEATURE_COLUMNS.length).join(', ');
		const parameters = [
			randomUUID(),
			row.name,
			row.code,
			row.description,
			row.image,
			row.link,
			row.status,
			row.icon
		];
		await queryRunner.query(`INSERT INTO ${sql.quote('feature')} (${columns}) VALUES (${values})`, parameters);
	}

	/** Each pair of a live tenant and one of the features for which no live tenant-wide toggle exists. */
	private missingToggles(queryRunner: QueryRunner, sql: FeatureSeedSql): Promise<IMissingToggle[]> {
		const codes = ADVANCED_ACCESS_FEATURE_ROWS.map((row) => row.code);
		const codeList = sql.placeholders(1, codes.length).join(', ');
		const sameTenant = `${sql.qualified('fo', 'tenantId')} = ${sql.qualified('t', 'id')}`;
		const sameFeature = `${sql.qualified('fo', 'featureId')} = ${sql.qualified('f', 'id')}`;
		const tenantWide = `${sql.qualified('fo', 'organizationId')} IS NULL`;
		const liveToggle = `${sql.qualified('fo', 'deletedAt')} IS NULL`;
		const toggles = `${sql.quote('feature_organization')} ${sql.quote('fo')}`;
		const existing = `SELECT 1 FROM ${toggles} WHERE ${sameTenant} AND ${sameFeature} AND ${tenantWide} AND ${liveToggle}`;
		const pairs = `${sql.quote('tenant')} ${sql.quote('t')} CROSS JOIN ${sql.quote('feature')} ${sql.quote('f')}`;
		const liveTenant = `${sql.qualified('t', 'deletedAt')} IS NULL`;
		const ownCodes = `${sql.qualified('f', 'code')} IN (${codeList})`;
		const selected = `${sql.qualified('t', 'id')} AS ${sql.quote('tenantId')}, ${sql.qualified('f', 'id')} AS ${sql.quote('featureId')}`;
		return queryRunner.query(
			`SELECT ${selected} FROM ${pairs} WHERE ${liveTenant} AND ${ownCodes} AND NOT EXISTS (${existing})`,
			codes
		);
	}

	private async insertDisabledToggle(
		queryRunner: QueryRunner,
		sql: FeatureSeedSql,
		toggle: IMissingToggle
	): Promise<void> {
		const columns = [...TOGGLE_COLUMNS, 'isEnabled'].map((column) => sql.quote(column)).join(', ');
		const values = [...sql.placeholders(1, TOGGLE_COLUMNS.length), sql.disabled].join(', ');
		await queryRunner.query(`INSERT INTO ${sql.quote('feature_organization')} (${columns}) VALUES (${values})`, [
			randomUUID(),
			toggle.tenantId,
			toggle.featureId
		]);
	}
}
