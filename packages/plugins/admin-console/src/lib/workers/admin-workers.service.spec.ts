/**
 * The workers, plugins and queues reads over seeded heartbeats: the heartbeat service over an in-memory table, a
 * queue reader over stated queues, backlog cards as stated, and whether the deployment runs a queue store as each
 * case states it: the scheduler's own specs cover how that is decided.
 */
jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());
jest.mock('@gauzy/scheduler', () => ({ isSchedulerQueueRootEnabled: jest.fn(() => false) }));

import { Queue } from 'bullmq';
import { AdminProcessKind, IAdminHeartbeatJob } from '@gauzy/contracts';
import { isSchedulerQueueRootEnabled } from '@gauzy/scheduler';
import { InMemoryTypeOrmRepository } from '../testing/in-memory-typeorm.repository';
import { AdminQueueReader } from './admin-queue-reader.service';
import { AdminWorkerHeartbeat } from './admin-worker-heartbeat.entity';
import { AdminWorkerHeartbeatService } from './admin-worker-heartbeat.service';
import { AdminWorkersService } from './admin-workers.service';
import { AdminQueueCountsState, AdminQueueMode, IAdminBacklogCards, IAdminQueueReading } from './admin-workers.types';
import { BacklogCardsService } from './backlog-cards.service';

const NOW = new Date('2026-11-30T09:00:00.000Z');
const BOOTED = new Date('2026-11-30T06:00:00.000Z');

function runsQueueStore(runs: boolean): void {
	jest.mocked(isSchedulerQueueRootEnabled).mockReturnValue(runs);
}

function silentFor(ms: number): Date {
	return new Date(NOW.getTime() - ms);
}

function job(jobId: string, queueName: string | null, running = false): IAdminHeartbeatJob {
	return { jobId, jobName: jobId, schedule: '0 * * * * *', queueName, enabled: true, running };
}

function heartbeat(nodeId: string, lastSeenAt: Date, overrides: Partial<AdminWorkerHeartbeat> = {}) {
	return {
		nodeId,
		processKind: AdminProcessKind.WORKER,
		release: '96.4.0',
		startedAt: BOOTED,
		lastSeenAt,
		jobs: [],
		queues: null,
		plugins: [{ name: 'AdminConsoleSchedulePlugin', enabled: true }],
		tenantId: null,
		organizationId: null,
		...overrides
	} as Partial<AdminWorkerHeartbeat>;
}

/** Marie's installation: one worker reporting on time, one silent for 1:59.999, one silent for exactly 2 minutes. */
const ON_TIME = heartbeat('worker-a:41', silentFor(20_000), {
	jobs: [job('outbox-dispatch', 'event-outbox', true), job('email-retry', 'email-retry')],
	plugins: [
		{ name: 'AdminConsoleSchedulePlugin', enabled: true },
		{ name: 'TaskAutomationsSchedulePlugin', enabled: true }
	]
});
const LATE = heartbeat('worker-b:42', silentFor(119_999), {
	jobs: [job('webhook-retry', 'webhooks'), job('invoice-reminder', null)],
	plugins: null
});
const LOST = heartbeat('worker-c:43', silentFor(120_000), {
	release: null,
	jobs: [job('docs-reconcile', 'docs-processing', true)]
});

const BACKLOG: IAdminBacklogCards = {
	outbox: { pending: 4, failing: 1, oldestAt: new Date('2026-11-30T08:58:00.000Z'), consumers: [] },
	webhooks: { pending: 0, failing: 0, oldestAt: null, endpoints: [] }
};

const COUNTED: IAdminQueueReading = {
	state: AdminQueueCountsState.COUNTED,
	counts: { waiting: 3, active: 1, delayed: 0, completed: 0, failed: 2, oldestWaitingMs: 4_000, perMinute: null }
};

function serviceOver(registered: Record<string, IAdminQueueReading> = {}) {
	const repository = new InMemoryTypeOrmRepository<AdminWorkerHeartbeat>([['nodeId']]);
	repository.seed(LOST, ON_TIME, LATE);
	const heartbeats = new AdminWorkerHeartbeatService(repository as never, {} as never);
	const queues = Object.keys(registered).map((name) => ({ name }) as Queue);
	const reader = {
		registeredQueues: jest.fn(() => queues),
		read: jest.fn(async (queue: Queue) => registered[queue.name])
	};
	const backlog = { read: jest.fn(async () => BACKLOG) };
	const service = new AdminWorkersService(
		heartbeats,
		reader as unknown as AdminQueueReader,
		backlog as unknown as BacklogCardsService
	);
	return { service, reader };
}

