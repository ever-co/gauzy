import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	HttpException,
	HttpStatus,
	Injectable,
	Logger,
	NotFoundException,
	Optional
} from '@nestjs/common';
import { CommandBus, EventBus as CqrsEventBus } from '@nestjs/cqrs';
import { Brackets, FindOneOptions, In, SelectQueryBuilder, WhereExpressionBuilder } from 'typeorm';
import {
	BaseEntityEnum,
	DocumentKindEnum,
	DocumentKnowledgeStatusEnum,
	DocumentReviewStatusEnum,
	DocumentSourceEnum,
	DocumentSpaceKindEnum,
	DocumentStatusEnum,
	DocumentVisibilityEnum,
	EntitySubscriptionTypeEnum,
	ID,
	IPagination,
	PermissionsEnum
} from '@gauzy/contracts';
import {
	CreateEntitySubscriptionEvent,
	EventBus,
	FavoriteService,
	MentionService,
	OrganizationTeam,
	OrganizationTeamEmployee,
	RequestContext,
	TenantAwareCrudService,
	parseFindOptionsRelations,
	prepareSQLQuery as p,
	sanitizeRichHtml
} from '@gauzy/core';
import { CreateDocumentLinkCommand } from '../commands/create-document-link.command';
import { DeleteDocumentLinkCommand } from '../commands/delete-document-link.command';
import { getDocsConfig } from '../docs.config';
import {
	DOCS_COLLAB_DISABLED,
	DOCS_CONTENT_BINARY_TOO_LARGE,
	DOCS_CONTENT_CONFLICT,
	DOCS_CONTENT_JSON_REQUIRED,
	DOCS_FILE_VIA_UPLOAD,
	DOCS_LOCKED,
	DOCS_NOT_A_PAGE,
	DOCS_ORGANIZATION_REQUIRED,
	DOCS_PARENT_NOT_CONTAINER,
	DOCS_SOURCE_RESERVED,
	DOCS_TEAM_NOT_IN_ORGANIZATION,
	DOCS_TEAM_NOT_MEMBER,
	DOCS_TEAM_REQUIRED,
	DOCS_WRITE_FORBIDDEN
} from '../docs.constants';
import {
	CreateDocumentDTO,
	CreateDocumentLinkDTO,
	GetDocumentsQueryDTO,
	UpdateDocumentContentDTO,
	UpdateDocumentDTO
} from '../dto';
// Deep import on purpose: this is a pure helper, not a DTO class, so it must not depend on the
// barrel (which drags in every DTO — and with them `@gauzy/core` — for one function).
import { resolveTagIds } from '../dto/document-tag-reference';
import { Document } from '../entities/document.entity';
import { DocumentLink } from '../entities/document-link.entity';
import { DocumentEvent, IDocumentEventContext } from '../events/document.event';
import { MikroOrmDocumentRepository } from '../repositories/mikro-orm-document.repository';
import { TypeOrmDocumentRepository } from '../repositories/type-orm-document.repository';
import { TypeOrmDocumentLinkRepository } from '../repositories/type-orm-document-link.repository';
// Deep import: the pure Yjs helpers of the live sessions, not the live module (which imports this one).
import { isLiveStateFor } from '../live/document-live.yjs';
import {
	collectDocumentMentionIds,
	generateDocumentHtml,
	stripTransientAttributes,
	validateTiptapDocument
} from '../validation';
import { assertContentSearchQueryLength } from './content-search.guard';
import { DocumentAccessService } from './document-access.service';
import { DocumentLiveBridge } from './document-live.bridge';
import { collectEmployeeMentionIds } from './document-markdown';
import { DOCS_SEARCH_SNIPPET_MAX_ITEMS, searchSnippetOf } from './document-search-snippet';
import { DocumentSettingsService } from './document-settings.service';
import { DocumentVersionService } from './document-version.service';

/**
 * Columns safe for list projections — the content columns (`contentJson`, `contentHtml`,
 * `contentBinary`, `extractedText`) are never selected by list/facet queries.
 */
export const DOCUMENT_LIST_COLUMNS = [
	'id',
	'createdAt',
	'updatedAt',
	'createdByUserId',
	'isActive',
	'isArchived',
	'archivedAt',
	'tenantId',
	'organizationId',
	'kind',
	'parentId',
	'index',
	'name',
	'icon',
	'color',
	'description',
	'isLocked',
	'mimeType',
	'fileSize',
	'sha256',
	'originalFilename',
	'version',
	'extractedTextEdited',
	'summary',
	'status',
	'statusMessage',
	'source',
	'knowledgeStatus',
	'aiConfidence',
	'searchable',
	'reviewStatus',
	'reviewReason',
	'reviewedById',
	'reviewedAt',
	'visibility',
	'organizationTeamId',
	'contentRevision',
	'externalSource',
	'externalId'
];

/**
 * The concurrency token a content save writes: now, at millisecond resolution — and never the token
 * it replaces, even when the clock has not moved past it (same millisecond, or a clock behind the
 * replica that wrote the last one), so every accepted save hands out a token no earlier editor holds.
 *
 * @param loaded The `updatedAt` the save replaces.
 */
/** The revision the next content write carries: one past the document's (a row born before revisions counts as 1). */
export function nextContentRevision(document: Pick<Document, 'contentRevision'>): number {
	const current = Number(document.contentRevision);
	return (Number.isFinite(current) && current >= 1 ? current : 1) + 1;
}

/**
 * Moves the document's revision from the one loaded to the next in one conditional `UPDATE`, and answers the next.
 * Nothing moved means another content write landed since the load: 409 `DOCS_CONTENT_CONFLICT` with the revision
 * the row holds now, and nothing is written by the caller either. Shared by the content save and the version
 * restore, so every content change is a claimed revision.
 *
 * @param repository The document repository (TypeORM).
 * @param document The document as loaded.
 * @returns The claimed revision.
 */
export async function claimNextContentRevision(
	repository: { update: TypeOrmDocumentRepository['update']; findOne: TypeOrmDocumentRepository['findOne'] },
	document: Pick<Document, 'id' | 'tenantId' | 'contentRevision'>
): Promise<number> {
	const current = Number(document.contentRevision);
	const loaded = Number.isFinite(current) && current >= 1 ? current : 1;
	const next = loaded + 1;
	const result = await repository.update({ id: document.id as ID, tenantId: document.tenantId, contentRevision: loaded }, { contentRevision: next });
	if (!result.affected) {
		const row = await repository.findOne({ select: { id: true, contentRevision: true, updatedAt: true }, where: { id: document.id as ID, tenantId: document.tenantId } });
		throw new ConflictException({
			message: `Document content changed since it was loaded (revision ${row?.contentRevision ?? '?'}, not ${loaded})`,
			code: DOCS_CONTENT_CONFLICT,
			currentUpdatedAt: row?.updatedAt ?? null,
			currentRevision: row?.contentRevision ?? null
		});
	}
	return next;
}

export function nextContentToken(loaded?: Date | string | null): Date {
	const previous = loaded ? new Date(loaded).getTime() : Number.NaN;
	const now = Date.now();
	return new Date(Number.isFinite(previous) ? Math.max(now, previous + 1) : now);
}

@FavoriteService(BaseEntityEnum.Document)
@Injectable()
export class DocumentService extends TenantAwareCrudService<Document> {
	private readonly logger = new Logger(DocumentService.name);

	constructor(
		public readonly typeOrmDocumentRepository: TypeOrmDocumentRepository,
		public readonly mikroOrmDocumentRepository: MikroOrmDocumentRepository,
		private readonly typeOrmDocumentLinkRepository: TypeOrmDocumentLinkRepository,
		private readonly documentVersionService: DocumentVersionService,
		private readonly documentAccessService: DocumentAccessService,
		private readonly documentSettingsService: DocumentSettingsService,
		private readonly _eventBus: EventBus,
		// The platform's `EntitySubscription` fan-out listens on the CQRS bus, not the RxJS one
		// above — the two are different buses and `DocumentEvent` travels on the other.
		private readonly _cqrsEventBus: CqrsEventBus,
		private readonly _commandBus: CommandBus,
		private readonly _mentionService: MentionService,
		// Live editing sessions (`GAUZY_DOCS_LIVE_ENABLED=true`); optional so a hand-built service in a spec needs none.
		@Optional() private readonly liveBridge?: DocumentLiveBridge
	) {
		super(typeOrmDocumentRepository, mikroOrmDocumentRepository);
	}

