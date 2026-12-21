import { Component, inject, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { Observable, combineLatest, map, BehaviorSubject, merge } from 'rxjs';
import { debounceTime, filter, tap } from 'rxjs/operators';
import { TranslateService } from '@ngx-translate/core';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { NgxPermissionsService } from 'ngx-permissions';
import { omit } from 'underscore';
import {
	IOrganization,
	JobPostSourceEnum,
	IJobPreset,
	IJobPresetUpworkJobSearchCriterion,
	IJobSearchCategory,
	IJobSearchOccupation,
	IMatchingCriterions,
	JobPostTypeEnum,
	ISelectedEmployee,
	IGetJobPresetInput,
	ID,
	LanguagesEnum
} from '@gauzy/contracts';
import { distinctUntilChange, isEmpty, isNotEmpty } from '@gauzy/ui-core/common';
import {
	ErrorHandlingService,
	JobPresetService,
	JobSearchCategoryService,
	JobSearchOccupationService,
	Store,
	ToastrService
} from '@gauzy/ui-core/core';
import { I18nService, TranslationBaseComponent } from '@gauzy/ui-core/i18n';

interface CriterionSyncError {
	code?: string;
	savedLocally?: boolean;
	savedCriterionId?: ID;
}

interface PendingCriterion {
	saved?: ID;
	removed?: ID;
	preset?: ID;
}

function localSaveReceipt(error: unknown): CriterionSyncError | undefined {
	const response = error as CriterionSyncError & { error?: CriterionSyncError };
	const body = response?.error ?? response;
	return body?.savedLocally === true && body.code === 'CRITERIA_SYNC_UNCONFIRMED' ? body : undefined;
}

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-job-matching',
	templateUrl: './job-matching.component.html',
	styleUrls: ['./job-matching.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class JobMatchingComponent extends TranslationBaseComponent implements OnInit {
	/**
	 * Stable permission array for `*ngxPermissionsOnly`.
	 * 🛑 Never inline the literal in the binding: a new array on every change-detection
	 * cycle makes ngx-permissions re-validate forever under default change detection,
	 * which pins the main thread and the view never finishes rendering.
	 */
	public readonly permGateOrgJobMatchingViewAllOrgView = Object.freeze(['ORG_JOB_MATCHING_VIEW', 'ALL_ORG_VIEW']) as string[];

	public criterionForm = {
		jobSource: JobPostSourceEnum.UPWORK,
		jobPresetId: null
	};

	private readonly _ngxPermissionsService = inject(NgxPermissionsService);
	private readonly _store = inject(Store);
	private readonly _i18nService = inject(I18nService);
	private readonly _jobPresetService = inject(JobPresetService);
	private readonly _jobSearchOccupationService = inject(JobSearchOccupationService);
	private readonly _jobSearchCategoryService = inject(JobSearchCategoryService);
	private readonly _toastrService = inject(ToastrService);
	private readonly _errorHandlingService = inject(ErrorHandlingService);

	public JobPostSourceEnum = JobPostSourceEnum;
	public JobPostTypeEnum = JobPostTypeEnum;
	public jobPresets: IJobPreset[] = [];
	public categories: IJobSearchCategory[] = [];
	public occupations: IJobSearchOccupation[] = [];
	public criterions: IMatchingCriterions[] = [];
	public hasAnyChanges: boolean = false;
	public hasAddPreset$: Observable<boolean> = this._store.selectedEmployee$.pipe(
		map((employee: ISelectedEmployee) => !(!!employee && !!employee.id))
	);
	public selectedEmployeeId: ID;
	public organization: IOrganization;
	private payloads$: BehaviorSubject<object | null> = new BehaviorSubject(null);
	private readonly savingCriteria = new Set<string>();
	private readonly pendingCriteria = new Map<string, PendingCriterion>();
	private criteriaRead = 0;

	constructor() {
		super(inject(TranslateService));
	}

	ngOnInit(): void {
		// Initialize UI permissions
		this.initializeUiPermissions();
		// Initialize UI languages and Update Locale
		this.initializeUiLanguagesAndLocale();

		this.payloads$
			.pipe(
				debounceTime(100),
				distinctUntilChange(),
				filter((payloads: IGetJobPresetInput) => !!payloads),
				tap(() => this.getJobPresets()),
				untilDestroyed(this)
			)
			.subscribe();

		// Get Organization
		const storeOrganization$ = this._store.selectedOrganization$.pipe(
			distinctUntilChange(),
			filter((organization: IOrganization) => !!organization),
			tap((organization: IOrganization) => (this.organization = organization)),
			tap(() => {
				this.getCategories();
				this.getOccupations();
			}),
			untilDestroyed(this)
		);

		// Get Employee
		const storeEmployee$ = this._store.selectedEmployee$.pipe(
			distinctUntilChange(),
			filter((employee: ISelectedEmployee) => !!employee),
			tap((employee: ISelectedEmployee) => (this.selectedEmployeeId = employee.id)),
			tap(() => this.getEmployeeCriterions()),
			untilDestroyed(this)
		);

		combineLatest([storeOrganization$, storeEmployee$])
			.pipe(
				distinctUntilChange(),
				tap(() => this.preparePayloads()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/**
	 * Initialize UI permissions
	 */
	private initializeUiPermissions() {
		// Load permissions
		const permissions = this._store.userRolePermissions.map(({ permission }) => permission);
		this._ngxPermissionsService.flushPermissions(); // Flush permissions
		this._ngxPermissionsService.loadPermissions(permissions); // Load permissions
	}

	/**
	 * Initialize UI languages and Update Locale
	 */
	private initializeUiLanguagesAndLocale() {
		// Observable that emits when preferred language changes.
		const preferredLanguage$ = merge(this._store.preferredLanguage$, this._i18nService.preferredLanguage$).pipe(
			distinctUntilChange(),
			filter((lang: string | LanguagesEnum) => !!lang),
			tap((lang: string | LanguagesEnum) => {
				this.translateService.use(lang);
			}),
			untilDestroyed(this)
		);

		// Subscribe to initiate the stream
		preferredLanguage$.subscribe();
	}

	/**
	 * Prepare Unique Payloads
	 *
	 * @returns
	 */
	preparePayloads() {
		if (!this.organization) {
			return;
		}

		// Get Organization
		const { id: organizationId, tenantId } = this.organization;

		// Prepare Payloads
		const request: IGetJobPresetInput = {
			tenantId,
			organizationId,
			...(this.selectedEmployeeId ? { employeeId: this.selectedEmployeeId } : {})
		};

		this.payloads$.next(request);
	}

	/**
	 * Get Job Presets
	 *
	 * @returns
	 */
	async getJobPresets() {
		if (!this.organization) {
			return;
		}

		try {
			const payloads: IGetJobPresetInput = this.payloads$.getValue();
			const jobPresets = await this._jobPresetService.getJobPresets(payloads);
			this.jobPresets = jobPresets;

			if (this.selectedEmployeeId) {
				this.criterionForm.jobPresetId = jobPresets.length > 0 ? jobPresets[0].id : null;
			}
		} catch (error) {
			console.error('Error while retrieving job presets', error);
			this._errorHandlingService.handleError(error);
		}
	}

	private criteriaScope(): string {
		return JSON.stringify([this.organization?.tenantId, this.organization?.id, this.selectedEmployeeId]);
	}

	// A partial save has already committed. Keep the form read-only to submissions until
	// a fresh read confirms that row. Older servers may omit the ID, but must return saved rows.
	private confirmsSave(scope: string, rows: IMatchingCriterions[]): boolean {
		const expected = this.pendingCriteria.get(scope);
		if (!expected) return true;
		if (!Array.isArray(rows) || !rows.every((row) => !!row?.id)) return false;
		if (expected.removed) return rows.every((row) => row.id !== expected.removed);
		if (expected.preset) return rows.every((row) => row.jobPresetId === expected.preset);
		return rows.some((row) => !expected.saved || row.id === expected.saved);
	}

	async getEmployeeCriterions(keepDraft = false) {
		if (!this.organization) return;
		const scope = this.criteriaScope();
		const read = ++this.criteriaRead;
		if (!keepDraft) this.criterions = [];
		if (!this.selectedEmployeeId) return;

		try {
			const rows = await this._jobPresetService.getEmployeeCriterions(this.selectedEmployeeId);
			if (read !== this.criteriaRead || scope !== this.criteriaScope()) return;
			if (!this.confirmsSave(scope, rows)) {
				this._toastrService.warning('TOASTR.MESSAGE.JOB_MATCHING_RELOAD_REQUIRED');
				return;
			}
			this.pendingCriteria.delete(scope);
			this.criterions = rows;
			if (isEmpty(rows)) this.addNewCriterion();
		} catch {
			this._toastrService.warning('TOASTR.MESSAGE.JOB_MATCHING_RELOAD_REQUIRED');
		}
	}

	/**
	 * Add new preset from here
	 *
	 * @param name
	 */
	addPreset = async (name: string) => {
		if (!this.organization) {
			return;
		}

		try {
			const { id: organizationId, tenantId } = this.organization;
			const jobPreset = await this._jobPresetService.createJobPreset({
				name,
				tenantId,
				organizationId,
				...(this.selectedEmployeeId ? { employees: [{ id: this.selectedEmployeeId }] } : [])
			});
			this.jobPresets = this.jobPresets.concat([jobPreset]);
			this.criterionForm.jobPresetId = jobPreset.id;

			this.criterions = [];
			this.addNewCriterion();
		} catch (error) {
			console.error('Error while creating job presets', error);
			this._errorHandlingService.handleError(error);
		}
	};

	async onPresetSelected(jobPreset: IJobPreset) {
		if (this.selectedEmployeeId) {
			await this.updateEmployeePreset(jobPreset?.id ?? null);
			return;
		}
		try {
			this.criterions = [];
			if (jobPreset) {
				const { jobPresetCriterions = [] } = await this._jobPresetService.getJobPreset(jobPreset.id);
				if (isNotEmpty(jobPresetCriterions)) {
					this.criterions = jobPresetCriterions;
				} else {
					this.addNewCriterion();
				}
			}
			this.hasAnyChanges = false;
		} catch (error) {
			this._errorHandlingService.handleError(error);
		}
	}

	/**
	 * On Source Selected
	 *
	 * @returns
	 */
	onSourceSelected() {
		this.criterionForm.jobPresetId = null;
		this.updateEmployeePreset();
	}

	/**
	 * Update Employee Preset
	 *
	 * @returns
	 */
	async updateEmployeePreset(jobPresetId: ID | null = this.criterionForm.jobPresetId) {
		if (!this.organization || !this.selectedEmployeeId) return;
		const scope = this.criteriaScope();
		if (this.savingCriteria.has(scope)) return;
		this.savingCriteria.add(scope);
		try {
			if (!jobPresetId || this.pendingCriteria.has(scope)) {
				await this.getEmployeeCriterions(true);
				return;
			}
			await this.persistEmployeePreset(scope, jobPresetId);
		} finally {
			this.savingCriteria.delete(scope);
		}
	}

	private async persistEmployeePreset(scope: string, jobPresetId: ID) {
		const { id: organizationId, tenantId } = this.organization;
		try {
			// The receipt contains presets. Their IDs must never be used as employee criterion IDs.
			await this._jobPresetService.saveEmployeePreset({
				source: this.criterionForm.jobSource,
				jobPresetIds: [jobPresetId],
				employeeId: this.selectedEmployeeId,
				tenantId,
				organizationId
			});
		} catch (error) {
			if (!localSaveReceipt(error)) {
				this._toastrService.error('TOASTR.MESSAGE.JOB_MATCHING_ERROR');
				return;
			}
			if (scope === this.criteriaScope()) this._toastrService.warning('TOASTR.MESSAGE.JOB_MATCHING_SAVED_LOCALLY');
		}
		this.pendingCriteria.set(scope, { preset: jobPresetId });
		if (scope !== this.criteriaScope()) return;
		this.hasAnyChanges = false;
		await this.getEmployeeCriterions(true);
	}

	/**
	 * Save Job Preset
	 *
	 * @returns
	 */
	async saveJobPreset() {
		if (!this.organization || !this.criterionForm.jobPresetId) {
			return;
		}

		// Get Organization
		const { id: organizationId, tenantId } = this.organization;
		const { jobPresetId } = this.criterionForm;

		// Create job preset
		const request: IJobPreset = {
			id: jobPresetId,
			tenantId,
			organizationId
		};

		// Update criterions
		if (this.criterions && this.criterions.length > 0) {
			request.jobPresetCriterions = this.criterions
				.map((item): IJobPresetUpworkJobSearchCriterion => omit(item, 'employeeId', 'id', 'jobPresetId'))
				.filter((criterion) => Object.values(criterion).length > 0);
		}

		// Create job preset
		const jobPreset = await this._jobPresetService.createJobPreset(request);

		// Update criterions
		if (jobPreset) {
			this.hasAnyChanges = false;
			this._toastrService.success('TOASTR.MESSAGE.PRESET_SAVED');
		}
	}

	/**
	 * Save Criterion
	 *
	 * @param criterion
	 */
	async saveCriterion(criterion?: IMatchingCriterions) {
		if (!this.organization || !criterion || !this.criterions.includes(criterion)) return;

		const scope = this.criteriaScope();
		if (this.savingCriteria.has(scope)) return;
		this.savingCriteria.add(scope);
		try {
			if (this.pendingCriteria.has(scope)) {
				await this.getEmployeeCriterions(true);
				return;
			}
			await this.persistCriterion(criterion, scope);
		} finally {
			this.savingCriteria.delete(scope);
		}
	}

	private async persistCriterion(criterion: IMatchingCriterions, scope: string) {
		const { id: organizationId, tenantId } = this.organization;
		const employeeId = this.selectedEmployeeId;
		const input = { ...criterion, tenantId, organizationId };
		this.hasAnyChanges = true;

		try {
			const saved = employeeId
				? await this._jobPresetService.createEmployeeCriterion(employeeId, input)
				: await this._jobPresetService.createJobPresetCriterion(this.criterionForm.jobPresetId, input);
			const index = this.criterions.indexOf(criterion);
			if (scope !== this.criteriaScope() || index < 0) return;
			this.criterions[index] = saved;
			this._toastrService.success('TOASTR.MESSAGE.JOB_MATCHING_SAVED');
		} catch (error) {
			const receipt = employeeId && localSaveReceipt(error);
			if (!receipt) {
				this._toastrService.error('TOASTR.MESSAGE.JOB_MATCHING_ERROR');
				return;
			}
			this.pendingCriteria.set(scope, { saved: receipt.savedCriterionId ?? criterion.id });
			if (scope !== this.criteriaScope()) return;
			this._toastrService.warning('TOASTR.MESSAGE.JOB_MATCHING_SAVED_LOCALLY');
			await this.getEmployeeCriterions(true);
		}
	}

	/**
	 * Delete criterion
	 *
	 * @param index
	 * @param criterion
	 * @returns
	 */
	async deleteCriterions(index: number, criterion: IMatchingCriterions) {
		const scope = this.criteriaScope();
		if (this.savingCriteria.has(scope) || this.criterions[index] !== criterion) return;
		this.savingCriteria.add(scope);
		try {
			if (this.pendingCriteria.has(scope)) {
				await this.getEmployeeCriterions(true);
				return;
			}
			if (criterion.id && !(await this.removeCriterion(scope, criterion.id))) return;
			if (scope !== this.criteriaScope() || this.criterions[index] !== criterion) return;
			this.criterions.splice(index, 1);
			if (this.criterions.length === 0) this.addNewCriterion();
		} finally {
			this.savingCriteria.delete(scope);
		}
	}

	private async removeCriterion(scope: string, id: ID): Promise<boolean> {
		const employeeId = this.selectedEmployeeId;
		this.hasAnyChanges = true;
		try {
			if (employeeId) await this._jobPresetService.deleteEmployeeCriterion(employeeId, id);
			else await this._jobPresetService.deleteJobPresetCriterion(id);
			if (scope !== this.criteriaScope()) return false;
			this._toastrService.success('TOASTR.MESSAGE.JOB_MATCHING_DELETED');
			return true;
		} catch (error) {
			if (!employeeId || !localSaveReceipt(error)) {
				this._toastrService.error('TOASTR.MESSAGE.JOB_MATCHING_ERROR');
				return false;
			}
			this.pendingCriteria.set(scope, { removed: id });
			if (scope === this.criteriaScope()) {
				this._toastrService.warning('TOASTR.MESSAGE.JOB_MATCHING_DELETED_LOCALLY');
				await this.getEmployeeCriterions(true);
			}
			return false;
		}
	}

	/**
	 * Add new criterion
	 *
	 * @param criterion
	 */
	addNewCriterion(
		criterion: IMatchingCriterions = {
			jobType: JobPostTypeEnum.HOURLY
		}
	) {
		this.criterions.push(criterion);
	}

	/**
	 * Get Categories
	 */
	async getCategories() {
		if (!this.organization) {
			return;
		}

		try {
			const { id: organizationId, tenantId } = this.organization;
			const { jobSource } = this.criterionForm;

			// Get Categories
			const categories = await this._jobSearchCategoryService.getAll({
				tenantId,
				organizationId,
				jobSource
			});

			// Set Categories
			this.categories = categories.items;
		} catch (error) {
			console.error('Error while retrieving job categories', error);
		}
	}

	/**
	 * Get Occupations
	 */
	async getOccupations() {
		if (!this.organization) {
			return;
		}

		try {
			const { id: organizationId, tenantId } = this.organization;
			const { jobSource } = this.criterionForm;

			// Get Occupations
			const occupations = await this._jobSearchOccupationService.getAll({
				tenantId,
				organizationId,
				jobSource
			});

			// Set Occupations
			this.occupations = occupations.items;
		} catch (error) {
			console.error('Error while retrieving job occupations', error);
		}
	}

	/**
	 * Create new job search category
	 *
	 * @param name
	 * @returns
	 */
	createNewCategories = async (name: IJobSearchCategory['name']) => {
		if (!this.organization) {
			return;
		}
		try {
			const { id: organizationId, tenantId } = this.organization;
			const { jobSource } = this.criterionForm;

			const category = await this._jobSearchCategoryService.create({
				name,
				tenantId,
				organizationId,
				jobSource
			});
			this.categories = this.categories.concat([category]);
		} catch (error) {
			console.error('Error while creating new job search category', error);
		}
	};

	/**
	 * Create new job search occupation
	 *
	 * @param name
	 * @returns
	 */
	createNewOccupations = async (name: IJobSearchOccupation['name']) => {
		if (!this.organization) {
			return;
		}

		try {
			const { id: organizationId, tenantId } = this.organization;
			const { jobSource } = this.criterionForm;

			const occupation = await this._jobSearchOccupationService.create({
				name,
				tenantId,
				organizationId,
				jobSource
			});
			this.occupations = this.occupations.concat([occupation]);
		} catch (error) {
			console.error('Error while creating new job search occupation', error);
		}
	};
}
