import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { PermissionsEnum } from '@gauzy/contracts';
import { DEFAULT_ROLE_PERMISSIONS } from '../role-permission/default-role-permissions';
import { grantRolePermissions, RoleGrants, roleGrantsOf } from './migration-helpers';

const ACME = 'acme';
const GLOBEX = 'globex';
const MARIE = '6f1c2a40-0000-4000-8000-000000000001';

/** When the tenants signed up: their roles are created then. */
const SIGN_UP = '2026-10-01 08:00:00';

/** When signing up wrote the roles' rows: in the same command, seconds after the roles. */
const SIGN_UP_ROWS = '2026-10-01 08:00:02';

/** When Marie, weeks later, deleted a grant and created it again switched off. */
const RECREATED = '2026-11-20 14:30:00';

const GRANTS: RoleGrants = {
	ADMIN: ['ACME_VIEW', 'ACME_EDIT'],
	EMPLOYEE: ['ACME_VIEW']
};

function defaultsOf(role: string): readonly string[] {
	return DEFAULT_ROLE_PERMISSIONS.find((entry) => entry.role === role)?.defaultEnabledPermissions ?? [];
}

function firstPlatformPermission(matches: (permission: string) => boolean): string {
	const permission = Object.values(PermissionsEnum).find(matches);
	if (!permission) {
		throw new Error('The platform catalogue holds no such permission');
	}
	return permission;
}

/** A permission of the platform the administrator role's defaults leave out: provisioning writes it switched off. */
const PROVISIONED_OFF = firstPlatformPermission((permission) => !defaultsOf('ADMIN').includes(permission));

/** A permission of the platform the administrator role's defaults switch on: provisioning writes it switched on. */
const PROVISIONED_ON = firstPlatformPermission((permission) => defaultsOf('ADMIN').includes(permission));

interface IGrant {
	roleId: string;
	permission: string;
	enabled: number;
}

describe('roleGrantsOf', () => {
	it("lists each role's permissions in the contributions' order, and skips a permission no role defaults to", () => {
		const grants = roleGrantsOf([
			{ value: 'ACME_VIEW', label: 'View', defaultFor: ['ADMIN', 'EMPLOYEE'] },
			{ value: 'ACME_EDIT', label: 'Edit', defaultFor: ['ADMIN'] },
			{ value: 'ACME_SEND', label: 'Send' }
		]);

		expect(grants).toEqual({ ADMIN: ['ACME_VIEW', 'ACME_EDIT'], EMPLOYEE: ['ACME_VIEW'] });
	});

	it('leaves out a role name no tenant is provisioned with, as the seed does', () => {
		const grants = roleGrantsOf([
			{ value: 'ACME_VIEW', label: 'View', defaultFor: ['ADMIN', 'ACCOUNTANT', 'DATA_ENTRY'] }
		]);

		expect(grants).toEqual({ ADMIN: ['ACME_VIEW'], DATA_ENTRY: ['ACME_VIEW'] });
	});
});