	/**
	 * Applies the Documents visibility + share composition rule to a query builder
	 * (`08-permissions-security.md` §3.4): `PRIVATE` rows are visible only to their creator,
	 * to holders of `DOCS_MANAGE`, and to `DocumentShare` grantees (employee grant, or a team
	 * the requester currently belongs to — resolved in the same SQL predicate so lists,
	 * facets, tree browsing and retrieval stay single-query and consistent).
	 *
	 * The route guard has already proven `DOCS_READ`; this method adds the row-level half of
	 * `permission AND (visibility OR ownership OR adminOverride OR share)`.
	 *
	 * @param qb The query (or where expression) builder to scope.
	 * @param alias The `document` alias in the query.
	 */
	public applyVisibilityScope(qb: WhereExpressionBuilder, alias = 'document'): void {
		if (RequestContext.hasPermission(PermissionsEnum.DOCS_MANAGE)) {
			return; // Admins see everything in their tenant/org scope
		}
		const userId = RequestContext.currentUserId();
		qb.andWhere(
			new Brackets((web: WhereExpressionBuilder) => {
				web.where(p(`"${alias}"."visibility" = :organizationVisibility`), {
					organizationVisibility: DocumentVisibilityEnum.ORGANIZATION
				});
				if (userId) {
					web.orWhere(p(`"${alias}"."createdByUserId" = :visibilityUserId`), { visibilityUserId: userId });
				}
				// The spaces of the teams the requester belongs to.
				this.documentAccessService.applyTeamScope(web, alias);
				// Additive share overlay — never subtracts rights, no-op without an employee identity.
				this.documentAccessService.applyShareScope(web, alias);
			})
		);
	}

	/**
	 * Resolves the organization scope of a request: the explicit payload value first, then the
	 * `where` envelope of the query DTOs, then the requester's current organization.
	 *
	 * `whitelist: true` strips any property the DTO does not declare, so a filter set can reach
	 * the service with no `organizationId` at all — falling back to "no organization filter"
	 * would list the whole tenant, so an unresolvable scope is a hard 400 instead.
	 *
	 * @param params An optional payload carrying an organization scope.
	 * @returns The resolved organization id.
	 */
	public resolveOrganizationId(params?: { organizationId?: ID; where?: { organizationId?: ID } }): ID {
		const organizationId =
			(params as any)?.organizationId ??
			(params?.where as any)?.organizationId ??
			RequestContext.currentOrganizationId();
		if (!organizationId) {
			throw new BadRequestException({
				message: 'An organization scope is required for this request',
				code: DOCS_ORGANIZATION_REQUIRED
			});
		}
		return organizationId;
	}

	/**
	 * Loads a document by id within the caller's tenant/organization + visibility scope
	 * (visibility OR ownership OR `DOCS_MANAGE` OR a share grant, per §3.4).
	 * A cross-tenant, cross-org, or invisible id resolves to 404, never 403 (no existence oracle).
	 *
	 * The tenant + organization pair is applied explicitly here: the inherited
	 * `findOneByIdString` merges the **tenant only**, which would otherwise resolve any
	 * organization's document inside the tenant.
	 *
	 * @param id The document id.
	 * @param relations Optional relations to join.
	 * @param organizationId Explicit organization scope (the client's selected organization);
	 * when omitted the request context's organization applies, as before.
	 * @returns The scoped document entity.
	 */
	async findOneScoped(id: ID, relations: string[] = [], organizationId?: ID): Promise<Document> {
		return this.findOneWithinScope(id, { relations, organizationId });
	}

	/**
	 * Same scope as `findOneScoped`, but soft-deleted rows are visible — the recovery path
	 * needs the trashed row and must not be able to reach another organization's trash.
	 *
	 * @param id The document id.
	 * @returns The scoped (possibly soft-deleted) document entity.
	 */
	async findOneDeletedScoped(id: ID): Promise<Document> {
		return this.findOneWithinScope(id, { withDeleted: true });
	}

	/**
	 * Whether the requester may READ the given row (§3.4: visibility OR ownership OR `DOCS_MANAGE` OR a share grant),
	 * for rows loaded past `findOneScoped`, such as the descendants a subtree operation walks.
	 *
	 * @param document The document row.
	 * @returns True when the requester may read it.
	 */
	public canRead(document: Document): Promise<boolean> {
		return this.documentAccessService.canRead(
			{ createdByUserId: document.createdByUserId, visibility: document.visibility, organizationTeamId: document.organizationTeamId },
			document.id
		);
	}

	/**
	 * Whether the requester may MUTATE the given row, by the rule `assertCanWrite` enforces, for a caller that
	 * tells it instead of refusing: the single-document read answers it so a client can open a page read-only.
	 *
	 * @param document The document row.
	 * @returns True when the requester may change it.
	 */
	public canWrite(document: Document): Promise<boolean> {
		return this.documentAccessService.canWrite(
			{
				createdByUserId: document.createdByUserId,
				visibility: document.visibility,
				organizationTeamId: document.organizationTeamId,
				isLocked: document.isLocked
			},
			document.id
		);
	}

	/**
	 * Asserts that the requester may MUTATE the given row (§1.6 ownership + the `EDIT` share
	 * level). The route guard only proves the verb permission — this adds the row-level half,
	 * so a `VIEW`/`COMMENT` grantee can read a shared document but never write it.
	 *
	 * @param document The document about to be mutated.
	 */
	public async assertCanWrite(document: Document): Promise<void> {
		const permitted = await this.canWrite(document);
		if (!permitted) {
			throw new ForbiddenException({
				message: 'You do not have write access to this document',
				code: DOCS_WRITE_FORBIDDEN
			});
		}
	}

	/**
	 * The fields that decide who reaches a document — its visibility and its organization — and its lock are its
	 * owner's (or a `DOCS_MANAGE` holder's) to change, as its shares are (§3.3: a grantee, even at `EDIT`, can never
	 * re-share). `assertCanWrite` lets an `EDIT` grantee write the document, so without this a grantee could publish
	 * the owner's PRIVATE page to the whole organization (`visibility`), lift the owner's view-only lock
	 * (`isLocked`), or move the document out of the owner's organization while keeping their share (`organizationId`).
	 * A value equal to the current one is not a change: clients resend the selected organization on every save.
	 *
	 * @param document The document about to be updated.
	 * @param input The metadata update.
	 */
	private async assertMayChangeOwnerFields(document: Document, input: UpdateDocumentDTO): Promise<void> {
		const changesOwnerField =
			(input.visibility !== undefined && input.visibility !== document.visibility) ||
			(input.organizationTeamId !== undefined && (input.organizationTeamId ?? null) !== (document.organizationTeamId ?? null)) ||
			(input.isLocked !== undefined && input.isLocked !== !!document.isLocked) ||
			(input.organizationId !== undefined && input.organizationId !== document.organizationId);
		if (!changesOwnerField) {
			return;
		}
		const permitted = await this.documentAccessService.canAdministerShares({
			createdByUserId: document.createdByUserId,
			visibility: document.visibility
		});
		if (!permitted) {
			throw new ForbiddenException({
				message: "Only the document's owner may change its visibility, lock or organization",
				code: DOCS_WRITE_FORBIDDEN
			});
		}
	}

