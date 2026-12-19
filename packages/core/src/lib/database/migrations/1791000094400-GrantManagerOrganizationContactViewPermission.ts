import { MigrationInterface, QueryRunner } from 'typeorm';
import { v4 as uuidV4 } from 'uuid';
import * as chalk from 'chalk';
import { DatabaseTypeEnum } from '@gauzy/config';
import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { prepareSQLQuery as p } from '../database.helper';
import { replacePlaceholders } from '../../core/utils';

/** The grant the `MANAGER` role gets in every existing tenant. */
export const MANAGER_ORGANIZATION_CONTACT_VIEW_GRANT = PermissionsEnum.ORG_CONTACT_VIEW;

export const MANAGER_ORGANIZATION_CONTACT_VIEW_ROLES: readonly RolesEnum[] = [RolesEnum.MANAGER];

/**
 * How far apart a role and a row can be created and still be one sign-up: onboarding creates a tenant's roles and then,
 * in the same command, every role's rows (`TenantRoleBulkCreateHandler`), seconds apart. The same bound as
 * `grantRolePermissions` in `migration-helpers.ts`.
 */
const WRITTEN_WITH_ROLE_MS = 60_000;

/**
 * The bind parameters one statement may carry, well inside the strictest driver's ceiling (SQLite builds default to
 * 999), as the permission reload keeps them.
 */
const MAX_PARAMETERS = 900;

/** `items` in consecutive slices of at most `size`. */
function chunks<T>(items: T[], size: number): T[][] {
	const slices: T[][] = [];
	for (let offset = 0; offset < items.length; offset += size) {
		slices.push(items.slice(offset, offset + size));
	}
	return slices;
}

/** A stored date as epoch milliseconds. Text that names no offset is UTC, as SQLite stores it; unreadable is NaN. */
function millisecondsOf(value: string | number | Date | null): number {
	if (value === null || value === undefined) {
		return NaN;
	}
	if (value instanceof Date) {
		return value.getTime();
	}
	const text = String(value);
	if (/^\d+$/.test(text)) {
		return Number(text);
	}
	const isoText = text.replace(' ', 'T');
	return /(Z|[+-]\d{2}:?\d{2})$/.test(isoText) ? Date.parse(isoText) : Date.parse(`${isoText}Z`);
}

interface IManagerRole {
	id: string;
	tenantId: string;
	createdAt: string | Date;
}

interface IHeldGrant {
	id: string;
	roleId: string;
	enabled: boolean | number;
	description: string | null;
	createdByUserId: string | null;
	updatedByUserId: string | null;
	createdAt: string | Date;
	deletedAt: string | Date | null;
}

/**
 * Grants `ORG_CONTACT_VIEW` to the `MANAGER` role of every tenant.
 *
 * The contact list, one contact and an employee's contacts (`GET /organization-contact`, `/:id`,
 * `/employee/:employeeId`, and their GraphQL fields) stated no permission; they now take
 * `ORG_CONTACT_VIEW`, as the contact page and the count always did. `MANAGER` did not hold it by default, and its
 * contact pickers (project, invoice, time screens) read those routes, so `MANAGER` now holds it.
 * `DEFAULT_ROLE_PERMISSIONS` lists it for a new tenant's managers. A `role_permission` row is per-tenant data that only
 * a seed (at provisioning) or a migration (afterwards) writes, so without this migration the managers of every
 * existing tenant would lose the contacts they see today.
 *
 * **Who gets it: the `MANAGER` role, by name, in every tenant.** A role with no row gets one, switched on. A row that
 * exists is left as its tenant left it, unless the platform wrote it switched off and nobody touched it since, in which
 * case it is switched on (see the note in `up()`). A row a person created, changed or deleted stays exactly as it is.
 * Nothing is removed, no other role gains anything, and running it again changes nothing. It writes data only.
 *
 * **Not reverted by `down()`**, as the earlier grant migrations are not: once written, its rows cannot be told from the
 * grants a tenant administrator makes, and taking a permission back from every tenant is a decision of its own.
 */
export class GrantManagerOrganizationContactViewPermission1791000094400 implements MigrationInterface {
	name = 'GrantManagerOrganizationContactViewPermission1791000094400';

	/**
	 * Up Migration
	 *
	 * @param queryRunner
	 */
	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		const dbType = queryRunner.connection.options.type as DatabaseTypeEnum;
		const { truthy, falsy } = this.booleans(dbType);
		const run = (sql: string, parameters: unknown[] = []) =>
			queryRunner.query(replacePlaceholders(p(sql), dbType), parameters);
		const list = (values: readonly unknown[], start = 1) =>
			values.map((_, index) => `$${start + index}`).join(', ');

		// The roles that get the grant: each tenant's own, not deleted.
		const roles: IManagerRole[] = await run(
			`SELECT "role"."id", "role"."tenantId", "role"."createdAt"
			FROM "role"
			WHERE "role"."name" IN (${list(MANAGER_ORGANIZATION_CONTACT_VIEW_ROLES)})
				AND "role"."tenantId" IS NOT NULL
				AND "role"."deletedAt" IS NULL`,
			[...MANAGER_ORGANIZATION_CONTACT_VIEW_ROLES]
		);

		// Every row of the grant that already exists, deleted ones included. Read once, decided in code: MySQL refuses an
		// UPDATE whose subquery reads the table being updated, so the rows to switch on are named by id instead.
		const existing: IHeldGrant[] = await run(
			`SELECT "id", "roleId", "enabled", "description", "createdByUserId", "updatedByUserId", "createdAt", "deletedAt"
			FROM "role_permission" WHERE "permission" = $1`,
			[MANAGER_ORGANIZATION_CONTACT_VIEW_GRANT]
		);
		const byRole = new Map(existing.map((row) => [row.roleId, row]));

