import '../../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntitySchema, EntitySchemaColumnOptions, Repository } from 'typeorm';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { RequestContext } from '../../core/context';
import { MultiORMEnum } from '../../core/utils';
import { CrudService } from '../../core/crud/crud.service';
import { TaskViewService } from './view.service';

/**
 * A saved view belongs to one tenant and names a project, a team or a module of that tenant.
 *
 * The versioned save writes through the repository. Without the guards of the shared `update()`, someone of another
 * tenant could point a view of their own at a project they only knew the id of, and read the project back with
 * `relations[]=project`.
 *
 * A real SQLite database, the real service, two tenants.
 */

const TENANT_A = 'a3000000-0000-4000-8000-00000000000a';
const TENANT_B = 'a3000000-0000-4000-8000-00000000000b';

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const tenant = { type: 'many-to-one', target: 'Tenant', joinColumn: { name: 'tenantId' } } as const;

const TenantSchema = new EntitySchema<any>({
	name: 'Tenant',
	tableName: 'tenant',
	columns: { id: { primary: true, type: 'varchar' } }
});

const ProjectSchema = new EntitySchema<any>({
	name: 'OrganizationProject',
	tableName: 'organization_project',
	columns: { id, tenantId: text, name: text },
	relations: { tenant }
});

const ViewSchema = new EntitySchema<any>({
	name: 'TaskView',
	tableName: 'task_view',
	columns: {
		id,
		tenantId: text,
		organizationId: text,
		createdByUserId: text,
		name: text,
		visibility: text,
		projectId: text,
		version: { type: 'integer', default: 1 }
	},
	relations: {
		tenant,
		project: { type: 'many-to-one', target: 'OrganizationProject', joinColumn: { name: 'projectId' } }
	}
});

describe('TaskViewService: a view stays in its tenant and points only at rows of it', () => {
	let dataSource: DataSource;
	let views: Repository<any>;
	let service: TaskViewService;
	let ownProject: any;
	let foreignProject: any;
	let view: any;

	const stored = () => views.findOneBy({ id: view.id });

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [TenantSchema, ProjectSchema, ViewSchema],
			synchronize: true,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		});
		await dataSource.initialize();
		await dataSource.getRepository('Tenant').save([{ id: TENANT_A }, { id: TENANT_B }]);
		const projects = dataSource.getRepository('OrganizationProject');
		ownProject = await projects.save({ tenantId: TENANT_A, name: 'own' });
		foreignProject = await projects.save({ tenantId: TENANT_B, name: 'foreign' });
		views = dataSource.getRepository('TaskView');
		view = await views.save({ tenantId: TENANT_A, name: 'My open work' });

		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({} as any);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'user-a', tenantId: TENANT_A } as any);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('user-a');
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT_A);
		jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(null);
		jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);
		service = new TaskViewService(views as any, {} as any, { logActivity: jest.fn() } as any);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) await dataSource.destroy();
	});

	it('refuses the id of a project of another tenant and saves nothing', async () => {
		const change = { name: 'Renamed', projectId: foreignProject.id };

		await expect(service.update(view.id, change as any)).rejects.toBeInstanceOf(ForbiddenException);

		expect(await stored()).toMatchObject({ name: 'My open work', projectId: null, version: 1 });
	});

	it('refuses the project of another tenant as an object too', async () => {
		const change = { project: { id: foreignProject.id } };

		await expect(service.update(view.id, change as any)).rejects.toBeInstanceOf(ForbiddenException);

		expect((await stored()).projectId).toBeNull();
	});

	it('keeps the view in its tenant when the save names another one', async () => {
		await service.update(view.id, { name: 'Renamed', tenant: { id: TENANT_B } } as any);

		expect(await stored()).toMatchObject({ name: 'Renamed', tenantId: TENANT_A });
	});

	it('still saves a project of the own tenant, and takes it off again', async () => {
		await service.update(view.id, { projectId: ownProject.id, expectedVersion: 1 } as any);
		expect(await stored()).toMatchObject({ projectId: ownProject.id, version: 2 });

		await service.update(view.id, { projectId: null } as any);
		expect(await stored()).toMatchObject({ projectId: null, version: 3 });
	});
});
