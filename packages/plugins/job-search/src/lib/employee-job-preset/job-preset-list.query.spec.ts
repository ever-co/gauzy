import { knex, Knex } from 'knex';
import { jobPresetListQuery } from './job-preset-list.query';

/** The MikroORM job preset list, run on an in-memory SQLite database. */
describe('jobPresetListQuery', () => {
	let db: Knex;

	const names = async (filters: Partial<Parameters<typeof jobPresetListQuery>[1]> = {}) =>
		(await jobPresetListQuery(db, { tenantId: 'tenant-1', ...filters })).map(({ name }: { name: string }) => name);

	beforeAll(async () => {
		db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
		await db.schema.createTable('job_preset', (table) => {
			table.string('id').primary();
			table.string('tenantId');
			table.string('organizationId');
			table.string('name');
			table.datetime('deletedAt').nullable();
		});
		await db.schema.createTable('employee_job_preset', (table) => {
			table.string('jobPresetId');
			table.string('employeeId');
		});
		await db('job_preset').insert([
			{ id: 'p1', tenantId: 'tenant-1', organizationId: 'org-1', name: 'Angular jobs', deletedAt: null },
			{ id: 'p2', tenantId: 'tenant-1', organizationId: 'org-1', name: 'Node jobs', deletedAt: null },
			{
				id: 'p3',
				tenantId: 'tenant-1',
				organizationId: 'org-1',
				name: 'Old jobs',
				deletedAt: '2026-10-01 00:00:00'
			},
			{ id: 'p4', tenantId: 'tenant-2', organizationId: 'org-2', name: 'Other tenant', deletedAt: null }
		]);
		await db('employee_job_preset').insert([{ jobPresetId: 'p2', employeeId: 'employee-1' }]);
	});

	afterAll(async () => {
		await db?.destroy();
	});

	it("lists the tenant's presets, without the soft-deleted one", async () => {
		expect(await names()).toEqual(['Angular jobs', 'Node jobs']);
	});

	it('searches the name case-insensitively (no ILIKE, which SQLite and MySQL reject)', async () => {
		expect(await names({ search: 'ANGULAR' })).toEqual(['Angular jobs']);
	});

	it("keeps a caller confined to one organization to it and to the tenant's own presets", async () => {
		await db('job_preset').insert([
			{ id: 'p5', tenantId: 'tenant-1', organizationId: 'org-3', name: 'Sibling jobs', deletedAt: null },
			{ id: 'p6', tenantId: 'tenant-1', organizationId: null, name: 'Tenant jobs', deletedAt: null }
		]);
		try {
			expect(await names({ boundary: { organizationId: 'org-1' } })).toEqual([
				'Angular jobs',
				'Node jobs',
				'Tenant jobs'
			]);
			expect(await names({ boundary: { organizationId: 'org-1' }, organizationId: 'org-3' })).toEqual([]);
			expect(await names({ boundary: { organizationId: null } })).toEqual(['Tenant jobs']);
			// A tenant administrator is not confined
			expect(await names({ boundary: null })).toContain('Sibling jobs');
		} finally {
			await db('job_preset').whereIn('id', ['p5', 'p6']).delete();
		}
	});

	it("narrows the list to an employee's presets", async () => {
		expect(await names({ employeeId: 'employee-1' })).toEqual(['Node jobs']);
	});
});
