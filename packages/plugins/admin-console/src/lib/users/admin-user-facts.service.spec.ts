/**
 * The sign-in facts the console answers to the user list routes, over fake reads and a fake feature switch.
 * `@gauzy/core` is replaced by the classes the service and its reader name: its barrel boots the whole application.
 */
jest.mock('@gauzy/core', () => ({
	FeatureService: class FeatureService {},
	UserService: class UserService {},
	EmployeeService: class EmployeeService {},
	InviteService: class InviteService {}
}));

import { EmployeeKindEnum, ID, InviteStatusEnum, IUserSignInFacts, UserTypeEnum } from '@gauzy/contracts';
import { AdminConsoleFeatures } from '../admin-console.features';
import { AdminUserFactsReader, FACTS_READ_CHUNK_SIZE } from './admin-user-facts.reader';
import { AdminUserFactsService } from './admin-user-facts.service';
import { IAdminAcceptedInvite, IAdminFactsUser, IAdminUserFactsReader } from './admin-user-facts.types';

const ACME = '11111111-1111-4111-8111-111111111111';
const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const ZOE = '6f1c2a40-0000-4000-8000-000000000002';
const ROBOT = '6f1c2a40-0000-4000-8000-000000000004';
const STRANGER = '6f1c2a40-0000-4000-8000-000000000009';

const PEOPLE: IAdminFactsUser[] = [
	{ id: MARIE, firstName: 'Marie', lastName: 'Curie', lastLoginAt: '2026-11-03T07:30:00.000Z' },
	{ id: ZOE, firstName: 'Zoe', lastName: 'Martin', lastLoginAt: null },
	{ id: ROBOT, firstName: 'Ledger', lastName: 'Bot', lastLoginAt: null }
];

const ZOE_INVITE: IAdminAcceptedInvite = {
	id: 'i-1',
	userId: ZOE,
	invitedByUserId: MARIE,
	organizationId: ACME,
	createdAt: '2026-10-30T08:00:00.000Z'
};

/** A reader over the rows the caller's scope reaches: a user outside it is simply not among them. */
function fakeReader(): jest.Mocked<IAdminUserFactsReader> {
	return {
		usersByIds: jest.fn(async (ids: ID[]) => PEOPLE.filter((person) => ids.includes(person.id))),
		agentUserIds: jest.fn(async (ids: ID[]) => [ROBOT].filter((id) => ids.includes(id))),
		acceptedInvites: jest.fn(async (ids: ID[]) => [ZOE_INVITE].filter((row) => ids.includes(row.userId)))
	};
}

function serviceOver(options: { consoleOn?: boolean } = {}) {
	const reader = fakeReader();
	const isFeatureEnabled = jest.fn(async () => options.consoleOn !== false);
	const service = new AdminUserFactsService(reader as never, { isFeatureEnabled } as never);
	return { service, reader, isFeatureEnabled };
}

function factsOf(facts: IUserSignInFacts[], userId: ID): IUserSignInFacts | undefined {
	return facts.find((fact) => fact.userId === userId);
}

describe('AdminUserFactsService', () => {
	it('answers the last sign-in, the type and the invitation of each listed user', async () => {
		const { service, isFeatureEnabled } = serviceOver();

		const facts = await service.factsFor([MARIE, ZOE, ROBOT]);

		expect(isFeatureEnabled).toHaveBeenCalledWith(AdminConsoleFeatures.ADMIN_CONSOLE);
		expect(facts.map((fact) => fact.userId)).toEqual([MARIE, ZOE, ROBOT]);
		expect(factsOf(facts, MARIE)).toEqual({
			userId: MARIE,
			lastLoginAt: new Date('2026-11-03T07:30:00.000Z'),
			userType: UserTypeEnum.INTERNAL,
			invitation: null
		});
		expect(factsOf(facts, ZOE)?.invitation).toEqual({
			inviteId: 'i-1',
			invitedByUserId: MARIE,
			invitedByName: 'Marie Curie',
			organizationId: ACME,
			invitedAt: new Date('2026-10-30T08:00:00.000Z')
		});
		expect(factsOf(facts, ROBOT)?.userType).toBe(UserTypeEnum.AGENT);
	});

	it('reads the inviter of a listed user even when the inviter is not on the page', async () => {
		const { service, reader } = serviceOver();

		const facts = await service.factsFor([ZOE]);

		expect(reader.usersByIds).toHaveBeenCalledWith([ZOE, MARIE]);
		expect(facts.map((fact) => fact.userId)).toEqual([ZOE]);
		expect(facts[0].invitation?.invitedByName).toBe('Marie Curie');
	});

	it("leaves out a user the caller's scope does not reach", async () => {
		const { service } = serviceOver();

		const facts = await service.factsFor([ZOE, STRANGER]);

		expect(facts.map((fact) => fact.userId)).toEqual([ZOE]);
	});

	it('answers nothing and reads nothing while the console is off for the tenant', async () => {
		const { service, reader } = serviceOver({ consoleOn: false });

		const facts = await service.factsFor([MARIE, ZOE]);

		expect(facts).toEqual([]);
		expect(reader.usersByIds).not.toHaveBeenCalled();
		expect(reader.acceptedInvites).not.toHaveBeenCalled();
		expect(reader.agentUserIds).not.toHaveBeenCalled();
	});

	it('answers nothing for an empty list without asking anything', async () => {
		const { service, isFeatureEnabled } = serviceOver();

		expect(await service.factsFor([])).toEqual([]);
		expect(isFeatureEnabled).not.toHaveBeenCalled();
	});

	it('answers the facts and nothing else of a user or an inviter', async () => {
		const { service } = serviceOver();

		const facts = await service.factsFor([ZOE]);

		expect(Object.keys(facts[0]).sort()).toEqual(['invitation', 'lastLoginAt', 'userId', 'userType']);
		expect(Object.keys(facts[0].invitation).sort()).toEqual([
			'inviteId',
			'invitedAt',
			'invitedByName',
			'invitedByUserId',
			'organizationId'
		]);
	});
});

