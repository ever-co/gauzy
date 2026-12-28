import { Injectable, Logger } from '@nestjs/common';
import { ScheduledJob } from '@gauzy/scheduler';
import { REMINDERS_JOB, REMINDERS_QUEUE_NAME } from './reminder.constants';

/** What the schedule tells the worker about the sweep it asked for. */
export interface IRemindersJob {
	requestedAt: string;
}

/**
 * Asks the queue for one sweep of the due reminders every minute. A `@ScheduledJob` fires only where the scheduler
 * root is enabled, the worker process, so this provider is what the worker hosts; the sweep runs in the API, which
 * hosts what files a notice.
 */
@Injectable()
export class RemindersScheduler {
	private readonly logger = new Logger(RemindersScheduler.name);

	@ScheduledJob({
		name: REMINDERS_JOB,
		description: 'Sends the reminders whose time has come, once each.',
		cron: '0 * * * * *',
		queueName: REMINDERS_QUEUE_NAME,
		queueJobName: REMINDERS_JOB,
		// No retry: the next minute asks again, and a sweep takes up whatever an earlier one left.
		queueJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: 20 },
		preventOverlap: true
	})
	async enqueueSweep(): Promise<IRemindersJob> {
		const requestedAt = new Date().toISOString();
		this.logger.debug(`Queued the reminder sweep at ${requestedAt}`);
		return { requestedAt };
	}
}
