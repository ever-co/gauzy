/**
 * The rights answer against the server itself: for every caller and every kind of conversation, each action is tried on
 * the real `ChatConversationService` and `ChatMessageService`, and the answer lists it exactly when they accept it.
 *
 * `@gauzy/core` is doubled at the module boundary (its barrel boots the whole application). The database double answers
 * the conversation, the memberships and the messages the checks read; whatever a service asks for next means that it let
 * the caller through, and ends the attempt.
 */
jest.mock('@gauzy/core', () => {
	const decorator = () => () => undefined;
	const explicit: Record<string, unknown> = {
		__esModule: true,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		TenantOrganizationBaseEntity: class {},
		MikroOrmBaseEntityRepository: class {},
		// No message here names a task.
		parseTaskReferences: () => [],
		RequestContext: { hasPermission: () => true }
	};
	// Any other export: a stand-in nothing here calls.
	const anything = function Anything() {
		return undefined;
	};
	return new Proxy(explicit, { get: (target, name) => (name in target ? target[name as string] : anything) });
});
jest.mock('@gauzy/plugin-search', () => ({ SearchService: class SearchService {} }));
jest.mock('@gauzy/scheduler', () => ({ SchedulerQueueService: class SchedulerQueueService {} }));

import { HttpException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ChatActionEnum, ChatConversationKindEnum, ChatMemberRoleEnum } from '@gauzy/contracts';
import { ChatAccessService, IChatCaller } from './chat-access.service';
import { ChatConversationService } from './chat-conversation.service';
import { ChatMessageService } from './chat-message.service';

const { CHANNEL, GROUP, DIRECT } = ChatConversationKindEnum;
const ARCHIVED = { archivedAt: new Date('2026-11-01T00:00:00Z') };
const LET_THROUGH = 'let through';

const CONVERSATIONS: Array<[string, Record<string, unknown>]> = [
	['a channel', { kind: CHANNEL }],
	['an archived channel', { kind: CHANNEL, ...ARCHIVED }],
	['the default channel', { kind: CHANNEL, isDefault: true }],
	['a group', { kind: GROUP }],
	['an archived group', { kind: GROUP, ...ARCHIVED }],
	['a direct conversation', { kind: DIRECT }],
	['an archived direct conversation', { kind: DIRECT, ...ARCHIVED }]
];

interface IStanding {
	member?: ChatMemberRoleEnum;
	isCreator?: boolean;
}

const STANDINGS: Array<[string, IStanding]> = [
	['someone outside it', {}],
	['a member', { member: ChatMemberRoleEnum.MEMBER }],
	['a manager', { member: ChatMemberRoleEnum.MANAGER }],
	['its creator', { member: ChatMemberRoleEnum.MEMBER, isCreator: true }]
];

/** The real services over the database double. */
function chat(fields: Record<string, unknown>, standing: IStanding) {
	const conversation = {
		id: 'c1',
		tenantId: 'ten',
		organizationId: 'org',
		isDefault: false,
		createdByEmployeeId: standing.isCreator ? 'e1' : 'e9',
		...fields
	};
	const rows: Record<string, (where: Record<string, unknown>) => unknown> = {
		ChatConversation: () => conversation,
		ChatMember: ({ employeeId }) => {
			if (employeeId !== 'e1') return { id: 'cm2', employeeId, userId: 'u2' };
			return standing.member ? { id: 'cm1', employeeId, userId: 'u1', role: standing.member } : null;
		},
		// One message a colleague wrote, one an application posted (it has no author).
		ChatMessage: ({ id }) => ({
			id,
			conversationId: 'c1',
			tenantId: 'ten',
			authorUserId: id === 'm-app' ? null : 'u2'
		})
	};
	const letThrough = () => {
		throw new Error(LET_THROUGH);
	};
	const getRepository = (entity: string | { name?: string }) => {
		const findOne = rows[typeof entity === 'string' ? entity : String(entity?.name)];
		const repository = {
			findOne: async ({ where }: { where: Record<string, unknown> }) => (findOne ?? letThrough)(where)
		};
		return new Proxy(repository, {
			get: (target, name) => (name === 'findOne' ? target.findOne : letThrough)
		});
	};
	const dataSource = {
		options: { type: 'postgres' },
		getRepository,
		transaction: async () => letThrough()
	} as unknown as DataSource;
	const access = new ChatAccessService(dataSource);
	const none = {} as never;
	return {
		access,
		conversations: new ChatConversationService(dataSource, access, none),
		messages: new ChatMessageService(dataSource, access, none, none, none, none, none)
	};
}

