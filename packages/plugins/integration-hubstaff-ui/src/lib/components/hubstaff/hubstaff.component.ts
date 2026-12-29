import { Component, OnInit, OnDestroy, ChangeDetectionStrategy, ViewChild } from '@angular/core';
import { TitleCasePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import {
	Observable,
	Subscription,
	catchError,
	combineLatest,
	distinctUntilChanged,
	filter,
	finalize,
	firstValueFrom,
	map,
	of,
	switchMap,
	take,
	takeWhile,
	tap,
	throwError,
	timer
} from 'rxjs';
import { NbDialogService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import {
	FeatureEnum,
	ID,
	IHubstaffOrganization,
	IHubstaffProject,
	IHubstaffSyncState,
	IOrganization,
	PermissionsEnum
} from '@gauzy/contracts';
import {
	ErrorHandlingService,
	HubstaffService,
	isHubstaffAuthorizationExpired,
	Store,
	ToastrService
} from '@gauzy/ui-core/core';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import { HubstaffRunStartDialogComponent, IHubstaffRunStarted } from '../run-start-dialog/run-start-dialog.component';
import { ISettingsDialogResult, SettingsDialogComponent } from '../settings-dialog/settings-dialog.component';
import { HUBSTAFF_RUN_POLL_MS, isAuthorizationExpired } from '../sync-runs/hubstaff-run.model';
import { HubstaffSyncRunsComponent } from '../sync-runs/sync-runs.component';

/** How many times more the page looks for a run whose start was not answered: for half a minute. */
const STARTED_RUN_LOOKS = 6;

/** The feature of Hubstaff sync runs, contributed by the integration's API plugin: the platform's enum does not list it. */
const HUBSTAFF_SYNC_RUNS_FEATURE = 'FEATURE_HUBSTAFF_SYNC_RUNS' as unknown as FeatureEnum;

@UntilDestroy({ checkProperties: true })
@Component({
    selector: 'ngx-hubstaff',
    templateUrl: './hubstaff.component.html',
    styleUrls: ['./hubstaff.component.scss'],
    providers: [TitleCasePipe],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class HubstaffComponent extends TranslationBaseComponent implements OnInit, OnDestroy {
	/**
	 * Stable permission array for `*ngxPermissionsOnly`.
	 * 🛑 Never inline the literal in the binding: a new array on every change-detection
	 * cycle makes ngx-permissions re-validate forever under default change detection,
	 * which pins the main thread and the view never finishes rendering.
	 */
	public readonly permGateIntegrationEdit = Object.freeze(['INTEGRATION_EDIT']) as string[];

	public settingsSmartTable: any;
	public organizations$: Observable<IHubstaffOrganization[]>;
	public organizations: IHubstaffOrganization[] = [];
	public projects$: Observable<IHubstaffProject[]>;
	public projects: IHubstaffProject[] = [];
	public organization: IOrganization;
	public selectedProjects: IHubstaffProject[] = [];
	public loading: boolean;
	public integrationId: ID;

	/** Whether Hubstaff syncs run in the background here; without it the page syncs as it always did. */
	public syncRunsEnabled = false;
	/** The connection's sync options and state; none until read, or when sync runs are off. */
	public syncState: IHubstaffSyncState | null = null;

	@ViewChild(HubstaffSyncRunsComponent) private readonly _runs?: HubstaffSyncRunsComponent;

	/** Hubstaff refused a read of this page for the connection's authorization. */
	private _readRefused = false;
	private _readingState?: Subscription;

	constructor(
		private readonly _router: Router,
		public readonly _translateService: TranslateService,
		private readonly _hubstaffService: HubstaffService,
		private readonly _activatedRoute: ActivatedRoute,
		private readonly _errorHandlingService: ErrorHandlingService,
		private readonly _toastrService: ToastrService,
		private readonly _dialogService: NbDialogService,
		private readonly _store: Store,
		private readonly _titlecasePipe: TitleCasePipe
	) {
		super(_translateService);
	}

	ngOnInit() {
		this._loadSettingsSmartTable();
		this._applyTranslationOnSmartTable();
		// First: whether sync runs are on decides how the reads below tell an expired authorization
		this._watchSyncRuns();
		this._setTokenAndLoadOrganizations();

		this._store.selectedOrganization$
			.pipe(
				filter((organization: IOrganization) => !!organization),
				tap((organization: IOrganization) => (this.organization = organization)),
				untilDestroyed(this)
			)
			.subscribe();
	}

	ngOnDestroy(): void {}

	/** Whether the connection must be authorized again, by its state or by what this page's reads were answered. */
	get authorizationExpired(): boolean {
		return this._readRefused || isAuthorizationExpired(this.syncState);
	}

	/** Follows whether sync runs are on for the tenant and the selected organization, and reads the sync state while they are. */
	private _watchSyncRuns(): void {
		combineLatest([
			this._store.featureToggles$,
			this._store.featureOrganizations$,
			this._store.featureTenant$,
			this._store.selectedOrganization$.pipe(
				map((organization: IOrganization) => organization?.id),
				distinctUntilChanged()
			)
		])
			.pipe(
				map(([, , , organizationId]) => ({
					organizationId,
					enabled: this._store.hasFeatureEnabled(HUBSTAFF_SYNC_RUNS_FEATURE)
				})),
				distinctUntilChanged(
					(before, now) => before.enabled === now.enabled && before.organizationId === now.organizationId
				),
				untilDestroyed(this)
			)
			.subscribe(({ enabled }) => {
				this.syncRunsEnabled = enabled;
				this.syncState = null;
				this.loadSyncState();
				if (enabled) {
					this._runs?.reload();
				}
			});
	}

	/** Reads the connection's sync options and state; the page works without them, so a failed read only says so. */
	loadSyncState(): void {
		this._readingState?.unsubscribe();
		if (!this.syncRunsEnabled) {
			return;
		}
		this._readingState = this._hubstaffService
			.getSyncState(this._activatedRoute.snapshot.params.id)
			.pipe(
				catchError((error) => {
					this._errorHandlingService.handleError(error);
					return of(null);
				}),
				filter((state) => !!state),
				untilDestroyed(this)
			)
			.subscribe((state: IHubstaffSyncState) => (this.syncState = state));
	}

	/**
	 * Handles a failed read of Hubstaff. With sync runs on, an expired authorization is told by the page's banner, and
	 * its runs stay in view; otherwise the user was already sent to authorize again.
	 */
	private _readFailed(error: unknown): Observable<any[]> {
		if (this.syncRunsEnabled && isHubstaffAuthorizationExpired(error as HttpErrorResponse)) {
			this._readRefused = true;
		} else {
			this._errorHandlingService.handleError(error);
		}
		return of([]);
	}

	/**
	 * Fetches and sets the Hubstaff integration data from the ActivatedRoute data.
	 */
	private _setTokenAndLoadOrganizations() {
		this.integrationId = this._activatedRoute.snapshot.params.id;
		this._hubstaffService.getIntegration(this.integrationId).pipe(untilDestroyed(this)).subscribe();

		// Fetch organizations for the given integration: the server reads Hubstaff with the connection's stored token.
		this.loading = true;
		this.organizations$ = this._hubstaffService.getOrganizations(this.integrationId, this._readOptions).pipe(
			tap((organizations) => {
				this.organizations = organizations;
				this._readRefused = false;
			}),
			catchError((error) => this._readFailed(error)),
			finalize(() => (this.loading = false))
		);
	}

	/**
	 * Load Smart Table settings to configure the component.
	 */
	private _loadSettingsSmartTable() {
		this.settingsSmartTable = {
			selectedRowIndex: -1,
			selectMode: 'multi',
			actions: {
				add: false,
				edit: false,
				delete: false,
				select: true
			},
			columns: {
				name: {
					title: this.getTranslation('SM_TABLE.NAME'),
					type: 'string',
					isFilterable: false
				},
				description: {
					title: this.getTranslation('SM_TABLE.DESCRIPTION'),
					type: 'string',
					isFilterable: false
				},
				status: {
					title: this.getTranslation('SM_TABLE.STATUS'),
					type: 'string',
					valuePrepareFunction: (_: string) => this._titlecasePipe.transform(_)
				}
			}
		};
	}

	/**
	 *
	 * @param organization
	 */
	selectOrganization(organization) {
		this.projects$ = organization ? this._fetchProjects(organization) : of([]);
	}

	/**
	 * Fetches projects for a given organization.
	 * @param organization
	 * @returns
	 */
	private _fetchProjects(organization) {
		this.loading = true;
		//	Fetch projects for the given organization
		return this._hubstaffService.getProjects(organization.id, this.integrationId, this._readOptions).pipe(
			// Update component state with fetched projects
			tap((projects) => {
				this.projects = projects;
				this._readRefused = false;
			}),
			// Handle errors
			catchError((error) => this._readFailed(error)),
			finalize(() => (this.loading = false))
		);
	}

	/** With sync runs on, the page says itself that the authorization has expired, instead of leaving for the page that renews it. */
	private get _readOptions(): { staysOnExpiredAuthorization: boolean } | undefined {
		return this.syncRunsEnabled ? { staysOnExpiredAuthorization: true } : undefined;
	}

	/**
	 *  Select a Hubstaff project.
	 * @param param0
	 */
	selectProject({ selected }) {
		this.selectedProjects = selected;
	}

	/**
	 * Initiates a manual synchronization process for Hubstaff projects.
	 * @returns
	 */
	syncProjects() {
		if (!this.organization) {
			return;
		}
		const { id: organizationId } = this.organization;
		this._hubstaffService
			.syncProjects(this.selectedProjects, this.integrationId, organizationId)
			.pipe(
				tap(() => {
					this._toastrService.success(
						this.getTranslation('INTEGRATIONS.HUBSTAFF_PAGE.SYNCED_PROJECTS'),
						this.getTranslation('TOASTR.TITLE.SUCCESS')
					);
				}),
				catchError((error) => {
					this._errorHandlingService.handleError(error);
					return of(null);
				}),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/**
	 * Initiates a manual synchronization process for Hubstaff projects.
	 * @returns
	 */
	autoSync() {
		if (!this.organization) {
			return;
		}
		const { id: organizationId } = this.organization;
		this.loading = true;
		this._hubstaffService
			.autoSync({
				integrationId: this.integrationId,
				hubstaffOrganizations: this.organizations,
				organizationId
			})
			.pipe(
				tap((es) => {
					this._toastrService.success(
						this.getTranslation('INTEGRATIONS.HUBSTAFF_PAGE.SYNCED_ENTITIES'),
						this.getTranslation('TOASTR.TITLE.SUCCESS')
					);
				}),
				catchError((error) => {
					this._errorHandlingService.handleError(error);
					return of(null);
				}),
				finalize(() => (this.loading = false)),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/**
	 * Asks what a sync run reads and starts it: the runs panel shows it, or the live run when the connection already has
	 * one.
	 */
	openRunStart(): void {
		const dialog = this._dialogService.open(HubstaffRunStartDialogComponent, {
			context: {
				integrationId: this.integrationId,
				organizations: this.organizations,
				syncState: this.syncState
			}
		});
		dialog.onClose.pipe(untilDestroyed(this)).subscribe((started?: IHubstaffRunStarted) => {
			if (!started) {
				if (dialog.componentRef.instance.mayHaveStarted) {
					this._lookForStartedRun();
				}
				return;
			}
			if (started.alreadyRunning) {
				this._toastrService.info(
					this.getTranslation('INTEGRATIONS.HUBSTAFF_PAGE.RUNS.ALREADY_RUNNING'),
					this.getTranslation('INTEGRATIONS.HUBSTAFF_PAGE.RUNS.TITLE')
				);
			}
			this._runs?.follow(started.run);
		});
	}

	/**
	 * Lists the runs again after a start whose answer is not known: at once, and then a few more times until a run is
	 * live, as the server may still be starting it.
	 */
	private _lookForStartedRun(): void {
		this._runs?.reload();
		timer(HUBSTAFF_RUN_POLL_MS, HUBSTAFF_RUN_POLL_MS)
			.pipe(
				take(STARTED_RUN_LOOKS),
				takeWhile(() => !this._runs?.hasLiveRun()),
				untilDestroyed(this)
			)
			.subscribe(() => this._runs?.reload());
	}

	/**
	 * Opens a modal popover for integration settings if the 'integration' object is defined.
	 * @returns
	 */
	async openSettingModal() {
		const dialog = this.syncRunsEnabled
			? this._dialogService.open(SettingsDialogComponent, {
					context: {
						syncRunsEnabled: true,
						// The sync options, for those who may change them
						syncState: this._store.hasPermission(PermissionsEnum.INTEGRATION_EDIT) ? this.syncState : null
					}
				})
			: this._dialogService.open(SettingsDialogComponent);
		const data: ISettingsDialogResult | true | undefined = await firstValueFrom(dialog.onClose);

		if (!data) {
			this._hubstaffService.resetSettings();
			return;
		}

		// Update integration settings
		const syncOptions = data === true ? undefined : data.syncOptions;
		const settings$ = this._hubstaffService.updateSettings(this.integrationId);
		settings$
			.pipe(
				switchMap((settings) =>
					syncOptions
						? this._hubstaffService.updateSyncOptions(this.integrationId, syncOptions).pipe(
								tap((state) => {
									// A read of the state still under way may answer with the options of before
									this._readingState?.unsubscribe();
									this.syncState = state;
								}),
								catchError((error) => {
									// The settings before them are saved by now: say so beside the error
									this._toastrService.warning(
										this.getTranslation('INTEGRATIONS.HUBSTAFF_PAGE.OPTIONS.NOT_SAVED')
									);
									return throwError(() => error);
								})
							)
						: of(settings)
				),
				tap(() => {
					this._toastrService.success(
						this.getTranslation('INTEGRATIONS.HUBSTAFF_PAGE.SETTINGS_UPDATED'),
						this.getTranslation('TOASTR.TITLE.SUCCESS')
					);
				}),
				catchError((error) => {
					this._errorHandlingService.handleError(error);
					return of(null);
				}),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/**
	 * Apply translations to a Smart Table component when the language changes.
	 */
	private _applyTranslationOnSmartTable() {
		this.translateService.onLangChange
			.pipe(
				tap(() => {
					this._loadSettingsSmartTable();
				}),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/**
	 * Navigate to the "Integrations" page.
	 */
	navigateToIntegrations(): void {
		this._router.navigate(['/pages/integrations']);
	}

	/**
	 * Navigates to the 'Reset Integration' route within the Hubstaff integration setup wizard.
	 */
	navigateToResetIntegration(): void {
		this._router.navigate(['/pages/integrations/hubstaff/regenerate']);
	}
}