	/**
	 * The shared tenant + organization + visibility resolution behind `findOneScoped` and
	 * `findOneDeletedScoped`.
	 */
	private async findOneWithinScope(
		id: ID,
		options: { relations?: string[]; withDeleted?: boolean; organizationId?: ID } = {}
	): Promise<Document> {
		const tenantId = RequestContext.currentTenantId();
		// An explicit scope (the client's selected organization) wins over the request context:
		// the context carries the token's `lastOrganizationId`, which is null for non-employee
		// users and stale when the client browses another organization of the tenant. The
		// tenant, by contrast, is ALWAYS the request context's — never client input.
		const organizationId = this.resolveOrganizationId(options);

		// TypeORM ≥ 1.0 rejects the string-array `relations` form outright ("String-array
		// "relations" syntax has been removed") — convert the allowlisted names to the object form.
		const document = await this.typeOrmRepository.findOne({
			where: { id, tenantId, organizationId },
			// It surfaced as a SUCCESS, which is why it went unnoticed: the throw is a plain Error, not an
			// HttpException, so `TransformInterceptor` rewrapped it as `new HttpException(message, undefined)`
			// and the undefined status left Express at 200 — the detail panel rendered an empty document and
			// the page editor opened with a blank title, because `{message}` is truthy and has no `name`.
			...(options.relations?.length ? { relations: parseFindOptionsRelations(options.relations) } : {}),
			...(options.withDeleted ? { withDeleted: true } : {})
		} as FindOneOptions<Document>);
		if (!document) {
			throw new NotFoundException(`Document ${id} was not found`);
		}

		if (
			document.visibility !== DocumentVisibilityEnum.ORGANIZATION &&
			!RequestContext.hasPermission(PermissionsEnum.DOCS_MANAGE) &&
			document.createdByUserId !== RequestContext.currentUserId()
		) {
			// Last gate: team membership and the share overlay. Only reached for someone else's PRIVATE or
			// TEAM document, so the extra lookup never touches the common read paths.
			const shared = await this.documentAccessService.canRead(
				{ createdByUserId: document.createdByUserId, visibility: document.visibility, organizationTeamId: document.organizationTeamId },
				document.id
			);
			if (!shared) {
				throw new NotFoundException(`Document ${id} was not found`);
			}
		}

		// 🛑 The gate above proves the REQUESTED row is readable — it says nothing about the rows
		// TypeORM joined in alongside it. `?relations=parent` (and, before the controller
		// allowlist, `?relations=children`) hands back whole sibling documents with their
		// `contentJson`/`contentHtml`, bypassing §3.4 entirely. Every joined document row is
		// therefore put through the same read predicate and masked when it fails.
		await this.maskUnreadableDocumentRelations(document);
		return document;
	}

	/**
	 * Replaces any joined `parent`/`children` document the requester may not read with the
	 * `{ id: null, restricted: true }` masking shape of `08-permissions-security.md` §3.2 — no
	 * name, no id, and above all no content.
	 *
	 * @param document The freshly loaded document, with whatever relations were requested.
	 */
	private async maskUnreadableDocumentRelations(document: Document): Promise<void> {
		const restrict = async (related: any): Promise<any> => {
			if (!related?.id) {
				return related;
			}
			const readable = await this.documentAccessService.canRead(
				{ createdByUserId: related.createdByUserId, visibility: related.visibility, organizationTeamId: related.organizationTeamId },
				related.id
			);
			return readable ? related : { id: null, restricted: true };
		};

		if ((document as any).parent) {
			(document as any).parent = await restrict((document as any).parent);
		}
		if (Array.isArray((document as any).children)) {
			(document as any).children = await Promise.all(
				((document as any).children as any[]).map((child: any) => restrict(child))
			);
		}
	}

	/**
	 * Creates a FOLDER or PAGE node (`kind: FILE` enters through the upload endpoint).
	 *
	 * @param input The create payload.
	 * @returns The created document.
	 */
	async createDocument(input: CreateDocumentDTO): Promise<Document> {
		if (input.kind === DocumentKindEnum.FILE) {
			throw new BadRequestException({
				message: 'FILE documents are created through the upload endpoint',
				code: DOCS_FILE_VIA_UPLOAD
			});
		}

		// Reserved sources (`SYSTEM`, `IMPORT`) can never be claimed by this endpoint —
		// FOLDER/PAGE nodes authored in the platform are always `EDITOR`.
		if (
			(input as any).source &&
			[DocumentSourceEnum.SYSTEM, DocumentSourceEnum.IMPORT].includes((input as any).source)
		) {
			throw new BadRequestException({ message: 'Reserved source', code: DOCS_SOURCE_RESERVED });
		}
		const source = DocumentSourceEnum.EDITOR;

		// The parent must be a container (FOLDER or PAGE)
		if (input.parentId) {
			const parent = await this.findOneScoped(input.parentId);
			if (parent.kind === DocumentKindEnum.FILE) {
				throw new BadRequestException({
					message: 'A FILE document can never be a parent',
					code: DOCS_PARENT_NOT_CONTAINER
				});
			}
		}

		// Schema-validate the initial content exactly like a later save would — a page created
		// with content the editor cannot load is content nobody can ever fix.
		const contentJson = input.contentJson ? this.validateContentJson(input.contentJson) : null;

		const organizationId = this.resolveOrganizationId(input as any);
		// The visibility first (the organization's default when the input names none), then the team against it: a
		// team id on a row that is not TEAM is never stored, whatever the input carried.
		const visibility = input.visibility ?? (await this.resolveDefaultVisibility(organizationId));
		const space = await this.resolveSpaceFields(visibility, input.organizationTeamId, organizationId);
		const document = await this.create({
			...this.buildAssignableFields(input),
			...space,
			kind: input.kind,
			contentJson,
			contentHtml: this.resolveContentHtml(input.contentHtml, contentJson, null),
			status: DocumentStatusEnum.READY,
			source,
			knowledgeStatus: DocumentKnowledgeStatusEnum.NONE,
			reviewStatus: DocumentReviewStatusEnum.NONE,
			// §4.3/§4.14 — the organization default is the whole point of the setting; hardcoding
			// ORGANIZATION here meant an org that chose PRIVATE got ORGANIZATION for 100% of the
			// content its people authored (the upload path already honours it).
			visibility
		});

		// The create DTO accepts `mentionEmployeeIds`, so it has to mean something: without this
		// the field was whitelisted, parsed and silently dropped.
		await this.syncMentions(document.id, input.mentionEmployeeIds, document.organizationId ?? organizationId);
		await this.syncDocumentLinks(document, contentJson);
		void this.subscribeRequesterToDocument(document, EntitySubscriptionTypeEnum.CREATED_ENTITY);

		this.emitDocumentEvent(document, 'created', { phase: 'crud' }, input);
		return document;
	}

	/**
	 * Reads the organization's `defaultVisibility` setting, degrading to `ORGANIZATION`.
	 *
	 * Best-effort by contract: a settings read failure must not fail document creation, and the
	 * documented fallback of `getDefaults()` is the same `ORGANIZATION` value.
	 *
	 * @param organizationId The organization scope.
	 * @returns The visibility a new document should be born with.
	 */
	private async resolveDefaultVisibility(organizationId: ID): Promise<DocumentVisibilityEnum> {
		try {
			const defaults = await this.documentSettingsService.getDefaults(organizationId);
			return defaults.defaultVisibility ?? DocumentVisibilityEnum.ORGANIZATION;
		} catch (error) {
			this.logger.warn(
				`Failed to resolve the default visibility for organization ${organizationId}: ${
					(error as Error).message
				}`
			);
			return DocumentVisibilityEnum.ORGANIZATION;
		}
	}

	/**
	 * Subscribes the acting employee to a document through the platform's `EntitySubscription`
	 * fan-out (`03-backend-plugin.md` §8/§9.4).
	 *
	 * Without this, a page author who is never @-mentioned in their own document is not subscribed
	 * to it and receives none of the comment fan-out — the exact hole the platform's own
	 * `CommentService` closes the same way.
	 *
	 * Best-effort: a subscription failure never rolls back the mutation that triggered it.
	 *
	 * @param document The document to subscribe to.
	 * @param type Why the subscription is created.
	 */
	public async subscribeRequesterToDocument(document: Document, type: EntitySubscriptionTypeEnum): Promise<void> {
		// The requester's employee in the page's organization: the one that organization's fan-out and Inbox read
		// (a user employed in several organizations carries their last organization's employee in the token).
		// When that read fails the subscription is skipped: one saved under another organization's employee would
		// outlive the failure.
		let employeeId: ID | null;
		try {
			employeeId = await this.documentAccessService.currentEmployeeIdIn(document.organizationId, document.tenantId);
		} catch (error) {
			this.logger.warn(`Document ${document.id}: the requester was not subscribed: ${(error as Error)?.message}`);
			return;
		}
		if (!employeeId) {
			return; // no employee identity on this request — there is nobody to subscribe
		}
		try {
			this._cqrsEventBus.publish(
				new CreateEntitySubscriptionEvent({
					entity: BaseEntityEnum.Document,
					entityId: document.id,
					employeeId,
					type,
					organizationId: document.organizationId,
					tenantId: document.tenantId
				})
			);
		} catch (error) {
			this.logger.warn(
				`Failed to publish CreateEntitySubscriptionEvent for document ${document.id}: ${
					(error as Error).message
				}`
			);
		}
	}

