import { randomUUID } from 'node:crypto';
import { DataSource, QueryRunner } from 'typeorm';
import { CreateHrRecordTables1791000095100 } from '../database/migrations/1791000095100-CreateHrRecordTables';

/** The platform tables the HR record's foreign keys name, with the columns they need. */
const PLATFORM_TABLES = [
	`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "employee" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "organization_department" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "organization_position" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "skill" ("id" varchar PRIMARY KEY NOT NULL)`
];

/** The records of the platform the specs refer to. */
export const ACME = {
	tenantId: '7a000000-0000-4000-8000-000000000001',
	organizationId: '7a000000-0000-4000-8000-000000000002',
	/** The employee the rows are about. */
	employeeId: '7a000000-0000-4000-8000-000000000003',
	managerId: '7a000000-0000-4000-8000-000000000004',
	departmentId: '7a000000-0000-4000-8000-000000000005',
	positionId: '7a000000-0000-4000-8000-000000000006',
	skillId: '7a000000-0000-4000-8000-000000000007',
	/** A second tenant with an organization of its own. */
	otherTenantId: '7a000000-0000-4000-8000-000000000008',
	otherOrganizationId: '7a000000-0000-4000-8000-000000000009'
} as const;

const PLATFORM_ROWS: Array<[string, string]> = [
	['tenant', ACME.tenantId],
	['tenant', ACME.otherTenantId],
	['organization', ACME.organizationId],
	['organization', ACME.otherOrganizationId],
	['employee', ACME.employeeId],
	['employee', ACME.managerId],
	['organization_department', ACME.departmentId],
	['organization_position', ACME.positionId],
	['skill', ACME.skillId]
];

/** Creates the platform's tables with the records of {@link ACME} on an empty SQLite database. */
export async function createPlatformTables(dataSource: DataSource): Promise<void> {
	for (const statement of PLATFORM_TABLES) {
		await dataSource.query(statement);
	}
	for (const [table, id] of PLATFORM_ROWS) {
		await dataSource.query(`INSERT INTO "${table}" ("id") VALUES (?)`, [id]);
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

/** Runs one direction of the table migration; answers the statements it sent. */
export function runTableMigration(dataSource: DataSource, direction: 'up' | 'down' = 'up'): Promise<string[]> {
	return recordStatements(dataSource, (queryRunner) =>
		new CreateHrRecordTables1791000095100()[direction](queryRunner)
	);
}

/** Inserts one row of Acme, with a new id unless the values name one. */
export async function insertRow(
	dataSource: DataSource,
	table: string,
	values: Record<string, unknown>
): Promise<string> {
	const row: Record<string, unknown> = {
		id: randomUUID(),
		tenantId: ACME.tenantId,
		organizationId: ACME.organizationId,
		...values
	};
	const columns = Object.keys(row);
	const names = columns.map((column) => `"${column}"`).join(', ');
	const placeholders = columns.map(() => '?').join(', ');
	await dataSource.query(`INSERT INTO "${table}" (${names}) VALUES (${placeholders})`, Object.values(row));
	return String(row['id']);
}
