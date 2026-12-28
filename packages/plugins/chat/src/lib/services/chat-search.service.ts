import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, In, IsNull } from 'typeorm';
import { ChatConversationKindEnum, IChatSearchQuery, IChatSearchResult, ISearchFilter, SearchFilterOperator } from '@gauzy/contracts';
import { SearchService } from '@gauzy/plugin-search';
import { CHAT_AGGREGATES, CHAT_MAX_PAGE_SIZE, CHAT_PAGE_SIZE } from '../chat.constants';
import { ChatConversation } from '../entities/chat-conversation.entity';
import { ChatMember } from '../entities/chat-member.entity';
import { ChatMessage } from '../entities/chat-message.entity';
import { ChatAccessService, IChatCaller } from './chat-access.service';
import { ChatMessageService } from './chat-message.service';

/** How far a search may page (the index answers a count; a listing beyond this is what the messages route is for): a `skip` past it is refused. */
const CHAT_SEARCH_MAX_SKIP = 10_000;

/** A day (`2026-12-28`), or a day and a time with or without an offset (`2026-12-28T09:30:00.000+02:00`). */
const SEARCH_MOMENT = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * The first and the last moment a range reaches. The index compares dates as text, and an offset can carry the edge of
 * the calendar into a year that is written with a sign (`+010000-01-01`), which no longer sorts after the others.
 */
const FIRST_MOMENT = Date.parse('0000-01-01T00:00:00.000Z');
const LAST_MOMENT = Date.parse('9999-12-31T23:59:59.999Z');

/** A moment of a range: its whole milliseconds, and the nanoseconds a finer fraction stated beyond them. */
interface ISearchMoment {
	at: number;
	beyond: number;
}

/**
 * One end of the date range. A day alone is the whole day: it starts the range at its first moment and ends it at its
 * last. A time without an offset is UTC, whatever zone the server runs in.
 */
function searchMoment(name: 'from' | 'to', value: string | undefined): ISearchMoment | undefined {
	if (value === undefined || value === null) return undefined;
	const [, day, time, offset] = SEARCH_MOMENT.exec(String(value).trim().toUpperCase()) ?? [];
	const wholeDay = name === 'from' ? 'T00:00:00.000' : 'T23:59:59.999';
	// An offset belongs to a time: a day followed by one is not a moment.
	const at = day && (time || !offset) ? Date.parse(`${day}${time ?? wholeDay}${offset ?? 'Z'}`) : NaN;
	// A day its month does not have (`2026-02-30`) is read as one of the next month: refused as well.
	if (Number.isNaN(at) || !new Date(`${day}T00:00:00.000Z`).toISOString().startsWith(day)) {
		throw new BadRequestException(`\`${name}\` must be a date, or a date and time, in ISO 8601.`);
	}
	return { at, beyond: Number((time?.split('.')[1] ?? '').padEnd(9, '0').slice(3)) };
}

/** A moment as the index holds a date: ISO 8601 in UTC, to the millisecond. */
function indexedMoment(at: number): string {
	return new Date(Math.min(Math.max(at, FIRST_MOMENT), LAST_MOMENT)).toISOString();
}

/**
 * The filters over a message's own attributes (fields the `chat_message` declaration marks filterable). They only ever
 * narrow the conversations the search is scoped to: the index combines the filters of a request with AND.
 */
function messageFilters(caller: IChatCaller, query: IChatSearchQuery): ISearchFilter[] {
	const entity = CHAT_AGGREGATES.MESSAGE;
	const equals = (attribute: string, value: string | boolean) => ({ attribute, operator: SearchFilterOperator.EQ, value, entity });
	const present = (attribute: string) => ({ attribute, operator: SearchFilterOperator.EXISTS, value: true, entity });
	const from = searchMoment('from', query.from);
	const to = searchMoment('to', query.to);
	if (from && to && (from.at - to.at || from.beyond - to.beyond) > 0) throw new BadRequestException('`from` must not be after `to`.');
	const filters: ISearchFilter[] = [];
	if (query.authorEmployeeId) filters.push(equals('authorEmployeeId', String(query.authorEmployeeId)));
	if (query.inThread) filters.push(present('threadRootId'));
	if (query.hasFile) filters.push(present('attachmentIds'));
	if (query.pinned) filters.push(present('pinnedAt'));
	if (query.mentionsMe) {
		// What the mention counter counts: `@channel`, `@here`, or the caller by name (a user with no employee record has no name to mention).
		const byName = caller.employeeId ? [equals('mentionEmployeeIds', String(caller.employeeId))] : [];
		filters.push({ ...equals('mentionsChannel', true), or: [equals('mentionsHere', true), ...byName] });
	}
	// A start between two milliseconds begins at the later one: a message sent before it does not pass.
	if (from) filters.push({ attribute: 'createdAt', operator: SearchFilterOperator.GTE, value: indexedMoment(from.at + (from.beyond ? 1 : 0)), entity });
	if (to) filters.push({ attribute: 'createdAt', operator: SearchFilterOperator.LTE, value: indexedMoment(to.at), entity });
	return filters;
}