	/**
	 * Partial metadata-only update (name/icon/color/description/flags, categories/tags, visibility).
	 * Content saves go through `updateContent`.
	 *
	 * @param id The document id.
	 * @param input The update payload.
	 * @returns The updated document.
	 */
	async updateDocument(id: ID, input: UpdateDocumentDTO): Promise<Document> {
		const document = await this.findOneScoped(id);
		await this.assertCanWrite(document);
		await this.assertMayChangeOwnerFields(document, input);
		const space =
			input.visibility !== undefined || input.organizationTeamId !== undefined
				? await this.resolveSpaceFields(input.visibility ?? document.visibility, input.organizationTeamId ?? document.organizationTeamId, document.organizationId)
				: {};

		const updated = await this.save({
			...document,
			...this.buildAssignableFields(input),
			...space,
			id: document.id
		});

		this.emitDocumentEvent(updated, 'updated', { phase: 'crud' }, input);
		return updated;
	}

	/**
	 * PAGE content save with optimistic concurrency, lock enforcement, debounced version
	 * snapshot, and mention diff-sync.
	 *
	 * @param id The PAGE document id.
	 * @param input The content payload.
	 * @returns The updated document.
	 */
	async updateContent(id: ID, input: UpdateDocumentContentDTO): Promise<Document> {
		// §4.3/§11 — `contentJson` is canonical: HTML alone would leave the two columns describing
		// different documents. `@IsDefined()` alone answers with a bare class-validator 400 with no
		// `code`, so the machine code the rest of the plugin's errors carry is raised here instead.
		if (input.contentHtml !== undefined && input.contentJson === undefined) {
			throw new BadRequestException({
				message: 'A content save must carry the canonical `contentJson`',
				code: DOCS_CONTENT_JSON_REQUIRED
			});
		}

		// The DTO's optional organizationId is the editor's selected organization — without it a
		// save is scoped by the token's org (null for non-employee users → 400, autosave dies).
		const document = await this.findOneScoped(id, [], input.organizationId);
		await this.assertCanWrite(document);

		if (document.kind !== DocumentKindEnum.PAGE) {
			throw new ConflictException({ message: 'Content saves apply to PAGE documents only', code: DOCS_NOT_A_PAGE });
		}

		// 423 Locked — a locked page is view-only until unlocked
		if (document.isLocked) {
			throw new HttpException({ message: 'Document is locked', code: DOCS_LOCKED }, HttpStatus.LOCKED);
		}

		// 409 optimistic-concurrency conflict on a stale editor
		const currentUpdatedAt = new Date(document.updatedAt).getTime();
		const expectedUpdatedAt = new Date(input.expectedUpdatedAt).getTime();
		if (Number.isFinite(expectedUpdatedAt) && expectedUpdatedAt !== currentUpdatedAt) {
			throw new ConflictException({
				message: 'Document content changed since it was loaded',
				code: DOCS_CONTENT_CONFLICT,
				currentUpdatedAt: document.updatedAt,
				currentRevision: document.contentRevision ?? 1
			});
		}
		// The same check on the revision, for writers that hold one (API and MCP clients); the write below claims it.
		this.assertExpectedRevision(document, input.expectedRevision);

		// §6.1 step 1 — the TipTap schema is the first line of defense. Validated BEFORE the
		// version snapshot so a rejected payload cannot burn a version slot.
		const contentJson = this.validateContentJson(input.contentJson);

		// Debounced pre-update snapshot (bypassed with forceSnapshot)
		await this.documentVersionService.captureSnapshotIfNeeded(document, {
			force: input.forceSnapshot === true
		});

		// 🛑 The loaded `updatedAt` must not travel with the save. It is the concurrency token, and the
		// snapshot above may have just moved the row (its `version` update stamps `updatedAt`): spread
		// back, the stale value read as a change to TypeORM, which then WROTE it — the token stayed put
		// on the first save of every snapshot window, and so did the one the response handed the editor.
		// Nor can the ORM's own stamp be relied on: on SQLite `CURRENT_TIMESTAMP` has one-second
		// precision, so two saves inside one second would share a token. The save states its own,
		// strictly newer than the one it replaces (see `nextContentToken`).
		// The revision moves in one guarded write before the save: two saves that read the same revision cannot both
		// pass (the second finds it gone and gets the 409), whatever either of them stated as `expectedRevision`.
		const contentRevision = await claimNextContentRevision(this.typeOrmRepository, document);
		const { updatedAt: loadedToken, ...current } = document;
		const updated = await this.save({
			...current,
			id: document.id,
			updatedAt: nextContentToken(loadedToken),
			contentRevision,
			contentJson,
			// 🛑 NOT `?? document.contentHtml`: reusing the stored HTML when the client omits it
			// leaves the render cache describing the PREVIOUS revision, which is what read-only
			// views render and what `searchIn=content` matches on.
			contentHtml: this.resolveContentHtml(input.contentHtml, contentJson, document.contentHtml ?? null),
			// While the page has a live state, that state is the page's CRDT and the live sessions write it (they apply
			// this save to it below); the seed an editor sends with an autosave would replace it with another lineage.
			...(input.contentBinary !== undefined && !this.holdsLiveState(document)
				? { contentBinary: this.decodeContentBinary(input.contentBinary) }
				: {}),
			metadata: this.mergeContentMetadata(document, input)
		});

		// Mention diff-sync on content save — the same platform mechanism task comments use
		// (`MentionService.updateEntityMentions`: publish the newly added ids, delete the ones the
		// editor dropped). Awaited so the fan-out is done before the response, but best-effort by
		// contract: a failure logs and never rolls back the content save.
		await this.syncMentions(document.id, input.mentionEmployeeIds, document.organizationId);
		// The `+` cross-link half of the same idea (`05-editor-spec.md` §7.2).
		await this.syncDocumentLinks(updated, contentJson);
		// Open editors see a save that did not come through their session (an API or MCP client, a Markdown update).
		await this.liveBridge?.contentWritten(document, updated);

		this.emitDocumentEvent(updated, 'updated', { phase: 'crud' }, input as any);
		return updated;
	}

	/**
	 * Whether the page's stored `contentBinary` is the state of its live document (written by the live sessions for
	 * the revision the page is at), with live sessions served by this process.
	 *
	 * @param document The page.
	 */
	public holdsLiveState(document: Pick<Document, 'contentBinary' | 'contentRevision'>): boolean {
		return this.liveBridge?.enabled === true && isLiveStateFor(document.contentBinary as Buffer | null, document.contentRevision);
	}

	/**
	 * Persists the merged state of a live document (`DocumentLiveService`): the content columns, the claimed
	 * revision, the version snapshot, the mention and cross-link sync and the `updated` event, as a content save
	 * does. The caller has claimed `contentRevision` in the guarded write the save path uses, so two writers of the
	 * same page cannot both land.
	 *
	 * Runs in the request context of the session whose edits are saved, which is who the version, the mentions and
	 * the activity entry are attributed to.
	 *
	 * @param document The page as loaded for this write.
	 * @param input The live document's content, its stored state (`null` when the state is over the size limit: the
	 * content is still saved, and the page has no live state to reload) and the claimed revision.
	 * @returns The saved page.
	 */
	async saveLiveContent(document: Document, input: { contentJson: unknown; contentBinary: Buffer | null; contentRevision: number }): Promise<Document> {
		const contentJson = this.validateContentJson(input.contentJson);
		const maxBinaryBytes = getDocsConfig().maxBinaryBytes;
		if (input.contentBinary && input.contentBinary.length > maxBinaryBytes) {
			throw new BadRequestException({ message: `The collaboration state exceeds the ${maxBinaryBytes} byte limit`, code: DOCS_CONTENT_BINARY_TOO_LARGE });
		}
		await this.documentVersionService.captureSnapshotIfNeeded(document, { force: false });
		const { updatedAt: loadedToken, ...current } = document;
		const updated = await this.save({
			...current,
			id: document.id,
			updatedAt: nextContentToken(loadedToken),
			contentRevision: input.contentRevision,
			contentJson,
			contentHtml: this.resolveContentHtml(undefined, contentJson, document.contentHtml ?? null),
			contentBinary: input.contentBinary
		});
		await this.syncMentions(document.id, collectEmployeeMentionIds(contentJson) as ID[], document.organizationId);
		await this.syncDocumentLinks(updated, contentJson);
		this.emitDocumentEvent(updated, 'updated', { phase: 'crud' });
		return updated;
	}

