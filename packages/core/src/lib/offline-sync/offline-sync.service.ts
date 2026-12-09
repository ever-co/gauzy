import { createHash } from 'node:crypto';
import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { FindOptionsWhere, In, LessThan, UpdateResult } from 'typeorm';
import {
	ID,
	IIdempotencyClaim,
	IIdempotencyCompletion,
	IIdempotencyKey,
	IOfflineException,
	IOfflineExceptionFindInput,
	IOfflineExceptionResolveInput,
	IOfflineOperationConflict,
	IOfflineOperationContext,
	IOfflineOperationDecision,
	IOfflineOperationInput,
	IOfflineOperationKind,
	IOfflineOperationRefusal,
	IOfflineOperationResult,
	IOfflineSyncBatchInput,
	IOfflineSyncBatchResult,
	IPagination,
	IdempotencyOutcome,
	IdempotencyStatus,
	OFFLINE_EXCEPTIONS_MAX_PAGE_SIZE,
	OFFLINE_EXCEPTIONS_PAGE_SIZE,
	OFFLINE_EXCEPTION_CODE_MAX_LENGTH,
	OfflineExceptionStatus,
	OfflineOperationOutcome
} from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { ApiErrorCode, DEFAULT_CODE_BY_STATUS } from '../core/errors/api-error-codes';
import { ApiException } from '../core/errors/api-exception';
import { LegacyFindManyOptions } from '../core/utils';
import { IdempotencyKey } from '../idempotency/idempotency-key.entity';
import { MAX_RETENTION_SECONDS, stableStringify } from '../idempotency/idempotency.policy';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { OfflineException } from './offline-exception.entity';
import { OfflineExceptionService } from './offline-exception.service';
import { OfflineOperation } from './offline-operation.entity';
import { OfflineOperationService } from './offline-operation.service';
import { OfflineOperationKindRegistry } from './offline-operation-kinds.registry';

/**
 * A replay is answered from its retry key for the longest window the kernel keeps one; after that the operation
 * log answers it, so an operation is never applied twice whatever the time between two uploads.
 */
const REPLAY_RETENTION_MS = MAX_RETENTION_SECONDS * 1000;

/** The retry key of an operation is scoped by its kind, so `offline:<kind>` fits the 64 characters of a scope. */
const OPERATION_SCOPE_PREFIX = 'offline:';

const RESOLVE_SCOPE = 'offline-exception.resolve';
const RESOURCE_TYPE = 'offline_operation';

/** How often a resolution records its choice again after the choice it lost to was forgotten. */
const CHOICE_RESERVATION_ATTEMPTS = 3;

/** Who an upload or a resolution acts for. */
interface IOfflineSyncScope {
	tenantId: ID;
	organizationId: ID;
	userId: ID;
}

function holdsEvery(permissions: readonly string[]): boolean {
	const granted: readonly string[] = RequestContext.currentPermissions();
	return permissions.every((permission) => granted.includes(permission));
}

/**
 * An owner id in lower case. A uuid may be sent in either case, and SQLite compares the stored id byte for byte, so
 * the id is stored and compared in one case.
 */
function canonicalOwnerId(ownerId: ID): ID {
	return String(ownerId).toLowerCase();
}

/** What makes two operations sent under one client operation id the same operation. */
function operationHash(operation: Pick<IOfflineOperationInput, 'kind' | 'ownerId' | 'payload'>): string {
	const ownerId = canonicalOwnerId(operation.ownerId);
	const identity = stableStringify([operation.kind, ownerId, operation.payload ?? {}]);
	return createHash('sha256').update(identity).digest('hex');
}

/**
 * The retry key of an operation. Keys are compared without letter case or trailing spaces on MySQL, so the client
 * operation id is keyed by its hex digest: two ids that differ only there get two keys.
 */
function retryKeyOf(clientOperationId: string): string {
	return createHash('sha256').update(clientOperationId).digest('hex');
}

/**
 * The earliest lease a takeover of this key can stamp. A takeover comes the stale window after the lease it takes
 * over; half that window keeps the attempt's own lease below it on a store that keeps whole seconds.
 */
function leaseTakenOverFrom(key: IIdempotencyKey): Date {
	const stampedAt = new Date(key.lockedAt ?? Date.now()).getTime();
	return new Date(stampedAt + IdempotencyService.DEFAULT_STALE_LOCK_MS / 2);
}

/** The key's row while it still carries the lease this attempt holds, in one of the statuses given. */
function heldLeaseOf(key: IIdempotencyKey, statuses: IdempotencyStatus[]): FindOptionsWhere<IdempotencyKey> {
	return { id: key.id, status: In(statuses), lockedAt: LessThan(leaseTakenOverFrom(key)) };
}

function wroteAny(written: UpdateResult | IdempotencyKey): boolean {
	return (written as UpdateResult).affected !== 0;
}

function resolveHash(exceptionId: ID): string {
	return createHash('sha256').update(`${RESOLVE_SCOPE}:${exceptionId}`).digest('hex');
}

/** The operations of one owner apply in the order the device queued them; `sort` keeps ties in sent order. */
function inSequence(operations: IOfflineOperationInput[]): IOfflineOperationInput[] {
	return [...operations].sort((left, right) => left.sequence - right.sequence);
}

/** A place in a queue: the owner on the device that queued the operation, and the operation's position there. */
interface IQueuePlace {
	queue: string;
	sequence: number;
}

/** The earliest place of a queue an upload left unsettled, and how long the operations from it wait. */
interface IQueueHold {
	sequence: number;
	retryAfterMs: number;
}

