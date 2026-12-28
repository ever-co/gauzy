/**
 * The filters of the chat search on a real database (better-sqlite3): messages are written, indexed by the search
 * plugin's own indexer under the declaration it ships, and searched through `ChatSearchService`. What is asserted is
 * which messages come back, so a filter that names an attribute the index does not hold finds nothing here.
 *
 * `@gauzy/core` is doubled at the module boundary (its barrel boots the whole application); the tables are mapped by
 * the fixture schemas below, and the request context answers with the caller each case states.
 */
const mockRequest = { tenantId: 'ten', organizationId: 'org', employeeId: 'emp-me' };

jest.mock('@gauzy/core', () => {
	const decorator = () => () => undefined;
	const explicit: Record<string, unknown> = {
		__esModule: true,
		MultiORMColumn: decorator,
		ColumnIndex: decorator,
		MultiORMEntity: decorator,
		TenantOrganizationBaseEntity: class {},
		MikroOrmBaseEntityRepository: class {},
		CrudService: class {},
		MultiORMEnum: { TypeORM: 'typeorm', MikroORM: 'mikro-orm' },
		getORMType: () => 'typeorm',
		RequestContext: {
			currentTenantId: () => mockRequest.tenantId,
			currentOrganizationId: () => mockRequest.organizationId,
			currentEmployeeId: () => mockRequest.employeeId,
			// An employee who may search chat and may not act for other employees.
			hasPermission: (permission: string) => permission === 'CHAT_VIEW',
			hasRoles: () => false
		}
	};
	// Any other export: a base class, or a decorator factory (called without `new`), that nothing here relies on.
	const anything = function Anything() {
		return new.target ? undefined : () => undefined;
	};
	return new Proxy(explicit, { get: (target, name) => (name in target ? target[name as string] : anything) });
});

import { DataSource, EntitySchema } from 'typeorm';
import { ChatConversationKindEnum, ChatMessageKindEnum, IChatSearchQuery } from '@gauzy/contracts';
import {
	CHAT_MESSAGE_INDEX,
	DatabaseSearchProvider,
	SearchIndexerService,
	SearchIndexRegistry,
	SearchProviderRegistry,
	SearchService,
	SearchSourceConnection
} from '@gauzy/plugin-search';
import { ChatConversation } from '../entities/chat-conversation.entity';
import { ChatMember } from '../entities/chat-member.entity';
import { ChatMessage } from '../entities/chat-message.entity';
import { ChatAccessService, IChatCaller } from './chat-access.service';
import { ChatMessageService } from './chat-message.service';
import { ChatSearchService } from './chat-search.service';

class SearchDocumentRow {}

const base = {
	id: { type: String, primary: true },
	tenantId: { type: String, nullable: true },
	organizationId: { type: String, nullable: true },
	deletedAt: { type: Date, nullable: true, deleteDate: true },
	createdAt: { type: Date, nullable: true },
	updatedAt: { type: Date, nullable: true }
} as const;

const SCHEMAS = [
	new EntitySchema({
		name: 'SearchDocument',
		target: SearchDocumentRow,
		tableName: 'search_document',
		columns: {
			...base,
			id: { type: String, primary: true, generated: 'uuid' },
			entity: { type: String },
			entityId: { type: String },
			title: { type: String },
			body: { type: 'text', nullable: true },
			keywords: { type: 'simple-json', nullable: true },
			attributes: { type: 'simple-json', nullable: true },
			sourceUpdatedAt: { type: Date, nullable: true },
			indexedAt: { type: Date, nullable: true },
			engineKey: { type: String, nullable: true },
			definitionVersion: { type: Number, default: 1 }
		}
	} as never),
	new EntitySchema({
		name: 'ChatConversation',
		target: ChatConversation,
		tableName: 'chat_conversation',
		columns: { ...base, kind: { type: String } }
	} as never),
	new EntitySchema({
		name: 'ChatMember',
		target: ChatMember,
		tableName: 'chat_member',
		columns: {
			...base,
			conversationId: { type: String },
			userId: { type: String },
			leftAt: { type: Date, nullable: true }
		}
	} as never),
	new EntitySchema({
		name: 'ChatMessage',
		target: ChatMessage,
		tableName: 'chat_message',
		columns: {
			...base,
			conversationId: { type: String },
			authorEmployeeId: { type: String, nullable: true },
			kind: { type: String },
			body: { type: 'text' },
			threadRootId: { type: String, nullable: true },
			attachmentIds: { type: 'text', nullable: true },
			attachmentNames: { type: 'text', nullable: true },
			pinnedAt: { type: Date, nullable: true },
			mentionEmployeeIds: { type: 'text', nullable: true },
			mentionsChannel: { type: Boolean, default: false },
			mentionsHere: { type: Boolean, default: false }
		}
	} as never)
];

const caller: IChatCaller = {
	tenantId: 'ten',
	organizationId: 'org',
	userId: 'me',
	employeeId: 'emp-me',
	canManage: false
};

