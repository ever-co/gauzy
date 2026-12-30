// cspell:ignore nspname relname relnamespace tgname tgrelid
import { QueryRunner } from 'typeorm';
import { MigrationDialect, migrationDialect, quoteIdentifierFor, withDatabaseScopedMysqlLock } from '@gauzy/core';
import { INVENTORY_VALUATION_MIGRATION_LOCK } from './migration-lock';

/** The PostgreSQL function behind the triggers; the other dialects write the refusal in the trigger itself. */
const APPEND_ONLY_FUNCTION = 'stock_valuation_append_only';

interface ITriggerSpec {
	readonly name: string;
	readonly statement: string;
}

/** The owners whose removal takes a tenant's ledger with it on PostgreSQL. */
const OWNERS = [
	{ table: 'tenant', column: 'tenantId' },
	{ table: 'organization', column: 'organizationId' }
] as const;

/**
 * True while a row is deleted because its tenant or organization was: the owner's row is gone by the time the
 * foreign key cascades to the ledger. A delete of a ledger row itself finds both owners.
 */
const OWNER_IS_GONE = OWNERS.map(
	({ table, column }) =>
		`(OLD."${column}" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "${table}" WHERE "id" = OLD."${column}"))`
).join(' OR ');

const CREATE_APPEND_ONLY_FUNCTION = `CREATE OR REPLACE FUNCTION "${APPEND_ONLY_FUNCTION}"() RETURNS trigger AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		IF ${OWNER_IS_GONE} THEN
			RETURN OLD;
		END IF;
	END IF;
	RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql`;

function postgresTriggers(table: string): ITriggerSpec[] {
	const name = `TRG_${table}_append_only`;
	return [
		{
			name,
			statement: `CREATE TRIGGER "${name}" BEFORE UPDATE OR DELETE ON "${table}" FOR EACH ROW EXECUTE PROCEDURE "${APPEND_ONLY_FUNCTION}"()`
		}
	];
}

/**
 * SQLite refuses every delete, as it does on `stock_movement`, so a tenant or organization with a ledger stays. The
 * trigger must not name the owners' tables: SQLite resolves every trigger of the database when it renames a table, so
 * a later migration that rebuilds one of them (create, copy, drop, rename) would fail while that table is gone.
 */
function sqliteTriggers(table: string): ITriggerSpec[] {
	const refuse = `BEGIN SELECT RAISE(ABORT, '${table} is append-only'); END`;
	const noUpdate = `TRG_${table}_no_update`;
	const noDelete = `TRG_${table}_no_delete`;
	return [
		{ name: noUpdate, statement: `CREATE TRIGGER "${noUpdate}" BEFORE UPDATE ON "${table}" ${refuse}` },
		{ name: noDelete, statement: `CREATE TRIGGER "${noDelete}" BEFORE DELETE ON "${table}" ${refuse}` }
	];
}

/** MySQL runs no trigger for a row a foreign key cascades to, so an owner's removal needs no exception here. */
function mysqlTriggers(table: string): ITriggerSpec[] {
	const refuse = `FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '${table} is append-only'`;
	const noUpdate = `TRG_${table}_no_update`;
	const noDelete = `TRG_${table}_no_delete`;
	return [
		{ name: noUpdate, statement: `CREATE TRIGGER \`${noUpdate}\` BEFORE UPDATE ON \`${table}\` ${refuse}` },
		{ name: noDelete, statement: `CREATE TRIGGER \`${noDelete}\` BEFORE DELETE ON \`${table}\` ${refuse}` }
	];
}

const TRIGGERS: Readonly<Record<MigrationDialect, (table: string) => ITriggerSpec[]>> = {
	postgres: postgresTriggers,
	mysql: mysqlTriggers,
	sqlite: sqliteTriggers
};

/** Finds a trigger by its table and name; each dialect keeps them in a catalogue of its own. */
const TRIGGER_PROBE: Readonly<Record<MigrationDialect, string>> = {
	postgres: `SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relname = $1 AND t.tgname = $2`,
	mysql: 'SELECT 1 FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND EVENT_OBJECT_TABLE = ? AND TRIGGER_NAME = ? LIMIT 1',
	sqlite: `SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? AND name = ?`
};

/**
 * Makes the tables append-only: the database refuses every update of a row and every delete of one, except, on
 * PostgreSQL and MySQL, the delete that removes a whole tenant or organization. A trigger that exists is left alone,
 * so running it again issues no DDL. On MySQL two processes that start together look and create one after the other,
 * under the plugin's named lock.
 */
export async function createAppendOnlyTriggersIfMissing(
	queryRunner: QueryRunner,
	tables: readonly string[]
): Promise<void> {
	await withDatabaseScopedMysqlLock(queryRunner, INVENTORY_VALUATION_MIGRATION_LOCK, () =>
		createMissingTriggers(queryRunner, tables)
	);
}

async function createMissingTriggers(queryRunner: QueryRunner, tables: readonly string[]): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	const missing: ITriggerSpec[] = [];
	for (const table of tables) {
		for (const trigger of TRIGGERS[dialect](table)) {
			const found = await queryRunner.query(TRIGGER_PROBE[dialect], [table, trigger.name]);
			if (found.length === 0) {
				missing.push(trigger);
			}
		}
	}
	if (missing.length > 0 && dialect === 'postgres') {
		await queryRunner.query(CREATE_APPEND_ONLY_FUNCTION);
	}
	for (const trigger of missing) {
		await queryRunner.query(trigger.statement);
	}
}

/** Drops the function PostgreSQL's triggers call, after their tables; on the other dialects nothing is left. */
export async function dropAppendOnlyFunction(queryRunner: QueryRunner): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	if (dialect !== 'postgres') {
		return;
	}
	await queryRunner.query(`DROP FUNCTION IF EXISTS ${quoteIdentifierFor(dialect, APPEND_ONLY_FUNCTION)}()`);
}
