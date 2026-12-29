import { BadRequestException, NotFoundException, ValidationPipe } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ChatConversationKindEnum, IChatSearchQuery, SearchFilterOperator } from '@gauzy/contracts';
import { SearchService } from '@gauzy/plugin-search';
import { ChatSearchQueryDTO } from '../dto/chat.dto';
import { ChatAccessService, IChatCaller } from './chat-access.service';
import { ChatMessageService } from './chat-message.service';
import { ChatSearchService } from './chat-search.service';

const caller: IChatCaller = { tenantId: 'ten', organizationId: 'org', userId: 'u1', employeeId: 'e1', canManage: false };

function searchOver(options: { memberOf?: string[]; ofKind?: string[]; hits?: Array<{ entityId: string }>; total?: number; rows?: Array<{ id: string; conversationId: string; deletedAt?: Date | null }> } = {}) {
	const members = { find: jest.fn(async (_options: { where: Record<string, unknown> }) => (options.memberOf ?? ['c1', 'c2']).map((conversationId) => ({ conversationId }))) };
	const messages = { find: jest.fn(async () => options.rows ?? []) };
	const conversations = { find: jest.fn(async (_options: { where: Record<string, unknown> }) => (options.ofKind ?? []).map((id) => ({ id }))) };
	const repositories: Record<string, unknown> = { ChatMember: members, ChatConversation: conversations };
	const dataSource = { getRepository: (entity: { name?: string }) => repositories[String(entity?.name)] ?? messages } as unknown as DataSource;
	const search = jest.fn(async () => ({ items: options.hits ?? [], total: options.total ?? (options.hits ?? []).length, facets: [], searchedEntities: ['chat_message'], pageInfo: {} }));
	const withRelations = jest.fn(async (_caller: IChatCaller, rows: Array<{ id: string }>) => rows.map((row) => ({ ...row, reactions: [], taskReferences: [], following: false })));
	const service = new ChatSearchService(dataSource, {} as ChatAccessService, { withRelations } as unknown as ChatMessageService, { searchWithin: search } as unknown as SearchService);
	return { service, search, members, conversations, messages, withRelations };
}

describe('ChatSearchService', () => {
	it('searches the caller\'s conversations only, and answers the hits as messages in the index\'s order', async () => {
		const { service, search, withRelations } = searchOver({
			hits: [{ entityId: 'm2' }, { entityId: 'm1' }, { entityId: 'm9' }],
			total: 3,
			rows: [{ id: 'm1', conversationId: 'c1' }, { id: 'm2', conversationId: 'c2' }]
		});
		const result = await service.search(caller, { q: 'deploy', limit: 10 });
		expect(search).toHaveBeenCalledWith(expect.objectContaining({
			q: 'deploy',
			entities: ['chat_message'],
			filters: [{ attribute: 'conversationId', operator: SearchFilterOperator.IN, value: ['c1', 'c2'], entity: 'chat_message' }],
			take: 10,
			skip: 0
		}));
		// m9 is not a row any more (deleted since it was indexed): left out; the order is the index's.
		expect(result.messages.map((message) => message.id)).toEqual(['m2', 'm1']);
		expect(result.total).toBe(3);
		expect(result.hasMore).toBe(false);
		expect(withRelations).toHaveBeenCalledTimes(1);
	});

	it('reads the memberships I have not left, and asks the scoped search (the declaration is private)', async () => {
		const { service, members, search } = searchOver({ hits: [] });
		await service.search(caller, { q: 'hello' });
		expect(members.find).toHaveBeenCalledTimes(1);
		expect(members.find.mock.calls[0][0].where).toMatchObject({ tenantId: 'ten', userId: 'u1', leftAt: { _type: 'isNull' } });
		expect(search).toHaveBeenCalledTimes(1);
	});

	it('narrows to one conversation of mine, and answers 404 for one I am not in', async () => {
		const { service, search } = searchOver({ memberOf: ['c1'] });
		await service.search(caller, { q: 'x', conversationId: 'c1' });
		expect(search).toHaveBeenCalledWith(expect.objectContaining({ filters: [expect.objectContaining({ value: ['c1'] })] }));
		await expect(service.search(caller, { q: 'x', conversationId: 'c2' })).rejects.toBeInstanceOf(NotFoundException);
	});

	it('never queries the index with no conversation, and refuses an empty query', async () => {
		const { service, search } = searchOver({ memberOf: [] });
		expect(await service.search(caller, { q: 'x' })).toEqual({ messages: [], total: 0, hasMore: false });
		expect(search).not.toHaveBeenCalled();
		await expect(service.search(caller, { q: '  ' })).rejects.toThrow('A search needs a query.');
	});

	it('refuses a skip past the cap, and says no more hits once the next page would start past it', async () => {
		const { service } = searchOver({ hits: [{ entityId: 'm1' }], total: 20_000, rows: [{ id: 'm1', conversationId: 'c1' }] });
		await expect(service.search(caller, { q: 'hello', skip: 10_001 })).rejects.toBeInstanceOf(BadRequestException);
		const last = await service.search(caller, { q: 'hello', skip: 9_990, limit: 20 });
		expect(last.hasMore).toBe(false);
	});

	it('pages with skip and says whether more hits follow', async () => {
		const { service } = searchOver({ hits: [{ entityId: 'm3' }], total: 7, rows: [{ id: 'm3', conversationId: 'c1' }] });
		const result = await service.search(caller, { q: 'x', limit: 1, skip: 2 });
		expect(result.hasMore).toBe(true);
	});
});

