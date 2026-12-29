// Must stay first: loads the entity graph before the controllers pull an entity.
import '../entities/internal';

import { CanActivate, ForbiddenException, HttpStatus, INestApplication, Type } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import {
	BaseEntityEnum,
	BroadcastCategoryEnum,
	BroadcastVisibilityModeEnum,
	ID,
	IntegrationEnum,
	OrganizationSprintStatusEnum,
	OrganizationStrategicStateEnum,
	OrganizationStrategicVisibilityScopeEnum,
	PermissionsEnum
} from '@gauzy/contracts';
import { RequestContext } from '../context';
import { MultiORMEnum } from '../utils';
import { PermissionGuard, TenantPermissionGuard } from '../../shared/guards';
import { OrganizationBelongsToUserConstraint } from '../../shared/validators/constraints/organization-belongs-to-user.constraint';
import { AppointmentEmployeesController } from '../../appointment-employees/appointment-employees.controller';
import { AppointmentEmployeesService } from '../../appointment-employees/appointment-employees.service';
import { BroadcastController } from '../../broadcast/broadcast.controller';
import { BroadcastService } from '../../broadcast/broadcast.service';
import { EmployeeAvailabilityController } from '../../employee-availability/employee-availability.controller';
import { EmployeeAvailabilityService } from '../../employee-availability/employee-availability.service';
import { EquipmentSharingPolicyController } from '../../equipment-sharing-policy/equipment-sharing-policy.controller';
import { EquipmentSharingPolicyService } from '../../equipment-sharing-policy/equipment-sharing-policy.service';
import { IntegrationTenantController } from '../../integration-tenant/integration-tenant.controller';
import { IntegrationTenantService } from '../../integration-tenant/integration-tenant.service';
import { InvoiceEstimateHistoryController } from '../../invoice-estimate-history/invoice-estimate-history.controller';
import { InvoiceEstimateHistoryService } from '../../invoice-estimate-history/invoice-estimate-history.service';
import { OrganizationSprintController } from '../../organization-sprint/organization-sprint.controller';
import { OrganizationSprintService } from '../../organization-sprint/organization-sprint.service';
import { OrganizationStrategicInitiativeController } from '../../organization-strategic-initiative/organization-strategic-initiative.controller';
import { OrganizationStrategicInitiativeService } from '../../organization-strategic-initiative/organization-strategic-initiative.service';
import { ScreeningTasksController } from '../../tasks/screening-tasks/screening-tasks.controller';
import { ScreeningTasksService } from '../../tasks/screening-tasks/screening-tasks.service';
import { TaskService } from '../../tasks/task.service';
import { TaskViewController } from '../../tasks/views/view.controller';
import { TaskViewService } from '../../tasks/views/view.service';
import { CrudService } from './crud.service';
import { TenantAwareCrudService } from './tenant-aware-crud.service';

/**
 * `create()` with the id of a stored row changes that row. These create routes take a permission of their own and keep
 * an `id` their body states, so a caller who may only add records could change one through them. Each is called over
 * HTTP, through its own validation pipe.
 */

const STORED_ID = 'd1000000-0000-4000-8000-000000000001';
const NEW_ID = 'd1000000-0000-4000-8000-000000000002';
const ORGANIZATION_ID = 'd1000000-0000-4000-8000-00000000000a';
const OTHER_ID = 'd1000000-0000-4000-8000-00000000000b';

interface ICreateRoute {
	path: string;
	controller: Type<unknown>;
	/** The services the controller calls. */
	services: Type<unknown>[];
	/** The service of the row the id names, when it is not the first of `services`. */
	namedRowOf?: Type<unknown>;
	/** The permission a caller needs to add a record, which must not be enough to change one. */
	add: PermissionsEnum;
	/** The permissions of the edit route. */
	edit: PermissionsEnum[];
	/** A valid body, with the id at the place the route reads it from. */
	body: (id?: ID) => object;
}

