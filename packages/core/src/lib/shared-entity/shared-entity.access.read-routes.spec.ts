import '../core/entities/internal';

import { Controller, ForbiddenException, Get } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DataSource, EntityMetadata } from 'typeorm';
import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { CrudController } from '../core/crud';
import { DealController } from '../deal/deal.controller';
import { ManagedEmployeeService } from '../employee/managed-employee.service';
import { EquipmentSharingController } from '../equipment-sharing/equipment-sharing.controller';
import { GoalTemplateController } from '../goal-template/goal-template.controller';
import { Permissions } from '../shared/decorators';
import { RecordReadRoutes } from './record-read-routes';
import { assertCallerMayShare } from './shared-entity.access';

/** What the routes of the types without a rule of their own ask for. */
const ROUTES: Record<string, PermissionsEnum[]> = {
	EquipmentSharing: [PermissionsEnum.ORG_EQUIPMENT_SHARING_VIEW],
	GoalTemplate: [],
	OrganizationDepartment: [],
	OrganizationVendor: [],
	TaskView: []
};

/**
 * A share link is read without signing in, so its author must be allowed to read what it publishes. The types below
 * need a permission their own read routes require, checked on the shared record as for tasks, teams and projects.
 */
describe('assertCallerMayShare — types whose read route needs a permission', () => {
	let permissions: Set<PermissionsEnum>;
	let contactIsReadable: boolean;

	const metadataOf = (name: string) =>
		({ name, findRelationWithPropertyPath: () => undefined }) as unknown as EntityMetadata;
	const share = (name: string, id = 'record-1') =>
		assertCallerMayShare(
			metadataOf(name),
			{ id, tenantId: 'tenant-1', organizationId: 'organization-1' },
			{ fields: ['id'] },
			{ getRepository: () => ({ exists: async () => contactIsReadable }) } as unknown as DataSource,
			{ isManagerOfTeamsOrProjects: jest.fn(async () => false) } as unknown as ManagedEmployeeService,
			{ permissionsOf: (type: string) => ROUTES[type] } as unknown as RecordReadRoutes
		);

	beforeEach(() => {
		permissions = new Set();
		contactIsReadable = false;
		jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({} as any);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue(null);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('user-1');
		jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue('employee-1');
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) => permissions.has(permission));
		jest.spyOn(RequestContext, 'hasAnyPermission').mockImplementation((required) =>
			required.some((permission) => permissions.has(permission))
		);
	});

	afterEach(() => jest.restoreAllMocks());

	it.each([
		['OrganizationSprint', PermissionsEnum.ORG_SPRINT_VIEW],
		['OrganizationProjectModule', PermissionsEnum.PROJECT_MODULE_READ],
		['Dashboard', PermissionsEnum.DASHBOARD_READ],
		['DailyPlan', PermissionsEnum.DAILY_PLAN_READ],
		['OrganizationStrategicInitiative', PermissionsEnum.ORG_STRATEGIC_INITIATIVE_READ],
		['OrganizationContact', PermissionsEnum.ORG_CONTACT_VIEW],
		['Deal', PermissionsEnum.VIEW_SALES_PIPELINES],
		['PayrollRun', PermissionsEnum.ORG_PAYROLL_VIEW],
		['OrganizationRecurringExpense', PermissionsEnum.ORG_EXPENSES_VIEW],
		['RequestApproval', PermissionsEnum.REQUEST_APPROVAL_VIEW],
		['Broadcast', PermissionsEnum.BROADCAST_READ],
		['ScreeningTask', PermissionsEnum.ORG_TASK_VIEW],
		['User', PermissionsEnum.ORG_USERS_VIEW],
		['TypeNoRouteOpens', PermissionsEnum.ALL_ORG_VIEW],
		['EquipmentSharing', PermissionsEnum.ORG_EQUIPMENT_SHARING_VIEW]
	])('refuses to share a %s without %s, and shares it with that permission', async (type, permission) => {
		await expect(share(type)).rejects.toThrow(ForbiddenException);

		permissions.add(permission);
		await expect(share(type)).resolves.toBeUndefined();
	});

	it('shares them with ALL_ORG_VIEW, as their read routes allow', async () => {
		permissions.add(PermissionsEnum.ALL_ORG_VIEW);

		for (const type of ['OrganizationSprint', 'OrganizationProjectModule', 'Dashboard', 'DailyPlan']) {
			await expect(share(type)).resolves.toBeUndefined();
		}
	});

	it.each([PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.DAILY_PLAN_UPDATE])(
		'shares a DailyPlan with %s, which its inherited `GET /:id` route takes',
		async (permission) => {
			permissions.add(permission);
			await expect(share('DailyPlan')).resolves.toBeUndefined();
		}
	);

	it('keeps sharing the own user of a caller who may not read the others', async () => {
		await expect(share('User', 'user-1')).resolves.toBeUndefined();
	});

	it.each(['Equipment', 'TaskView', 'GoalTemplate', 'OrganizationDepartment', 'OrganizationVendor'])(
		'CONTROL: a %s, whose read routes are open to every member, still needs nothing',
		async (type) => {
			await expect(share(type)).resolves.toBeUndefined();
		}
	);

	describe('a contact', () => {
		it('is shared by a member who may read it, whoever’s address it is', async () => {
			permissions.add(PermissionsEnum.PROFILE_EDIT);
			contactIsReadable = true;

			await expect(share('Contact')).resolves.toBeUndefined();
		});

		it('is refused to a member it is hidden from, and to one without any permission that opens contacts', async () => {
			permissions.add(PermissionsEnum.PROFILE_EDIT);
			await expect(share('Contact')).rejects.toThrow(ForbiddenException);

			permissions.clear();
			contactIsReadable = true;
			await expect(share('Contact')).rejects.toThrow(ForbiddenException);
		});
	});
});

