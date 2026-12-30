import { createHash } from 'node:crypto';
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventBus } from '@nestjs/cqrs';
import {
	BaseEntityEnum,
	ID,
	IEmployeeNotification,
	IEmployeeNotificationCreateInput,
	IEmployeeNotificationSetting,
	NotificationActionTypeEnum,
	EmployeeNotificationTypeEnum,
	IMarkAllAsReadResponse,
	IPagination,
	PermissionsEnum
} from '@gauzy/contracts';
import {
	Between,
	DataSource,
	DeleteResult,
	FindOptionsWhere,
	In,
	QueryRunner,
	SaveOptions,
	UpdateResult
} from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { chunk } from 'underscore';
import {
	assertEntityReferenceNotForeign,
	assertPlainReferencesNotForeign
} from '../core/crud/plain-reference-ownership.helper';
import { TenantAwareCrudService } from '../core/crud/tenant-aware-crud.service';
import { runOutsideOrganizationBoundary } from '../core/crud/organization-boundary';
import { Employee } from '../core/entities/internal';
import { LegacyFindManyOptions, LegacyFindOneOptions, MultiORMEnum } from '../core/utils';
import { redactDatabaseError } from '../core/errors/database-error';
import {
	lockConnectionSlots,
	releaseLockConnectionSlot,
	takeLockConnectionSlot
} from '../database/lock-connection-slots';
import { RequestContext } from '../core/context/request-context';
import { EmployeeNotificationSettingService } from '../employee-notification-setting/employee-notification-setting.service';
import { timerReminderHoursOf } from '../time-tracking/timer-reminder/timer-reminder.rules';
import { taskDueReminderHoursOf } from '../tasks/due-reminder/task-due-reminder.rules';
import { EmployeeCreateNotificationEvent } from './events/employee-notification.event';
import { EmployeeNotificationCreatedEvent } from './events/employee-notification-created.event';
import { EmployeeNotificationUpdatedEvent } from './events/employee-notification-updated.event';
import { EmployeeNotification } from './employee-notification.entity';
import { TypeOrmEmployeeNotificationRepository } from './repository/type-orm-employee-notification.repository';
import { MikroOrmEmployeeNotificationRepository } from './repository/mikro-orm-employee-notification.repository';
import { generateNotificationTitle } from './employee-notification.helper';
import { BoardInvitationDTO, boardInvitationsOf } from './board-invitation';
import { BoardNotificationDTO, BoardNotificationType, boardNotificationsOf, isSameBoard } from './board-notification';
import {
	findWithReadableText,
	isLimitedToReader,
	selectsText,
	whereWithReadableText,
	withoutAddedId,
	withoutQuoteOfOthers,
	withTextFrom
} from './private-message-text';
import { oauthAppScopesAllowWrites, oauthAppScopesOf } from '../auth/oauth-app-scope';

/**
 * How long an unread notification absorbs an identical one (see `findRedeliveredNotification`).
 *
 * It exists to absorb a redelivered or duplicated `EmployeeCreateNotificationEvent` — the same event
 * handled again moments later — not to merge distinct events about the same entity, so keep it short.
 */
export const EMPLOYEE_NOTIFICATION_REDELIVERY_WINDOW_MS = 60 * 1000;

/** How long a Board notification request waits for another one about the same Board before it files anyway. */
const BOARD_NOTIFICATION_LOCK_WAIT_SECONDS = 5;

@Injectable()
export class EmployeeNotificationService extends TenantAwareCrudService<EmployeeNotification> {
	readonly logger = new Logger(EmployeeNotificationService.name);

	/** The Board notification requests of this process, one after the other (see `inBoardNotificationTurn`). */
	private static boardNotificationQueue: Promise<unknown> = Promise.resolve();

	constructor(
		readonly typeOrmEmployeeNotificationRepository: TypeOrmEmployeeNotificationRepository,
		readonly mikroOrmEmployeeNotificationRepository: MikroOrmEmployeeNotificationRepository,
		private readonly _employeeNotificationSettingService: EmployeeNotificationSettingService,
		private readonly _eventBus: EventBus
	) {
		super(typeOrmEmployeeNotificationRepository, mikroOrmEmployeeNotificationRepository);
	}

	/**
	 * Creates a new notification entry with the provided input, while associating it with the current tenant.
	 *
	 * @param input - The data required to create an notification entry.
	 * @param options.absorbRedelivery - Return an existing identical notification instead of inserting a duplicate
	 * (see `findRedeliveredNotification`). Opt-in for a future at-least-once event transport: no caller sets it
	 * today, so the event handler and `POST /employee-notification` insert one row per call, exactly as before.
	 * @returns The created notification entry.
	 * @throws BadRequestException when the log creation fails.
	 */
	/**
	 * The receiver a read is limited to.
	 *
	 * Notifications are personal: a caller without CHANGE_SELECTED_EMPLOYEE only sees the ones addressed
	 * to their own employee, and one who also has no employee record sees none. Notifications key their
	 * receiver as `receiverEmployeeId`, so the automatic employee filter of TenantAwareCrudService (which
	 * looks for an `employeeId` column) never applied, and every read route listed the whole tenant's
	 * notifications. A CHANGE_SELECTED_EMPLOYEE holder is not limited, but reads the text of a private message
	 * only where they received it (`withoutQuoteOfOthers`).
	 */
	private receiverScope(): FindOptionsWhere<EmployeeNotification> {
		if (RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
			return {};
		}
		// `In([])` matches no row
		return { receiverEmployeeId: this.readerEmployeeId() ?? In([]) };
	}

	/**
	 * The caller's own employee. `RequestContext.currentEmployeeId()` is null for a CHANGE_SELECTED_EMPLOYEE holder.
	 */
	private readerEmployeeId(): ID | undefined {
		return RequestContext.currentEmployeeId() ?? RequestContext.currentUser()?.employeeId ?? undefined;
	}

