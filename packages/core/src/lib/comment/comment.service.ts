import { EventBus } from '@nestjs/cqrs';
import { BadRequestException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import {
	And,
	DeleteResult,
	Equal,
	FindOperator,
	FindOptionsWhere,
	IsNull,
	Not,
	SaveOptions,
	UpdateResult
} from 'typeorm';
import { isUUID } from 'class-validator';
import { parseToBoolean } from '@gauzy/utils';
import {
	BaseEntityEnum,
	EntitySubscriptionTypeEnum,
	IComment,
	ICommentCreateInput,
	ICommentUpdateInput,
	ID,
	IPagination,
	PermissionsEnum
} from '@gauzy/contracts';
import { assertEntityReferenceNotForeign, TenantAwareCrudService } from './../core/crud';
import { IFindOneOptions } from '../core/crud/icrud.service';
import { LegacyFindManyOptions, LegacyFindOneOptions, normalizeRelationsToPaths } from '../core/utils';
import { RequestContext } from '../core/context';
import { CommentEvent, CommentEventType, ICommentEventComment } from './events';
import { CreateEntitySubscriptionEvent } from '../entity-subscription/events';
import { EmployeeService } from '../employee/employee.service';
import { MentionService } from '../mention/mention.service';
import { isCallerTenantAdmin, withoutAuthorChange } from '../shared/ownership';
import { Comment } from './comment.entity';
import {
	CommentParentAccessService,
	ICommentParentRef,
	recordsNamedByEveryAlternative,
	scopeCommentReadToParents
} from './parent-access';
import {
	IsCommentReadable,
	withoutUnreadableLoadedComments,
	withoutUnreadableRelatedComments
} from './related-comments.helper';
import { TypeOrmCommentRepository } from './repository/type-orm-comment.repository';
import { MikroOrmCommentRepository } from './repository/mikro-orm-comment.repository';

/**
 * The columns that say who wrote a comment and who resolved it. A body never states them on a create. On an
 * edit only a tenant administrator may, and any other caller's stated resolver is themselves.
 */
const AUTHORSHIP_COLUMNS: ReadonlyArray<string> = Object.freeze([
	'employeeId',
	'employee',
	'resolvedByEmployeeId',
	'resolvedByEmployee'
]);

/**
 * The relations a comment of a governed record never stores from a body. It belongs to its record's organization
 * (`organizationId`), and it is assigned to no employee and no team: an assignment would answer it to whoever reads
 * that employee's or team's `assignedComments`, past its record's policy.
 */
const GOVERNED_COMMENT_UNSTORED_RELATIONS: ReadonlyArray<string> = Object.freeze(['organization', 'members', 'teams']);

@Injectable()
export class CommentService extends TenantAwareCrudService<Comment> {
	constructor(
		readonly typeOrmCommentRepository: TypeOrmCommentRepository,
		readonly mikroOrmCommentRepository: MikroOrmCommentRepository,
		private readonly _eventBus: EventBus,
		private readonly _employeeService: EmployeeService,
		private readonly _mentionService: MentionService,
		private readonly _parentAccess: CommentParentAccessService
	) {
		super(typeOrmCommentRepository, mikroOrmCommentRepository);
	}

	/**
	 * Creates a new comment with the provided input, handling employee validation,
	 * publishing mention notifications, and subscribing the comment creator to the related entity.
	 *
	 * This function retrieves context-specific IDs from the RequestContext (tenant, employee)
	 * and falls back to the values in the input if necessary. It verifies that the employee exists,
	 * creates the comment, publishes mention notifications for each mentioned employee, and
	 * triggers a subscription event for the creator.
	 *
	 * @param {ICommentCreateInput} input - The input data required to create a comment, including text, mentions, and organization details.
	 * @returns {Promise<IComment>} A promise that resolves to the newly created comment.
	 * @throws {NotFoundException} If the employee associated with the comment is not found.
	 * @throws {BadRequestException} If any error occurs during the creation of the comment.
	 * @throws {ForbiddenException} If the record commented on belongs to another tenant.
	 */
	async create(input: ICommentCreateInput): Promise<IComment> {
		try {
			// Retrieve context-specific IDs.
			const tenantId = RequestContext.currentTenantId() ?? input.tenantId;
			// The author is the caller, and never the body. A caller with an employee record is the author.
			// A caller without one posts an author-less comment, which is owned by the user who posted it:
			// `createdByUserId` is stamped from the credential, which is the key assertMayManage manages it
			// by and the identity the ever-co/ever-gauzy#11328 ownership rule reads. The body's `employeeId`
			// used to be the fallback, so a caller with no employee record could post as any employee,
			// mention notifications included.
			const employeeId = this.callerEmployeeId();
			// Who resolved a comment is not the body's to state either, and a new comment has no resolver. The
			// comment it replies to is stated by `parentId` alone, the member the thread check reads. A new comment
			// was never edited: `editedAt` is the server's (see editStampOf), so a body's is dropped here too.
			const {
				mentionEmployeeIds = [],
				organizationId,
				...data
			} = omit(parentStatedById(this.withoutAuthorship(input)), ['editedAt']);

			// A record governed by a comment-access policy (a contact's notes, for one) is written only by those
			// its policy allows, under the record type as its policy spells it, and a comment on it is stored in
			// the record's own organization. Every other record keeps the rules above, unchanged.
			this._parentAccess.assertCanonical(input.entity);
			const parent = await this._parentAccess.assertMay('write', input.entity, input.entityId);
			if (!parent) {
				await assertEntityReferenceNotForeign(this.typeOrmCommentRepository.manager, input, tenantId);
			}
			await this.assertReplyStaysInThread(input.entity, input.entityId, data.parentId);

			// Validate that the employee exists (only a real id can be looked up — an empty one used to
			// match an arbitrary employee and pass vacuously).
			if (employeeId) {
				const employee = await this._employeeService.findOneByIdString(employeeId);
				if (!employee) {
					throw new NotFoundException(`Employee with id ${employeeId} not found`);
				}
			}

			// Create the comment. A governed record's comment takes the record's organization, and none of the
			// relations the body states beside it that would carry it elsewhere (see GOVERNED_COMMENT_UNSTORED_RELATIONS).
			const comment = await super.create({
				...(parent ? omit(data, GOVERNED_COMMENT_UNSTORED_RELATIONS) : data),
				employeeId,
				tenantId,
				// The record's organization, null for a record of the whole tenant; the stated one otherwise.
				organizationId: parent ? (parent.organizationId ?? null) : organizationId
			});

			// Publish mentions for each mentioned employee, if any.
			await Promise.all(
				mentionEmployeeIds.map((mentionedEmployeeId: ID) =>
					this._mentionService.publishMention({
						entity: BaseEntityEnum.Comment,
						entityId: comment.id,
						entityName: input.entityName,
						parentEntityId: comment.entityId,
						parentEntityType: comment.entity,
						mentionedEmployeeId,
						organizationId: comment.organizationId,
						tenantId: comment.tenantId
					})
				)
			);

			// Subscribe the comment created by user to the entity.
			this._eventBus.publish(
				new CreateEntitySubscriptionEvent({
					entity: input.entity,
					entityId: input.entityId,
					employeeId,
					type: EntitySubscriptionTypeEnum.COMMENT,
					organizationId: comment.organizationId,
					tenantId: comment.tenantId
				})
			);

			// Tell the in-process listeners (the real-time channel) that the record's comments changed.
			this.publishCommentEvent('created', comment);

			// Return the newly created comment.
			return comment;
		} catch (error) {
			// A missing employee (404) keeps its status; only unexpected failures become a 400
			if (error instanceof HttpException) {
				throw error;
			}
			console.log(`Error while creating comment: ${error.message}`, error);
			throw new BadRequestException('Comment post failed', error);
		}
	}

	/**
	 * Updates an existing comment based on the provided id and update input.
	 *
	 * This function first retrieves the current employee's ID from the request context,
	 * then attempts to locate the comment matching the provided id and employeeId.
	 * If the comment is found, it creates an updated version of the comment using the input data.
	 * Additionally, it synchronizes any mention updates via the _mentionService: an omitted
	 * `mentionEmployeeIds` leaves the comment's mentions as they are, and an array, `[]` included,
	 * replaces them.
	 *
	 * @param {ID} id - The unique identifier of the comment to update.
	 * @param {ICommentUpdateInput} input - The update data for the comment, including any mention updates.
	 * @returns {Promise<IComment | UpdateResult>} A promise that resolves to the updated comment or an update result.
	 * @throws {BadRequestException} If the comment is not found or if the update operation fails.
	 */
	async update(id: ID, input: ICommentUpdateInput): Promise<IComment | UpdateResult> {
		try {
			const employeeId = RequestContext.currentEmployeeId();
			const canChangeSelectedEmployee = RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE);
			const { mentionEmployeeIds } = input;
			// The comment an edit makes this one reply to is stated by `parentId` alone, which the thread check reads.
			// When it was last edited is the server's to say (see editStampOf), never the body's.
			const changes = omit(parentStatedById(input), ['editedAt']);

			// Find the comment for the current employee with the given id. Callers holding
			// CHANGE_SELECTED_EMPLOYEE may edit any comment of the tenant; everyone else must be the
			// author — and therefore must have an employee identity (a null key was previously just
			// dropped from the query, which let employee-less callers edit anything).
			if (!canChangeSelectedEmployee && !employeeId) {
				throw new ForbiddenException(`You don't have permission to update this comment`);
			}
			const comment = await this.findOneByWhereOptions({
				id,
				...(canChangeSelectedEmployee ? {} : { employeeId })
			});

			if (!comment) {
				throw new BadRequestException(`Comment with id ${id} not found`);
			}

			// A comment of a governed record is edited only by those its policy lets write that record's comments,
			// and a reply it is made into stays in the record's thread.
			const parent = await this._parentAccess.assertMay('write', comment.entity, comment.entityId);
			if (changes.parentId !== undefined) {
				await this.assertReplyStaysInThread(comment.entity, comment.entityId, changes.parentId);
			}

			// Update the comment with the new input data. Who wrote and who resolved it are not an edit's to
			// restate, by the rule every per-user row follows (ever-co/ever-gauzy#11328, withoutAuthorChange):
			// `createdByUserId` and `createdByUser` never, the author and resolver columns only by a tenant
			// administrator.
			// ICommentUpdateInput already leaves the author out, but the REST DTO still carried `employeeId`,
			// and a CHANGE_SELECTED_EMPLOYEE holder's edit wrote it. A resolver the body names is the caller.
			const updatedComment = await super.create({
				...this.keptInPlace(withoutAuthorChange(changes, AUTHORSHIP_COLUMNS), comment, !!parent),
				...this.resolverStatedBy(input),
				...editStampOf(changes, comment),
				id
			});

			// Synchronize mention updates only when the caller sent the list (a resolve or reopen does not).
			if (Array.isArray(mentionEmployeeIds)) {
				await this._mentionService.updateEntityMentions(
					BaseEntityEnum.Comment,
					id,
					mentionEmployeeIds,
					// The parent is read from the stored row: an update cannot move a comment, and the
					// TypeORM save result carries neither field
					comment.entityId,
					comment.entity,
					// The saved organization: the edit may have moved the comment to another one
					updatedComment.organizationId ?? comment.organizationId
				);
			}

			this.publishCommentEvent('updated', {
				...(updatedComment as Partial<ICommentEventComment>),
				id,
				entity: comment.entity,
				entityId: comment.entityId,
				tenantId: comment.tenantId,
				organizationId: (updatedComment as Partial<ICommentEventComment>)?.organizationId ?? comment.organizationId
			});

			return updatedComment;
		} catch (error) {
			// A foreign comment (403) or a missing one (404, thrown by the lookup) keeps its status
			if (error instanceof HttpException) {
				throw error;
			}
			console.log(`Error while updating comment: ${error.message}`, error);
			throw new BadRequestException('Comment update failed', error);
		}
	}

	/**
	 * Lists comments (`GET /comment`, the `comments` field). See {@link readWithinParents}.
	 */
	public async findAll(filter?: LegacyFindManyOptions<Comment>): Promise<IPagination<Comment>> {
		return this.readWithinParents(filter?.where, (where) => super.findAll(withWhere(filter, where)), filter);
	}

	/**
	 * Lists comments. See {@link readWithinParents}.
	 */
	public async find(filter?: LegacyFindManyOptions<Comment>): Promise<Comment[]> {
		return this.readWithinParents(filter?.where, (where) => super.find(withWhere(filter, where)), filter);
	}

	/**
	 * Lists a page of comments (`GET /comment/pagination`). See {@link readWithinParents}.
	 */
	public async paginate(filter?: LegacyFindManyOptions<Comment>): Promise<IPagination<Comment>> {
		return this.readWithinParents(filter?.where, (where) => super.paginate(withWhere(filter, where)), filter);
	}

	/**
	 * Counts comments. See {@link readWithinParents}.
	 */
	public async count(options?: LegacyFindManyOptions<Comment>): Promise<number> {
		return this.readWithinParents(options?.where, (where) => super.count(withWhere(options, where)), options);
	}

	/**
	 * Counts comments (`GET /comment/count`, the `commentCount` field). See {@link readWithinParents}.
	 */
	public async countBy(options?: FindOptionsWhere<Comment>): Promise<number> {
		return this.readWithinParents(options, (where) => super.countBy(where as FindOptionsWhere<Comment>));
	}

	/**
	 * Reads one comment for a caller (`GET /comment/:id`, the `comment` field).
	 *
	 * A comment of a record without a comment-access policy is read exactly as `findOneByIdString` reads it, except
	 * that a comment of a record whose comments are opened to its readers (a task's) is answered, whoever wrote it, to
	 * a caller who may read that record, as the record's list is. A comment of a governed record is answered to those
	 * its policy lets read that record's comments, whoever wrote it, as the record's list is.
	 *
	 * @param id - The comment.
	 * @param options - Find options, as `findOneByIdString` takes them.
	 * @throws {NotFoundException} When the comment, or its governed record, is not one the caller may reach.
	 * @throws {ForbiddenException} When the caller may not read the comments of its governed record.
	 */
	public async findReadableById(id: ID, options?: LegacyFindOneOptions<Comment>): Promise<Comment> {
		// The rule is chosen for the comment `id` names, so the read must be of that comment: an `id` in the
		// criteria would otherwise replace it (`findOneByIdString` spreads the criteria over the id).
		const pinned = criteriaPinnedTo(id, options);
		const stored = await this.findGovernedComment(id, !!options?.withDeleted);
		if (!stored) {
			const acrossAuthors = await this.isOpenedToCaller(id, options);
			const comment = await this.readAcrossAuthorsWhen(acrossAuthors, () => this.findOneByIdString(id, pinned));
			return this.withReadableRelatedComments(comment, [], acrossAuthors);
		}

		await this._parentAccess.assertMay('read', stored.entity, stored.entityId);
		if (parseToBoolean(options?.withDeleted) && !(await this.mayReadWithdrawnOf([{ entity: stored.entity, entityId: stored.entityId }]))) {
			// A withdrawn note is its author's, as a withdrawn comment is everywhere else (see mayReadWithdrawnOf),
			// and what the read would join beside it includes other authors' withdrawn comments.
			assertReadsCommentsOnly(pinned?.where, pinned);
			if (stored.deletedAt && !this.isCallerAuthorOf(stored)) {
				throw new NotFoundException(`The requested record was not found`);
			}
		}
		return this.withReadableRelatedComments(
			await this.readAcrossAuthors(() => this.findOneByIdString(id, pinned)),
			[{ entity: this._parentAccess.governedTypeOf(stored.entity), entityId: stored.entityId }]
		);
	}

	/**
	 * Withdraws a comment (`DELETE /comment/:id/soft`, `softDeleteComment`) on the terms an edit is allowed on.
	 *
	 * See {@link assertMayManage}: the CRUD base's own scope let a caller with no employee identity who may not act
	 * for others withdraw any comment of the tenant, while `update` refuses that caller outright.
	 *
	 * @param id - The comment to withdraw.
	 * @param options - Find options, passed to the base method unchanged.
	 * @param saveOptions - Save options, passed to the base method unchanged.
	 * @returns The withdrawn comment.
	 */
	public async softRemove(id: ID, options?: IFindOneOptions<Comment>, saveOptions?: SaveOptions): Promise<Comment> {
		await this.assertMayManage(id, false);

		const removed = await super.softRemove(id, options, saveOptions);
		// A withdrawn comment leaves the list the way a deleted one does.
		this.publishCommentEvent('deleted', removed);
		return removed;
	}

	/**
	 * Restores a withdrawn comment (`PUT /comment/:id/recover`, `recoverComment`) on the terms an edit is allowed on.
	 *
	 * @param id - The comment to restore.
	 * @param options - Find options, passed to the base method unchanged.
	 * @param saveOptions - Save options, passed to the base method unchanged.
	 * @returns The restored comment.
	 */
	public async softRecover(id: ID, options?: IFindOneOptions<Comment>, saveOptions?: SaveOptions): Promise<Comment> {
		await this.assertMayManage(id, true);

		const recovered = await super.softRecover(id, options, saveOptions);
		// A restored comment comes back the way an edited one changes.
		this.publishCommentEvent('updated', recovered);
		return recovered;
	}

	/**
	 * Removes a comment (`DELETE /comment/:id`, `deleteComment`) on the terms an edit is allowed on, when it is
	 * addressed by its id — which is how both routes address it. A call with object criteria is a service-level
	 * call rather than a caller's request, and keeps the base behaviour.
	 *
	 * @param criteria - The comment's id, or criteria.
	 * @param options - Additional where conditions, passed to the base method unchanged.
	 * @returns The delete result.
	 */
	public async delete(criteria: string | FindOptionsWhere<Comment>, options?: LegacyFindOneOptions<Comment>): Promise<DeleteResult> {
		// The removal deletes the row whatever its `deletedAt`, so a withdrawn comment is still its author's to
		// remove: the ownership read includes withdrawn rows.
		if (typeof criteria === 'string') {
			await this.assertMayManage(criteria, true);
		}

		// Read before the row goes, so the in-process listeners learn which record lost a comment.
		const deleting = typeof criteria === 'string' ? await this.commentForEvent(criteria) : null;
		const result = await super.delete(criteria, options);
		if (deleting) {
			this.publishCommentEvent('deleted', deleting);
		}

		return result;
	}

	/**
	 * Tells the in-process listeners (the real-time channel) that a comment's reactions changed, as a change of the
	 * comment: `comment.updated` is the hint its record's readers already refetch on, comments and reactions alike.
	 *
	 * The comment is read across authors, as it is for the event of a removal: the reaction route checked the
	 * caller's read of it before it wrote, and the event carries no content, only which record's comments changed
	 * (the channel addresses it to that record's readers). Never fails the reaction: a comment that cannot be read
	 * any more, or a listener that throws, costs an instant update only.
	 *
	 * @param commentId - The comment whose reactions changed.
	 */
	public async announceReactionChange(commentId: ID): Promise<void> {
		if (!isUUID(commentId)) {
			return;
		}
		const comment = await this.readAcrossAuthors(() => this.commentForEvent(commentId));
		this.publishCommentEvent('updated', comment);
	}

	/**
	 * Publishes a {@link CommentEvent} on the CQRS bus. Never fails the write: a listener that is absent or
	 * throws costs an instant update, not the comment.
	 */
	private publishCommentEvent(type: CommentEventType, comment: Partial<ICommentEventComment> | null | undefined): void {
		if (!comment?.id) {
			return;
		}
		try {
			this._eventBus.publish(
				new CommentEvent(
					type,
					{
						id: comment.id,
						entity: comment.entity,
						entityId: comment.entityId,
						parentId: comment.parentId ?? null,
						tenantId: comment.tenantId,
						organizationId: comment.organizationId ?? null
					},
					RequestContext.currentUserId()
				)
			);
		} catch (error) {
			console.warn(`Comment ${type} event was not published for ${comment.id}: ${(error as Error)?.message}`);
		}
	}

	/**
	 * The members of a comment an event needs, or `null` when the row cannot be read (it is then deleted
	 * silently, as before).
	 */
	private async commentForEvent(id: ID): Promise<ICommentEventComment | null> {
		try {
			const comment = await super.findOneByIdString(id);
			return comment?.id
				? {
						id: comment.id as ID,
						entity: comment.entity,
						entityId: comment.entityId,
						parentId: comment.parentId ?? null,
						tenantId: comment.tenantId,
						organizationId: comment.organizationId ?? null
				  }
				: null;
		} catch {
			return null;
		}
	}

	/**
	 * The caller's own employee, or `undefined` when they have no employee record.
	 *
	 * `RequestContext.currentEmployeeId()` is deliberately null for a CHANGE_SELECTED_EMPLOYEE holder, so the JWT
	 * user's employee is read as well. It is never read from a body.
	 */
	private callerEmployeeId(): ID | undefined {
		return RequestContext.currentEmployeeId() ?? RequestContext.currentUser()?.employeeId ?? undefined;
	}

	/**
	 * A new comment's input without the members that say who wrote or resolved it.
	 *
	 * Those are the author (`employeeId` / `employee`), the resolver (`resolvedByEmployeeId` /
	 * `resolvedByEmployee`) and the posting user (`createdByUserId` / `createdByUser`, which the base entity
	 * subscriber stamps). `CreateCommentDTO` extends the entity, so a REST body kept the identifiers through
	 * the whitelist, and the GraphQL input declares both. `create` states the author itself, for every
	 * caller, as the resource-link create does.
	 */
	private withoutAuthorship<I extends object>(input: I): I {
		const rest = { ...((input ?? {}) as Record<string, unknown>) };
		for (const column of [...AUTHORSHIP_COLUMNS, 'createdByUserId', 'createdByUser']) {
			delete rest[column];
		}

		return rest as I;
	}

	/**
	 * An edit's changes, kept from moving a comment onto or off a governed record.
	 *
	 * A governed record's comment stays on its record and in the organization it is stored in, whatever the edit
	 * states, and is assigned to no employee or team (see GOVERNED_COMMENT_UNSTORED_RELATIONS): its policy checked the
	 * caller against that record, and its readers are that record's. A comment of any other record is edited as
	 * before, except that it cannot be moved onto a governed record, which would skip that record's write check.
	 *
	 * @param changes - The edit's changes.
	 * @param stored - The comment as stored.
	 * @param governed - Whether the stored comment belongs to a governed record.
	 * @throws {BadRequestException} When the edit moves a comment onto a governed record.
	 */
	private keptInPlace<I extends object>(changes: I, stored: Comment, governed: boolean): I {
		const fields = (changes ?? {}) as Record<string, unknown>;
		if (governed) {
			return {
				...omit(fields, ['entity', 'entityId', ...GOVERNED_COMMENT_UNSTORED_RELATIONS]),
				organizationId: stored.organizationId
			} as unknown as I;
		}
		if (fields.entity !== undefined && this._parentAccess.isGoverned(fields.entity)) {
			throw new BadRequestException('A comment cannot be moved onto a record whose comments a policy governs.');
		}
		return changes;
	}

	/**
	 * Runs a read without the employee filter, in a request-context store of its own.
	 *
	 * The bypass is a counter in the request's store, and a GraphQL request resolves its fields concurrently in that
	 * one store: set there, it would also lift the filter from a comment read that another field runs meanwhile.
	 * {@link RequestContext.runIsolated} keeps it to this read.
	 */
	private readAcrossAuthors<R>(read: () => Promise<R>): Promise<R> {
		return RequestContext.runIsolated(() => this.withoutEmployeeFilter(read));
	}

	/** Runs `read` across authors when `acrossAuthors` holds, and with the base scope otherwise. */
	private readAcrossAuthorsWhen<R>(acrossAuthors: boolean, read: () => Promise<R>): Promise<R> {
		if (!acrossAuthors) {
			return read();
		}
		return this.readAcrossAuthors(read);
	}

	/**
	 * Whether a list or count read answers every author's comments because each alternative of its criteria names one
	 * record whose comments are opened to its readers (`{ entity: 'Task', entityId }`), and the caller may read each
	 * of those records. A read that includes withdrawn comments keeps them, and the rest, to the base scope.
	 *
	 * @param where - The read's criteria, as the caller stated them.
	 * @param options - The read's options: whether it includes withdrawn comments.
	 */
	private async readsOnlyRecordsOpenedToCaller(
		where: unknown,
		options?: { withDeleted?: unknown }
	): Promise<boolean> {
		if (parseToBoolean(options?.withDeleted)) {
			return false;
		}
		const records = recordsNamedByEveryAlternative(where, this._parentAccess.openedEntities());
		return this._parentAccess.mayReadEveryAuthorOf(records);
	}

	/**
	 * Whether comment `id` is answered whoever wrote it, because its record's comments are opened to the record's
	 * readers and the caller may read that record. The lookup reaches the comment whoever wrote it, because it only
	 * decides which rule applies: what the caller is answered is still read through that rule. A read that includes
	 * withdrawn comments keeps the base scope.
	 *
	 * @param id - The comment.
	 * @param options - The read's options: whether it includes withdrawn comments.
	 */
	private async isOpenedToCaller(id: ID, options?: { withDeleted?: unknown }): Promise<boolean> {
		if (parseToBoolean(options?.withDeleted) || this._parentAccess.openedEntities().length === 0) {
			return false;
		}
		const stored = await this.readAcrossAuthors(() => this.findOneByIdString(id)).catch(undefinedWhenNotFound);
		if (!stored) {
			return false;
		}
		return this._parentAccess.mayReadEveryAuthorOf([{ entity: stored.entity, entityId: stored.entityId }]);
	}

	/**
	 * The resolver an edit writes, when the edit states one and the caller is not a tenant administrator.
	 *
	 * A resolver the body names is the caller's own employee, so nobody can mark a comment as resolved by
	 * a colleague. An explicit `null` (a reopen) clears the column. An edit that does not name the resolver
	 * leaves it as stored. The Documents threads resolve with `resolved` / `resolvedAt` only, so their
	 * flow is unchanged. A tenant administrator's edit keeps the resolver it states, as
	 * {@link withoutAuthorChange} keeps their author columns.
	 */
	private resolverStatedBy(input: ICommentUpdateInput): Pick<IComment, 'resolvedByEmployeeId'> {
		if (!input || input.resolvedByEmployeeId === undefined || isCallerTenantAdmin()) {
			return {};
		}

		return {
			resolvedByEmployeeId: input.resolvedByEmployeeId == null ? null : this.callerEmployeeId() ?? null
		};
	}

	/**
	 * Who may withdraw, restore or remove a comment: the rule `update` applies to whose comment a caller may change
	 * (owner decision 5, 2026-10-13: these routes stay equal to `update` — which states no permission, and enforces
	 * this instead), with one addition so that no author loses a removal they have today.
	 *
	 * - A CHANGE_SELECTED_EMPLOYEE holder may act on any comment of the tenant (the base scope keeps it to the tenant).
	 * - A caller with an employee identity may act on that employee's comments only — the read goes through the
	 *   tenant-scoped finder with the author stated, so another employee's comment answers 404.
	 * - A caller with no employee identity may act only on the comments they posted themselves (`createdByUserId`).
	 *   `create` lets such a caller post an author-less comment, and the documents UI removes a comment with
	 *   `DELETE /comment/:id`; `update` refuses them outright, but refusing the removal of their own comment
	 *   would take away a flow they have. What they lose is what the base scope wrongly gave them: every other
	 *   comment of the tenant.
	 *
	 * A restoration reads among withdrawn rows. The refusal is raised before the base method runs, because the base
	 * rethrows whatever fails inside it as a 404.
	 *
	 * @param id - The comment acted on.
	 * @param withDeleted - Whether the comment is read among withdrawn rows (a restoration, or a removal).
	 * @throws {ForbiddenException} When the caller has neither an employee identity nor a user identity.
	 * @throws {NotFoundException} When the comment is not one the caller may act on.
	 */
	private async assertMayManage(id: ID, withDeleted: boolean): Promise<void> {
		if (RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
			// Any comment of the tenant, as before; a comment of a governed record also needs its policy's write
			// permission. A missing comment is still the base method's to answer.
			const stored = await this.findGovernedComment(id, withDeleted);
			if (stored) {
				await this._parentAccess.assertMay('write', stored.entity, stored.entityId);
			}
			return;
		}

		const employeeId = RequestContext.currentEmployeeId();
		const userId = RequestContext.currentUserId();
		if (!employeeId && !userId) {
			throw new ForbiddenException(`You don't have permission to manage this comment`);
		}

		const own = (employeeId ? { employeeId } : { createdByUserId: userId }) as FindOptionsWhere<Comment>;
		const comment = await this.findOneByIdString(id, { where: own, ...(withDeleted ? { withDeleted: true } : {}) });
		if (comment) {
			await this._parentAccess.assertMay('write', comment.entity, comment.entityId);
		}
	}

	/**
	 * Runs a comment list or count read inside what the comment-access policies allow.
	 *
	 * The criteria are kept by {@link scopeCommentReadToParents}: an alternative that names one governed record
	 * (`{ entity, entityId }`) is read only when the record's policy lets the caller read its comments, and every
	 * other alternative leaves the comments of governed records out. A read whose every alternative names a governed
	 * record answers all of that record's comments, whoever wrote them (a contact's notes are the contact's, not
	 * their authors'), and so does a read whose every alternative names one record whose comments are opened to its
	 * readers (a task's), for a caller who may read each of them (see {@link readsOnlyRecordsOpenedToCaller}). Every
	 * other read keeps the base scope, so the comments of other records are listed exactly as before.
	 *
	 * A read that includes withdrawn comments (`withDeleted`) answers the withdrawn comments of a governed record to
	 * their authors only, unless the caller may write that record's comments (see {@link mayReadWithdrawnOf}). Such a
	 * read states its criteria on the comments alone and loads no relations (see {@link assertReadsCommentsOnly}), and
	 * reads the governed records' comments apart from any other record's, whose reads keep the base scope.
	 *
	 * @param where - The read's criteria.
	 * @param read - The base read, given the criteria to run.
	 * @param options - The read's options: whether it includes withdrawn comments, and what it loads beside them.
	 */
	private async readWithinParents<R>(
		where: unknown,
		read: (where: unknown) => Promise<R>,
		options?: { withDeleted?: unknown }
	): Promise<R> {
		const scope = scopeCommentReadToParents(where as object, this._parentAccess.governedEntities(), (entity) =>
			this._parentAccess.governedTypeOf(entity)
		);
		for (const { entity, entityId } of scope.parents) {
			await this._parentAccess.assertMay('read', entity, entityId);
		}

		const keptToAuthor =
			scope.parents.length > 0 &&
			parseToBoolean(options?.withDeleted) &&
			!(await this.mayReadWithdrawnOf(scope.parents));
		if (keptToAuthor && !scope.onlyGovernedParents) {
			throw new BadRequestException(
				'A read that includes withdrawn comments of a governed record reads that record alone, unless you may edit its comments.'
			);
		}
		if (!scope.onlyGovernedParents) {
			const acrossAuthors = await this.readsOnlyRecordsOpenedToCaller(where, options);
			const result = await this.readAcrossAuthorsWhen(acrossAuthors, () => read(scope.where));
			return this.withReadableRelatedComments(result, scope.parents, acrossAuthors);
		}
		if (keptToAuthor) {
			assertReadsCommentsOnly(scope.where, options);
		}
		const criteria = keptToAuthor ? this.withdrawnKeptToAuthor(scope.where) : scope.where;
		return this.withReadableRelatedComments(await this.readAcrossAuthors(() => read(criteria)), scope.parents);
	}

	/**
	 * A read's result without the related comments the caller may not read (see
	 * {@link withoutUnreadableRelatedComments}).
	 *
	 * A thread stays on one record (see {@link assertReplyStaysInThread}), but one written before a policy governed
	 * its record type can cross records, and other relations reach comments of any record (an employee's
	 * `assignedComments`). A related comment of a governed record is therefore kept only when its record's policy lets
	 * the caller read its comments, and, when it is withdrawn, only for its author or a caller who may write them. A
	 * related comment loaded without its record type cannot be told apart, so only an id-only stub of one is kept.
	 *
	 * A read answered across authors because it names records whose comments are opened to their readers (a task's)
	 * also keeps a related comment of such a record only for a caller who may read that record: a thread can cross
	 * records there, and the read must not carry another task's comments to a caller who may not read that task.
	 *
	 * @param result - The read's result: a page, a list, a comment, or a count, which is returned as it is.
	 * @param readable - Governed records the read has already checked.
	 * @param opened - Whether the read was answered across authors as a read of records opened to the caller.
	 */
	private async withReadableRelatedComments<R>(
		result: R,
		readable: ReadonlyArray<ICommentParentRef> = [],
		opened = false
	): Promise<R> {
		const isRecordResult = result !== null && typeof result === 'object';
		const mayCarryOpenedComments = opened && isRecordResult;
		if (!this.mayCarryGovernedComments(result) && !mayCarryOpenedComments) {
			return result;
		}
		return withoutUnreadableRelatedComments(result, this.relatedCommentReadable(readable, opened));
	}

	/**
	 * Another record's read (an employee's or a team's, for one) without the comments the caller may not read.
	 *
	 * An employee and a team reach comments through their `assignedComments` (the comment's `members` and `teams`),
	 * which the comment API's own reads never answer. Every comment loaded there, and what it loads in turn, is kept
	 * by the rule {@link withReadableRelatedComments} keeps a comment read's related comments by: a comment of a
	 * governed record only for a caller its policy lets read that record's comments. Every other comment is answered as
	 * before. See `ReadableCommentsInterceptor`, which applies it to every request that names them.
	 *
	 * @param result - The read's result: a page, a list, a record, or any other answer, which is returned as it is.
	 * @returns `result`, changed in place.
	 */
	public async withReadableLoadedComments<R>(result: R): Promise<R> {
		if (!this.mayCarryGovernedComments(result)) {
			return result;
		}
		return withoutUnreadableLoadedComments(result, this.relatedCommentReadable());
	}

	/** Whether a read's result could hold a governed record's comment: an object, while a policy governs a record type. */
	private mayCarryGovernedComments(result: unknown): boolean {
		return result !== null && typeof result === 'object' && this._parentAccess.governedEntities().length > 0;
	}

	/**
	 * Whether the caller may read a comment loaded beside the ones a read answers (see
	 * {@link withReadableRelatedComments}). Each governed record is checked once per read.
	 *
	 * A comment of a governed record is judged on its stored row, read by its id, rather than on the columns the read
	 * loaded: a read that selects some of them (`select`) would leave out the ones the verdict rests on, such as whether
	 * the comment is withdrawn and who wrote it. A caller without the policy's read permission is refused before any
	 * row is read.
	 *
	 * @param readable - Governed records the read has already checked.
	 * @param opened - Whether a comment of a record opened to its readers is checked too (see
	 * {@link withReadableRelatedComments}).
	 */
	private relatedCommentReadable(readable: ReadonlyArray<ICommentParentRef> = [], opened = false): IsCommentReadable {
		const rows = new Map<string, Promise<Comment | undefined>>();
		const storedRow = (id: unknown): Promise<Comment | undefined> => {
			if (typeof id !== 'string' || !isUUID(id)) {
				return Promise.resolve(undefined);
			}
			if (!rows.has(id)) {
				rows.set(id, this.findStoredComment(id));
			}
			return rows.get(id);
		};
		const verdicts = new Map<string, Promise<boolean>>(
			readable.map(({ entity, entityId }) => [`${entity}:${entityId}`, Promise.resolve(true)])
		);
		const mayReadRecord = (type: string, entityId: unknown): Promise<boolean> => {
			const key = `${type}:${entityId}`;
			if (!verdicts.has(key)) {
				verdicts.set(
					key,
					this._parentAccess.assertMay('read', type, entityId as ID).then(
						() => true,
						(error: unknown) => {
							if (error instanceof HttpException) {
								return false;
							}
							throw error;
						}
					)
				);
			}
			return verdicts.get(key);
		};
		const mayReadOpenedComment = this.openedCommentReadable(storedRow);

		return async (comment) => {
			if (typeof comment.entity !== 'string') {
				return Object.keys(comment).every((key) => key === 'id');
			}
			if (opened && this._parentAccess.openedTypeOf(comment.entity)) {
				return mayReadOpenedComment(comment.id);
			}
			if (!this._parentAccess.governedTypeOf(comment.entity)) {
				return true;
			}
			if (!this._parentAccess.holdsPermission('read', comment.entity)) {
				return false;
			}
			const stored = await storedRow(comment.id);
			if (!stored) {
				return false;
			}
			const type = this._parentAccess.governedTypeOf(stored.entity);
			if (!type) {
				return true;
			}
			if (!(await mayReadRecord(type, stored.entityId))) {
				return false;
			}
			return (
				!stored.deletedAt ||
				this.isCallerAuthorOf(stored) ||
				(await this.mayReadWithdrawnOf([{ entity: type, entityId: stored.entityId }]))
			);
		};
	}

	/**
	 * Whether the caller may read a related comment of a record whose comments are opened to its readers: its record,
	 * read from its stored row, is one the caller may read (each record checked once), and a withdrawn one is the
	 * caller's own, as withdrawn comments stay their author's.
	 *
	 * @param storedRow - The stored comment by its id, as the read's other checks read it.
	 */
	private openedCommentReadable(
		storedRow: (id: unknown) => Promise<Comment | undefined>
	): (id: unknown) => Promise<boolean> {
		const verdicts = new Map<string, Promise<boolean>>();
		const mayReadRecord = (type: string, entityId: ID): Promise<boolean> => {
			const key = `${type}:${entityId}`;
			if (!verdicts.has(key)) {
				verdicts.set(key, this._parentAccess.mayReadEveryAuthorOf([{ entity: type, entityId }]));
			}
			return verdicts.get(key);
		};

		return async (id) => {
			const stored = await storedRow(id);
			const type = this._parentAccess.openedTypeOf(stored?.entity);
			if (!type) {
				return false;
			}
			const readableWhenWithdrawn = !stored.deletedAt || this.isCallerAuthorOf(stored);
			const mayReadItsRecord = await mayReadRecord(type, stored.entityId);
			return mayReadItsRecord && readableWhenWithdrawn;
		};
	}

	/**
	 * The stored comment `id`, whoever wrote it and whether or not it is withdrawn; `undefined` when it is not a comment
	 * of the caller's tenant. It only decides whether a comment loaded elsewhere may be answered (see
	 * {@link relatedCommentReadable}), so it reaches every organization of the tenant: the record's policy then decides
	 * whether the caller reaches that comment's record.
	 */
	private findStoredComment(id: ID): Promise<Comment | undefined> {
		return this.readAcrossAuthors(() =>
			this.withoutOrganizationBoundary(() => this.findOneByIdString(id, { withDeleted: true }))
		).catch(undefinedWhenNotFound);
	}

	/**
	 * Whether the caller may read every author's withdrawn comments of these governed records: someone who may write
	 * each record's comments (the permission its policy asks, and its write rule for that record where it has one: a
	 * page shared to view only does not count), which withdraws and restores them. A holder of CHANGE_SELECTED_EMPLOYEE,
	 * who may act on any comment, skips that check only for records whose comments the permission alone governs: a
	 * record with a write rule of its own is decided by that rule, as the record refuses that holder's comment writes
	 * too. Anyone else reads only their own withdrawn comments, as they do on every other record.
	 */
	private async mayReadWithdrawnOf(parents: ReadonlyArray<{ entity: unknown; entityId: unknown }>): Promise<boolean> {
		const actsOnAnyComment = RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE);
		for (const { entity, entityId } of parents) {
			if (actsOnAnyComment && !this._parentAccess.hasWriteRule(entity)) {
				continue;
			}
			if (!(await this._parentAccess.mayWrite(entity, entityId))) {
				return false;
			}
		}
		return true;
	}

	/**
	 * The column and value that identify the caller's own comments: their employee, or, for a caller without an
	 * employee record, the user who posted them. `null` when the caller has neither.
	 */
	private callerAuthorship(): [column: 'employeeId' | 'createdByUserId', value: ID] | null {
		const employeeId = this.callerEmployeeId();
		if (employeeId) {
			return ['employeeId', employeeId];
		}
		const userId = RequestContext.currentUserId();
		return userId ? ['createdByUserId', userId] : null;
	}

	/** Whether the caller wrote `comment`, by {@link callerAuthorship}. */
	private isCallerAuthorOf(comment: Partial<Record<'employeeId' | 'createdByUserId', unknown>>): boolean {
		const own = this.callerAuthorship();
		return !!own && comment[own[0]] === own[1];
	}

	/**
	 * A governed read's criteria, with withdrawn comments kept to their author.
	 *
	 * Each alternative becomes two: its live comments, and its withdrawn comments that the caller wrote. A caller
	 * with no identity to own a comment reads the live ones only. What the alternative already states about the
	 * withdrawal or the author is kept beside the added condition, and a part that no comment can meet beside it is
	 * left out (see {@link alongside}). When no part is left, the read is of no comment: an empty list of
	 * alternatives would read every one.
	 */
	private withdrawnKeptToAuthor(where: unknown): unknown[] {
		const own = this.callerAuthorship();
		const alternatives = (Array.isArray(where) ? where : [where ?? {}]) as Record<string, unknown>[];

		const kept = alternatives.flatMap((alternative) => {
			const parts: Record<string, unknown>[] = [];
			const live = alongside(alternative.deletedAt, IsNull());
			if (live) {
				parts.push({ ...alternative, deletedAt: live });
			}
			if (own) {
				const [column, value] = own;
				const withdrawn = alongside(alternative.deletedAt, Not(IsNull()));
				const author = alongside(alternative[column], Equal(value));
				if (withdrawn && author) {
					parts.push({ ...alternative, deletedAt: withdrawn, [column]: author });
				}
			}
			return parts;
		});

		// A comment's id is never null.
		return kept.length > 0 ? kept : [{ id: IsNull() }];
	}

	/**
	 * The stored comment `id` when it belongs to a record governed by a comment-access policy; `undefined` when it
	 * belongs to any other record, or is not a comment of the caller's tenant and organization.
	 *
	 * The lookup reaches every comment of the caller's scope, whoever wrote it, because it only decides which rule
	 * applies: what the caller is then answered is still read through that rule.
	 */
	private async findGovernedComment(id: ID, withDeleted: boolean): Promise<Comment | undefined> {
		if (this._parentAccess.governedEntities().length === 0) {
			return undefined;
		}

		const stored = await this.readAcrossAuthors(() =>
			this.findOneByIdString(id, withDeleted ? { withDeleted: true } : {})
		).catch(undefinedWhenNotFound);

		return stored && this._parentAccess.isGoverned(stored.entity) ? stored : undefined;
	}

	/**
	 * Keeps a reply in its record's thread when either side is a comment of a governed record.
	 *
	 * A reply can be read with its parent (`relations: ['parent']`) and a comment with its replies, so a reply on
	 * another record would carry a governed record's comment out to readers its policy does not allow, or the
	 * reverse. Replies between records without a policy keep today's behaviour: nothing is checked.
	 *
	 * @param entity - The type of the record the reply belongs to.
	 * @param entityId - The record the reply belongs to.
	 * @param parentId - The comment it replies to.
	 * @throws {NotFoundException} When a governed record's reply names no comment of the tenant.
	 * @throws {BadRequestException} When the two comments do not belong to the same record.
	 */
	private async assertReplyStaysInThread(
		entity: string,
		entityId: ID,
		parentId: ID | null | undefined
	): Promise<void> {
		if (!parentId || this._parentAccess.governedEntities().length === 0) {
			return;
		}

		const governed = this._parentAccess.isGoverned(entity);
		const parent = isUUID(parentId)
			? await this.readAcrossAuthors(() =>
					this.withoutOrganizationBoundary(() => this.findOneByIdString(parentId, { withDeleted: true }))
				).catch(undefinedWhenNotFound)
			: undefined;

		if (!parent) {
			if (governed) {
				throw new NotFoundException(`Comment with id ${parentId} not found`);
			}
			return;
		}

		// A governed type is compared as its policy names it: a note stored under another spelling of the type is a
		// comment of the same record.
		const typeOf = (type: string) => this._parentAccess.governedTypeOf(type) ?? type;
		const sameRecord = typeOf(parent.entity) === typeOf(entity) && parent.entityId === entityId;
		if ((governed || this._parentAccess.isGoverned(parent.entity)) && !sameRecord) {
			throw new BadRequestException('A reply belongs to the same record as the comment it replies to.');
		}
	}
}