function queueOf(ownerType: string, ownerId: ID, deviceId: string): string {
	return `${ownerType}:${canonicalOwnerId(ownerId)}:${deviceId}`;
}

/** Where an operation of an upload stands before its stored row, if any, is read. */
function placeInUpload(kind: IOfflineOperationKind, operation: IOfflineOperationInput, deviceId: string): IQueuePlace {
	return { queue: queueOf(kind.ownerType, operation.ownerId, deviceId), sequence: operation.sequence };
}

/** A resend keeps the place its operation was stored in, whatever device or sequence it names. */
function storedPlaceOf(operation: OfflineOperation): IQueuePlace {
	return {
		queue: queueOf(operation.ownerType, operation.ownerId, operation.deviceId),
		sequence: operation.sequence
	};
}

/** Whether the stored row is this operation of the caller's organization, with the same content. */
function isStoredAs(
	stored: OfflineOperation | null,
	operation: IOfflineOperationInput,
	scope: IOfflineSyncScope
): stored is OfflineOperation {
	if (!stored) {
		return false;
	}
	const isOfThisOrganization = stored.organizationId === scope.organizationId;
	return isOfThisOrganization && operationHash(stored) === operationHash(operation);
}

function isHeldAt(hold: IQueueHold | undefined, place: IQueuePlace): hold is IQueueHold {
	if (!hold) {
		return false;
	}
	return place.sequence >= hold.sequence;
}

function holdFrom(holds: Map<string, IQueueHold>, place: IQueuePlace, retryAfterMs: number): void {
	const current = holds.get(place.queue);
	const isEarliest = !current || place.sequence < current.sequence;
	if (isEarliest) {
		holds.set(place.queue, { sequence: place.sequence, retryAfterMs });
	}
}

/** The route's DTO checks the capture time; a caller of the service may hand over one no moment can be read from. */
function isMoment(value: Date | string): boolean {
	const moment = new Date(value);
	return Number.isFinite(moment.getTime());
}

function answerTo(
	operation: Pick<IOfflineOperationInput, 'clientOperationId' | 'kind'>,
	outcome: OfflineOperationOutcome,
	details: Partial<IOfflineOperationResult> = {}
): IOfflineOperationResult {
	return { clientOperationId: operation.clientOperationId, kind: operation.kind, outcome, ...details };
}

function refusalOf(
	operation: Pick<IOfflineOperationInput, 'clientOperationId' | 'kind'>,
	code: string,
	message: string
): IOfflineOperationResult {
	return answerTo(operation, OfflineOperationOutcome.REFUSED, { error: { code, message } });
}

function retryOf(operation: IOfflineOperationInput, retryAfterMs: number): IOfflineOperationResult {
	return answerTo(operation, OfflineOperationOutcome.RETRY, { retryAfterMs });
}

const PERMISSION_DENIED_MESSAGE = 'You do not have the permission this operation needs.';

/** A replay is answered only to someone who may apply the operation now; the stored operation is left as it is. */
function deniedOf(operation: Pick<IOfflineOperationInput, 'clientOperationId' | 'kind'>): IOfflineOperationResult {
	return refusalOf(operation, ApiErrorCode.PERMISSION_DENIED, PERMISSION_DENIED_MESSAGE);
}

function reusedIdOf(operation: IOfflineOperationInput): IOfflineOperationResult {
	return refusalOf(
		operation,
		ApiErrorCode.OFFLINE_OPERATION_ID_REUSED,
		'This client operation id was already used for another operation. Send this one with a new id.'
	);
}

/** What the retry key of an operation keeps, so a replay is answered without reading the log. */
function answerCompletion(answer: IOfflineOperationResult): IIdempotencyCompletion {
	return { responseBody: answer, resourceType: RESOURCE_TYPE, resourceId: answer.operationId };
}

/** A replay repeats the first answer, marked as a duplicate. */
function duplicateOf(first: IOfflineOperationResult): IOfflineOperationResult {
	return { ...first, outcome: OfflineOperationOutcome.DUPLICATE, originalOutcome: first.outcome };
}

function isSettledAnswer(body: unknown): body is IOfflineOperationResult {
	if (body === null || typeof body !== 'object') {
		return false;
	}
	return typeof (body as IOfflineOperationResult).outcome === 'string';
}

function isCode(value: unknown): boolean {
	if (typeof value !== 'string') {
		return false;
	}
	const isShortEnough = value.length <= OFFLINE_EXCEPTION_CODE_MAX_LENGTH;
	return isShortEnough && value.length > 0;
}

function invalidAnswer(): IOfflineOperationRefusal {
	return {
		outcome: OfflineOperationOutcome.REFUSED,
		code: ApiErrorCode.OFFLINE_KIND_ANSWER_INVALID,
		message: 'The feature that applies this operation answered something that cannot be stored.'
	};
}

/** An exception is stored with a reason and at least one choice, each short enough for its column. */
function isStorableConflict(conflict: IOfflineOperationConflict): boolean {
	const hasChoices = Array.isArray(conflict.choices) && conflict.choices.length > 0;
	if (!hasChoices) {
		return false;
	}
	// `Array.from` reads an empty slot as `undefined`, which `every` alone would skip.
	const choicesAreCodes = Array.from(conflict.choices).every(isCode);
	return choicesAreCodes && isCode(conflict.reason);
}

function isStorableRefusal(refusal: IOfflineOperationRefusal): boolean {
	const hasCode = typeof refusal.code === 'string';
	return hasCode && typeof refusal.message === 'string';
}

