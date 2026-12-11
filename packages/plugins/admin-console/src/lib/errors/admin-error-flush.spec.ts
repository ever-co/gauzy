/**
 * The flush writes the sink's buffer while a tenant uses the console, and nothing at all while none does: the sink
 * takes no server error then, and what waits is dropped unwritten. Whether a tenant uses the console is read once a
 * minute, and at once when occurrences wait while the last read said none does.
 *
 * `@gauzy/core` is the kernel's CRUD base and the few parts the services and the scrubber use: its barrel boots the
 * whole application graph.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('../testing/job-services-core').jobServicesCore(),
	...jest.requireActual('@gauzy/core/src/lib/core/errors/database-error')
}));

import { HttpException, Logger } from '@nestjs/common';
import { EntityManager } from '@mikro-orm/core';
import { IHttpErrorOccurrence } from '@gauzy/core';
import {
	IMikroOrmOutsideRequest,
	mikroOrmOutsideRequest
} from '@gauzy/core/src/lib/core/testing/mikro-orm-outside-request';
import { AdminConsoleUsage } from '../schedule/admin-console-usage';
import { ADMIN_ERROR_CAPTURE_ENV } from './admin-error-capture-switch';
import { AdminErrorFlush, ERROR_USAGE_CHECK_MS } from './admin-error-flush';
import { AdminErrorLogWriter } from './admin-error-log.writer';
import { IAdminErrorOccurrenceDraft } from './admin-errors.types';
import { ErrorOccurrenceSink } from './error-occurrence.sink';

const ACME = '11111111-1111-4111-8111-111111111111';

function serverError(): IHttpErrorOccurrence {
	return {
		occurredAt: new Date('2026-12-07T09:00:00.000Z'),
		httpStatus: 500,
		error: new HttpException('Report failed', 500),
		method: 'GET',
		route: '/api/reports/:id',
		path: '/api/reports/9d0f3c55-2b1e-4c4e-8f3a-6a7b8c9d0e1f',
		params: { id: '9d0f3c55-2b1e-4c4e-8f3a-6a7b8c9d0e1f' },
		traceId: null,
		tenantId: ACME,
		organizationId: null,
		userId: null
	};
}

/** A server error as a sink takes it, which is how the worker's half hands a failure in. */
function draftOf(occurrence: IHttpErrorOccurrence): IAdminErrorOccurrenceDraft {
	const taking = new ErrorOccurrenceSink();
	taking.takeHttpErrors(true);
	taking.recordHttpError(occurrence);
	const [draft] = taking.drain();
	return draft;
}

/** Whether a tenant uses the console, as the reads answer it, with the number of reads. */
class UsageReads {
	on = false;
	reads = 0;
	readsFail = false;
	private answer = false;
	private failing = false;

	answerFromNowOn(on: boolean): void {
		this.answer = on;
	}

	isOn(): boolean {
		return this.on;
	}

	lastReadFailed(): boolean {
		return this.failing;
	}

	/** A failed read keeps the last answer, as the usage reader does. */
	async refresh(): Promise<boolean> {
		this.reads += 1;
		this.failing = this.readsFail;
		if (!this.readsFail) {
			this.on = this.answer;
		}
		return this.on;
	}
}

/** The drafts each write was given. */
class RecordedWrites {
	readonly batches: IAdminErrorOccurrenceDraft[][] = [];

	async write(drafts: readonly IAdminErrorOccurrenceDraft[]): Promise<void> {
		this.batches.push([...drafts]);
	}
}