/** My channel, my direct conversation and my group; a channel I left, and one I was never in. */
const CONVERSATIONS: Record<string, ChatConversationKindEnum> = {
	channel: ChatConversationKindEnum.CHANNEL,
	direct: ChatConversationKindEnum.DIRECT,
	group: ChatConversationKindEnum.GROUP,
	left: ChatConversationKindEnum.CHANNEL,
	foreign: ChatConversationKindEnum.CHANNEL
};

/** Every message carries the word "deploy", so the text matches them all and only the filters tell them apart. */
const MESSAGES: Array<Partial<ChatMessage> & { id: string; conversationId: string }> = [
	{
		id: 'plain',
		conversationId: 'channel',
		authorEmployeeId: 'emp-ben',
		createdAt: new Date('2026-10-01T09:00:00.000Z')
	},
	{
		id: 'reply',
		conversationId: 'channel',
		authorEmployeeId: 'emp-ben',
		threadRootId: 'plain',
		createdAt: new Date('2026-10-02T09:00:00.000Z')
	},
	{
		id: 'file',
		conversationId: 'direct',
		authorEmployeeId: 'emp-ben',
		attachmentIds: JSON.stringify(['doc-1', 'doc-2']),
		attachmentNames: 'plan.pdf\nmap.png',
		createdAt: new Date('2026-10-03T00:00:00.000Z')
	},
	{
		id: 'pinned',
		conversationId: 'group',
		authorEmployeeId: 'emp-ada',
		pinnedAt: new Date('2026-10-09T09:00:00.000Z'),
		createdAt: new Date('2026-10-03T23:59:59.999Z')
	},
	{
		id: 'by-name',
		conversationId: 'channel',
		authorEmployeeId: 'emp-ada',
		mentionEmployeeIds: JSON.stringify(['emp-zoe', 'emp-me']),
		createdAt: new Date('2026-10-04T00:00:00.000Z')
	},
	{
		id: 'to-channel',
		conversationId: 'channel',
		authorEmployeeId: 'emp-ada',
		mentionsChannel: true,
		createdAt: new Date('2026-10-05T09:00:00.000Z')
	},
	{
		id: 'to-here',
		conversationId: 'group',
		authorEmployeeId: 'emp-ada',
		mentionsHere: true,
		createdAt: new Date('2026-10-06T09:00:00.000Z')
	},
	// Someone else, and someone whose id only begins like mine.
	{
		id: 'to-others',
		conversationId: 'channel',
		authorEmployeeId: 'emp-ada',
		mentionEmployeeIds: JSON.stringify(['emp-zoe', 'emp-me-too']),
		createdAt: new Date('2026-10-07T09:00:00.000Z')
	},
	// These pass every filter, in a conversation that is not mine (any more).
	...['left', 'foreign'].map((conversationId) => ({
		id: `in-${conversationId}`,
		conversationId,
		authorEmployeeId: 'emp-ben',
		threadRootId: 'root',
		attachmentIds: JSON.stringify(['doc-3']),
		pinnedAt: new Date('2026-10-09T09:00:00.000Z'),
		mentionEmployeeIds: JSON.stringify(['emp-me']),
		mentionsChannel: true,
		mentionsHere: true,
		createdAt: new Date('2026-10-03T12:00:00.000Z')
	}))
];

