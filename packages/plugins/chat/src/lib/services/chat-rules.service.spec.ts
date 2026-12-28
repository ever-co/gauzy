/**
 * The rule engine of chat, held against a truth table generated over every person kind, role, conversation and policy.
 *
 * The expectations are written out a second time here, action by action as the specification words them, and never read
 * from the engine's own table. The last block holds the default policy to the two checks chat made before the engine.
 */
import { ChatActionEnum, ChatConversationKindEnum } from '@gauzy/contracts';
import {
	CHAT_DEFAULT_POLICY,
	ChatPersonKind,
	ChatPolicyAudience,
	ChatRole,
	ChatRuledConversation,
	decide,
	IChatConversationPolicy
} from './chat-rules.service';

const { ALL, MANAGERS, ADMINISTRATORS } = ChatPolicyAudience;
const { EMPLOYEE, ADMINISTRATOR, GUEST, BOT } = ChatPersonKind;
const { NONE, MEMBER, MANAGER } = ChatRole;
const { CHANNEL, GROUP, DIRECT } = ChatConversationKindEnum;

const ACTIONS = Object.values(ChatActionEnum);
const PERSON_KINDS = Object.values(ChatPersonKind);
const ROLES = Object.values(ChatRole);

/** Every conversation the rules tell apart: each kind, archived or not, and the default channel. */
const CONVERSATIONS: Array<[string, ChatRuledConversation]> = [
	['a channel', { kind: CHANNEL, isDefault: false }],
	['an archived channel', { kind: CHANNEL, isDefault: false, archivedAt: new Date('2026-11-01T00:00:00Z') }],
	['the default channel', { kind: CHANNEL, isDefault: true }],
	['a group', { kind: GROUP, isDefault: false }],
	['an archived group', { kind: GROUP, isDefault: false, archivedAt: new Date('2026-11-01T00:00:00Z') }],
	['a direct conversation', { kind: DIRECT, isDefault: false }],
	[
		'an archived direct conversation',
		{ kind: DIRECT, isDefault: false, archivedAt: new Date('2026-11-01T00:00:00Z') }
	]
];

/** Every combination of the five policies. */
const POLICIES: IChatConversationPolicy[] = ([ALL, MANAGERS] as const).flatMap((postingPolicy) =>
	([ALL, MANAGERS] as const).flatMap((broadcastPolicy) =>
		([ALL, MANAGERS] as const).flatMap((memberAddPolicy) =>
			([ALL, MANAGERS] as const).flatMap((pinPolicy) =>
				([MANAGERS, ADMINISTRATORS] as const).map((appMessageDeletePolicy) => ({
					postingPolicy,
					broadcastPolicy,
					memberAddPolicy,
					pinPolicy,
					appMessageDeletePolicy
				}))
			)
		)
	)
);

interface IScene {
	person: ChatPersonKind;
	role: ChatRole;
	conversation: ChatRuledConversation;
	policy: IChatConversationPolicy;
}

/** Whether the conversation exists for the person: it does for its members, and a channel for every administrator. */
const reads = ({ person, role, conversation }: IScene): boolean =>
	role !== NONE || (person === ADMINISTRATOR && conversation.kind === CHANNEL);
/** Whether they manage it: a manager of it among the organization's own people, or an administrator. */
const manages = (scene: IScene): boolean =>
	reads(scene) && (scene.person === ADMINISTRATOR || (scene.person === EMPLOYEE && scene.role === MANAGER));
/** Whether they are one of the organization's own people in the conversation. */
const isColleague = ({ person, role }: IScene): boolean =>
	(person === EMPLOYEE || person === ADMINISTRATOR) && role !== NONE;
const isOpen = ({ conversation }: IScene): boolean => !conversation.archivedAt;

/** What the specification says of each action. */
const EXPECTED: Record<ChatActionEnum, (scene: IScene) => boolean> = {
	[ChatActionEnum.READ]: reads,
	[ChatActionEnum.REACT]: (scene) => reads(scene) && isOpen(scene),
	[ChatActionEnum.REPLY]: (scene) => scene.role !== NONE && isOpen(scene),
	[ChatActionEnum.POST]: (scene) =>
		scene.role !== NONE &&
		isOpen(scene) &&
		(scene.policy.postingPolicy === ALL || scene.person === BOT || manages(scene)),
	[ChatActionEnum.BROADCAST]: (scene) =>
		isColleague(scene) && isOpen(scene) && (scene.policy.broadcastPolicy === ALL || manages(scene)),
	[ChatActionEnum.ADD_MEMBERS]: (scene) =>
		scene.conversation.kind !== DIRECT &&
		(manages(scene) || (isColleague(scene) && scene.policy.memberAddPolicy === ALL)),
	[ChatActionEnum.REMOVE_MEMBERS]: (scene) =>
		scene.conversation.kind !== DIRECT && !scene.conversation.isDefault && manages(scene),
	[ChatActionEnum.RENAME]: (scene) => scene.conversation.kind === CHANNEL && manages(scene),
	[ChatActionEnum.UPDATE]: manages,
	[ChatActionEnum.PIN]: (scene) =>
		isOpen(scene) && (manages(scene) || (isColleague(scene) && scene.policy.pinPolicy === ALL)),
	[ChatActionEnum.ARCHIVE]: (scene) => !scene.conversation.isDefault && manages(scene),
	[ChatActionEnum.DELETE_APP_MESSAGES]: (scene) =>
		isOpen(scene) &&
		manages(scene) &&
		(scene.person === ADMINISTRATOR || scene.policy.appMessageDeletePolicy === MANAGERS),
	[ChatActionEnum.DELETE_MESSAGES]: (scene) => scene.person === ADMINISTRATOR && reads(scene) && isOpen(scene),
	[ChatActionEnum.EXPORT]: (scene) => scene.person === ADMINISTRATOR && reads(scene)
};

