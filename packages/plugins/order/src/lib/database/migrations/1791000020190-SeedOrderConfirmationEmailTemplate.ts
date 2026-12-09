import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { DatabaseTypeEnum } from '@gauzy/config';
import { EmailTemplateEnum } from '@gauzy/contracts';
import { EmailTemplateUtils } from '@gauzy/core';

/**
 * The `order-confirmation` email template (to the buyer of a confirmed order), for installations seeded before it
 * existed: a fresh install seeds it with every other default template, an existing one gets it here. The template's
 * files are the kernel's default templates; this set seeds them because the order is what sends them.
 *
 * Idempotent (`migrateEmailTemplates` creates or updates the default rows, never an organization's own copy, in each
 * dialect's own statements), and a failure is logged rather than raised, as the kernel's template seeds do, so one
 * template never stops an upgrade.
 */
export class SeedOrderConfirmationEmailTemplate1791000020190 implements MigrationInterface {
	name = 'SeedOrderConfirmationEmailTemplate1791000020190';

	/**
	 * Up Migration
	 *
	 * @param queryRunner
	 */
	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		switch (queryRunner.connection.options.type as DatabaseTypeEnum) {
			case DatabaseTypeEnum.sqlite:
			case DatabaseTypeEnum.betterSqlite3:
				await this.sqliteUpQueryRunner(queryRunner);
				break;
			case DatabaseTypeEnum.postgres:
				await this.postgresUpQueryRunner(queryRunner);
				break;
			case DatabaseTypeEnum.mysql:
				await this.mysqlUpQueryRunner(queryRunner);
				break;
			default:
				throw Error(`Unsupported database: ${queryRunner.connection.options.type}`);
		}
	}

	/** Deliberate no-op: a tenant may have edited the template since. */
	public async down(): Promise<void> {
		return;
	}

	/**
	 * PostgresDB Up Migration
	 *
	 * @param queryRunner
	 */
	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.seedTemplate(queryRunner);
	}

	/**
	 * SqliteDB and BetterSQlite3DB Up Migration
	 *
	 * @param queryRunner
	 */
	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.seedTemplate(queryRunner);
	}

	/**
	 * MySQL Up Migration
	 *
	 * @param queryRunner
	 */
	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.seedTemplate(queryRunner);
	}

	/** Writes the default template rows through the kernel's template seeding, which states each dialect's SQL. */
	private async seedTemplate(queryRunner: QueryRunner): Promise<void> {
		try {
			await EmailTemplateUtils.migrateEmailTemplates(queryRunner, EmailTemplateEnum.ORDER_CONFIRMATION);
		} catch (error) {
			console.error(`Error while migrating email templates for ${EmailTemplateEnum.ORDER_CONFIRMATION}:`, error);
		}
	}
}
