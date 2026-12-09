import { IBasePerTenantAndOrganizationEntityModel, ID, JsonData } from './base-entity.model';

/**
 * The shortest client operation id a device may send. The id is the operation's retry key, and the platform's
 * retry keys are at least eight characters long.
 */
export const OFFLINE_CLIENT_OPERATION_ID_MIN_LENGTH = 8;

/** The longest client operation id a device may send. */
export const OFFLINE_CLIENT_OPERATION_ID_MAX_LENGTH = 64;

/** The longest operation kind, for example `field_service.visit.signature`. */
export const OFFLINE_OPERATION_KIND_MAX_LENGTH = 48;

/** The longest owner type, for example `manufacturing.operation_card`. */
export const OFFLINE_OWNER_TYPE_MAX_LENGTH = 32;

/** The longest device id. A device id is opaque to the platform. */
export const OFFLINE_DEVICE_ID_MAX_LENGTH = 64;

/** The longest exception reason, and the longest choice a supervisor can pick. */
export const OFFLINE_EXCEPTION_CODE_MAX_LENGTH = 32;

/** How many operations one batch may carry. */
export const OFFLINE_SYNC_MAX_BATCH_SIZE = 500;

/** How many offline exceptions a page lists when the caller names no page size. */
export const OFFLINE_EXCEPTIONS_PAGE_SIZE = 100;

/** The most offline exceptions one page lists. */
export const OFFLINE_EXCEPTIONS_MAX_PAGE_SIZE = 500;

/**
 * How one operation of a batch was answered.
 *
 * `APPLIED`, `EXCEPTION` and `REFUSED` are stored on the operation and are final. `DUPLICATE` and `RETRY` are
 * answers only: a duplicate repeats how the stored operation was settled, and a retry means nothing was settled.
 */
export enum OfflineOperationOutcome {
	/** The operation was applied. */
	APPLIED = 'APPLIED',
	/** The operation was received before; nothing was applied again, `originalOutcome` says how it was settled. */
	DUPLICATE = 'DUPLICATE',
	/** The operation can no longer apply; it is kept as an exception with the choices left. */
	EXCEPTION = 'EXCEPTION',
	/** The operation was refused and will never apply. */
	REFUSED = 'REFUSED',
	/** Nothing was settled yet; the operation is sent again later, in the same order. */
	RETRY = 'RETRY'
}

/** Where an offline exception stands. */
export enum OfflineExceptionStatus {
	/** Waiting for someone to pick one of its choices. */
	OPEN = 'OPEN',
	/** One of its choices was picked. */
	RESOLVED = 'RESOLVED'
}

/** One action captured on a device while it was offline. */
export interface IOfflineOperationInput {
	/** Made by the device and unique in the tenant: the same id sent again is the same operation. */
	clientOperationId: string;
	/** The registered kind, for example `manufacturing.card.start`. */
	kind: string;
	/** The record the operation works on: a warehouse task, a visit, an operation card. */
	ownerId: ID;
	/**
	 * Position in the device's queue: the operations of one owner apply in this order.
	 *
	 * A device sends one upload per queue (one owner's operations on that device) at a time. The platform holds an
	 * operation while an earlier operation of its queue is stored and not settled, but a predecessor it has not stored
	 * yet cannot hold a later sequence: of two overlapping uploads of one queue, the later operation may apply first.
	 */
	sequence: number;
	/** What was captured. Each kind validates its own. */
	payload?: Record<string, unknown>;
	/** When the action happened on the device. */
	capturedAt: Date | string;
}

/** The operations one device sends in one upload. */
export interface IOfflineSyncBatchInput {
	deviceId: string;
	operations: IOfflineOperationInput[];
}

/** Why an operation was refused. */
export interface IOfflineOperationError {
	/** A catalogued error code a device can branch on. */
	code: string;
	message: string;
}

/** The answer to one operation of a batch. */
export interface IOfflineOperationResult {
	clientOperationId: string;
	kind: string;
	outcome: OfflineOperationOutcome;
	/** For a `DUPLICATE`, how the operation was settled when it was first received. */
	originalOutcome?: OfflineOperationOutcome;
	/** The stored operation. */
	operationId?: ID;
	/** What the kind answered when it applied the operation. */
	result?: JsonData;
	/** The exception the operation became. */
	exceptionId?: ID;
	/** Why the operation was refused. */
	error?: IOfflineOperationError;
	/** For a `RETRY`, how long to wait before sending the operation again. */
	retryAfterMs?: number;
}

/** The answer to one upload. */
export interface IOfflineSyncBatchResult {
	deviceId: string;
	/** One result per operation, in the order the operations were applied. */
	results: IOfflineOperationResult[];
}