	/**
	 * Applies {@link receiverScope} to the where of a read, whatever the client asked for.
	 */
	private scopeToReceiver<F extends LegacyFindOneOptions<EmployeeNotification>>(filter?: F): F {
		const scope = this.receiverScope();
		const where = filter?.where;
		// An empty OR list has no clause to carry the receiver: it becomes the receiver alone
		const scoped =
			Array.isArray(where) && where.length > 0
				? where.map((clause) => ({ ...clause, ...scope }))
				: { ...(Array.isArray(where) ? {} : where), ...scope };
		return findWithReadableText({ ...filter, where: scoped } as F, this.readerEmployeeId());
	}

	private withoutQuotesOfOthers(notifications: EmployeeNotification[]): EmployeeNotification[] {
		const readerEmployeeId = this.readerEmployeeId();
		return notifications.map((notification) => withoutQuoteOfOthers(notification, readerEmployeeId));
	}

	/** Whole rows by their ids, a part at a time: a database takes only so many parameters in one statement. */
	private async readWhole(ids: ID[]): Promise<EmployeeNotification[]> {
		const rows: EmployeeNotification[] = [];
		for (const part of chunk(ids, 1000)) {
			const { items } = await super.findAll({ where: { id: In(part) }, withDeleted: true });
			rows.push(...items);
		}
		return rows;
	}

	/** The notifications that were read for `filter`, as the caller may read them. */
	private async readableAnswers(
		notifications: EmployeeNotification[],
		filter: LegacyFindOneOptions<EmployeeNotification> | LegacyFindManyOptions<EmployeeNotification> | undefined
	): Promise<EmployeeNotification[]> {
		if (!selectsText(filter)) {
			return this.withoutQuotesOfOthers(notifications);
		}

		const whole = await this.readWhole(notifications.map(({ id }) => id));
		const answers = withTextFrom(notifications, this.withoutQuotesOfOthers(whole));
		if (this.ormType === MultiORMEnum.MikroORM) {
			return answers;
		}
		return answers.map((answer) => withoutAddedId(answer, filter));
	}

	/** Reads a page, and leaves the text of private messages to others out of it. */
	private async readPage(
		filter: LegacyFindManyOptions<EmployeeNotification> | undefined,
		read: (find: LegacyFindManyOptions<EmployeeNotification>) => Promise<IPagination<EmployeeNotification>>
	): Promise<IPagination<EmployeeNotification>> {
		const find = this.scopeToReceiver(filter);
		const page = await read(find);
		if (isLimitedToReader(find.where, this.readerEmployeeId())) {
			return page;
		}
		return { ...page, items: await this.readableAnswers(page.items, filter) };
	}

	public async findAll(
		filter?: LegacyFindManyOptions<EmployeeNotification>
	): Promise<IPagination<EmployeeNotification>> {
		return await this.readPage(filter, (find) => super.findAll(find));
	}

	public async paginate(
		filter?: LegacyFindManyOptions<EmployeeNotification>
	): Promise<IPagination<EmployeeNotification>> {
		return await this.readPage(filter, (find) => super.paginate(find));
	}

	public async countBy(options?: FindOptionsWhere<EmployeeNotification>): Promise<number> {
		const where = whereWithReadableText({ ...options, ...this.receiverScope() }, this.readerEmployeeId());
		if (Array.isArray(where)) {
			return await super.count({ where });
		}
		return await super.countBy(where);
	}

	public async findOneByIdString(
		id: ID,
		options?: LegacyFindOneOptions<EmployeeNotification>
	): Promise<EmployeeNotification> {
		const find = this.scopeToReceiver(options);
		const notification = await super.findOneByIdString(id, find);
		if (isLimitedToReader(find.where, this.readerEmployeeId())) {
			return notification;
		}
		const [answer] = await this.readableAnswers([notification], options);
		return answer;
	}

	public async softRemove(
		id: ID,
		options?: LegacyFindOneOptions<EmployeeNotification>,
		saveOptions?: SaveOptions
	): Promise<EmployeeNotification> {
		return withoutQuoteOfOthers(await super.softRemove(id, options, saveOptions), this.readerEmployeeId());
	}

	public async softRecover(
		id: ID,
		options?: LegacyFindOneOptions<EmployeeNotification>,
		saveOptions?: SaveOptions
	): Promise<EmployeeNotification> {
		return withoutQuoteOfOthers(await super.softRecover(id, options, saveOptions), this.readerEmployeeId());
	}

	async create(
		input: IEmployeeNotificationCreateInput,
		{ absorbRedelivery = false }: { absorbRedelivery?: boolean } = {}
	): Promise<IEmployeeNotification | undefined> {
		try {
			// Retrieve the current tenant ID from the request context or use the provided tenantId
			const tenantId = RequestContext.currentTenantId() ?? input.tenantId;
			const organizationId = input.organizationId;
			const employeeId = input.receiverEmployeeId;

			// The receiver's settings: created with every kind on when they have none, so the delivery rules find them.
			// Best effort: the notification is saved whether or not they could be read or created (in-app is always on).
			const employeeNotificationSetting = await this.receiverSettingsOf(employeeId, organizationId, tenantId);

			// In-app is always on (Inbox spec FR-10 / T17, owner decision 2026-11-10): the row, and with it the bell item
			// and the Inbox entry, is saved whatever the receiver's per-type switches say. The switches decide only
			// e-mail and push, which the Inbox delivery rules apply (`kindSwitchOf`). An unknown type is still refused.
			if (!this.kindSwitchOf(employeeNotificationSetting ?? {}, input.type)) {
				this.logger.debug(`Notification of type ${input.type} saved in-app only: its receiver switched the kind off.`);
			}

			// Opt-in (no caller sets it today): a redelivered/duplicated EmployeeCreateNotificationEvent must not
			// give the receiver the same notification twice. Only a provable duplicate is absorbed (see
			// findRedeliveredNotification); every other event is inserted, one row per event.
			if (absorbRedelivery) {
				const redelivered = await this.findRedeliveredNotification(input, tenantId, organizationId);
				if (redelivered) {
					return redelivered;
				}
			}

			// Create the notification entry using the provided input along with the tenantId and return the created notification
			const notification = await super.create({ ...input, tenantId });
			this.publishCreated(notification);
			return notification;
		} catch (error) {
			// Redacted: a driver error carries the bound values (titles, a Board's link with its key) in its parameters.
			this.logger.error('Error while creating employee notification:', redactDatabaseError(error));
			throw new BadRequestException('Error while creating notification', error);
		}
	}

