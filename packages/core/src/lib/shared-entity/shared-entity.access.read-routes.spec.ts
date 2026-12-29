import '../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntityMetadata } from 'typeorm';
import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { ManagedEmployeeService } from '../employee/managed-employee.service';
import { RecordReadRoutes } from './record-read-routes';
import { assertCallerMayShare } from './shared-entity.access';

/** What the routes of the types without a rule of their own ask for. */
const ROUTES: Record<string, PermissionsEnum[]> = {
	OrganizationContact: [PermissionsEnum.ORG_CONTACT_VIEW],
	Deal: [PermissionsEnum.VIEW_SALES_PIPELINES],
	OrganizationRecurringExpense: [PermissionsEnum.ORG_EXPENSES_VIEW],
	RequestApproval: [PermissionsEnum.REQUEST_APPROVAL_VIEW],
	Broadcast: [PermissionsEnum.BROADCAST_READ],
	ScreeningTask: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TASK_VIEW],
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
	let hiddenByItsService: boolean;

	const mayOpen = async (type: string) => {
		const required = ROUTES[type];
		if (!required) {
			return undefined;
		}
		const isLetIn = required.length === 0 || required.some((permission) => permissions.has(permission));
		return isLetIn && !hiddenByItsService;
	};
	const metadataOf = (name: string) =>
		({ name, findRelationWithPropertyPath: () => undefined }) as unknown as EntityMetadata;
	const share = (name: string, id = 'record-1') =>
		assertCallerMayShare(
			metadataOf(name),
			{ id, tenantId: 'tenant-1', organizationId: 'organization-1' },
			{ fields: ['id'] },
			{} as DataSource,
			{ isManagerOfTeamsOrProjects: jest.fn(async () => false) } as unknown as ManagedEmployeeService,
			{ mayOpen } as unknown as RecordReadRoutes
		);

	beforeEach(() => {
		permissions = new Set();
		hiddenByItsService = false;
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

	it('refuses a record its own page hides from the caller, even to who sees the whole organization', async () => {
		permissions.add(PermissionsEnum.ALL_ORG_VIEW);
		hiddenByItsService = true;

		await expect(share('TaskView')).rejects.toThrow(ForbiddenException);
	});
});