/**
 * Search over chat messages, through the platform's search plugin (the `chat_message` declaration it ships) and
 * narrowed to the caller's own conversations: a hit is only ever a message of a conversation the caller is a
 * member of, because every query carries that set as a filter — the index's permission says a person may search
 * chat, not which conversations are theirs. The declaration is private, so the generic search routes leave it
 * out and this route is the one way to it (`SearchService.searchWithin`). The query's filters narrow that set
 * (a conversation kind) or the messages within it (`messageFilters`); none widens it. The hits come back as
 * messages with their relations, best match first; a message deleted since it was indexed is left out.
 */
@Injectable()
export class ChatSearchService {
	constructor(
		private readonly dataSource: DataSource,
		private readonly access: ChatAccessService,
		private readonly messages: ChatMessageService,
		private readonly searchService: SearchService
	) {}

	async search(caller: IChatCaller, query: IChatSearchQuery): Promise<IChatSearchResult> {
		const q = String(query.q ?? '').trim();
		if (!q) throw new BadRequestException('A search needs a query.');
		const limit = Math.min(Math.max(Number(query.limit) || CHAT_PAGE_SIZE, 1), CHAT_MAX_PAGE_SIZE);
		const skip = Math.max(Number(query.skip) || 0, 0);
		// Refused, not clamped: a clamped skip would answer the same page again, and a client following `hasMore` would loop.
		if (skip > CHAT_SEARCH_MAX_SKIP) throw new BadRequestException(`A search pages no further than ${CHAT_SEARCH_MAX_SKIP} hits.`);
		const filters = messageFilters(caller, query);
		const mine = await this.memberConversationIds(caller);
		let scope = mine;
		if (query.conversationId) {
			// A conversation the caller is not in is not there to search, nor to tell apart from one that does not exist.
			if (!mine.includes(String(query.conversationId))) throw new NotFoundException('The requested record was not found');
			scope = [String(query.conversationId)];
		}
		if (query.conversationKind && scope.length) scope = await this.conversationsOfKind(caller, scope, query.conversationKind);
		// An empty set must never reach the index: a filter with no values is not a filter.
		if (!scope.length) return { messages: [], total: 0, hasMore: false };
		const page = await this.searchService.searchWithin({
			q,
			entities: [CHAT_AGGREGATES.MESSAGE],
			filters: [{ attribute: 'conversationId', operator: SearchFilterOperator.IN, value: scope, entity: CHAT_AGGREGATES.MESSAGE }, ...filters],
			take: limit,
			skip,
			withFacets: false
		});
		const ids = (page.items ?? []).map((hit) => String(hit.entityId));
		const rows = ids.length
			? await this.dataSource.getRepository(ChatMessage).find({ where: { id: In(ids), tenantId: caller.tenantId, conversationId: In(scope) } })
			: [];
		const byId = new Map(rows.map((row) => [String(row.id), row]));
		const ordered = ids.map((id) => byId.get(id)).filter((row): row is ChatMessage => !!row && !row.deletedAt);
		const messages = await this.messages.withRelations(caller, ordered);
		const total = Number(page.total ?? messages.length);
		// No next page past the cap either: the one that would start beyond it cannot be asked for.
		return { messages, total, hasMore: skip + ids.length < total && skip + limit <= CHAT_SEARCH_MAX_SKIP };
	}

	/** The conversations the caller is a member of (by user: a membership is the person's, employee or not; one they left is not theirs to search). */
	private async memberConversationIds(caller: IChatCaller): Promise<string[]> {
		const rows = await this.dataSource.getRepository(ChatMember).find({ select: { conversationId: true }, where: { tenantId: caller.tenantId, userId: caller.userId, leftAt: IsNull() } });
		return [...new Set(rows.map((row) => String(row.conversationId)))];
	}

	/** Those of the given conversations that are of one kind: the list is reduced, never added to. */
	private async conversationsOfKind(caller: IChatCaller, scope: string[], kind: ChatConversationKindEnum): Promise<string[]> {
		const rows = await this.dataSource.getRepository(ChatConversation).find({ select: { id: true }, where: { id: In(scope), tenantId: caller.tenantId, kind } });
		const ofKind = new Set(rows.map((row) => String(row.id)));
		return scope.filter((id) => ofKind.has(id));
	}
}
