import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import type { PluginPermissionContribution } from '@gauzy/plugin';

/**
 * Test helpers for the grant step of a plugin's default permissions (`grantDefaultRolePermissions`): a SQLite database
 * holding the roles of two tenants, and a runner that records the statements of a dialect this machine has no server
 * for. Excluded from the library build, as every `testing` folder of the package is.
 */

/** The tenants of the SQLite database. */
export const GRANT_STEP_TENANTS: readonly string[] = ['acme', 'globex'];

/** Every role a tenant is provisioned with, and `ACCOUNTANT`, a role a tenant created itself, all created at sign-up. */
const TENANT_ROLE_NAMES: readonly string[] = [
	'SUPER_ADMIN',
	'ADMIN',
	'DATA_ENTRY',
	'EMPLOYEE',
	'CANDIDATE',
	'MANAGER',
	'VIEWER',
	'INTERVIEWER',
	'ACCOUNTANT'
];

/** A tenant administrator: a grant they changed is their decision. */
export const MARIE_USER_ID = '6f1c2a40-0000-4000-8000-000000000001';

/** When Marie signed her tenant up: its roles are created then. */
const SIGN_UP_TIME = '2026-10-01 08:00:00';

/** When signing the tenant up wrote the roles' rows: in the same command, seconds after the roles. */
const SIGN_UP_ROWS_TIME = '2026-10-01 08:00:02';

/** When an upgrade's permission reload wrote the rows the tenant lacked, as no user. */
const RELOAD_TIME = '2026-11-02 03:00:00';

/** When Marie, weeks later, deleted a grant and created it again switched off. */
const RECREATED_TIME = '2026-11-20 14:30:00';

/** The database `DATABASE()` answers on the recording MySQL runner. */
export const RECORDED_MYSQL_DATABASE = 'gauzy_acme';

export interface IGrantRow {
	roleId: string;
	permission: string;
	enabled: number;
}

export interface IRecordedStatement {
	sql: string;
	parameters: unknown[];
}

export interface IRoleGrantDatabase {
	readonly dataSource: DataSource;
	readonly queryRunner: QueryRunner;
	/** Every grant row, ordered by role and permission. */
	grants(): Promise<IGrantRow[]>;
	/** Records a grant of the role, switched off by Marie. */
	switchOffAsAdministrator(roleId: string, permission: string): Promise<void>;
	/** Records a grant of the role as signing Marie's tenant up writes one its defaults leave out: off, under her name. */
	writeOffAsSignUp(roleId: string, permission: string): Promise<void>;
	/** Records a grant of the role as the permission reload writes one its defaults leave out: off, under no name. */
	writeOffAsReload(roleId: string, permission: string): Promise<void>;
	/** Records a grant of the role Marie deleted and created again switched off, weeks after signing up. */
	recreateOffAsAdministrator(roleId: string, permission: string): Promise<void>;
	/** Clears a user from every grant, as deleting their account does. */
	forgetUser(userId: string): Promise<void>;
	close(): Promise<void>;
}

/**
 * A SQLite file database with the `role` and `role_permission` columns the grant step reads and writes. Each tenant
 * holds every role of {@link TENANT_ROLE_NAMES}, with the id `<tenant>-<name>`; a deleted administrator role and an
 * administrator role of no tenant must receive nothing.
 */