type Chat = ReturnType<typeof chat>;
type Caller = IChatCaller & { employeeId: string };

/** Each action as its route asks it of the services. Exporting has no route. */
const ATTEMPTS: Record<
	Exclude<ChatActionEnum, ChatActionEnum.EXPORT>,
	(on: Chat, caller: Caller) => Promise<unknown>
> = {
	[ChatActionEnum.READ]: ({ messages }, caller) => messages.list(caller, 'c1', {}),
	[ChatActionEnum.REACT]: ({ messages }, caller) => messages.react(caller, 'm1', '+1', true),
	[ChatActionEnum.REPLY]: ({ messages }, caller) =>
		messages.send(caller, 'c1', { body: 'Sure.', threadRootId: 'm1' }),
	[ChatActionEnum.POST]: ({ messages }, caller) => messages.send(caller, 'c1', { body: 'Good morning.' }),
	[ChatActionEnum.BROADCAST]: ({ messages }, caller) =>
		messages.send(caller, 'c1', { body: 'Good morning @channel.' }),
	[ChatActionEnum.ADD_MEMBERS]: ({ conversations }, caller) => conversations.addMembersTo(caller, 'c1', ['e2']),
	[ChatActionEnum.REMOVE_MEMBERS]: ({ conversations }, caller) => conversations.removeMember(caller, 'c1', 'e2'),
	[ChatActionEnum.RENAME]: ({ conversations }, caller) =>
		conversations.updateConversation(caller, 'c1', { name: 'news' }),
	[ChatActionEnum.UPDATE]: ({ conversations }, caller) =>
		conversations.updateConversation(caller, 'c1', { topic: 'News' }),
	[ChatActionEnum.PIN]: ({ messages }, caller) => messages.pin(caller, 'm1', true),
	[ChatActionEnum.ARCHIVE]: ({ conversations }, caller) => conversations.archive(caller, 'c1', true),
	[ChatActionEnum.DELETE_APP_MESSAGES]: ({ messages }, caller) => messages.remove(caller, 'm-app'),
	[ChatActionEnum.DELETE_MESSAGES]: ({ messages }, caller) => messages.remove(caller, 'm1')
};

/** Whether the services accept the attempt: they go on to the work, instead of answering a refusal. */
async function accepts(attempt: Promise<unknown>): Promise<boolean> {
	try {
		await attempt;
		return true;
	} catch (error) {
		if (error instanceof HttpException) return false;
		if ((error as Error).message === LET_THROUGH) return true;
		throw error;
	}
}

describe('the rights answer and the server', () => {
	describe.each(CONVERSATIONS)('in %s', (_conversation, fields) => {
		describe.each([
			['an employee', false],
			['a CHAT_MANAGE holder', true]
		])('for %s', (_person, canManage) => {
			it.each(STANDINGS)(
				'who is %s: every action is listed exactly when it is accepted',
				async (_standing, standing) => {
					const caller: Caller = {
						tenantId: 'ten',
						organizationId: 'org',
						userId: 'u1',
						employeeId: 'e1',
						canManage
					};
					const accepted: string[] = [];
					for (const [action, attempt] of Object.entries(ATTEMPTS)) {
						// Fresh services for each attempt: some change the conversation they were given.
						if (await accepts(attempt(chat(fields, standing), caller))) accepted.push(action);
					}

					const listed = await chat(fields, standing)
						.access.rights('c1', caller)
						.then((rights) => rights.actions)
						.catch((error: unknown) => {
							if (error instanceof HttpException && error.getStatus() === 404) return [];
							throw error;
						});

					expect([...listed].sort()).toEqual(accepted.sort());
				}
			);
		});
	});
});
