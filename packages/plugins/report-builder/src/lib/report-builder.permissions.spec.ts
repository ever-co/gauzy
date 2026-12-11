/**
 * The report builder's permissions, read the way the platform reads them with the plugin configured: the seed that
 * provisions a new tenant, and, for an existing tenant on a real SQLite database, the permission reload that runs on
 * upgrade before and after the plugin's grant step.
 */
// The core barrel boots the whole application graph: the plugin reaches its migration helpers, and its entities are
// declared over no-op decorators (their mapping is checked under both ORMs by the entities spec).
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
	MultiORMColumn: () => () => undefined,
	MultiORMEntity: () => () => undefined,
	TenantOrganizationBaseEntity: class {},
	MikroOrmBaseEntityRepository: class {}
}));
jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');
	const plugin = jest.requireActual('./report-builder.plugin').ReportBuilderPlugin;
	return { ...actual, getConfig: () => ({ ...actual.getConfig(), plugins: [plugin] }) };
});

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { environment } from '@gauzy/config';
import { IRole, ITenant, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import {
	REPORT_BUILDER_ROLE_GRANTS,
	SeedReportBuilderRolePermissions1791000037995
} from './database/migrations/1791000037995-SeedReportBuilderRolePermissions';
import { ReportBuilderPermission } from './report-builder.permissions';

type SeedModule = typeof import('@gauzy/core/src/lib/role-permission/role-permission.seed');
type ReloadModule = typeof import('@gauzy/core/src/lib/role-permission/utils');

// The kernel's entity graph loads first, as the core specs do, so the role permission entity resolves its relations.
jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
const { createRolePermissions } = jest.requireActual<SeedModule>(
	'@gauzy/core/src/lib/role-permission/role-permission.seed'
);
const { RolePermissionUtils } = jest.requireActual<ReloadModule>('@gauzy/core/src/lib/role-permission/utils');

const KEYS: string[] = Object.values(ReportBuilderPermission);
const EXTERNAL = ReportBuilderPermission.REPORT_SCHEDULE_EXTERNAL;
const ACME: ITenant = { id: '3a6c9e20-0000-4000-8000-000000000201', name: 'Acme' } as ITenant;

/** The grants of the plugin each role name holds, switched on, sorted. */
function pluginGrantsByRole(rows: Array<{ roleName: string; permission: string; enabled: boolean | number }>) {
	const granted: Record<string, string[]> = {};
	for (const role of Object.values(RolesEnum)) {
		granted[role] = [];
	}
	for (const row of rows) {
		const isPluginKey = KEYS.includes(row.permission);
		if (isPluginKey && Boolean(row.enabled)) {
			granted[row.roleName].push(row.permission);
		}
	}
	for (const role of Object.keys(granted)) {
		granted[role].sort();
	}
	return granted;
}

/** What the plugin's defaults give each role of a tenant, for every role the platform provisions. */
function plannedGrantsByRole(): Record<string, string[]> {
	const planned: Record<string, string[]> = {};
	for (const role of Object.values(RolesEnum)) {
		planned[role] = [...(REPORT_BUILDER_ROLE_GRANTS[role] ?? [])].sort();
	}
	return planned;
}

let savedDemo: boolean;

beforeAll(() => {
	savedDemo = environment.demo;
	environment.demo = false;
	jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterAll(() => {
	environment.demo = savedDemo;
	jest.restoreAllMocks();
});

describe('report builder permissions', () => {
	it('gives each role of a new tenant its default grants, and outside recipients to no role', async () => {
		const roles = Object.values(RolesEnum).map(
			(name, index) => ({ id: `role-${index}`, name, tenant: ACME }) as IRole
		);
		const saved: Array<{ roleName: string; permission: string; enabled: boolean }> = [];
		const dataSource = {
			manager: {
				save: async (rows: Array<{ role: IRole; permission: string; enabled: boolean }>) => {
					for (const row of rows) {
						saved.push({
							roleName: String(row.role.name),
							permission: row.permission,
							enabled: row.enabled
						});
					}
				}
			}
		};

		await createRolePermissions(dataSource as never, roles, [ACME]);

		expect(pluginGrantsByRole(saved)).toEqual(plannedGrantsByRole());
		const external = saved.filter((row) => row.permission === EXTERNAL);
		expect(external).toHaveLength(roles.length);
		expect(external.some((row) => row.enabled)).toBe(false);
	});

	describe('on an existing tenant', () => {
		let dataSource: DataSource;
		let dbPath: string;

		const grants = async () =>
			dataSource.query(
				`SELECT "role"."name" AS "roleName", "rp"."permission", "rp"."enabled" FROM "role_permission" "rp" JOIN "role" ON "role"."id" = "rp"."roleId"`
			);
		const reloadPermissions = async () => {
			const queryRunner = dataSource.createQueryRunner();
			try {
				await RolePermissionUtils.migrateRolePermissions(queryRunner);
			} finally {
				await queryRunner.release();
			}
		};
		const grantDefaults = async () => {
			const queryRunner = dataSource.createQueryRunner();
			try {
				await new SeedReportBuilderRolePermissions1791000037995().up(queryRunner);
			} finally {
				await queryRunner.release();
			}
		};

		beforeEach(async () => {
			dbPath = path.join(
				os.tmpdir(),
				`gauzy-report-builder-reload-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
			);
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: dbPath,
				synchronize: false,
				logging: false
			});
			await dataSource.initialize();
			await dataSource.query(
				`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL)`
			);
			await dataSource.query(
				`CREATE TABLE "role" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "name" varchar NOT NULL, "deletedAt" datetime)`
			);
			await dataSource.query(
				`CREATE TABLE "role_permission" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "roleId" varchar NOT NULL, "permission" varchar NOT NULL, "enabled" boolean NOT NULL DEFAULT (0), "createdByUserId" varchar, "updatedByUserId" varchar, "deletedAt" datetime)`
			);
			await dataSource.query(
				`CREATE UNIQUE INDEX "IDX_role_permission_unique" ON "role_permission" ("tenantId", "roleId", "permission")`
			);
			await dataSource.query(`INSERT INTO "tenant" ("id", "name") VALUES (?, ?)`, [ACME.id, ACME.name]);
			for (const name of Object.values(RolesEnum)) {
				await dataSource.query(`INSERT INTO "role" ("id", "tenantId", "name") VALUES (?, ?, ?)`, [
					`acme-${name}`,
					ACME.id,
					name
				]);
			}
		});

		afterEach(async () => {
			if (dataSource?.isInitialized) {
				await dataSource.destroy();
			}
			fs.rmSync(dbPath, { force: true });
		});

		it('is not granted by the permission reload, which adds the platform permissions only', async () => {
			await reloadPermissions();

			const rows = await grants();
			expect(rows.some((row: { permission: string }) => row.permission === PermissionsEnum.ALL_ORG_VIEW)).toBe(
				true
			);
			expect(rows.filter((row: { permission: string }) => KEYS.includes(row.permission))).toEqual([]);
		});

		it('is granted by the grant step, and kept as it is through a later permission reload', async () => {
			await reloadPermissions();
			await grantDefaults();
			const granted = await grants();

			await reloadPermissions();

			expect(pluginGrantsByRole(await grants())).toEqual(plannedGrantsByRole());
			expect(pluginGrantsByRole(await grants())).toEqual(pluginGrantsByRole(granted));
			const external = (await grants()).filter((row: { permission: string }) => row.permission === EXTERNAL);
			expect(external).toEqual([]);
		});
	});
});