const ROUTES: ICreateRoute[] = [
	{
		path: '/appointment-employees',
		controller: AppointmentEmployeesController,
		services: [AppointmentEmployeesService],
		add: PermissionsEnum.EMPLOYEE_AVAILABILITY_CREATE,
		edit: [PermissionsEnum.EMPLOYEE_AVAILABILITY_UPDATE],
		body: (id) => ({ id, appointmentId: OTHER_ID, organizationId: ORGANIZATION_ID })
	},
	{
		path: '/broadcasts',
		controller: BroadcastController,
		services: [BroadcastService],
		add: PermissionsEnum.BROADCAST_CREATE,
		edit: [PermissionsEnum.BROADCAST_UPDATE],
		body: (id) => ({
			id,
			title: 'Office closed on Friday',
			content: { text: 'Back on Monday' },
			category: BroadcastCategoryEnum.ANNOUNCEMENT,
			visibilityMode: BroadcastVisibilityModeEnum.ORGANIZATION,
			entity: BaseEntityEnum.OrganizationTeam,
			entityId: OTHER_ID,
			organizationId: ORGANIZATION_ID
		})
	},
	{
		path: '/employee-availability/bulk',
		controller: EmployeeAvailabilityController,
		services: [EmployeeAvailabilityService],
		add: PermissionsEnum.EMPLOYEE_AVAILABILITY_CREATE,
		edit: [PermissionsEnum.EMPLOYEE_AVAILABILITY_UPDATE],
		body: (id) => [
			{ dayOfWeek: 1, organizationId: ORGANIZATION_ID },
			{ id, dayOfWeek: 2, organizationId: ORGANIZATION_ID }
		]
	},
	{
		path: '/equipment-sharing-policy',
		controller: EquipmentSharingPolicyController,
		services: [EquipmentSharingPolicyService],
		add: PermissionsEnum.EQUIPMENT_SHARING_POLICY_ADD,
		edit: [PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.EQUIPMENT_SHARING_POLICY_EDIT],
		body: (id) => ({ id, name: 'Laptops', organizationId: ORGANIZATION_ID })
	},
	{
		path: '/integration-tenant',
		controller: IntegrationTenantController,
		services: [IntegrationTenantService],
		add: PermissionsEnum.INTEGRATION_ADD,
		edit: [PermissionsEnum.INTEGRATION_EDIT],
		body: (id) => ({ id, name: IntegrationEnum.GAUZY_AI, organizationId: ORGANIZATION_ID })
	},
	{
		path: '/organization-sprint',
		controller: OrganizationSprintController,
		services: [OrganizationSprintService],
		add: PermissionsEnum.ORG_SPRINT_ADD,
		edit: [PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_SPRINT_EDIT],
		body: (id) => ({
			id,
			name: 'Sprint 12',
			length: 14,
			status: OrganizationSprintStatusEnum.DRAFT,
			projectId: OTHER_ID,
			organizationId: ORGANIZATION_ID
		})
	},
	{
		path: '/organization-strategic-initiative',
		controller: OrganizationStrategicInitiativeController,
		services: [OrganizationStrategicInitiativeService],
		add: PermissionsEnum.ORG_STRATEGIC_INITIATIVE_CREATE,
		edit: [PermissionsEnum.ORG_STRATEGIC_INITIATIVE_UPDATE],
		body: (id) => ({
			id,
			title: 'Open a second office',
			state: OrganizationStrategicStateEnum.DRAFT,
			visibilityScope: OrganizationStrategicVisibilityScopeEnum.ORGANIZATION,
			organizationId: ORGANIZATION_ID
		})
	},
	{
		path: '/screening-tasks',
		controller: ScreeningTasksController,
		services: [ScreeningTasksService, TaskService],
		add: PermissionsEnum.ORG_TASK_ADD,
		edit: [PermissionsEnum.ORG_TASK_EDIT],
		body: (id) => ({
			id,
			taskId: OTHER_ID,
			task: { title: 'Check the invoices' },
			organizationId: ORGANIZATION_ID
		})
	},
	{
		path: '/screening-tasks',
		controller: ScreeningTasksController,
		services: [ScreeningTasksService, TaskService],
		namedRowOf: TaskService,
		add: PermissionsEnum.ORG_TASK_ADD,
		edit: [PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_TASK_EDIT],
		body: (id) => ({
			taskId: OTHER_ID,
			task: { id, title: 'Check the invoices' },
			organizationId: ORGANIZATION_ID
		})
	},
	{
		path: '/task-views',
		controller: TaskViewController,
		services: [TaskViewService],
		add: PermissionsEnum.ORG_TASK_ADD,
		edit: [PermissionsEnum.ORG_TASK_EDIT],
		body: (id) => ({ id, name: 'My week', organizationId: ORGANIZATION_ID })
	},
	{
		path: '/invoice-estimate-history',
		controller: InvoiceEstimateHistoryController,
		services: [InvoiceEstimateHistoryService],
		add: PermissionsEnum.INVOICES_VIEW,
		edit: [PermissionsEnum.INVOICES_EDIT],
		body: (id) => ({ id, action: 'Invoice sent', invoiceId: OTHER_ID, organizationId: ORGANIZATION_ID })
	}
];