/** Refuses a decision the log cannot store, rather than retrying it forever. */
function storableDecision(decision: IOfflineOperationDecision): IOfflineOperationDecision {
	switch (decision?.outcome) {
		case OfflineOperationOutcome.APPLIED:
			return decision;
		case OfflineOperationOutcome.EXCEPTION:
			if (isStorableConflict(decision)) {
				return decision;
			}
			return invalidAnswer();
		case OfflineOperationOutcome.REFUSED:
			if (isStorableRefusal(decision)) {
				return decision;
			}
			return invalidAnswer();
		default:
			return invalidAnswer();
	}
}

function errorCodeOf(error: HttpException): string {
	const code = (error as { code?: unknown }).code;
	if (typeof code === 'string') {
		return code;
	}
	return DEFAULT_CODE_BY_STATUS[error.getStatus()] ?? ApiErrorCode.VALIDATION_FAILED;
}

/** An HTTP 4xx error: a refusal, which carried nothing out. */
function isClientError(error: unknown): error is HttpException {
	if (!(error instanceof HttpException)) {
		return false;
	}
	const status = error.getStatus();
	return status >= HttpStatus.BAD_REQUEST && status < HttpStatus.INTERNAL_SERVER_ERROR;
}

/** A 4xx refusal a kind throws is final; any other error leaves the operation to be sent again. */
function refusalOfClientError(error: unknown): IOfflineOperationRefusal | null {
	if (!isClientError(error)) {
		return null;
	}
	return { outcome: OfflineOperationOutcome.REFUSED, code: errorCodeOf(error), message: error.message };
}

/** A resolution that met another attempt's writes, and can be sent again at once. */
function resolutionInterrupted(): ApiException {
	return new ApiException(
		HttpStatus.CONFLICT,
		ApiErrorCode.IDEMPOTENCY_IN_PROGRESS,
		'This exception could not be resolved just now. Try again.',
		{ retryAfterMs: 0 }
	);
}

function errorMessageOf(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}
	return String(error);
}

/**
 * The platform's one offline sync: applies the operations a device captured offline, each once and in order.
 *
 * Every operation goes through a retry key of the idempotency kernel (`offline:<kind>`, keyed by the client
 * operation id), so two uploads of one batch never apply an operation twice while either is running, and through
 * the operation log, unique per client operation id in the tenant, so a batch replayed long after its keys expired
 * still applies nothing twice. The log row is written before the kind applies the operation, and its id is handed
 * to the kind: an operation interrupted half way is applied again under the same id once its key's lease is stale.
 *
 * An operation that can no longer apply becomes an exception with the choices left, and the rest of the batch goes
 * on. An operation that is not settled holds the later operations of its queue (its owner on the device that queued
 * it): once stored, in every upload; before, in its own upload only. Of two overlapping uploads of one queue, the later
 * operation may therefore apply first, and a device sends one upload per queue at a time. A resend that waits behind
 * an earlier operation, or that another upload is applying, keeps the place it was stored in: it holds the operations
 * after that place, in the queue of the device that first sent it.
 */
@Injectable()
export class OfflineSyncService {
	private readonly logger = new Logger(OfflineSyncService.name);

	/** The stored place of each answer that waits behind an earlier operation of that place's queue. */
	private readonly waitingPlaces = new WeakMap<IOfflineOperationResult, IQueuePlace>();

	constructor(
		private readonly kinds: OfflineOperationKindRegistry,
		private readonly operationService: OfflineOperationService,
		private readonly exceptionService: OfflineExceptionService,
		private readonly idempotencyService: IdempotencyService
	) {}

	/**
	 * Applies one upload of a device.
	 *
	 * @param input The device and the operations it queued.
	 * @returns One answer per operation, in the order the operations were applied.
	 */
	async syncBatch(input: IOfflineSyncBatchInput): Promise<IOfflineSyncBatchResult> {
		const scope = this.requireScope();
		const holds = new Map<string, IQueueHold>();
		const results: IOfflineOperationResult[] = [];
		for (const operation of inSequence(input.operations)) {
			const answer = await this.syncOperation(operation, input.deviceId, scope, holds);
			results.push(answer);
		}
		return { deviceId: input.deviceId, results };
	}

	/**
	 * Lists the exceptions of the kinds the caller may resolve, newest first.
	 *
	 * @param filter The owner, the status and the page.
	 * @returns One page of exceptions; none when the caller may resolve no registered kind.
	 */
	async findExceptions(filter: IOfflineExceptionFindInput = {}): Promise<IPagination<IOfflineException>> {
		const kinds = this.resolvableKinds();
		if (kinds.length === 0) {
			return { items: [], total: 0 };
		}
		const requested = filter.take ?? OFFLINE_EXCEPTIONS_PAGE_SIZE;
		const options: LegacyFindManyOptions<OfflineException> = {
			where: this.exceptionCriteria(filter, kinds),
			order: { createdAt: 'DESC' },
			take: Math.min(requested, OFFLINE_EXCEPTIONS_MAX_PAGE_SIZE)
		};
		if (typeof filter.skip === 'number') {
			options.skip = filter.skip;
		}
		return this.exceptionService.findAll(options);
	}