/** `filter` with `where` as its criteria, or `filter` itself when the criteria did not change. */
function withWhere<O extends { where?: unknown }>(filter: O | undefined, where: unknown): O | undefined {
	return where === filter?.where ? filter : ({ ...(filter ?? {}), where } as O);
}

/**
 * The edit stamp an update writes: the current time when it changes the comment's text, nothing otherwise (a
 * resolve, a reopen or a mention change leaves `editedAt` as stored). A body's `editedAt` never reaches here: the
 * marker readers see says the text changed, so only the server states it.
 */
function editStampOf(changes: { comment?: unknown }, stored: Pick<Comment, 'comment'>): Pick<IComment, 'editedAt'> {
	const text = changes?.comment;
	if (typeof text !== 'string' || text === stored?.comment) {
		return {};
	}
	return { editedAt: new Date() };
}

/**
 * `input` with the comment it replies to stated by `parentId` alone.
 *
 * The thread checks read `parentId`, so a `parent` relation written beside it would skip them. The REST whitelist and
 * the GraphQL input already leave `parent` out; a service-level caller's `parent` is kept as the same reply, stated by
 * its id, so what is stored does not change.
 *
 * @throws {BadRequestException} When `parent` names no comment by id, or another comment than `parentId` names.
 */
function parentStatedById<I extends { parent?: { id?: ID } | null; parentId?: ID | null }>(input: I): I {
	if (input?.parent === undefined) {
		return input;
	}
	const { parent, ...rest } = input;
	const parentId = parent === null ? null : parent?.id;
	if (parentId === undefined || (rest.parentId !== undefined && rest.parentId !== parentId)) {
		throw new BadRequestException('A reply states the comment it replies to once, by its id.');
	}
	return { ...rest, parentId } as I;
}

