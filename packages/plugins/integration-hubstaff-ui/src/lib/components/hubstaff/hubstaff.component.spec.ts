import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { NbDialogService } from '@nebular/theme';
import { NgxPermissionsService } from 'ngx-permissions';
import { BehaviorSubject, NEVER, Observable, of, Subject, throwError } from 'rxjs';
import {
	HubstaffAuthorizationState,
	HubstaffErrorCode,
	HubstaffRunOutcome,
	HubstaffSyncMode,
	IHubstaffRun,
	IHubstaffSyncState,
	PermissionsEnum
} from '@gauzy/contracts';
import { ErrorHandlingService, HubstaffService, Store, ToastrService } from '@gauzy/ui-core/core';
import { IntegrationHubstaffModule } from '../../integration-hubstaff-ui.module';
import { HubstaffRunStartDialogComponent } from '../run-start-dialog/run-start-dialog.component';
import { SettingsDialogComponent } from '../settings-dialog/settings-dialog.component';
import { HUBSTAFF_RUN_POLL_MS } from '../sync-runs/hubstaff-run.model';
import { HubstaffComponent } from './hubstaff.component';

const CONNECTION = '11111111-1111-4111-8111-111111111111';
const HUBSTAFF_ORGANIZATIONS = [{ id: 3, name: 'Studio' }];

const STATE = {
	integrationId: CONNECTION,
	syncMode: HubstaffSyncMode.CHANGES,
	updateMarginHours: 48,
	fullRunEveryDays: 7,
	authorizationState: HubstaffAuthorizationState.OK
} as IHubstaffSyncState;

const LIVE = {
	id: 'run-1',
	integrationId: CONNECTION,
	status: 'RUNNING',
	step: 'tasks',
	counts: {},
	issues: [],
	issuesNotListed: 0
} as IHubstaffRun;

const EXPIRED = new HttpErrorResponse({ status: 401, error: { code: HubstaffErrorCode.AUTHORIZATION_EXPIRED } });