describe('ChatSearchService: the filters', () => {
	const entity = 'chat_message';
	const mine = { attribute: 'conversationId', operator: SearchFilterOperator.IN, value: ['c1', 'c2'], entity };
	const equals = (attribute: string, value: string | boolean) => ({ attribute, operator: SearchFilterOperator.EQ, value, entity });
	const present = (attribute: string) => ({ attribute, operator: SearchFilterOperator.EXISTS, value: true, entity });

	it('asks the index what it asked before when no filter is stated, or when every flag is false', async () => {
		const flagsOff = { inThread: false, hasFile: false, pinned: false, mentionsMe: false };
		for (const query of [{ q: 'deploy' }, { q: 'deploy', ...flagsOff }]) {
			const { service, search, conversations } = searchOver();
			await service.search(caller, query);
			expect(search.mock.calls).toEqual([[{ q: 'deploy', entities: ['chat_message'], filters: [mine], take: 50, skip: 0, withFacets: false }]]);
			expect(conversations.find).not.toHaveBeenCalled();
		}
	});

	it.each<[string, Partial<IChatSearchQuery>, unknown[]]>([
		['the author', { authorEmployeeId: 'e2' }, [equals('authorEmployeeId', 'e2')]],
		['replies in a thread', { inThread: true }, [present('threadRootId')]],
		['files', { hasFile: true }, [present('attachmentIds')]],
		['pins', { pinned: true }, [present('pinnedAt')]],
		['mentions of me', { mentionsMe: true }, [{ ...equals('mentionsChannel', true), or: [equals('mentionsHere', true), equals('mentionEmployeeIds', 'e1')] }]],
		['a first day, from its first moment', { from: '2026-12-28' }, [{ attribute: 'createdAt', operator: SearchFilterOperator.GTE, value: '2026-12-28T00:00:00.000Z', entity }]],
		['a last day, to its last moment', { to: '2026-12-28' }, [{ attribute: 'createdAt', operator: SearchFilterOperator.LTE, value: '2026-12-28T23:59:59.999Z', entity }]],
		['a moment with an offset, in UTC', { from: '2026-12-28T09:30:00+02:00' }, [{ attribute: 'createdAt', operator: SearchFilterOperator.GTE, value: '2026-12-28T07:30:00.000Z', entity }]],
		['a first moment finer than the index holds, from the next one it does', { from: '2026-12-28T09:30:00.0001Z' }, [{ attribute: 'createdAt', operator: SearchFilterOperator.GTE, value: '2026-12-28T09:30:00.001Z', entity }]],
		['a last moment finer than the index holds, to the one before it', { to: '2026-12-28T09:30:00.123999Z' }, [{ attribute: 'createdAt', operator: SearchFilterOperator.LTE, value: '2026-12-28T09:30:00.123Z', entity }]],
		['a moment without one, as UTC', { to: '2026-12-28T09:30' }, [{ attribute: 'createdAt', operator: SearchFilterOperator.LTE, value: '2026-12-28T09:30:00.000Z', entity }]]
	])('filters by %s, beside the conversations that are mine', async (_what, query, expected) => {
		const { service, search } = searchOver();
		await service.search(caller, { q: 'deploy', ...query });
		expect(search).toHaveBeenCalledWith(expect.objectContaining({ filters: [mine, ...expected] }));
	});

	it('keeps the edge of the calendar in the range, whatever its offset carries it into', async () => {
		const { service, search } = searchOver();
		await service.search(caller, { q: 'deploy', from: '0000-01-01T00:00:00+05:00', to: '9999-12-31T23:59:59-05:00' });
		expect(search).toHaveBeenCalledWith(
			expect.objectContaining({
				filters: [
					mine,
					{ attribute: 'createdAt', operator: SearchFilterOperator.GTE, value: '0000-01-01T00:00:00.000Z', entity },
					{ attribute: 'createdAt', operator: SearchFilterOperator.LTE, value: '9999-12-31T23:59:59.999Z', entity }
				]
			})
		);
	});

	it('takes a range that lies between two milliseconds, and matches no message in it', async () => {
		const { service, search } = searchOver();
		await service.search(caller, { q: 'deploy', from: '2026-12-28T09:30:00.0001Z', to: '2026-12-28T09:30:00.0009Z' });
		expect(search).toHaveBeenCalledWith(
			expect.objectContaining({
				filters: [
					mine,
					{ attribute: 'createdAt', operator: SearchFilterOperator.GTE, value: '2026-12-28T09:30:00.001Z', entity },
					{ attribute: 'createdAt', operator: SearchFilterOperator.LTE, value: '2026-12-28T09:30:00.000Z', entity }
				]
			})
		);
	});

	it('names nobody for a user with no employee record: only @channel and @here mention them', async () => {
		const { service, search } = searchOver();
		await service.search({ ...caller, employeeId: null }, { q: 'deploy', mentionsMe: true });
		expect(search).toHaveBeenCalledWith(expect.objectContaining({ filters: [mine, { ...equals('mentionsChannel', true), or: [equals('mentionsHere', true)] }] }));
	});

	it('takes a conversation kind off the conversations that are mine, and adds none', async () => {
		// A row the query must not have answered (`c9` is not mine) is not added to the scope either.
		const { service, search, conversations } = searchOver({ ofKind: ['c9', 'c2'] });
		await service.search(caller, { q: 'deploy', conversationKind: ChatConversationKindEnum.DIRECT });
		expect(conversations.find.mock.calls[0][0].where).toMatchObject({ tenantId: 'ten', kind: 'direct', id: { _type: 'in', _value: ['c1', 'c2'] } });
		expect(search).toHaveBeenCalledWith(expect.objectContaining({ filters: [{ ...mine, value: ['c2'] }] }));
	});

	it('answers empty, without asking the index, when none of my conversations is of the kind', async () => {
		const { service, search } = searchOver({ ofKind: [] });
		expect(await service.search(caller, { q: 'deploy', conversationKind: ChatConversationKindEnum.GROUP })).toEqual({ messages: [], total: 0, hasMore: false });
		expect(search).not.toHaveBeenCalled();
	});

	it('still answers 404 for a conversation I am not in, whatever kind is asked for', async () => {
		const { service, conversations } = searchOver({ ofKind: ['c3'] });
		await expect(service.search(caller, { q: 'deploy', conversationId: 'c3', conversationKind: ChatConversationKindEnum.CHANNEL })).rejects.toBeInstanceOf(NotFoundException);
		expect(conversations.find).not.toHaveBeenCalled();
	});

	it('refuses a range that ends before it starts, and a date the calendar or the format does not have', async () => {
		const { service, search } = searchOver();
		for (const [from, to] of [
			['2026-12-28', '2026-12-27'],
			// Compared as stated: neither the precision of the index nor the edge of the calendar makes the two ends equal.
			['2026-12-28T09:30:00.0009Z', '2026-12-28T09:30:00.0001Z'],
			['9999-12-31T23:00:00-05:00', '9999-12-31T22:00:00-05:00']
		]) {
			await expect(service.search(caller, { q: 'x', from, to })).rejects.toThrow('`from` must not be after `to`.');
		}
		for (const bad of ['', 'yesterday', '2026', '2026-W52-1', '2026-12-28+02:00', '2026-13-01', '2026-02-30']) {
			await expect(service.search(caller, { q: 'x', to: bad })).rejects.toBeInstanceOf(BadRequestException);
		}
		expect(search).not.toHaveBeenCalled();
	});
});