describe('grantRolePermissions on SQLite', () => {
	let dataSource: DataSource;
	let queryRunner: QueryRunner;
	let dbPath: string;

	const grants = async (): Promise<IGrant[]> =>
		dataSource.query(
			`SELECT "roleId", "permission", "enabled" FROM "role_permission" ORDER BY "roleId", "permission"`
		);

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-role-grants-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query(
			`CREATE TABLE "role" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "name" varchar NOT NULL, "deletedAt" datetime)`
		);
		await dataSource.query(
			`CREATE TABLE "role_permission" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "roleId" varchar NOT NULL, "permission" varchar NOT NULL, "enabled" boolean NOT NULL DEFAULT (0), "createdByUserId" varchar, "updatedByUserId" varchar, "deletedAt" datetime)`
		);
		await dataSource.query(
			`CREATE UNIQUE INDEX "IDX_role_permission_unique" ON "role_permission" ("tenantId", "roleId", "permission")`
		);
		await dataSource.query(
			`INSERT INTO "role" ("id", "createdAt", "tenantId", "name", "deletedAt") VALUES
				('acme-admin', '${SIGN_UP}', '${ACME}', 'ADMIN', NULL),
				('acme-employee', '${SIGN_UP}', '${ACME}', 'EMPLOYEE', NULL),
				('acme-viewer', '${SIGN_UP}', '${ACME}', 'VIEWER', NULL),
				('globex-admin', '${SIGN_UP}', '${GLOBEX}', 'ADMIN', NULL),
				('globex-old-admin', '${SIGN_UP}', '${GLOBEX}', 'ADMIN', '2026-01-01 00:00:00'),
				('template-admin', '${SIGN_UP}', NULL, 'ADMIN', NULL)`
		);
		queryRunner = dataSource.createQueryRunner();
	});

	afterEach(async () => {
		await queryRunner.release();
		await dataSource.destroy();
		fs.rmSync(dbPath, { force: true });
	});

	it('gives every live tenant role named its permissions, switched on, and no other role', async () => {
		await grantRolePermissions(queryRunner, GRANTS);

		expect(await grants()).toEqual([
			{ roleId: 'acme-admin', permission: 'ACME_EDIT', enabled: 1 },
			{ roleId: 'acme-admin', permission: 'ACME_VIEW', enabled: 1 },
			{ roleId: 'acme-employee', permission: 'ACME_VIEW', enabled: 1 },
			{ roleId: 'globex-admin', permission: 'ACME_EDIT', enabled: 1 },
			{ roleId: 'globex-admin', permission: 'ACME_VIEW', enabled: 1 }
		]);
	});

	it('switches on a platform grant the permission reload wrote switched off, and leaves decided and deleted grants as they are', async () => {
		await dataSource.query(
			`INSERT INTO "role_permission" ("id", "tenantId", "roleId", "permission", "enabled", "updatedByUserId", "deletedAt") VALUES
				('provisioned', '${ACME}', 'acme-admin', '${PROVISIONED_OFF}', 0, NULL, NULL),
				('decided', '${ACME}', 'acme-admin', 'ACME_EDIT', 0, '${MARIE}', NULL),
				('deleted', '${GLOBEX}', 'globex-admin', 'ACME_VIEW', 0, NULL, '2026-01-01 00:00:00')`
		);

		await grantRolePermissions(queryRunner, { ...GRANTS, ADMIN: [...GRANTS.ADMIN, PROVISIONED_OFF] });

		const rows = await grants();
		expect(rows).toContainEqual({ roleId: 'acme-admin', permission: PROVISIONED_OFF, enabled: 1 });
		expect(rows).toContainEqual({ roleId: 'acme-admin', permission: 'ACME_EDIT', enabled: 0 });
		expect(rows).toContainEqual({ roleId: 'globex-admin', permission: 'ACME_VIEW', enabled: 0 });
		expect(rows).toHaveLength(7);
	});

	it("switches on a platform grant signing the tenant up wrote switched off under its creator's name", async () => {
		await dataSource.query(
			`INSERT INTO "role_permission" ("id", "createdAt", "updatedAt", "tenantId", "roleId", "permission", "enabled", "createdByUserId") VALUES ('sign-up', '${SIGN_UP_ROWS}', '${SIGN_UP_ROWS}', '${ACME}', 'acme-admin', '${PROVISIONED_OFF}', 0, '${MARIE}')`
		);

		await grantRolePermissions(queryRunner, { ADMIN: [PROVISIONED_OFF] });

		expect(await grants()).toContainEqual({ roleId: 'acme-admin', permission: PROVISIONED_OFF, enabled: 1 });
	});

	it('leaves off a platform grant an administrator deleted and created again switched off', async () => {
		await dataSource.query(
			`INSERT INTO "role_permission" ("id", "createdAt", "updatedAt", "tenantId", "roleId", "permission", "enabled", "createdByUserId") VALUES ('recreated', '${RECREATED}', '${RECREATED}', '${ACME}', 'acme-admin', '${PROVISIONED_OFF}', 0, '${MARIE}')`
		);

		await grantRolePermissions(queryRunner, { ADMIN: [PROVISIONED_OFF] });

		expect(await grants()).toContainEqual({ roleId: 'acme-admin', permission: PROVISIONED_OFF, enabled: 0 });
	});

	describe('under MikroORM, where no create records its author', () => {
		const orm = process.env.DB_ORM;

		beforeEach(() => {
			process.env.DB_ORM = 'mikro-orm';
		});

		afterEach(() => {
			if (orm === undefined) {
				delete process.env.DB_ORM;
				return;
			}
			process.env.DB_ORM = orm;
		});

		it('switches on a grant written with its role, and leaves off one an administrator created later', async () => {
			await dataSource.query(
				`INSERT INTO "role_permission" ("id", "createdAt", "updatedAt", "tenantId", "roleId", "permission", "enabled") VALUES
					('sign-up', '${SIGN_UP_ROWS}', '${SIGN_UP_ROWS}', '${GLOBEX}', 'globex-admin', '${PROVISIONED_OFF}', 0),
					('recreated', '${RECREATED}', '${RECREATED}', '${ACME}', 'acme-admin', '${PROVISIONED_OFF}', 0)`
			);

			await grantRolePermissions(queryRunner, { ADMIN: [PROVISIONED_OFF] });

			const rows = await grants();
			expect(rows).toContainEqual({ roleId: 'globex-admin', permission: PROVISIONED_OFF, enabled: 1 });
			expect(rows).toContainEqual({ roleId: 'acme-admin', permission: PROVISIONED_OFF, enabled: 0 });
		});
	});

	it('leaves off a platform grant an administrator switched off, once their account is deleted', async () => {
		await dataSource.query(
			`INSERT INTO "role_permission" ("id", "createdAt", "updatedAt", "tenantId", "roleId", "permission", "enabled", "createdByUserId", "updatedByUserId") VALUES ('decided', '2026-10-01 08:00:00', '2026-11-20 14:30:00', '${ACME}', 'acme-admin', '${PROVISIONED_OFF}', 0, NULL, NULL)`
		);

		await grantRolePermissions(queryRunner, { ADMIN: [PROVISIONED_OFF] });

		expect(await grants()).toContainEqual({ roleId: 'acme-admin', permission: PROVISIONED_OFF, enabled: 0 });
	});

	it.each([
		['a permission only a plugin declares', 'ACME_VIEW'],
		["a platform permission the role's defaults switch on", PROVISIONED_ON]
	])(
		'leaves off a switched-off grant of %s, which no provisioning writes switched off',
		async (_kind, permission) => {
			await dataSource.query(
				`INSERT INTO "role_permission" ("id", "tenantId", "roleId", "permission", "enabled") VALUES ('unattributed', '${ACME}', 'acme-admin', ?, 0)`,
				[permission]
			);

			await grantRolePermissions(queryRunner, { ADMIN: [permission] });

			expect(await grants()).toContainEqual({ roleId: 'acme-admin', permission, enabled: 0 });
		}
	);

	it('leaves a provisioned grant off when an administrator decides it between the read and the write', async () => {
		await dataSource.query(
			`INSERT INTO "role_permission" ("id", "createdAt", "updatedAt", "tenantId", "roleId", "permission", "enabled") VALUES ('provisioned', '2026-10-01 08:00:00', '2026-10-01 08:00:00', '${ACME}', 'acme-admin', '${PROVISIONED_OFF}', 0)`
		);
		const run = queryRunner.query.bind(queryRunner);
		jest.spyOn(queryRunner, 'query').mockImplementation((async (sql: string, parameters?: unknown[]) => {
			if (sql.startsWith('UPDATE')) {
				await run(
					`UPDATE "role_permission" SET "enabled" = 0, "updatedAt" = '2026-12-08 10:00:00' WHERE "id" = 'provisioned'`
				);
			}
			return run(sql, parameters);
		}) as never);

		await grantRolePermissions(queryRunner, { ADMIN: [PROVISIONED_OFF] });

		expect(await grants()).toContainEqual({ roleId: 'acme-admin', permission: PROVISIONED_OFF, enabled: 0 });
	});

	it('changes nothing when it runs again', async () => {
		await grantRolePermissions(queryRunner, GRANTS);
		const once = await grants();

		await grantRolePermissions(queryRunner, GRANTS);

		expect(await grants()).toEqual(once);
	});

	it('keeps a grant an administrator writes between the read and the insert, and inserts the others', async () => {
		const run = queryRunner.query.bind(queryRunner);
		jest.spyOn(queryRunner, 'query').mockImplementation((async (sql: string, parameters?: unknown[]) => {
			if (sql.startsWith('INSERT')) {
				await run(
					`INSERT INTO "role_permission" ("id", "tenantId", "roleId", "permission", "enabled", "createdByUserId") VALUES ('meanwhile', '${ACME}', 'acme-admin', 'ACME_EDIT', 0, '${MARIE}')`
				);
			}
			return run(sql, parameters);
		}) as never);

		await grantRolePermissions(queryRunner, GRANTS);

		expect(await grants()).toEqual([
			{ roleId: 'acme-admin', permission: 'ACME_EDIT', enabled: 0 },
			{ roleId: 'acme-admin', permission: 'ACME_VIEW', enabled: 1 },
			{ roleId: 'acme-employee', permission: 'ACME_VIEW', enabled: 1 },
			{ roleId: 'globex-admin', permission: 'ACME_EDIT', enabled: 1 },
			{ roleId: 'globex-admin', permission: 'ACME_VIEW', enabled: 1 }
		]);
		expect(
			await dataSource.query(`SELECT "id", "createdByUserId" FROM "role_permission" WHERE "id" = 'meanwhile'`)
		).toEqual([{ id: 'meanwhile', createdByUserId: MARIE }]);
	});
});

