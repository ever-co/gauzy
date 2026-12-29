import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { randomUUID } from 'node:crypto';
import { FeatureEnum } from '@gauzy/contracts';
import { isFeatureEnabledByDefault } from '../../feature/feature-default-state';
import {
	lockMigrations,
	migrationDialect,
	MigrationDialect,
	quoteIdentifierFor,
	withDatabaseScopedMysqlLock
} from '../migration-helpers';

const LOCK_KEY = 'gauzy-core:migrations';

/**
 * The catalogue row of the drive feature, as the fresh-install seed writes it from the default feature list. Stated
 * here, not read from that list, so what this migration writes never changes after it shipped.
 */
export const DRIVE_FEATURE_ROW = {
	name: 'Drive',
	code: FeatureEnum.FEATURE_DRIVE,
	description:
		'Drive for the Documents hub: large uploads, folder sharing, public links, file versions, trash and quotas',
	image: 'documents.png',
	link: 'pages/documents',
	status: 'info',
	icon: 'hard-drive-outline'
} as const;

const FEATURE_COLUMNS = ['name', 'code', 'description', 'image', 'link', 'status', 'icon'] as const;

/** `false` as each dialect stores a boolean. */
const OFF: Readonly<Record<MigrationDialect, string>> = { postgres: 'false', mysql: '0', sqlite: '0' };

/** The names and positional parameters of one dialect. */
class Sql {
	constructor(private readonly dialect: MigrationDialect) {}

	get off(): string {
		return OFF[this.dialect];
	}

	name(...path: string[]): string {
		return path.map((part) => quoteIdentifierFor(this.dialect, part)).join('.');
	}

	names(columns: readonly string[]): string {
		return columns.map((column) => this.name(column)).join(', ');
	}

	parameter(position: number): string {
		return this.dialect === 'postgres' ? `$${position}` : '?';
	}

	parameters(count: number): string {
		return Array.from({ length: count }, (_unused, index) => this.parameter(index + 1)).join(', ');
	}
}

/** The id of the feature's catalogue row, written first when it is missing. */
async function ensureFeatureRow(queryRunner: QueryRunner, sql: Sql): Promise<string> {
	const rows: Array<{ id: string }> = await queryRunner.query(
		`SELECT ${sql.name('id')} FROM ${sql.name('feature')} WHERE ${sql.name('code')} = ${sql.parameter(1)}`,
		[DRIVE_FEATURE_ROW.code]
	);
	if (rows.length > 0) {
		return rows[0].id;
	}
	const id = randomUUID();
	const columns = ['id', ...FEATURE_COLUMNS];
	await queryRunner.query(
		`INSERT INTO ${sql.name('feature')} (${sql.names(columns)}) VALUES (${sql.parameters(columns.length)})`,
		[id, ...FEATURE_COLUMNS.map((column) => DRIVE_FEATURE_ROW[column])]
	);
	return id;
}

/** The live tenants without a live tenant-wide toggle of the feature. */
async function tenantsWithoutToggle(queryRunner: QueryRunner, sql: Sql, featureId: string): Promise<string[]> {
	const toggle =
		`SELECT 1 FROM ${sql.name('feature_organization')} ${sql.name('fo')}` +
		` WHERE ${sql.name('fo', 'featureId')} = ${sql.parameter(1)}` +
		` AND ${sql.name('fo', 'tenantId')} = ${sql.name('t', 'id')}` +
		` AND ${sql.name('fo', 'organizationId')} IS NULL AND ${sql.name('fo', 'deletedAt')} IS NULL`;
	const tenants: Array<{ tenantId: string }> = await queryRunner.query(
		`SELECT ${sql.name('t', 'id')} AS ${sql.name('tenantId')} FROM ${sql.name('tenant')} ${sql.name('t')}` +
			` WHERE ${sql.name('t', 'deletedAt')} IS NULL AND NOT EXISTS (${toggle})`,
		[featureId]
	);
	return tenants.map(({ tenantId }) => tenantId);
}

/** Gives each live tenant without a tenant-wide toggle of the feature a toggle that is off. */
async function switchOffForTenants(queryRunner: QueryRunner, sql: Sql, featureId: string): Promise<void> {
	const columns = sql.names(['id', 'tenantId', 'featureId', 'isEnabled']);
	for (const tenantId of await tenantsWithoutToggle(queryRunner, sql, featureId)) {
		await queryRunner.query(
			`INSERT INTO ${sql.name('feature_organization')} (${columns}) VALUES (${sql.parameters(3)}, ${sql.off})`,
			[randomUUID(), tenantId, featureId]
		);
	}
}

/**
 * Gives an existing installation the `FEATURE_DRIVE` catalogue row, off for every tenant.
 *
 * The fresh-install seed writes every catalogue row from the default feature list, but an installation that exists
 * already seeded its catalogue before this feature. Without the row Settings → Features has nothing to switch on.
 *
 * While the feature is off by default (the deployment does not set `FEATURE_DRIVE=true`), each live tenant without a
 * tenant-wide toggle gets one that is off. Without it Settings → Features would show the feature on, as it shows every
 * feature without a toggle, while the server reads it off. A toggle a tenant set is left as it is. A deployment that
 * sets the flag has the feature on by default, on the page and on the server: no toggle is written.
 *
 * Runs again harmlessly on every dialect: the row is inserted only when the code is absent, and a toggle only for a
 * tenant without one. The work runs under the core migration lock (PostgreSQL) or the database's named lock (MySQL),
 * so an API and a worker that start together do it one after the other.
 */
export class SeedDriveFeature1791000046190 implements MigrationInterface {
	name = 'SeedDriveFeature1791000046190';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		await lockMigrations(queryRunner, LOCK_KEY);
		if (!(await queryRunner.hasTable('feature'))) {
			return;
		}
		const sql = new Sql(migrationDialect(queryRunner));
		await withDatabaseScopedMysqlLock(queryRunner, LOCK_KEY, async () => {
			const featureId = await ensureFeatureRow(queryRunner, sql);
			const offByDefault = !isFeatureEnabledByDefault(DRIVE_FEATURE_ROW.code);
			const hasToggles =
				(await queryRunner.hasTable('feature_organization')) && (await queryRunner.hasTable('tenant'));
			if (offByDefault && hasToggles) {
				await switchOffForTenants(queryRunner, sql, featureId);
			}
		});
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, LOCK_KEY);
		if (!(await queryRunner.hasTable('feature'))) {
			return;
		}
		const sql = new Sql(migrationDialect(queryRunner));
		const ofDrive = `${sql.name('code')} = ${sql.parameter(1)}`;
		if (await queryRunner.hasTable('feature_organization')) {
			await queryRunner.query(
				`DELETE FROM ${sql.name('feature_organization')} WHERE ${sql.name('featureId')} IN` +
					` (SELECT ${sql.name('id')} FROM ${sql.name('feature')} WHERE ${ofDrive})`,
				[DRIVE_FEATURE_ROW.code]
			);
		}
		await queryRunner.query(`DELETE FROM ${sql.name('feature')} WHERE ${ofDrive}`, [DRIVE_FEATURE_ROW.code]);
	}
}
