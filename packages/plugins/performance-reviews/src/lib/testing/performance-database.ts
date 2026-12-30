import { randomUUID } from 'node:crypto';
import { DataSource, QueryRunner } from 'typeorm';
import { CreatePerformanceSetupTables1791000027100 } from '../database/migrations/1791000027100-CreatePerformanceSetupTables';
import { CreateGoalPerformanceTables1791000027110 } from '../database/migrations/1791000027110-CreateGoalPerformanceTables';

/** The platform tables the plugin's foreign keys name, with the columns its specs read. */
const PLATFORM_TABLES = [
	`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar)`,
	`CREATE TABLE "skill" ("deletedAt" datetime, "createdAt" datetime, "updatedAt" datetime, "createdByUserId" varchar, "updatedByUserId" varchar, "deletedByUserId" varchar, "id" varchar PRIMARY KEY NOT NULL, "isActive" boolean, "isArchived" boolean, "archivedAt" datetime, "tenantId" varchar, "organizationId" varchar)`,
	`CREATE TABLE "organization_position" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "employee_level" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "goal" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar, "progress" integer)`,
	`CREATE TABLE "key_result" ("id" varchar PRIMARY KEY NOT NULL, "goalId" varchar, "progress" integer, CONSTRAINT "FK_key_result_goal" FOREIGN KEY ("goalId") REFERENCES "goal" ("id") ON DELETE CASCADE)`,
	`CREATE TABLE "goal_kpi" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar)`
];

/** The records of the platform the specs refer to. */
export const ACME = {
	tenantId: '7a000000-0000-4000-8000-000000000001',
	organizationId: '7a000000-0000-4000-8000-000000000002',
	/** A second organization of the same tenant. */
	sisterOrganizationId: '7a000000-0000-4000-8000-000000000003',
	skillId: '7a000000-0000-4000-8000-000000000004',
	/** A skill of the sister organization. */
	sisterSkillId: '7a000000-0000-4000-8000-000000000005',
	positionId: '7a000000-0000-4000-8000-000000000006',
	levelId: '7a000000-0000-4000-8000-000000000007',
	goalId: '7a000000-0000-4000-8000-000000000008',
	keyResultId: '7a000000-0000-4000-8000-000000000009',
	kpiId: '7a000000-0000-4000-8000-00000000000a',
	userId: '7a000000-0000-4000-8000-00000000000b',
	/** A second tenant with an organization and a skill of its own. */
	otherTenantId: '7a000000-0000-4000-8000-00000000000c',
	otherOrganizationId: '7a000000-0000-4000-8000-00000000000d',
	otherSkillId: '7a000000-0000-4000-8000-00000000000e'
} as const;

const PLATFORM_ROWS: Array<[string, Record<string, unknown>]> = [
	['tenant', { id: ACME.tenantId }],
	['tenant', { id: ACME.otherTenantId }],
	['organization', { id: ACME.organizationId, tenantId: ACME.tenantId }],
	['organization', { id: ACME.sisterOrganizationId, tenantId: ACME.tenantId }],
	['organization', { id: ACME.otherOrganizationId, tenantId: ACME.otherTenantId }],
	['skill', { id: ACME.skillId, tenantId: ACME.tenantId, organizationId: ACME.organizationId }],
	['skill', { id: ACME.sisterSkillId, tenantId: ACME.tenantId, organizationId: ACME.sisterOrganizationId }],
	['skill', { id: ACME.otherSkillId, tenantId: ACME.otherTenantId, organizationId: ACME.otherOrganizationId }],
	['organization_position', { id: ACME.positionId }],
	['employee_level', { id: ACME.levelId }],
	['goal', { id: ACME.goalId, name: 'Grow the business', progress: 40 }],
	['key_result', { id: ACME.keyResultId, goalId: ACME.goalId, progress: 40 }],
	['goal_kpi', { id: ACME.kpiId, name: 'Monthly revenue' }]
];

/** Inserts one row with the values as they are; answers its id. */
async function insertValues(dataSource: DataSource, table: string, row: Record<string, unknown>): Promise<string> {
	const columns = Object.keys(row);
	const names = columns.map((column) => `"${column}"`).join(', ');
	const placeholders = columns.map(() => '?').join(', ');
	await dataSource.query(`INSERT INTO "${table}" (${names}) VALUES (${placeholders})`, Object.values(row));
	return String(row['id']);
}

/** Creates the platform's tables with the records of {@link ACME} on an empty SQLite database. */
export async function createPlatformTables(dataSource: DataSource): Promise<void> {
	for (const statement of PLATFORM_TABLES) {
		await dataSource.query(statement);
	}
	for (const [table, row] of PLATFORM_ROWS) {
		await insertValues(dataSource, table, row);
	}
}

/** Runs migration steps on one runner; answers the statements they sent. */
export async function recordStatements(
	dataSource: DataSource,
	steps: (queryRunner: QueryRunner) => Promise<void>
): Promise<string[]> {
	const queryRunner = dataSource.createQueryRunner();
	const recorded = jest.spyOn(queryRunner, 'query');
	try {
		await steps(queryRunner);
		return recorded.mock.calls.map(([sql]) => sql);
	} finally {
		// SQLite keeps one runner per data source, so the next query of the spec would still be recorded.
		recorded.mockRestore();
		await queryRunner.release();
	}
}

/** Runs both table migrations up, or both down in the opposite order; answers the statements they sent. */
export function runTableMigrations(dataSource: DataSource, direction: 'up' | 'down' = 'up'): Promise<string[]> {
	const migrations = [
		new CreatePerformanceSetupTables1791000027100(),
		new CreateGoalPerformanceTables1791000027110()
	];
	const ordered = direction === 'up' ? migrations : migrations.reverse();
	return recordStatements(dataSource, async (queryRunner) => {
		for (const migration of ordered) {
			await migration[direction](queryRunner);
		}
	});
}

/** Inserts one row of Acme, with a new id unless the values name one. */
export function insertRow(dataSource: DataSource, table: string, values: Record<string, unknown>): Promise<string> {
	return insertValues(dataSource, table, {
		id: randomUUID(),
		tenantId: ACME.tenantId,
		organizationId: ACME.organizationId,
		...values
	});
}

export async function countRows(dataSource: DataSource, table: string): Promise<number> {
	const [row] = await dataSource.query(`SELECT COUNT(*) AS "count" FROM "${table}"`);
	return Number(row.count);
}

/** The members of a stored template the database requires, with nothing in them. */
export const EMPTY_TEMPLATE_LISTS = {
	focusAreas: '[]',
	selfCriteria: '[]',
	reviewerCriteria: '[]',
	responseKinds: '["SELF"]'
} as const;