	/**
	 * Picks one of the choices left for an exception, and lets its kind carry the choice out.
	 *
	 * @param id The exception.
	 * @param input The choice.
	 * @returns The resolved exception.
	 */
	async resolveException(id: ID, input: IOfflineExceptionResolveInput): Promise<IOfflineException> {
		const exception = await this.exceptionService.findOneByWhereOptions(this.exceptionScope(id));
		const kind = this.resolvingKindOf(exception);
		if (exception.status === OfflineExceptionStatus.RESOLVED) {
			return this.alreadyResolved(exception, input.resolution);
		}
		if (!exception.choices.includes(input.resolution)) {
			throw new ApiException(
				HttpStatus.BAD_REQUEST,
				ApiErrorCode.OFFLINE_EXCEPTION_CHOICE_UNKNOWN,
				`Pick one of the choices left: ${exception.choices.join(', ')}.`,
				{ choices: exception.choices }
			);
		}
		const claim = await this.idempotencyService.claim({
			scope: RESOLVE_SCOPE,
			key: exception.id,
			requestHash: resolveHash(exception.id)
		});
		if (claim.outcome === IdempotencyOutcome.CLAIMED) {
			return this.resolveClaimed(kind, exception.id, input.resolution, claim.record);
		}
		if (claim.outcome === IdempotencyOutcome.REPLAYED) {
			return this.answerResolveReplay(exception.id, input.resolution, claim.record);
		}
		throw new ApiException(
			HttpStatus.CONFLICT,
			ApiErrorCode.IDEMPOTENCY_IN_PROGRESS,
			'Someone is resolving this exception right now. Try again in a moment.',
			{ retryAfterMs: claim.retryAfterMs ?? 0 }
		);
	}

	private requireScope(): IOfflineSyncScope {
		const tenantId = RequestContext.currentTenantId();
		const organizationId = RequestContext.currentOrganizationId();
		const userId = RequestContext.currentUserId();
		if (!userId) {
			throw new ApiException(
				HttpStatus.UNAUTHORIZED,
				ApiErrorCode.AUTH_REQUIRED,
				'Sign in to send offline work.'
			);
		}
		if (!tenantId) {
			throw new ApiException(
				HttpStatus.BAD_REQUEST,
				ApiErrorCode.VALIDATION_REQUIRED_FIELD,
				'Offline work is sent for a tenant.',
				{ field: 'tenantId' }
			);
		}
		if (!organizationId) {
			throw new ApiException(
				HttpStatus.BAD_REQUEST,
				ApiErrorCode.VALIDATION_REQUIRED_FIELD,
				'Select an organization before sending offline work.',
				{ field: 'organizationId' }
			);
		}
		return { tenantId, organizationId, userId };
	}

	private async syncOperation(
		operation: IOfflineOperationInput,
		deviceId: string,
		scope: IOfflineSyncScope,
		holds: Map<string, IQueueHold>
	): Promise<IOfflineOperationResult> {
		const kind = this.kinds.find(operation.kind);
		if (!kind) {
			return refusalOf(
				operation,
				ApiErrorCode.OFFLINE_KIND_UNKNOWN,
				`No feature of this installation applies "${operation.kind}" operations.`
			);
		}
		if (!isMoment(operation.capturedAt)) {
			return refusalOf(
				operation,
				ApiErrorCode.VALIDATION_FAILED,
				'capturedAt must be a date and time with its time zone'
			);
		}
		const place = placeInUpload(kind, operation, deviceId);
		const hold = holds.get(place.queue);
		if (isHeldAt(hold, place)) {
			return retryOf(operation, hold.retryAfterMs);
		}
		const answer = await this.syncOperationSafely(kind, operation, deviceId, scope);
		if (answer.outcome === OfflineOperationOutcome.RETRY) {
			holdFrom(holds, this.waitingPlaces.get(answer) ?? place, answer.retryAfterMs);
		}
		return answer;
	}

	/** An unexpected failure answers this operation with a retry and lets the rest of the batch go on. */
	private async syncOperationSafely(
		kind: IOfflineOperationKind,
		operation: IOfflineOperationInput,
		deviceId: string,
		scope: IOfflineSyncScope
	): Promise<IOfflineOperationResult> {
		try {
			return await this.claimAndApply(kind, operation, deviceId, scope);
		} catch (error) {
			this.logger.warn(
				`Offline operation ${operation.clientOperationId} (${operation.kind}) is left to be sent again: ${errorMessageOf(error)}`
			);
			return retryOf(operation, IdempotencyService.DEFAULT_STALE_LOCK_MS);
		}
	}

	private async claimAndApply(
		kind: IOfflineOperationKind,
		operation: IOfflineOperationInput,
		deviceId: string,
		scope: IOfflineSyncScope
	): Promise<IOfflineOperationResult> {
		const claim = await this.idempotencyService.claim(
			{
				scope: `${OPERATION_SCOPE_PREFIX}${kind.kind}`,
				key: retryKeyOf(operation.clientOperationId),
				requestHash: operationHash(operation),
				resourceType: RESOURCE_TYPE
			},
			{ retentionMs: REPLAY_RETENTION_MS }
		);
		switch (claim.outcome) {
			case IdempotencyOutcome.CLAIMED:
				return this.applyClaimed(kind, operation, deviceId, scope, claim.record);
			case IdempotencyOutcome.REPLAYED:
				return this.answerReplay(kind, operation, claim);
			case IdempotencyOutcome.REUSED_KEY:
				return reusedIdOf(operation);
			default:
				return this.retryInFlight(operation, scope, claim.retryAfterMs ?? 0);
		}
	}

	/**
	 * Another upload is applying the operation. Once it is stored, the answer holds the rest of the upload from the place
	 * it was stored in, as a wait in its queue does; before, from the place the upload names.
	 */
	private async retryInFlight(
		operation: IOfflineOperationInput,
		scope: IOfflineSyncScope,
		retryAfterMs: number
	): Promise<IOfflineOperationResult> {
		const answer = retryOf(operation, retryAfterMs);
		const stored = await this.operationService.findByClientOperationId(operation.clientOperationId);
		if (isStoredAs(stored, operation, scope)) {
			this.waitingPlaces.set(answer, storedPlaceOf(stored));
		}
		return answer;
	}

