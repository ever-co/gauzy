import { ArgumentMetadata, Injectable, ValidationPipe } from '@nestjs/common';
import {
	findReservedDataKey,
	isReservedDataKey,
	ReservedKeyFilter,
	reservedKeyRefusal
} from '../../bootstrap/reserved-data-keys';

/** The framework pipe adds `forbidUnknownValues: false` to the validator options it is given. */
const VALIDATOR_OPTIONS_SET_BY_THE_PIPE = 1;

/** Keys the framework pipe deletes from a value whatever they hold, before it validates it. */
const KEYS_DELETED_WHATEVER_THEIR_VALUE: ReadonlySet<string> = new Set(['__proto__', 'prototype']);

/**
 * The keys lost by a pipe that hands the route the value as sent: the framework pipe deletes `__proto__` and
 * `prototype` from it, and `constructor` when it holds a value, since it reads an empty one as missing.
 */
function isDeletedBeforeValidation(key: string, holder: Readonly<Record<string, unknown>>): boolean {
	if (KEYS_DELETED_WHATEVER_THEIR_VALUE.has(key)) {
		return true;
	}
	const isConstructor = key === 'constructor';
	return isConstructor && Boolean(holder[key]);
}

/** Objects a pipe built around the value sent, with the key it put that value under. */
const KEY_OF_SENT_VALUE_BY_WRAPPER = new WeakMap<object, string>();

/**
 * Tells the reserved key pipe that a pipe ahead of it built `wrapper` around the value sent, under `key`, so a refusal
 * names a key by its path in what was sent. A value sent with a key of the same name is never taken for a wrapper.
 */
export function recordSentValueWrapper(wrapper: object, key: string): void {
	KEY_OF_SENT_VALUE_BY_WRAPPER.set(wrapper, key);
}

/** The value as sent: the one a pipe ahead wrapped, or the value itself when none did. */
function sentValueOf(value: unknown): unknown {
	const isObject = typeof value === 'object' && value !== null;
	if (!isObject) {
		return value;
	}
	const key = KEY_OF_SENT_VALUE_BY_WRAPPER.get(value);
	if (key === undefined) {
		return value;
	}
	return (value as Record<string, unknown>)[key];
}

/**
 * The framework's validation pipe, which refuses with a 400 a key named `toString`, `valueOf`, `hasOwnProperty`,
 * `constructor`, `prototype` or `__proto__` that it would otherwise drop without a word. Every key it keeps is kept as
 * before, and everything else it does is unchanged.
 *
 * Only a value the pipe validates against a class loses keys. A pipe that hands the route the object it builds (with
 * `transform`, or with any validator option such as `whitelist`) loses all six names at any depth: it deletes
 * `constructor`, `prototype` and `__proto__` first, and the object builder (class-transformer 0.5.1) leaves out
 * `toString`, `valueOf` and `hasOwnProperty`. A pipe that hands back the value as sent loses only the keys it deletes.
 * A value it does not validate (an untyped body, a list, a custom decorator's value) loses none.
 */
@Injectable()
export class ReservedKeyValidationPipe extends ValidationPipe {
	override async transform(value: unknown, metadata: ArgumentMetadata): ReturnType<ValidationPipe['transform']> {
		this.refuseKeyItWouldDrop(value, metadata);
		return super.transform(value, metadata);
	}

	private refuseKeyItWouldDrop(value: unknown, metadata: ArgumentMetadata): void {
		if (!this.validatesAgainstClass(metadata)) {
			return;
		}
		const sent = sentValueOf(value);
		const found = findReservedDataKey(sent, this.droppedKeys(), metadata.data);
		if (found) {
			throw reservedKeyRefusal(found, metadata.type);
		}
	}

	/** The test the framework pipe starts with: it validates a value only against a class it does not leave alone. */
	private validatesAgainstClass(metadata: ArgumentMetadata): boolean {
		const metatype = this.expectedType ?? metadata.metatype;
		if (!metatype) {
			return false;
		}
		return this.toValidate({ ...metadata, metatype });
	}

	private droppedKeys(): ReservedKeyFilter {
		if (this.handsBackBuiltObject()) {
			return isReservedDataKey;
		}
		return isDeletedBeforeValidation;
	}

	/** The framework pipe hands back the value as sent unless it transforms or was given a validator option. */
	private handsBackBuiltObject(): boolean {
		const hasValidatorOption = Object.keys(this.validatorOptions).length > VALIDATOR_OPTIONS_SET_BY_THE_PIPE;
		return this.isTransformEnabled || hasValidatorOption;
	}
}
