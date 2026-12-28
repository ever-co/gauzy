import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { redactDatabaseError } from '@gauzy/core';
import { QueueJobHandler, QueueWorker, QueueWorkerHost } from '@gauzy/scheduler';
import { Job } from 'bullmq';
import { ReminderDeliveryService } from './reminder-delivery.service';
import { REMINDERS_INTERVAL_MS, REMINDERS_JOB, REMINDERS_QUEUE_NAME } from './reminder.constants';
import { IRemindersJob } from './reminders.scheduler';

/** Runs the sweep the worker's schedule queued. One that could not run at all is raised, so the queue records it. */
@Injectable()
@QueueWorker(REMINDERS_QUEUE_NAME)
export class RemindersWorker extends QueueWorkerHost {
	private readonly logger = new Logger(RemindersWorker.name);

	constructor(private readonly deliveries: ReminderDeliveryService) {
		super();
	}

	@QueueJobHandler(REMINDERS_JOB)
	async handleSweep(job: Job<IRemindersJob>): Promise<void> {
		try {
			await this.deliveries.sweep();
		} catch (error) {
			this.logger.error(
				`The reminder sweep requested at ${job.data?.requestedAt ?? 'an unrecorded moment'} failed`,
				redactDatabaseError(error)
			);
			throw error;
		}
	}
}

/**
 * Without a queue root (a single container, no Redis) nothing enqueues the sweep, so the API runs it on a timer of its
 * own, every minute. The timer does not keep the process alive.
 */
@Injectable()
export class RemindersTimer implements OnApplicationBootstrap, OnModuleDestroy {
	private readonly logger = new Logger(RemindersTimer.name);
	private timer?: NodeJS.Timeout;
	private isRunning = false;

	constructor(private readonly deliveries: ReminderDeliveryService) {}

	onApplicationBootstrap(): void {
		this.timer = setInterval(() => void this.tick(), REMINDERS_INTERVAL_MS);
		this.timer.unref?.();
	}

	onModuleDestroy(): void {
		clearInterval(this.timer);
		this.timer = undefined;
	}

	/** One sweep, never two at once in this process; after a failure the next tick tries again. */
	async tick(): Promise<void> {
		if (this.isRunning) {
			return;
		}
		this.isRunning = true;
		try {
			await this.deliveries.sweep();
		} catch (error) {
			this.logger.warn('The reminder sweep failed; the next minute tries again:', redactDatabaseError(error));
		} finally {
			this.isRunning = false;
		}
	}
}