	private async answerReplay(
		kind: IOfflineOperationKind,
		operation: IOfflineOperationInput,
		claim: IIdempotencyClaim
	): Promise<IOfflineOperationResult> {
		if (!holdsEvery(kind.permissions)) {
			return deniedOf(operation);
		}
		const body = claim.response?.body;
		if (isSettledAnswer(body)) {
			return duplicateOf(body);
		}
		// A key settles without an answer only when an attempt failed it and could not release it. Such a key says
		// nothing about the operation stored under its id, which may be another organization's or other content, so it
		// is released and the device sends the operation again at once: the next claim is a first attempt, and the log
		// answers it with every check.
		await this.discardKeyQuietly(claim.record);
		return retryOf(operation, 0);
	}

	private async applyClaimed(
		kind: IOfflineOperationKind,
		operation: IOfflineOperationInput,
		deviceId: string,
		scope: IOfflineSyncScope,
		key: IIdempotencyKey
	): Promise<IOfflineOperationResult> {
		const stored = await this.operationService.findByClientOperationId(operation.clientOperationId);
		if (stored) {
			return this.answerStored(kind, operation, scope, stored, key);
		}
		let received: OfflineOperation;
		try {
			received = await this.operationService.create({
				clientOperationId: operation.clientOperationId,
				kind: kind.kind,
				ownerType: kind.ownerType,
				ownerId: canonicalOwnerId(operation.ownerId),
				deviceId,
				sequence: operation.sequence,
				payload: operation.payload ?? {},
				capturedAt: new Date(operation.capturedAt),
				receivedAt: new Date(),
				idempotencyKeyId: key.id,
				organizationId: scope.organizationId
			});
		} catch (error) {
			return this.answerAfterLostInsert(kind, operation, scope, key, error);
		}
		return this.applyInTurn(kind, received, scope, key);
	}

	/**
	 * A received operation waits while an earlier operation of its queue is not settled. It is stored before that check,
	 * so of two uploads of one queue the later operation finds the earlier one as soon as that one is received. One its
	 * sender may not apply is refused at once, so it never holds its queue.
	 */
	private async applyInTurn(
		kind: IOfflineOperationKind,
		operation: OfflineOperation,
		scope: IOfflineSyncScope,
		key: IIdempotencyKey
	): Promise<IOfflineOperationResult> {
		if (!holdsEvery(kind.permissions)) {
			return this.decideAndSettle(kind, operation, scope, key);
		}
		const isHeld = await this.operationService.hasUnsettledBefore(operation);
		if (isHeld) {
			return this.waitInQueue(operation, operation, key);
		}
		return this.decideAndSettle(kind, operation, scope, key);
	}

	/** The insert lost a race to another operation under the same id, or failed: the stored row decides. */
	private async answerAfterLostInsert(
		kind: IOfflineOperationKind,
		operation: IOfflineOperationInput,
		scope: IOfflineSyncScope,
		key: IIdempotencyKey,
		error: unknown
	): Promise<IOfflineOperationResult> {
		const raced = await this.operationService.findByClientOperationId(operation.clientOperationId);
		if (!raced) {
			throw error;
		}
		return this.answerStored(kind, operation, scope, raced, key);
	}

	private async answerStored(
		kind: IOfflineOperationKind,
		operation: IOfflineOperationInput,
		scope: IOfflineSyncScope,
		stored: OfflineOperation,
		key: IIdempotencyKey
	): Promise<IOfflineOperationResult> {
		if (!isStoredAs(stored, operation, scope)) {
			// The answer is not stored on any operation, so no retry key may keep it either.
			await this.discardKeyQuietly(key);
			return reusedIdOf(operation);
		}
		// An interrupted operation may already have changed records: a resend its sender may not apply leaves it
		// unsettled, for a resend that may apply it to finish.
		if (!holdsEvery(kind.permissions)) {
			await this.discardKeyQuietly(key);
			return deniedOf(operation);
		}
		if (isSettledAnswer(stored.result)) {
			await this.completeKeyQuietly(key, answerCompletion(stored.result));
			return duplicateOf(stored.result);
		}
		// The stored operation keeps its place in its queue, whatever device or sequence the resend names.
		const isHeld = await this.operationService.hasUnsettledBefore(stored);
		if (isHeld) {
			return this.waitInQueue(operation, stored, key);
		}
		return this.resumeAndSettle(kind, stored, scope, key);
	}

	/**
	 * Releases the operation's key, so the upload after the earlier operations settle can apply it at once. The answer
	 * holds the rest of the upload from the place the operation was stored in.
	 */
	private async waitInQueue(
		operation: IOfflineOperationInput,
		stored: OfflineOperation,
		key: IIdempotencyKey
	): Promise<IOfflineOperationResult> {
		await this.discardKeyQuietly(key);
		const answer = retryOf(operation, IdempotencyService.DEFAULT_STALE_LOCK_MS);
		this.waitingPlaces.set(answer, storedPlaceOf(stored));
		return answer;
	}

