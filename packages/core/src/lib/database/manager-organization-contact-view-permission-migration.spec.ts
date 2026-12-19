import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { PermissionsEnum } from '@gauzy/contracts';
import { DEFAULT_ROLE_PERMISSIONS } from '../role-permission/default-role-permissions';
import { CoreRolePermissionsReload1791000000500 } from './migrations/1791000000500-CoreRolePermissionsReload';
import { GrantManagerOrganizationContactViewPermission1791000094400 } from './migrations/1791000094400-GrantManagerOrganizationContactViewPermission';

/**
 * The contact list, one contact and an employee's contacts take `ORG_CONTACT_VIEW` now, and `MANAGER` gets it by
 * default. A new tenant's managers get it from `DEFAULT_ROLE_PERMISSIONS`; the migration gives
 * it to the `MANAGER` role of every existing tenant, and to nobody else.
 *
 * Provisioning wrote a switched-off row of it for every `MANAGER` when each tenant signed up, under the onboarding
 * user's name and seconds after the role; a permission reload writes the same with no author. Such a row, never
 * changed, is switched on. A row somebody changed, deleted, or created again is that tenant's decision and stays.
 *
 * The SQLite branch runs for real on the `role_permission` DDL the migration chain leaves behind (the last SQLite
 * rebuild of the table plus the unique index), read from those migrations' sources so the fixture cannot drift from
 * the chain — the fixture of `manager-task-setting-availability-permissions-migration.spec.ts`.
 */
const LAST_SQLITE_ROLE_PERMISSION_MIGRATION = '1740811220961-AlterBaseEntityAddDeletedByUserIdColumn.ts';

