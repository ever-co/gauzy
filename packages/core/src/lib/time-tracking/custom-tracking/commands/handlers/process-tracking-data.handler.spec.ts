// Must stay first: loads the entity graph before any handler pulls an entity (see activity.controller.spec.ts).
import '../../../../core/entities/internal';

import { BadRequestException } from '@nestjs/common';
import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../../../../core/context';
import { MultiORMEnum } from '../../../../core/utils';
import { ProcessTrackingDataCommand } from '../process-tracking-data.command';
import { ProcessTrackingDataHandler } from './process-tracking-data.handler';

/**
 * Whose tracking session `POST /timesheet/custom-tracking` writes and answers with. The employee came from the body as
 * given, so a TIME_TRACKER holder filed a session under a colleague, and naming a colleague's session answered with
 * what that colleague had tracked.
 */

const TENANT = 'tenant-a';
const ORGANIZATION = 'org-a';
const OWN_EMPLOYEE = 'employee-own';
const OTHER_EMPLOYEE = 'employee-other';

function createHandler() {
	const readParams: Record<string, unknown> = {};
	const sessionsQuery = {
		leftJoinAndSelect: () => sessionsQuery,
		where: (_sql: string, values: Record<string, unknown>) => (Object.assign(readParams, values), sessionsQuery),
		andWhere: (_sql: string, values: Record<string, unknown>) => (Object.assign(readParams, values), sessionsQuery),
		orderBy: () => sessionsQuery,
		getMany: async () => []
	};
	const sessionRepository = {
		createQueryBuilder: () => sessionsQuery,
		findOne: jest.fn(async () => null),
		create: jest.fn((row: Record<string, unknown>) => row),
		save: jest.fn(async (row: Record<string, unknown>) => row)
	};
	const slotService = { find: jest.fn(async (_options: any) => [{ id: 'slot-1', startedAt: new Date() }]) };
	const handler = new ProcessTrackingDataHandler(
		{ update: jest.fn(async () => undefined) } as any,
		{} as any,
		sessionRepository as any,
		{} as any,
		slotService as any,
		{ execute: jest.fn() } as any
	);
	Object.defineProperty(handler, 'ormType', { value: MultiORMEnum.TypeORM });

	/** The employee the slot was looked up for, the session row was written for, and the answer was read for. */
	const employees = () => ({
		slot: slotService.find.mock.calls[0]?.[0].where.employeeId,
		written: sessionRepository.save.mock.calls[0]?.[0].employeeId,
		answered: readParams.employeeId
	});
	return { handler, employees, sessionRepository };
}

const track = (employeeId?: string) =>
	new ProcessTrackingDataCommand({
		payload: 'not-a-clarity-payload',
		startTime: new Date('2026-12-28T09:00:00Z'),
		organizationId: ORGANIZATION,
		tenantId: TENANT,
		employeeId
	} as any);

describe('ProcessTrackingDataHandler — whose session it is', () => {
	let permissions: PermissionsEnum[];
	let ownEmployeeId: string | null;

	beforeEach(() => {
		permissions = [];
		ownEmployeeId = OWN_EMPLOYEE;
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'user-1' } as any);
		jest.spyOn(RequestContext, 'currentEmployeeId').mockImplementation(() => ownEmployeeId);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission: PermissionsEnum) =>
			permissions.includes(permission)
		);
	});
	afterEach(() => jest.restoreAllMocks());

	it('keeps the caller’s own employee when the request names a colleague', async () => {
		const { handler, employees } = createHandler();

		await handler.execute(track(OTHER_EMPLOYEE));

		expect(employees()).toEqual({ slot: OWN_EMPLOYEE, written: OWN_EMPLOYEE, answered: OWN_EMPLOYEE });
	});

	it('tracks for the caller when the request names nobody', async () => {
		const { handler, employees } = createHandler();

		await handler.execute(track());

		expect(employees()).toEqual({ slot: OWN_EMPLOYEE, written: OWN_EMPLOYEE, answered: OWN_EMPLOYEE });
	});

	it('tracks for the named employee when the caller may act for other employees', async () => {
		permissions = [PermissionsEnum.CHANGE_SELECTED_EMPLOYEE];
		const { handler, employees } = createHandler();

		await handler.execute(track(OTHER_EMPLOYEE));

		expect(employees()).toEqual({ slot: OTHER_EMPLOYEE, written: OTHER_EMPLOYEE, answered: OTHER_EMPLOYEE });
	});

	it('writes nothing for a caller with neither the permission nor an employee record', async () => {
		ownEmployeeId = null;
		const { handler, sessionRepository } = createHandler();

		await expect(handler.execute(track(OTHER_EMPLOYEE))).rejects.toThrow(BadRequestException);

		expect(sessionRepository.save).not.toHaveBeenCalled();
	});
});