	/**
	 * An interrupted operation that already raised its exception is settled with that exception, without being applied
	 * again: what the kind would answer now no longer matters, the exception records what happened.
	 */
	private async resumeAndSettle(
		kind: IOfflineOperationKind,
		operation: OfflineOperation,
		scope: IOfflineSyncScope,
		key: IIdempotencyKey
	): Promise<IOfflineOperationResult> {
		const raised = await this.exceptionService.findByOperationId(operation.id);
		if (!raised) {
			return this.decideAndSettle(kind, operation, scope, key);
		}
		const answer = answerTo(operation, OfflineOperationOutcome.EXCEPTION, {
			operationId: operation.id,
			exceptionId: raised.id
		});
		return this.settle(operation, answer, key);
	}

	private async decideAndSettle(
		kind: IOfflineOperationKind,
		operation: OfflineOperation,
		scope: IOfflineSyncScope,
		key: IIdempotencyKey
	): Promise<IOfflineOperationResult> {
		const decision = await this.decide(kind, operation, scope);
		const answer = await this.answerFor(operation, decision);
		return this.settle(operation, answer, key);
	}

	private async settle(
		operation: OfflineOperation,
		answer: IOfflineOperationResult,
		key: IIdempotencyKey
	): Promise<IOfflineOperationResult> {
		const isFirstSettlement = await this.operationService.settleIfUnsettled(operation.id, {
			outcome: answer.outcome,
			result: answer,
			error: answer.error?.message,
			idempotencyKeyId: key.id
		});
		if (!isFirstSettlement) {
			return this.answerSettledMeanwhile(operation, key);
		}
		await this.completeKeyQuietly(key, answerCompletion(answer));
		return answer;
	}

	/** Another attempt settled the operation first: the answer it stored is the operation's answer. */
	private async answerSettledMeanwhile(
		operation: OfflineOperation,
		key: IIdempotencyKey
	): Promise<IOfflineOperationResult> {
		const stored = await this.operationService.findByClientOperationId(operation.clientOperationId);
		if (!isSettledAnswer(stored?.result)) {
			return retryOf(operation, IdempotencyService.DEFAULT_STALE_LOCK_MS);
		}
		await this.completeKeyQuietly(key, answerCompletion(stored.result));
		return stored.result;
	}

	private async decide(
		kind: IOfflineOperationKind,
		operation: OfflineOperation,
		scope: IOfflineSyncScope
	): Promise<IOfflineOperationDecision> {
		if (!holdsEvery(kind.permissions)) {
			return {
				outcome: OfflineOperationOutcome.REFUSED,
				code: ApiErrorCode.PERMISSION_DENIED,
				message: PERMISSION_DENIED_MESSAGE
			};
		}
		try {
			const decision = await kind.apply(this.contextOf(operation, scope));
			return storableDecision(decision);
		} catch (error) {
			const refusal = refusalOfClientError(error);
			if (refusal) {
				return refusal;
			}
			throw error;
		}
	}

	private contextOf(operation: OfflineOperation, scope: IOfflineSyncScope): IOfflineOperationContext {
		return {
			operationId: operation.id,
			clientOperationId: operation.clientOperationId,
			kind: operation.kind,
			ownerType: operation.ownerType,
			ownerId: operation.ownerId,
			deviceId: operation.deviceId,
			sequence: operation.sequence,
			capturedAt: new Date(operation.capturedAt),
			payload: operation.payload,
			tenantId: scope.tenantId,
			organizationId: scope.organizationId,
			userId: scope.userId
		};
	}

	private async answerFor(
		operation: OfflineOperation,
		decision: IOfflineOperationDecision
	): Promise<IOfflineOperationResult> {
		const stored = { operationId: operation.id };
		switch (decision.outcome) {
			case OfflineOperationOutcome.APPLIED:
				return answerTo(operation, OfflineOperationOutcome.APPLIED, { ...stored, result: decision.result });
			case OfflineOperationOutcome.EXCEPTION: {
				const exception = await this.raiseException(
					operation,
					decision.reason,
					decision.choices,
					decision.detail
				);
				return answerTo(operation, OfflineOperationOutcome.EXCEPTION, { ...stored, exceptionId: exception.id });
			}
			default:
				return answerTo(operation, OfflineOperationOutcome.REFUSED, {
					...stored,
					error: { code: decision.code, message: decision.message }
				});
		}
	}

	/** An operation applied again after an interruption finds the exception it already raised. */
	private async raiseException(
		operation: OfflineOperation,
		reason: string,
		choices: string[],
		detail: IOfflineException['detail']
	): Promise<OfflineException> {
		const raised = await this.exceptionService.findByOperationId(operation.id);
		if (raised) {
			return raised;
		}
		return this.exceptionService.create({
			operationId: operation.id,
			kind: operation.kind,
			ownerType: operation.ownerType,
			ownerId: operation.ownerId,
			reason,
			detail,
			choices,
			status: OfflineExceptionStatus.OPEN,
			organizationId: operation.organizationId
		});
	}

	/** The log is the durable answer, so a key that cannot be settled is only worth a warning. */
	private async completeKeyQuietly(key: IIdempotencyKey, completion: IIdempotencyCompletion): Promise<void> {
		try {
			await this.idempotencyService.complete(key.id, { responseStatus: HttpStatus.OK, ...completion });
		} catch (error) {
			this.logger.warn(`An offline sync retry key could not be settled: ${errorMessageOf(error)}`);
		}
	}

	/**
	 * Settles a key as failed and releases it, so the next attempt under it is a first attempt. A key another attempt
	 * took over is that attempt's, and is left to it.
	 */
	private async discardKeyQuietly(key: IIdempotencyKey): Promise<void> {
		try {
			const isStillHeld = await this.failIfStillHeld(key);
			if (isStillHeld) {
				await this.idempotencyService.release(key.id);
			}
		} catch (error) {
			this.logger.warn(`An offline sync retry key could not be released: ${errorMessageOf(error)}`);
		}
	}