export async function openRoleGrantDatabase(): Promise<IRoleGrantDatabase> {
	const file = path.join(os.tmpdir(), `gauzy-role-grant-step-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
	const dataSource = new DataSource({ type: 'better-sqlite3', database: file, synchronize: false, logging: false });
	await dataSource.initialize();
	await createRoleTables(dataSource);
	for (const tenant of GRANT_STEP_TENANTS) {
		await addTenantRoles(dataSource, tenant);
	}
	await dataSource.query(
		`INSERT INTO "role" ("id", "tenantId", "name", "deletedAt") VALUES ('acme-old-ADMIN', 'acme', 'ADMIN', datetime('now')), ('system-ADMIN', NULL, 'ADMIN', NULL)`
	);
	const queryRunner = dataSource.createQueryRunner();
	return {
		dataSource,
		queryRunner,
		grants: () => grantRowsOf(dataSource),
		switchOffAsAdministrator: (roleId: string, permission: string) =>
			insertDecidedGrant(dataSource, roleId, permission),
		writeOffAsSignUp: (roleId: string, permission: string) =>
			insertOffGrant(dataSource, roleId, permission, {
				id: 'sign-up',
				writtenAt: SIGN_UP_ROWS_TIME,
				author: MARIE_USER_ID
			}),
		writeOffAsReload: (roleId: string, permission: string) =>
			insertOffGrant(dataSource, roleId, permission, { id: 'reload', writtenAt: RELOAD_TIME, author: null }),
		recreateOffAsAdministrator: (roleId: string, permission: string) =>
			insertOffGrant(dataSource, roleId, permission, {
				id: 'recreated',
				writtenAt: RECREATED_TIME,
				author: MARIE_USER_ID
			}),
		forgetUser: (userId: string) => forgetUserOfGrants(dataSource, userId),
		close: async () => {
			await queryRunner.release();
			await dataSource.destroy();
			fs.rmSync(file, { force: true });
		}
	};
}

/** Creates the `role` and `role_permission` tables with the columns the grant step reads and writes. */
export async function createRoleTables(dataSource: DataSource): Promise<void> {
	await dataSource.query(
		`CREATE TABLE "role" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "name" varchar NOT NULL, "deletedAt" datetime)`
	);
	await dataSource.query(
		`CREATE TABLE "role_permission" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "roleId" varchar NOT NULL, "permission" varchar NOT NULL, "enabled" boolean NOT NULL DEFAULT (0), "createdByUserId" varchar, "updatedByUserId" varchar, "deletedAt" datetime)`
	);
	await dataSource.query(
		`CREATE UNIQUE INDEX "IDX_role_permission_unique" ON "role_permission" ("tenantId", "roleId", "permission")`
	);
}

async function addTenantRoles(dataSource: DataSource, tenant: string): Promise<void> {
	for (const name of TENANT_ROLE_NAMES) {
		await dataSource.query(`INSERT INTO "role" ("id", "createdAt", "tenantId", "name") VALUES (?, ?, ?, ?)`, [
			`${tenant}-${name}`,
			SIGN_UP_TIME,
			tenant,
			name
		]);
	}
}

async function grantRowsOf(dataSource: DataSource): Promise<IGrantRow[]> {
	const rows: IGrantRow[] = await dataSource.query(`SELECT "roleId", "permission", "enabled" FROM "role_permission"`);
	return rows.sort(byRoleAndPermission);
}

async function insertDecidedGrant(dataSource: DataSource, roleId: string, permission: string): Promise<void> {
	const [tenantId] = roleId.split('-');
	await dataSource.query(
		`INSERT INTO "role_permission" ("id", "createdAt", "tenantId", "roleId", "permission", "enabled", "updatedByUserId") VALUES (?, ?, ?, ?, ?, 0, ?)`,
		[`decided-${roleId}-${permission}`, SIGN_UP_TIME, tenantId, roleId, permission, MARIE_USER_ID]
	);
}

/** Inserts a switched-off grant created by `author` at `writtenAt` and never changed since. */
async function insertOffGrant(
	dataSource: DataSource,
	roleId: string,
	permission: string,
	row: { id: string; writtenAt: string; author: string | null }
): Promise<void> {
	const [tenantId] = roleId.split('-');
	await dataSource.query(
		`INSERT INTO "role_permission" ("id", "createdAt", "updatedAt", "tenantId", "roleId", "permission", "enabled", "createdByUserId") VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
		[`${row.id}-${roleId}-${permission}`, row.writtenAt, row.writtenAt, tenantId, roleId, permission, row.author]
	);
}

async function forgetUserOfGrants(dataSource: DataSource, userId: string): Promise<void> {
	for (const column of ['createdByUserId', 'updatedByUserId']) {
		await dataSource.query(`UPDATE "role_permission" SET "${column}" = NULL WHERE "${column}" = ?`, [userId]);
	}
}

/**
 * The rows a tenant provisioned today holds switched on for the contributions: one per role their `defaultFor` names,
 * for every tenant of the SQLite database, ordered as {@link IRoleGrantDatabase.grants} orders them.
 */
export function expectedGrantRows(contributions: readonly PluginPermissionContribution[]): IGrantRow[] {
	const rows: IGrantRow[] = [];
	for (const tenant of GRANT_STEP_TENANTS) {
		for (const contribution of contributions) {
			for (const role of contribution.defaultFor ?? []) {
				rows.push({ roleId: `${tenant}-${role}`, permission: contribution.value, enabled: 1 });
			}
		}
	}
	return rows.sort(byRoleAndPermission);
}