	/**
	 * Validates a `contentJson` payload against the editor schema and strips the transient
	 * editor-only attributes before it is persisted (`08-permissions-security.md` §6.1,
	 * `05-editor-spec.md` §6.6).
	 *
	 * @param contentJson The payload as it arrived.
	 * @returns The document to persist.
	 * @throws BadRequestException `DOCS_CONTENT_SCHEMA_INVALID` when the payload is not schema-valid.
	 */
	private validateContentJson(contentJson: any): any {
		return stripTransientAttributes(validateTiptapDocument(contentJson));
	}

	/**
	 * Resolves the `contentHtml` render cache of a save.
	 *
	 * The client value wins (sanitized), because it comes from the very editor instance that
	 * produced the JSON. When it is absent the cache is **derived from the validated JSON** — the
	 * previous HTML is never carried forward, since it describes content that no longer exists.
	 *
	 * @param provided The `contentHtml` the client sent, if any.
	 * @param contentJson The validated canonical document.
	 * @param fallback The value to keep when there is no JSON to derive from either.
	 * @returns The HTML to persist.
	 */
	private resolveContentHtml(provided: string | undefined, contentJson: any, fallback: string | null): string | null {
		if (provided) {
			return this.sanitizeHtml(provided);
		}
		if (!contentJson) {
			return fallback;
		}
		try {
			// Sanitized as well: the derivation is schema-constrained, but the platform keeps
			// exactly one gate in front of every stored HTML string.
			return this.sanitizeHtml(generateDocumentHtml(contentJson));
		} catch (error) {
			this.logger.warn(`Failed to derive contentHtml from contentJson: ${(error as Error).message}`);
			return fallback;
		}
	}

	/**
	 * Decodes the optional base64 CRDT payload of a content save, enforcing
	 * `GAUZY_DOCS_MAX_BINARY_BYTES` (`docs.config.ts`).
	 *
	 * @param encoded The base64 payload (empty string clears the column).
	 * @returns The buffer to persist, or null.
	 * @throws BadRequestException `DOCS_CONTENT_BINARY_TOO_LARGE` above the configured cap.
	 */
	private decodeContentBinary(encoded: string): Buffer | null {
		if (!encoded) {
			return null;
		}
		const buffer = Buffer.from(encoded, 'base64');
		const maxBinaryBytes = getDocsConfig().maxBinaryBytes;
		if (buffer.length > maxBinaryBytes) {
			throw new BadRequestException({
				message: `The collaboration state exceeds the ${maxBinaryBytes} byte limit`,
				code: DOCS_CONTENT_BINARY_TOO_LARGE
			});
		}
		return buffer;
	}

	/**
	 * Merges the content save's `metadata` block into the row's existing metadata.
	 *
	 * A **merge**, never a replace: `document.metadata` is a shared provenance dictionary
	 * (`email`, `chat`, `migration`, `deletion`, `review`, `ai`), and an autosave that replaced it
	 * would wipe the AI classification and the migration provenance of the row.
	 *
	 * @param document The document being saved.
	 * @param input The content payload.
	 * @returns The metadata value to persist.
	 */
	private mergeContentMetadata(document: Document, input: UpdateDocumentContentDTO): any {
		if (!input.metadata || Object.keys(input.metadata).length === 0) {
			return document.metadata ?? null;
		}
		const existing =
			document.metadata && typeof document.metadata === 'object' ? (document.metadata as any) : {};
		return { ...existing, ...input.metadata };
	}

	/**
	 * Diff-syncs the `DocumentLink` rows that represent the editor's `+` cross-links
	 * (`05-editor-spec.md` §7.2): every `documentMention` node in the saved content becomes a link
	 * with `entity: BaseEntityEnum.Document`, and links whose mention the save removed are pruned.
	 *
	 * Only mentions that resolve to a document **the requester can actually read** are linked —
	 * otherwise a hand-crafted payload could mint links to arbitrary ids and the linked-records
	 * panel would leak their existence. Links to other entity types are never touched: this diff
	 * owns exactly the `Document → Document` rows.
	 *
	 * Best-effort: a link-sync failure logs and never rolls back the content save.
	 *
	 * @param document The document whose content was just saved.
	 * @param contentJson The validated content.
	 */
	private async syncDocumentLinks(document: Document, contentJson: any): Promise<void> {
		if (!contentJson) {
			return;
		}
		try {
			const mentioned = collectDocumentMentionIds(contentJson).filter((id: string) => id !== document.id);
			// Scoped to the DOCUMENT's organization, not the request context's: the save may
			// have been scoped by the DTO's explicit organizationId (see `updateContent`), and
			// filtering in a different — or null — token organization would resolve zero
			// readable mentions and prune every existing cross-link of the saved document.
			const desired = mentioned.length
				? await this.filterReadableDocumentIds(mentioned, document.organizationId)
				: [];

			const existing = await this.typeOrmDocumentLinkRepository.find({
				where: {
					documentId: document.id,
					entity: BaseEntityEnum.Document,
					tenantId: document.tenantId,
					organizationId: document.organizationId
				}
			});
			const existingIds = new Set<ID>(existing.map((link: DocumentLink) => link.entityId));

			for (const entityId of desired) {
				if (!existingIds.has(entityId)) {
					await this._commandBus.execute(
						new CreateDocumentLinkCommand({
							tenantId: document.tenantId,
							organizationId: document.organizationId,
							documentId: document.id,
							entity: BaseEntityEnum.Document,
							entityId,
							metadata: { origin: 'editor-mention' }
						} as unknown as CreateDocumentLinkDTO)
					);
				}
			}

			const desiredIds = new Set<ID>(desired);
			for (const link of existing) {
				if (!desiredIds.has(link.entityId)) {
					await this._commandBus.execute(new DeleteDocumentLinkCommand(link.id));
				}
			}
		} catch (error) {
			this.logger.warn(
				`Failed to sync document cross-links for document ${document.id}: ${(error as Error).message}`
			);
		}
	}

	/**
	 * Narrows a set of document ids to those the requester may read, in the caller's
	 * tenant scope and the GIVEN organization (the same single-query predicate every
	 * list path uses). The tree operations hand it to `DocumentTreeService` so a subtree
	 * archive, unarchive, delete or reorder never reaches a document the caller cannot see.
	 *
	 * The real-time channel asks it too, in the subscriber's context, before it hands a `document.updated` fact to a
	 * connection — with `withDeleted`, since a `deleted` fact names a page that is now in the trash.
	 *
	 * @param ids The candidate document ids.
	 * @param organizationId The organization to filter in — the saved document's own scope.
	 * @param options `withDeleted`: soft-deleted (trashed) rows are candidates too, under the same read scope.
	 * @returns The subset that resolves inside the read scope.
	 */
	public async filterReadableDocumentIds(
		ids: ID[],
		organizationId: ID,
		options: { withDeleted?: boolean } = {}
	): Promise<ID[]> {
		const tenantId = RequestContext.currentTenantId();

		const qb = this.typeOrmRepository.createQueryBuilder('document');
		if (options.withDeleted) {
			qb.withDeleted();
		}
		qb.select('document.id', 'id');
		qb.where(p(`"document"."tenantId" = :tenantId`), { tenantId });
		qb.andWhere(p(`"document"."organizationId" = :organizationId`), { organizationId });
		qb.andWhere({ id: In(ids) });
		this.applyVisibilityScope(qb);

		const rows = await qb.getRawMany();
		return rows.map((row: any) => row.id as ID);
	}

	/**
	 * Diff-syncs the `Document` mention rows against the editor's current mention id set.
	 *
	 * An **omitted** `mentionEmployeeIds` means "the client has no opinion" and is a no-op; an
	 * explicit empty array means "this save removed every mention" and clears them. That is the
	 * same distinction the task-comment path draws, and it is what keeps a client that does not
	 * send the field from silently wiping a page's mentions.
	 *
	 * @param documentId The document the mentions belong to.
	 * @param mentionEmployeeIds The editor's current mention id set (omitted = no-op).
	 * @param organizationId The document's organization: the new mentions, their notification and their
	 *   subscription belong to it (as the task and comment edits pass theirs, develop #10531).
	 */
	private async syncMentions(
		documentId: ID,
		mentionEmployeeIds: ID[] | undefined,
		organizationId: ID
	): Promise<void> {
		if (!Array.isArray(mentionEmployeeIds)) {
			return;
		}
		try {
			await this._mentionService.updateEntityMentions(
				BaseEntityEnum.Document,
				documentId,
				mentionEmployeeIds,
				undefined,
				undefined,
				organizationId
			);
		} catch (error) {
			this.logger.warn(`Failed to sync mentions for document ${documentId}: ${(error as Error).message}`);
		}
	}