describe('RecordReadRoutes', () => {
	const controllerOf = (metatype: { prototype: object }, type: string) => ({
		metatype,
		instance: { crudService: { typeOrmRepository: { metadata: { name: type } } } }
	});
	const routesOf = (...controllers: object[]) =>
		new RecordReadRoutes({ getControllers: () => controllers } as unknown as DiscoveryService);

	it('reads the permissions of the route, of its class, or none, as the permission guard does', () => {
		const routes = routesOf(
			controllerOf(EquipmentSharingController, 'EquipmentSharing'),
			controllerOf(DealController, 'Deal'),
			controllerOf(GoalTemplateController, 'GoalTemplate'),
			{ metatype: class {}, instance: {} },
			{ metatype: null, instance: undefined }
		);

		expect(routes.permissionsOf('EquipmentSharing')).toEqual([PermissionsEnum.ORG_EQUIPMENT_SHARING_VIEW]);
		expect(routes.permissionsOf('Deal')).toEqual([PermissionsEnum.VIEW_SALES_PIPELINES]);
		expect(routes.permissionsOf('GoalTemplate')).toEqual([]);
		expect(routes.permissionsOf('PayrollRun')).toBeUndefined();
	});

	it('finds the controllers of a running application', async () => {
		@Controller('notes')
		class NoteController extends CrudController<any> {
			constructor() {
				super({ typeOrmRepository: { metadata: { name: 'Note' } } } as any);
			}

			@Permissions(PermissionsEnum.ORG_TASK_VIEW)
			@Get(':id')
			override async findById(): Promise<any> {
				return {};
			}
		}
		const app = await Test.createTestingModule({
			imports: [DiscoveryModule],
			controllers: [NoteController],
			providers: [RecordReadRoutes]
		}).compile();

		expect(app.get(RecordReadRoutes).permissionsOf('Note')).toEqual([PermissionsEnum.ORG_TASK_VIEW]);
		await app.close();
	});

	it('lets a type two controllers open follow the wider of them', () => {
		const gated = controllerOf(DealController, 'Shared');
		const alsoGated = controllerOf(EquipmentSharingController, 'Shared');
		const open = controllerOf(GoalTemplateController, 'Shared');

		expect(routesOf(gated, alsoGated).permissionsOf('Shared')).toEqual([
			PermissionsEnum.VIEW_SALES_PIPELINES,
			PermissionsEnum.ORG_EQUIPMENT_SHARING_VIEW
		]);
		expect(routesOf(gated, open).permissionsOf('Shared')).toEqual([]);
	});
});
