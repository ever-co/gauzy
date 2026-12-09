import * as chalk from 'chalk';
import { GauzyCorePlugin as Plugin, IOnPluginBootstrap, IOnPluginDestroy } from '@gauzy/plugin';
import { ADMIN_CONSOLE_SCHEDULE_ENTITIES, AdminConsoleScheduleModule } from './schedule/admin-console-schedule.module';

/**
 * The console's half the worker hosts (`apps/worker/src/plugins.ts`): the job gate that holds paused jobs, the
 * taker of the operators' run requests, this worker's heartbeat and the job summaries. No route, no migration, no
 * contribution: the API's `AdminConsolePlugin` owns those, and its migrations create the tables this half writes.
 *
 * While no tenant uses the console it reads and writes nothing but the once-a-minute check of whether one does, and
 * every job is scheduled and run as without it.
 */
@Plugin({
	imports: [AdminConsoleScheduleModule],
	entities: ADMIN_CONSOLE_SCHEDULE_ENTITIES,
	dependsOn: []
})
export class AdminConsoleSchedulePlugin implements IOnPluginBootstrap, IOnPluginDestroy {
	/**
	 * Called when the plugin is being initialized.
	 */
	onPluginBootstrap(): void | Promise<void> {
		console.log(chalk.green(`${AdminConsoleSchedulePlugin.name} is being bootstrapped...`));
	}

	/**
	 * Called when the plugin is being destroyed.
	 */
	onPluginDestroy(): void | Promise<void> {
		console.log(chalk.red(`${AdminConsoleSchedulePlugin.name} is being destroyed...`));
	}
}