describe('AdminUserFactsReader', () => {
	function readerOver() {
		const userService = { find: jest.fn(async () => [{ id: ZOE, firstName: 'Zoe' }]) };
		const employeeService = { find: jest.fn(async () => [{ id: 'e-1', userId: ROBOT }]) };
		const acceptedRow = { ...ZOE_INVITE, status: InviteStatusEnum.ACCEPTED, email: 'zoe@example.com' };
		const inviteService = {
			find: jest.fn(async () => [acceptedRow]),
			findAcceptedInvitationsInReach: jest.fn(async () => [acceptedRow])
		};
		const reader = new AdminUserFactsReader(userService as never, employeeService as never, inviteService as never);
		return { reader, userService, employeeService, inviteService };
	}

	interface IFindOptions {
		where: Record<string, unknown>;
		select?: Record<string, boolean>;
		order?: Record<string, string>;
	}

	/** The options of the first read a fake service was asked for. */
	function optionsOf(find: jest.Mock): IFindOptions {
		const [[options]] = find.mock.calls as Array<[IFindOptions]>;
		return options;
	}

	function inValuesOf(operator: unknown): unknown {
		return (operator as { value: unknown }).value;
	}

	it('reads only the name and last sign-in of the users, through the tenant-scoped user service', async () => {
		const { reader, userService } = readerOver();

		await reader.usersByIds([ZOE, MARIE]);

		const options = optionsOf(userService.find);
		expect(inValuesOf(options.where.id)).toEqual([ZOE, MARIE]);
		expect(options.select).toEqual({ id: true, firstName: true, lastName: true, lastLoginAt: true });
	});

	it('finds the agents among the users by their employee kind', async () => {
		const { reader, employeeService } = readerOver();

		const agents = await reader.agentUserIds([ZOE, ROBOT]);

		const options = optionsOf(employeeService.find);
		expect(inValuesOf(options.where.userId)).toEqual([ZOE, ROBOT]);
		expect(options.where.kind).toBe(EmployeeKindEnum.AGENT);
		expect(options.select).toBeUndefined();
		expect(agents).toEqual([ROBOT]);
	});

	it('reads 1,200 ids in three reads of each table and joins what they answer', async () => {
		const { reader, userService, employeeService, inviteService } = readerOver();
		const ids = Array.from({ length: 1200 }, (_, index) => `user-${index}`);
		const [first, second, third] = [ids.slice(0, 500), ids.slice(500, 1000), ids.slice(1000)];
		userService.find.mockImplementation((async ({ where }: IFindOptions) =>
			(inValuesOf(where.id) as ID[]).map((id) => ({ id }))) as never);
		employeeService.find.mockImplementation((async ({ where }: IFindOptions) =>
			(inValuesOf(where.userId) as ID[]).map((userId) => ({ userId }))) as never);
		inviteService.findAcceptedInvitationsInReach.mockImplementation((async (userIds: ID[]) =>
			userIds.map((userId) => ({ id: `invite-of-${userId}`, userId }))) as never);

		const users = await reader.usersByIds(ids);
		const agents = await reader.agentUserIds(ids);
		const invites = await reader.acceptedInvites(ids);

		const readsOf = (find: jest.Mock, field: string) =>
			(find.mock.calls as Array<[IFindOptions]>).map(([{ where }]) => inValuesOf(where[field]));
		expect(FACTS_READ_CHUNK_SIZE).toBe(500);
		expect(readsOf(userService.find, 'id')).toEqual([first, second, third]);
		expect(readsOf(employeeService.find, 'userId')).toEqual([first, second, third]);
		expect(inviteService.findAcceptedInvitationsInReach.mock.calls).toEqual([[first], [second], [third]]);
		expect(users.map((user) => user.id)).toEqual(ids);
		expect(agents).toEqual(ids);
		expect(invites.map((invite) => invite.userId)).toEqual(ids);
	});

	it('reads the accepted invitations the invitation list shows the caller, never the unscoped table', async () => {
		const { reader, inviteService } = readerOver();

		const invites = await reader.acceptedInvites([ZOE]);

		expect(inviteService.findAcceptedInvitationsInReach).toHaveBeenCalledWith([ZOE]);
		expect(inviteService.find).not.toHaveBeenCalled();
		expect(invites).toEqual([ZOE_INVITE]);
	});
});
