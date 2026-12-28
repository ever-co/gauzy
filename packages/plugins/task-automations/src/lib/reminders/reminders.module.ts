import { Module } from '@nestjs/common';
import { EmployeeNotificationModule } from '@gauzy/core';
import { isSchedulerQueueRootEnabled, SchedulerModule } from '@gauzy/scheduler';
import { ReminderDeliveryService } from './reminder-delivery.service';
import { ReminderPeople } from './reminder-people';
import { ReminderRecords } from './reminder-records';
import { REMINDERS_QUEUE_NAME } from './reminder.constants';
import { ReminderService } from './reminder.service';
import { RemindersScheduler } from './reminders.scheduler';
import { RemindersTimer, RemindersWorker } from './reminders.worker';

/**
 * The platform's reminders: the service that answers the `REMINDERS` port and the sweep that sends what is due. It
 * serves every installation and declares no route: `/api/reminders` comes with the automation engine
 * (`TaskAutomationsModule`). Without a queue root the API sweeps on a timer of its own; with one, the worker's schedule
 * asks and {@link RemindersMaintenanceModule} runs it.
 */
@Module({
	// What files the notices, in this process's own way or through the dispatcher the installation binds.
	imports: [EmployeeNotificationModule],
	providers: [
		ReminderPeople,
		ReminderRecords,
		ReminderService,
		ReminderDeliveryService,
		...(isSchedulerQueueRootEnabled() ? [] : [RemindersTimer])
	],
	exports: [ReminderService, ReminderDeliveryService]
})
export class RemindersModule {}

/**
 * The consumer of the sweep's queue, in the API, where a queue root exists. A job provider lives in the scheduler's
 * injector, so the service it reaches travels with the registration.
 */
@Module({
	imports: [
		SchedulerModule.forFeature({
			queues: [REMINDERS_QUEUE_NAME],
			jobProviders: [RemindersWorker],
			imports: [RemindersModule]
		})
	]
})
export class RemindersMaintenanceModule {}

/** The schedule only, for the worker process: the queue and the every-minute job that enqueues onto it. */
@Module({
	imports: [
		SchedulerModule.forFeature({
			queues: [REMINDERS_QUEUE_NAME],
			jobProviders: [RemindersScheduler]
		})
	]
})
export class RemindersScheduleModule {}
