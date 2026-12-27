// Must stay first: see timer.service.spec.ts.
import '../../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { FeatureEnum, IUser, TimeLogSourceEnum } from '@gauzy/contracts';
import { asTenantUser, createTenantFixture } from '../../core/testing/tenant-isolation/tenant-isolation.fixtures';
import { TimeLogCreateCommand } from '../time-log/commands';
import { WEB_TIMER_DISABLED } from '../time-log/organization-tracking-requirements';
import { TimerService } from './timer.service';

/**
 * Where an organization turned the web app's timer off, and while the time tracking controls are on, a timer start
 * from the web app is refused with `403 WEB_TIMER_DISABLED`, before any running timer is closed. Starts from every
 * other app go on, and a running timer still stops from any app.
 */
describe("TimerService with the web app's timer turned off", () => {
	const fixture = createTenantFixture({ user: { employeeId: 'employee-1' } as IUser });

	let restore: () => void;
	let organization: Record<string, unknown>;
	let execute: jest.Mock;
	let isFeatureEnabledIn: jest.Mock;
	let stopPreviousRunningTimers: jest.Mock;

	const created = () => execute.mock.calls.some(([command]) => command instanceof TimeLogCreateCommand);

	/** The timer, with the feature service given (none: a service built without it). */
	const timer = (features: unknown = { isFeatureEnabledIn }) => {
		const employee = {
			id: 'employee-1',
			organizationId: fixture.organizationId,
			tenantId: fixture.tenantId,
			isTrackingEnabled: true,
			organization
		};
		const employeeService = { findOneByUserId: jest.fn(async () => employee), update: jest.fn() };
		const service = new TimerService(
			{ manager: { findOne: jest.fn(async () => null) } } as never,
			undefined as never,
			undefined as never,
			undefined as never,
			employeeService as never,
			{ execute } as never,
			undefined as never,
			undefined,
			features as never
		);
		Object.assign(service, { stopPreviousRunningTimers });
		return service;
	};

	/** The refusal a start rejected with, or undefined when it went through. */
	const refusalOf = async (start: Promise<unknown>) => {
		try {
			await start;
			return undefined;
		} catch (error) {
			expect(error).toBeInstanceOf(ForbiddenException);
			return (error as ForbiddenException).getResponse() as Record<string, unknown>;
		}
	};

	beforeEach(() => {
		({ restore } = asTenantUser(fixture));
		organization = { allowWebTimer: false };
		execute = jest.fn(async () => ({ id: 'log-new' }));
		isFeatureEnabledIn = jest.fn(async () => true);
		stopPreviousRunningTimers = jest.fn(async () => undefined);
	});

	afterEach(() => {
		restore();
		jest.restoreAllMocks();
	});

	it.each([TimeLogSourceEnum.WEB_TIMER, undefined])(
		'refuses a start from the web app (source %p), closing no running timer and writing nothing',
		async (source) => {
			const refusal = await refusalOf(timer().startTimer({ source }));

			expect(refusal).toEqual(expect.objectContaining({ code: WEB_TIMER_DISABLED }));
			expect(isFeatureEnabledIn).toHaveBeenCalledWith(FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS, {
				tenantId: fixture.tenantId,
				organizationId: fixture.organizationId
			});
			expect(stopPreviousRunningTimers).not.toHaveBeenCalled();
			expect(created()).toBe(false);
		}
	);

	it.each([
		TimeLogSourceEnum.DESKTOP,
		TimeLogSourceEnum.MOBILE,
		TimeLogSourceEnum.TEAMS,
		TimeLogSourceEnum.BROWSER_EXTENSION,
		TimeLogSourceEnum.CLOC
	])('lets a start from another app go on (%p)', async (source) => {
		expect(await refusalOf(timer().startTimer({ source }))).toBeUndefined();
		expect(created()).toBe(true);
	});

	it('lets the web app start its timer while the time tracking controls are off', async () => {
		isFeatureEnabledIn.mockResolvedValue(false);

		expect(await refusalOf(timer().startTimer({ source: TimeLogSourceEnum.WEB_TIMER }))).toBeUndefined();
		expect(created()).toBe(true);
	});

	it('lets the web app start its timer when built without the feature service', async () => {
		expect(await refusalOf(timer(null).startTimer({ source: TimeLogSourceEnum.WEB_TIMER }))).toBeUndefined();
	});

	it('reads no feature while the web timer is on', async () => {
		organization = { allowWebTimer: true };

		expect(await refusalOf(timer().startTimer({ source: TimeLogSourceEnum.WEB_TIMER }))).toBeUndefined();
		expect(isFeatureEnabledIn).not.toHaveBeenCalled();
	});

	it('stops a running timer from the web app: a toggle that stops is not refused', async () => {
		const service = timer();
		const stopped = { id: 'log-running' };
		// A private read of the employee's running log
		jest.spyOn(service as any, 'getLastRunningLog').mockResolvedValue({ id: 'log-running' });
		const stopTimer = jest.spyOn(service, 'stopTimer').mockResolvedValue(stopped as never);

		const answer = await service.toggleTimeLog({ source: TimeLogSourceEnum.WEB_TIMER });

		expect(answer).toBe(stopped);
		expect(stopTimer).toHaveBeenCalledTimes(1);
	});
});
