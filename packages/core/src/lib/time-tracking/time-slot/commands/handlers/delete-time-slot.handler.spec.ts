// Must stay first: loads the entity graph before any handler pulls an entity (see activity.controller.spec.ts).
import '../../../../core/entities/internal';

import { NotAcceptableException } from '@nestjs/common';
import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../../../../core/context';
import { MultiORMEnum } from '../../../../core/utils';
import { DeleteTimeSlotCommand } from '../delete-time-slot.command';
import { DeleteTimeSlotHandler } from './delete-time-slot.handler';

/**
 * Whose time slots `DELETE /timesheet/time-slot` removes: the caller's own, or anyone's with
 * CHANGE_SELECTED_EMPLOYEE. A caller with neither the permission nor an employee record (a manager account, a custom
 * role) used to drop the employee filter, so it removed the slots of every employee.
 */

const TENANT = 'tenant-a';
const ORGANIZATION = 'org-a';
const OWN_EMPLOYEE = 'employee-own';
const OTHER_EMPLOYEE = 'employee-other';

const STORED = [
	{ id: 'slot-own', employeeId: OWN_EMPLOYEE, timeLogs: [{ id: 'log-own', isRunning: false }] },
	{ id: 'slot-other', employeeId: OTHER_EMPLOYEE, timeLogs: [{ id: 'log-other', isRunning: false }] }
];

/** The stored slots a query names: by id, and by employee when the query states one. */
function storedMatching(id: string, employeeIds?: string[]) {
	return STORED.filter((slot) => slot.id === id && (!employeeIds || employeeIds.includes(slot.employeeId)));
}

function createHandler(ormType: MultiORMEnum) {
	const typeOrmRepository = {
		createQueryBuilder: () => {
			const params: Record<string, any> = {};
			const builder = {
				alias: 'time_slot',
				leftJoinAndSelect: () => builder,
				where: (_sql: string, values: Record<string, unknown>) => (Object.assign(params, values), builder),
				andWhere: (_sql: string, values: Record<string, unknown>) => (Object.assign(params, values), builder),
				orderBy: () => builder,
				getMany: async () => storedMatching(params.id, params.employeeIds)
			};
			return builder;
		}
	};
	const mikroOrmRepository = {
		getEntityManager: () => ({
			find: async (_entity: string, where: any) => storedMatching(where.id, where.employeeId?.$in)
		})
	};
	const commandBus = { execute: jest.fn(async (_command: any) => true) };
	const handler = new DeleteTimeSlotHandler(typeOrmRepository as any, mikroOrmRepository as any, commandBus as any);
	Object.defineProperty(handler, 'ormType', { value: ormType });

	const removedLogs = () => commandBus.execute.mock.calls.map(([command]) => command.timeLog.id);
	return { handler, removedLogs };
}

const deleteBoth = () =>
	new DeleteTimeSlotCommand({
		ids: ['slot-own', 'slot-other'],
		organizationId: ORGANIZATION,
		tenantId: TENANT,
		forceDelete: true
	} as any);

describe.each([MultiORMEnum.TypeORM, MultiORMEnum.MikroORM])('DeleteTimeSlotHandler (%s)', (ormType) => {
	let permissions: PermissionsEnum[];
	let employeeId: string | null;

	beforeEach(() => {
		permissions = [];
		employeeId = OWN_EMPLOYEE;
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentEmployeeId').mockImplementation(() => employeeId);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission: PermissionsEnum) =>
			permissions.includes(permission)
		);
	});
	afterEach(() => jest.restoreAllMocks());

	it('removes the caller’s own slots only', async () => {
		const { handler, removedLogs } = createHandler(ormType);

		await handler.execute(deleteBoth());

		expect(removedLogs()).toEqual(['log-own']);
	});

	it('removes nothing for a caller with neither the permission nor an employee record', async () => {
		employeeId = null;
		const { handler, removedLogs } = createHandler(ormType);

		await expect(handler.execute(deleteBoth())).rejects.toThrow(NotAcceptableException);

		expect(removedLogs()).toEqual([]);
	});

	it('removes anyone’s slots for a caller who may act for other employees, with or without a record', async () => {
		permissions = [PermissionsEnum.CHANGE_SELECTED_EMPLOYEE];
		employeeId = null;
		const { handler, removedLogs } = createHandler(ormType);

		await handler.execute(deleteBoth());

		expect(removedLogs()).toEqual(['log-own', 'log-other']);
	});
});
