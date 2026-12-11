import { Injectable, Logger } from '@nestjs/common';
import { AdminErrorKind } from '@gauzy/contracts';
import { IErrorOccurrenceSink, IHttpErrorOccurrence } from '@gauzy/core';
import { releaseOf } from '../common/process-release';
import { isAdminErrorCaptureEnabled } from './admin-error-capture-switch';
import { IAdminErrorOccurrenceDraft } from './admin-errors.types';
import { errorOccurrenceDraftOf } from './error-occurrence-draft';
import { IScrubbedRequest, scrubError, scrubRequest } from './error-scrubber';

/** How many occurrences wait for the next flush at most; the ones that come while it is full are dropped. */
export const ERROR_BUFFER_CAPACITY = 1_000;

/** The longest trace id the occurrence keeps. */
const TRACE_ID_LENGTH = 64;

/** How many drops in a row are logged as one line. */
const DROPS_PER_LOG_LINE = 1_000;

/** The method and route a group of HTTP errors names. */
function routeOf(request: IScrubbedRequest): string | null {
	if (!request.path) {
		return null;
	}
	if (!request.method) {
		return request.path;
	}
	return `${request.method} ${request.path}`;
}

/** An HTTP error, scrubbed, fingerprinted and ready for the buffer. */
function httpErrorDraftOf(occurrence: IHttpErrorOccurrence, release: string | null): IAdminErrorOccurrenceDraft {
	const request = scrubRequest(occurrence);
	return errorOccurrenceDraftOf(AdminErrorKind.HTTP, scrubError(occurrence.error), routeOf(request), {
		occurredAt: occurrence.occurredAt,
		traceId: occurrence.traceId?.slice(0, TRACE_ID_LENGTH) || null,
		tenantId: occurrence.tenantId,
		organizationId: occurrence.organizationId,
		userId: occurrence.userId,
		httpStatus: occurrence.httpStatus,
		method: request.method,
		path: request.path,
		recordType: request.recordType,
		recordId: request.recordId,
		jobExecutionId: null,
		deadLetterId: null,
		release
	});
}

/**
 * The error log's sink, bound to `ERROR_OCCURRENCE_SINK`: the global filters hand it each server error once the reply
 * is written, and the worker's half hands it each failed run and dead letter.
 *
 * Unless the deployment sets `GAUZY_ADMIN_ERROR_CAPTURE_ENABLED=true`, read once at boot, it takes nothing at all,
 * whatever the tenants' toggles say: one tenant's toggle must not start writes of every tenant's errors.
 *
 * While no tenant uses the console, as the flush last read it, a server error is not even looked at. Otherwise taking
 * it is all the sink does on the request's turn: it scrubs the error and the request facts, fingerprints the error and
 * adds it to an in-memory buffer, and never reads or writes the database. The buffer holds
 * {@link ERROR_BUFFER_CAPACITY} occurrences; while it is full, an occurrence is dropped and counted. The flush writes
 * the buffer every five seconds while a tenant uses the console, and empties it without writing while none does.
 * Nothing it does throws: an error it cannot take is counted with the drops.
 */
@Injectable()
export class ErrorOccurrenceSink implements IErrorOccurrenceSink {
	private readonly logger = new Logger(ErrorOccurrenceSink.name);
	private readonly release = releaseOf(process.env);
	private readonly capturing = isAdminErrorCaptureEnabled(process.env, (message) => this.logger.warn(message));
	private buffer: IAdminErrorOccurrenceDraft[] = [];
	private droppedCount = 0;
	private takingHttpErrors = false;

	/** Takes a server error the filters answered, while a tenant uses the console. Never throws. */
	recordHttpError(occurrence: IHttpErrorOccurrence): void {
		if (!this.capturing || !this.takingHttpErrors) {
			return;
		}
		this.take(() => httpErrorDraftOf(occurrence, this.release));
	}

	/** Whether the deployment switched capture on: without it, nothing is taken, read or written. */
	isCapturing(): boolean {
		return this.capturing;
	}

	/** Whether the server errors are taken: whether a tenant uses the console, as the flush last read it. */
	takeHttpErrors(taking: boolean): void {
		this.takingHttpErrors = taking;
	}

	/**
	 * Takes an occurrence another source scrubbed and fingerprinted: a failed run, a dead letter. Never throws.
	 *
	 * @param draft Builds the occurrence; not called while the buffer is full.
	 */
	take(draft: () => IAdminErrorOccurrenceDraft): void {
		if (!this.capturing) {
			return;
		}
		if (this.buffer.length >= ERROR_BUFFER_CAPACITY) {
			this.noteDrop();
			return;
		}
		try {
			this.buffer.push(draft());
		} catch {
			this.noteDrop();
		}
	}

	/** Every occurrence waiting, taken out of the buffer, oldest first. */
	drain(): IAdminErrorOccurrenceDraft[] {
		const drained = this.buffer;
		this.buffer = [];
		return drained;
	}

	/** How many occurrences wait for the next flush. */
	size(): number {
		return this.buffer.length;
	}

	/** How many occurrences this process dropped since it started. */
	dropped(): number {
		return this.droppedCount;
	}

	/** The release this process runs, which each occurrence it takes is recorded in. */
	currentRelease(): string | null {
		return this.release;
	}

	private noteDrop(): void {
		this.droppedCount += 1;
		const isFirstOfLine = this.droppedCount % DROPS_PER_LOG_LINE === 1;
		if (isFirstOfLine) {
			this.logger.warn(`The error log dropped an occurrence (${this.droppedCount} so far): its buffer is full.`);
		}
	}
}
