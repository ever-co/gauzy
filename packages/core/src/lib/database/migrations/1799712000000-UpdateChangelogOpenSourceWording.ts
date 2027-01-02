import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { DatabaseTypeEnum } from '@gauzy/config';

/**
 * Updates the wording of one seeded changelog card ("Open source, your way").
 *
 * Content-only. A row is touched only while it still carries the text the
 * earlier seed wrote, so a card an admin edited by hand is left alone. Fresh
 * installs get the new text from `initial-changelog-template.ts`; this
 * migration is for databases seeded before the template changed.
 */
export class UpdateChangelogOpenSourceWording1799712000000 implements MigrationInterface {
	name = 'UpdateChangelogOpenSourceWording1799712000000';

	private readonly title = 'Open source, your way';
	private readonly previous = 'AGPL-licensed and free to self-host, with documentation covering every feature.';
	private readonly next = 'Open source under Apache 2.0 and free to self-host, with documentation covering every feature.';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		await this.replaceContent(queryRunner, this.previous, this.next);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await this.replaceContent(queryRunner, this.next, this.previous);
	}

	/**
	 * True only for the engine's "table/relation does not exist" error, the
	 * single failure the probe below may swallow. Anything else must fail the
	 * migration run visibly.
	 */
	private isMissingTableError(error: unknown): boolean {
		const e = error as { code?: string; errno?: number; message?: string };
		return (
			e?.code === '42P01' || // postgres: undefined_table
			e?.code === 'ER_NO_SUCH_TABLE' || // mysql
			e?.errno === 1146 || // mysql (numeric)
			/no such table/i.test(e?.message ?? '') || // sqlite
			/relation .* does not exist/i.test(e?.message ?? '') // postgres (message fallback)
		);
	}

	/**
	 * One UPDATE, shared by all databases. Runs through `queryRunner.query` so
	 * it stays inside the migration's transaction.
	 */
	private async replaceContent(queryRunner: QueryRunner, from: string, to: string): Promise<void> {
		const type = queryRunner.connection.options.type as DatabaseTypeEnum;
		const dialects: Partial<Record<DatabaseTypeEnum, { quote: string; param: (n: number) => string }>> = {
			[DatabaseTypeEnum.sqlite]: { quote: '"', param: () => '?' },
			[DatabaseTypeEnum.betterSqlite3]: { quote: '"', param: () => '?' },
			[DatabaseTypeEnum.postgres]: { quote: '"', param: (n) => `$${n}` },
			[DatabaseTypeEnum.mysql]: { quote: '`', param: () => '?' }
		};
		const dialect = dialects[type];
		if (!dialect) {
			throw new Error(`Unsupported database: ${type}`);
		}
		const q = (identifier: string) => `${dialect.quote}${identifier}${dialect.quote}`;
		const table = q('changelog');
		try {
			await queryRunner.query(`SELECT 1 FROM ${table} LIMIT 1`);
		} catch (error) {
			if (this.isMissingTableError(error)) {
				console.log('Changelog table not present, skipping the wording update.');
				return;
			}
			throw error;
		}
		await queryRunner.query(
			`UPDATE ${table} SET ${q('content')} = ${dialect.param(1)} WHERE ${q('title')} = ${dialect.param(2)} AND ${q(
				'content'
			)} = ${dialect.param(3)}`,
			[to, this.title, from]
		);
	}
}
