import { randomUUID } from 'node:crypto';
import { QueryRunner } from 'typeorm';
import { MigrationDialect, migrationDialect, quoteIdentifierFor } from '@gauzy/core';

/** The permissions each role name receives in every tenant. */
export type RoleGrants = Readonly<Record<string, readonly string[]>>;

interface IRoleRow {
	id: string;
	tenantId: string;
	name: string;
}

interface IGrantRow {
	id: string;
	roleId: string;
	permission: string;
	enabled: boolean | number;
	createdByUserId: string | null;
	updatedByUserId: string | null;
	deletedAt: string | Date | null;
}

const ENABLED: Readonly<Record<MigrationDialect, string>> = { postgres: 'true', mysql: '1', sqlite: '1' };

function placeholder(dialect: MigrationDialect, position: number): string {
	if (dialect === 'postgres') {
		return `$${position}`;
	}
	return '?';
}

function placeholders(dialect: MigrationDialect, count: number): string {
	return Array.from({ length: count }, (_value, index) => placeholder(dialect, index + 1)).join(', ');
}

async function liveRolesNamed(queryRunner: QueryRunner, dialect: MigrationDialect, names: string[]) {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const roles: IRoleRow[] = await queryRunner.query(
		`SELECT ${q('id')}, ${q('tenantId')}, ${q('name')} FROM ${q('role')} WHERE ${q('tenantId')} IS NOT NULL AND ${q('deletedAt')} IS NULL AND ${q('name')} IN (${placeholders(dialect, names.length)})`,
		names
	);
	return roles;
}

async function grantRowsOf(queryRunner: QueryRunner, dialect: MigrationDialect, permissions: string[]) {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const columns = ['id', 'roleId', 'permission', 'enabled', 'createdByUserId', 'updatedByUserId', 'deletedAt'];
	const rows: IGrantRow[] = await queryRunner.query(
		`SELECT ${columns.map(q).join(', ')} FROM ${q('role_permission')} WHERE ${q('permission')} IN (${placeholders(dialect, permissions.length)})`,
		permissions
	);
	return rows;
}

async function insertGrant(queryRunner: QueryRunner, dialect: MigrationDialect, role: IRoleRow, permission: string) {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const columns = [q('id'), q('tenantId'), q('roleId'), q('permission'), q('enabled')].join(', ');
	const values = `${placeholders(dialect, 4)}, ${ENABLED[dialect]}`;
	await queryRunner.query(`INSERT INTO ${q('role_permission')} (${columns}) VALUES (${values})`, [
		randomUUID(),
		role.tenantId,
		role.id,
		permission
	]);
}

async function switchOn(queryRunner: QueryRunner, dialect: MigrationDialect, grant: IGrantRow) {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	await queryRunner.query(
		`UPDATE ${q('role_permission')} SET ${q('enabled')} = ${ENABLED[dialect]} WHERE ${q('id')} = ${placeholder(dialect, 1)}`,
		[grant.id]
	);
}

/**
 * Whether nobody decided this grant: switched off, never created or changed by a user, not deleted. That is what a
 * permission reload writes for a value a role lacks, and it is switched on; a grant a tenant administrator switched
 * off stays off.
 */
function isUndecidedOff(grant: IGrantRow): boolean {
	const isOff = grant.enabled === false || Number(grant.enabled) === 0;
	const isUnattributed = !grant.createdByUserId && !grant.updatedByUserId;
	const isLive = !grant.deletedAt;
	return isOff && isUnattributed && isLive;
}

/**
 * Gives the named roles of every tenant their permissions, the step a plugin permission's `defaultFor` needs on an
 * existing installation: the default grants reach only the tenants seeded after the plugin was loaded.
 *
 * A role without a row for a grant gets one, switched on. A row that exists is left as its tenant left it, unless
 * nobody decided it (see {@link isUndecidedOff}). Running it again changes nothing.
 *
 * @param queryRunner The migration's runner.
 * @param grants The permissions each role name receives.
 */
export async function grantRolePermissions(queryRunner: QueryRunner, grants: RoleGrants): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	const names = Object.keys(grants);
	const permissions = [...new Set(Object.values(grants).flat())];
	const roles = await liveRolesNamed(queryRunner, dialect, names);
	if (roles.length === 0) {
		return;
	}
	const existing = await grantRowsOf(queryRunner, dialect, permissions);
	const byRoleAndPermission = new Map(existing.map((grant) => [`${grant.roleId}|${grant.permission}`, grant]));
	for (const role of roles) {
		for (const permission of grants[role.name] ?? []) {
			const grant = byRoleAndPermission.get(`${role.id}|${permission}`);
			if (!grant) {
				await insertGrant(queryRunner, dialect, role, permission);
				continue;
			}
			if (isUndecidedOff(grant)) {
				await switchOn(queryRunner, dialect, grant);
			}
		}
	}
}