describe('grantRolePermissions on PostgreSQL and MySQL', () => {
	/** A runner that records each statement and answers the role read with `roles` and the grant read with `held`. */
	function recordingRunner(type: 'postgres' | 'mysql', roles: unknown[], held: unknown[] = []) {
		const statements: Array<{ sql: string; parameters: unknown[] }> = [];
		const queryRunner = {
			connection: { options: { type } },
			query: async (sql: string, parameters: unknown[] = []) => {
				statements.push({ sql, parameters });
				const readsRoles = sql.includes('FROM "role" ') || sql.includes('FROM `role` ');
				if (readsRoles) {
					return roles;
				}
				const readsGrants = sql.startsWith('SELECT') && sql.includes('role_permission');
				if (readsGrants) {
					return held;
				}
				return [];
			}
		} as unknown as QueryRunner;
		return { queryRunner, statements };
	}

	it('writes nothing, and reads nothing, when no role receives a permission', async () => {
		const { queryRunner, statements } = recordingRunner('postgres', []);

		await grantRolePermissions(queryRunner, {});

		expect(statements).toEqual([]);
	});

	it('inserts the missing grants 200 rows to a statement', async () => {
		const roles = Array.from({ length: 201 }, (_value, index) => ({
			id: `admin-${index}`,
			tenantId: `tenant-${index}`,
			name: 'ADMIN'
		}));
		const { queryRunner, statements } = recordingRunner('mysql', roles);

		await grantRolePermissions(queryRunner, { ADMIN: ['ACME_VIEW'] });

		const inserts = statements.filter((statement) => statement.sql.startsWith('INSERT INTO `role_permission`'));
		expect(inserts.map((insert) => insert.parameters.length)).toEqual([800, 4]);
	});

	it.each([
		['postgres', 'VALUES ($1, $2, $3, $4, true) ON CONFLICT ("tenantId", "roleId", "permission") DO NOTHING'],
		['mysql', 'VALUES (?, ?, ?, ?, 1) ON DUPLICATE KEY UPDATE `id` = `id`']
	] as const)(
		'on %s, skips only a grant the unique index already holds, leaving that row as it is',
		async (type, ending) => {
			const roles = [{ id: 'acme-admin', tenantId: ACME, name: 'ADMIN' }];
			const { queryRunner, statements } = recordingRunner(type, roles);

			await grantRolePermissions(queryRunner, { ADMIN: ['ACME_VIEW'] });

			const inserts = statements.filter((statement) => statement.sql.startsWith('INSERT'));
			expect(inserts).toHaveLength(1);
			expect(inserts[0].sql.endsWith(ending)).toBe(true);
		}
	);

	it('switches a provisioned grant on only while nobody has changed it when it is written', async () => {
		const roles = [
			{ id: 'acme-admin', tenantId: ACME, name: 'ADMIN', createdAt: new Date('2026-10-01T08:00:00Z') }
		];
		const held = [
			{
				id: 'provisioned',
				roleId: 'acme-admin',
				permission: PROVISIONED_OFF,
				enabled: false,
				createdByUserId: null,
				updatedByUserId: null,
				createdAt: new Date('2026-11-02T03:00:00Z'),
				deletedAt: null
			}
		];
		const { queryRunner, statements } = recordingRunner('postgres', roles, held);

		await grantRolePermissions(queryRunner, { ADMIN: [PROVISIONED_OFF] });

		expect(statements[statements.length - 1]).toEqual({
			sql: 'UPDATE "role_permission" SET "enabled" = true WHERE "id" = $1 AND "enabled" = false AND "updatedByUserId" IS NULL AND "updatedAt" = "createdAt" AND "deletedAt" IS NULL',
			parameters: ['provisioned']
		});
	});
});