describe('AdminWorkersService', () => {
	beforeEach(() => {
		runsQueueStore(false);
	});

	describe('listWorkers', () => {
		it('lists every process, the most recent report first, and reads one silent for 2 minutes as lost', async () => {
			const workers = await serviceOver().service.listWorkers(NOW);

			expect(workers.map(({ nodeId, lost }) => ({ nodeId, lost }))).toEqual([
				{ nodeId: 'worker-a:41', lost: false },
				{ nodeId: 'worker-b:42', lost: false },
				{ nodeId: 'worker-c:43', lost: true }
			]);
		});

		it('keeps the jobs a lost worker reported last, the ones running when it fell silent included', async () => {
			const workers = await serviceOver().service.listWorkers(NOW);

			expect(workers[2]).toEqual({
				nodeId: 'worker-c:43',
				processKind: AdminProcessKind.WORKER,
				release: null,
				startedAt: BOOTED,
				lastSeenAt: silentFor(120_000),
				lost: true,
				jobs: [job('docs-reconcile', 'docs-processing', true)],
				queues: ['docs-processing']
			});
		});

		it('names the queues each process serves from its jobs, a job that runs inline adding none', async () => {
			const workers = await serviceOver().service.listWorkers(NOW);

			expect(workers[0].queues).toEqual(['email-retry', 'event-outbox']);
			expect(workers[1].queues).toEqual(['webhooks']);
		});

		it('reads the same process as lost once the clock passes two minutes of silence', async () => {
			const { service } = serviceOver();

			const oneMillisecondLater = new Date(NOW.getTime() + 1);
			const workers = await service.listWorkers(oneMillisecondLater);

			expect(workers.find((worker) => worker.nodeId === 'worker-b:42').lost).toBe(true);
		});
	});

	describe('listPlugins', () => {
		it('lists the plugins of the live processes only, as each reported them', async () => {
			const processes = await serviceOver().service.listPlugins(NOW);

			expect(processes).toEqual([
				{
					nodeId: 'worker-a:41',
					processKind: AdminProcessKind.WORKER,
					release: '96.4.0',
					lastSeenAt: silentFor(20_000),
					plugins: [
						{ name: 'AdminConsoleSchedulePlugin', enabled: true },
						{ name: 'TaskAutomationsSchedulePlugin', enabled: true }
					]
				},
				{
					nodeId: 'worker-b:42',
					processKind: AdminProcessKind.WORKER,
					release: '96.4.0',
					lastSeenAt: silentFor(119_999),
					plugins: []
				}
			]);
		});
	});

	describe('readQueues', () => {
		it('answers inline mode with no queue and the backlog cards, reading no queue store, without a queue store', async () => {
			const { service, reader } = serviceOver({ 'event-outbox': COUNTED });

			const queues = await service.readQueues(NOW);

			expect(queues).toEqual({ mode: AdminQueueMode.INLINE, readAt: NOW, queues: [], backlog: BACKLOG });
			expect(reader.registeredQueues).not.toHaveBeenCalled();
			expect(reader.read).not.toHaveBeenCalled();
		});

		it("counts the API's queues, and answers a queue only a live worker serves as unknown, not zero", async () => {
			runsQueueStore(true);
			const unreachable = { state: AdminQueueCountsState.UNREACHABLE, counts: null };
			const { service, reader } = serviceOver({
				'event-outbox': COUNTED,
				webhooks: unreachable,
				idempotency: COUNTED
			});

			const queues = await service.readQueues(NOW);

			expect(queues.mode).toBe(AdminQueueMode.QUEUED);
			expect(queues.readAt).toBe(NOW);
			expect(queues.backlog).toBe(BACKLOG);
			expect(queues.queues).toEqual([
				{
					name: 'email-retry',
					servedBy: ['worker-a:41'],
					state: AdminQueueCountsState.NOT_VISIBLE,
					counts: null
				},
				{ name: 'event-outbox', servedBy: ['worker-a:41'], ...COUNTED },
				{ name: 'idempotency', servedBy: [], ...COUNTED },
				{ name: 'webhooks', servedBy: ['worker-b:42'], ...unreachable }
			]);
			expect(reader.read).toHaveBeenCalledTimes(3);
		});

		it('leaves out a queue that only a lost worker served', async () => {
			runsQueueStore(true);

			const queues = await serviceOver().service.readQueues(NOW);

			expect(queues.queues.map((queue) => queue.name)).not.toContain('docs-processing');
		});
	});
});