/** Orders by role, then permission, comparing code units as the recorded grants of {@link insertedGrants} are. */
function byRoleAndPermission(left: IGrantRow, right: IGrantRow): number {
	return compareCodeUnits(left.roleId, right.roleId) || compareCodeUnits(left.permission, right.permission);
}

function compareCodeUnits(left: string, right: string): number {
	if (left < right) {
		return -1;
	}
	if (left > right) {
		return 1;
	}
	return 0;
}

/**
 * A runner for a dialect this machine has no server for: it records each statement, answers the role read with the
 * roles of tenant `acme`, holds no grant, and answers the lock statements of MySQL.
 *
 * @param options.acquired What `GET_LOCK` answers: 0 when another process keeps the lock.
 */
export function recordingRunner(
	type: 'postgres' | 'mysql',
	options: { acquired?: number } = {}
): { queryRunner: QueryRunner; statements: IRecordedStatement[] } {
	const statements: IRecordedStatement[] = [];
	const roles = TENANT_ROLE_NAMES.map((name) => ({ id: `acme-${name}`, tenantId: 'acme', name }));
	const queryRunner = {
		connection: { options: { type } },
		query: async (sql: string, parameters: unknown[] = []) => {
			statements.push({ sql, parameters });
			return recordedAnswer(sql, roles, options.acquired ?? 1);
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

function recordedAnswer(sql: string, roles: readonly object[], acquired: number): object[] {
	if (sql.includes('DATABASE()')) {
		return [{ database: RECORDED_MYSQL_DATABASE }];
	}
	if (sql.includes('GET_LOCK')) {
		return [{ acquired }];
	}
	if (/FROM [`"]role[`"] /.test(sql)) {
		return [...roles];
	}
	return [];
}

/** The role and permission of each row the recorded inserts write, from their parameters. */
export function insertedGrants(statements: readonly IRecordedStatement[]): string[] {
	const inserts = statements.filter((statement) => statement.sql.startsWith('INSERT'));
	const grants: string[] = [];
	for (const insert of inserts) {
		for (let start = 0; start < insert.parameters.length; start += 4) {
			const [, , roleId, permission] = insert.parameters.slice(start, start + 4);
			grants.push(`${roleId}|${permission}`);
		}
	}
	return grants.sort();
}

/** The role and permission of each grant the contributions give tenant `acme`, as {@link insertedGrants} lists them. */
export function expectedAcmeGrants(contributions: readonly PluginPermissionContribution[]): string[] {
	return expectedGrantRows(contributions)
		.filter((row) => row.roleId.startsWith('acme-'))
		.map((row) => `${row.roleId}|${row.permission}`)
		.sort();
}

/** Whether a statement writes a row. */
export function isWrite(sql: unknown): boolean {
	return /^(INSERT|UPDATE|DELETE)/.test(String(sql));
}

export interface IRecordedMysqlLock {
	/** The name `GET_LOCK` asked for. */
	readonly taken: unknown;
	/** The name the last statement released, if the last statement released a lock. */
	readonly releasedLast: unknown;
	/** Whether every write ran after the lock was taken. */
	readonly everyWriteHeld: boolean;
}

/** The MySQL named lock the recorded statements take and release, and whether the writes ran under it. */
export function mysqlLockOf(statements: readonly IRecordedStatement[]): IRecordedMysqlLock {
	const getLock = statements.findIndex((statement) => statement.sql.includes('GET_LOCK'));
	const writePositions = statements.flatMap((statement, position) => positionOfWrite(statement, position));
	return {
		taken: statements[getLock]?.parameters[0],
		releasedLast: releasedLockOf(statements[statements.length - 1]),
		everyWriteHeld: getLock >= 0 && writePositions.every((position) => position > getLock)
	};
}

function positionOfWrite(statement: IRecordedStatement, position: number): number[] {
	if (isWrite(statement.sql)) {
		return [position];
	}
	return [];
}

function releasedLockOf(statement: IRecordedStatement | undefined): unknown {
	if (statement?.sql !== 'SELECT RELEASE_LOCK(?)') {
		return undefined;
	}
	return statement.parameters[0];
}

/** The statement that takes the PostgreSQL advisory lock of a migration set. */
export function advisoryLockStatement(lockKey: string): IRecordedStatement {
	return { sql: 'SELECT pg_advisory_xact_lock(hashtext($1))', parameters: [lockKey] };
}
