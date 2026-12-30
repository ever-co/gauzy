import { CommonModule } from '@angular/common';
import { HttpTestingController } from '@angular/common/http/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { NgxPermissionsService } from 'ngx-permissions';
import {
	FeatureEnum,
	IFeatureOrganization,
	IOrganization,
	IRolePermission,
	IUser,
	PermissionsEnum
} from '@gauzy/contracts';
import {
	EmployeeStore,
	EmployeesService,
	LayoutService,
	OrganizationsService,
	QuickActionShortcutBridge,
	Store,
	TimeTrackerService,
	UsersOrganizationsService,
	getQuickActionId
} from '@gauzy/ui-core/core';
import { HeaderComponent } from './header.component';

/** jsdom has no Web Worker, and the timer service runs its clock in one: an inert stand-in. */
class WorkerStub {
	onmessage: ((event: MessageEvent) => void) | null = null;
	postMessage = jest.fn();
	terminate = jest.fn();
}

const TIMER_ACTIONS = ['startTimer', 'stopTimer'];

const organization = (allowWebTimer: boolean, id = 'org-1') =>
	({ id, tenantId: 'tenant', name: id, allowWebTimer }) as IOrganization;

/** The header of an employee who may track time, in an organization that turned the web timer off or not. */
describe('HeaderComponent, the web timer', () => {
	let fixture: ComponentFixture<HeaderComponent>;
	let store: Store;
	let timer: TimeTrackerService;
	const page = globalThis as { Worker: unknown };
	const originalWorker = page.Worker;

	beforeAll(() => (page.Worker = WorkerStub));
	afterAll(() => (page.Worker = originalWorker));

	const query = (selector: string) => (fixture.nativeElement as HTMLElement).querySelector(selector);
	const listed = () => fixture.componentInstance.createQuickActionsMenu.map(getQuickActionId);

	const create = async (controlsOn: boolean, allowWebTimer: boolean) => {
		localStorage.clear();
		TestBed.configureTestingModule({
			imports: [CommonModule],
			declarations: [HeaderComponent],
			providers: [
				EmployeeStore,
				EmployeesService,
				LayoutService,
				OrganizationsService,
				UsersOrganizationsService
			],
			// -- the header's own template is what is tested: the elements in it stay empty tags
			schemas: [NO_ERRORS_SCHEMA]
		});
		store = TestBed.inject(Store);
		timer = TestBed.inject(TimeTrackerService);
		TestBed.inject(NgxPermissionsService).loadPermissions([PermissionsEnum.TIME_TRACKER]);

		store.userRolePermissions = [{ permission: PermissionsEnum.TIME_TRACKER, enabled: true } as IRolePermission];
		store.featureTenant = [
			{
				featureId: 'controls',
				feature: { code: FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS },
				isEnabled: controlsOn
			} as unknown as IFeatureOrganization
		];
		store.user = {
			id: 'user',
			tenantId: 'tenant',
			employee: { id: 'employee', isTrackingEnabled: true }
		} as unknown as IUser;
		store.selectedOrganization = organization(allowWebTimer);

		fixture = TestBed.createComponent(HeaderComponent);
		await render();
	};

	/** Lets the permission directive answer, then renders. */
	const render = async () => {
		fixture.detectChanges();
		await new Promise((resolve) => setTimeout(resolve));
		fixture.detectChanges();
	};

	/** Runs what a shortcut is bound to, as its key press does; answers whether anything was bound. */
	const press = (shortcut: string) => TestBed.inject(QuickActionShortcutBridge).run(shortcut);

	const expectTimer = () => {
		expect(query('.timer-action')).not.toBeNull();
		expect(query('ngx-web-time-tracker')).not.toBeNull();
		expect(listed()).toEqual(expect.arrayContaining(TIMER_ACTIONS));

		const start = jest.spyOn(timer, 'openAndStartTimer').mockImplementation(() => undefined);
		expect(press('s')).toBe(true);
		expect(press('o')).toBe(true);
		expect(start).toHaveBeenCalledTimes(1);
		start.mockRestore();
	};

	const expectNoTimer = () => {
		expect(query('.timer-action')).toBeNull();
		expect(query('ngx-web-time-tracker')).toBeNull();
		expect(listed().filter((id) => TIMER_ACTIONS.includes(id))).toEqual([]);
		expect(press('s')).toBe(false);
		expect(press('o')).toBe(false);
	};

	it('shows the timer with the time tracking controls off, whatever the switch says', async () => {
		await create(false, false);
		expectTimer();
	});

	it('shows the timer while the organization allows it', async () => {
		await create(true, true);
		expectTimer();
	});

	it('shows no clock, no timer window, no timer actions and no timer shortcuts once it is turned off', async () => {
		await create(true, false);
		expectNoTimer();
	});

	it('keeps the other time tracking actions and their shortcuts', async () => {
		await create(true, false);
		const navigate = jest.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

		expect(listed()).toContain('viewTimeActivity');
		expect(press('shift+s')).toBe(true);
		expect(navigate.mock.calls[0][0]).toEqual(['pages/employees/activity/time-activities']);
	});

	it('follows a change of the selected organization without a reload', async () => {
		await create(true, true);
		timer.showTimerWindow = true;

		store.selectedOrganization = organization(false, 'org-2');
		await render();
		expectNoTimer();
		expect(timer.showTimerWindow).toBe(false);

		const http = TestBed.inject(HttpTestingController);
		const statusReads = () => http.match(({ url }) => url.endsWith('/timesheet/timer/status'));
		statusReads();
		store.selectedOrganization = organization(true, 'org-3');
		await render();
		expectTimer();
		// -- the clock reads what is running now: it was not followed while it was hidden
		expect(statusReads().map(({ request }) => request.params.get('organizationId'))).toContain('org-3');
	});
});
