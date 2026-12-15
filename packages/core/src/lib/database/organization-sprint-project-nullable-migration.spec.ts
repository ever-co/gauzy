import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { AlterOrganizationSprintProjectNullable1791000095700 } from './migrations/1791000095700-AlterOrganizationSprintProjectNullable';

/**
 * [GARD] `organization_sprint.projectId` loses its NOT NULL, so a sprint can belong to the organization alone. Run for
 * real on SQLite, with foreign keys enforced and rows that point at the sprint: the migration must not rebuild the
 * table, since dropping it would take the tasks out of their sprint and delete the sprint's members.
 */
const PROJECT = 'f0000000-0000-4000-8000-000000000001';
const SPRINT = 'f0000000-0000-4000-8000-000000000002';
const TASK = 'f0000000-0000-4000-8000-000000000003';
const MEMBER = 'f0000000-0000-4000-8000-000000000004';

describe('organization_sprint.projectId nullable migration on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-sprint-project-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query('PRAGMA foreign_keys = ON');
		await dataSource.query('CREATE TABLE "organization_project" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL)');
		// The column and its foreign key as the platform's migrations left them.
		await dataSource.query(
			`CREATE TABLE "organization_sprint" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "projectId" varchar NOT NULL, "goal" varchar, CONSTRAINT "FK_a140b7e30ff3455551a0fd599fb" FOREIGN KEY ("projectId") REFERENCES "organization_project" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`
		);
		await dataSource.query('CREATE INDEX "IDX_sprint_name" ON "organization_sprint" ("name")');
		await dataSource.query(
			`CREATE TABLE "task" ("id" varchar PRIMARY KEY NOT NULL, "organizationSprintId" varchar, CONSTRAINT "FK_task_sprint" FOREIGN KEY ("organizationSprintId") REFERENCES "organization_sprint" ("id") ON DELETE SET NULL)`
		);
		await dataSource.query(
			`CREATE TABLE "organization_sprint_employee" ("id" varchar PRIMARY KEY NOT NULL, "organizationSprintId" varchar NOT NULL, CONSTRAINT "FK_member_sprint" FOREIGN KEY ("organizationSprintId") REFERENCES "organization_sprint" ("id") ON DELETE CASCADE)`
		);
		await dataSource.query(`INSERT INTO "organization_project" ("id", "name") VALUES (?, 'Urbanistyka tasks')`, [PROJECT]);
		await dataSource.query(`INSERT INTO "organization_sprint" ("id", "name", "projectId") VALUES (?, 'Sprint 51', ?)`, [
			SPRINT,
			PROJECT
		]);
		await dataSource.query(`INSERT INTO "task" ("id", "organizationSprintId") VALUES (?, ?)`, [TASK, SPRINT]);
		await dataSource.query(`INSERT INTO "organization_sprint_employee" ("id", "organizationSprintId") VALUES (?, ?)`, [
			MEMBER,
			SPRINT
		]);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	const column = async () => {
		const columns = (await dataSource.query('PRAGMA table_info(organization_sprint)')) as Array<{
			name: string;
			notnull: number;
		}>;
		return columns.find((it) => it.name === 'projectId');
	};

	/** As a migration runs: inside a transaction, where `PRAGMA foreign_keys` cannot be switched off. */
	const run = async (direction: 'up' | 'down') => {
		const queryRunner = dataSource.createQueryRunner();
		await queryRunner.startTransaction();
		try {
			await new AlterOrganizationSprintProjectNullable1791000095700()[direction](queryRunner);
			await queryRunner.commitTransaction();
		} catch (error) {
			await queryRunner.rollbackTransaction();
			throw error;
		} finally {
			await queryRunner.release();
		}
	};

	const addOrganizationSprint = () =>
		dataSource.query(
			`INSERT INTO "organization_sprint" ("id", "name", "projectId") VALUES ('f0000000-0000-4000-8000-000000000009', 'Sprint 52', NULL)`
		);

	it('refuses a sprint without a project before it runs', async () => {
		expect(await column()).toMatchObject({ notnull: 1 });
		await expect(addOrganizationSprint()).rejects.toThrow(/NOT NULL/);
	});

	it('lets a sprint have no project, and keeps the sprints made before in theirs', async () => {
		await run('up');

		expect(await column()).toMatchObject({ notnull: 0 });
		await expect(addOrganizationSprint()).resolves.toBeDefined();
		const [existing] = await dataSource.query(`SELECT "projectId" FROM "organization_sprint" WHERE "id" = ?`, [SPRINT]);
		expect(existing.projectId).toBe(PROJECT);
	});

	it('leaves the tasks in their sprint and the members on it: the table is not rebuilt', async () => {
		await run('up');

		const [task] = await dataSource.query(`SELECT "organizationSprintId" FROM "task" WHERE "id" = ?`, [TASK]);
		expect(task.organizationSprintId).toBe(SPRINT);
		expect(await dataSource.query(`SELECT "id" FROM "organization_sprint_employee"`)).toHaveLength(1);
	});

	it('keeps the foreign key to the project and the index', async () => {
		await run('up');

		const keys = await dataSource.query('PRAGMA foreign_key_list(organization_sprint)');
		expect(keys).toEqual([expect.objectContaining({ table: 'organization_project', from: 'projectId', on_delete: 'CASCADE' })]);
		const indexes = (await dataSource.query('PRAGMA index_list(organization_sprint)')) as Array<{ name: string }>;
		expect(indexes.map((it) => it.name)).toContain('IDX_sprint_name');
		expect(await dataSource.query('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
		// A project that does not exist is still refused.
		await expect(
			dataSource.query(`INSERT INTO "organization_sprint" ("id", "name", "projectId") VALUES ('x', 'X', 'no-such-project')`)
		).rejects.toThrow(/FOREIGN KEY/);
	});

	it('changes nothing when run twice', async () => {
		await run('up');
		const [{ sql: once }] = await dataSource.query(`SELECT "sql" FROM "sqlite_master" WHERE "name" = 'organization_sprint'`);

		await expect(run('up')).resolves.toBeUndefined();

		const [{ sql: twice }] = await dataSource.query(`SELECT "sql" FROM "sqlite_master" WHERE "name" = 'organization_sprint'`);
		expect(twice).toBe(once);
	});

	it('puts the constraint back on down while every sprint has a project, and runs up again', async () => {
		await run('up');
		await run('down');

		expect(await column()).toMatchObject({ notnull: 1 });
		await expect(addOrganizationSprint()).rejects.toThrow(/NOT NULL/);

		await run('up');
		expect(await column()).toMatchObject({ notnull: 0 });
	});

	it('leaves the column nullable on down once a sprint of the organization exists', async () => {
		await run('up');
		await addOrganizationSprint();

		await expect(run('down')).resolves.toBeUndefined();

		expect(await column()).toMatchObject({ notnull: 0 });
		expect(await dataSource.query(`SELECT "id" FROM "organization_sprint"`)).toHaveLength(2);
	});
});

describe('organization_sprint.projectId nullable migration on PostgreSQL and MySQL', () => {
	const runner = (type: string, answers: (sql: string) => unknown = () => []) => {
		const queries: string[] = [];
		const queryRunner = {
			connection: { options: { type } },
			hasTable: async () => true,
			query: async (sql: string) => {
				queries.push(sql);
				return answers(sql);
			}
		} as unknown as QueryRunner;
		return { queries, queryRunner };
	};

	it('drops NOT NULL on PostgreSQL, under the migration lock, touching nothing else', async () => {
		const { queries, queryRunner } = runner('postgres');

		await new AlterOrganizationSprintProjectNullable1791000095700().up(queryRunner);

		expect(queries).toEqual([
			'SELECT pg_advisory_xact_lock(hashtext($1))',
			'ALTER TABLE "organization_sprint" ALTER COLUMN "projectId" DROP NOT NULL'
		]);
	});

	it('keeps the column nullable on PostgreSQL down while a sprint has no project', async () => {
		const { queries, queryRunner } = runner('postgres', (sql) => (sql.startsWith('SELECT COUNT') ? [{ count: '1' }] : []));

		await new AlterOrganizationSprintProjectNullable1791000095700().down(queryRunner);

		expect(queries.some((sql) => sql.includes('SET NOT NULL'))).toBe(false);
	});

	it('restores NOT NULL on PostgreSQL down when every sprint has a project', async () => {
		const { queries, queryRunner } = runner('postgres', (sql) => (sql.startsWith('SELECT COUNT') ? [{ count: '0' }] : []));

		await new AlterOrganizationSprintProjectNullable1791000095700().down(queryRunner);

		expect(queries).toContain('ALTER TABLE "organization_sprint" ALTER COLUMN "projectId" SET NOT NULL');
	});

	it("modifies the column on MySQL with the column's own type", async () => {
		const { queries, queryRunner } = runner('mysql', (sql) =>
			sql.includes('information_schema.COLUMNS') ? [{ type: 'varchar(255)' }] : []
		);

		await new AlterOrganizationSprintProjectNullable1791000095700().up(queryRunner);

		expect(queries[queries.length - 1]).toBe('ALTER TABLE `organization_sprint` MODIFY `projectId` varchar(255) NULL');
	});

	it('does nothing where the table is absent', async () => {
		const { queries, queryRunner } = runner('postgres');
		(queryRunner as unknown as { hasTable: () => Promise<boolean> }).hasTable = async () => false;

		await new AlterOrganizationSprintProjectNullable1791000095700().up(queryRunner);

		expect(queries).toEqual(['SELECT pg_advisory_xact_lock(hashtext($1))']);
	});
});
