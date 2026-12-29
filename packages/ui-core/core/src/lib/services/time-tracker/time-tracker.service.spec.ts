import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { FeatureEnum, IFeatureOrganization, IOrganization, IUser, WEB_TIMER_DISABLED } from '@gauzy/contracts';
import { ToastrService } from '../notification/toastr.service';
import { Store } from '../store/store.service';
import { TimeTrackerService } from './time-tracker.service';

/** jsdom has no Web Worker; the service runs its clock in one, so this records what the clock is told. */
class WorkerStub {
	static readonly messages: Array<{ isRunning: boolean }> = [];
	onmessage: ((event: MessageEvent) => void) | null = null;
	postMessage(message: { isRunning: boolean }): void {
		WorkerStub.messages.push(message);
	}
	terminate = jest.fn();
}

/** A stored toggle of the time tracking controls: the tenant's own, or one organization's. */
const controls = (isEnabled: boolean, organizationId?: string) =>
	({
		featureId: 'controls',
		feature: { code: FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS },
		isEnabled,
		organizationId
	}) as unknown as IFeatureOrganization;

const organization = (allowWebTimer?: boolean, id = 'org-1') =>
	({ id, tenantId: 'tenant', allowWebTimer }) as IOrganization;

/** A person as their profile brings them: with every toggle of their tenant, its organizations' own included. */
const member = (...featureOrganizations: IFeatureOrganization[]) =>
	({ id: 'user', tenant: { id: 'tenant', featureOrganizations } }) as unknown as IUser;

const REFUSAL = {
	code: WEB_TIMER_DISABLED,
	message: "The web app's timer is turned off in this organization: start the timer from another app."
};

