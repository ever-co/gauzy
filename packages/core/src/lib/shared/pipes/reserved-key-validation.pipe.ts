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

/** The value under the name the route reads it by, so a refusal's path starts where the request put the value. */
function underParameterName(value: unknown, name: string | undefined): unknown {
	if (name === undefined) {
		return value;
	}
	return { [name]: value };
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
		const reached = underParameterName(value, metadata.data);
		const found = findReservedDataKey(reached, this.droppedKeys());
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
