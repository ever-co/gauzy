/**
 * The tables of the HR record, created on a real SQLite file database: their columns, indexes, unique rules and
 * foreign keys; a second run changes nothing and `down` drops them. PostgreSQL and MySQL have no server here: a
 * runner that records each statement shows what the migration sends them.
 */
// The core barrel boots the whole application graph; the migration calls only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { ACME, createPlatformTables, insertRow, runTableMigration } from '../../testing/hr-record-database';
import { IHrTableSpec, tableIndexes } from '../hr-lifecycle-tables';
import { CreateHrRecordTables1791000095100, HR_RECORD_TABLES } from './1791000095100-CreateHrRecordTables';

const TABLE_NAMES = [
	'organization_branch',
	'employee_hr_profile',
	'employee_personal_detail',
	'employee_emergency_contact',
	'employee_education',
	'employee_previous_employment',
	'employee_external_id',
	'employee_group',
	'employee_group_member',
	'hr_approver',
	'hr_position_skill',
	'employee_skill_rating'
];

/** The references of each table besides tenant and organization, as `column -> table rule`. */
const REFERENCES: Record<string, string[]> = {
	organization_branch: [],
	employee_hr_profile: ['branchId -> organization_branch SET NULL', 'employeeId -> employee CASCADE'],
	employee_personal_detail: ['employeeId -> employee CASCADE'],
	employee_emergency_contact: ['employeeId -> employee CASCADE'],
	employee_education: ['employeeId -> employee CASCADE'],
	employee_previous_employment: ['employeeId -> employee CASCADE'],
	employee_external_id: ['employeeId -> employee CASCADE'],
	employee_group: [],
	employee_group_member: ['employeeId -> employee CASCADE', 'groupId -> employee_group CASCADE'],
	hr_approver: [
		'approverEmployeeId -> employee CASCADE',
		'employeeId -> employee CASCADE',
		'organizationDepartmentId -> organization_department CASCADE'
	],
	hr_position_skill: ['organizationPositionId -> organization_position CASCADE', 'skillId -> skill CASCADE'],
	employee_skill_rating: [
		'employeeId -> employee CASCADE',
		'evaluatorId -> employee SET NULL',
		'skillId -> skill CASCADE'
	]
};

const UNIQUE_CONSTRAINT = /UNIQUE constraint failed/;

function schemaChanges(statements: readonly string[]): string[] {
	return statements.filter((sql) => /^\s*(CREATE|ALTER|DROP)\b/i.test(sql));
}

