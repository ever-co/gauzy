import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { IsNull } from 'typeorm';
import { isUniqueViolation, TenantAwareCrudService } from '@gauzy/core';
import { AiChatConversation } from './ai-chat-conversation.entity';
import { MikroOrmAiChatConversationRepository } from './repositories/mikro-orm-ai-chat-conversation.repository';
import { TypeOrmAiChatConversationRepository } from './repositories/type-orm-ai-chat-conversation.repository';
import { containsConsultation, runConsultation, type ConsultationInput } from './consultation-turn';
import type { HistoryOwner } from './history-owner';

/** Canonical UUID shape (any version) — used to validate caller-provided conversation ids. */
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Maximum length of a derived (or provided) conversation title. */
const TITLE_MAX_LENGTH = 60;

/** Title used when no user text is available to derive one from. */
const DEFAULT_TITLE = 'New conversation';

/** Minimal structural shape of a Vercel AI SDK `UIMessage` (title derivation only). */
type UIMessageLike = { role?: string; parts?: Array<{ type?: string; text?: string }> };

/** Never omit the organization predicate. Unscoped rows belong to personal history only. */
function ownerWhere({ userId, tenantId, organizationId }: HistoryOwner) {
	if (!userId || !tenantId || (organizationId != null && !organizationId.trim())) {
		throw new BadRequestException('Invalid conversation scope.');
	}
	return { userId, tenantId, organizationId: organizationId ?? IsNull() };
}

/**
 * AiChatConversationService
 *
 * Persistence for per-user AI chat conversations. The `messages` column
 * stores a JSON-serialized Vercel AI SDK `UIMessage[]`; this service owns
 * both serialization (`saveTurn`) and parsing (`getForUser`).
 *
 * SECURITY / CONTEXT NOTE: every method takes an EXPLICIT `tenantId` and
 * `userId` and builds explicit where-clauses from them, instead of relying
 * on `TenantAwareCrudService`'s automatic `RequestContext`-based tenant
 * scoping. This is deliberate: `saveTurn` is invoked from stream-finished
 * callbacks AFTER the HTTP request context (CLS) is gone — in that state
 * `RequestContext.currentUser()` is `null` and the inherited CRUD methods
 * would silently apply NO tenant filter at all (and `create()` would set
 * `tenantId` to `undefined`). All reads/writes therefore go through the
 * raw TypeORM repository with explicit tenant, member and organization predicates. Each
 * method rejects empty scope arguments so a missing value can never widen
 * a where-clause. A user can never read, overwrite, or delete another
 * user's conversation — even within the same tenant.
 */
@Injectable()
export class AiChatConversationService extends TenantAwareCrudService<AiChatConversation> {
	constructor(
		public readonly typeOrmAiChatConversationRepository: TypeOrmAiChatConversationRepository,
		public readonly mikroOrmAiChatConversationRepository: MikroOrmAiChatConversationRepository
	) {
		super(typeOrmAiChatConversationRepository, mikroOrmAiChatConversationRepository);
	}

	/** Check only ownership, never select the transcript or create history for a protected lookup. */
	consult(input: ConsultationInput) {
		return runConsultation(input, () => this.ownership(input.conversationId, input));
	}

	private async ownership(id: string, owner: HistoryOwner): Promise<'owned' | 'denied' | 'new'> {
		const repository = this.typeOrmAiChatConversationRepository;
		if (await repository.exists({ where: { id, ...ownerWhere(owner) } })) return 'owned';
		// An existing id outside this scope must never start a copy of the previous transcript.
		return (await repository.exists({ where: { id }, withDeleted: true })) ? 'denied' : 'new';
	}

	/** Check the id before model dispatch. Pin insert vs update for the asynchronous stream callback. */
	async prepareTurn(conversationId: string, owner: HistoryOwner) {
		if (!UUID_REGEX.test(conversationId)) throw new BadRequestException();
		const state = await this.ownership(conversationId, owner);
		if (state === 'denied') throw new NotFoundException();
		return { ...owner, conversationId, state } as const;
	}

	/**
	 * List a user's conversations in the given tenant, newest first.
	 * The (potentially large) `messages` column is intentionally NOT selected.
	 *
	 * @param userId - The owning user id (explicit — never taken from ambient context).
	 * @param tenantId - The tenant to scope the query to (explicit — see class JSDoc).
	 * @param take - Maximum number of conversations to return (default 50).
	 * @param organizationId - Active organization, or personal history when omitted.
	 * @returns Lightweight conversation summaries ordered by `updatedAt` descending.
	 */
	async listForUser(
		userId: string,
		tenantId: string,
		take = 50,
		organizationId?: string | null
	): Promise<Array<{ id: string; title: string; updatedAt: Date }>> {
		if (!userId || !tenantId) {
			return [];
		}
		const rows = await this.typeOrmAiChatConversationRepository.find({
			select: { id: true, title: true, updatedAt: true },
			where: ownerWhere({ userId, tenantId, organizationId }),
			order: { updatedAt: 'DESC' },
			take
		});
		return rows.map(({ id, title, updatedAt }) => ({ id, title, updatedAt }));
	}

