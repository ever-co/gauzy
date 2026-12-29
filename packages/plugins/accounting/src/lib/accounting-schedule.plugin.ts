import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';

/**
 * The half of accounting the worker hosts (`apps/worker/src/plugins.ts`, behind the same switch): the place of its
 * schedules, which ask the API for the work. It holds no queue and no schedule yet, and contributes nothing: the
 * API's `AccountingPlugin` owns the routes, the permissions, the feature and the settings.
 */
@Plugin({
	imports: [],
	dependsOn: []
})
export class AccountingSchedulePlugin {}