/** A runner for a dialect without a server here: every probe finds nothing, so it receives every statement. */
function recordingRunner(type: 'postgres' | 'mysql') {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		hasTable: async () => false,
		query: async (sql: string) => {
			statements.push(sql);
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

/** The `CREATE TABLE` of a table among the recorded statements. */
function createStatementOf(statements: readonly string[], table: string): string {
	const pattern = new RegExp(`^CREATE TABLE IF NOT EXISTS ["\`]${table}["\`] `);
	return statements.find((sql) => pattern.test(sql)) ?? '';
}

describe('CreateHrRecordTables1791000095100', () => {
	it('lists the twelve tables of the HR record, each after the ones it references', () => {
		expect(HR_RECORD_TABLES.map((table) => table.name)).toEqual(TABLE_NAMES);
	});

	describe('on SQLite', () => {
		let directory: string;
		let dataSource: DataSource;

		const tables = async (): Promise<string[]> => {
			const rows: Array<{ name: string }> = await dataSource.query(
				`SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' AND "name" NOT LIKE 'sqlite_%'`
			);
			return rows.map((row) => row.name);
		};
		const columnsOf = async (table: string) => {
			const rows: Array<{ name: string; notnull: number }> = await dataSource.query(
				`PRAGMA table_info("${table}")`
			);
			return Object.fromEntries(rows.map((row) => [row.name, row.notnull === 0]));
		};
		const indexesOf = async (table: string): Promise<Record<string, string>> => {
			const rows: Array<{ name: string; sql: string }> = await dataSource.query(
				`SELECT "name", "sql" FROM "sqlite_master" WHERE "type" = 'index' AND "tbl_name" = ? AND "sql" IS NOT NULL`,
				[table]
			);
			return Object.fromEntries(rows.map((row) => [row.name, row.sql]));
		};
		const referencesOf = async (table: string): Promise<string[]> => {
			const rows: Array<{ from: string; table: string; on_delete: string }> = await dataSource.query(
				`PRAGMA foreign_key_list("${table}")`
			);
			return rows.map((row) => `${row.from} -> ${row.table} ${row.on_delete}`).sort();
		};
		const count = async (table: string): Promise<number> => {
			const [row] = await dataSource.query(`SELECT COUNT(*) AS "count" FROM "${table}"`);
			return Number(row.count);
		};
		const softDelete = (table: string, id: string) =>
			dataSource.query(`UPDATE "${table}" SET "deletedAt" = datetime('now') WHERE "id" = ?`, [id]);

		beforeAll(() => {
			directory = mkdtempSync(join(tmpdir(), 'hr-record-tables-'));
		});

		afterAll(() => rmSync(directory, { recursive: true, force: true }));

		beforeEach(async () => {
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: join(directory, `${randomUUID()}.sqlite3`),
				logging: false
			});
			await dataSource.initialize();
			await createPlatformTables(dataSource);
			await runTableMigration(dataSource);
		});

		afterEach(async () => {
			await dataSource.destroy();
		});

		it('creates every table with its columns, indexes and foreign keys', async () => {
			expect(await tables()).toEqual(expect.arrayContaining(TABLE_NAMES));
			for (const table of HR_RECORD_TABLES) {
				const columns = Object.fromEntries(
					table.columns.map((column) => [column.name, column.nullable === true])
				);
				expect(await columnsOf(table.name)).toEqual(expect.objectContaining(columns));
				const indexNames = tableIndexes('sqlite', table).map((index) => index.name);
				expect(Object.keys(await indexesOf(table.name)).sort()).toEqual([...indexNames].sort());
				const base = ['organizationId -> organization CASCADE', 'tenantId -> tenant CASCADE'];
				expect({ table: table.name, references: await referencesOf(table.name) }).toEqual({
					table: table.name,
					references: [...REFERENCES[table.name], ...base].sort()
				});
			}
		});

		it('changes nothing when it runs again', async () => {
			expect(schemaChanges(await runTableMigration(dataSource))).toEqual([]);
		});

		it('drops its own tables and no other on the way down, and creates them again', async () => {
			const before = await tables();
			await runTableMigration(dataSource, 'down');
			const left = await tables();

			expect(left.sort()).toEqual(before.filter((table) => !TABLE_NAMES.includes(table)).sort());

			await runTableMigration(dataSource);
			expect(await tables()).toEqual(expect.arrayContaining(TABLE_NAMES));
		});

		it('keeps a branch code unique among the live branches of an organization, and takes many without one', async () => {
			const berlin = await insertRow(dataSource, 'organization_branch', { name: 'Berlin', code: 'BER' });

			await expect(
				insertRow(dataSource, 'organization_branch', { name: 'Berlin Mitte', code: 'BER' })
			).rejects.toThrow(UNIQUE_CONSTRAINT);
			await insertRow(dataSource, 'organization_branch', {
				name: 'Berlin',
				code: 'BER',
				organizationId: ACME.otherOrganizationId
			});
			await insertRow(dataSource, 'organization_branch', { name: 'Paris' });
			await insertRow(dataSource, 'organization_branch', { name: 'Madrid' });

			await softDelete('organization_branch', berlin);
			await insertRow(dataSource, 'organization_branch', { name: 'Berlin Mitte', code: 'BER' });
			expect(await count('organization_branch')).toBe(5);
		});

		it.each(['employee_hr_profile', 'employee_personal_detail'])(
			'keeps one live %s row per employee',
			async (table) => {
				const first = await insertRow(dataSource, table, { employeeId: ACME.employeeId });

				await expect(insertRow(dataSource, table, { employeeId: ACME.employeeId })).rejects.toThrow(
					UNIQUE_CONSTRAINT
				);
				await insertRow(dataSource, table, { employeeId: ACME.managerId });
				await softDelete(table, first);
				await insertRow(dataSource, table, { employeeId: ACME.employeeId });
				expect(await count(table)).toBe(3);
			}
		);

		it('gives a new profile version 1 and no daily summary, and keeps the birthday choice open', async () => {
			await insertRow(dataSource, 'employee_hr_profile', { employeeId: ACME.employeeId });

			const [profile] = await dataSource.query(
				`SELECT "version", "dailySummary", "birthdayShared" FROM "employee_hr_profile"`
			);
			expect(profile).toEqual({ version: 1, dailySummary: 0, birthdayShared: null });
		});

		it('gives an identifier of a system to one employee of a tenant, and leaves rows without a value alone', async () => {
			const badge = { system: 'BADGE', value: 'c0ffee' };
			await insertRow(dataSource, 'employee_external_id', { ...badge, employeeId: ACME.employeeId });

			await expect(
				insertRow(dataSource, 'employee_external_id', { ...badge, employeeId: ACME.managerId })
			).rejects.toThrow(UNIQUE_CONSTRAINT);
			await insertRow(dataSource, 'employee_external_id', {
				...badge,
				system: 'ATTENDANCE_DEVICE',
				employeeId: ACME.managerId
			});
			await insertRow(dataSource, 'employee_external_id', {
				...badge,
				tenantId: ACME.otherTenantId,
				organizationId: ACME.otherOrganizationId,
				employeeId: ACME.managerId
			});
			await insertRow(dataSource, 'employee_external_id', { system: 'BADGE', employeeId: ACME.employeeId });
			await insertRow(dataSource, 'employee_external_id', { system: 'BADGE', employeeId: ACME.managerId });
			expect(await count('employee_external_id')).toBe(5);
		});

		it('keeps one approver per kind on an employee, and a list without repeats on a department', async () => {
			const forEmployee = { employeeId: ACME.employeeId, approverEmployeeId: ACME.managerId };
			const forDepartment = {
				organizationDepartmentId: ACME.departmentId,
				approverEmployeeId: ACME.managerId
			};
			await insertRow(dataSource, 'hr_approver', { ...forEmployee, kind: 'TIME_OFF' });
			await insertRow(dataSource, 'hr_approver', { ...forDepartment, kind: 'TIME_OFF' });

			await expect(insertRow(dataSource, 'hr_approver', { ...forEmployee, kind: 'TIME_OFF' })).rejects.toThrow(
				UNIQUE_CONSTRAINT
			);
			await expect(insertRow(dataSource, 'hr_approver', { ...forDepartment, kind: 'TIME_OFF' })).rejects.toThrow(
				UNIQUE_CONSTRAINT
			);
			await insertRow(dataSource, 'hr_approver', { ...forEmployee, kind: 'EXPENSES' });
			await insertRow(dataSource, 'hr_approver', {
				...forDepartment,
				kind: 'TIME_OFF',
				approverEmployeeId: ACME.employeeId,
				position: 1
			});
			expect(await count('hr_approver')).toBe(4);
		});

		it('deletes what it keeps about an employee with the employee, and their ratings of others stay', async () => {
			const employeeId = ACME.employeeId;
			const branchId = await insertRow(dataSource, 'organization_branch', { name: 'Berlin' });
			const groupId = await insertRow(dataSource, 'employee_group', { name: 'Works council', kind: 'STATIC' });
			await insertRow(dataSource, 'employee_hr_profile', { employeeId, branchId });
			await insertRow(dataSource, 'employee_personal_detail', { employeeId });
			await insertRow(dataSource, 'employee_emergency_contact', { employeeId, name: 'Kim' });
			await insertRow(dataSource, 'employee_education', { employeeId });
			await insertRow(dataSource, 'employee_previous_employment', { employeeId });
			await insertRow(dataSource, 'employee_external_id', { employeeId, system: 'OTHER', value: '42' });
			await insertRow(dataSource, 'employee_group_member', { groupId, employeeId, source: 'MANUAL' });
			await insertRow(dataSource, 'hr_approver', {
				employeeId,
				approverEmployeeId: ACME.managerId,
				kind: 'GENERAL'
			});
			await insertRow(dataSource, 'employee_skill_rating', {
				employeeId: ACME.managerId,
				skillId: ACME.skillId,
				proficiency: 4,
				evaluatedOn: '2026-12-01',
				evaluatorId: employeeId,
				source: 'REVIEW'
			});

			await dataSource.query(`DELETE FROM "employee" WHERE "id" = ?`, [employeeId]);

			const about = TABLE_NAMES.filter((table) => REFERENCES[table].includes('employeeId -> employee CASCADE'));
			for (const table of about.filter((name) => name !== 'employee_skill_rating')) {
				expect({ table, rows: await count(table) }).toEqual({ table, rows: 0 });
			}
			const ratings = await dataSource.query(`SELECT "proficiency", "evaluatorId" FROM "employee_skill_rating"`);
			expect(ratings).toEqual([{ proficiency: 4, evaluatorId: null }]);
		});

		it('leaves an employee without a branch when the branch is deleted', async () => {
			const branchId = await insertRow(dataSource, 'organization_branch', { name: 'Berlin' });
			await insertRow(dataSource, 'employee_hr_profile', { employeeId: ACME.employeeId, branchId });

			await dataSource.query(`DELETE FROM "organization_branch" WHERE "id" = ?`, [branchId]);

			expect(await dataSource.query(`SELECT "branchId" FROM "employee_hr_profile"`)).toEqual([
				{ branchId: null }
			]);
		});
	});

	describe('on PostgreSQL and MySQL (statements recorded)', () => {
		const record = async (type: 'postgres' | 'mysql', direction: 'up' | 'down' = 'up') => {
			const { queryRunner, statements } = recordingRunner(type);
			await new CreateHrRecordTables1791000095100()[direction](queryRunner);
			return statements;
		};

		it('takes the advisory lock of the set first on PostgreSQL, then creates each table, index and key', async () => {
			const statements = await record('postgres');

			expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
			for (const table of HR_RECORD_TABLES) {
				const create = createStatementOf(statements, table.name);
				for (const column of table.columns) {
					expect(create).toContain(`"${column.name}" ${column.type.postgres}`);
				}
				expect(create).toContain('PRIMARY KEY ("id")');
			}
			expect(createStatementOf(statements, 'employee_personal_detail')).toContain('"nationalities" jsonb');
			expect(statements).toContain(
				'CREATE UNIQUE INDEX "UQ_organization_branch_org_code" ON "organization_branch" ("organizationId", "code") WHERE "deletedAt" IS NULL AND "code" IS NOT NULL'
			);
			expect(statements).toContain(
				'CREATE INDEX "IDX_employee_hr_profile_path" ON "employee_hr_profile" ("hrPath")'
			);
			expect(statements).toContain(
				'ALTER TABLE "employee_hr_profile" ADD CONSTRAINT "FK_employee_hr_profile_branch" FOREIGN KEY ("branchId") REFERENCES "organization_branch"("id") ON DELETE SET NULL ON UPDATE NO ACTION'
			);
		});

		it('keeps the live rules on MySQL through the generated key, and indexes a prefix of the long path', async () => {
			const statements = await record('mysql');
			const tablesWithRules = HR_RECORD_TABLES.filter((table) => (table.liveUniques ?? []).length > 0);

			for (const table of HR_RECORD_TABLES) {
				const hasKey = createStatementOf(statements, table.name).includes('`deletedKey` varchar(36) GENERATED');
				expect({ table: table.name, hasKey }).toEqual({
					table: table.name,
					hasKey: tablesWithRules.includes(table)
				});
			}
			expect(createStatementOf(statements, 'employee_personal_detail')).toContain('`nationalities` json NULL');
			expect(statements).toContain(
				'CREATE UNIQUE INDEX `UQ_employee_external_id_tenant_system_value` ON `employee_external_id` (`tenantId`, `system`, `value`, `deletedKey`)'
			);
			expect(statements).toContain(
				'CREATE INDEX `IDX_employee_hr_profile_path` ON `employee_hr_profile` (`hrPath`(512))'
			);
		});

		/** Bytes a column takes in a MySQL index key: four per `utf8mb4` character. */
		function mysqlKeyBytes(table: IHrTableSpec, column: string): number {
			const declared = table.columns.find((entry) => entry.name === column)?.type.mysql ?? 'varchar(36)';
			const length = /^varchar\((\d+)\)$/.exec(declared);
			return length ? Number(length[1]) * 4 : 8;
		}

		it('keeps every MySQL index key within its 3072 bytes, and every name within 63 characters', () => {
			for (const table of HR_RECORD_TABLES) {
				for (const index of tableIndexes('mysql', table)) {
					const whole = index.columns.reduce((bytes, column) => bytes + mysqlKeyBytes(table, column), 0);
					const bytes = index.mysqlPrefixLength === undefined ? whole : index.mysqlPrefixLength * 4;
					expect({ index: index.name, fits: bytes <= 3072 }).toEqual({ index: index.name, fits: true });
					expect(index.name.length).toBeLessThanOrEqual(63);
				}
				for (const foreignKey of table.foreignKeys ?? []) {
					expect(foreignKey.name.length).toBeLessThanOrEqual(63);
				}
			}
		});

		it.each(['postgres', 'mysql'] as const)('drops a table before the ones it references on %s', async (type) => {
			const dropped = (await record(type, 'down')).filter((sql) => sql.startsWith('DROP TABLE'));

			expect(dropped.map((sql) => sql.replace(/^DROP TABLE IF EXISTS ["`]|["`]$/g, ''))).toEqual(
				[...TABLE_NAMES].reverse()
			);
		});
	});
});
