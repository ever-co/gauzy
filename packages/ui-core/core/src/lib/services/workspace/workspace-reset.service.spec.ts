import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { akitaConfig } from '@datorama/akita';
import { FeatureEnum, IAuthResponse, IFeatureOrganization, IOrganization, IUser } from '@gauzy/contracts';
import { firstValueFrom, of } from 'rxjs';
import { AuthService } from '../auth/auth.service';
import { Store } from '../store/store.service';
import { ITimerSynced } from '../time-tracker/interfaces';
import { TimeTrackerService } from '../time-tracker/time-tracker.service';
import { WorkspaceResetService } from './workspace-reset.service';

/** jsdom has no Web Worker, and the timer service runs its clock in one: an inert stand-in. */
class WorkerStub {
	onmessage: ((event: MessageEvent) => void) | null = null;
	postMessage = jest.fn();
	terminate = jest.fn();
}

/**
 * Switching the workspace with a timer running. With the web timer on, the web app stops its own timer first, as it
 * always did. With it off, the running timer belongs to another app (or was started before the switch) and goes on.
 */
describe('WorkspaceResetService, switching workspace with a timer running', () => {
	let service: WorkspaceResetService;
	let store: Store;
	let timer: TimeTrackerService;
	let http: HttpTestingController;
	const page = globalThis as { Worker: unknown };
	const originalWorker = page.Worker;

	beforeAll(() => {
		// -- as the app's main.ts sets it: clearing the timer resets its store
		akitaConfig({ resettable: true });
		page.Worker = WorkerStub;
	});
	afterAll(() => (page.Worker = originalWorker));

	beforeEach(() => {
		localStorage.clear();
		// -- the switch ends with a page reload, which jsdom reports as "not implemented" on the console
		jest.spyOn(console, 'error').mockImplementation(() => undefined);
		const answer = { user: { id: 'user', tenantId: 'tenant-2' }, token: 't', refresh_token: 'r' } as IAuthResponse;
		TestBed.configureTestingModule({
			providers: [{ provide: AuthService, useValue: { switchWorkspace: () => of(answer) } }]
		});
		store = TestBed.inject(Store);
		timer = TestBed.inject(TimeTrackerService);
		http = TestBed.inject(HttpTestingController);
		service = TestBed.inject(WorkspaceResetService);

		store.user = { id: 'user', employee: { id: 'employee' } } as IUser;
		store.featureTenant = [
			{
				featureId: 'controls',
				feature: { code: FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS },
				isEnabled: true
			} as unknown as IFeatureOrganization
		];
		timer.timerSynced = { isExternalSource: false, running: true } as ITimerSynced;
	});

	afterEach(() => jest.restoreAllMocks());

	const switchWith = async (allowWebTimer: boolean) => {
		store.selectedOrganization = { id: 'org', tenantId: 'tenant', allowWebTimer } as IOrganization;
		timer.duration = 1200;
		timer.turnOnTimer();
		await firstValueFrom(service.switchWorkspace('tenant-2'));
		return http.match(({ url }) => url.includes('/timesheet/timer/'));
	};

	it('sends no stop while the organization turned the web timer off, and clears the local timer', async () => {
		const remoteToggle = jest.spyOn(timer, 'remoteToggle');

		await expect(switchWith(false)).resolves.toEqual([]);
		expect(remoteToggle).not.toHaveBeenCalled();
		expect(timer.running).toBe(false);
		expect(timer.duration).toBe(0);
	});

	it('stops the web timer while the organization allows it, as before', async () => {
		const requests = await switchWith(true);
		expect(requests.map(({ request }) => request.url)).toEqual([expect.stringMatching(/timesheet\/timer\/stop$/)]);
	});
});
