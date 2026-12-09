import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
	ArrayMaxSize,
	ArrayMinSize,
	IsArray,
	IsDateString,
	IsInt,
	IsNotEmpty,
	IsObject,
	IsOptional,
	IsString,
	IsUUID,
	Length,
	Matches,
	Max,
	MaxLength,
	Min,
	NotContains,
	ValidateBy,
	ValidateNested,
	ValidationArguments
} from 'class-validator';
import {
	ID,
	IOfflineOperationInput,
	IOfflineSyncBatchInput,
	OFFLINE_CLIENT_OPERATION_ID_MAX_LENGTH,
	OFFLINE_CLIENT_OPERATION_ID_MIN_LENGTH,
	OFFLINE_DEVICE_ID_MAX_LENGTH,
	OFFLINE_OPERATION_KIND_MAX_LENGTH,
	OFFLINE_SYNC_MAX_BATCH_SIZE
} from '@gauzy/contracts';

/** The largest value the `sequence` column holds. */
const MAX_SEQUENCE = 2_147_483_647;

/** A date and a time with its zone (`Z` or an offset), so the moment does not depend on the server's zone. */
const ZONED_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * No whitespace in a client operation id. A MySQL server without a NO PAD binary collation stores the id under
 * `utf8mb4_bin`, which compares it without its trailing spaces, so `scan-1` and `scan-1 ` would be one id there.
 */
const NO_WHITESPACE = /^\S+$/;

/**
 * PostgreSQL stores no NUL character in a text column or a jsonb document: an id holding one could never be stored or
 * looked up, nor a payload holding one stored.
 */
const NUL = '\u0000';

/**
 * Half of a surrogate pair, which no Unicode text holds. PostgreSQL's jsonb and MySQL's JSON refuse it, so a payload
 * holding one could never be stored, nor the answer naming a client operation id that holds one; a text column stores
 * it as U+FFFD, so two ids that differ only there would be one.
 */
const LONE_SURROGATE = /\p{Cs}/u;

/** Text with no half of a surrogate pair. */
const WELL_FORMED_TEXT = /^\P{Cs}*$/u;

/**
 * How deep a payload may be nested, the payload itself being the first level. MariaDB before 12 refuses a JSON
 * document nested deeper than 32 levels and MySQL one deeper than 100; a payload a few thousand levels deep overflows
 * the call stack of the operation's hash and of the JSON writer. Such a payload could never be stored.
 */
const PAYLOAD_MAX_DEPTH = 32;

/** What the whitespace and NUL checks of a client operation id accept, as the API description states it. */
const CLIENT_OPERATION_ID_PATTERN = '^[^\\s\\u0000]+$';

function NotContainsNul(): PropertyDecorator {
	return NotContains(NUL, { message: '$property must not contain a NUL character' });
}

function IsWellFormedText(): PropertyDecorator {
	return Matches(WELL_FORMED_TEXT, { message: '$property must not contain half of a surrogate pair' });
}

function isUnreadObject(value: unknown, read: WeakSet<object>): value is object {
	if (value === null || typeof value !== 'object') {
		return false;
	}
	return !read.has(value);
}

/**
 * The keys the framework strips from every request body to keep them off object prototypes. A payload holding one is
 * refused rather than stored without it, so the device is told.
 */
const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const NUL_FAULT = 'a NUL character in any text or key';
const LONE_SURROGATE_FAULT = 'half of a surrogate pair in any text or key';
const DEPTH_FAULT = `a value nested deeper than ${PAYLOAD_MAX_DEPTH} levels`;

/** A value of the payload left to read, and its level: the payload itself is the first. */
interface IPendingValue {
	value: unknown;
	depth: number;
}

function textFaultOf(text: string): string | null {
	if (text.includes(NUL)) {
		return NUL_FAULT;
	}
	if (LONE_SURROGATE.test(text)) {
		return LONE_SURROGATE_FAULT;
	}
	return null;
}

function keyFaultOf(key: string): string | null {
	if (PROTOTYPE_KEYS.has(key)) {
		return `the key ${JSON.stringify(key)}`;
	}
	return textFaultOf(key);
}

/** Queues each value of the object, and answers the first of its keys, or its depth, a payload may not hold. */
function queueEntries(object: object, depth: number, pending: IPendingValue[]): string | null {
	const entryDepth = depth + 1;
	for (const [key, entry] of Object.entries(object)) {
		const fault = entryDepth > PAYLOAD_MAX_DEPTH ? DEPTH_FAULT : keyFaultOf(key);
		if (fault) {
			return fault;
		}
		pending.push({ value: entry, depth: entryDepth });
	}
	return null;
}

