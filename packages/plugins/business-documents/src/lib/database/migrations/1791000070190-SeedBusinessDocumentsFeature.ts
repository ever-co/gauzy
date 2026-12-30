import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import { MigrationDialect, quoteIdentifierFor, withDatabaseScopedMysqlLock } from '@gauzy/core';
import {
	BUSINESS_DOCUMENTS_MIGRATION_LOCK,
	startBusinessDocumentsMigration
} from '../business-documents-migration-start';

/** The catalogue row of `FEATURE_BUSINESS_DOCUMENTS`, as the fresh-install seed writes it. */
export const BUSINESS_DOCUMENTS_FEATURE_ROW = {
	name: 'Business documents',
	code: 'FEATURE_BUSINESS_DOCUMENTS',
	description: 'Numbering series, document flow, change sets, recurrence and bulk runs for business documents.',
	image: null,
	link: 'pages/settings/numbering',
	status: 'info',
	icon: 'file-text-outline'
} as const;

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
 * Gives an existing installation the `FEATURE_BUSINESS_DOCUMENTS` catalogue row, and every live tenant a disabled
 * tenant-wide toggle.
 *
 * An installation that exists already ran the core feature seed before this code was in the catalogue, so it has
 * no row, and without one Settings > Features shows nothing to switch on. The server reads a missing toggle as off,
 * but Settings > Features shows a feature with no disabled toggle as on, so each live tenant without a tenant-wide
 * toggle gets a disabled one: both then read off until an administrator switches it on. A fresh installation gets
 * the row from the core seed first, and its tenants get their toggles when they are created.
 */
export class SeedBusinessDocumentsFeature1791000070190 implements MigrationInterface {
	name = 'SeedBusinessDocumentsFeature1791000070190';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const dialect = await startBusinessDocumentsMigration(queryRunner);
		// Two instances upgrading one MySQL database would both find no row and both insert one: `feature.code`
		// has no unique index. PostgreSQL already waits on the set's lock, and SQLite has one writer.
		await withDatabaseScopedMysqlLock(queryRunner, BUSINESS_DOCUMENTS_MIGRATION_LOCK, async () => {
			const featureId = await this.ensureRow(queryRunner, dialect);
			await this.disableForTenantsWithoutToggle(queryRunner, dialect, featureId);
		});
	}

	/**
	 * Changes nothing. The row and the toggles this migration wrote cannot be told apart from the ones the core
	 * feature seed writes on a fresh installation or from the toggles administrators set later, so removing them would
	 * take away a flag and every choice made about it.
	 */
	public async down(_queryRunner: QueryRunner): Promise<void> {
		return;
	}

	/** The id of the catalogue row, written first when the installation has none. */
	private async ensureRow(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string> {
		const existing = await this.rowId(queryRunner, dialect);
		if (existing !== null) {
			return existing;
		}
		const row = BUSINESS_DOCUMENTS_FEATURE_ROW;
		const id = randomUUID();
		const columns = FEATURE_COLUMNS.map((column) => quoteIdentifierFor(dialect, column)).join(', ');
		const values = FEATURE_COLUMNS.map((_column, index) => placeholder(dialect, index + 1)).join(', ');
		const table = quoteIdentifierFor(dialect, 'feature');
		const parameters = [id, row.name, row.code, row.description, row.image, row.link, row.status, row.icon];
		await queryRunner.query(`INSERT INTO ${table} (${columns}) VALUES (${values})`, parameters);
		return id;
	}

	/** Writes a disabled tenant-wide toggle for each live tenant that has no live one. */
	private async disableForTenantsWithoutToggle(
		queryRunner: QueryRunner,
		dialect: MigrationDialect,
		featureId: string
	): Promise<void> {
		const q = (name: string) => quoteIdentifierFor(dialect, name);
		const toggle = `${q('feature_organization')} ${q('fo')}`;
		const tenants: Array<{ tenantId: string }> = await queryRunner.query(
			`SELECT ${q('t')}.${q('id')} AS ${q('tenantId')} FROM ${q('tenant')} ${q('t')}
			 WHERE ${q('t')}.${q('deletedAt')} IS NULL
			   AND NOT EXISTS (
				SELECT 1 FROM ${toggle}
				WHERE ${q('fo')}.${q('featureId')} = ${placeholder(dialect, 1)}
				  AND ${q('fo')}.${q('tenantId')} = ${q('t')}.${q('id')}
				  AND ${q('fo')}.${q('organizationId')} IS NULL
				  AND ${q('fo')}.${q('deletedAt')} IS NULL
			   )`,
			[featureId]
		);
		const columns = ['id', 'tenantId', 'featureId', 'isEnabled'].map(q).join(', ');
		const values = [1, 2, 3].map((position) => placeholder(dialect, position));
		const disabled = disabledLiteral(dialect);
		for (const { tenantId } of tenants) {
			await queryRunner.query(
				`INSERT INTO ${q('feature_organization')} (${columns}) VALUES (${values.join(', ')}, ${disabled})`,
				[randomUUID(), tenantId, featureId]
			);
		}
	}

	private async rowId(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string | null> {
		const id = quoteIdentifierFor(dialect, 'id');
		const feature = quoteIdentifierFor(dialect, 'feature');
		const code = quoteIdentifierFor(dialect, 'code');
		const rows: Array<{ id: string }> = await queryRunner.query(
			`SELECT ${id} FROM ${feature} WHERE ${code} = ${placeholder(dialect, 1)}`,
			[BUSINESS_DOCUMENTS_FEATURE_ROW.code]
		);
		if (rows.length === 0) {
			return null;
		}
		return rows[0].id;
	}
}