	/**
	 * Settles a key as failed while it still carries the lease this attempt holds; a key failed already stays failed.
	 * An attempt that takes a stale lease over keeps the key's row and stamps a lease of its own, so the lease decides.
	 *
	 * @returns False when another attempt holds the key now, or the key is settled with an answer or gone.
	 */
	private async failIfStillHeld(key: IIdempotencyKey): Promise<boolean> {
		const written = await this.idempotencyService.update(
			heldLeaseOf(key, [IdempotencyStatus.IN_PROGRESS, IdempotencyStatus.FAILED]),
			{ status: IdempotencyStatus.FAILED }
		);
		return wroteAny(written);
	}

	/**
	 * Renews the lease this attempt holds on a key, so for the stale window to come no other attempt can take the key
	 * over, and none can claim it while it is not released.
	 *
	 * @returns False when another attempt holds the key now, or the key is settled or gone.
	 */
	private async renewIfStillHeld(key: IIdempotencyKey): Promise<boolean> {
		const renewedAt = new Date();
		const written = await this.idempotencyService.update(heldLeaseOf(key, [IdempotencyStatus.IN_PROGRESS]), {
			lockedAt: renewedAt
		});
		const isRenewed = wroteAny(written);
		if (isRenewed) {
			key.lockedAt = renewedAt;
		}
		return isRenewed;
	}

	private resolvableKinds(): string[] {
		const kinds = this.kinds.all().filter((kind) => holdsEvery(kind.resolvePermissions));
		return kinds.map((kind) => kind.kind);
	}

	private exceptionCriteria(filter: IOfflineExceptionFindInput, kinds: string[]): FindOptionsWhere<OfflineException> {
		const criteria: FindOptionsWhere<OfflineException> = { kind: In(kinds) };
		const organizationId = RequestContext.currentOrganizationId();
		if (organizationId) {
			criteria.organizationId = organizationId;
		}
		if (filter.ownerType) {
			criteria.ownerType = filter.ownerType;
		}
		if (filter.ownerId) {
			criteria.ownerId = canonicalOwnerId(filter.ownerId);
		}
		if (filter.status) {
			criteria.status = filter.status;
		}
		return criteria;
	}

	/**
	 * An exception is resolved from inside its own organization. The retry key that serializes its resolutions is
	 * scoped by the caller's organization, so a caller with no organization selected would hold a key of its own.
	 */
	private exceptionScope(id: ID): FindOptionsWhere<OfflineException> {
		const organizationId = RequestContext.currentOrganizationId();
		if (!organizationId) {
			throw new ApiException(
				HttpStatus.BAD_REQUEST,
				ApiErrorCode.VALIDATION_REQUIRED_FIELD,
				'Select the organization of this exception before resolving it.',
				{ field: 'organizationId' }
			);
		}
		return { id, organizationId };
	}

	private resolvingKindOf(exception: OfflineException): IOfflineOperationKind {
		const kind = this.kinds.find(exception.kind);
		if (!kind) {
			throw new ApiException(
				HttpStatus.CONFLICT,
				ApiErrorCode.OFFLINE_KIND_UNKNOWN,
				`No feature of this installation resolves "${exception.kind}" exceptions.`
			);
		}
		if (!holdsEvery(kind.resolvePermissions)) {
			throw new ApiException(
				HttpStatus.FORBIDDEN,
				ApiErrorCode.PERMISSION_DENIED,
				'You do not have the permission that resolves this exception.'
			);
		}
		return kind;
	}

	/**
	 * A key settled for an exception that is not resolved was failed by an attempt that could not release it. It
	 * holds no answer, and would block every choice until it expires, so it is released and the caller is asked to
	 * try again: the next attempt is a first attempt.
	 */
	private async answerResolveReplay(
		exceptionId: ID,
		resolution: string,
		key: IIdempotencyKey
	): Promise<OfflineException> {
		const current = await this.exceptionService.findOneByIdString(exceptionId);
		if (current.status === OfflineExceptionStatus.RESOLVED) {
			return this.alreadyResolved(current, resolution);
		}
		await this.discardKeyQuietly(key);
		throw resolutionInterrupted();
	}

	private alreadyResolved(exception: OfflineException, resolution: string): OfflineException {
		if (exception.resolution === resolution) {
			return exception;
		}
		throw new ApiException(
			HttpStatus.CONFLICT,
			ApiErrorCode.OFFLINE_EXCEPTION_RESOLVED,
			`This exception was already resolved with ${exception.resolution}.`,
			{ resolution: exception.resolution }
		);
	}

	private async resolveClaimed(
		kind: IOfflineOperationKind,
		exceptionId: ID,
		resolution: string,
		key: IIdempotencyKey
	): Promise<OfflineException> {
		try {
			const resolved = await this.recordResolution(kind, exceptionId, resolution, key);
			await this.completeKeyQuietly(key, { responseBody: { exceptionId, resolution } });
			return resolved;
		} catch (error) {
			// A failed attempt leaves no key behind, so a choice can be picked again: the recorded one, or any one once
			// the kind refused it.
			await this.discardKeyQuietly(key);
			throw error;
		}
	}

