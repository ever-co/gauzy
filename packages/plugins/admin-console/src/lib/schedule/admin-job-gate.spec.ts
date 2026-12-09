jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());

import { Logger } from '@nestjs/common';
import { InMemoryTypeOrmRepository } from '../testing/in-memory-typeorm.repository';
import { AdminJobControl } from '../jobs/admin-job-control.entity';
import { AdminJobControlService } from '../jobs/admin-job-control.service';
import { AdminJobGate } from './admin-job-gate';

const REMINDERS = 'invoice-reminders';
const OUTBOX = 'outbox-dispatch';

function gateOver(...controls: Partial<AdminJobControl>[]) {
	const repository = new InMemoryTypeOrmRepository<AdminJobControl>([['jobId']]);
	repository.seed(...controls.map((control) => ({ version: 1, tenantId: null, ...control })));
	const find = jest.spyOn(repository, 'find');
	const gate = new AdminJobGate(new AdminJobControlService(repository as never, {} as never));
	return { gate, repository, find };
}

describe('AdminJobGate', () => {
	afterEach(() => jest.restoreAllMocks());

	it('lets every run through when no job is controlled, without reading anything for the run', async () => {
		const { gate, find } = gateOver();
		await gate.refresh();
		find.mockClear();

		await expect(gate.beforeRun({ jobId: OUTBOX, trigger: 'SCHEDULED' })).resolves.toEqual({ paused: false });
		await expect(gate.beforeRun({ jobId: REMINDERS, trigger: 'FAN_OUT' })).resolves.toEqual({ paused: false });
		expect(find).not.toHaveBeenCalled();
	});

	it("holds a paused job's ticks, and only that job's", async () => {
		const { gate } = gateOver({ jobId: REMINDERS, paused: true }, { jobId: OUTBOX, paused: false });
		await gate.refresh();

		await expect(gate.beforeRun({ jobId: REMINDERS, trigger: 'SCHEDULED' })).resolves.toEqual({ paused: true });
		await expect(gate.beforeRun({ jobId: REMINDERS, trigger: 'FAN_OUT' })).resolves.toEqual({ paused: true });
		await expect(gate.beforeRun({ jobId: OUTBOX, trigger: 'SCHEDULED' })).resolves.toEqual({ paused: false });
	});

	it("runs an operator's run now of a paused job once, while its ticks stay held", async () => {
		const { gate } = gateOver({ jobId: REMINDERS, paused: true });
		await gate.refresh();

		await expect(
			gate.beforeRun({ jobId: REMINDERS, trigger: 'MANUAL', requestedBy: '6f1c2a40-0000-4000-8000-000000000001' })
		).resolves.toEqual({ paused: false });
		await expect(gate.beforeRun({ jobId: REMINDERS, trigger: 'SCHEDULED' })).resolves.toEqual({ paused: true });
	});

	it('lets a resumed job run from the next read on', async () => {
		const { gate, repository } = gateOver({ jobId: REMINDERS, paused: true });
		await gate.refresh();
		repository.rows[0].paused = false;

		await gate.refresh();

		await expect(gate.beforeRun({ jobId: REMINDERS, trigger: 'SCHEDULED' })).resolves.toEqual({ paused: false });
	});

	it('keeps the pauses it read when a later read fails', async () => {
		const { gate, find } = gateOver({ jobId: REMINDERS, paused: true });
		await gate.refresh();
		find.mockRejectedValueOnce(new Error('connection refused'));

		await expect(gate.refresh()).rejects.toThrow('connection refused');

		await expect(gate.beforeRun({ jobId: REMINDERS, trigger: 'SCHEDULED' })).resolves.toEqual({ paused: true });
	});

	it('answers a run asked about while the first read is in flight from that read', async () => {
		const { gate } = gateOver({ jobId: REMINDERS, paused: true });
		let release: () => void = () => undefined;
		const gateOpen = new Promise<void>((resolve) => {
			release = resolve;
		});
		gate.holdRunsUntil(gateOpen.then(() => gate.refresh()));

		const decision = gate.beforeRun({ jobId: REMINDERS, trigger: 'SCHEDULED' });
		release();

		await expect(decision).resolves.toEqual({ paused: true });
	});

	it('tells its listeners of each run, and answers even when one of them throws', async () => {
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const { gate } = gateOver();
		const told: string[] = [];
		gate.onRun(() => {
			throw new Error('the summary refresher is gone');
		});
		gate.onRun((jobId) => told.push(jobId));

		await expect(gate.beforeRun({ jobId: OUTBOX, trigger: 'SCHEDULED' })).resolves.toEqual({ paused: false });

		expect(told).toEqual([OUTBOX]);
	});

	it('tells its listeners nothing of a tick it holds, and tells them of a manual run of the paused job', async () => {
		const { gate } = gateOver({ jobId: REMINDERS, paused: true });
		await gate.refresh();
		const told: string[] = [];
		gate.onRun((jobId) => told.push(jobId));

		await expect(gate.beforeRun({ jobId: REMINDERS, trigger: 'SCHEDULED' })).resolves.toEqual({ paused: true });
		expect(told).toEqual([]);

		await expect(gate.beforeRun({ jobId: REMINDERS, trigger: 'MANUAL' })).resolves.toEqual({ paused: false });
		expect(told).toEqual([REMINDERS]);
	});
});
