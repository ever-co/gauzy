import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { isSchedulerQueueRootEnabled } from '@gauzy/scheduler';
import { CreateReminderAndRecognitionTables1791000032130 } from '../database/migrations/1791000032130-CreateReminderAndRecognitionTables';
import { RecognitionEntry } from '../recognition/recognition-entry.entity';
import { Reminder } from './reminder.entity';
import { RemindersMaintenanceModule, RemindersModule, RemindersScheduleModule } from './reminders.module';

/** The tables {@link RemindersPlugin} owns; the recognitions' stays empty until recognitions can be given. */
export const REMINDER_ENTITIES = [Reminder, RecognitionEntry];

export const REMINDER_MIGRATIONS = [CreateReminderAndRecognitionTables1791000032130];

/**
 * The platform's reminders: the reminder table, the service that answers the `REMINDERS` port and the every-minute
 * sweep that sends what is due.
 *
 * `apps/api/src/plugins.ts` lists it whatever the deployment switches of this package say, so a feature that reminds
 * people can rely on it everywhere. With nothing scheduled it changes nothing: no route, no permission, no feature, and
 * a sweep that finds no row.
 */
@Plugin({
	imports: [RemindersModule, ...(isSchedulerQueueRootEnabled() ? [RemindersMaintenanceModule] : [])],
	// Arrays, not factories: the platform resolves a factory for migrations but not for entities.
	entities: [...REMINDER_ENTITIES],
	migrations: [...REMINDER_MIGRATIONS]
})
export class RemindersPlugin {}

/**
 * The worker's half (`apps/worker/src/plugins.ts`, listed whatever the switches too): the every-minute schedule
 * only. A `@ScheduledJob` fires only in the worker, and the sweep runs in the API, which hosts what files a notice and
 * the dispatcher the installation binds.
 */
@Plugin({
	imports: [...(isSchedulerQueueRootEnabled() ? [RemindersScheduleModule] : [])],
	entities: []
})
export class RemindersSchedulePlugin {}
