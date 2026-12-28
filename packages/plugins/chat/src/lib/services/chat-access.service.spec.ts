/**
 * `ChatAccessService`: who the caller is to the rules, and the refusals every chat route shares. A conversation the
 * caller may not read is not found, one they may not manage is forbidden, and the rights answer lists what the server
 * accepts from them.
 *
 * `@gauzy/core` is doubled at the module boundary (its barrel boots the whole application); its `RequestContext`
 * answers the permissions each test grants.
 */
jest.mock('@gauzy/core', () => {
	const decorator = () => () => undefined;
	const explicit: Record<string, unknown> = {
		__esModule: true,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		TenantOrganizationBaseEntity: class {},
		MikroOrmBaseEntityRepository: class {},
		RequestContext: { hasPermission: jest.fn() }
	};
	// Any other export: a stand-in nothing here calls.
	const anything = function Anything() {
		return undefined;
	};
	return new Proxy(explicit, { get: (target, name) => (name in target ? target[name as string] : anything) });
});

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import {
	CHAT_GROUP_MAX_MEMBERS,
	ChatActionEnum,
	ChatConversationKindEnum,
	ChatMemberRoleEnum,
	PermissionsEnum
} from '@gauzy/contracts';
import { RequestContext } from '@gauzy/core';
import { ChatAccessService, IChatCaller } from './chat-access.service';

const { CHANNEL, GROUP, DIRECT } = ChatConversationKindEnum;

interface IStored {
	/** The conversation's fields beside its id and its tenant. */
	conversation?: Record<string, unknown> | null;
	/** The caller's membership. */
	member?: { role: ChatMemberRoleEnum } | null;
	/** How many active members it has. */
	memberCount?: number;
}

/** The service over one stored conversation and the caller's membership, and the criteria each read was made with. */
function over({ conversation = {}, member = null, memberCount = 2 }: IStored) {
	const reads: Array<Record<string, unknown>> = [];
	const stored = conversation && {
		id: 'c1',
		tenantId: 'ten',
		organizationId: 'org',
		kind: CHANNEL,
		isDefault: false,
		createdByEmployeeId: 'e9',
		...conversation
	};
	const listMembers = jest.fn(async (_criteria: { where: Record<string, unknown> }) =>
		Array.from({ length: memberCount }, () => ({}))
	);
	const answering = (row: unknown) => ({
		findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
			reads.push(where);
			return row;
		})
	});
	const repositories: Record<string, unknown> = {
		ChatConversation: answering(stored),
		ChatMember: { ...answering(member), find: listMembers }
	};
	const getRepository = (entity: { name?: string }) => repositories[String(entity?.name)];
	return { access: new ChatAccessService({ getRepository } as unknown as DataSource), reads, listMembers };
}

const employee: IChatCaller = {
	tenantId: 'ten',
	organizationId: 'org',
	userId: 'u1',
	employeeId: 'e1',
	canManage: false
};
const administrator: IChatCaller = { ...employee, canManage: true };
const member = { role: ChatMemberRoleEnum.MEMBER };
const manager = { role: ChatMemberRoleEnum.MANAGER };

function grant(...permissions: PermissionsEnum[]) {
	(RequestContext.hasPermission as jest.Mock).mockImplementation((permission: PermissionsEnum) =>
		permissions.includes(permission)
	);
}