/**
 * What a criterion already states about a column (a value or a find operator), and `condition`, as one operator;
 * `undefined` when no row meets both.
 *
 * `IsNull()` is never put inside `And(...)`: the MikroORM translation of `And` drops a part that translates to
 * `null`, which would leave the other part alone and read more rows than both allow. It is not needed there
 * either. Every other condition a criterion states compares the column, and a comparison never holds for a null
 * column, so `IsNull()` beside any of them is met by no row, and beside `IsNull()` it is itself.
 */
function alongside(stated: unknown, condition: FindOperator<unknown>): FindOperator<unknown> | undefined {
	if (stated === undefined) {
		return condition;
	}
	const statedIsNull = isNullCondition(stated);
	const conditionIsNull = isNullCondition(condition);
	if (statedIsNull || conditionIsNull) {
		return statedIsNull && conditionIsNull ? condition : undefined;
	}
	return And(stated instanceof FindOperator ? stated : Equal(stated), condition);
}

/**
 * Refuses a read of withdrawn comments kept to their author that also loads relations or states criteria on one.
 *
 * With `withDeleted`, what a read joins includes withdrawn rows too, whoever wrote them: the replies or the parent it
 * loads, and the related rows its criteria filter by. The author scope applies to the comments read, not to those.
 *
 * @param where - The read's criteria.
 * @param options - The read's options.
 * @throws {BadRequestException} When the read loads a relation, or states criteria on one.
 */
