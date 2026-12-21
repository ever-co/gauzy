import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { randomUUID } from 'node:crypto';
import { FeatureEnum } from '@gauzy/contracts';
import { lockMigrations, migrationDialect, MigrationDialect, quoteIdentifierFor } from '../migration-helpers';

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

/**
 * Gives an existing installation the `FEATURE_TIME_TRACKING_CONTROLS` catalogue row, off for every tenant.
 *
 * The fresh-install seed writes every catalogue row from the default feature list, but an installation that exists
 * already seeded its catalogue before this feature. Without the row Settings → Features has nothing to switch on. A
 * catalogue row and no toggle row is "off by default": nothing changes for a tenant until it switches the feature on,
 * unless the deployment sets `FEATURE_TIME_TRACKING_CONTROLS=true`.
 *
 * Runs again harmlessly on every dialect: the row is inserted only when the code is absent.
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
		const c = (name: string) => quoteIdentifierFor(dialect, name);
		const find = () =>
			queryRunner.query(`SELECT ${c('id')} FROM ${c('feature')} WHERE ${c('code')} = ${param(dialect, 1)}`, [
				TIME_TRACKING_CONTROLS_FEATURE_ROW.code
			]) as Promise<unknown[]>;
		if ((await find()).length) {
			return;
		}
		const { name, code, description, image, link, status, icon } = TIME_TRACKING_CONTROLS_FEATURE_ROW;
		const columns = ['id', 'name', 'code', 'description', 'image', 'link', 'status', 'icon'].map(c).join(', ');
		const values = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => param(dialect, n)).join(', ');
		try {
			await queryRunner.query(`INSERT INTO ${c('feature')} (${columns}) VALUES (${values})`, [
				randomUUID(),
				name,
				code,
				description,
				image,
				link,
				status,
				icon
			]);
		} catch (error) {
			// Another process (the API and the worker start together) wrote it between the probe and here.
			if (!(await find()).length) {
				throw error;
			}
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