	/**
	 * Records the choice, carries it out and marks the exception resolved; an exception resolved meanwhile is answered
	 * as it stands.
	 *
	 * The choice is recorded before the kind carries it out. If marking the exception resolved then fails, the next
	 * attempt finds the recorded choice: the same choice is carried out again, and any other one is refused. It is
	 * recorded only while no choice is, so an attempt that read the exception before another attempt (one that took
	 * over its stale lease) recorded a choice is refused as well, rather than writing its own over that one. It is
	 * marked resolved only while it still holds the choice this attempt carried out.
	 */
	private async recordResolution(
		kind: IOfflineOperationKind,
		exceptionId: ID,
		resolution: string,
		key: IIdempotencyKey
	): Promise<OfflineException> {
		const exception = await this.exceptionService.findOneByIdString(exceptionId);
		if (exception.status === OfflineExceptionStatus.RESOLVED) {
			return this.alreadyResolved(exception, resolution);
		}
		this.assertNoOtherChoice(exception, resolution);
		const userId = RequestContext.currentUserId();
		const resolvedMeanwhile = await this.reserveChoice(exceptionId, resolution, userId);
		if (resolvedMeanwhile) {
			return this.alreadyResolved(resolvedMeanwhile, resolution);
		}
		await this.carryOut(kind, exception, resolution, userId, key);
		const isResolvedNow = await this.exceptionService.resolveIfChosen(exceptionId, resolution);
		if (!isResolvedNow) {
			return this.refuseReplacedChoice(exceptionId, resolution);
		}
		return this.exceptionService.findOneByIdString(exceptionId);
	}

	/** The choice this attempt carried out is no longer the recorded one, so the attempt that recorded it decides. */
	private async refuseReplacedChoice(exceptionId: ID, resolution: string): Promise<OfflineException> {
		const current = await this.exceptionService.findOneByIdString(exceptionId);
		if (current.status === OfflineExceptionStatus.RESOLVED) {
			return this.alreadyResolved(current, resolution);
		}
		this.assertNoOtherChoice(current, resolution);
		throw resolutionInterrupted();
	}

	/**
	 * Records the choice unless one is recorded. The choice this attempt lost to can be forgotten before the exception
	 * is read again, when its kind refused it, so an exception found open with no choice is reserved again.
	 *
	 * @returns The exception when another attempt resolved it meanwhile, or null once the choice is recorded.
	 */
	private async reserveChoice(exceptionId: ID, resolution: string, userId: ID): Promise<OfflineException | null> {
		for (let attempt = 0; attempt < CHOICE_RESERVATION_ATTEMPTS; attempt += 1) {
			const isChosenNow = await this.exceptionService.chooseIfUnchosen(exceptionId, {
				resolution,
				resolvedByUserId: userId
			});
			if (isChosenNow) {
				return null;
			}
			const current = await this.exceptionService.findOneByIdString(exceptionId);
			if (current.status === OfflineExceptionStatus.RESOLVED) {
				return current;
			}
			this.assertNoOtherChoice(current, resolution);
			const isRecordedAlready = current.resolution === resolution;
			if (isRecordedAlready) {
				return null;
			}
		}
		throw resolutionInterrupted();
	}

	private assertNoOtherChoice(exception: OfflineException, resolution: string): void {
		const hasRecordedChoice = Boolean(exception.resolution);
		if (hasRecordedChoice && exception.resolution !== resolution) {
			throw new ApiException(
				HttpStatus.CONFLICT,
				ApiErrorCode.OFFLINE_EXCEPTION_RESOLVED,
				`This exception is being resolved with ${exception.resolution}. Pick the same choice to finish it.`,
				{ resolution: exception.resolution }
			);
		}
	}

	/**
	 * A choice the kind refused (an HTTP 4xx error) is forgotten, so another one can be picked. After any other error
	 * the kind may have carried the choice out, as on a timeout after its commit, so the choice stays recorded and only
	 * the same choice can finish the exception.
	 */
	private async carryOut(
		kind: IOfflineOperationKind,
		exception: OfflineException,
		resolution: string,
		userId: ID,
		key: IIdempotencyKey
	): Promise<void> {
		if (!kind.resolve) {
			return;
		}
		try {
			await kind.resolve({ exception, resolution, userId });
		} catch (error) {
			if (isClientError(error)) {
				await this.forgetRefusedChoice(exception.id, resolution, key);
			}
			throw error;
		}
	}

	/**
	 * The refusal is answered only once the choice is known to be forgotten, so the caller can pick another one. Until
	 * then the choice stays recorded and the caller is asked to try again: the same choice, refused again, is forgotten
	 * then.
	 */
	private async forgetRefusedChoice(exceptionId: ID, resolution: string, key: IIdempotencyKey): Promise<void> {
		let isForgotten = false;
		try {
			isForgotten = await this.forgetWhileHeld(exceptionId, resolution, key);
		} catch (error) {
			this.logger.warn(`The choice of an offline exception could not be forgotten: ${errorMessageOf(error)}`);
		}
		if (!isForgotten) {
			throw resolutionInterrupted();
		}
	}

	/**
	 * Forgets a refused choice while this attempt's lease on the exception's key is renewed, before the key is failed and
	 * released: no request can claim the key and find the choice still recorded. Once another attempt took the key over,
	 * that attempt is carrying the same choice out, and decides about it. An exception resolved meanwhile keeps its
	 * choice.
	 *
	 * @returns False when the choice was left recorded.
	 */
	private async forgetWhileHeld(exceptionId: ID, resolution: string, key: IIdempotencyKey): Promise<boolean> {
		const isStillHeld = await this.renewIfStillHeld(key);
		if (!isStillHeld) {
			return false;
		}
		return this.exceptionService.forgetChoiceIfOpen(exceptionId, resolution);
	}
}
