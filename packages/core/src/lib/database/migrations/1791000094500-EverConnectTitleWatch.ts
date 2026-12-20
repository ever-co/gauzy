import type { MigrationInterface, QueryRunner } from 'typeorm';

const table = 'ever_connect_title_watch';
const index = 'IDX_ever_connect_title_watch_due';

/** Short-lived, content-free work for the optional Company SI title feeds. */
export class EverConnectTitleWatch1791000094500 implements MigrationInterface {
	name = 'EverConnectTitleWatch1791000094500';

	public async up(runner: QueryRunner): Promise<void> {
		const dialect = runner.connection.options.type;
		const mysql = dialect === 'mysql' || dialect === 'mariadb';
		const q = (name: string) => (mysql ? '`' + name + '`' : '"' + name + '"');
		if (dialect === 'postgres' && runner.isTransactionActive) {
			await runner.query("SELECT pg_advisory_xact_lock(hashtext('ever_connect_title_watch'))");
		}
		const fields = [
			['id', 'varchar(64) PRIMARY KEY'],
			['tenantId', 'varchar(160)'],
			['organizationId', 'varchar(160)'],
			['memberId', 'varchar(160)'],
			['source', 'varchar(16)'],
			['proof', 'varchar(64)'],
			['revision', 'bigint'],
			['observedAt', 'bigint'],
			['expiresAt', 'bigint'],
			['dueAt', 'bigint'],
			['state', 'varchar(16)']
		].map(([key, type]) => q(key) + ' ' + type + ' NOT NULL');
		if (mysql) fields.push('INDEX ' + q(index) + ' (' + q('dueAt') + ')');
		await runner.query('CREATE TABLE IF NOT EXISTS ' + q(table) + ' (' + fields.join(', ') + ')');
		if (!mysql) {
			await runner.query('CREATE INDEX IF NOT EXISTS ' + q(index) + ' ON ' + q(table) + ' (' + q('dueAt') + ')');
		}
	}

	public async down(runner: QueryRunner): Promise<void> {
		await runner.dropTable(table, true);
	}
}