describe('ChatSearchQueryDTO', () => {
	/** The route's pipe over a query string, whose values are all text. */
	const read = (query: Record<string, string>): Promise<ChatSearchQueryDTO> =>
		new ValidationPipe({ whitelist: true, transform: true }).transform({ q: 'deploy', ...query }, { type: 'query', metatype: ChatSearchQueryDTO });

	it('reads the filters of a query string, a flag as the boolean it names', async () => {
		const filters = { authorEmployeeId: '00000000-0000-4000-8000-000000000001', conversationKind: 'direct', from: '2026-12-01', to: '2026-12-28T10:00:00.000Z' };
		expect(await read({ ...filters, inThread: 'true', hasFile: 'false', pinned: 'true', mentionsMe: 'false' })).toEqual({
			q: 'deploy',
			...filters,
			inThread: true,
			hasFile: false,
			pinned: true,
			mentionsMe: false
		});
		expect(await read({})).toEqual({ q: 'deploy' });
	});

	it.each([
		['authorEmployeeId', 'ben'],
		['conversationKind', 'public'],
		['inThread', 'yes'],
		['hasFile', '1'],
		['pinned', ''],
		['mentionsMe', 'me'],
		['from', 'yesterday'],
		['from', '2026-02-30'],
		['to', '28.12.2026']
	])('answers 400 for %s=%s', async (name, value) => {
		await expect(read({ [name]: value })).rejects.toBeInstanceOf(BadRequestException);
	});
});
