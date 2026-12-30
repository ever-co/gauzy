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
 * The catalogue row of the time tracking controls feature, as the fresh-install seed writes it from the default
 * feature list. Stated here, not read from that list, so what this migration writes never changes after it shipped.
 */
export const TIME_TRACKING_CONTROLS_FEATURE_ROW = {
	name: 'Time Tracking Controls',
	code: FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS,
	description: 'Organization settings: time under the task project, the web timer, activity measurement',
	image: 'time-tracking-timesheet.png',
	link: 'organizations',
	status: 'primary',
	icon: 'clock-outline'
} as const;

/** A positional parameter in the dialect's own form. */
const param = (dialect: MigrationDialect, n: number): string => (dialect === 'postgres' ? `$${n}` : '?');

/** `false` as each dialect stores a boolean. */
const OFF: Readonly<Record<MigrationDialect, string>> = { postgres: 'false', mysql: '0', sqlite: '0' };

/** Gives each live tenant without a tenant-wide toggle of the feature a toggle that is off. */
async function switchOffForTenants(queryRunner: QueryRunner, dialect: MigrationDialect, featureId: string) {
	const c = (name: string) => quoteIdentifierFor(dialect, name);
	const fo = (name: string) => `${c('fo')}.${c(name)}`;
	const toggled =
		`SELECT 1 FROM ${c('feature_organization')} ${c('fo')} WHERE ${fo('featureId')} = ${param(dialect, 1)}` +
		` AND ${fo('tenantId')} = ${c('t')}.${c('id')}` +
		` AND ${fo('organizationId')} IS NULL AND ${fo('deletedAt')} IS NULL`;
	const tenants: Array<{ tenantId: string }> = await queryRunner.query(
		`SELECT ${c('t')}.${c('id')} AS ${c('tenantId')} FROM ${c('tenant')} ${c('t')}` +
			` WHERE ${c('t')}.${c('deletedAt')} IS NULL AND NOT EXISTS (${toggled})`,
		[featureId]
	);
	const columns = ['id', 'tenantId', 'featureId', 'isEnabled'].map(c).join(', ');
	const values = [param(dialect, 1), param(dialect, 2), param(dialect, 3), OFF[dialect]].join(', ');
	for (const { tenantId } of tenants) {
		await queryRunner.query(`INSERT INTO ${c('feature_organization')} (${columns}) VALUES (${values})`, [
			randomUUID(),
			tenantId,
			featureId
		]);
	}
}

/**
 * Gives an existing installation the `FEATURE_TIME_TRACKING_CONTROLS` catalogue row, off for every tenant.
 *
 * The fresh-install seed writes every catalogue row from the default feature list, but an installation that exists
 * already seeded its catalogue before this feature. Without the row Settings → Features has nothing to switch on.
 *
 * While the feature is off by default (the deployment does not set `FEATURE_TIME_TRACKING_CONTROLS=true`), each live
 * tenant without a tenant-wide toggle gets one that is off. Without it Settings → Features would show the feature on,
 * as it shows every feature without a toggle, while the server reads it off. A toggle a tenant set is left as it is.
 * A deployment that sets the flag has the feature on by default, on the page and on the server: no toggle is written.
 *
 * Runs again harmlessly on every dialect: the row is inserted only when the code is absent, and a toggle only for a
 * tenant without one. The work runs under the core migration lock (PostgreSQL) or the database's named lock (MySQL).
 */
export class SeedTimeTrackingControlsFeature1791000094900 implements MigrationInterface {
	name = 'SeedTimeTrackingControlsFeature1791000094900';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		await lockMigrations(queryRunner, LOCK_KEY);
		if (!(await queryRunner.hasTable('feature'))) {
			return;
		}
		const dialect = migrationDialect(queryRunner);
		await withDatabaseScopedMysqlLock(queryRunner, LOCK_KEY, async () => {
			const featureId = await this.ensureFeatureRow(queryRunner, dialect);
			const offByDefault = !isFeatureEnabledByDefault(TIME_TRACKING_CONTROLS_FEATURE_ROW.code);
			const hasToggles =
				(await queryRunner.hasTable('feature_organization')) && (await queryRunner.hasTable('tenant'));
			if (offByDefault && hasToggles) {
				await switchOffForTenants(queryRunner, dialect, featureId);
			}
		});
	}

	/** Writes the catalogue row unless it is there, and answers its id. */
	private async ensureFeatureRow(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<string> {
		const c = (name: string) => quoteIdentifierFor(dialect, name);
		const find = async (): Promise<string | undefined> => {
			const sql = `SELECT ${c('id')} FROM ${c('feature')} WHERE ${c('code')} = ${param(dialect, 1)}`;
			const rows: Array<{ id: string }> = await queryRunner.query(sql, [TIME_TRACKING_CONTROLS_FEATURE_ROW.code]);
			return rows[0]?.id;
		};
		const existing = await find();
		if (existing) {
			return existing;
		}
		const { name, code, description, image, link, status, icon } = TIME_TRACKING_CONTROLS_FEATURE_ROW;
		const id = randomUUID();
		const columns = ['id', 'name', 'code', 'description', 'image', 'link', 'status', 'icon'].map(c).join(', ');
		const values = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => param(dialect, n)).join(', ');
		try {
			await queryRunner.query(`INSERT INTO ${c('feature')} (${columns}) VALUES (${values})`, [
				id,
				name,
				code,
				description,
				image,
				link,
				status,
				icon
			]);
			return id;
		} catch (error) {
			// Another process (the API and the worker start together) wrote it between the probe and here.
			const written = await find();
			if (!written) {
				throw error;
			}
			return written;
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, LOCK_KEY);
		if (!(await queryRunner.hasTable('feature'))) {
			return;
		}
		const dialect = migrationDialect(queryRunner);
		const c = (name: string) => quoteIdentifierFor(dialect, name);
		const code = TIME_TRACKING_CONTROLS_FEATURE_ROW.code;
		const ids = `SELECT ${c('id')} FROM ${c('feature')} WHERE ${c('code')} = ${param(dialect, 1)}`;
		if (await queryRunner.hasTable('feature_organization')) {
			await queryRunner.query(`DELETE FROM ${c('feature_organization')} WHERE ${c('featureId')} IN (${ids})`, [
				code
			]);
		}
		await queryRunner.query(`DELETE FROM ${c('feature')} WHERE ${c('code')} = ${param(dialect, 1)}`, [code]);
	}
}
