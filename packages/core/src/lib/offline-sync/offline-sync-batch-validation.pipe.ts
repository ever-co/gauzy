import { ArgumentMetadata, Injectable, ValidationPipe } from '@nestjs/common';
import { OfflineSyncBatchDTO } from './dto';

/** An object of the body, as the device sent it. */
type SentRecord = Record<string, unknown>;

function isSentRecord(value: unknown): value is SentRecord {
	const isObject = value !== null && typeof value === 'object';
	return isObject && !Array.isArray(value);
}

function operationsOf(body: unknown): unknown[] {
	if (!isSentRecord(body)) {
		return [];
	}
	const operations = body.operations;
	if (!Array.isArray(operations)) {
		return [];
	}
	return operations;
}

function payloadOf(operation: unknown): unknown {
	if (!isSentRecord(operation)) {
		return undefined;
	}
	return operation.payload;
}

function withoutPayload(operation: unknown): unknown {
	if (!isSentRecord(operation)) {
		return operation;
	}
	const rest: SentRecord = { ...operation };
	delete rest.payload;
	return rest;
}

/** A copy of the body whose operations carry no payload; the body itself is left as it was sent. */
function withoutPayloads(body: unknown): unknown {
	const operations = operationsOf(body);
	if (operations.length === 0) {
		return body;
	}
	return { ...(body as SentRecord), operations: operations.map(withoutPayload) };
}

function restorePayloads(batch: OfflineSyncBatchDTO, payloads: unknown[]): void {
	batch.operations.forEach((operation, index) => {
		const payload = payloads[index];
		if (payload === undefined) {
			return;
		}
		const writable = operation as { payload?: unknown };
		writable.payload = payload;
	});
}

/**
 * Validates an upload, and hands it on, with each payload exactly as the device sent it. The framework's pipe removes
 * the `constructor`, `prototype` and `__proto__` keys of a body and rebuilds each of its objects, which drops keys a
 * device captured, so the body is first validated without its payloads, then again with them: the payload checks
 * read the payload as it was sent, and refuse one holding a key the framework would have removed.
 */
@Injectable()
export class OfflineSyncBatchValidationPipe extends ValidationPipe {
	constructor() {
		super({ transform: true, whitelist: true });
	}

	async transform(value: unknown, metadata: ArgumentMetadata): Promise<unknown> {
		const payloads = operationsOf(value).map(payloadOf);
		const batch: OfflineSyncBatchDTO = await super.transform(withoutPayloads(value), metadata);
		restorePayloads(batch, payloads);
		const errors = await this.validate(batch, this.validatorOptions);
		if (errors.length > 0) {
			throw await this.exceptionFactory(errors);
		}
		return batch;
	}
}