function assertReadsCommentsOnly(where: unknown, options: unknown): void {
	const { relations, loadRelationIds, join } = (options ?? {}) as Record<string, unknown>;
	const alternatives = (Array.isArray(where) ? where : [where ?? {}]) as Record<string, unknown>[];
	const filtersByRelation = alternatives.some((alternative) =>
		Object.values(alternative ?? {}).some(isRelationCriterion)
	);
	if (normalizeRelationsToPaths(relations).length > 0 || loadRelationIds || join || filtersByRelation) {
		throw new BadRequestException(
			'A read that includes withdrawn comments states its criteria on the comments alone and loads no relations, unless you may edit the comments of their record.'
		);
	}
}

/** Whether a criterion's value filters by a related row: a nested object, rather than a value or a find operator. */
function isRelationCriterion(value: unknown): boolean {
	return (
		value !== null &&
		typeof value === 'object' &&
		!(value instanceof FindOperator) &&
		!(value instanceof Date) &&
		!Array.isArray(value)
	);
}

/** Whether `condition` is `IsNull()`. */
function isNullCondition(condition: unknown): boolean {
	return condition instanceof FindOperator && condition.type === 'isNull';
}

/** `fields` without `keys`. */
function omit<F extends object>(fields: F, keys: ReadonlyArray<string>): F {
	const rest = { ...(fields as Record<string, unknown>) };
	for (const key of keys) {
		delete rest[key];
	}
	return rest as F;
}

/**
 * A read-by-id's options, with any `id` in their criteria replaced by the id read.
 *
 * `findOneByIdString` spreads the criteria over the id, so `where: { id: <another comment> }` read that other comment
 * under the rule chosen for the first. Criteria that are not one object cannot be kept to the id, and are refused.
 *
 * @throws {BadRequestException} When the criteria are a list, a find operator or not an object.
 */
function criteriaPinnedTo<O extends { where?: unknown }>(id: ID, options: O | undefined): O | undefined {
	const where = options?.where;
	if (where == null) {
		return options;
	}
	if (typeof where !== 'object' || Array.isArray(where) || where instanceof FindOperator) {
		throw new BadRequestException('A comment read by id states its criteria as one object.');
	}
	return 'id' in where ? ({ ...options, where: { ...where, id } } as O) : options;
}

/** A lookup's answer when the row is not there, rather than the base finder's 404. */
function undefinedWhenNotFound(error: unknown): undefined {
	if (error instanceof NotFoundException) {
		return undefined;
	}
	throw error;
}