function currentSqliteRolePermissionSchema(): { table: string; indexes: string[] } {
	const source = fs.readFileSync(path.join(__dirname, 'migrations', LAST_SQLITE_ROLE_PERMISSION_MIGRATION), 'utf8');
	const up = source.slice(
		source.indexOf('public async sqliteUpQueryRunner'),
		source.indexOf('public async sqliteDownQueryRunner')
	);
	const tables = up.match(/CREATE TABLE "temporary_role_permission" \([^`]*\)/g) ?? [];
	const table = tables[tables.length - 1].replace('"temporary_role_permission"', '"role_permission"');
	const indexes = up.match(/CREATE INDEX "[^"]+" ON "role_permission" \([^)]*\)/g) ?? [];
	return { table, indexes: [...new Set(indexes)] };
}

const VIEW = 'ORG_CONTACT_VIEW';

const TENANT_A = 'a0000000-0000-4000-8000-000000000001';
const TENANT_B = 'a0000000-0000-4000-8000-000000000002';
const SUPER_ADMIN_A = 'b0000000-0000-4000-8000-000000000001';
const ADMIN_A = 'b0000000-0000-4000-8000-000000000002';
const MANAGER_A = 'b0000000-0000-4000-8000-000000000003';
const EMPLOYEE_A = 'b0000000-0000-4000-8000-000000000004';
const VIEWER_A = 'b0000000-0000-4000-8000-000000000005';
const DELETED_MANAGER_A = 'b0000000-0000-4000-8000-000000000006';
/** Tenant B's managers: one role per case, as several tenants would each hold one. */
const MANAGER_SWITCHED_OFF = 'b0000000-0000-4000-8000-000000000011';
const MANAGER_MISSING = 'b0000000-0000-4000-8000-000000000012';
const MANAGER_RELOAD = 'b0000000-0000-4000-8000-000000000013';
const MANAGER_RECREATED = 'b0000000-0000-4000-8000-000000000014';
const MANAGER_DELETED_ROW = 'b0000000-0000-4000-8000-000000000015';
const MANAGER_GRANTED = 'b0000000-0000-4000-8000-000000000016';
const MANAGER_DESCRIBED = 'b0000000-0000-4000-8000-000000000017';
const ONBOARDING_USER = 'd0000000-0000-4000-8000-000000000001';
const ADMIN_USER = 'd0000000-0000-4000-8000-000000000002';

/** When the tenants signed up: their roles are created then. */
const SIGN_UP = '2026-10-01 08:00:00';
/** When signing up wrote the roles' rows: in the same command, seconds after the roles. */
const SIGN_UP_ROWS = '2026-10-01 08:00:02';
/** When a permission reload wrote the rows a role lacked. */
const RELOAD = '2026-11-01 03:00:00';
/** When an administrator changed a row, or deleted one and created it again. */
const LATER = '2026-11-20 14:30:00';

/** [roleId, tenantId, name, deletedAt] — the names the migration (and the permission reload) match by. */
const ROLES: Array<[string, string, string, string | null]> = [
	[SUPER_ADMIN_A, TENANT_A, 'SUPER_ADMIN', null],
	[ADMIN_A, TENANT_A, 'ADMIN', null],
	[MANAGER_A, TENANT_A, 'MANAGER', null],
	[EMPLOYEE_A, TENANT_A, 'EMPLOYEE', null],
	[VIEWER_A, TENANT_A, 'VIEWER', null],
	[DELETED_MANAGER_A, TENANT_A, 'MANAGER', '2026-01-01 00:00:00'],
	[MANAGER_SWITCHED_OFF, TENANT_B, 'MANAGER', null],
	[MANAGER_MISSING, TENANT_B, 'MANAGER', null],
	[MANAGER_RELOAD, TENANT_B, 'MANAGER', null],
	[MANAGER_RECREATED, TENANT_B, 'MANAGER', null],
	[MANAGER_DELETED_ROW, TENANT_B, 'MANAGER', null],
	[MANAGER_GRANTED, TENANT_B, 'MANAGER', null],
	[MANAGER_DESCRIBED, TENANT_B, 'MANAGER', null]
];
const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** [n, tenantId, roleId, permission, enabled, createdAt, updatedAt, createdByUserId, updatedByUserId, deletedAt, description] */
type Row = [
	number,
	string,
	string,
	string,
	number,
	string,
	string,
	string | null,
	string | null,
	string | null,
	string | null
];
const ROWS: Row[] = [
	// Tenant A's manager: written off at sign-up, never changed → switched on
	[1, TENANT_A, MANAGER_A, VIEW, 0, SIGN_UP_ROWS, SIGN_UP_ROWS, ONBOARDING_USER, null, null, null],
	// An administrator switched it off → left as it is
	[2, TENANT_B, MANAGER_SWITCHED_OFF, VIEW, 0, SIGN_UP_ROWS, LATER, ONBOARDING_USER, ADMIN_USER, null, null],
	// MANAGER_MISSING holds no row → inserted
	// Written off by a permission reload, with no author → switched on
	[3, TENANT_B, MANAGER_RELOAD, VIEW, 0, RELOAD, RELOAD, null, null, null, null],
	// An administrator deleted it and created it again, switched off, weeks after the role → left as it is
	[4, TENANT_B, MANAGER_RECREATED, VIEW, 0, LATER, LATER, ADMIN_USER, null, null, null],
	// Deleted by someone → neither restored nor written again
	[5, TENANT_B, MANAGER_DELETED_ROW, VIEW, 0, SIGN_UP_ROWS, LATER, ONBOARDING_USER, ADMIN_USER, LATER, null],
	// An administrator granted it already → left as it is
	[6, TENANT_B, MANAGER_GRANTED, VIEW, 1, SIGN_UP_ROWS, LATER, ONBOARDING_USER, ADMIN_USER, null, null],
	// Somebody wrote a description on it → left as it is
	[7, TENANT_B, MANAGER_DESCRIBED, VIEW, 0, SIGN_UP_ROWS, SIGN_UP_ROWS, ONBOARDING_USER, null, null, 'Off: no CRM'],
	// The other roles' rows, as sign-up wrote them → untouched: only MANAGER gains anything
	[8, TENANT_A, VIEWER_A, VIEW, 0, SIGN_UP_ROWS, SIGN_UP_ROWS, ONBOARDING_USER, null, null, null],
	[9, TENANT_A, EMPLOYEE_A, VIEW, 1, SIGN_UP_ROWS, SIGN_UP_ROWS, ONBOARDING_USER, null, null, null],
	// An unrelated grant of the manager → untouched
	[10, TENANT_A, MANAGER_A, 'ORG_CONTACT_EDIT', 0, SIGN_UP_ROWS, SIGN_UP_ROWS, ONBOARDING_USER, null, null, null]
];

const GRANTS_SQL = `SELECT "tenantId", "roleId", "permission", "enabled" FROM "role_permission"
	WHERE "permission" = 'ORG_CONTACT_VIEW' AND "deletedAt" IS NULL`;

type GrantRow = { tenantId: string; roleId: string; permission: string; enabled: number };

const sorted = (rows: GrantRow[]) =>
	[...rows].sort((a, b) =>
		(a.tenantId + a.roleId + a.permission).localeCompare(b.tenantId + b.roleId + b.permission)
	);

const ALL_SQL = 'SELECT * FROM "role_permission" ORDER BY "tenantId", "roleId", "permission"';

describe('DEFAULT_ROLE_PERMISSIONS — a new tenant’s managers read the contacts', () => {
	it('lists ORG_CONTACT_VIEW among the defaults of MANAGER', () => {
		const manager = DEFAULT_ROLE_PERMISSIONS.find(({ role }) => role === 'MANAGER');

		expect(manager.defaultEnabledPermissions).toContain(PermissionsEnum.ORG_CONTACT_VIEW);
	});

	it('gives ORG_CONTACT_VIEW to SUPER_ADMIN, ADMIN, EMPLOYEE and MANAGER, and to no other role', () => {
		expect(
			DEFAULT_ROLE_PERMISSIONS.filter(({ defaultEnabledPermissions }) =>
				defaultEnabledPermissions.includes(PermissionsEnum.ORG_CONTACT_VIEW)
			)
				.map(({ role }) => role)
				.sort()
		).toEqual(['ADMIN', 'EMPLOYEE', 'MANAGER', 'SUPER_ADMIN']);
	});
});

describe('GrantManagerOrganizationContactViewPermission1791000094400 — the managers read the contacts', () => {
	let dataSource: DataSource;
	let dbPath: string;

	async function createFixture(source: DataSource): Promise<void> {
		const { table, indexes } = currentSqliteRolePermissionSchema();
		await source.query('CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar)');
		await source.query(
			'CREATE TABLE "role" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar, "tenantId" varchar, "createdAt" datetime, "deletedAt" datetime)'
		);
		await source.query('CREATE TABLE "user" ("id" varchar PRIMARY KEY NOT NULL)');
		await source.query(`INSERT INTO "tenant" ("id", "name") VALUES (?, 'A'), (?, 'B')`, [TENANT_A, TENANT_B]);
		await source.query('INSERT INTO "user" ("id") VALUES (?), (?)', [ONBOARDING_USER, ADMIN_USER]);
		for (const [role, tenant, name, deletedAt] of ROLES) {
			await source.query(
				'INSERT INTO "role" ("id", "tenantId", "name", "createdAt", "deletedAt") VALUES (?, ?, ?, ?, ?)',
				[role, tenant, name, SIGN_UP, deletedAt]
			);
		}
		await source.query(table);
		for (const index of indexes) {
			await source.query(index);
		}
		await source.query(
			`CREATE UNIQUE INDEX "IDX_role_permission_unique" ON "role_permission" ("tenantId", "roleId", "permission")`
		);
		for (const [
			n,
			tenantId,
			roleId,
			permission,
			enabled,
			createdAt,
			updatedAt,
			createdBy,
			updatedBy,
			deletedAt,
			description
		] of ROWS) {
			await source.query(
				`INSERT INTO "role_permission" ("id", "tenantId", "roleId", "permission", "enabled", "isActive", "isArchived", "createdAt", "updatedAt", "createdByUserId", "updatedByUserId", "deletedAt", "description")
				VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?)`,
				[
					id(n),
					tenantId,
					roleId,
					permission,
					enabled,
					createdAt,
					updatedAt,
					createdBy,
					updatedBy,
					deletedAt,
					description
				]
			);
		}
	}

	beforeEach(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		dbPath = path.join(
			os.tmpdir(),
			`gauzy-manager-organization-contact-view-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
		);
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: dbPath,
			migrations: [GrantManagerOrganizationContactViewPermission1791000094400],
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		await createFixture(dataSource);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	it('gives every live MANAGER role the grant, keeps what someone decided, and nobody else gains', async () => {
		await dataSource.runMigrations({ transaction: 'each' });

		expect(sorted(await dataSource.query(GRANTS_SQL))).toEqual(
			sorted([
				{ tenantId: TENANT_A, roleId: MANAGER_A, permission: VIEW, enabled: 1 },
				{ tenantId: TENANT_B, roleId: MANAGER_SWITCHED_OFF, permission: VIEW, enabled: 0 },
				{ tenantId: TENANT_B, roleId: MANAGER_MISSING, permission: VIEW, enabled: 1 },
				{ tenantId: TENANT_B, roleId: MANAGER_RELOAD, permission: VIEW, enabled: 1 },
				{ tenantId: TENANT_B, roleId: MANAGER_RECREATED, permission: VIEW, enabled: 0 },
				{ tenantId: TENANT_B, roleId: MANAGER_GRANTED, permission: VIEW, enabled: 1 },
				{ tenantId: TENANT_B, roleId: MANAGER_DESCRIBED, permission: VIEW, enabled: 0 },
				// The other roles' rows, as they were
				{ tenantId: TENANT_A, roleId: VIEWER_A, permission: VIEW, enabled: 0 },
				{ tenantId: TENANT_A, roleId: EMPLOYEE_A, permission: VIEW, enabled: 1 }
			])
		);
	});

	it('changes no row it found, except the switched-off ones nobody touched, which it switches on', async () => {
		const before = await dataSource.query('SELECT * FROM "role_permission" ORDER BY "id"');

		await dataSource.runMigrations({ transaction: 'each' });

		const after = await dataSource.query(
			`SELECT * FROM "role_permission" WHERE "id" IN (${ROWS.map(() => '?').join(', ')}) ORDER BY "id"`,
			ROWS.map(([n]) => id(n))
		);
		const switchedOn = new Set([id(1), id(3)]);
		expect(after).toEqual(
			before.map((row: { id: string }) => (switchedOn.has(row.id) ? { ...row, enabled: 1 } : row))
		);
	});

	it('inserts one row, switched on, for a manager that had none', async () => {
		await dataSource.runMigrations({ transaction: 'each' });

		expect(
			await dataSource.query(
				'SELECT "tenantId", "permission", "enabled", "description", "createdByUserId", "updatedByUserId", "deletedAt" FROM "role_permission" WHERE "roleId" = ?',
				[MANAGER_MISSING]
			)
		).toEqual([
			{
				tenantId: TENANT_B,
				permission: VIEW,
				enabled: 1,
				description: null,
				createdByUserId: null,
				updatedByUserId: null,
				deletedAt: null
			}
		]);
	});

	it('gives nothing to a deleted role, nor to SUPER_ADMIN or ADMIN', async () => {
		await dataSource.runMigrations({ transaction: 'each' });

		for (const roleId of [DELETED_MANAGER_A, SUPER_ADMIN_A, ADMIN_A]) {
			expect(
				await dataSource.query('SELECT COUNT(*) AS "count" FROM "role_permission" WHERE "roleId" = ?', [roleId])
			).toEqual([{ count: 0 }]);
		}
	});

	it('changes nothing when it runs again', async () => {
		await dataSource.runMigrations({ transaction: 'each' });
		const once = await dataSource.query('SELECT * FROM "role_permission" ORDER BY "id"');

		const queryRunner = dataSource.createQueryRunner();
		await new GrantManagerOrganizationContactViewPermission1791000094400().up(queryRunner);
		await queryRunner.release();

		expect(await dataSource.query('SELECT * FROM "role_permission" ORDER BY "id"')).toEqual(once);
	});

	it('keeps the grants it wrote when it is reverted, as the earlier grant migrations do', async () => {
		await dataSource.runMigrations({ transaction: 'each' });
		const granted = await dataSource.query(ALL_SQL);

		await dataSource.undoLastMigration({ transaction: 'each' });

		expect(await dataSource.query(ALL_SQL)).toEqual(granted);
	});

	/**
	 * On an upgrade where a permission reload runs before this migration, the reload reads the defaults the deployed
	 * code carries (this grant included for MANAGER) and writes it, switched on, for a role that lacks it. This runs the
	 * real reload and this migration, in their timestamp order, and checks every live manager ends up holding the grant,
	 * except where someone decided otherwise.
	 */
	it('after a permission reload in the same upgrade, still leaves every undecided manager holding it', async () => {
		await dataSource.destroy();
		const both = new DataSource({
			type: 'better-sqlite3',
			database: dbPath,
			migrations: [
				CoreRolePermissionsReload1791000000500,
				GrantManagerOrganizationContactViewPermission1791000094400
			],
			synchronize: false,
			logging: false
		});
		await both.initialize();
		try {
			const ran = await both.runMigrations({ transaction: 'each' });
			expect(ran.map((migration) => migration.name)).toEqual([
				'CoreRolePermissionsReload1791000000500',
				'GrantManagerOrganizationContactViewPermission1791000094400'
			]);

			const rows: GrantRow[] = await both.query(GRANTS_SQL);
			const enabledOf = (roleId: string) => rows.filter((row) => row.roleId === roleId).map((row) => row.enabled);

			for (const roleId of [MANAGER_A, MANAGER_MISSING, MANAGER_RELOAD, MANAGER_GRANTED]) {
				expect(enabledOf(roleId)).toEqual([1]);
			}
			for (const roleId of [MANAGER_SWITCHED_OFF, MANAGER_RECREATED, MANAGER_DESCRIBED, VIEWER_A]) {
				expect(enabledOf(roleId)).toEqual([0]);
			}
		} finally {
			await both.destroy();
		}
	});
});