	/**
	 * Paginated, filtered document list. List projections never select content columns; the
	 * items carry `hasContent`, `hasExtractedText`, `hasChildren` and `childrenCount` instead.
	 *
	 * @param params The filter set.
	 * @returns Paginated documents.
	 */
	async getDocuments(params: GetDocumentsQueryDTO): Promise<IPagination<Document>> {
		const qb = this.buildFilteredQuery(params);

		// Safe projection + boolean content markers
		qb.select(DOCUMENT_LIST_COLUMNS.map((column) => `document.${column}`));
		qb.addSelect(p(`CASE WHEN "document"."contentJson" IS NOT NULL THEN 1 ELSE 0 END`), 'document_hasContent');
		qb.addSelect(
			p(`CASE WHEN "document"."extractedText" IS NOT NULL THEN 1 ELSE 0 END`),
			'document_hasExtractedText'
		);
		qb.addSelect((children) => {
			children.select('COUNT(*)').from(Document, 'child').where(p(`"child"."parentId" = "document"."id"`));
			this.applyVisibilityScope(children, 'child');
			return children;
		}, 'document_childrenCount');

		// Sorting
		const order = this.resolveSortOrder(params.sortOrder);
		if (params.sort) {
			const sortColumn = params.sort === 'size' ? 'fileSize' : params.sort;
			qb.orderBy(`document.${sortColumn}`, order ?? 'ASC');
		} else if (params.parentId) {
			qb.orderBy('document.index', 'ASC'); // tree browse default
		} else {
			qb.orderBy('document.updatedAt', 'DESC'); // list default
		}

		// Pagination
		if (params.take) {
			qb.take(params.take);
		}
		if (params.skip) {
			qb.skip(params.take ? params.take * (params.skip - 1) : params.skip);
		}

		const total = await qb.getCount();
		const { entities, raw } = await qb.getRawAndEntities();

		// Attach the computed list markers to the (non-persisted) entity fields
		const items = entities.map((entity: Document, index: number) => {
			const rawRow = raw[index] ?? {};
			(entity as any).hasContent = Number(rawRow['document_hasContent']) === 1;
			(entity as any).hasExtractedText = Number(rawRow['document_hasExtractedText']) === 1;
			(entity as any).childrenCount = Number(rawRow['document_childrenCount']) || 0;
			(entity as any).hasChildren = Number(rawRow['document_childrenCount']) > 0;
			return entity;
		});

		if (params.q) {
			await this.attachSearchSnippets(items, params);
		}

		return { items, total };
	}

	/**
	 * The search snippet of each result of a search (`searchSnippet`: about 160 characters of plain text around the
	 * first match, the matches as offsets). A content search reads the text of the page's results (at most
	 * {@link DOCS_SEARCH_SNIPPET_MAX_ITEMS} of them, the content of a document that is not `searchable` left out, as
	 * the search leaves it out); a name search has the description and the name's matches. Best effort: a result
	 * whose text cannot be read keeps no snippet.
	 */
	private async attachSearchSnippets(items: Document[], params: GetDocumentsQueryDTO): Promise<void> {
		const shown = items.slice(0, DOCS_SEARCH_SNIPPET_MAX_ITEMS);
		const texts = new Map<string, { contentJson?: unknown; contentHtml?: string | null; extractedText?: string | null }>();
		if (params.searchIn === 'content' && shown.length) {
			try {
				const rows = await this.typeOrmRepository
					.createQueryBuilder('document')
					.select(['document.id', 'document.contentJson', 'document.contentHtml', 'document.extractedText', 'document.searchable'])
					.where(p(`"document"."id" IN (:...snippetIds)`), { snippetIds: shown.map((item) => item.id) })
					.andWhere(p(`"document"."tenantId" = :snippetTenantId`), { snippetTenantId: RequestContext.currentTenantId() })
					.getMany();
				for (const row of rows) {
					if (row.searchable !== false) {
						texts.set(String(row.id), { contentJson: row.contentJson, contentHtml: row.contentHtml, extractedText: row.extractedText });
					}
				}
			} catch (error) {
				this.logger.warn(`Search snippets were not read: ${(error as Error).message}`);
			}
		}
		for (const item of shown) {
			(item as any).searchSnippet = searchSnippetOf(params.q, { name: item.name, description: item.description, ...(texts.get(String(item.id)) ?? {}) });
		}
	}

	/**
	 * Count for the same filter set as `getDocuments`.
	 *
	 * @param params The filter set.
	 * @returns The matching row count.
	 */
	async getDocumentCount(params: GetDocumentsQueryDTO): Promise<number> {
		return this.buildFilteredQuery(params).getCount();
	}

	/**
	 * Facet counts for the filter chips. Every facet bucket is computed over the *other*
	 * filters, so each chip shows what its selection would yield.
	 *
	 * @param params The filter set.
	 * @returns The facet-count envelope.
	 */
	async getDocumentFacets(params: GetDocumentsQueryDTO): Promise<Record<string, any>> {
		const facetOf = async (column: string, omit: keyof GetDocumentsQueryDTO): Promise<Record<string, number>> => {
			const facetParams = { ...params, [omit]: undefined } as GetDocumentsQueryDTO;
			const rows = await this.buildFilteredQuery(facetParams)
				.select(`document.${column}`, 'value')
				.addSelect('COUNT(*)', 'count')
				.groupBy(`document.${column}`)
				.getRawMany();
			return rows.reduce((acc: Record<string, number>, row: any) => {
				if (row.value !== null && row.value !== undefined) {
					acc[row.value] = Number(row.count);
				}
				return acc;
			}, {});
		};

		const [kind, status, knowledgeStatus, reviewStatus, source] = await Promise.all([
			facetOf('kind', 'kind'),
			facetOf('status', 'status'),
			facetOf('knowledgeStatus', 'knowledgeStatus'),
			facetOf('reviewStatus', 'reviewStatus'),
			facetOf('source', 'source')
		]);

		// Category + tag facets group over the pivots joined to the filtered document set
		const categories = await this.buildFilteredQuery({ ...params, categoryIds: undefined } as GetDocumentsQueryDTO)
			.innerJoin('document.categories', 'facetCategory')
			.select('facetCategory.id', 'id')
			.addSelect('facetCategory.name', 'name')
			.addSelect('COUNT(*)', 'count')
			.groupBy('facetCategory.id')
			.addGroupBy('facetCategory.name')
			.getRawMany();

		const tags = await this.buildFilteredQuery({ ...params, tagIds: undefined } as GetDocumentsQueryDTO)
			.innerJoin('document.tags', 'facetTag')
			.select('facetTag.id', 'id')
			.addSelect('facetTag.name', 'name')
			.addSelect('COUNT(*)', 'count')
			.groupBy('facetTag.id')
			.addGroupBy('facetTag.name')
			.getRawMany();

		// Preset chips
		const [all, needsReview, notInKnowledge, archived] = await Promise.all([
			this.buildFilteredQuery(params).getCount(),
			this.buildFilteredQuery({
				...params,
				reviewStatus: [DocumentReviewStatusEnum.PENDING],
				needsReview: undefined
			} as GetDocumentsQueryDTO).getCount(),
			this.buildFilteredQuery({
				...params,
				knowledgeStatus: [DocumentKnowledgeStatusEnum.NONE, DocumentKnowledgeStatusEnum.EXCLUDED]
			} as GetDocumentsQueryDTO).getCount(),
			this.buildFilteredQuery({ ...params, archived: 'only' } as GetDocumentsQueryDTO).getCount()
		]);

		return {
			kind,
			status,
			knowledgeStatus,
			reviewStatus,
			source,
			categories: categories.map((row: any) => ({ id: row.id, name: row.name, count: Number(row.count) })),
			tags: tags.map((row: any) => ({ id: row.id, name: row.name, count: Number(row.count) })),
			presets: { all, needsReview, notInKnowledge, archived }
		};
	}

