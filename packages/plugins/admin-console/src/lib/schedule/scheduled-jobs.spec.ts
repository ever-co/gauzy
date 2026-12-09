import { SchedulerJobDescriptor } from '@gauzy/scheduler';
import { scheduleOf, toDeclaredJob, toHeartbeatJob } from './scheduled-jobs';

function job(overrides: Partial<SchedulerJobDescriptor>): SchedulerJobDescriptor {
	return {
		id: 'event-outbox.dispatch',
		providerName: 'EventOutboxDispatchScheduler',
		methodName: 'dispatch',
		enabled: true,
		runOnStart: false,
		scheduleType: 'cron',
		executionTarget: 'inline',
		running: false,
		...overrides
	};
}

describe('scheduled jobs, as the console states them', () => {
	it('states a cron job by its expression, an interval as every:<ms>, and nothing for a job run only when asked', () => {
		expect(scheduleOf(job({ cron: '0 */15 * * * *' }))).toBe('0 */15 * * * *');
		expect(scheduleOf(job({ scheduleType: 'interval', intervalMs: 30_000 }))).toBe('every:30000');
		expect(scheduleOf(job({ scheduleType: 'manual' }))).toBeNull();
	});

	it('declares a job for its summary by its id, as the ledger names it, with its schedule only', () => {
		expect(toDeclaredJob(job({ cron: '0 0 * * * *' }))).toEqual({
			jobId: 'event-outbox.dispatch',
			jobName: 'event-outbox.dispatch',
			schedule: '0 0 * * * *'
		});
	});

	it('reports a job in the heartbeat with its queue, whether it is enabled and whether it runs now', () => {
		const queued = job({ cron: '0 * * * * *', queueName: 'event-outbox', executionTarget: 'queue', running: true });

		expect(toHeartbeatJob(queued)).toEqual({
			jobId: 'event-outbox.dispatch',
			jobName: 'event-outbox.dispatch',
			schedule: '0 * * * * *',
			queueName: 'event-outbox',
			enabled: true,
			running: true
		});
		expect(toHeartbeatJob(job({ enabled: false })).queueName).toBeNull();
	});
});
