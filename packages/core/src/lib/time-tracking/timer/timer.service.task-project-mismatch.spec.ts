// Must stay first: see timer.service.spec.ts.
import '../../core/entities/internal';

import { Logger } from '@nestjs/common';
import { IUser, TimeLogSourceEnum } from '@gauzy/contracts';
import { asTenantUser, createTenantFixture } from '../../core/testing/tenant-isolation/tenant-isolation.fixtures';
import { TimeLogCreateCommand } from '../time-log/commands';
import { TimerService } from './timer.service';

/**
 * GARD: the desktop timer could start (and restart, which is a stop and a start) a run that named one project and a
 * task of another. The server now files such a run under the task's project and logs a warning. It never refuses the
 * start: a refused start would leave the employee working with no timer running.
 */
describe('TimerService.startTimer with a project and a task of another project', () => {
	const fixture = createTenantFixture({ user: { employeeId: 'employee-1' } as IUser });

	let restore: () => void;
	let service: TimerService;
	let execute: jest.Mock;
	let findTask: jest.Mock;
	let warn: jest.SpyInstance;
	let organization: { requireProject?: boolean };

	const createdRun = () => {
		const create = execute.mock.calls.find(([command]) => command instanceof TimeLogCreateCommand)?.[0];
		return (create as TimeLogCreateCommand | undefined)?.input;
	};

	/** The warnings of a replaced project; the service warns of other things in this bare setup. */
	const correctionWarnings = () =>
		warn.mock.calls.map(([message]) => String(message)).filter((message) => message.includes("the task's project"));

	beforeEach(() => {
		({ restore } = asTenantUser(fixture));
		organization = {};
		findTask = jest.fn(async () => ({ id: 'task-1', projectId: 'project-of-task' }));
		execute = jest.fn(async () => ({ id: 'log-new' }));
		warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const employeeService = {
			findOneByUserId: jest.fn(async () => ({
				id: 'employee-1',
				organizationId: fixture.organizationId,
				tenantId: fixture.tenantId,
				isTrackingEnabled: true,
				organization
			})),
			update: jest.fn()
		};
		service = new TimerService(
			{ manager: { findOne: findTask } } as never,
			undefined as never,
			undefined as never,
			undefined as never,
			employeeService as never,
			{ execute } as never,
			undefined as never
		);
		Object.assign(service, { stopPreviousRunningTimers: jest.fn(async () => undefined) });
	});

	afterEach(() => {
		restore();
		jest.restoreAllMocks();
	});

	it.each([
		TimeLogSourceEnum.DESKTOP,
		TimeLogSourceEnum.WEB_TIMER,
		TimeLogSourceEnum.BROWSER_EXTENSION,
		TimeLogSourceEnum.TEAMS,
		TimeLogSourceEnum.MOBILE
	])("starts a %s timer under the task's project, with a warning", async (source) => {
		const log = await service.startTimer({ source, taskId: 'task-1', projectId: 'project-other' });

		expect(log).toEqual({ id: 'log-new' });
		expect(createdRun()).toMatchObject({ projectId: 'project-of-task', taskId: 'task-1', isRunning: true });
		expect(correctionWarnings()).toHaveLength(1);
		expect(correctionWarnings()[0]).toContain('project-other');
		expect(correctionWarnings()[0]).toContain('task-1');
		expect(correctionWarnings()[0]).toContain('project-of-task');
	});

	it('does the same when the organization requires a project (GARD)', async () => {
		organization.requireProject = true;

		await service.startTimer({ source: TimeLogSourceEnum.DESKTOP, taskId: 'task-1', projectId: 'project-other' });

		expect(createdRun()).toMatchObject({ projectId: 'project-of-task', taskId: 'task-1' });
	});

	it('keeps a project that is the one of the task, without a warning', async () => {
		await service.startTimer({
			source: TimeLogSourceEnum.DESKTOP,
			taskId: 'task-1',
			projectId: 'project-of-task'
		});

		expect(createdRun()).toMatchObject({ projectId: 'project-of-task', taskId: 'task-1' });
		expect(correctionWarnings()).toHaveLength(0);
	});

	it('keeps the project sent with a task that has no project', async () => {
		findTask.mockResolvedValue({ id: 'task-1', projectId: null });

		await service.startTimer({ source: TimeLogSourceEnum.DESKTOP, taskId: 'task-1', projectId: 'project-sent' });

		expect(createdRun()).toMatchObject({ projectId: 'project-sent', taskId: 'task-1' });
		expect(correctionWarnings()).toHaveLength(0);
	});

	it('keeps the project of a start without a task, without reading any task', async () => {
		await service.startTimer({ source: TimeLogSourceEnum.DESKTOP, projectId: 'project-sent' });

		expect(findTask).not.toHaveBeenCalled();
		expect(createdRun()).toMatchObject({ projectId: 'project-sent', taskId: null });
	});
});