/** The actions the engine allows somebody, for a table a person can read. */
const allowed = (
	person: ChatPersonKind,
	role: ChatRole,
	conversation: ChatRuledConversation,
	policy: Partial<IChatConversationPolicy> = {}
): ChatActionEnum[] =>
	ACTIONS.filter((action) => decide(person, role, conversation, { ...CHAT_DEFAULT_POLICY, ...policy }, action));

const channel: ChatRuledConversation = { kind: CHANNEL, isDefault: false };

describe('decide', () => {
	describe.each(CONVERSATIONS)('in %s', (_name, conversation) => {
		it.each(ACTIONS)('answers "%s" as the matrix says, for every person, role and policy', (action) => {
			const wrong: string[] = [];
			let checked = 0;
			for (const person of PERSON_KINDS) {
				for (const role of ROLES) {
					for (const policy of POLICIES) {
						const scene = { person, role, conversation, policy };
						const answer = decide(person, role, conversation, policy, action);
						if (answer !== EXPECTED[action](scene))
							wrong.push(`${person}/${role} ${JSON.stringify(policy)}: ${answer}`);
						checked++;
					}
				}
			}
			expect(wrong).toEqual([]);
			expect(checked).toBe(PERSON_KINDS.length * ROLES.length * 32);
		});
	});

	it('gives a member, a manager and an administrator of a channel what they have today', () => {
		const member = [
			ChatActionEnum.READ,
			ChatActionEnum.REACT,
			ChatActionEnum.REPLY,
			ChatActionEnum.POST,
			ChatActionEnum.BROADCAST,
			ChatActionEnum.PIN
		];
		expect(allowed(EMPLOYEE, MEMBER, channel)).toEqual(member);
		expect([...allowed(EMPLOYEE, MANAGER, channel)].sort()).toEqual(
			[
				...member,
				ChatActionEnum.ADD_MEMBERS,
				ChatActionEnum.REMOVE_MEMBERS,
				ChatActionEnum.RENAME,
				ChatActionEnum.UPDATE,
				ChatActionEnum.ARCHIVE
			].sort()
		);
		expect(allowed(ADMINISTRATOR, MEMBER, channel)).toEqual(ACTIONS);
	});

	it('lets an administrator read and manage a channel they have not joined, and write there only once they join', () => {
		const outside = allowed(ADMINISTRATOR, NONE, channel);
		expect(ACTIONS.filter((action) => !outside.includes(action))).toEqual([
			ChatActionEnum.REPLY,
			ChatActionEnum.POST,
			ChatActionEnum.BROADCAST
		]);
	});

	it('shows nobody a direct or group conversation they are not in, an administrator included', () => {
		for (const person of PERSON_KINDS) {
			expect(allowed(person, NONE, { kind: DIRECT, isDefault: false })).toEqual([]);
			expect(allowed(person, NONE, { kind: GROUP, isDefault: false })).toEqual([]);
		}
	});

	it('keeps an announcement-only channel to its managers and bots, with replies for everyone', () => {
		const announcements = { postingPolicy: MANAGERS } as const;
		expect(allowed(EMPLOYEE, MEMBER, channel, announcements)).not.toContain(ChatActionEnum.POST);
		expect(allowed(GUEST, MEMBER, channel, announcements)).toEqual([
			ChatActionEnum.READ,
			ChatActionEnum.REACT,
			ChatActionEnum.REPLY
		]);
		expect(allowed(EMPLOYEE, MANAGER, channel, announcements)).toContain(ChatActionEnum.POST);
		expect(allowed(BOT, MEMBER, channel, announcements)).toContain(ChatActionEnum.POST);
	});

	it('leaves a guest and a bot what they came for, whatever role they were given', () => {
		const everything: Partial<IChatConversationPolicy> = { memberAddPolicy: ALL, appMessageDeletePolicy: MANAGERS };
		const writes = [ChatActionEnum.READ, ChatActionEnum.REACT, ChatActionEnum.REPLY, ChatActionEnum.POST];
		for (const role of [MEMBER, MANAGER]) {
			expect(allowed(GUEST, role, channel, everything)).toEqual(writes);
			expect(allowed(BOT, role, channel, everything)).toEqual(writes);
		}
	});

	it('refuses a person kind it does not know', () => {
		expect(allowed('stranger' as ChatPersonKind, MANAGER, channel)).toEqual([]);
	});
});

describe('decide under the default policy', () => {
	/** What `ChatAccessService.requireMember` checked before the engine. */
	const mayRead = (isMember: boolean, canManage: boolean, kind: string): boolean =>
		isMember || (canManage && kind === 'channel');
	/** What `ChatAccessService.requireManager` checked beside it. */
	const mayManage = (isMember: boolean, isManager: boolean, canManage: boolean, kind: string): boolean =>
		mayRead(isMember, canManage, kind) && (canManage || isManager);

	it('answers reading and managing exactly as chat did', () => {
		for (const [, conversation] of CONVERSATIONS) {
			for (const canManage of [true, false]) {
				for (const role of ROLES) {
					const person = canManage ? ADMINISTRATOR : EMPLOYEE;
					const isMember = role !== NONE;
					expect(decide(person, role, conversation, CHAT_DEFAULT_POLICY, ChatActionEnum.READ)).toBe(
						mayRead(isMember, canManage, conversation.kind)
					);
					expect(decide(person, role, conversation, CHAT_DEFAULT_POLICY, ChatActionEnum.UPDATE)).toBe(
						mayManage(isMember, role === MANAGER, canManage, conversation.kind)
					);
				}
			}
		}
	});
});
