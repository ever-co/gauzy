import { randomUUID } from 'node:crypto';
import { QueryRunner } from 'typeorm';
import { MigrationDialect, migrationDialect, quoteIdentifierFor } from '@gauzy/core';
import type { PluginPermissionContribution } from '@gauzy/plugin';
import { parameterFor, parameterListFor } from './report-builder-migration-start';

/** The permissions each role name receives in every tenant. */
export type RoleGrants = Readonly<Record<string, readonly string[]>>;

interface ITenantRole {
	id: string;
	tenantId: string;
	name: string;
}

interface IHeldGrant {
	id: string;
	roleId: string;
	permission: string;
	enabled: boolean | number;
	createdByUserId: string | null;
	updatedByUserId: string | null;
	deletedAt: string | Date | null;
}

interface IMissingGrant {
	tenantId: string;
	roleId: string;
	permission: string;
}

const ENABLED: Readonly<Record<MigrationDialect, string>> = { postgres: 'true', mysql: '1', sqlite: '1' };
const DISABLED: Readonly<Record<MigrationDialect, string>> = { postgres: 'false', mysql: '0', sqlite: '0' };

/** Rows per insert, well inside the strictest driver's limit on bound parameters (999 on older SQLite builds). */
const ROWS_PER_INSERT = 200;

/**
 * The grants the contributions' `defaultFor` names, by role: what a tenant provisioned from now on receives.
 *
 * @param contributions The permission contributions of a plugin.
 * @returns The permission values each role name receives, in the contributions' order.
 */
export function roleGrantsOf(contributions: readonly PluginPermissionContribution[]): RoleGrants {
	const grants: Record<string, string[]> = {};
	for (const contribution of contributions) {
		for (const role of contribution.defaultFor ?? []) {
			const held = grants[role] ?? [];
			grants[role] = [...held, contribution.value];
		}
	}
	return grants;
}

/**
 * Gives the named roles of every tenant their permissions: the step a plugin permission's `defaultFor` needs on an
 * existing installation, since the permission reload adds the platform's own permissions only.
 *
 * A role without a row for a grant gets one, switched on. A row that exists is left as its tenant left it, unless
 * nobody decided it (see {@link isUndecidedOff}). Running it again changes nothing.
 *
 * @param queryRunner The migration's query runner.
 * @param grants The permissions each role name receives.
 */
export async function grantRolePermissions(queryRunner: QueryRunner, grants: RoleGrants): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	const roleNames = Object.keys(grants);
	const permissions = [...new Set(Object.values(grants).flat())];
	if (permissions.length === 0) {
		return;
	}
	const roles = await liveTenantRoles(queryRunner, dialect, roleNames);
	if (roles.length === 0) {
		return;
	}
	const held = await heldGrants(queryRunner, dialect, permissions);
	const missing: IMissingGrant[] = [];
	for (const role of roles) {
		for (const permission of grants[role.name] ?? []) {
			const grant = held.get(grantKey(role.id, permission));
			if (!grant) {
				missing.push({ tenantId: role.tenantId, roleId: role.id, permission });
				continue;
			}
			if (isUndecidedOff(grant)) {
				await switchOn(queryRunner, dialect, grant);
			}
		}
	}
	await insertGrants(queryRunner, dialect, missing);
}

function grantKey(roleId: string, permission: string): string {
	return `${roleId}|${permission}`;
}

/** The live roles of a tenant with one of the names. */
async function liveTenantRoles(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	names: readonly string[]
): Promise<ITenantRole[]> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const ofTenant = `${q('tenantId')} IS NOT NULL`;
	const live = `${q('deletedAt')} IS NULL`;
	const named = `${q('name')} IN (${parameterListFor(dialect, names.length)})`;
	return queryRunner.query(
		`SELECT ${q('id')}, ${q('tenantId')}, ${q('name')} FROM ${q('role')} WHERE ${ofTenant} AND ${live} AND ${named}`,
		[...names]
	);
}

/** Every row of the permissions, soft-deleted ones included, by role and permission. */
async function heldGrants(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	permissions: readonly string[]
): Promise<Map<string, IHeldGrant>> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const columns = ['id', 'roleId', 'permission', 'enabled', 'createdByUserId', 'updatedByUserId', 'deletedAt'];
	const rows: IHeldGrant[] = await queryRunner.query(
		`SELECT ${columns.map(q).join(', ')} FROM ${q('role_permission')} WHERE ${q('permission')} IN (${parameterListFor(dialect, permissions.length)})`,
		[...permissions]
	);
	return new Map(rows.map((row) => [grantKey(row.roleId, row.permission), row]));
}

/**
 * Whether nobody decided this grant: switched off, never created or changed by a user, not deleted. That is what a
 * permission reload writes for a value a role lacks, and it is switched on; a grant a tenant administrator switched
 * off stays off.
 */
function isUndecidedOff(grant: IHeldGrant): boolean {
	const isOff = Number(grant.enabled) === 0;
	const isUnattributed = !grant.createdByUserId && !grant.updatedByUserId;
	const isLive = !grant.deletedAt;
	return isOff && isUnattributed && isLive;
}

/**
 * Switches the grant on only while it is still undecided ({@link isUndecidedOff}, restated in the statement): an
 * administrator may decide it between this step's read and its write, and the permission routes take no migration
 * lock. A grant decided meanwhile is left as it is.
 */
async function switchOn(queryRunner: QueryRunner, dialect: MigrationDialect, grant: IHeldGrant): Promise<void> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const sameRow = `${q('id')} = ${parameterFor(dialect, 1)}`;
	const stillOff = `${q('enabled')} = ${DISABLED[dialect]}`;
	const stillUnattributed = `${q('createdByUserId')} IS NULL AND ${q('updatedByUserId')} IS NULL`;
	const stillLive = `${q('deletedAt')} IS NULL`;
	await queryRunner.query(
		`UPDATE ${q('role_permission')} SET ${q('enabled')} = ${ENABLED[dialect]} WHERE ${sameRow} AND ${stillOff} AND ${stillUnattributed} AND ${stillLive}`,
		[grant.id]
	);
}

/** Inserts the grants, switched on, several rows per statement: an installation holds thousands of tenants. */
async function insertGrants(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	grants: readonly IMissingGrant[]
): Promise<void> {
	for (let start = 0; start < grants.length; start += ROWS_PER_INSERT) {
		const chunk = grants.slice(start, start + ROWS_PER_INSERT);
		await insertGrantChunk(queryRunner, dialect, chunk);
	}
}

async function insertGrantChunk(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	grants: readonly IMissingGrant[]
): Promise<void> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const columns = ['id', 'tenantId', 'roleId', 'permission', 'enabled'].map(q).join(', ');
	const rows: string[] = [];
	const parameters: string[] = [];
	for (const grant of grants) {
		const first = parameters.length + 1;
		rows.push(`(${parameterListFor(dialect, 4, first)}, ${ENABLED[dialect]})`);
		parameters.push(randomUUID(), grant.tenantId, grant.roleId, grant.permission);
	}
	await queryRunner.query(`INSERT INTO ${q('role_permission')} (${columns}) VALUES ${rows.join(', ')}`, parameters);
}
