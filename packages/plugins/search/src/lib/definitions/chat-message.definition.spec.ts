import { ChatMessageKindEnum, ISearchIndexField, SearchFieldKind } from '@gauzy/contracts';
import { buildDocument, normalisedWeight } from '../services/search-document.builder';
import { CHAT_MESSAGE_INDEX } from './chat-message.definition';

/**
 * What the index holds of a chat message, and what a message row turns into.
 *
 * The chat's search route names these fields in its filters, and the provider refuses a filter on a field that is not
 * declared or not filterable, so the list is part of what that route promises.
 */
describe('CHAT_MESSAGE_INDEX', () => {
	const scope = { tenantId: 'ten', organizationId: 'org', channelIds: [] };
	const row = {
		id: 'm1',
		tenantId: 'ten',
		organizationId: 'org',
		conversationId: 'c1',
		authorEmployeeId: 'e1',
		kind: ChatMessageKindEnum.MESSAGE,
		body: 'the deploy plan',
		mentionEmployeeIds: null,
		mentionsChannel: false,
		mentionsHere: false,
		threadRootId: null,
		pinnedAt: null,
		attachmentIds: null,
		attachmentNames: null,
		createdAt: new Date('2026-12-28T09:30:00.000Z'),
		updatedAt: new Date('2026-12-28T09:31:00.000Z')
	};

	it('declares the fields a chat search filters on, none of them searched as text or counted as a facet', () => {
		const kinds = Object.fromEntries(
			CHAT_MESSAGE_INDEX.fields.filter((field) => field.filterable).map((field) => [field.name, field.kind])
		);

		expect(kinds).toEqual({
			conversationId: SearchFieldKind.KEYWORD,
			authorEmployeeId: SearchFieldKind.KEYWORD,
			kind: SearchFieldKind.KEYWORD,
			threadRootId: SearchFieldKind.KEYWORD,
			attachmentIds: SearchFieldKind.KEYWORD,
			pinnedAt: SearchFieldKind.DATE,
			createdAt: SearchFieldKind.DATE,
			mentionEmployeeIds: SearchFieldKind.KEYWORD,
			mentionsChannel: SearchFieldKind.BOOLEAN,
			mentionsHere: SearchFieldKind.BOOLEAN
		});

		const field = (name: string) => CHAT_MESSAGE_INDEX.fields.find((f) => f.name === name) as ISearchIndexField;

		for (const name of [
			'threadRootId',
			'attachmentIds',
			'pinnedAt',
			'createdAt',
			'mentionEmployeeIds',
			'mentionsChannel',
			'mentionsHere'
		]) {
			expect(field(name)).toMatchObject({ searchable: false, facetable: false });
		}
	});

	it('promotes the three fields it promoted before: the lists are JSON text, which one token cannot hold', () => {
		expect(CHAT_MESSAGE_INDEX.keywordFields).toEqual(['conversationId', 'authorEmployeeId', 'kind']);
	});

	it('writes what a message has into the attributes, and nothing for what it lacks', () => {
		const document = buildDocument(CHAT_MESSAGE_INDEX, row, scope);

		expect(document.attributes).toEqual({
			body: 'the deploy plan',
			conversationId: 'c1',
			authorEmployeeId: 'e1',
			kind: 'message',
			createdAt: '2026-12-28T09:30:00.000Z',
			mentionsChannel: false,
			mentionsHere: false,
			_weight: 3
		});
	});

	it('writes the thread, the files, the pin and the mentions of a message that has them', () => {
		const document = buildDocument(
			CHAT_MESSAGE_INDEX,
			{
				...row,
				threadRootId: 'm0',
				attachmentIds: JSON.stringify(['d1', 'd2']),
				attachmentNames: 'plan.pdf\nmap.png',
				pinnedAt: new Date('2026-12-28T10:00:00.000Z'),
				mentionEmployeeIds: JSON.stringify(['e2', 'e3']),
				mentionsChannel: true,
				mentionsHere: true
			},
			scope
		);

		expect(document.attributes).toMatchObject({
			threadRootId: 'm0',
			attachmentIds: '["d1","d2"]',
			pinnedAt: '2026-12-28T10:00:00.000Z',
			mentionEmployeeIds: '["e2","e3"]',
			mentionsChannel: true,
			mentionsHere: true
		});
		// The text and the tokens a search matches are what they were: the filters add neither.
		expect(document.body).toBe('the deploy plan plan.pdf map.png');
		expect(document.keywords).toEqual(
			['conversationId:c1', 'authorEmployeeId:e1', 'kind:message'].map((token) => token.toLowerCase())
		);
	});

	it('ranks a message by its text alone, whatever else it carries', () => {
		const loaded = { ...row, threadRootId: 'm0', pinnedAt: new Date(), mentionsChannel: true };

		expect(normalisedWeight(CHAT_MESSAGE_INDEX, loaded)).toBe(normalisedWeight(CHAT_MESSAGE_INDEX, row));
	});
});
