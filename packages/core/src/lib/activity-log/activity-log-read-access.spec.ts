// Must stay first: loads the entity graph before the service pulls an entity (see activity.controller.spec.ts).
import '../core/entities/internal';

import { And, In, Like, Not } from 'typeorm';
import { BaseEntityEnum, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { ActivityLogService } from './activity-log.service';

const NO_ENTRY = { items: [], total: 0 };
const ONE_ENTRY = { items: [{ id: 'row-1' }], total: 1 };

/**
 * `GET /activity-log` and its GraphQL field state no permission: a member is kept to their own entries by the CRUD
 * base. A caller with no employee record has none, and is kept to the kinds of record their grants read.
 */
describe('ActivityLogService.findActivityLogs for a caller with no employee record', () => {
	function setup(caller: { employeeId?: string; role?: RolesEnum; granted?: PermissionsEnum[] }) {
		const granted = caller.granted ?? [];
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({
			id: 'user-1',
			employeeId: caller.employeeId
		} as never);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) => granted.includes(permission));
		jest.spyOn(RequestContext, 'hasAnyPermission').mockImplementation((permissions) =>
			permissions.some((permission) => granted.includes(permission))
		);
		jest.spyOn(RequestContext, 'hasRoles').mockImplementation((roles) => roles.includes(caller.role as RolesEnum));

		const service = new ActivityLogService(
			{ metadata: { tableName: 'activity_log' } } as never,
			{} as never,
			{ publish: jest.fn() } as never
		);
		const findAll = jest
			.spyOn(Object.getPrototypeOf(ActivityLogService.prototype), 'findAll')
			.mockResolvedValue(ONE_ENTRY as never);
		const entityRead = () => (findAll.mock.calls[0] as [{ where: Record<string, unknown> }])[0].where.entity;
		return { service, findAll, entityRead };
	}

	afterEach(() => jest.restoreAllMocks());

	it('answers no entry, without reading, to a caller none of whose grants reads a record', async () => {
		const { service, findAll } = setup({
			role: RolesEnum.CANDIDATE,
			granted: [PermissionsEnum.ORG_STRATEGIC_INITIATIVE_READ]
		});

		expect(await service.findActivityLogs({ organizationId: 'org-1' } as never)).toEqual(NO_ENTRY);
		expect(
			await service.findActivityLogs({ organizationId: 'org-1', entity: BaseEntityEnum.Task } as never)
		).toEqual(NO_ENTRY);
		expect(
			await service.findActivityLogs({
				organizationId: 'org-1',
				entity: BaseEntityEnum.OrganizationStrategicInitiative
			} as never)
		).toEqual(NO_ENTRY);
		expect(findAll).not.toHaveBeenCalled();
	});

	it('answers the history of the records the grants read, and of no other', async () => {
		const { service, entityRead } = setup({
			role: RolesEnum.DATA_ENTRY,
			granted: [PermissionsEnum.ORG_TASK_VIEW]
		});

		expect(await service.findActivityLogs({ organizationId: 'org-1' } as never)).toEqual(ONE_ENTRY);
		expect(entityRead()).toEqual(
			In([
				BaseEntityEnum.ScreeningTask,
				BaseEntityEnum.Task,
				BaseEntityEnum.TaskLinkedIssue,
				BaseEntityEnum.TaskView
			])
		);
		expect(
			await service.findActivityLogs({
				organizationId: 'org-1',
				entity: BaseEntityEnum.OrganizationProject
			} as never)
		).toEqual(NO_ENTRY);
	});

	it('reads the history of a document by its id only', async () => {
		const { service, findAll, entityRead } = setup({
			role: RolesEnum.VIEWER,
			granted: [PermissionsEnum.DOCS_READ]
		});

		expect(
			await service.findActivityLogs({ organizationId: 'org-1', entity: BaseEntityEnum.Document } as never)
		).toEqual(NO_ENTRY);
		expect(findAll).not.toHaveBeenCalled();

		expect(
			await service.findActivityLogs({
				organizationId: 'org-1',
				entity: BaseEntityEnum.Document,
				entityId: 'document-1'
			} as never)
		).toEqual(ONE_ENTRY);
		expect(entityRead()).toEqual(In([BaseEntityEnum.Document]));
	});

	it.each([
		{ reader: 'a member, whom the CRUD base keeps to their own entries', caller: { employeeId: 'employee-1' } },
		{ reader: 'an administrator with no employee record', caller: { role: RolesEnum.ADMIN } },
		{ reader: 'a holder of ALL_ORG_VIEW', caller: { granted: [PermissionsEnum.ALL_ORG_VIEW] } },
		{
			reader: 'a holder of CHANGE_SELECTED_EMPLOYEE',
			caller: { granted: [PermissionsEnum.CHANGE_SELECTED_EMPLOYEE] }
		}
	])('reads as before for $reader', async ({ caller }) => {
		const { service, entityRead } = setup(caller);

		expect(await service.findActivityLogs({ organizationId: 'org-1' } as never)).toEqual(ONE_ENTRY);
		expect(entityRead()).toEqual(And<string>(Not(BaseEntityEnum.TimeLog), Not(Like('document.%'))));
	});
});