	/**
	 * Publishes a `DocumentEvent` on the core RxJS event bus. Best-effort: a failure logs and
	 * never rolls back the primary mutation.
	 *
	 * 🛑 This is also the **only** seam the activity log is written from:
	 * `DocumentActivityLogSubscriber` listens on `eventBus.ofType(DocumentEvent)` and turns each
	 * event into an `ActivityLog` row (R-COL-03). A mutation that skips this method is a
	 * mutation the detail panel's timeline will never show.
	 *
	 * @param entity The document the event describes.
	 * @param type The CRUD event type.
	 * @param context The lifecycle phase context.
	 * @param input Optional input payload.
	 */
	public emitDocumentEvent(
		entity: Document,
		type: 'created' | 'updated' | 'deleted',
		context: IDocumentEventContext = { phase: 'crud' },
		input?: any
	): void {
		try {
			const ctx = RequestContext.currentRequestContext();
			// `EventBus.publish` is `async` — see `DocumentProcessingService.emitEvent`: the
			// catch below never sees a rejection, so terminate the promise explicitly.
			this._eventBus
				.publish(new DocumentEvent(ctx, entity, type, context, input))
				.catch((error) =>
					this.logger.warn(`Failed to publish DocumentEvent (${type}): ${(error as Error).message}`)
				);
		} catch (error) {
			this.logger.warn(`Failed to publish DocumentEvent (${type}): ${(error as Error).message}`);
		}
	}

	/**
	 * Builds the shared filtered query for list/count/facets — tenant + organization scope,
	 * visibility scope, soft-delete filter (implicit), and every filter of the DTO.
	 *
	 * @param params The filter set.
	 * @returns A scoped `SelectQueryBuilder`.
	 */
	private buildFilteredQuery(params: GetDocumentsQueryDTO): SelectQueryBuilder<Document> {
		const tenantId = RequestContext.currentTenantId();
		// NEVER optional: `whitelist: true` strips an unexpected `organizationId` off the query
		// DTO, so a missing scope must fall back to the request context (or 400) — treating it
		// as "no filter" would list every organization of the tenant.
		const organizationId = this.resolveOrganizationId(params as any);

		const qb = this.typeOrmRepository.createQueryBuilder('document');
		qb.where(p(`"document"."tenantId" = :tenantId`), { tenantId });
		qb.andWhere(p(`"document"."organizationId" = :organizationId`), { organizationId });

		this.applyVisibilityScope(qb);

		this.applyArchivedFilter(qb, params);
		this.applyAttributeFilters(qb, params);
		this.applyDateRangeFilters(qb, params);
		this.applyTreeFilter(qb, params);
		this.applyTaxonomyFilters(qb, params);
		this.applySearchFilter(qb, params);

		return qb;
	}

	/**
	 * Archived handling (default exclude): `exclude` hides archived rows, `only` keeps just
	 * them, and any other value (`include`) leaves the flag unfiltered.
	 */
	private applyArchivedFilter(qb: SelectQueryBuilder<Document>, params: GetDocumentsQueryDTO): void {
		const archived = params.archived ?? 'exclude';
		if (archived === 'exclude') {
			qb.andWhere(p(`"document"."isArchived" = :isArchived`), { isArchived: false });
		} else if (archived === 'only') {
			qb.andWhere(p(`"document"."isArchived" = :isArchived`), { isArchived: true });
		}
	}

	/**
	 * The scalar/enum column filters of the DTO (kind, statuses, source, visibility, searchable).
	 */
	private applyAttributeFilters(qb: SelectQueryBuilder<Document>, params: GetDocumentsQueryDTO): void {
		if (params.kind?.length) {
			qb.andWhere(p(`"document"."kind" IN (:...kinds)`), { kinds: params.kind });
		}
		if (params.status?.length) {
			qb.andWhere(p(`"document"."status" IN (:...statuses)`), { statuses: params.status });
		}
		if (params.knowledgeStatus?.length) {
			qb.andWhere(p(`"document"."knowledgeStatus" IN (:...knowledgeStatuses)`), {
				knowledgeStatuses: params.knowledgeStatus
			});
		}
		// needsReview shorthand wins over reviewStatus if both sent
		if (params.needsReview === true) {
			qb.andWhere(p(`"document"."reviewStatus" = :pendingReview`), {
				pendingReview: DocumentReviewStatusEnum.PENDING
			});
		} else if (params.reviewStatus?.length) {
			qb.andWhere(p(`"document"."reviewStatus" IN (:...reviewStatuses)`), { reviewStatuses: params.reviewStatus });
		}
		if (params.source?.length) {
			qb.andWhere(p(`"document"."source" IN (:...sources)`), { sources: params.source });
		}
		if (params.visibility) {
			qb.andWhere(p(`"document"."visibility" = :visibility`), { visibility: params.visibility });
		}
		this.applySpaceFilter(qb, params);
		if (typeof params.searchable === 'boolean') {
			qb.andWhere(p(`"document"."searchable" = :searchableFlag`), { searchableFlag: params.searchable });
		}
	}

	/**
	 * The space a list is read in: the organization's pages, the caller's private pages, or a team's pages
	 * (one team when `organizationTeamId` is given, else every team space the caller reaches).
	 */
	private applySpaceFilter(qb: SelectQueryBuilder<Document>, params: GetDocumentsQueryDTO): void {
		switch (params.space) {
			case DocumentSpaceKindEnum.ORGANIZATION:
				qb.andWhere(p(`"document"."visibility" = :spaceVisibility`), { spaceVisibility: DocumentVisibilityEnum.ORGANIZATION });
				return;
			case DocumentSpaceKindEnum.PRIVATE:
				qb.andWhere(p(`"document"."visibility" = :spaceVisibility`), { spaceVisibility: DocumentVisibilityEnum.PRIVATE });
				qb.andWhere(p(`"document"."createdByUserId" = :spaceUserId`), { spaceUserId: RequestContext.currentUserId() ?? '' });
				return;
			case DocumentSpaceKindEnum.TEAM:
				qb.andWhere(p(`"document"."visibility" = :spaceVisibility`), { spaceVisibility: DocumentVisibilityEnum.TEAM });
				if (params.organizationTeamId) {
					qb.andWhere(p(`"document"."organizationTeamId" = :spaceTeamId`), { spaceTeamId: params.organizationTeamId });
				}
				return;
			default:
				if (params.organizationTeamId) {
					qb.andWhere(p(`"document"."organizationTeamId" = :spaceTeamId`), { spaceTeamId: params.organizationTeamId });
				}
		}
	}

	/**
	 * The `createdAt` / `updatedAt` range bounds; date-only `To` bounds cover the whole day.
	 */
	private applyDateRangeFilters(qb: SelectQueryBuilder<Document>, params: GetDocumentsQueryDTO): void {
		if (params.createdAtFrom) {
			qb.andWhere(p(`"document"."createdAt" >= :createdAtFrom`), { createdAtFrom: params.createdAtFrom });
		}
		if (params.createdAtTo) {
			qb.andWhere(p(`"document"."createdAt" <= :createdAtTo`), {
				createdAtTo: this.endOfDayIfDateOnly(params.createdAtTo)
			});
		}
		if (params.updatedAtFrom) {
			qb.andWhere(p(`"document"."updatedAt" >= :updatedAtFrom`), { updatedAtFrom: params.updatedAtFrom });
		}
		if (params.updatedAtTo) {
			qb.andWhere(p(`"document"."updatedAt" <= :updatedAtTo`), {
				updatedAtTo: this.endOfDayIfDateOnly(params.updatedAtTo)
			});
		}
	}

	/**
	 * Tree browse vs flat search: `parentId: 'root'` scopes to the roots, any other id scopes
	 * to that node's direct children, and an absent `parentId` searches the whole organization.
	 */
	private applyTreeFilter(qb: SelectQueryBuilder<Document>, params: GetDocumentsQueryDTO): void {
		if (params.parentId === 'root') {
			qb.andWhere(p(`"document"."parentId" IS NULL`));
		} else if (params.parentId) {
			qb.andWhere(p(`"document"."parentId" = :parentId`), { parentId: params.parentId });
		}
	}

