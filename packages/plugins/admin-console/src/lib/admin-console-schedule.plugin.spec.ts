/**
 * The console's worker half, read the way the worker reads its plugin list at boot: the entities it hands the ORM,
 * the migrations (none: the API's plugin owns them) and the providers its module builds.
 *
 * `@gauzy/core` stands in with the parts the module graph and the entities use: its barrel boots the whole application
 * graph, and nothing here opens a connection.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('./testing/job-services-core').jobServicesCore(),
	JobExecutionModule: class JobExecutionModule {}
}));
jest.mock('@gauzy/config', () => ({ getConfig: () => ({ plugins: [] }) }));

import { MODULE_METADATA } from '@nestjs/common/constants';
import { getEntitiesFromPlugins, getMigrationsFromPlugins } from '@gauzy/plugin';
import { AdminConsoleSchedulePlugin } from './admin-console-schedule.plugin';
import { AdminConsoleScheduleModule } from './schedule/admin-console-schedule.module';

describe('AdminConsoleSchedulePlugin', () => {
	it('hands the ORM the jobs tables, the heartbeat table and the error log tables, and no migration', () => {
		expect(getEntitiesFromPlugins([AdminConsoleSchedulePlugin]).map((entity) => entity.name)).toEqual([
			'AdminJobSummary',
			'AdminJobControl',
			'AdminJobRunRequest',
			'AdminWorkerHeartbeat',
			'AdminErrorGroup',
			'AdminErrorOccurrence'
		]);
		expect(getMigrationsFromPlugins([AdminConsoleSchedulePlugin])).toEqual([]);
	});

	it('hosts the gate, the run request taker, the heartbeat, the summaries and the failure import in its module', () => {
		const providers: Array<{ name?: string; provide?: string }> =
			Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AdminConsoleScheduleModule) ?? [];
		const names = providers.map((provider) => provider.name ?? provider.provide);

		expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminConsoleSchedulePlugin)).toEqual([
			AdminConsoleScheduleModule
		]);
		expect(names).toEqual([
			'ADMIN_CONSOLE_NODE_ID',
			'AdminConsoleUsage',
			'AdminJobGate',
			'AdminRunRequestTaker',
			'AdminWorkerHeartbeatWriter',
			'AdminJobSummaryRefresher',
			'AdminConsoleScheduleBootstrap',
			'AdminDeadLetterStoreService',
			'AdminFailureImporter',
			'AdminFailureImportPass'
		]);
	});
});
