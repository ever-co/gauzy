/**
 * A scheduled tick recorded under DB_ORM=mikro-orm, through the worker's ledger adapter, outside any request.
 *
 * The worker runs its schedules on timers, never in a MikroORM request context, and MikroORM refuses its global
 * EntityManager there (`allowGlobalContext: false`, its default, which the worker keeps under DB_ORM=mikro-orm). The
 * ledger's insert of an attempt or of a skipped tick (`JobExecutionService.create`, then the repository's
 * `persistAndFlush`) is refused that way, and so is the close of an attempt, which reads the run before it updates it
 * (`JobExecutionService.finishRun`). The ledger stands in here with writes that go through the platform's MikroORM
 * harness as those calls do: refused on the global EntityManager, written on a context's own fork.
 */
jest.mock('uuid', () => {
	let counter = 0;
	return { v4: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}` };
});
jest.mock('@gauzy/core', () => ({
	JobExecutionService: class JobExecutionService {},
	runInMikroOrmContext: jest.requireActual('@gauzy/core/src/lib/core/context/mikro-orm-context').runInMikroOrmContext
}));

import { Logger } from '@nestjs/common';
import { EntityManager, RequestContext } from '@mikro-orm/core';
import { SchedulerService } from '@gauzy/scheduler';
import { DiscoveredScheduledJob } from '@gauzy/scheduler/src/lib/interfaces/discovered-scheduled-job.interface';
import { ResolvedSchedulerModuleOptions } from '@gauzy/scheduler/src/lib/interfaces/scheduler-module-options.interface';
import { SchedulerJobRunnerService } from '@gauzy/scheduler/src/lib/services/scheduler-job-runner.service';
import {
	IMikroOrmOutsideRequest,
	mikroOrmOutsideRequest
} from '@gauzy/core/src/lib/core/testing/mikro-orm-outside-request';
import { SchedulerLedgerBootstrap } from './scheduler-ledger.bootstrap';

const JOB = 'event-outbox.dispatch';

const moduleOptions = {
	enabled: true,
	enableQueueing: false,
	defaultQueueName: 'worker-default',
	logRegisteredJobs: false,
	defaultJobOptions: { enabled: true, preventOverlap: true, retries: 0, retryDelayMs: 0, maxRandomDelayMs: 0 }
} as ResolvedSchedulerModuleOptions;

/** The outbox dispatch, ticked by its timer, with a handler the case controls. */
function outboxDispatch(handler: () => Promise<unknown>): DiscoveredScheduledJob {
	return {
		id: JOB,
		providerName: 'EventOutboxDispatchScheduler',
		methodName: 'dispatch',
		options: {
			enabled: true,
			runOnStart: false,
			preventOverlap: true,
			retries: 0,
			retryDelayMs: 0,
			maxRandomDelayMs: 0
		},
		handler
	};
}

/**
 * The ledger as the adapter calls it: the insert of an attempt and of a skipped tick, and the close of an attempt
 * (a read of the run, then its update), each go through MikroORM's global EntityManager as the ledger's service does.
 */
function mikroOrmLedger(mikroOrm: IMikroOrmOutsideRequest) {
	const inserts: EntityManager[] = [];
	const closes: string[] = [];
	return {
		inserts,
		closes,
		beginRun: jest.fn(async () => {
			inserts.push(await mikroOrm.write());
			return { id: `run-${inserts.length}` };
		}),
		finishRun: jest.fn(async (id: string) => {
			await mikroOrm.write();
			closes.push(id);
			return { id };
		}),
		recordSkippedOverlap: jest.fn(async () => {
			inserts.push(await mikroOrm.write());
			return { id: `skip-${inserts.length}` };
		})
	};
}

/** One process's scheduler with the worker's ledger adapter attached, as the worker boots it. */
function workerScheduler(
	job: DiscoveredScheduledJob,
	ledger: ReturnType<typeof mikroOrmLedger>,
	mikroOrm: IMikroOrmOutsideRequest
) {
	const queueService = { enqueue: async () => undefined } as never;
	const runner = new SchedulerJobRunnerService(moduleOptions, queueService);
	const registry = { getById: () => job, getAll: () => [job] };
	const scheduler = new SchedulerService(registry as never, runner, queueService);
	new SchedulerLedgerBootstrap(scheduler, ledger as never, mikroOrm.orm).onApplicationBootstrap();
	return runner;
}

describe('SchedulerLedgerBootstrap under DB_ORM=mikro-orm', () => {
	const originalOrm = process.env.DB_ORM;
	let mikroOrm: IMikroOrmOutsideRequest;
	let ledgerErrors: jest.SpyInstance;

	beforeEach(async () => {
		mikroOrm = await mikroOrmOutsideRequest();
		ledgerErrors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		for (const level of ['log', 'warn', 'debug'] as const) {
			jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
		}
	});

	afterEach(async () => {
		if (originalOrm === undefined) {
			delete process.env.DB_ORM;
		} else {
			process.env.DB_ORM = originalOrm;
		}
		jest.restoreAllMocks();
		await mikroOrm.close();
	});

	it('records a scheduled tick, each ledger write in a MikroORM request context of its own', async () => {
		process.env.DB_ORM = 'mikro-orm';
		const ledger = mikroOrmLedger(mikroOrm);
		const contextsOfTheJob: Array<EntityManager | undefined> = [];
		const job = outboxDispatch(async () => {
			contextsOfTheJob.push(RequestContext.getEntityManager());
		});
		const runner = workerScheduler(job, ledger, mikroOrm);

		await runner.execute(job);
		await runner.execute(job);

		expect(ledgerErrors).not.toHaveBeenCalled();
		expect(ledger.closes).toEqual(['run-1', 'run-2']);
		// Two attempts opened and two closed, each write in a context of its own.
		expect(await mikroOrm.rows()).toBe(4);
		expect(ledger.inserts[0]).not.toBe(ledger.inserts[1]);
		expect(ledger.inserts).not.toContain(mikroOrm.orm.em);
		// The job's own work runs outside the ledger's contexts, as a scheduled tick always has.
		expect(contextsOfTheJob).toEqual([undefined, undefined]);
	});

	it('records a skipped tick in a context of its own', async () => {
		process.env.DB_ORM = 'mikro-orm';
		const ledger = mikroOrmLedger(mikroOrm);
		let release: () => void = () => undefined;
		const inFlight = new Promise<void>((resolve) => {
			release = resolve;
		});
		const job = outboxDispatch(() => inFlight);
		const runner = workerScheduler(job, ledger, mikroOrm);

		const first = runner.execute(job);
		await new Promise((resolve) => setImmediate(resolve));
		await runner.execute(job);
		release();
		await first;

		expect(ledgerErrors).not.toHaveBeenCalled();
		expect(ledger.recordSkippedOverlap).toHaveBeenCalledTimes(1);
		// The attempt opened, the skipped tick, and the attempt closed.
		expect(ledger.closes).toEqual(['run-1']);
		expect(await mikroOrm.rows()).toBe(3);
	});

	it('opens no MikroORM context under TypeORM, and records the tick as before', async () => {
		process.env.DB_ORM = 'typeorm';
		const opened = jest.spyOn(RequestContext, 'create');
		const ledger = {
			beginRun: jest.fn(async () => ({ id: 'run-1' })),
			finishRun: jest.fn(async (id: string) => ({ id })),
			recordSkippedOverlap: jest.fn(async () => ({ id: 'skip-1' }))
		};
		const job = outboxDispatch(async () => undefined);
		const queueService = { enqueue: async () => undefined } as never;
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);
		const scheduler = new SchedulerService({ getById: () => job } as never, runner, queueService);
		new SchedulerLedgerBootstrap(scheduler, ledger as never, mikroOrm.orm).onApplicationBootstrap();

		await runner.execute(job);

		expect(opened).not.toHaveBeenCalled();
		expect(ledger.beginRun).toHaveBeenCalledWith(expect.objectContaining({ jobId: JOB, attemptCount: 1 }));
		expect(ledger.finishRun).toHaveBeenCalledWith('run-1', expect.objectContaining({ attemptCount: 1 }));
	});
});