/**
 * The first thing found at any depth that a payload may not hold: a NUL character or half of a surrogate pair in a
 * text or a key, a key the framework strips, or a value nested too deep to store. The walk keeps its own list of what
 * is left to read and reads each object once, so neither a value nested deeper than the call stack nor a cycle stops it.
 */
function payloadFaultOf(payload: unknown): string | null {
	const pending: IPendingValue[] = [{ value: payload, depth: 1 }];
	const read = new WeakSet<object>();
	while (pending.length > 0) {
		const { value, depth } = pending.pop() as IPendingValue;
		const textFault = typeof value === 'string' ? textFaultOf(value) : null;
		if (textFault) {
			return textFault;
		}
		if (isUnreadObject(value, read)) {
			read.add(value);
			const fault = queueEntries(value, depth, pending);
			if (fault) {
				return fault;
			}
		}
	}
	return null;
}

/** The id is quoted as JSON, so an id holding a space or a NUL reads in the message as it was sent. */
function payloadFaultMessage(args: ValidationArguments): string {
	const operation = args.object as Partial<IOfflineOperationInput>;
	const operationId = JSON.stringify(operation.clientOperationId);
	const fault = payloadFaultOf(args.value) ?? NUL_FAULT;
	return `payload of operation ${operationId} must not contain ${fault}`;
}

/** One action a device captured offline. */
export class OfflineOperationDTO implements IOfflineOperationInput {
	@ApiProperty({
		type: () => String,
		minLength: OFFLINE_CLIENT_OPERATION_ID_MIN_LENGTH,
		maxLength: OFFLINE_CLIENT_OPERATION_ID_MAX_LENGTH,
		pattern: CLIENT_OPERATION_ID_PATTERN,
		description:
			'Made by the device and unique in the tenant, without whitespace, NUL or half of a surrogate pair; the same id sent again is the same operation.'
	})
	@IsString()
	@Length(OFFLINE_CLIENT_OPERATION_ID_MIN_LENGTH, OFFLINE_CLIENT_OPERATION_ID_MAX_LENGTH)
	@Matches(NO_WHITESPACE, { message: 'clientOperationId must not contain spaces or other whitespace' })
	@NotContainsNul()
	@IsWellFormedText()
	readonly clientOperationId: string;

	@ApiProperty({ type: () => String, maxLength: OFFLINE_OPERATION_KIND_MAX_LENGTH, example: 'warehouse.pick' })
	@IsString()
	@IsNotEmpty()
	@MaxLength(OFFLINE_OPERATION_KIND_MAX_LENGTH)
	readonly kind: string;

	@ApiProperty({ type: () => String, description: 'The record the operation works on.' })
	@IsUUID()
	readonly ownerId: ID;

	@ApiProperty({ type: () => Number, minimum: 0, description: 'Position in the device queue.' })
	@IsInt()
	@Min(0)
	@Max(MAX_SEQUENCE)
	readonly sequence: number;

	@ApiPropertyOptional({
		type: () => Object,
		description:
			'What was captured; each kind validates its own. No text or key in it may hold a NUL or half of a surrogate pair, no key may be named __proto__, constructor or prototype, and it is nested at most 32 levels deep, itself included.'
	})
	@IsOptional()
	@IsObject()
	@ValidateBy({
		name: 'payloadIsStorable',
		validator: {
			validate: (payload: unknown) => payloadFaultOf(payload) === null,
			defaultMessage: payloadFaultMessage
		}
	})
	readonly payload?: Record<string, unknown>;

	@ApiProperty({ type: () => String, format: 'date-time', description: 'When the action happened on the device.' })
	@IsDateString({ strict: true })
	@Matches(ZONED_DATE_TIME, { message: 'capturedAt must be a date and time with its time zone' })
	readonly capturedAt: string;
}

/** The operations one device sends in one upload. */
export class OfflineSyncBatchDTO implements IOfflineSyncBatchInput {
	@ApiProperty({
		type: () => String,
		maxLength: OFFLINE_DEVICE_ID_MAX_LENGTH,
		description: 'The device that queued the operations, without NUL or half of a surrogate pair.'
	})
	@IsString()
	@IsNotEmpty()
	@MaxLength(OFFLINE_DEVICE_ID_MAX_LENGTH)
	@NotContainsNul()
	@IsWellFormedText()
	readonly deviceId: string;

	@ApiProperty({ type: () => [OfflineOperationDTO], maxItems: OFFLINE_SYNC_MAX_BATCH_SIZE })
	@IsArray()
	@ArrayMinSize(1)
	@ArrayMaxSize(OFFLINE_SYNC_MAX_BATCH_SIZE)
	@IsObject({ each: true })
	@ValidateNested({ each: true })
	@Type(() => OfflineOperationDTO)
	readonly operations: OfflineOperationDTO[];
}
