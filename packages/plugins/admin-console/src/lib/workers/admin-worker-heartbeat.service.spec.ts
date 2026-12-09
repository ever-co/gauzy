jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());

import { AdminProcessKind } from '@gauzy/contracts';
import { InMemoryTypeOrmRepository } from '../testing/in-memory-typeorm.repository';
import { AdminWorkerHeartbeat } from './admin-worker-heartbeat.entity';
import { AdminWorkerHeartbeatService, IAdminWorkerHeartbeatReport } from './admin-worker-heartbeat.service';

const NODE = 'worker-a:41';
const BOOTED = new Date('2026-11-30T08:00:00.000Z');

function reportAt(lastSeenAt: Date, overrides: Partial<IAdminWorkerHeartbeatReport> = {}): IAdminWorkerHeartbeatReport {
	return {
		nodeId: NODE,
		processKind: AdminProcessKind.WORKER,
		release: '96.4.0',
		startedAt: BOOTED,
		lastSeenAt,
		jobs: [
			{
				jobId: 'outbox-dispatch',
				jobName: 'outbox-dispatch',
				schedule: '0 * * * * *',
				enabled: true,
				running: false
			}
		],
		queues: null,
		plugins: [{ name: 'AdminConsoleSchedulePlugin', enabled: true }],
		...overrides
	};
}

function heartbeatsOver(...rows: Partial<AdminWorkerHeartbeat>[]) {
	const repository = new InMemoryTypeOrmRepository<AdminWorkerHeartbeat>([['nodeId']]);
	repository.seed(...rows);
	const service = new AdminWorkerHeartbeatService(repository as never, {} as never);
	return { service, repository };
}

describe('AdminWorkerHeartbeatService', () => {
	it("writes a process's first report as an installation row", async () => {
		const { service, repository } = heartbeatsOver();

		await service.report(reportAt(new Date('2026-11-30T08:00:30.000Z')));

		expect(repository.rows).toEqual([
			expect.objectContaining({
				nodeId: NODE,
				processKind: AdminProcessKind.WORKER,
				startedAt: BOOTED,
				tenantId: null,
				organizationId: null
			})
		]);
	});

	it('rewrites the row of the process on each later report, and leaves the other processes alone', async () => {
		const { service, repository } = heartbeatsOver(
			{ ...reportAt(new Date('2026-11-30T08:00:30.000Z')), tenantId: null },
			{ ...reportAt(new Date('2026-11-30T07:00:00.000Z'), { nodeId: 'worker-b:42' }), tenantId: null }
		);
		const later = new Date('2026-11-30T08:01:00.000Z');

		await service.report(reportAt(later, { jobs: [] }));

		expect(repository.rows).toHaveLength(2);
		expect(repository.rows.find((row) => row.nodeId === NODE)).toEqual(
			expect.objectContaining({ lastSeenAt: later, jobs: [] })
		);
		expect(repository.rows.find((row) => row.nodeId === 'worker-b:42')).toEqual(
			expect.objectContaining({ lastSeenAt: new Date('2026-11-30T07:00:00.000Z') })
		);
	});

	it("lists every process's installation row, the most recent report first", async () => {
		const { service } = heartbeatsOver(
			{ ...reportAt(new Date('2026-11-30T07:00:00.000Z'), { nodeId: 'worker-b:42' }), tenantId: null },
			{ ...reportAt(new Date('2026-11-30T08:00:30.000Z')), tenantId: null },
			{ ...reportAt(new Date('2026-11-30T08:01:00.000Z'), { nodeId: 'acme-row' }), tenantId: 'acme-tenant' }
		);

		const reports = await service.listReports();

		expect(reports.map((report) => report.nodeId)).toEqual([NODE, 'worker-b:42']);
	});
});
