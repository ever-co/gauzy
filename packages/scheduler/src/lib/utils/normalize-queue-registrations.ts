import { RegisterQueueOptions } from '@nestjs/bullmq';
import { DEFAULT_QUEUE_JOB_OPTIONS } from '../constants/queue-job-retention';
import { SchedulerQueueRegistration } from '../interfaces/scheduler-feature-options.interface';

const DEFAULT_QUEUE_NAME = 'default';

export function normalizeQueueRegistrations(queueRegistrations: SchedulerQueueRegistration[]): RegisterQueueOptions[] {
	const queueMap = new Map<string, RegisterQueueOptions>();

	for (const registration of queueRegistrations) {
		const option: RegisterQueueOptions =
			typeof registration === 'string' ? { name: registration } : { ...registration };
		const queueName = normalizeQueueName(option.name);
		queueMap.set(queueName, {
			...option,
			// Nest replaces the root's default job options with the queue's own instead of merging them, so a queue that
			// only sets `attempts` would lose the retention and keep every finished job again.
			...(option.defaultJobOptions && {
				defaultJobOptions: { ...DEFAULT_QUEUE_JOB_OPTIONS, ...option.defaultJobOptions }
			}),
			name: queueName
		});
	}

	return Array.from(queueMap.values());
}

export function normalizeQueueName(name?: string): string {
	const queueName = name?.trim() ?? DEFAULT_QUEUE_NAME;
	if (!queueName) {
		throw new Error('Queue name cannot be empty.');
	}
	return queueName;
}