describe('HubstaffComponent', () => {
	let fixture: ComponentFixture<HubstaffComponent>;
	let component: HubstaffComponent;
	let enabled: boolean;
	let toggles$: BehaviorSubject<unknown[]>;
	let hubstaff: Record<string, jest.Mock | Observable<unknown>>;
	let open: jest.Mock;
	let closed$: Subject<unknown>;
	let mayHaveStarted: boolean;
	let navigate: jest.Mock;
	let toastr: Record<string, jest.Mock>;
	let handleError: jest.Mock;

	const query = (name: string) => (fixture.nativeElement as HTMLElement).querySelector(`[data-test="${name}"]`);

	function click(name: string) {
		(query(name) as HTMLButtonElement).click();
		fixture.detectChanges();
	}

	/** Opens the page. The answers come at once here, while the page is being rendered, so it is rendered twice. */
	async function create() {
		fixture = TestBed.createComponent(HubstaffComponent);
		component = fixture.componentInstance;
		fixture.detectChanges(false);
		await permissionsRead();
	}

	/** The permission directive answers later, by promises. */
	async function permissionsRead() {
		for (let turn = 0; turn < 20; turn++) {
			await Promise.resolve();
		}
		fixture.detectChanges();
	}

	beforeEach(async () => {
		enabled = true;
		toggles$ = new BehaviorSubject<unknown[]>([]);
		closed$ = new Subject();
		mayHaveStarted = false;
		open = jest.fn(() => ({ onClose: closed$, componentRef: { instance: { mayHaveStarted } } }));
		navigate = jest.fn();
		toastr = { success: jest.fn(), info: jest.fn(), warning: jest.fn(), error: jest.fn() };
		handleError = jest.fn();
		hubstaff = {
			entitiesToSync$: of({ previousValue: [], currentValue: [] }),
			dateRangeActivity$: of({}),
			getIntegration: jest.fn(() => of([])),
			getOrganizations: jest.fn(() => of(HUBSTAFF_ORGANIZATIONS)),
			getProjects: jest.fn(() => of([])),
			autoSync: jest.fn(() => of([])),
			updateSettings: jest.fn(() => of([])),
			resetSettings: jest.fn(),
			getSyncState: jest.fn(() => of(STATE)),
			updateSyncOptions: jest.fn((_id: string, options: object) => of({ ...STATE, ...options })),
			getRuns: jest.fn(() => of({ items: [] })),
			getRun: jest.fn(() => of(LIVE))
		};
		await TestBed.configureTestingModule({
			// Not standalone: import the plugin NgModule that declares it, for the template's real scope.
			imports: [IntegrationHubstaffModule],
			providers: [
				{ provide: HubstaffService, useValue: hubstaff },
				{ provide: ErrorHandlingService, useValue: { handleError } },
				{ provide: ToastrService, useValue: toastr },
				{ provide: ActivatedRoute, useValue: { snapshot: { params: { id: CONNECTION } } } },
				{
					provide: Store,
					useValue: {
						selectedOrganization$: of({ id: 'org-1' }),
						featureToggles$: toggles$,
						featureOrganizations$: of([]),
						featureTenant$: of([]),
						preferredLanguage$: of('en'),
						hasFeatureEnabled: (feature: unknown) => feature === 'FEATURE_HUBSTAFF_SYNC_RUNS' && enabled,
						hasPermission: (permission: PermissionsEnum) =>
							TestBed.inject(NgxPermissionsService).getPermission(permission) !== undefined
					}
				}
			]
		}).compileComponents();
		TestBed.overrideProvider(NbDialogService, { useValue: { open } });
		jest.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(navigate);
		TestBed.inject(NgxPermissionsService).loadPermissions(['INTEGRATION_EDIT', 'INTEGRATION_ADD']);
	});

	afterEach(() => {
		fixture?.destroy();
		jest.useRealTimers();
	});

	describe('with sync runs off', () => {
		beforeEach(() => (enabled = false));

		it('keeps the button and the sync as they were, and asks for nothing of the runs', async () => {
			await create();

			expect(query('start-run')).toBeNull();
			expect((fixture.nativeElement as HTMLElement).querySelector('ngx-hubstaff-sync-runs')).toBeNull();
			click('auto-sync');

			expect(hubstaff['autoSync']).toHaveBeenCalledWith({
				integrationId: CONNECTION,
				hubstaffOrganizations: HUBSTAFF_ORGANIZATIONS,
				organizationId: 'org-1'
			});
			expect(toastr['success']).toHaveBeenCalledTimes(1);
			expect(open).not.toHaveBeenCalled();
			expect(hubstaff['getSyncState']).not.toHaveBeenCalled();
			expect(hubstaff['getRuns']).not.toHaveBeenCalled();
		});

		it('reads Hubstaff as before, so that an expired authorization leads away from the page', async () => {
			hubstaff['getOrganizations'] = jest.fn(() => throwError(() => EXPIRED));

			await create();

			expect(hubstaff['getOrganizations']).toHaveBeenCalledWith(CONNECTION, undefined);
			expect(handleError).toHaveBeenCalledWith(EXPIRED);
			expect(query('authorize-again')).toBeNull();
		});

		it('opens the settings as before, and saves them without sync options', async () => {
			await create();

			const saved = component.openSettingModal();
			expect(open).toHaveBeenCalledWith(SettingsDialogComponent);
			closed$.next(true);
			await saved;

			expect(hubstaff['updateSettings']).toHaveBeenCalledWith(CONNECTION);
			expect(hubstaff['updateSyncOptions']).not.toHaveBeenCalled();
		});
	});

	describe('with sync runs on', () => {
		it('opens the start dialog instead of syncing at once', async () => {
			await create();

			expect(query('auto-sync')).toBeNull();
			click('start-run');

			expect(open).toHaveBeenCalledWith(HubstaffRunStartDialogComponent, {
				context: { integrationId: CONNECTION, organizations: HUBSTAFF_ORGANIZATIONS, syncState: STATE }
			});
			expect(hubstaff['autoSync']).not.toHaveBeenCalled();
		});

		it('follows the run just started until it ends, and then reads the state again', async () => {
			jest.useFakeTimers();
			await create();
			click('start-run');

			closed$.next({ run: LIVE, alreadyRunning: false });
			fixture.detectChanges();
			expect(query('run-run-1')).not.toBeNull();
			expect(toastr['info']).not.toHaveBeenCalled();
			expect(hubstaff['getSyncState']).toHaveBeenCalledTimes(1);

			(hubstaff['getRun'] as jest.Mock).mockReturnValue(
				of({ ...LIVE, status: 'COMPLETED', outcome: HubstaffRunOutcome.SUCCEEDED })
			);
			jest.advanceTimersByTime(HUBSTAFF_RUN_POLL_MS * 4);

			expect(hubstaff['getRun']).toHaveBeenCalledTimes(1);
			expect(hubstaff['getSyncState']).toHaveBeenCalledTimes(2);
		});

		it('shows the live run, and no error, when the connection already has one', async () => {
			await create();
			click('start-run');

			closed$.next({ run: LIVE, alreadyRunning: true });
			fixture.detectChanges();

			expect(query('run-run-1')).not.toBeNull();
			expect(toastr['info']).toHaveBeenCalledTimes(1);
			expect(handleError).not.toHaveBeenCalled();
		});

		it('looks for the run until it is there when the dialog closed before the start was answered', async () => {
			jest.useFakeTimers();
			await create();
			mayHaveStarted = true;
			click('start-run');

			closed$.next(undefined);
			expect(hubstaff['getRuns']).toHaveBeenCalledTimes(2);

			// The server has not started it yet at the first two looks
			jest.advanceTimersByTime(HUBSTAFF_RUN_POLL_MS);
			expect(hubstaff['getRuns']).toHaveBeenCalledTimes(3);
			(hubstaff['getRuns'] as jest.Mock).mockReturnValue(of({ items: [LIVE] }));
			jest.advanceTimersByTime(HUBSTAFF_RUN_POLL_MS * 5);
			fixture.detectChanges();

			expect(hubstaff['getRuns']).toHaveBeenCalledTimes(4);
			expect(query('run-run-1')).not.toBeNull();
		});

		it('stops looking after half a minute for a run that was never started', async () => {
			jest.useFakeTimers();
			await create();
			mayHaveStarted = true;
			click('start-run');

			closed$.next(undefined);
			jest.advanceTimersByTime(10 * 60 * 1000);

			expect(hubstaff['getRuns']).toHaveBeenCalledTimes(1 + 1 + 6);
		});

		it('leaves the list as it is when the dialog closed without a start', async () => {
			jest.useFakeTimers();
			await create();
			click('start-run');

			closed$.next(undefined);
			jest.advanceTimersByTime(HUBSTAFF_RUN_POLL_MS * 2);

			expect(hubstaff['getRuns']).toHaveBeenCalledTimes(1);
		});

		it('offers no start to a user who may not edit integrations, and still lists the runs', async () => {
			TestBed.inject(NgxPermissionsService).flushPermissions();

			await create();

			expect(query('start-run')).toBeNull();
			expect(query('auto-sync')).toBeNull();
			expect((fixture.nativeElement as HTMLElement).querySelector('ngx-hubstaff-sync-runs')).not.toBeNull();
		});

		it('offers no start before the Hubstaff organizations are known', async () => {
			hubstaff['getOrganizations'] = jest.fn(() => NEVER);

			await create();

			expect((query('start-run') as HTMLButtonElement).disabled).toBe(true);
		});

		it('turns on when the feature does, without the page being opened again', async () => {
			enabled = false;
			await create();
			expect(query('auto-sync')).not.toBeNull();

			enabled = true;
			toggles$.next([{}]);
			fixture.detectChanges();
			await permissionsRead();

			expect(query('auto-sync')).toBeNull();
			expect(query('start-run')).not.toBeNull();
			expect(hubstaff['getSyncState']).toHaveBeenCalledTimes(1);
		});

		it('asks for no runs when the feature is turned off', async () => {
			await create();
			expect(hubstaff['getRuns']).toHaveBeenCalledTimes(1);

			enabled = false;
			toggles$.next([{}]);
			fixture.detectChanges();
			await permissionsRead();

			expect(query('auto-sync')).not.toBeNull();
			expect(hubstaff['getRuns']).toHaveBeenCalledTimes(1);
			expect(hubstaff['getSyncState']).toHaveBeenCalledTimes(1);
		});

		it('shows no banner while Hubstaff accepts the connection', async () => {
			await create();

			expect(query('authorize-again')).toBeNull();
		});

		it('says that the authorization expired and leads to the page that gives it again', async () => {
			hubstaff['getSyncState'] = jest.fn(() =>
				of({ ...STATE, authorizationState: HubstaffAuthorizationState.EXPIRED })
			);
			await create();

			expect(query('authorize-again')?.getAttribute('role')).toBe('alert');
			click('authorize');

			expect(navigate).toHaveBeenCalledWith(['/pages/integrations/hubstaff/regenerate']);
		});

		it('says so too when a read of Hubstaff is refused for it, and stays on the page', async () => {
			hubstaff['getOrganizations'] = jest.fn(() => throwError(() => EXPIRED));

			await create();

			expect(hubstaff['getOrganizations']).toHaveBeenCalledWith(CONNECTION, {
				staysOnExpiredAuthorization: true
			});
			expect(query('authorize-again')).not.toBeNull();
			expect(handleError).not.toHaveBeenCalled();
			expect(navigate).not.toHaveBeenCalled();
		});

		it('reports any other failed read as before', async () => {
			const failure = new HttpErrorResponse({ status: 502 });
			hubstaff['getOrganizations'] = jest.fn(() => throwError(() => failure));

			await create();

			expect(handleError).toHaveBeenCalledWith(failure);
			expect(query('authorize-again')).toBeNull();
		});

		it('offers the sync options in the settings, and saves them with the settings', async () => {
			await create();

			const saved = component.openSettingModal();
			expect(open).toHaveBeenCalledWith(SettingsDialogComponent, {
				context: { syncRunsEnabled: true, syncState: STATE }
			});
			const syncOptions = { syncMode: HubstaffSyncMode.CHANGES, updateMarginHours: 24, fullRunEveryDays: 14 };
			closed$.next({ syncOptions });
			await saved;

			expect(hubstaff['updateSettings']).toHaveBeenCalledWith(CONNECTION);
			expect(hubstaff['updateSyncOptions']).toHaveBeenCalledWith(CONNECTION, syncOptions);
			expect(component.syncState).toMatchObject(syncOptions);
			expect(toastr['success']).toHaveBeenCalledTimes(1);
		});

		it('keeps the saved options when a read of the state from before answers after them', async () => {
			await create();
			const late = new Subject<IHubstaffSyncState>();
			(hubstaff['getSyncState'] as jest.Mock).mockReturnValue(late);
			component.loadSyncState();

			const saved = component.openSettingModal();
			closed$.next({ syncOptions: { syncMode: HubstaffSyncMode.RANGE } });
			await saved;
			late.next(STATE);

			expect(component.syncState?.syncMode).toBe(HubstaffSyncMode.RANGE);
		});

		it('says that only the other settings were saved when the options are refused', async () => {
			hubstaff['updateSyncOptions'] = jest.fn(() => throwError(() => new HttpErrorResponse({ status: 400 })));
			await create();

			const saved = component.openSettingModal();
			closed$.next({ syncOptions: { syncMode: HubstaffSyncMode.RANGE } });
			await saved;

			expect(hubstaff['updateSettings']).toHaveBeenCalledTimes(1);
			expect(toastr['warning']).toHaveBeenCalledTimes(1);
			expect(toastr['warning']).toHaveBeenCalledWith('INTEGRATIONS.HUBSTAFF_PAGE.OPTIONS.NOT_SAVED');
			expect(handleError).toHaveBeenCalledTimes(1);
			expect(toastr['success']).not.toHaveBeenCalled();
		});

		it('leaves the options out for a user who may not edit integrations', async () => {
			TestBed.inject(NgxPermissionsService).flushPermissions();
			await create();

			void component.openSettingModal();

			expect(open).toHaveBeenCalledWith(SettingsDialogComponent, {
				context: { syncRunsEnabled: true, syncState: null }
			});
		});
	});
});
