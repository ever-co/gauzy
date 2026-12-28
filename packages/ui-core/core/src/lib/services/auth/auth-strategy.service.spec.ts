import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { akitaConfig } from '@datorama/akita';
import { FeatureEnum, IFeatureOrganization, IOrganization, IUser } from '@gauzy/contracts';
import { firstValueFrom } from 'rxjs';
import { Store } from '../store/store.service';
import { ITimerSynced } from '../time-tracker/interfaces';
import { TimeTrackerService } from '../time-tracker/time-tracker.service';
import { AuthStrategy } from './auth-strategy.service';
import { AuthService } from './auth.service';
import { ElectronService } from './electron.service';

/** jsdom has no Web Worker, and the timer service runs its clock in one: an inert stand-in. */
class WorkerStub {
	onmessage: ((event: MessageEvent) => void) | null = null;
	postMessage = jest.fn();
	terminate = jest.fn();
}

/**
 * Signing out with a timer running. With the web timer on, the web app stops its own timer first, as it always did.
 * With it off, the running timer belongs to another app (or was started before the switch) and goes on.
 */
describe('AuthStrategy, signing out with a timer running', () => {
	let strategy: AuthStrategy;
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
		TestBed.configureTestingModule({
			providers: [AuthStrategy, AuthService, ElectronService]
		});
		store = TestBed.inject(Store);
		timer = TestBed.inject(TimeTrackerService);
		http = TestBed.inject(HttpTestingController);
		strategy = TestBed.inject(AuthStrategy);

		store.user = { id: 'user', employee: { id: 'employee' } } as IUser;
		store.featureTenant = [
			{
				featureId: 'controls',
				feature: { code: FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS },
				isEnabled: true
			} as unknown as IFeatureOrganization
		];
	});

	const signOutWith = async (allowWebTimer: boolean) => {
		store.selectedOrganization = { id: 'org', tenantId: 'tenant', allowWebTimer } as IOrganization;
		timer.duration = 1200;
		timer.showTimerWindow = true;
		timer.turnOnTimer();
		await firstValueFrom(strategy.logout());
		return http.match(({ url }) => url.includes('/timesheet/timer/'));
	};

	it('sends no stop while the organization turned the web timer off, and clears the local timer', async () => {
		const remoteToggle = jest.spyOn(timer, 'remoteToggle');

		await expect(signOutWith(false)).resolves.toEqual([]);
		expect(remoteToggle).not.toHaveBeenCalled();
		expect(timer.running).toBe(false);
		expect(timer.duration).toBe(0);
		expect(timer.showTimerWindow).toBe(false);
	});

	it('stops the web timer while the organization allows it, as before', async () => {
		const requests = await signOutWith(true);
		expect(requests.map(({ request }) => request.url)).toEqual([expect.stringMatching(/timesheet\/timer\/stop$/)]);
	});

	it("follows another app's timer without a stop while the web timer is allowed, as before", async () => {
		timer.timerSynced = { isExternalSource: true, running: true } as ITimerSynced;
		const remoteToggle = jest.spyOn(timer, 'remoteToggle');

		await expect(signOutWith(true)).resolves.toEqual([]);
		expect(remoteToggle).toHaveBeenCalledTimes(1);
	});
});