/** One received offline operation, as the platform stores it. */
export interface IOfflineOperation extends IBasePerTenantAndOrganizationEntityModel {
	clientOperationId: string;
	kind: string;
	/** The owner type the kind registered. */
	ownerType: string;
	ownerId: ID;
	deviceId: string;
	sequence: number;
	payload: Record<string, unknown>;
	capturedAt: Date;
	receivedAt: Date;
	/** How the operation was settled; empty while it is being applied. */
	outcome?: OfflineOperationOutcome;
	/** The answer the device was given. */
	result?: IOfflineOperationResult;
	/** Why the operation was refused, in words. */
	error?: string;
	/** The retry key the operation was applied under. */
	idempotencyKeyId?: ID;
}

/** An offline operation that could no longer apply, waiting for someone to pick one of its choices. */
export interface IOfflineException extends IBasePerTenantAndOrganizationEntityModel {
	operationId: ID;
	kind: string;
	ownerType: string;
	ownerId: ID;
	/** Why the operation could not apply, for example `BIN_EMPTY`. */
	reason: string;
	detail?: JsonData;
	/** What can still be done, for example `PICK_ELSEWHERE` and `SHORT_PICK`. */
	choices: string[];
	status: OfflineExceptionStatus;
	/** The choice that was picked. Recorded before it is carried out, so it is set on an exception still `OPEN` too. */
	resolution?: string;
	resolvedByUserId?: ID;
	resolvedAt?: Date;
}

/** The narrowing a list of offline exceptions accepts. */
export interface IOfflineExceptionFindInput {
	ownerType?: string;
	ownerId?: ID;
	status?: OfflineExceptionStatus;
	take?: number;
	skip?: number;
}

/** The choice picked for an offline exception. */
export interface IOfflineExceptionResolveInput {
	resolution: string;
}

/** What a kind is given to apply one operation. */
export interface IOfflineOperationContext<TPayload extends object = Record<string, unknown>> {
	/**
	 * The stored operation. It stays the same when an interrupted operation is applied again, so a kind that
	 * records it under a unique index applies the operation once.
	 */
	operationId: ID;
	clientOperationId: string;
	kind: string;
	ownerType: string;
	ownerId: ID;
	deviceId: string;
	sequence: number;
	capturedAt: Date;
	payload: TPayload;
	tenantId: ID;
	organizationId: ID;
	userId: ID;
}

/** A kind applied the operation. */
export interface IOfflineOperationApplied {
	outcome: OfflineOperationOutcome.APPLIED;
	result?: JsonData;
}

/** A kind found that the operation can no longer apply, and says what can still be done. */
export interface IOfflineOperationConflict {
	outcome: OfflineOperationOutcome.EXCEPTION;
	reason: string;
	detail?: JsonData;
	/** At least one choice. */
	choices: string[];
}

/** A kind refused the operation, for good. */
export interface IOfflineOperationRefusal {
	outcome: OfflineOperationOutcome.REFUSED;
	code: string;
	message: string;
}

/** What a kind decided about one operation. */
export type IOfflineOperationDecision = IOfflineOperationApplied | IOfflineOperationConflict | IOfflineOperationRefusal;

/** What a kind is given to carry out the choice picked for one of its exceptions. */
export interface IOfflineExceptionResolutionContext {
	exception: IOfflineException;
	resolution: string;
	userId: ID;
}

/**
 * A kind of offline operation, contributed by the feature that owns its records.
 *
 * `apply` answers a decision. A refusal it throws as an HTTP 4xx error is stored as `REFUSED`; any other error
 * leaves the operation unsettled, and the device is told to send it again.
 */
export interface IOfflineOperationKind<TPayload extends object = object> {
	/** Dotted and lower case, for example `manufacturing.card.start`. */
	kind: string;
	/** The type of the record the operation works on, for example `manufacturing.operation_card`. */
	ownerType: string;
	/** Every permission the caller needs for the operation to apply. */
	permissions: string[];
	/** Every permission needed to list and resolve the exceptions of this kind; at least one. */
	resolvePermissions: string[];
	/**
	 * Applies one operation and answers its decision. It may be called more than once for the same `operationId`:
	 * after an interruption, and while an attempt whose lease went stale still runs beside the attempt that took it
	 * over. Either attempt may store its answer first, and the first answer stored is the operation's, so `apply`
	 * reaches the same decision for the same `operationId` and carries its effect out once.
	 */
	apply(context: IOfflineOperationContext<TPayload>): Promise<IOfflineOperationDecision>;
	/**
	 * Carries out a picked choice. Without it, picking a choice only records it. It may be called again with the same
	 * choice when recording the resolution failed, and while an attempt whose lease went stale still runs beside the
	 * attempt that took it over, so it carries one choice out once per exception.
	 *
	 * A refusal it throws as an HTTP 4xx error forgets the choice, so another one can be picked: it throws one only for
	 * a choice that has taken no effect. Once a choice took effect, it answers that choice again with success and
	 * refuses any other. When it cannot tell whether the choice took effect, it throws any other error: the choice stays
	 * recorded, and only that choice can be picked again.
	 */
	resolve?(context: IOfflineExceptionResolutionContext): Promise<void>;
}

/** Where a feature registers its kinds, when its module starts. */
export interface IOfflineOperationKindRegistry {
	register(kind: IOfflineOperationKind): void;
}
