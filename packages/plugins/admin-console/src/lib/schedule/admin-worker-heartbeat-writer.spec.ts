jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());
jest.mock('@gauzy/config', () => {
	class DocsPlugin {}
	class AdminConsoleSchedulePlugin {}
	class InventoryMaintenanceModule {}
	return {
		getConfig: () => ({ plugins: [DocsPlugin, AdminConsoleSchedulePlugin, { module: InventoryMaintenanceModule }] })
	};
});

import { AdminProcessKind, IJobExecution } from '@gauzy/contracts';
import { InMemoryTypeOrmRepository } from '../testing/in-memory-typeorm.repository';
import { processScheduler, scheduledJob } from '../testing/scheduler-harness';
import { AdminWorkerHeartbeat } from '../workers/admin-worker-heartbeat.entity';
import { AdminWorkerHeartbeatService } from '../workers/admin-worker-heartbeat.service';
import { AdminWorkerHeartbeatWriter } from './admin-worker-heartbeat-writer';

const NODE = 'worker-a:41';

function writerOver(env: Record<string, string | undefined> = {}) {
	const saved = process.env['GAUZY_APP_VERSION'];
	const table = new InMemoryTypeOrmRepository<AdminWorkerHeartbeat>([['nodeId']]);
	const scheduler = processScheduler(
		[
			scheduledJob('event-outbox.dispatch'),
			scheduledJob('idempotency.sweep', async () => undefined, {
				cron: undefined,
				intervalMs: 3_600_000,
				queueName: 'idempotency'
			}),
			scheduledJob('docs.recovery', async () => undefined, { cron: undefined, enabled: false })
		],
		new InMemoryTypeOrmRepository<IJobExecution>(),
		NODE
	);
	const writer = new AdminWorkerHeartbeatWriter(
		scheduler,
		new AdminWorkerHeartbeatService(table as never, {} as never),
		NODE
	);
	const restore = () => {
		if (saved === undefined) {
			delete process.env['GAUZY_APP_VERSION'];
			return;
		}
		process.env['GAUZY_APP_VERSION'] = saved;
	};
	if (env['GAUZY_APP_VERSION'] === undefined) {
		delete process.env['GAUZY_APP_VERSION'];
	} else {
		process.env['GAUZY_APP_VERSION'] = env['GAUZY_APP_VERSION'];
	}
	return { writer, table, restore };
}

describe('AdminWorkerHeartbeatWriter', () => {
	it("reports this worker's jobs, plugins, release and start", async () => {
		const { writer, table, restore } = writerOver({ GAUZY_APP_VERSION: 'v96.4.0' });
		const before = Date.now();

		try {
			await writer.beat();
		} finally {
			restore();
		}

		const [row] = table.rows;
		expect(row).toEqual(
			expect.objectContaining({
				nodeId: NODE,
				processKind: AdminProcessKind.WORKER,
				release: 'v96.4.0',
				queues: null
			})
		);
		expect(row.jobs).toEqual([
			expect.objectContaining({
				jobId: 'event-outbox.dispatch',
				schedule: '0 * * * * *',
				enabled: true,
				running: false
			}),
			expect.objectContaining({
				jobId: 'idempotency.sweep',
				schedule: 'every:3600000',
				queueName: 'idempotency'
			}),
			expect.objectContaining({ jobId: 'docs.recovery', schedule: null, enabled: false })
		]);
		expect(row.plugins).toEqual([
			{ name: 'DocsPlugin', enabled: true },
			{ name: 'AdminConsoleSchedulePlugin', enabled: true },
			{ name: 'InventoryMaintenanceModule', enabled: true }
		]);
		expect((row.startedAt as Date).getTime()).toBeLessThanOrEqual(before);
		expect((row.lastSeenAt as Date).getTime()).toBeGreaterThanOrEqual(before);
	});

	it('rewrites the same row on the next beat, keeping the start', async () => {
		const { writer, table, restore } = writerOver();

		try {
			await writer.beat();
			const first = { ...table.rows[0] };
			await new Promise((resolve) => setTimeout(resolve, 5));
			await writer.beat();

			expect(table.rows).toHaveLength(1);
			expect(table.rows[0].startedAt).toEqual(first.startedAt);
			expect((table.rows[0].lastSeenAt as Date).getTime()).toBeGreaterThan((first.lastSeenAt as Date).getTime());
			expect(table.rows[0].release).toBeNull();
		} finally {
			restore();
		}
	});
});