/** The answers of an add route that went through: some answer "created", others "accepted". */
const SAVED = [HttpStatus.CREATED, HttpStatus.ACCEPTED];

const CASES = ROUTES.map((route) => {
	const rowService = route.namedRowOf ?? route.services[0];
	return { ...route, rowService, row: rowService.name };
});

/** The part of the body whose lists are saved along with the record, for the routes that have such lists. */
const LISTS_OF: Record<string, (body: { task?: object }) => object> = {
	'/integration-tenant': (body) => body,
	'/organization-sprint': (body) => body,
	'/screening-tasks': (body) => body.task
};

/** The list of the body that the create does not take over, for the routes that have one. */
const DROPPED_LIST_OF: Record<string, string> = {
	'/integration-tenant': 'entityMaps',
	'/organization-sprint': 'members'
};

describe.each(CASES)('POST $path, given the id of a row of $row', (route) => {
	const allow: CanActivate = { canActivate: () => true };
	const create = jest.fn();
	let app: INestApplication;
	let permissions: PermissionsEnum[];

	/** The service as the platform builds it, over a table that holds one row when it is the named one's. */
	const serviceOver = (type: Type<unknown>) => {
		const holdsTheRow = type === route.rowService;
		const count = async ({ where }: { where: { id: ID } }) => {
			const found = holdsTheRow && where.id === STORED_ID;
			return found ? 1 : 0;
		};
		const metadata = { relations: [] };
		return Object.assign(Object.create(type.prototype), { typeOrmRepository: { count, metadata }, create });
	};

	beforeAll(async () => {
		const services = route.services.map((type) => ({ provide: type, useValue: serviceOver(type) }));
		const execute = (command: { input: object }) => create(command.input);
		const moduleRef = await Test.createTestingModule({
			controllers: [route.controller],
			providers: [...services, { provide: CommandBus, useValue: { execute } }]
		})
			.useMocker(() => ({}))
			.overrideGuard(TenantPermissionGuard)
			.useValue(allow)
			.overrideGuard(PermissionGuard)
			.useValue(allow)
			.compile();

		app = moduleRef.createNestApplication({ logger: false });
		await app.init();
	});

	afterAll(() => app?.close());

	beforeEach(() => {
		permissions = [route.add];
		create.mockReset().mockImplementation(async (input: object) => input);
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		jest.spyOn(OrganizationBelongsToUserConstraint.prototype, 'validate').mockResolvedValue(true);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: OTHER_ID } as never);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) =>
			permissions.includes(permission as PermissionsEnum)
		);
	});

	afterEach(() => jest.restoreAllMocks());

	const post = (id?: ID) => request(app.getHttpServer()).post(route.path).send(route.body(id));

	it('refuses to change it for a caller who may only add records', async () => {
		const response = await post(STORED_ID);

		expect(response.status).toBe(403);
		expect(response.body.message).toBe(
			'The record exists already, and changing it takes the permission to edit it'
		);
		expect(create).not.toHaveBeenCalled();
	});

	it('still adds a record for that caller, with no id or with one no row has', async () => {
		const withoutId = await post();
		const withNewId = await post(NEW_ID);

		expect(SAVED).toContain(withoutId.status);
		expect(SAVED).toContain(withNewId.status);
		expect(create).toHaveBeenCalledTimes(2);
		expect(JSON.stringify(create.mock.calls[1][0])).toContain(NEW_ID);
	});

	const listsOf = LISTS_OF[route.path];
	if (listsOf) {
		it('asks for the edit permission on the lists saved along with the record', async () => {
			const checkLists = jest
				.spyOn(TenantAwareCrudService.prototype, 'assertMayChangeNamedChildren')
				.mockRejectedValue(new ForbiddenException());

			const response = await post();

			const [checked, permissionsAsked] = checkLists.mock.calls[0];
			expect(response.status).toBe(403);
			expect(checked).toMatchObject(listsOf(JSON.parse(JSON.stringify(route.body()))));
			expect(permissionsAsked).toEqual(expect.arrayContaining(route.edit));
			expect(create).not.toHaveBeenCalled();
		});
	}

	const droppedList = DROPPED_LIST_OF[route.path];
	if (droppedList) {
		it(`asks nothing about "${droppedList}", which the create does not take over`, async () => {
			const checkLists = jest.spyOn(TenantAwareCrudService.prototype, 'assertMayChangeNamedChildren');
			const body = { ...route.body(), [droppedList]: [{ id: STORED_ID }] };

			const response = await request(app.getHttpServer()).post(route.path).send(body);

			expect(SAVED).toContain(response.status);
			expect(checkLists.mock.calls[0][0]).not.toHaveProperty(droppedList);
		});
	}

	it.each(route.edit)('still changes it for a caller who holds %s', async (permission) => {
		permissions = [route.add, permission];

		const response = await post(STORED_ID);

		expect(SAVED).toContain(response.status);
		expect(create).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(create.mock.calls[0][0])).toContain(STORED_ID);
	});
});