describe('the filters of the chat search, on a real database', () => {
	let dataSource: DataSource;
	let indexer: SearchIndexerService;
	let service: ChatSearchService;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: SCHEMAS,
			synchronize: true,
			logging: false
		});
		await dataSource.initialize();
		const scope = { tenantId: 'ten', organizationId: 'org' };
		for (const [id, kind] of Object.entries(CONVERSATIONS)) {
			await dataSource.getRepository(ChatConversation).insert({ id, kind, ...scope } as never);
			if (id !== 'foreign') {
				await dataSource
					.getRepository(ChatMember)
					.insert({
						id: `member-${id}`,
						conversationId: id,
						userId: 'me',
						leftAt: id === 'left' ? new Date() : null,
						...scope
					} as never);
			}
		}
		for (const message of MESSAGES) {
			await dataSource
				.getRepository(ChatMessage)
				.insert({
					kind: ChatMessageKindEnum.MESSAGE,
					body: `deploy ${message.id}`,
					updatedAt: message.createdAt,
					...scope,
					...message
				} as never);
		}

		const registry = new SearchIndexRegistry(dataSource);
		registry.register(CHAT_MESSAGE_INDEX);
		const providers = new SearchProviderRegistry(
			new DatabaseSearchProvider(dataSource.getRepository(SearchDocumentRow) as never, registry)
		);
		const definitions = { findOne: async () => null, find: async () => [] };
		indexer = new SearchIndexerService(
			new SearchSourceConnection(dataSource),
			registry,
			providers,
			definitions as never
		);
		await indexer.index('chat_message', { tenantId: 'ten' });
		const messages = {
			withRelations: async (_caller: IChatCaller, rows: ChatMessage[]) => rows
		} as unknown as ChatMessageService;
		service = new ChatSearchService(
			dataSource,
			{} as ChatAccessService,
			messages,
			new SearchService(registry, providers, indexer, {} as never)
		);
	});

	afterAll(async () => {
		await dataSource?.destroy();
	});

	/** The messages a search finds, in the order they are listed above; the total must agree with them. */
	const found = async (query: Partial<IChatSearchQuery>, as: IChatCaller = caller): Promise<string[]> => {
		const result = await service.search(as, { q: 'deploy', ...query });
		const ids = result.messages.map((message) => String(message.id));
		expect(result.total).toBe(ids.length);
		return MESSAGES.map((message) => message.id).filter((id) => ids.includes(id));
	};

	const MINE = ['plain', 'reply', 'file', 'pinned', 'by-name', 'to-channel', 'to-here', 'to-others'];

	it('CONTROL: without a filter every message of my conversations is found, and none of another', async () => {
		expect(await found({})).toEqual(MINE);
		expect(await dataSource.getRepository(SearchDocumentRow).count()).toBe(MESSAGES.length);
	});

	it.each<[string, Partial<IChatSearchQuery>, string[]]>([
		['the author', { authorEmployeeId: 'emp-ben' }, ['plain', 'reply', 'file']],
		[
			'channels',
			{ conversationKind: ChatConversationKindEnum.CHANNEL },
			['plain', 'reply', 'by-name', 'to-channel', 'to-others']
		],
		['direct conversations', { conversationKind: ChatConversationKindEnum.DIRECT }, ['file']],
		['group conversations', { conversationKind: ChatConversationKindEnum.GROUP }, ['pinned', 'to-here']],
		['replies in a thread', { inThread: true }, ['reply']],
		['messages with a file', { hasFile: true }, ['file']],
		['pinned messages', { pinned: true }, ['pinned']],
		['mentions of me by name, @channel and @here', { mentionsMe: true }, ['by-name', 'to-channel', 'to-here']],
		['a first day', { from: '2026-10-04' }, ['by-name', 'to-channel', 'to-here', 'to-others']],
		['a last day, to its last moment', { to: '2026-10-03' }, ['plain', 'reply', 'file', 'pinned']],
		['one day', { from: '2026-10-03', to: '2026-10-03' }, ['file', 'pinned']],
		[
			'a moment with an offset',
			{ from: '2026-10-05T11:00:00+02:00', to: '2026-10-06T09:00:00Z' },
			['to-channel', 'to-here']
		]
	])('narrows to %s', async (_what, query, expected) => {
		expect(await found(query)).toEqual(expected);
	});

	it('combines the filters: a message must pass all of them, the alternatives of a mention included', async () => {
		expect(
			await found({
				authorEmployeeId: 'emp-ben',
				hasFile: true,
				conversationKind: ChatConversationKindEnum.DIRECT,
				from: '2026-10-03',
				to: '2026-10-03'
			})
		).toEqual(['file']);
		expect(await found({ mentionsMe: true, conversationKind: ChatConversationKindEnum.GROUP })).toEqual([
			'to-here'
		]);
		expect(await found({ mentionsMe: true, conversationId: 'channel', to: '2026-10-04' })).toEqual(['by-name']);
		expect(await found({ authorEmployeeId: 'emp-ben', pinned: true })).toEqual([]);
		expect(await found({ conversationId: 'direct', conversationKind: ChatConversationKindEnum.CHANNEL })).toEqual(
			[]
		);
	});

	it('never reaches a conversation I am not in, whichever filters its messages pass', async () => {
		const everything: Partial<IChatSearchQuery> = {
			authorEmployeeId: 'emp-ben',
			inThread: true,
			hasFile: true,
			pinned: true,
			mentionsMe: true
		};
		expect(await found(everything)).toEqual([]);
		// The same filters do find such a message for a member of its conversation.
		await dataSource
			.getRepository(ChatMember)
			.insert({ id: 'member-other', conversationId: 'foreign', userId: 'other', tenantId: 'ten' } as never);
		expect(await found(everything, { ...caller, userId: 'other' })).toEqual(['in-foreign']);
	});

	it('finds the @channel and @here mentions of a user with no employee record', async () => {
		expect(await found({ mentionsMe: true }, { ...caller, employeeId: null })).toEqual(['to-channel', 'to-here']);
	});

	it('follows a pin and an unpin once the message is indexed again, as its update event does', async () => {
		const pin = async (pinnedAt: Date | null) => {
			await dataSource.getRepository(ChatMessage).update({ id: 'plain' }, { pinnedAt } as never);
			await indexer.handleEvent({
				name: 'chat_message.updated',
				aggregate: { type: 'chat_message', id: 'plain' },
				tenantId: 'ten',
				organizationId: 'org'
			} as never);
		};
		await pin(new Date());
		expect(await found({ pinned: true })).toEqual(['plain', 'pinned']);
		await pin(null);
		expect(await found({ pinned: true })).toEqual(['pinned']);
	});
});