	/**
	 * Files a notification that a caller asked for over the API (`POST /employee-notification`, GraphQL
	 * `createEmployeeNotification`). The notification is filed as the caller.
	 *
	 * Every notification the platform raises itself (mentions, task assignments, broadcasts) goes through
	 * `publishNotificationEvent` and {@link create}, never through this route. So this route is the one
	 * place where a body chose the sender and the receiver, and it used to persist both as given. Any member
	 * (VIEWER and CANDIDATE included) could file a Payment / Invitation / Broadcast notification that looked
	 * like it came from any employee, into any colleague's inbox. Now:
	 * - **The sender is the caller's own employee**, read from the credential and never from the body. A
	 *   caller with no employee record is refused, because nothing truthful could be shown as the sender,
	 *   and a sender-less row reads as a notification the platform raised itself.
	 * - **The receiver is the caller's own employee** (the default when the body names none), unless the
	 *   caller holds `CHANGE_SELECTED_EMPLOYEE`. That is the permission the platform uses for acting on
	 *   other employees, and only `SUPER_ADMIN` / `ADMIN` hold it by default. Such a caller may address
	 *   any employee of the notification's organization in their tenant, still under their own name.
	 * - **Only the content columns are taken from the body**: title, message, type, hold, the entity it is
	 *   about, and the organization. A body `id` used to make the write an upsert of an existing
	 *   notification. The relation objects and the read-state flags are not taken either.
	 *
	 * @param input - The notification the caller asked for.
	 * @returns The created notification (saved whatever the receiver's per-type switches say: they decide only
	 *          e-mail and push).
	 * @throws ForbiddenException when the caller has no employee record, or names another receiver
	 * without `CHANGE_SELECTED_EMPLOYEE`, or names a receiver outside the notification's organization.
	 */
	async createForCaller(input: IEmployeeNotificationCreateInput): Promise<IEmployeeNotification | undefined> {
		// RequestContext.currentEmployeeId() is deliberately null for a CHANGE_SELECTED_EMPLOYEE holder,
		// so the caller's own employee is read off the JWT user too (as markAllAsRead does).
		const senderEmployeeId = RequestContext.currentEmployeeId() ?? RequestContext.currentUser()?.employeeId;
		if (!senderEmployeeId) {
			throw new ForbiddenException('Only an employee can send a notification.');
		}

		// The body is bound to an interface, so nothing has checked these two ids' types yet. An array of the
		// caller's own id would stringify to that id and skip the checks below, then reach the insert as given.
		for (const key of ['receiverEmployeeId', 'organizationId'] as const) {
			if (input?.[key] != null && typeof input[key] !== 'string') {
				throw new BadRequestException(`${key} must be a string.`);
			}
		}

		const organizationId = input?.organizationId ?? RequestContext.currentOrganizationId();
		const receiverEmployeeId = input?.receiverEmployeeId ?? senderEmployeeId;

		if (receiverEmployeeId !== senderEmployeeId) {
			if (!RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
				throw new ForbiddenException('You can only send a notification to yourself.');
			}
			const tenantId = RequestContext.currentTenantId();
			if (!(await this.isEmployeeOfOrganization(receiverEmployeeId, organizationId, tenantId))) {
				throw new ForbiddenException('The receiver is not an employee of this organization.');
			}
		}

		await assertEntityReferenceNotForeign(
			this.typeOrmEmployeeNotificationRepository.manager,
			input,
			RequestContext.currentTenantId()
		);

		return await this.create({
			title: input?.title,
			message: input?.message,
			type: input?.type,
			onHoldUntil: input?.onHoldUntil,
			entity: input?.entity,
			entityId: input?.entityId,
			organizationId,
			receiverEmployeeId,
			sentByEmployeeId: senderEmployeeId
		});
	}

	/**
	 * Invites the teammates a member picked to the Board they open from Ever Teams (ever-co/ever-teams#5022): each
	 * active member of the team among them gets an `Invitation` about the team, filed as the caller. The caller must be
	 * an employee and an active member of that team; teammates who are not are left out, and nobody is told twice: a
	 * teammate who still has the same invitation unread in their Inbox is not given another one (see
	 * {@link pendingBoardInvitationReceiversOf}), so opening Boards with the same teammates again and again, or retrying
	 * a request that failed half-way, leaves each of them one entry.
	 *
	 * @returns How many teammates were invited (those whose earlier invitation is still unread included).
	 * @throws ForbiddenException when the caller has no employee record or is no active member of the team.
	 */
	async inviteToBoard(input: BoardInvitationDTO): Promise<{ invited: number }> {
		const user = RequestContext.currentUser();
		const employeeId = RequestContext.currentEmployeeId() ?? user?.employeeId;
		const tenantId = RequestContext.currentTenantId();
		if (!employeeId || !tenantId) {
			throw new ForbiddenException('Only an employee can invite teammates to a Board.');
		}
		const name = [user?.firstName, user?.lastName].filter((part) => part && part.trim()).join(' ') || user?.name || user?.email || '';
		const invitations = await boardInvitationsOf(this.typeOrmRepository.manager.connection, input, { employeeId, name, tenantId });
		const pending = await this.pendingBoardInvitationReceiversOf(invitations);
		for (const invitation of invitations) {
			if (pending.has(String(invitation.receiverEmployeeId))) {
				continue;
			}
			await this.create(invitation);
		}
		return { invited: invitations.length };
	}

