import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { DatabaseTypeEnum } from '@gauzy/config';

const TABLE = 'custom_smtp';
const COLUMN = 'isPublicHostOnly';

/**
 * Whether the mail server of a tenant's SMTP settings must have a public address. Nullable and without a default: the
 * settings saved so far stay empty, which is what lets those on a private network go on working.
 */
export class AddCustomSmtpPublicHostOnly1791000095100 implements MigrationInterface {
	name = 'AddCustomSmtpPublicHostOnly1791000095100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		if (await queryRunner.hasColumn(TABLE, COLUMN)) {
			return;
		}
		switch (queryRunner.connection.options.type as DatabaseTypeEnum) {
			case DatabaseTypeEnum.sqlite:
			case DatabaseTypeEnum.betterSqlite3:
			case DatabaseTypeEnum.postgres:
				await queryRunner.query(`ALTER TABLE "${TABLE}" ADD COLUMN "${COLUMN}" boolean`);
				break;
			case DatabaseTypeEnum.mysql:
				await queryRunner.query(`ALTER TABLE \`${TABLE}\` ADD COLUMN \`${COLUMN}\` tinyint NULL`);
				break;
			default:
				throw new Error(`Unsupported database: ${queryRunner.connection.options.type}`);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		if (!(await queryRunner.hasColumn(TABLE, COLUMN))) {
			return;
		}
		switch (queryRunner.connection.options.type as DatabaseTypeEnum) {
			case DatabaseTypeEnum.sqlite:
			case DatabaseTypeEnum.betterSqlite3:
			case DatabaseTypeEnum.postgres:
				await queryRunner.query(`ALTER TABLE "${TABLE}" DROP COLUMN "${COLUMN}"`);
				break;
			case DatabaseTypeEnum.mysql:
				await queryRunner.query(`ALTER TABLE \`${TABLE}\` DROP COLUMN \`${COLUMN}\``);
				break;
			default:
				throw new Error(`Unsupported database: ${queryRunner.connection.options.type}`);
		}
	}
}