	/**
	 * ANY-match M2M filters (categories, tags) via pivot EXISTS subqueries.
	 */
	private applyTaxonomyFilters(qb: SelectQueryBuilder<Document>, params: GetDocumentsQueryDTO): void {
		if (params.categoryIds?.length) {
			qb.andWhere(
				p(
					`EXISTS (SELECT 1 FROM "document_category_document" "dcd" WHERE "dcd"."documentId" = "document"."id" AND "dcd"."documentCategoryId" IN (:...filterCategoryIds))`
				),
				{ filterCategoryIds: params.categoryIds }
			);
		}
		if (params.tagIds?.length) {
			qb.andWhere(
				p(
					`EXISTS (SELECT 1 FROM "tag_document" "td" WHERE "td"."documentId" = "document"."id" AND "td"."tagId" IN (:...filterTagIds))`
				),
				{ filterTagIds: params.tagIds }
			);
		}
	}

	/**
	 * Name / content search. `searchIn: 'content'` widens the name match with the content
	 * columns — gated on the row's own `searchable` flag, and only after the query-length
	 * guard has accepted the term.
	 */
	private applySearchFilter(qb: SelectQueryBuilder<Document>, params: GetDocumentsQueryDTO): void {
		if (!params.q) {
			return;
		}
		if (params.searchIn !== 'content') {
			qb.andWhere(p(`LOWER("document"."name") LIKE :q`), { q: `%${params.q.toLowerCase()}%` });
			return;
		}

		assertContentSearchQueryLength(params.q);
		qb.andWhere(
			new Brackets((web: WhereExpressionBuilder) => {
				web.where(p(`LOWER("document"."name") LIKE :q`), { q: `%${params.q.toLowerCase()}%` });
				web.orWhere(
					new Brackets((content: WhereExpressionBuilder) => {
						content.where(p(`"document"."searchable" = :contentSearchable`), {
							contentSearchable: true
						});
						content.andWhere(
							new Brackets((cols: WhereExpressionBuilder) => {
								cols.where(p(`LOWER("document"."contentHtml") LIKE :q`), {
									q: `%${params.q.toLowerCase()}%`
								});
								cols.orWhere(p(`LOWER("document"."extractedText") LIKE :q`), {
									q: `%${params.q.toLowerCase()}%`
								});
							})
						);
					})
				);
			})
		);
	}

	/**
	 * Normalizes the requested sort direction; anything other than `ASC`/`DESC` leaves the
	 * direction unset so the caller's own default applies.
	 */
	private resolveSortOrder(sortOrder: GetDocumentsQueryDTO['sortOrder']): 'ASC' | 'DESC' | undefined {
		if (sortOrder === 'ASC') {
			return 'ASC';
		}
		if (sortOrder === 'DESC') {
			return 'DESC';
		}
		return undefined;
	}

	/**
	 * Extends a date-only `To` bound to cover the whole day.
	 */
	private endOfDayIfDateOnly(value: string): string {
		return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59.999Z` : value;
	}

	/**
	 * Maps the writable metadata fields of the create/update DTOs onto entity fields
	 * (including tag/category id arrays → relation stubs). Tags arrive as `tagIds`, as the
	 * contracts-published `tags` references, or both — see `resolveTagIds`.
	 */
	private buildAssignableFields(input: Partial<CreateDocumentDTO> & Partial<UpdateDocumentDTO>): Partial<Document> {
		const fields: Partial<Document> = {};
		if (input.organizationId !== undefined) {
			fields.organizationId = input.organizationId;
		}
		if (input.name !== undefined) {
			fields.name = input.name;
		}
		if (input.parentId !== undefined) {
			fields.parentId = input.parentId;
		}
		if (input.index !== undefined) {
			fields.index = input.index;
		}
		if (input.icon !== undefined) {
			fields.icon = input.icon;
		}
		if (input.color !== undefined) {
			fields.color = input.color;
		}
		if (input.description !== undefined) {
			fields.description = input.description;
		}
		if (input.visibility !== undefined) {
			fields.visibility = input.visibility;
		}
		if (input.organizationTeamId !== undefined) {
			fields.organizationTeamId = (input.organizationTeamId ?? null) as ID;
		}
		if ((input as UpdateDocumentDTO).searchable !== undefined) {
			fields.searchable = (input as UpdateDocumentDTO).searchable;
		}
		if ((input as UpdateDocumentDTO).isLocked !== undefined) {
			fields.isLocked = (input as UpdateDocumentDTO).isLocked;
		}
		if ((input as UpdateDocumentDTO).summary !== undefined) {
			fields.summary = (input as UpdateDocumentDTO).summary;
		}
		if (input.categoryIds !== undefined) {
			fields.categories = input.categoryIds.map((id: ID) => ({ id })) as any;
		}
		// `tagIds` and the contracts-published `tags?: ITag[]` are the same operation, so the two
		// shapes are folded into one de-duplicated id list here rather than at every call site.
		const tagIds = resolveTagIds(input);
		if (tagIds !== undefined) {
			fields.tags = tagIds.map((id: ID) => ({ id })) as any;
		}
		return fields;
	}

	/**
	 * The space fields of a create or update: a `TEAM` document names a team of its organization that the caller
	 * belongs to (or administers with `DOCS_MANAGE`); any other visibility carries no team. Team spaces are part
	 * of the collaboration feature, so a `TEAM` write is refused while `GAUZY_DOCS_COLLAB_ENABLED` is off.
	 *
	 * @param visibility The visibility written.
	 * @param organizationTeamId The team named, if any.
	 * @param organizationId The document's organization.
	 * @returns The `visibility` / `organizationTeamId` pair to persist.
	 */
	public async resolveSpaceFields(
		visibility: DocumentVisibilityEnum | undefined,
		organizationTeamId: ID | null | undefined,
		organizationId: ID
	): Promise<Partial<Document>> {
		if (visibility === undefined) {
			return {};
		}
		if (visibility !== DocumentVisibilityEnum.TEAM) {
			return { visibility, organizationTeamId: null as unknown as ID };
		}
		if (!getDocsConfig().collabEnabled) {
			throw new NotFoundException({ message: 'Team spaces are not enabled on this installation', code: DOCS_COLLAB_DISABLED });
		}
		if (!organizationTeamId) {
			throw new BadRequestException({ message: 'A TEAM document names its team (organizationTeamId)', code: DOCS_TEAM_REQUIRED });
		}
		const tenantId = RequestContext.currentTenantId();
		const team = await this.typeOrmRepository.manager.findOne(OrganizationTeam, {
			select: { id: true, organizationId: true },
			where: { id: organizationTeamId, tenantId, organizationId }
		});
		if (!team) {
			throw new BadRequestException({ message: 'The team is not one of this organization', code: DOCS_TEAM_NOT_IN_ORGANIZATION });
		}
		if (!RequestContext.hasPermission(PermissionsEnum.DOCS_MANAGE)) {
			const employeeId = this.documentAccessService.currentEmployeeId();
			const membership = employeeId
				? await this.typeOrmRepository.manager.findOne(OrganizationTeamEmployee, {
						select: { id: true },
						where: { organizationTeamId, employeeId, tenantId }
					})
				: null;
			if (!membership) {
				throw new ForbiddenException({ message: 'Only a member of the team may put a document in its space', code: DOCS_TEAM_NOT_MEMBER });
			}
		}
		return { visibility, organizationTeamId };
	}

	/**
	 * 409 `DOCS_CONTENT_CONFLICT` when the writer's `expectedRevision` is not the document's: another write landed
	 * since the writer read it. A writer that states no revision is not checked here.
	 *
	 * @param document The document as loaded.
	 * @param expectedRevision The revision the writer read, if any.
	 */
	public assertExpectedRevision(document: Document, expectedRevision: number | undefined): void {
		if (expectedRevision === undefined || expectedRevision === null) {
			return;
		}
		const current = document.contentRevision ?? 1;
		if (expectedRevision !== current) {
			throw new ConflictException({
				message: `Document content is at revision ${current}, not ${expectedRevision}`,
				code: DOCS_CONTENT_CONFLICT,
				currentUpdatedAt: document.updatedAt,
				currentRevision: current
			});
		}
	}

	/**
	 * Server-side sanitization of the `contentHtml` render cache. Delegates to the shared
	 * **allowlist** sanitizer of `@gauzy/core` (`core/html-sanitizer`) — a denylist of regexes
	 * is bypassable by construction, so the platform keeps exactly one parser-backed
	 * implementation. `contentJson` stays canonical; this cache is regenerated on every save.
	 */
	private sanitizeHtml(html: string): string {
		return sanitizeRichHtml(html);
	}
}