	/**
	 * Load a single conversation owned by the user in the given tenant,
	 * with the transcript parsed back into a `UIMessage[]`.
	 *
	 * Returns `null` both when the conversation does not exist AND when it
	 * belongs to another user/tenant — callers cannot distinguish the two
	 * cases (no "exists but not yours" oracle).
	 *
	 * @param id - The conversation id.
	 * @param userId - The owning user id (explicit).
	 * @param tenantId - The tenant to scope the lookup to (explicit).
	 * @param organizationId - Active organization, or personal history when omitted.
	 * @returns The conversation with parsed messages, or `null`.
	 */
	async getForUser(
		id: string,
		userId: string,
		tenantId: string,
		organizationId?: string | null
	): Promise<{ id: string; title: string; messages: unknown[] } | null> {
		if (!id || !userId || !tenantId) {
			return null;
		}
		const record = await this.typeOrmAiChatConversationRepository.findOne({
			where: { id, ...ownerWhere({ userId, tenantId, organizationId }) }
		});
		if (!record) {
			return null;
		}
		let messages: unknown[] = [];
		try {
			const parsed = JSON.parse(record.messages);
			messages = Array.isArray(parsed) ? parsed : [];
		} catch {
			// Corrupted/legacy payload — return an empty transcript rather than failing the read.
		}
		return { id: record.id, title: record.title, messages };
	}

	/**
	 * Persist the completed transcript in the original scope. A stream that
	 * started on an existing row may only update that row. A new conversation
	 * uses INSERT so simultaneous creations cannot upsert over another owner.
	 */
	async saveTurn(
		input: HistoryOwner & {
			conversationId?: string;
			state?: 'owned' | 'new';
			title?: string;
			messages: unknown[];
		}
	): Promise<{ id: string }> {
		const owner = ownerWhere(input);
		if (Array.isArray(input.messages) && containsConsultation(input.messages)) throw new BadRequestException();
		const messages = JSON.stringify(Array.isArray(input.messages) ? input.messages : []);
		const title = input.title?.trim().slice(0, TITLE_MAX_LENGTH) || undefined;
		const id = input.conversationId ?? randomUUID();
		const state = input.state ?? (await this.prepareTurn(id, input)).state;
		const repository = this.typeOrmAiChatConversationRepository;

		if (state === 'owned') {
			const result = await repository.update(
				{ id, ...owner, deletedAt: IsNull() },
				{ messages, ...(title ? { title } : {}) }
			);
			if (result.affected !== 1) throw new NotFoundException();
		} else {
			await this.insertTurn(input, id, title ?? this.deriveTitle(input.messages), messages);
		}
		return { id };
	}

	private async insertTurn(
		{ userId, tenantId, organizationId }: HistoryOwner,
		id: string,
		title: string,
		messages: string
	) {
		const repository = this.typeOrmAiChatConversationRepository;
		const row = repository.create({
			id,
			userId,
			tenantId,
			...(organizationId ? { organizationId } : {}),
			title,
			messages
		});
		try {
			await repository.insert(row);
		} catch (error) {
			// A second stream could have claimed the UUID since prepareTurn. Never retry as an update.
			if (isUniqueViolation(error)) throw new ConflictException('Conversation could not be created.');
			throw error;
		}
	}

	/** Erase the transcript and title atomically. Keep the UUID reserved against late inserts. */
	async deleteForUser(
		id: string,
		userId: string,
		tenantId: string,
		organizationId?: string | null
	): Promise<boolean> {
		if (!id || !userId || !tenantId) return false;
		const result = await this.typeOrmAiChatConversationRepository.update(
			{ id, ...ownerWhere({ userId, tenantId, organizationId }), deletedAt: IsNull() },
			// Both columns are required. The title must be nonempty and the transcript valid JSON.
			{ deletedAt: new Date(), title: '[deleted]', messages: '[]' }
		);
		return result.affected === 1;
	}

	/**
	 * Derive a conversation title from a `UIMessage[]`: the first `user`
	 * message's first non-empty text part, whitespace-collapsed and trimmed
	 * to {@link TITLE_MAX_LENGTH} characters. Falls back to
	 * {@link DEFAULT_TITLE} when no user text exists.
	 *
	 * @param messages - The (unserialized) message array from the chat engine.
	 * @returns The derived title.
	 */
	private deriveTitle(messages: unknown[]): string {
		if (!Array.isArray(messages)) {
			return DEFAULT_TITLE;
		}
		const firstUserMessage = messages.find(
			(message) => (message as UIMessageLike)?.role === 'user'
		) as UIMessageLike;
		if (!firstUserMessage || !Array.isArray(firstUserMessage.parts)) {
			return DEFAULT_TITLE;
		}
		for (const part of firstUserMessage.parts) {
			if (part?.type === 'text' && typeof part.text === 'string') {
				const text = part.text.replace(/\s+/g, ' ').trim();
				if (text) {
					return text.length > TITLE_MAX_LENGTH ? text.slice(0, TITLE_MAX_LENGTH).trimEnd() : text;
				}
			}
		}
		return DEFAULT_TITLE;
	}
}