/** Called on the controller itself: the route answers 400 to any date sent as JSON, before it reaches this code. */
describe('EmployeeAvailabilityController.create, given the id of a stored record', () => {
	const execute = jest.fn();
	let permissions: PermissionsEnum[];
	let controller: EmployeeAvailabilityController;

	beforeEach(() => {
		permissions = [PermissionsEnum.EMPLOYEE_AVAILABILITY_CREATE];
		execute.mockReset().mockImplementation(async ({ input }: { input: object }) => input);
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: OTHER_ID } as never);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) =>
			permissions.includes(permission as PermissionsEnum)
		);

		const count = async ({ where }: { where: { id: ID } }) => Number(where.id === STORED_ID);
		const service = Object.assign(Object.create(EmployeeAvailabilityService.prototype), {
			typeOrmRepository: { count }
		});
		controller = new EmployeeAvailabilityController(service, { execute } as never);
	});

	afterEach(() => jest.restoreAllMocks());

	const add = (id: ID) => controller.create({ id, dayOfWeek: 1, organizationId: ORGANIZATION_ID } as never);

	it('refuses to change it for a caller who may only add records', async () => {
		await expect(add(STORED_ID)).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });

		expect(execute).not.toHaveBeenCalled();
	});

	it('still adds a record with an id no row has', async () => {
		await expect(add(NEW_ID)).resolves.toMatchObject({ id: NEW_ID });
	});

	it('still changes it for a caller who may edit availability', async () => {
		permissions.push(PermissionsEnum.EMPLOYEE_AVAILABILITY_UPDATE);

		await expect(add(STORED_ID)).resolves.toMatchObject({ id: STORED_ID });
	});
});