describe('TimeTrackerService', () => {
	let service: TimeTrackerService;
	let store: Store;
	let http: HttpTestingController;
	let toastr: { error: jest.Mock };
	const page = globalThis as { Worker: unknown };
	const originalWorker = page.Worker;

	beforeAll(() => (page.Worker = WorkerStub));
	afterAll(() => (page.Worker = originalWorker));

	beforeEach(() => {
		localStorage.clear();
		WorkerStub.messages.length = 0;
		toastr = { error: jest.fn() };
		TestBed.configureTestingModule({ providers: [{ provide: ToastrService, useValue: toastr }] });
		store = TestBed.inject(Store);
		http = TestBed.inject(HttpTestingController);
		service = TestBed.inject(TimeTrackerService);
	});

	describe('webTimerAllowed', () => {
		it.each([
			['the controls are off, whatever the switch says', false, false, true],
			['the controls are on and the switch is on', true, true, true],
			['the controls are on and the switch was never read', true, undefined, true],
			['the controls are on and the switch is off', true, false, false]
		])('when %s', (_case, controlsOn, allowWebTimer, allowed) => {
			store.featureTenant = [controls(controlsOn)];
			store.selectedOrganization = organization(allowWebTimer);
			expect(service.webTimerAllowed).toBe(allowed);
		});

		it('is true while no organization is loaded yet, and while its features are not', () => {
			store.featureTenant = [controls(true)];
			expect(service.webTimerAllowed).toBe(true);

			store.featureTenant = [];
			store.selectedOrganization = organization(false);
			expect(service.webTimerAllowed).toBe(true);
		});

		it("follows the organization's own toggle of the controls before the tenant's", () => {
			store.selectedOrganization = organization(false);
			store.featureTenant = [controls(true)];
			store.featureOrganizations = [controls(false, 'org-1')];
			expect(service.webTimerAllowed).toBe(true);
		});

		// -- `Store.featureOrganizations` stays empty for whoever may not view every organization
		it.each([
			['on for the organization only', false, true, false],
			['on for the tenant and off for the organization', true, false, true]
		])("reads the organization's own toggle from the profile: %s", (_case, tenantWide, own, allowed) => {
			store.featureTenant = [controls(tenantWide)];
			store.user = member(controls(tenantWide), controls(own, 'org-1'));

			store.selectedOrganization = organization(false);
			expect(service.webTimerAllowed).toBe(allowed);
			store.selectedOrganization = organization(false, 'org-2');
			expect(service.webTimerAllowed).toBe(!tenantWide);
		});

		it("takes the selected organization's loaded toggle before the profile's, which may be older", () => {
			store.user = member(controls(true, 'org-1'));
			store.selectedOrganization = organization(false);
			store.featureOrganizations = [controls(false, 'org-1')];
			expect(service.webTimerAllowed).toBe(true);
		});

		it('keeps the toggles when a change of organization brings a profile without them', () => {
			store.user = member(controls(true, 'org-2'));
			store.selectedOrganization = organization(false);
			expect(service.webTimerAllowed).toBe(true);

			store.user = { id: 'user' } as IUser;
			store.selectedOrganization = organization(false, 'org-2');
			expect(service.webTimerAllowed).toBe(false);
		});

		it('tells each change of the selected organization or its features once, without a reload', () => {
			const seen: boolean[] = [];
			const subscription = service.webTimerAllowed$.subscribe((allowed) => seen.push(allowed));
			expect(seen).toEqual([true]);

			store.featureTenant = [controls(true)];
			store.selectedOrganization = organization(true);
			expect(seen).toEqual([true]);

			store.selectedOrganization = organization(false, 'org-2');
			expect(seen).toEqual([true, false]);
			store.selectedOrganization = organization(false, 'org-3');
			expect(seen).toEqual([true, false]);

			store.featureTenant = [controls(false)];
			expect(seen).toEqual([true, false, true]);

			// -- the profile arrives, with the organization's own toggle
			store.user = member(controls(true, 'org-3'));
			expect(seen).toEqual([true, false, true, false]);
			subscription.unsubscribe();
		});
	});

	describe('a start the server refuses', () => {
		const answerStart = (status: number, body: object) =>
			http
				.expectOne(({ url }) => url.endsWith('/timesheet/timer/start'))
				.flush(body, { status, statusText: 'refused' });

		beforeEach(() => (store.selectedOrganization = organization(true)));

		it('because the web timer is off leaves the timer stopped', async () => {
			const start = service.toggle();
			expect(service.running).toBe(true);
			answerStart(403, REFUSAL);

			await expect(start).rejects.toMatchObject({ error: REFUSAL });
			expect(service.running).toBe(false);
			expect(WorkerStub.messages.at(-1)).toEqual({ isRunning: false });
		});

		it("because the web timer is off shows the server's reason when a quick action started it", async () => {
			service.openAndStartTimer();
			answerStart(403, REFUSAL);
			await new Promise((resolve) => setTimeout(resolve));

			expect(toastr.error).toHaveBeenCalledTimes(1);
			expect(toastr.error.mock.calls[0][0]).toBe(REFUSAL.message);
			expect(service.running).toBe(false);
		});

		it('only after another start took over the clock leaves that one running', async () => {
			const refused = service.toggle();
			const [refusedRequest] = http.match(({ url }) => url.endsWith('/timesheet/timer/start'));

			// -- the person moves on to an organization that allows the web timer, where nothing runs, and starts there
			store.selectedOrganization = organization(true, 'org-2');
			const status = service.checkTimerStatus({ organizationId: 'org-2', tenantId: 'tenant' });
			http.expectOne(({ url }) => url.endsWith('/timesheet/timer/status')).flush({ duration: 0, running: false });
			await status;
			expect(service.running).toBe(false);
			const started = service.toggle();
			answerStart(201, { id: 'log' });
			await started;

			refusedRequest.flush(REFUSAL, { status: 403, statusText: 'refused' });
			await expect(refused).rejects.toMatchObject({ error: REFUSAL });
			expect(service.running).toBe(true);
			expect(WorkerStub.messages.at(-1)).toMatchObject({ isRunning: true });
		});

		it('for any other reason is left to the caller, as before', async () => {
			const start = service.toggle();
			answerStart(400, { message: 'A project is required' });

			await expect(start).rejects.toMatchObject({ status: 400 });
			expect(service.running).toBe(true);
			expect(toastr.error).not.toHaveBeenCalled();
		});
	});
});
