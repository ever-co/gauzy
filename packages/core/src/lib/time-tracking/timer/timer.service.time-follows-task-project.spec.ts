// Must stay first: see timer.service.spec.ts.
import '../../core/entities/internal';

import { FeatureEnum, IUser, TimeLogSourceEnum } from '@gauzy/contracts';
import { asTenantUser, createTenantFixture } from '../../core/testing/tenant-isolation/tenant-isolation.fixtures';
import { TimeLogCreateCommand } from '../time-log/commands';
import { TimerService } from './timer.service';

/**
 * Where an organization files time under the task's project, and while the time tracking controls are on, a timer
 * start sent with another project is filed under its task's: the run's history keeps the project it was sent with, and
 * the answer names it so the timer can tell the person.
 */
describe("TimerService.startTimer filing time under the task's project", () => {
	const fixture = createTenantFixture({ user: { employeeId: 'employee-1' } as IUser });

	let restore: () => void;
	let organization: Record<string, unknown>;
	let execute: jest.Mock;
	let findTask: jest.Mock;
	let isFeatureEnabled: jest.Mock;

	const created = () =>
		execute.mock.calls.find(([command]) => command instanceof TimeLogCreateCommand)?.[0] as
			TimeLogCreateCommand | undefined;

	/** The timer, with the feature service given (none: a service built without it). */
	const timer = (features: unknown = { isFeatureEnabledIn: isFeatureEnabled }) => {
		const employee = {
			id: 'employee-1',
			organizationId: fixture.organizationId,
			tenantId: fixture.tenantId,
			isTrackingEnabled: true,
			organization
		};
		const employeeService = { findOneByUserId: jest.fn(async () => employee), update: jest.fn() };
		const service = new TimerService(
			{ manager: { findOne: findTask } } as never,
			undefined as never,
			undefined as never,
			undefined as never,
			employeeService as never,
			{ execute } as never,
			undefined as never,
			undefined,
			features as never
		);
		Object.assign(service, { stopPreviousRunningTimers: jest.fn(async () => undefined) });
		return service;
	};

	const start = (service: TimerService, projectId?: string) =>
		service.startTimer({ source: TimeLogSourceEnum.WEB_TIMER, taskId: 'task-1', projectId });

	beforeEach(() => {
		({ restore } = asTenantUser(fixture));
		organization = { timeFollowsTaskProject: true };
		findTask = jest.fn(async () => ({ id: 'task-1', projectId: 'project-of-task' }));
		execute = jest.fn(async () => ({ id: 'log-new' }));
		isFeatureEnabled = jest.fn(async () => true);
	});

	afterEach(() => {
		restore();
		jest.restoreAllMocks();
	});

	it("files a start sent with another project under its task's, and answers the one it was sent with", async () => {
		const answer = await start(timer(), 'project-sent');

		// The controls of the employee's organization, not the caller's
		expect(isFeatureEnabled).toHaveBeenCalledWith(FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS, {
			tenantId: fixture.tenantId,
			organizationId: fixture.organizationId
		});
		expect(created()?.input.projectId).toBe('project-of-task');
		// The run's history keeps the project it was sent with, written with the run
		expect(created()?.options).toEqual({ isOnlyRun: true, refiledFromProjectId: 'project-sent' });
		expect(answer).toEqual({ id: 'log-new', refiledFromProjectId: 'project-sent' });
	});

	it('keeps the project sent while the time tracking controls are off', async () => {
		isFeatureEnabled.mockResolvedValue(false);

		const answer = await start(timer(), 'project-sent');

		expect(created()?.input.projectId).toBe('project-sent');
		expect(created()?.options).toEqual({ isOnlyRun: true, refiledFromProjectId: undefined });
		expect(answer).toEqual({ id: 'log-new' });
	});

	it('reads no feature, and keeps the project sent, while the switch is off', async () => {
		organization = { timeFollowsTaskProject: false };

		const answer = await start(timer(), 'project-sent');

		expect(isFeatureEnabled).not.toHaveBeenCalled();
		expect(findTask).not.toHaveBeenCalled();
		expect(created()?.input.projectId).toBe('project-sent');
		expect(answer).toEqual({ id: 'log-new' });
	});

	it("tells nothing for a start sent with its task's own project, or for a task without one", async () => {
		await expect(start(timer(), 'project-of-task')).resolves.toEqual({ id: 'log-new' });
		expect(created()?.input.projectId).toBe('project-of-task');

		execute.mockClear();
		findTask.mockResolvedValue({ id: 'task-1', projectId: null });
		await expect(start(timer(), 'project-sent')).resolves.toEqual({ id: 'log-new' });
		expect(created()?.input.projectId).toBe('project-sent');
	});

	it("files a start sent without a project under its task's, with nothing to tell", async () => {
		const answer = await start(timer());

		expect(created()?.input.projectId).toBe('project-of-task');
		expect(created()?.options).toEqual({ isOnlyRun: true, refiledFromProjectId: undefined });
		expect(answer).toEqual({ id: 'log-new' });
	});

	it('applies none of the controls when built without the feature service', async () => {
		const answer = await start(timer(null), 'project-sent');

		expect(created()?.input.projectId).toBe('project-sent');
		expect(answer).toEqual({ id: 'log-new' });
	});
});
