import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { DatabaseTypeEnum } from '@gauzy/config';

/**
 * Migration: create the `terms_notice_seen` table — when a person first saw the in-app notice about one version
 * of a legal document.
 *
 * Creates one new, empty table and touches no other: there is no foreign key, so not even a short lock on `user`
 * or `tenant`, and nothing to backfill. The primary key is the only index, and it serves the one lookup there is
 * (a user's rows for a few documents).
 *
 * `down()` drops the table, and with it the dates from which the notice periods run. On an installation that has
 * shown the notice, prefer to leave the table in place.
 */
export class CreateTermsNoticeSeenTable1791000095000 implements MigrationInterface {
	name = 'CreateTermsNoticeSeenTable1791000095000';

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

	/**
	 * Down Migration
	 *
	 * @param queryRunner
	 */
	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		switch (queryRunner.connection.options.type as DatabaseTypeEnum) {
			case DatabaseTypeEnum.sqlite:
			case DatabaseTypeEnum.betterSqlite3:
				await this.sqliteDownQueryRunner(queryRunner);
				break;
			case DatabaseTypeEnum.postgres:
				await this.postgresDownQueryRunner(queryRunner);
				break;
			case DatabaseTypeEnum.mysql:
				await this.mysqlDownQueryRunner(queryRunner);
				break;
			default:
				throw Error(`Unsupported database: ${queryRunner.connection.options.type}`);
		}
	}

	/**
	 * PostgresDB Up Migration
	 *
	 * @param queryRunner
	 */
	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<any> {
		await queryRunner.query(
			`CREATE TABLE "terms_notice_seen" ("userId" character varying(36) NOT NULL, "documentId" character varying(255) NOT NULL, "version" character varying(64) NOT NULL, "tenantId" character varying(36) NOT NULL, "firstSeenAt" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "PK_51d13f3597ccf5ff4a8f5141c93" PRIMARY KEY ("userId", "documentId", "version"))`
		);
	}

	/**
	 * PostgresDB Down Migration
	 *
	 * @param queryRunner
	 */
	public async postgresDownQueryRunner(queryRunner: QueryRunner): Promise<any> {
		await queryRunner.query(`DROP TABLE "terms_notice_seen"`);
	}

	/**
	 * SqliteDB and BetterSqlite3DB Up Migration
	 *
	 * @param queryRunner
	 */
	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<any> {
		await queryRunner.query(
			`CREATE TABLE "terms_notice_seen" ("userId" varchar(36) NOT NULL, "documentId" varchar(255) NOT NULL, "version" varchar(64) NOT NULL, "tenantId" varchar(36) NOT NULL, "firstSeenAt" datetime NOT NULL, PRIMARY KEY ("userId", "documentId", "version"))`
		);
	}

	/**
	 * SqliteDB and BetterSqlite3DB Down Migration
	 *
	 * @param queryRunner
	 */
	public async sqliteDownQueryRunner(queryRunner: QueryRunner): Promise<any> {
		await queryRunner.query(`DROP TABLE "terms_notice_seen"`);
	}

	/**
	 * MySQL Up Migration
	 *
	 * @param queryRunner
	 */
	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<any> {
		await queryRunner.query(
			`CREATE TABLE \`terms_notice_seen\` (\`userId\` varchar(36) NOT NULL, \`documentId\` varchar(255) NOT NULL, \`version\` varchar(64) NOT NULL, \`tenantId\` varchar(36) NOT NULL, \`firstSeenAt\` datetime(3) NOT NULL, PRIMARY KEY (\`userId\`, \`documentId\`, \`version\`)) ENGINE=InnoDB`
		);
	}

	/**
	 * MySQL Down Migration
	 *
	 * @param queryRunner
	 */
	public async mysqlDownQueryRunner(queryRunner: QueryRunner): Promise<any> {
		await queryRunner.query(`DROP TABLE \`terms_notice_seen\``);
	}
}
