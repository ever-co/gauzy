import { MigrationInterface, QueryRunner } from 'typeorm';
import { InboxProviderAccountChannelEnum } from '@gauzy/contracts';
import {
	addColumnIfMissing,
	dialectOf,
	hasColumn,
	InboxDialect,
	lockMigrations,
	q
} from '../../../database/migration-helpers';
import { columnTypes } from '../email-table';

const TABLE = 'inbox_provider_account';
const COLUMN = 'channels';

/** The column as each dialect's `CREATE TABLE` would spell it: every existing account is an email account. */
function channelsType(dialect: InboxDialect): string {
	const { varchar, def } = columnTypes(dialect);
	return `${varchar(64)} NOT NULL ${def(InboxProviderAccountChannelEnum.EMAIL)}`;
}

/**
 * `inbox_provider_account.channels`: the channels a provider account serves (email, text, push, voice), so one account
 * can serve several. Every account made before it is an email account and gets `EMAIL`. Listed with the Inbox email
 * migrations right after the table's own creation, so the column follows the table wherever the Inbox email switch
 * creates it. Idempotent (the column is checked first), serialised on PostgreSQL. `down` drops the column on
 * PostgreSQL and MySQL; SQLite keeps it, as the platform's additive columns are kept there.
 */
export class AddChannelsToInboxProviderAccount1791000033400 implements MigrationInterface {
	name = 'AddChannelsToInboxProviderAccount1791000033400';

	public async up(queryRunner: QueryRunner): Promise<void> {
		if (!(await queryRunner.hasTable(TABLE))) {
			return;
		}
		await lockMigrations(queryRunner);
		await addColumnIfMissing(queryRunner, TABLE, COLUMN, {
			postgres: channelsType('postgres'),
			mysql: channelsType('mysql'),
			sqlite: channelsType('sqlite')
		});
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		const dialect = dialectOf(queryRunner);
		if (dialect === 'sqlite') {
			return;
		}
		if (!(await queryRunner.hasTable(TABLE))) {
			return;
		}
		await lockMigrations(queryRunner);
		if (await hasColumn(queryRunner, TABLE, COLUMN)) {
			await queryRunner.query(`ALTER TABLE ${q(dialect, TABLE)} DROP COLUMN ${q(dialect, COLUMN)}`);
		}
	}
}