describe('ChatAccessService', () => {
	beforeEach(() => grant(PermissionsEnum.CHAT_VIEW, PermissionsEnum.CHAT_SEND));

	describe('reading a conversation', () => {
		it.each([CHANNEL, GROUP, DIRECT])('answers a member the %s and their membership', async (kind) => {
			const { access } = over({ conversation: { kind }, member });
			await expect(access.requireMember('c1', employee)).resolves.toEqual({
				conversation: expect.objectContaining({ id: 'c1', kind }),
				member
			});
		});

		it.each([CHANNEL, GROUP, DIRECT])('answers someone who is not in the %s 404, not 403', async (kind) => {
			const { access } = over({ conversation: { kind } });
			const refused = access.requireMember('c1', employee);
			await expect(refused).rejects.toBeInstanceOf(NotFoundException);
			await expect(refused).rejects.toThrow('The requested record was not found');
		});

		it('lets a CHAT_MANAGE holder read a channel without joining it', async () => {
			const { access } = over({});
			await expect(access.requireMember('c1', administrator)).resolves.toMatchObject({ member: null });
		});

		it.each([GROUP, DIRECT])('refuses a CHAT_MANAGE holder a %s conversation they are not in', async (kind) => {
			const { access } = over({ conversation: { kind } });
			await expect(access.requireMember('c1', administrator)).rejects.toBeInstanceOf(NotFoundException);
			await expect(access.requireManager('c1', administrator)).rejects.toBeInstanceOf(NotFoundException);
			await expect(access.rights('c1', administrator)).rejects.toBeInstanceOf(NotFoundException);
		});
	});

	describe('managing a conversation', () => {
		it('refuses a member who manages nothing 403', async () => {
			const { access } = over({ member });
			const refused = access.requireManager('c1', employee);
			await expect(refused).rejects.toBeInstanceOf(ForbiddenException);
			await expect(refused).rejects.toThrow('Only a manager of this conversation can do that.');
		});

		it('accepts a manager, the creator and a CHAT_MANAGE holder', async () => {
			await expect(over({ member: manager }).access.requireManager('c1', employee)).resolves.toBeDefined();
			await expect(
				over({ conversation: { createdByEmployeeId: 'e1' }, member }).access.requireManager('c1', employee)
			).resolves.toBeDefined();
			await expect(over({}).access.requireManager('c1', administrator)).resolves.toBeDefined();
		});

		it('answers a creator who left the conversation 404', async () => {
			const { access } = over({ conversation: { createdByEmployeeId: 'e1' } });
			await expect(access.requireManager('c1', employee)).rejects.toBeInstanceOf(NotFoundException);
		});

		it('takes nobody for the creator of a conversation without one', async () => {
			const { access } = over({ conversation: { createdByEmployeeId: null }, member });
			await expect(access.requireManager('c1', employee)).rejects.toBeInstanceOf(ForbiddenException);
		});
	});

	describe('the rights answer', () => {
		const memberActions = [
			ChatActionEnum.READ,
			ChatActionEnum.REACT,
			ChatActionEnum.REPLY,
			ChatActionEnum.POST,
			ChatActionEnum.BROADCAST,
			ChatActionEnum.PIN
		];

		it("reads the conversation and the membership in the caller's tenant only", async () => {
			const { access, reads } = over({ member });
			await access.rights('c1', employee);
			expect(reads).toEqual([
				{ id: 'c1', tenantId: 'ten' },
				expect.objectContaining({ conversationId: 'c1', employeeId: 'e1', tenantId: 'ten' })
			]);
		});

		it("answers 404 for another organization's channel, to a CHAT_MANAGE holder too", async () => {
			const { access } = over({ conversation: { organizationId: 'org2' }, member });
			await expect(access.rights('c1', employee)).rejects.toBeInstanceOf(NotFoundException);
			await expect(access.rights('c1', administrator)).rejects.toBeInstanceOf(NotFoundException);
		});

		it('lists what a member may do', async () => {
			await expect(over({ member }).access.rights('c1', employee)).resolves.toEqual({
				conversationId: 'c1',
				actions: memberActions
			});
		});

		it('adds managing for a manager, and deleting for a CHAT_MANAGE holder', async () => {
			const managing = [
				ChatActionEnum.ADD_MEMBERS,
				ChatActionEnum.REMOVE_MEMBERS,
				ChatActionEnum.RENAME,
				ChatActionEnum.UPDATE,
				ChatActionEnum.ARCHIVE
			];
			const ofManager = await over({ member: manager }).access.rights('c1', employee);
			expect([...ofManager.actions].sort()).toEqual([...memberActions, ...managing].sort());

			const ofAdministrator = await over({ member }).access.rights('c1', administrator);
			expect([...ofAdministrator.actions].sort()).toEqual(
				[
					...memberActions,
					...managing,
					ChatActionEnum.DELETE_APP_MESSAGES,
					ChatActionEnum.DELETE_MESSAGES
				].sort()
			);
		});

		it('offers no post to a CHAT_MANAGE holder who has not joined the channel', async () => {
			const { actions } = await over({}).access.rights('c1', administrator);
			expect(actions).toEqual(expect.arrayContaining([ChatActionEnum.READ, ChatActionEnum.UPDATE]));
			expect(actions).not.toContain(ChatActionEnum.POST);
			expect(actions).not.toContain(ChatActionEnum.REPLY);
		});

		it('leaves reading alone without CHAT_SEND: every write route asks for it', async () => {
			grant(PermissionsEnum.CHAT_VIEW, PermissionsEnum.CHAT_MANAGE);
			await expect(over({ member }).access.rights('c1', administrator)).resolves.toEqual({
				conversationId: 'c1',
				actions: [ChatActionEnum.READ]
			});
		});

		it('offers no reaction to a user without an employee record', async () => {
			const { actions } = await over({}).access.rights('c1', { ...administrator, employeeId: null });
			expect(actions).not.toContain(ChatActionEnum.REACT);
			expect(actions).toContain(ChatActionEnum.PIN);
		});

		it('offers a manager to add people until the group is full, counting its active members only', async () => {
			const group = { conversation: { kind: GROUP }, member: manager };
			const roomy = over({ ...group, memberCount: CHAT_GROUP_MAX_MEMBERS - 1 });
			expect((await roomy.access.rights('c1', employee)).actions).toContain(ChatActionEnum.ADD_MEMBERS);

			const full = over({ ...group, memberCount: CHAT_GROUP_MAX_MEMBERS });
			const { actions } = await full.access.rights('c1', employee);
			expect(actions).not.toContain(ChatActionEnum.ADD_MEMBERS);
			expect(actions).toContain(ChatActionEnum.REMOVE_MEMBERS);
			expect(full.listMembers.mock.calls.map(([{ where }]) => where)).toEqual([
				{ conversationId: 'c1', tenantId: 'ten', leftAt: IsNull() }
			]);
		});

		it('counts the members neither of a channel nor for someone who may not add to the group', async () => {
			const channel = over({ member: manager, memberCount: CHAT_GROUP_MAX_MEMBERS });
			expect((await channel.access.rights('c1', employee)).actions).toContain(ChatActionEnum.ADD_MEMBERS);
			expect(channel.listMembers).not.toHaveBeenCalled();

			const group = over({ conversation: { kind: GROUP }, member, memberCount: CHAT_GROUP_MAX_MEMBERS });
			expect((await group.access.rights('c1', employee)).actions).not.toContain(ChatActionEnum.ADD_MEMBERS);
			expect(group.listMembers).not.toHaveBeenCalled();
		});

		it('offers an archived channel its reading and its management, no writing', async () => {
			const { access } = over({ conversation: { archivedAt: new Date() }, member: manager });
			await expect(access.rights('c1', employee)).resolves.toEqual({
				conversationId: 'c1',
				actions: [
					ChatActionEnum.READ,
					ChatActionEnum.ADD_MEMBERS,
					ChatActionEnum.REMOVE_MEMBERS,
					ChatActionEnum.RENAME,
					ChatActionEnum.UPDATE,
					ChatActionEnum.ARCHIVE
				]
			});
		});
	});
});