describe('AdminErrorFlush', () => {
	const capture = process.env[ADMIN_ERROR_CAPTURE_ENV];
	let now: number;
	let sink: ErrorOccurrenceSink;
	let usage: UsageReads;
	let writes: RecordedWrites;

	const flushOf = () =>
		new AdminErrorFlush(sink, usage as unknown as AdminConsoleUsage, writes as unknown as AdminErrorLogWriter);

	beforeEach(() => {
		now = Date.parse('2026-12-07T09:00:00.000Z');
		jest.spyOn(Date, 'now').mockImplementation(() => now);
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		process.env[ADMIN_ERROR_CAPTURE_ENV] = 'true';
		sink = new ErrorOccurrenceSink();
		usage = new UsageReads();
		writes = new RecordedWrites();
	});

	afterEach(() => {
		if (capture === undefined) {
			delete process.env[ADMIN_ERROR_CAPTURE_ENV];
		} else {
			process.env[ADMIN_ERROR_CAPTURE_ENV] = capture;
		}
		jest.restoreAllMocks();
	});

	it('never runs, reads or writes while the deployment has not switched capture on, a tenant using the console', async () => {
		delete process.env[ADMIN_ERROR_CAPTURE_ENV];
		sink = new ErrorOccurrenceSink();
		usage.answerFromNowOn(true);
		const flush = flushOf();

		flush.onApplicationBootstrap();
		await flush.flush();
		sink.recordHttpError(serverError());
		sink.take(() => draftOf(serverError()));
		await flush.flush();
		await flush.onModuleDestroy();

		expect(usage.reads).toBe(0);
		expect(sink.size()).toBe(0);
		expect(writes.batches).toEqual([]);
	});

	it('takes and writes nothing while no tenant uses the console', async () => {
		const flush = flushOf();

		await flush.flush();
		sink.recordHttpError(serverError());
		await flush.flush();

		expect(sink.size()).toBe(0);
		expect(writes.batches).toEqual([]);
		expect(usage.reads).toBe(1);
	});

	it('writes what the sink took once a tenant uses the console, and empties the buffer', async () => {
		usage.answerFromNowOn(true);
		const flush = flushOf();
		await flush.flush();

		sink.recordHttpError(serverError());
		sink.recordHttpError(serverError());
		await flush.flush();

		expect(writes.batches).toHaveLength(1);
		expect(writes.batches[0]).toHaveLength(2);
		expect(writes.batches[0][0].occurrence.tenantId).toBe(ACME);
		expect(sink.size()).toBe(0);
	});

	it('reads whether a tenant uses the console once a minute, not on every pass', async () => {
		const flush = flushOf();

		await flush.flush();
		now += ERROR_USAGE_CHECK_MS - 1;
		await flush.flush();
		expect(usage.reads).toBe(1);

		usage.answerFromNowOn(true);
		now += 1;
		await flush.flush();
		expect(usage.reads).toBe(2);

		sink.recordHttpError(serverError());
		await flush.flush();
		expect(writes.batches).toHaveLength(1);
	});

	it('stops taking server errors, and drops what waits unwritten, once no tenant uses the console', async () => {
		usage.answerFromNowOn(true);
		const flush = flushOf();
		await flush.flush();
		sink.recordHttpError(serverError());

		usage.answerFromNowOn(false);
		now += ERROR_USAGE_CHECK_MS;
		await flush.flush();
		sink.recordHttpError(serverError());

		expect(writes.batches).toEqual([]);
		expect(sink.size()).toBe(0);
	});

	it('reads again at once when failures were handed in while the last read said no tenant uses the console', async () => {
		const flush = flushOf();
		await flush.flush();
		const failure = draftOf(serverError());

		usage.answerFromNowOn(true);
		sink.take(() => failure);
		await flush.flush();

		expect(usage.reads).toBe(2);
		expect(writes.batches).toEqual([[failure]]);
	});

	it('keeps the failures that wait while the read fails, and writes them once a read says a tenant uses the console', async () => {
		usage.readsFail = true;
		const flush = flushOf();
		await flush.flush();
		const failure = draftOf(serverError());

		sink.take(() => failure);
		await flush.flush();
		const keptWhileFailing = sink.size();
		usage.readsFail = false;
		usage.answerFromNowOn(true);
		await flush.flush();

		expect(keptWhileFailing).toBe(1);
		expect(writes.batches).toEqual([[failure]]);
	});

	describe('under DB_ORM=mikro-orm', () => {
		const originalOrm = process.env.DB_ORM;
		let mikroOrm: IMikroOrmOutsideRequest;

		beforeEach(async () => {
			mikroOrm = await mikroOrmOutsideRequest();
			process.env.DB_ORM = 'mikro-orm';
		});

		afterEach(async () => {
			if (originalOrm === undefined) {
				delete process.env.DB_ORM;
			} else {
				process.env.DB_ORM = originalOrm;
			}
			await mikroOrm.close();
		});

		it('writes in a MikroORM request context of its own', async () => {
			const managers: EntityManager[] = [];
			const contextWrites = { write: async () => void managers.push(await mikroOrm.write()) };
			usage.answerFromNowOn(true);
			const flush = new AdminErrorFlush(
				sink,
				usage as unknown as AdminConsoleUsage,
				contextWrites as unknown as AdminErrorLogWriter,
				mikroOrm.orm
			);
			await flush.flush();
			sink.recordHttpError(serverError());

			await flush.flush();

			expect(managers).toHaveLength(1);
			expect(managers).not.toContain(mikroOrm.orm.em);
		});
	});
});