		const missing: IManagerRole[] = [];
		const switchOn: string[] = [];

		for (const role of roles) {
			const row = byRole.get(role.id);
			if (!row) {
				missing.push(role);
				continue;
			}

			// A row that exists is left as it is, unless the platform wrote it switched off and nobody touched it since.
			// Provisioning (`RolePermissionService.updateRolesAndPermissions`, when a tenant signs up) writes a row of
			// EVERY permission for every role, switched on only for the role's defaults, under the onboarding user's name
			// and seconds after the role; the permission reloads (`RolePermissionUtils.migrateRolePermissions`) write the
			// rows a role lacks with no author. Until now this grant was not a `MANAGER` default, so almost every tenant
			// holds such a switched-off row. A person who switches it in Roles & Permissions stamps `updatedByUserId`
			// (and moves `updatedAt`, checked in the statement below), a person who creates it again after deleting it
			// does so well after the role, and a deleted row was deleted by someone: those stay as they are. So does a
			// row whose `description` someone wrote.
			const isOff = row.enabled === false || Number(row.enabled) === 0;
			const isUnchanged = !row.updatedByUserId && !row.deletedAt && !row.description;
			if (isOff && isUnchanged && this.isWrittenAutomatically(role, row)) {
				switchOn.push(row.id);
			}
		}

		// MySQL and the SQLite drivers have no UUID column default, so those rows carry an id made here.
		const explicitId = dbType !== DatabaseTypeEnum.postgres;
		const columns = explicitId
			? `"id", "tenantId", "roleId", "permission", "enabled"`
			: `"tenantId", "roleId", "permission", "enabled"`;
		const perRow = explicitId ? 4 : 3;
		// `role_permission` is unique on (tenantId, roleId, permission), and on MySQL two API processes can run this
		// migration at once (only PostgreSQL runs are serialized). A row the other process, or an administrator, wrote
		// after our read is skipped, never overwritten: Postgres and SQLite share the ON CONFLICT form, and MySQL's no-op
		// update is its equivalent (INSERT IGNORE would also hide other errors).
		const onDuplicate =
			dbType === DatabaseTypeEnum.mysql ? ` ON DUPLICATE KEY UPDATE "id" = "id"` : ` ON CONFLICT DO NOTHING`;
		for (const batch of chunks(missing, Math.floor(MAX_PARAMETERS / perRow))) {
			const values: unknown[] = [];
			const groups = batch.map(({ tenantId, id: roleId }) => {
				const row = [tenantId, roleId, MANAGER_ORGANIZATION_CONTACT_VIEW_GRANT];
				const all = explicitId ? [uuidV4(), ...row] : row;
				const placeholders = list(all, values.length + 1);
				values.push(...all);
				return `(${placeholders}, ${truthy})`;
			});
			await run(`INSERT INTO "role_permission" (${columns}) VALUES ${groups.join(', ')}${onDuplicate}`, values);
		}

		// The update states again what made a row one to switch on, so a decision recorded after the read (the
		// permission routes take no migration lock) is kept. A change through those routes moves `updatedAt` past
		// `createdAt`; the platform's own writes leave the two equal.
		for (const batch of chunks(switchOn, MAX_PARAMETERS)) {
			await run(
				`UPDATE "role_permission" SET "enabled" = ${truthy}
				WHERE "id" IN (${list(batch)})
					AND "enabled" = ${falsy}
					AND "updatedByUserId" IS NULL
					AND "updatedAt" = "createdAt"
					AND "deletedAt" IS NULL
					AND "description" IS NULL`,
				batch
			);
		}

		console.log(
			chalk.green(
				`${this.name}: ${MANAGER_ORGANIZATION_CONTACT_VIEW_GRANT} — ${missing.length} row(s) inserted and ${switchOn.length} to switch on, for ${roles.length} role(s).`
			)
		);
	}

	/**
	 * Down Migration
	 *
	 * Takes nothing back. The rows `up()` wrote are ordinary grants that a tenant administrator may since have relied on
	 * or changed, and nothing tells them apart, so a revert keeps them, as the earlier grant migrations do.
	 *
	 * @param queryRunner
	 */
	public async down(queryRunner: QueryRunner): Promise<void> {
		void queryRunner;
		console.log(chalk.yellow(`${this.name}: down() keeps the grants it wrote.`));
	}

	/** The dialect's boolean literals. */
	private booleans(dbType: DatabaseTypeEnum): { truthy: string; falsy: string } {
		switch (dbType) {
			case DatabaseTypeEnum.sqlite:
			case DatabaseTypeEnum.betterSqlite3:
			case DatabaseTypeEnum.mysql:
				return { truthy: '1', falsy: '0' };
			case DatabaseTypeEnum.postgres:
				return { truthy: 'true', falsy: 'false' };
			default:
				throw Error(`Unsupported database: ${dbType}`);
		}
	}

	/**
	 * Whether the platform wrote the row rather than a person: a permission reload writes it with no author, signing a
	 * tenant up writes it with its role. Under MikroORM no create records its author, so there only the second counts.
	 */
	private isWrittenAutomatically(role: IManagerRole, row: IHeldGrant): boolean {
		const isReloadRow = !row.createdByUserId && process.env.DB_ORM !== 'mikro-orm';
		const sinceRole = millisecondsOf(row.createdAt) - millisecondsOf(role.createdAt);
		return isReloadRow || Math.abs(sinceRole) <= WRITTEN_WITH_ROLE_MS;
	}
}