	/**
	 * The receivers of these Board invitations (all about one team, from one sender) who still have the same invitation
	 * unread and not archived: same type, team, sender and title. Best effort: when the check fails, every invitation is
	 * filed, as before it existed.
	 */
	private async pendingBoardInvitationReceiversOf(invitations: IEmployeeNotificationCreateInput[]): Promise<Set<string>> {
		const [first] = invitations;
		if (!first) {
			return new Set();
		}
		try {
			const unread = await this.find({
				where: {
					type: first.type,
					entity: first.entity,
					entityId: first.entityId,
					sentByEmployeeId: first.sentByEmployeeId,
					receiverEmployeeId: In(invitations.map((invitation) => invitation.receiverEmployeeId)),
					tenantId: first.tenantId,
					organizationId: first.organizationId,
					isRead: false,
					isArchived: false
				}
			});
			// The title is compared here: an invitation to join the same team from the same sender is another notification
			return new Set(
				unread
					.filter((notification) => notification.title === first.title)
					.map((notification) => String(notification.receiverEmployeeId))
			);
		} catch (error) {
			// Redacted: a driver error carries the bound values (ids, the notification title) in its text.
			this.logger.warn('Board invitation check failed, filing every invitation:', redactDatabaseError(error));
			return new Set();
		}
	}

	/**
	 * Tells the colleagues a member picked about a Board, from the Boards app (ever-co/ever-teams#5022): a `BoardShare`
	 * when the member shares it with them, a `BoardMention` when the member mentions them in it. Each employee named
	 * who works in the organization gets one, filed as the caller (see {@link boardNotificationsOf}); nobody is told
	 * twice: a colleague who still has the same notification unread, about the same Board at the same link, is not
	 * given another one, so a mention made again and again, or a request retried, leaves one entry.
	 *
	 * The Boards app sends nothing but the caller's sign-in: the tenant is the one of the sign-in, and the organization
	 * the one the body names, else the caller's last one, else the one of their employee. The link is kept as sent and
	 * never logged: its `#` part may hold the Board's encryption key.
	 *
	 * @returns How many colleagues were told (those whose earlier notification is still unread included).
	 * @throws ForbiddenException when no user is signed in, the sign-in is a third-party app's that may not write, or
	 * the caller works in no organization the request may use.
	 */
	async notifyAboutBoard(type: BoardNotificationType, input: BoardNotificationDTO): Promise<{ notified: number }> {
		const user = RequestContext.currentUser();
		const tenantId = RequestContext.currentTenantId();
		if (!user?.id || !tenantId) {
			throw new ForbiddenException('Only an employee can tell their colleagues about a Board.');
		}
		// The route takes no tenant header, so TenantPermissionGuard, which refuses a third-party app's token without a
		// write scope on every write, is not on it: the same rule is applied here.
		const scopes = oauthAppScopesOf(user);
		if (scopes !== null && !oauthAppScopesAllowWrites(scopes)) {
			throw new ForbiddenException('This app may not send notifications.');
		}
		const name = [user.firstName, user.lastName].filter((part) => part && part.trim()).join(' ') || user.name || user.email || '';
		const notifications = await boardNotificationsOf(this.typeOrmRepository.manager.connection, type, input, {
			userId: user.id,
			tenantId,
			name,
			lastOrganizationId: RequestContext.currentOrganizationId(),
			employeeId: RequestContext.currentEmployeeId() ?? user.employeeId
		});
		if (notifications.length === 0) {
			return { notified: 0 };
		}
		// One request at a time per sender, kind and Board, so that two overlapping identical requests (a retry) cannot
		// both find no unread notification and both file one. `boardNotificationsOf` checked that the caller works in
		// the organization it picked and kept only colleagues who work there: the unread check and the inserts are about
		// that organization, which need not be the one of the caller's token, so its boundary is lifted for them.
		await this.inBoardNotificationTurn(notifications[0], () =>
			runOutsideOrganizationBoundary(async () => {
				const pending = await this.pendingBoardNotificationReceiversOf(notifications);
				for (const notification of notifications) {
					if (pending.has(String(notification.receiverEmployeeId))) {
						continue;
					}
					await this.create(notification);
				}
			})
		);
		return { notified: notifications.length };
	}

	/**
	 * Runs `work` alone among the Board notification requests of the same sender, kind and Board at the same link:
	 *
	 * - in this process, the Board notification requests run one after the other, whatever their Board;
	 * - PostgreSQL: a transaction-scoped advisory lock, which the other API processes wait for too, held on a
	 *   connection of its own while `work` runs on the service's own;
	 * - MySQL: a named lock (`GET_LOCK`) on a connection of its own, released after `work`;
	 * - SQLite, or a pool of a single connection (which `work` needs): the process's own order only.
	 *
	 * The lock's connection comes from the pool `work` draws on, so it takes a slot of the budget every lock holder of
	 * the process shares (`database/lock-connection-slots.ts`, as tenant onboarding does): `work` always finds the rest
	 * of the pool, and the request waits for a slot holding no connection meanwhile.
	 *
	 * The lock is named after a digest, never the link itself (its `#` part may hold the Board's encryption key). Best
	 * effort: when the lock cannot be had within {@link BOARD_NOTIFICATION_LOCK_WAIT_SECONDS} or the database refuses
	 * it, `work` runs anyway, as a request did before the lock: a colleague may then be told twice, which is better
	 * than not at all.
	 */
	private async inBoardNotificationTurn(
		first: IEmployeeNotificationCreateInput,
		work: () => Promise<void>
	): Promise<void> {
		const board = first.metadata?.board;
		const reference = board?.roomId ? `room:${board.roomId}` : `snapshot:${board?.snapshotId ?? ''}`;
		const digest = createHash('sha256')
			.update([first.tenantId, first.type, first.sentByEmployeeId, reference, board?.link ?? ''].join('\u0000'))
			.digest('hex')
			.slice(0, 32);
		const lockName = `board-notification:${digest}`;

		const run = EmployeeNotificationService.boardNotificationQueue.then(() =>
			this.withBoardNotificationLock(lockName, work)
		);
		EmployeeNotificationService.boardNotificationQueue = run.catch(() => undefined);
		await run;
	}

	/** `work` under a lock-connection slot and the database lock `lockName`, where the database has one. */
	private async withBoardNotificationLock(lockName: string, work: () => Promise<void>): Promise<void> {
		const dataSource = this.typeOrmRepository.manager.connection;
		const type = dataSource?.options?.type;
		const slots = lockConnectionSlots(dataSource?.options as { poolSize?: number; extra?: { max?: number } });
		if ((type !== 'postgres' && type !== 'mysql') || slots < 1) {
			return await work();
		}
		await takeLockConnectionSlot(slots);
		try {
			await this.inBoardNotificationLock(dataSource, type, lockName, work);
		} finally {
			releaseLockConnectionSlot();
		}
	}

	/** `work` while holding the database lock `lockName`, on a connection of its own (see `inBoardNotificationTurn`). */
	private async inBoardNotificationLock(
		dataSource: DataSource,
		type: 'postgres' | 'mysql',
		lockName: string,
		work: () => Promise<void>
	): Promise<void> {
		let runner: QueryRunner | undefined;
		let locked = false;
		try {
			runner = dataSource.createQueryRunner();
			await runner.connect();
			if (type === 'postgres') {
				await runner.startTransaction();
				await runner.query(`SET LOCAL lock_timeout = '${BOARD_NOTIFICATION_LOCK_WAIT_SECONDS}s'`);
				await runner.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockName]);
				locked = true;
			} else {
				const [row] = await runner.query(
					`SELECT GET_LOCK(?, ${BOARD_NOTIFICATION_LOCK_WAIT_SECONDS}) AS \`acquired\``,
					[`gauzy:${lockName}`]
				);
				locked = Number(row?.acquired) === 1;
			}
		} catch (error) {
			this.logger.warn(`Board notification lock not taken, filing without it: ${(error as Error)?.message}`);
		}
		try {
			await work();
		} finally {
			await this.releaseBoardNotificationLock(runner, type, lockName, locked);
		}
	}

	/** Gives the lock of `withBoardNotificationLock` back and its connection to the pool. Never throws. */
	private async releaseBoardNotificationLock(
		runner: QueryRunner | undefined,
		type: string,
		lockName: string,
		locked: boolean
	): Promise<void> {
		if (!runner) {
			return;
		}
		try {
			if (type === 'postgres') {
				// The advisory lock is the transaction's: it ends with it. A failed statement left nothing to keep.
				if (locked) {
					await runner.commitTransaction();
				} else if (runner.isTransactionActive) {
					await runner.rollbackTransaction();
				}
			} else if (locked) {
				await runner.query('SELECT RELEASE_LOCK(?)', [`gauzy:${lockName}`]);
			}
		} catch (error) {
			this.logger.warn(`Board notification lock not released cleanly: ${(error as Error)?.message}`);
		} finally {
			try {
				await runner.release();
			} catch {
				// The pool takes a broken connection back by itself
			}
		}
	}

	/**
	 * The receivers of these Board notifications (all of one kind, about one Board, from one sender) who still have one
	 * about the same Board at the same link unread and not archived. Best effort: when the check fails, every
	 * notification is filed, as for the Board invitations.
	 */
	private async pendingBoardNotificationReceiversOf(notifications: IEmployeeNotificationCreateInput[]): Promise<Set<string>> {
		const [first] = notifications;
		const board = first?.metadata?.board;
		if (!first || !board) {
			return new Set();
		}
		try {
			const unread = await this.find({
				where: {
					type: first.type,
					sentByEmployeeId: first.sentByEmployeeId,
					receiverEmployeeId: In(notifications.map((notification) => notification.receiverEmployeeId)),
					tenantId: first.tenantId,
					organizationId: first.organizationId,
					isRead: false,
					isArchived: false
				}
			});
			return new Set(
				unread
					.filter((notification) => isSameBoard(notification.metadata?.board, board))
					.map((notification) => String(notification.receiverEmployeeId))
			);
		} catch (error) {
			// Redacted: a driver error carries the bound values in its text and parameters.
			this.logger.warn('Board notification check failed, filing every notification:', redactDatabaseError(error));
			return new Set();
		}
	}

	/**
	 * Whether an employee belongs to the given organization of the given tenant.
	 *
	 * The lookup goes through TypeORM for both ORMs, as the platform's other ownership checks do (both ORMs
	 * are initialised on the same database, and this only reads).
	 */
	protected async isEmployeeOfOrganization(employeeId: ID, organizationId: ID, tenantId: ID): Promise<boolean> {
		if (!employeeId || !organizationId || !tenantId) {
			return false;
		}
		const count = await this.typeOrmRepository.manager.count(Employee, {
			where: { id: employeeId, organizationId, tenantId }
		});
		return count > 0;
	}

	private async isPrivateMessageNotice(id: ID): Promise<boolean> {
		return (await super.countBy({ id, entity: BaseEntityEnum.ChatMessage })) > 0;
	}

	/**
	 * Edits a notification without re-addressing it.
	 *
	 * A notification's sender and receiver are fixed when it is filed: `IEmployeeNotificationUpdateInput` and
	 * the GraphQL `UpdateEmployeeNotificationInput` both leave them out. The inherited REST
	 * `PUT /employee-notification/:id` wrote whatever its body named, though. So the receiver of a
	 * notification could re-point it at a colleague and name any sender, which is a forged notification
	 * by a second route. Both columns and both relations are dropped from every patch. The rest of the
	 * edit (read state, hold, archive) behaves as before.
	 *
	 * The notice of a private message also stays about that message: filed under another record, its quote would be
	 * open to everybody who reads the notifications of others.
	 */
	public async update(
		id: string | FindOptionsWhere<EmployeeNotification>,
		partialEntity: QueryDeepPartialEntity<EmployeeNotification>
	): Promise<EmployeeNotification | UpdateResult> {
		if (!partialEntity || typeof partialEntity !== 'object' || Array.isArray(partialEntity)) {
			return await super.update(id, partialEntity);
		}

		const {
			sentByEmployeeId: _sentByEmployeeId,
			sentByEmployee: _sentByEmployee,
			receiverEmployeeId: _receiverEmployeeId,
			receiverEmployee: _receiverEmployee,
			...patch
		} = partialEntity as Record<string, unknown>;
		void _sentByEmployeeId;
		void _sentByEmployee;
		void _receiverEmployeeId;
		void _receiverEmployee;

		if (typeof id === 'string') {
			const namesRecord = patch.entity !== undefined;
			if (namesRecord && (await this.isPrivateMessageNotice(id))) {
				delete patch.entity;
				delete patch.entityId;
			}
			const { manager } = this.typeOrmEmployeeNotificationRepository;
			const tenantId = RequestContext.currentTenantId();
			await assertEntityReferenceNotForeign(manager, patch, tenantId, () => this.findOneByIdString(id));
			await assertPlainReferencesNotForeign(manager, patch, { commentId: 'comment' }, tenantId);
		}

		const result = await super.update(id, patch as QueryDeepPartialEntity<EmployeeNotification>);
		await this.publishStateChange(id, patch);
		return result;
	}

	/**
	 * Tells the in-process listeners (the Inbox, the real-time channel) that a notification row exists. Never
	 * fails the write.
	 */
	private publishCreated(notification: IEmployeeNotification | undefined): void {
		if (!notification?.id) {
			return;
		}
		try {
			this._eventBus.publish(new EmployeeNotificationCreatedEvent(notification));
		} catch (error) {
			this.logger.warn(`The created event of notification ${notification.id} was not published: ${(error as Error)?.message}`);
		}
	}

	/**
	 * Tells the listeners that the read / archive state of one notification changed (an edit by id). A change
	 * stated by criteria rather than an id names no notification and is not announced. The event names the
	 * notification's receiver (read from the row: an administrator may edit a colleague's notification), never
	 * the caller. Never fails the write.
	 */
	private async publishStateChange(id: string | FindOptionsWhere<EmployeeNotification>, patch: Record<string, unknown>): Promise<void> {
		const isRead = typeof patch['isRead'] === 'boolean' ? (patch['isRead'] as boolean) : undefined;
		const isArchived = typeof patch['isArchived'] === 'boolean' ? (patch['isArchived'] as boolean) : undefined;
		if (isRead === undefined && isArchived === undefined) {
			return;
		}
		const notificationId = typeof id === 'string' ? id : (id as { id?: ID })?.id;
		if (!notificationId || typeof notificationId !== 'string') {
			return;
		}
		const tenantId = RequestContext.currentTenantId();
		if (!tenantId) {
			return;
		}
		try {
			const row = await this.findOneByIdString(notificationId).catch(() => null);
			if (!row) {
				return;
			}
			this._eventBus.publish(
				new EmployeeNotificationUpdatedEvent({
					tenantId,
					receiverEmployeeId: row.receiverEmployeeId ?? null,
					ids: [notificationId],
					...(isRead !== undefined ? { isRead } : {}),
					...(isArchived !== undefined ? { isArchived } : {})
				})
			);
		} catch (error) {
			this.logger.warn(`The state change of notification ${notificationId} was not published: ${(error as Error)?.message}`);
		}
	}

	/**
	 * Removes a notification. It must be the caller's own, unless they hold `CHANGE_SELECTED_EMPLOYEE`.
	 *
	 * The edit, withdraw and restore writes read the row through the receiver-scoped
	 * {@link findOneByIdString} before they write. The inherited delete does not read first, so any member
	 * could remove a colleague's notification by its id. The same receiver scope the reads use now joins the
	 * delete's criteria. A caller with no employee record and without the permission removes nothing.
	 */
	public async delete(
		criteria: string | FindOptionsWhere<EmployeeNotification>,
		options?: LegacyFindOneOptions<EmployeeNotification>
	): Promise<DeleteResult> {
		if (RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
			return await super.delete(criteria, options);
		}

		const receiverEmployeeId = RequestContext.currentEmployeeId() ?? RequestContext.currentUser()?.employeeId;
		if (!receiverEmployeeId) {
			return { affected: 0, raw: [] };
		}

		const where = options?.where && !Array.isArray(options.where) ? options.where : {};
		return await super.delete(criteria, {
			...options,
			where: { ...where, receiverEmployeeId } as FindOptionsWhere<EmployeeNotification>
		});
	}

	/**
	 * Marks all unread and un-archived notifications for the current employee as read.
	 *
	 * @throws {BadRequestException} If an error occurs while updating notifications.
	 * @returns {Promise<{ success: boolean; count: number }>} A promise that resolves to an object indicating the success status and the count of notifications updated.
	 */
	async markAllAsRead(): Promise<IMarkAllAsReadResponse> {
		try {
			// The receiver is the caller's OWN employee record. RequestContext.currentEmployeeId() is
			// deliberately null for CHANGE_SELECTED_EMPLOYEE holders, so read the identity off the JWT
			// user too. A null receiver used to be dropped from the (raw, non-tenant-scoped) UPDATE
			// criteria, i.e. an admin's "mark all read" marked EVERY tenant's notifications read.
			const receiverEmployeeId = RequestContext.currentEmployeeId() ?? RequestContext.currentUser()?.employeeId;
			if (!receiverEmployeeId) {
				return { success: true, count: 0 };
			}
			const tenantId = RequestContext.currentTenantId();
			if (!tenantId) {
				// The raw UPDATE below is not tenant-scoped by itself; never run it without a tenant.
				return { success: true, count: 0 };
			}
			const criteria = { isRead: false, isArchived: false, receiverEmployeeId, tenantId };

			// Nothing unread is a successful no-op, not an error (TenantAwareCrudService.update() first
			// looks the criteria up and raises NotFound when no row matches). Any OTHER lookup failure
			// is a real error and must not be reported as a successful no-op.
			const { success, record: unread, error: lookupError } = await this.findOneOrFailByWhereOptions(criteria);
			if (!success && !(lookupError instanceof NotFoundException)) {
				throw lookupError;
			}
			if (!unread) {
				return { success: true, count: 0 };
			}

			// Update all unread and un-archived notifications for the current employee
			// Assume super.update returns an object with an "affected" property that represents the number of records updated.
			const updateResult = (await super.update(criteria, { isRead: true, readAt: new Date() })) as UpdateResult;

			// Extract the count of notifications that were updated.
			const count = updateResult?.affected || 0;

			// The listeners mirror the bulk read (the Inbox items filed for these notifications). Never fails the write.
			if (count > 0) {
				try {
					this._eventBus.publish(
						new EmployeeNotificationUpdatedEvent({ tenantId, receiverEmployeeId, ids: 'all', isRead: true })
					);
				} catch (error) {
					this.logger.warn(`The mark-all-read of employee ${receiverEmployeeId} was not published: ${(error as Error)?.message}`);
				}
			}

			return { success: true, count };
		} catch (error) {
			throw new BadRequestException('Error while updating notifications', error);
		}
	}

	/**
	 * Publishes a employee notification event to create a new notification.
	 *
	 * @param input - The input data required to create the notification.
	 * @param actionType - The type of action that triggered the notification.
	 * @param entityName - The name of the entity related to the notification.
	 * @param employeeName - The name of the employee related to the notification.
	 */
	publishNotificationEvent(
		input: IEmployeeNotificationCreateInput,
		actionType: NotificationActionTypeEnum,
		entityName: string,
		employeeName: string
	): void {
		// Emit the event to create the notification
		this._eventBus.publish(
			new EmployeeCreateNotificationEvent({
				...input,
				title: generateNotificationTitle(actionType, input.entity, entityName, employeeName)
			})
		);
	}

	/**
	 * Finds the notification that `input` is a redelivery of, if there is one.
	 *
	 * A redelivered event is identical to the original, so a match requires the same receiver, source
	 * entity, type, sender, title and message in the same tenant and organization, on a row that is still
	 * unread, not archived and created within {@link EMPLOYEE_NOTIFICATION_REDELIVERY_WINDOW_MS}. Once the
	 * receiver has read or archived it, or the window has passed, the same event is a new notification
	 * (e.g. an employee unassigned and later re-assigned to the same task must be told again).
	 *
	 * Returns `null` ("insert as usual") whenever a duplicate cannot be proven:
	 * - a key is missing. TypeORM drops `undefined` where-keys rather than matching NULL, so a missing
	 *   key would WIDEN the lookup: `MentionService` publishes without `receiverEmployeeId`, and an
	 *   unguarded lookup turned every mention on a task after the first into a no-op;
	 * - the lookup itself fails. Deduplication is best effort and must never cost a notification.
	 *
	 * This is not a concurrency guard: two deliveries racing each other can both miss and both insert.
	 * It covers sequential redelivery only.
	 *
	 * @param input - The notification about to be created.
	 * @param tenantId - The tenant the notification is created in.
	 * @param organizationId - The organization the notification is created in.
	 * @returns The existing notification, or `null` when a new row must be inserted.
	 */
	private async findRedeliveredNotification(
		input: IEmployeeNotificationCreateInput,
		tenantId: ID,
		organizationId: ID
	): Promise<IEmployeeNotification | null> {
		const { receiverEmployeeId, entity, entityId, type } = input;
		if (!receiverEmployeeId || !entity || !entityId || !type || !tenantId || !organizationId) {
			return null;
		}

		const now = Date.now();
		try {
			const candidates = await this.find({
				where: {
					receiverEmployeeId,
					entity,
					entityId,
					type,
					tenantId,
					organizationId,
					isRead: false,
					isArchived: false,
					// Bounded on both sides: under TypeORM `createdAt` is the database's column default (on
					// PostgreSQL a timestamp without time zone) while the bounds come from this process's clock.
					// A clock or time-zone skew between the two can then only make the window miss — insert as
					// usual — instead of stretching it over hours of legitimate notifications.
					createdAt: Between(
						new Date(now - EMPLOYEE_NOTIFICATION_REDELIVERY_WINDOW_MS),
						new Date(now + EMPLOYEE_NOTIFICATION_REDELIVERY_WINDOW_MS)
					)
				}
			});

			// Sender, title and message are compared here rather than in the where clause: they are often
			// absent, and whether a null where-value matches IS NULL, is ignored or throws depends on the
			// connection's `invalidWhereValuesBehavior` — an ignored key would widen the match again.
			const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);
			return (
				candidates.find(
					(candidate) =>
						same(candidate.sentByEmployeeId, input.sentByEmployeeId) &&
						same(candidate.title, input.title) &&
						same(candidate.message, input.message)
				) ?? null
			);
		} catch (error) {
			// Redacted: a driver error carries the bound values (ids, the notification title) in its text.
			this.logger.warn('Notification redelivery check failed, inserting as usual:', redactDatabaseError(error));
			return null;
		}
	}

	/**
	 * The RECEIVER's notification settings, whoever sends (the plain reads and writes of the setting service are
	 * limited to the caller's own employee, so an employee or manager sender used to be checked against their own
	 * row, and a missing row was created for them, not the receiver). A receiver without settings gets them, every kind
	 * on; two notifications arriving together for such a receiver both miss the read, and the one whose insert loses
	 * the race reads the winner's row instead. Settings that cannot be read or created are logged and answered as
	 * none: they are not what decides whether a notification is saved.
	 */
	private async receiverSettingsOf(employeeId: ID, organizationId: ID, tenantId: ID): Promise<IEmployeeNotificationSetting | undefined> {
		const find = () => this._employeeNotificationSettingService.findByEmployee({ employeeId, organizationId, tenantId });
		try {
			return await find();
		} catch (error) {
			if (!(error instanceof NotFoundException)) {
				this.logger.warn(`The notification settings of employee ${employeeId} were not read: ${(error as Error)?.message}`);
				return undefined;
			}
		}
		try {
			return await this._employeeNotificationSettingService.createForEmployee({
				assignment: true,
				comment: true,
				invitation: true,
				mention: true,
				message: true,
				payment: true,
				preferences: { email: true, inApp: true },
				employeeId,
				organizationId,
				tenantId
			});
		} catch (createError) {
			// Another notification created them meanwhile (the one-row-per-employee constraint refused this insert).
			try {
				return await find();
			} catch (error) {
				this.logger.warn(
					`The notification settings of employee ${employeeId} were not created: ${(createError as Error)?.message}; nor read: ${(error as Error)?.message}`
				);
				return undefined;
			}
		}
	}

	/**
	 * The receiver's per-type switch for a notification type: true when it is on. It no longer decides whether the
	 * notification is saved (in-app is always on); the Inbox delivery rules apply the same switch to e-mail and push.
	 *
	 * @param employeeNotificationSetting - The receiver's notification settings.
	 * @param type - The type of notification.
	 * @returns {boolean} Whether the receiver takes this kind by e-mail and push.
	 * @throws Error for a type it does not know, so a new kind must add its case.
	 */
	private kindSwitchOf(
		employeeNotificationSetting: IEmployeeNotificationSetting,
		type: EmployeeNotificationTypeEnum
	): boolean {
		switch (type) {
			case EmployeeNotificationTypeEnum.PAYMENT:
				return employeeNotificationSetting.payment ?? true;
			case EmployeeNotificationTypeEnum.ASSIGNMENT:
				return employeeNotificationSetting.assignment ?? true;
			case EmployeeNotificationTypeEnum.INVITATION:
				return employeeNotificationSetting.invitation ?? true;
			case EmployeeNotificationTypeEnum.MENTION:
				return employeeNotificationSetting.mention ?? true;
			case EmployeeNotificationTypeEnum.COMMENT:
				return employeeNotificationSetting.comment ?? true;
			case EmployeeNotificationTypeEnum.MESSAGE:
				return employeeNotificationSetting.message ?? true;
			case EmployeeNotificationTypeEnum.BROADCAST:
				return true; // Broadcasts are always allowed
			// A request waiting for an admin's decision, which no notification setting turns off
			case EmployeeNotificationTypeEnum.RATE_CHANGE_REQUEST:
				return true;
			// A followed record changed: switched off through the `preferences` JSON (no column of its own).
			case EmployeeNotificationTypeEnum.TASK_UPDATE: {
				const preferences = employeeNotificationSetting.preferences;
				const taskUpdate =
					preferences && typeof preferences === 'object' && !Array.isArray(preferences)
						? (preferences as Record<string, unknown>)['taskUpdate']
						: undefined;
				return taskUpdate !== false;
			}
			// A timer left running: switched off through the `preferences` JSON too (`timerReminderHours` null or 0).
			case EmployeeNotificationTypeEnum.TIMER_REMINDER:
				return timerReminderHoursOf(employeeNotificationSetting.preferences) !== null;
			// A client's answer to an estimate, for whoever handles invoices: no switch of its own, as for a rate
			// change request; its email follows the per-kind email mode (`preferences.emailByType.Invoice`)
			case EmployeeNotificationTypeEnum.INVOICE:
				return true;
			// A meeting the employee hosts or is invited to: no switch of its own, as for an invoice; its email and push follow
			// the per-kind modes (`preferences.emailByType.Meeting`, `pushByType.Meeting`), and its reminder before the start
			// follows `preferences.meetingReminderMinutes`
			case EmployeeNotificationTypeEnum.MEETING:
				return true;
			// A task due soon: switched off through the `preferences` JSON (`taskDueReminderHours` null or 0).
			case EmployeeNotificationTypeEnum.TASK_DUE_REMINDER:
				return taskDueReminderHoursOf(employeeNotificationSetting.preferences) !== null;
			// A Board shared with the employee, or a mention of them in one: no switch of their own, as for a meeting; their
			// email and push follow the per-kind modes (`preferences.emailByType.BoardShare`, `pushByType.BoardMention`, …)
			case EmployeeNotificationTypeEnum.BOARD_SHARE:
			case EmployeeNotificationTypeEnum.BOARD_MENTION:
				return true;
			default:
				throw new Error(`Unsupported notification type: ${type}`);
		}
	}
}
