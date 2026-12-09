import { Component, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { UntypedFormGroup, UntypedFormBuilder } from '@angular/forms';
import { debounceTime, filter, firstValueFrom, Subject } from 'rxjs';
import { tap } from 'rxjs/operators';
import { TranslateService } from '@ngx-translate/core';
import { Cell, LocalDataSource } from 'angular2-smart-table';
import { NbDialogService } from '@nebular/theme';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { GoalService, GoalSettingsService, GoalTemplatesService, Store, ToastrService } from '@gauzy/ui-core/core';
import { ComponentEnum, distinctUntilChange } from '@gauzy/ui-core/common';
import {
	DateViewComponent,
	GoalTemplatesComponent,
	IRecordViewSection,
	PaginationFilterBaseComponent,
	StatusBadgeComponent,
	ValueWithUnitComponent
} from '@gauzy/ui-core/shared';
import { EditKpiComponent } from './edit-kpi/edit-kpi.component';
import { EditGoalTemplateComponent } from './edit-goal-template/edit-goal-template.component';
import { EditKpiTemplateComponent } from './edit-kpi-template/edit-kpi-template.component';
import {
	ComponentLayoutStyleEnum,
	GoalLevelEnum,
	GoalOwnershipEnum,
	GoalTemplateCategoriesEnum,
	ID,
	IGoal,
	IGoalGeneralSetting,
	IGoalTemplate,
	IGoalTimeFrame,
	IOrganization,
	PermissionsEnum
} from '@gauzy/contracts';
import { GoalDeleteConfirmComponent } from '../goals/delete-confirm/delete-confirm.component';
import { GoalProgressComponent } from '../goals/goal-progress/goal-progress.component';
import { elapsedPercent, kpiProgress, summarizeGoals } from '../goals/goal-rows';
import { EditTimeFrameComponent } from './edit-time-frame/edit-time-frame.component';
import {
	buildGoalTemplateViewSections,
	buildKpiTemplateViewSections,
	buildKpiViewSections,
	buildTimeFrameViewSections,
	goalsOfTimeFrame,
	translateKpiEnum
} from './goal-settings-record-view';

/** The settings an organization that has never saved any starts from. */
const DEFAULT_GENERAL_SETTINGS = {
	maxObjectives: 5,
	maxKeyResults: 5,
	employeeCanCreateObjective: true,
	canOwnObjectives: GoalOwnershipEnum.EMPLOYEES_AND_TEAMS,
	canOwnKeyResult: GoalOwnershipEnum.EMPLOYEES_AND_TEAMS,
	krTypeKPI: true,
	krTypeTask: true
};

/** The tabs whose records can be archived and restored. */
const TABS_WITH_ARCHIVE = ['kpi', 'template', 'kpi-template'];

/** The title of the question before an archive, by tab. */
const ARCHIVE_TITLES: Record<string, string> = {
	kpi: 'GOALS_PAGE.SETTINGS.ARCHIVE_KPI_TITLE',
	template: 'GOALS_PAGE.SETTINGS.ARCHIVE_TEMPLATE_TITLE',
	'kpi-template': 'GOALS_PAGE.SETTINGS.ARCHIVE_KPI_TEMPLATE_TITLE'
};

@UntilDestroy({ checkProperties: true })
@Component({
    selector: 'ga-goal-settings',
    templateUrl: './goal-settings.component.html',
    styleUrls: ['./goal-settings.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class GoalSettingsComponent extends PaginationFilterBaseComponent implements OnInit, OnDestroy {
	smartTableData = new LocalDataSource();
	generalSettingsForm: UntypedFormGroup;
	smartTableSettings: object;
	selectedTimeFrame: any = null;
	selectedKPI: any = null;
	selectedTemplate: any = null;
	selectedKpiTemplate: any = null;
	selectedTab: string;
	/** Whether the tab lists its archived records instead of the live ones. */
	showArchived = false;

	/*
	 * Read-only View: KPIs and Time Frames are both small records, so one
	 * right-side drawer serves the two tabs — the sections are rebuilt for the
	 * record's own tab each time one is opened.
	 */
	viewedRecord: any = null;
	viewHeading: string;
	/** The viewed KPI's / time frame's own full-width page, for the drawer's expand icon. */
	viewFullLink: string = null;
	viewSections: IRecordViewSection[] = [];

	selectedOrganizationId: string;
	viewComponentName: ComponentEnum;
	dataLayoutStyle = ComponentLayoutStyleEnum.TABLE;
	disableButton = true;
	goalTimeFrames: any[];
	goalGeneralSettings: IGoalGeneralSetting;
	goalOwnershipEnum = GoalOwnershipEnum;
	preDefinedTimeFrames = [];
	public organization: IOrganization;
	public loading: boolean;
	private _goalSettings$: Subject<any> = this.subject$;
	private _refresh$: Subject<any> = new Subject();
	/** Numbers each read of a tab, so that an answer arriving after a newer one does not replace it. */
	private _lastLoad = 0;
	/** The General tab's saves, one after the other: two at once would create the settings twice. */
	private _generalSettingsSave: Promise<void> = Promise.resolve();
	private _pendingGeneralSettingsSaves = 0;
	/** The organization whose settings the General tab's form holds. */
	private _generalSettingsOrganizationId: ID = null;

	constructor(
		public readonly translateService: TranslateService,
		private readonly dialogService: NbDialogService,
		private readonly goalSettingService: GoalSettingsService,
		private readonly goalTemplatesService: GoalTemplatesService,
		private readonly goalService: GoalService,
		private readonly toastrService: ToastrService,
		private readonly store: Store,
		private readonly fb: UntypedFormBuilder
	) {
		super(translateService);
		this.setView();
	}

	ngOnInit() {
		this.generalSettingsForm = this.fb.group({
			maxObjectives: [],
			maxKeyResults: [],
			employeeCanCreateObjective: [true],
			canOwnObjectives: [],
			canOwnKeyResult: [],
			krTypeKPI: [true],
			krTypeTask: [true]
		});
		// Until the settings it is to change are read.
		this.generalSettingsForm.disable();
		this._loadTableSettings(null);
		this._applyTranslationOnSmartTable();
		this.store.selectedOrganization$.pipe(untilDestroyed(this)).subscribe(async (organization) => {
			if (organization) {
				this.organization = organization;
				this.selectedOrganizationId = organization.id;
				if (this._generalSettingsOrganizationId !== organization.id) {
					this.generalSettingsForm.disable();
				}
				if (this.selectedTab) {
					// The selection and the drawer belong to the organization being left.
					this.clearItem();
					this._refresh$.next(true);
					await this._loadTableData(this.selectedTab);
				}
			}
		});
		this.pagination$
			.pipe(
				distinctUntilChange(),
				tap(() => this._goalSettings$.next(true)),
				untilDestroyed(this)
			)
			.subscribe();
		this._goalSettings$
			.pipe(
				debounceTime(100),
				filter(() => !!this.selectedTab),
				tap(async () => await this._loadTableData(this.selectedTab)),
				untilDestroyed(this)
			)
			.subscribe();
		this._refresh$
			.pipe(
				filter(() => this.dataLayoutStyle === ComponentLayoutStyleEnum.CARDS_GRID),
				tap(() => this.refreshPagination()),
				tap(() => (this.goalTimeFrames = [])),
				untilDestroyed(this)
			)
			.subscribe();
	}

	setView() {
		this.viewComponentName = ComponentEnum.GOAL_SETTINGS;
		this.store
			.componentLayout$(this.viewComponentName)
			.pipe(
				distinctUntilChange(),
				tap((componentLayout) => (this.dataLayoutStyle = componentLayout)),
				tap(() => this.refreshPagination()),
				filter((componentLayout) => componentLayout === ComponentLayoutStyleEnum.CARDS_GRID),
				tap(() => (this.goalTimeFrames = [])),
				tap(() => this._goalSettings$.next(true)),
				untilDestroyed(this)
			)
			.subscribe(() => {
				this.closeView();
				this._clearSelection();
			});
	}

	/** Whether the user may change what these tabs list: every write of their APIs asks for it. */
	get canEdit(): boolean {
		return this.store.hasPermission(PermissionsEnum.GOALS_EDIT);
	}

	get hasArchive(): boolean {
		return TABS_WITH_ARCHIVE.includes(this.selectedTab);
	}

	/** Saves the General tab as it is now; an organization's first save creates its settings. */
	saveGeneralSettings(): Promise<void> {
		const { organization } = this;
		// The form still holds the settings of another organization until those of this one are read.
		if (!organization || organization.id !== this._generalSettingsOrganizationId) {
			return Promise.resolve();
		}
		const settings = this.generalSettingsForm.value;
		this.generalSettingsForm.markAsPristine();
		this._pendingGeneralSettingsSaves++;
		this._generalSettingsSave = this._generalSettingsSave.then(() =>
			this._saveGeneralSettings(organization, settings)
		);
		return this._generalSettingsSave;
	}

	private async _saveGeneralSettings(organization: IOrganization, settings: IGoalGeneralSetting): Promise<void> {
		try {
			const existing = await this._findGeneralSettings(organization);
			if (existing) {
				await this.goalSettingService.updateGeneralSettings(existing.id, settings);
			} else {
				const { id: organizationId, tenantId } = organization;
				await this.goalSettingService.createGeneralSettings({ ...settings, organizationId, tenantId });
			}
			this.toastrService.success('TOASTR.MESSAGE.GOAL_GENERAL_SETTING_UPDATED');
		} catch (error) {
			this.toastrService.danger(error);
		} finally {
			this._pendingGeneralSettingsSaves--;
		}
		// Read again what was saved, unless a later change is still on its way: the form holds it already.
		if (
			this._pendingGeneralSettingsSaves === 0 &&
			this.selectedTab === 'general' &&
			organization.id === this.organization?.id
		) {
			this._refresh$.next(true);
			await this._loadTableData(this.selectedTab);
		}
	}

	/** The objectives, for what the time frames hold; null when they cannot be read, which is not to have none. */
	private async _findGoals(scope: { organizationId: ID; tenantId: ID }): Promise<IGoal[] | null> {
		try {
			return (await this.goalService.getAllGoals([], scope)).items;
		} catch {
			return null;
		}
	}

	/**
	 * Fills the General tab's form, unless that would undo what the user is changing in it: a change not saved yet is
	 * kept, and the settings are read again after the last save.
	 */
	private _showGeneralSettings(organizationId: ID, settings: IGoalGeneralSetting | undefined): void {
		const form = this.generalSettingsForm;
		if (
			this._generalSettingsOrganizationId === organizationId &&
			(form.dirty || this._pendingGeneralSettingsSaves > 0)
		) {
			// Disabled when another organization was picked, before this one was again.
			form.enable();
			return;
		}
		this.goalGeneralSettings = settings;
		form.patchValue({ ...DEFAULT_GENERAL_SETTINGS, ...settings });
		form.markAsPristine();
		this._generalSettingsOrganizationId = organizationId;
		form.enable();
	}

	private async _findGeneralSettings(organization: IOrganization): Promise<IGoalGeneralSetting | undefined> {
		const { id, tenantId } = organization;
		const { items } = await this.goalSettingService.getAllGeneralSettings({ organization: { id }, tenantId });
		return items.pop();
	}

	tabChange(e) {
		this.selectedTab = e.tabId;
		this.showArchived = false;
		this._loadTableSettings(e.tabId);
		this._loadTableData(e.tabId);
		this._refresh$.next(true);
		this.smartTableData.empty();
		// The drawer's record and the selection belong to the tab being left.
		this.clearItem();
	}

	/** Switches the tab between its live and its archived records. */
	async toggleArchived(): Promise<void> {
		this.showArchived = !this.showArchived;
		await this._reload();
	}

	private _clearSelection(): void {
		this.selectedKPI = null;
		this.selectedTimeFrame = null;
		this.selectedTemplate = null;
		this.selectedKpiTemplate = null;
	}

	/** Reads the current tab again, with nothing selected. */
	private async _reload(): Promise<void> {
		this.clearItem();
		this._refresh$.next(true);
		this._loadTableSettings(this.selectedTab);
		await this._loadTableData(this.selectedTab);
	}

	selectRow({ isSelected, data }) {
		// Whatever the drawer is showing no longer matches the selection.
		this.closeView();
		this._clearSelection();
		if (isSelected) {
			if (this.selectedTab === 'kpi') {
				this.selectedKPI = data;
			} else if (this.selectedTab === 'timeframe') {
				this.selectedTimeFrame = data;
			} else if (this.selectedTab === 'template') {
				this.selectedTemplate = data;
			} else if (this.selectedTab === 'kpi-template') {
				this.selectedKpiTemplate = data;
			}
		}
		this.disableButton = !isSelected;
	}

	/**
	 * Opens the read-only View of the selected record in the right-side drawer.
	 *
	 * @param selectedItem - Row the action was invoked from, when it came from the grid.
	 */
	view(selectedItem?: any): void {
		if (selectedItem) {
			this.selectRow({ isSelected: true, data: selectedItem });
		}

		if (this.selectedTab === 'kpi') {
			const kpi = selectedItem ?? this.selectedKPI;
			if (!kpi) {
				return;
			}
			this.viewHeading = 'GOALS_PAGE.SETTINGS.KPI';
			this.viewSections = buildKpiViewSections(kpi, (key) => this.getTranslation(key));
			this.viewedRecord = kpi;
			this.viewFullLink = '/pages/goals/settings/kpi/' + kpi.id;
		} else if (this.selectedTab === 'timeframe') {
			const timeFrame = selectedItem ?? this.selectedTimeFrame;
			if (!timeFrame) {
				return;
			}
			this.viewHeading = 'GOALS_PAGE.SETTINGS.TIME_FRAME_PAGE_TITLE';
			this.viewSections = buildTimeFrameViewSections(timeFrame, (key, params) =>
				this.getTranslation(key, params)
			);
			this.viewedRecord = timeFrame;
			this.viewFullLink = '/pages/goals/settings/time-frame/' + timeFrame.id;
		} else if (this.selectedTab === 'template') {
			const template = selectedItem ?? this.selectedTemplate;
			if (!template) {
				return;
			}
			this.viewHeading = 'GOALS_PAGE.SETTINGS.TEMPLATE';
			this.viewSections = buildGoalTemplateViewSections(template, (key) => this.getTranslation(key));
			this.viewedRecord = template;
			this.viewFullLink = '/pages/goals/settings/template/' + template.id;
		} else if (this.selectedTab === 'kpi-template') {
			const kpiTemplate = selectedItem ?? this.selectedKpiTemplate;
			if (!kpiTemplate) {
				return;
			}
			this.viewHeading = 'GOALS_PAGE.SETTINGS.KPI_TEMPLATE';
			this.viewSections = buildKpiTemplateViewSections(kpiTemplate, (key) => this.getTranslation(key));
			this.viewedRecord = kpiTemplate;
			this.viewFullLink = '/pages/goals/settings/kpi-template/' + kpiTemplate.id;
		}

		// The full-width pages read the live lists, which have no archived record.
		if (this.showArchived) {
			this.viewFullLink = null;
		}
	}

	closeView(): void {
		this.viewedRecord = null;
	}

	private async _loadTableData(tab) {
		const load = ++this._lastLoad;
		const isStale = () => load !== this._lastLoad;
		this.loading = true;
		try {
			if (!this.organization) {
				return;
			}

			const { tenantId } = this.store.user;
			const { id: organizationId } = this.organization;
			const scope = { organizationId, tenantId };
			const findObj = {
				organization: {
					id: organizationId
				},
				tenantId
			};
			const { activePage, itemsPerPage } = this.getPagination();
			this.smartTableData.setPaging(activePage, itemsPerPage, false);

			let records: any[];
			if (tab === 'kpi') {
				records = this.showArchived
					? await this.goalSettingService.getArchivedKPIs(scope)
					: (await this.goalSettingService.getAllKPI(findObj)).items;
				records = records.map((kpi) => ({ ...kpi, progressPercent: kpiProgress(kpi) }));
			} else if (tab === 'timeframe') {
				const [{ items }, goals] = await Promise.all([
					this.goalSettingService.getAllTimeFrames(findObj),
					this._findGoals(scope)
				]);
				records = items.map((item) => this.timeFrameMapper(item, goals));
			} else if (tab === 'template') {
				const templates = this.showArchived
					? await this.goalTemplatesService.getArchivedGoalTemplates(scope)
					: (await this.goalTemplatesService.getAllGoalTemplates(scope)).items;
				records = templates.map((template) => this.templateMapper(template));
			} else if (tab === 'kpi-template') {
				records = this.showArchived
					? await this.goalTemplatesService.getArchivedGoalKpiTemplates(scope)
					: (await this.goalTemplatesService.getAllGoalKpiTemplates(scope)).items;
			} else {
				const generalSettings = await this._findGeneralSettings(this.organization);
				if (!isStale()) {
					this._showGeneralSettings(organizationId, generalSettings);
				}
			}
			if (isStale()) {
				return;
			}
			if (records) {
				await this.smartTableData.load(records);
			}
			this._loadGridLayoutData();
			this.setPagination({
				...this.getPagination(),
				totalItems: this.smartTableData.count()
			});
		} catch (error) {
			console.error('Error while retrieving goal settings', error);
			this.toastrService.danger(error);
		} finally {
			if (!isStale()) {
				this.loading = false;
			}
		}
	}

	private async _loadGridLayoutData() {
		if (this.dataLayoutStyle === ComponentLayoutStyleEnum.CARDS_GRID) {
			this.goalTimeFrames.push(...(await this.smartTableData.getElements()));
		}
	}

	private _loadTableSettings(tab: string | null) {
		this.smartTableSettings = {
			actions: false,
			selectedRowIndex: -1,
			hideSubHeader: true,
			pager: {
				display: false
			}
		};
		if (tab === 'kpi' || tab === 'kpi-template') {
			this.smartTableSettings = {
				...this.smartTableSettings,
				noDataMessage: this.getTranslation(
					tab === 'kpi' ? 'SM_TABLE.NO_DATA.KPI' : 'SM_TABLE.NO_DATA.KPI_TEMPLATE'
				),
				columns: {
					name: {
						title: this.getTranslation('SM_TABLE.NAME'),
						type: 'string'
					},
					currentValue: {
						title: this.getTranslation('SM_TABLE.CURRENT_VALUE'),
						type: 'custom',
						isFilterable: false,
						renderComponent: ValueWithUnitComponent,
						componentInitFunction: (instance: ValueWithUnitComponent, cell: Cell) => {
							instance.rowData = cell.getRow().getData();
							instance.value = cell.getValue();
						}
					},
					targetValue: {
						title: this.getTranslation('SM_TABLE.TARGET_VALUE'),
						type: 'custom',
						isFilterable: false,
						renderComponent: ValueWithUnitComponent,
						componentInitFunction: (instance: ValueWithUnitComponent, cell: Cell) => {
							instance.rowData = cell.getRow().getData();
							instance.value = cell.getValue();
						}
					},
					// A KPI is measured by now; a template only states what a KPI will be.
					...(tab === 'kpi' ? { progressPercent: this._progressColumn() } : {}),
					updatedAt: {
						title: this.getTranslation('SM_TABLE.LAST_UPDATED'),
						type: 'custom',
						isFilterable: false,
						renderComponent: DateViewComponent,
						componentInitFunction: (instance: DateViewComponent, cell: Cell) => {
							instance.rowData = cell.getRow().getData();
							instance.value = cell.getValue();
						}
					}
				}
			};
		} else if (tab === 'template') {
			this.smartTableSettings = {
				...this.smartTableSettings,
				noDataMessage: this.getTranslation('SM_TABLE.NO_DATA.GOAL_TEMPLATE'),
				columns: {
					name: {
						title: this.getTranslation('SM_TABLE.NAME'),
						type: 'string',
						width: '30%'
					},
					levelName: {
						title: this.getTranslation('GOALS_PAGE.FORM.LABELS.LEVEL'),
						type: 'string'
					},
					categoryName: {
						title: this.getTranslation('SM_TABLE.CATEGORY'),
						type: 'string'
					},
					keyResultsCount: {
						title: this.getTranslation('GOALS_PAGE.KEY_RESULTS'),
						type: 'string'
					}
				}
			};
		} else if (tab === 'timeframe') {
			this.smartTableSettings = {
				...this.smartTableSettings,
				noDataMessage: this.getTranslation('SM_TABLE.NO_DATA.TIME_FRAME'),
				columns: {
					name: {
						title: this.getTranslation('SM_TABLE.NAME'),
						type: 'string',
						width: '22%'
					},
					startDate: {
						title: this.getTranslation('SM_TABLE.START_DATE'),
						type: 'custom',
						isFilterable: false,
						renderComponent: DateViewComponent,
						componentInitFunction: (instance: DateViewComponent, cell: Cell) => {
							instance.rowData = cell.getRow().getData();
							instance.value = cell.getValue();
						}
					},
					endDate: {
						title: this.getTranslation('SM_TABLE.END_DATE'),
						type: 'custom',
						isFilterable: false,
						renderComponent: DateViewComponent,
						componentInitFunction: (instance: DateViewComponent, cell: Cell) => {
							instance.rowData = cell.getRow().getData();
							instance.value = cell.getValue();
						}
					},
					goalsCount: {
						title: this.getTranslation('GOALS_PAGE.FORM.LABELS.OBJECTIVE'),
						type: 'string',
						isFilterable: false
					},
					progressPercent: this._progressColumn(),
					status: {
						title: this.getTranslation('SM_TABLE.STATUS'),
						type: 'custom',
						width: '5%',
						isFilterable: false,
						renderComponent: StatusBadgeComponent,
						componentInitFunction: (instance: StatusBadgeComponent, cell: Cell) => {
							instance.value = cell.getRawValue();
						}
					}
				}
			};
		}
		if (this.showArchived) {
			this.smartTableSettings = {
				...this.smartTableSettings,
				noDataMessage: this.getTranslation('SM_TABLE.NO_DATA.ARCHIVED')
			};
		}
	}

	/** How far along the records of a tab are. */
	private _progressColumn() {
		return {
			title: this.getTranslation('GOALS_PAGE.PROGRESS'),
			type: 'custom',
			isFilterable: false,
			renderComponent: GoalProgressComponent,
			componentInitFunction: (instance: GoalProgressComponent, cell: Cell) => {
				instance.rowData = cell.getRow().getData();
				instance.value = cell.getRawValue() as number;
			}
		};
	}

	/** Adds a goal template, or edits the selected one with its key results. */
	async editTemplate(source: 'add' | 'edit', selectedItem?: any): Promise<void> {
		const goalTemplate = source === 'edit' ? selectedItem ?? this.selectedTemplate : null;
		if (source === 'edit' && !goalTemplate) {
			return;
		}
		const dialog = this.dialogService.open(EditGoalTemplateComponent, {
			context: { goalTemplate },
			closeOnBackdropClick: false,
			closeOnEsc: false
		});
		await this._afterDialog(await firstValueFrom(dialog.onClose));
	}

	/** Adds a KPI template, or edits the selected one. */
	async editKpiTemplate(source: 'add' | 'edit', selectedItem?: any): Promise<void> {
		const kpiTemplate = source === 'edit' ? selectedItem ?? this.selectedKpiTemplate : null;
		if (source === 'edit' && !kpiTemplate) {
			return;
		}
		const dialog = this.dialogService.open(EditKpiTemplateComponent, {
			context: { kpiTemplate },
			closeOnBackdropClick: false,
			closeOnEsc: false
		});
		await this._afterDialog(await firstValueFrom(dialog.onClose));
	}

	private async _afterDialog(saved: boolean): Promise<void> {
		if (saved) {
			await this._reload();
		} else {
			this.clearItem();
		}
	}

	/** Archives the selected record, once confirmed; the tab's archived records bring it back. */
	async archive(selectedItem?: any): Promise<void> {
		const record = selectedItem ?? this._selectedRecord;
		if (!record || !this.hasArchive) {
			return;
		}
		// The record's own tab: another one may be picked while its use is checked.
		const tab = this.selectedTab;
		if (!(await this._confirm(ARCHIVE_TITLES[tab], 'GOALS_PAGE.SETTINGS.ARCHIVE_CONFIRMATION', record.name))) {
			return;
		}
		await this._write(async () => {
			if (!(await this._isFree(record, tab))) {
				return false;
			}
			if (tab === 'kpi') {
				await this.goalSettingService.archiveKPI(record.id);
			} else if (tab === 'template') {
				await this.goalTemplatesService.archiveGoalTemplate(record.id);
			} else {
				await this.goalTemplatesService.archiveGoalKpiTemplate(record.id);
			}
			this.toastrService.success('TOASTR.MESSAGE.GOAL_SETTING_ARCHIVED', { name: record.name });
			return true;
		});
	}

	/** Brings the selected archived record back to its tab's list. */
	async restore(selectedItem?: any): Promise<void> {
		const record = selectedItem ?? this._selectedRecord;
		if (!record || !this.hasArchive) {
			return;
		}
		await this._write(async () => {
			if (this.selectedTab === 'kpi') {
				await this.goalSettingService.restoreKPI(record.id);
			} else if (this.selectedTab === 'template') {
				await this.goalTemplatesService.restoreGoalTemplate(record.id);
			} else {
				await this.goalTemplatesService.restoreGoalKpiTemplate(record.id);
			}
			this.toastrService.success('TOASTR.MESSAGE.GOAL_SETTING_RESTORED', { name: record.name });
			return true;
		});
	}

	/** Deletes the selected goal template, and its key results with it. */
	async deleteTemplate(selectedItem?: any): Promise<void> {
		const template = selectedItem ?? this.selectedTemplate;
		if (
			!template ||
			!(await this._confirm(
				'GOALS_PAGE.SETTINGS.DELETE_TEMPLATE_TITLE',
				'GOALS_PAGE.SETTINGS.DELETE_TEMPLATE_CONFIRMATION'
			))
		) {
			return;
		}
		await this._write(async () => {
			await this.goalTemplatesService.deleteGoalTemplate(template.id);
			this.toastrService.success('TOASTR.MESSAGE.GOAL_TEMPLATE_DELETED', { name: template.name });
			return true;
		});
	}

	async deleteKpiTemplate(selectedItem?: any): Promise<void> {
		const kpiTemplate = selectedItem ?? this.selectedKpiTemplate;
		if (
			!kpiTemplate ||
			!(await this._confirm(
				'GOALS_PAGE.SETTINGS.DELETE_KPI_TEMPLATE_TITLE',
				'GOALS_PAGE.SETTINGS.DELETE_KPI_TEMPLATE_CONFIRMATION'
			))
		) {
			return;
		}
		await this._write(async () => {
			if (!(await this._isFree(kpiTemplate, 'kpi-template'))) {
				return false;
			}
			await this.goalTemplatesService.deleteGoalKpiTemplate(kpiTemplate.id);
			this.toastrService.success('TOASTR.MESSAGE.KPI_TEMPLATE_DELETED', { name: kpiTemplate.name });
			return true;
		});
	}

	private get _selectedRecord(): any {
		switch (this.selectedTab) {
			case 'kpi':
				return this.selectedKPI;
			case 'timeframe':
				return this.selectedTimeFrame;
			case 'template':
				return this.selectedTemplate;
			case 'kpi-template':
				return this.selectedKpiTemplate;
			default:
				return null;
		}
	}

	/** Runs a write, then reads the tab again; a refused one is reported and leaves the list as it is. */
	private async _write(write: () => Promise<boolean>): Promise<void> {
		try {
			if (await write()) {
				await this._reload();
			}
		} catch (error) {
			this.toastrService.danger(error);
		}
	}

	/**
	 * Asks before a delete, or before an archive.
	 *
	 * @param archived The name of the record to archive.
	 */
	private async _confirm(title: string, message: string, archived?: string): Promise<boolean> {
		const dialog = this.dialogService.open(GoalDeleteConfirmComponent, {
			context: {
				compact: true,
				data: {
					title: this.getTranslation(title),
					message: this.getTranslation(message, { name: archived }),
					action: archived === undefined ? 'delete' : 'archive'
				}
			},
			closeOnBackdropClick: true
		});
		return (await firstValueFrom(dialog.onClose)) === 'yes';
	}

	/**
	 * Whether no key result measures a KPI or a KPI template: one that does cannot lose it (its screens, and the
	 * objectives created from its template, read it). Says which when there are any.
	 */
	private async _isFree(record: { id?: ID; name: string }, tab: string): Promise<boolean> {
		const { id: organizationId, tenantId } = this.organization;
		let users: string[] = [];

		if (tab === 'kpi') {
			const { items } = await this.goalService.getAllGoals(['keyResults'], { organizationId, tenantId });
			users = items
				.filter(({ keyResults }) => keyResults?.some(({ kpiId }) => kpiId === record.id))
				.map(({ name }) => name);
		} else if (tab === 'kpi-template') {
			const { items } = await this.goalTemplatesService.getAllKeyResultTemplates(
				{ organizationId, tenantId, kpiId: record.id },
				['goal']
			);
			// A key result of an archived template comes without its template.
			users = items.map(({ name, goal }) => goal?.name ?? name);
		}

		if (users.length === 0) {
			return true;
		}
		this.toastrService.warning('TOASTR.MESSAGE.GOAL_SETTING_IN_USE', {
			name: record.name,
			users: [...new Set(users)].join(', ')
		});
		return false;
	}

	async editTimeFrame(source, selectedItem?: any) {
		const preDefinedTimeFrames = this.preDefinedTimeFrames.filter((timeFrame) => {
			return this.goalTimeFrames.findIndex((goalTimeFrame) => goalTimeFrame.name === timeFrame.name) === -1;
		});
		if (source === 'add') {
			this.selectedTimeFrame = null;
		} else {
			if (selectedItem) {
				this.selectRow({
					isSelected: true,
					data: selectedItem
				});
			}
		}
		const dialog = this.dialogService.open(EditTimeFrameComponent, {
			context: {
				timeFrame: this.selectedTimeFrame,
				type: source,
				preDefinedTimeFrames: preDefinedTimeFrames
			},
			closeOnBackdropClick: false
		});

		const response = await firstValueFrom(dialog.onClose);
		this.clearItem();
		if (!!response) {
			this._loadTableSettings('timeframe');
			this._refresh$.next(true);
			await this._loadTableData('timeframe');
		}
	}

	async editKPI(source, selectedItem?: any) {
		if (source === 'add') {
			this.selectedKPI = null;
		} else {
			if (selectedItem) {
				this.selectRow({
					isSelected: true,
					data: selectedItem
				});
			}
		}
		const kpiDialog = this.dialogService.open(EditKpiComponent, {
			context: {
				selectedKPI: this.selectedKPI,
				type: source
			},
			closeOnBackdropClick: false
		});
		const response = await firstValueFrom(kpiDialog.onClose);
		this.clearItem();
		if (!!response) {
			this._refresh$.next(true);
			this._loadTableSettings('kpi');
			await this._loadTableData('kpi');
		}
	}

	async deleteTimeFrame(selectedItem?: any) {
		if (selectedItem) {
			this.selectRow({
				isSelected: true,
				data: selectedItem
			});
		}
		// The one to confirm: another row may be selected by the time it is deleted.
		const timeFrame = this.selectedTimeFrame;
		const dialog = this.dialogService.open(GoalDeleteConfirmComponent, {
			context: {
				compact: true,
				data: {
					title: this.translateService.instant('GOALS_PAGE.SETTINGS.DELETE_TIME_FRAME_TITLE'),
					message: this.translateService.instant('GOALS_PAGE.SETTINGS.DELETE_TIME_FRAME_CONFIRMATION')
				}
			},
			closeOnBackdropClick: true
		});
		const response = await firstValueFrom(dialog.onClose);
		if (!!response) {
			if (response === 'yes') {
				await this._write(async () => {
					await this.goalSettingService.deleteTimeFrame(timeFrame.id);
					this.toastrService.success('TOASTR.MESSAGE.TIME_FRAME_DELETED', {
						name: timeFrame.name
					});
					return true;
				});
			}
		}
	}

	async deleteKPI(selectedItem?: any) {
		if (selectedItem) {
			this.selectRow({
				isSelected: true,
				data: selectedItem
			});
		}
		// The one to confirm: another row may be selected while its use is checked.
		const kpi = this.selectedKPI;
		const dialog = this.dialogService.open(GoalDeleteConfirmComponent, {
			context: {
				compact: true,
				data: {
					title: this.translateService.instant('GOALS_PAGE.SETTINGS.DELETE_KPI_TITLE'),
					message: this.translateService.instant('GOALS_PAGE.SETTINGS.DELETE_KPI_CONFIRMATION')
				}
			},
			closeOnBackdropClick: true
		});
		const response = await firstValueFrom(dialog.onClose);
		if (!!response) {
			if (response === 'yes') {
				await this._write(async () => {
					if (!(await this._isFree(kpi, 'kpi'))) {
						return false;
					}
					await this.goalSettingService.deleteKPI(kpi.id);
					this.toastrService.success('TOASTR.MESSAGE.KPI_DELETED');
					return true;
				});
			}
		}
	}

	private _applyTranslationOnSmartTable() {
		this.translateService.onLangChange.pipe(untilDestroyed(this)).subscribe(() => {
			// The rows carry translated values (levels, categories, statuses), so they are read again too.
			if (this.selectedTab && this.organization) {
				this._reload();
			}
		});
	}

	ngOnDestroy() {}

	async addTemplate() {
		const goalTemplateDialog = this.dialogService.open(GoalTemplatesComponent);
		await firstValueFrom(goalTemplateDialog.onClose);
	}

	/*
	 * After add/edit/delete refresh selected row
	 */
	cancel(): void {
		this.selectRow({
			isSelected: false,
			data: null
		});
	}

	/*
	 * Clear selected item
	 */
	clearItem() {
		// The list is about to be reloaded, so whatever the drawer is showing is
		// about to go stale — close it rather than leave a detached record open.
		this.closeView();
		this.selectRow({
			isSelected: false,
			data: null
		});
	}

	/** A goal template as its tab lists it: its level and category in words, its key results counted. */
	private templateMapper(template: IGoalTemplate) {
		const translate = (key: string) => this.getTranslation(key);
		return {
			...template,
			levelName: translateKpiEnum(template.level, GoalLevelEnum, 'GOALS_PAGE.LEVELS', translate),
			categoryName: translateKpiEnum(
				template.category,
				GoalTemplateCategoriesEnum,
				'GOALS_PAGE.TEMPLATE_CATEGORIES',
				translate
			),
			keyResultsCount: template.keyResults?.length ?? 0
		};
	}

	/** A time frame as its tab lists it: its objectives, how far along they are, and where a steady pace would be. */
	private timeFrameMapper(timeFrame: IGoalTimeFrame, goals: IGoal[] | null) {
		const ownGoals = goalsOfTimeFrame(timeFrame, goals);
		const { count, progress } = summarizeGoals(ownGoals);
		return {
			...timeFrame,
			status: this.statusMapper(timeFrame.status),
			goals: ownGoals,
			goalsCount: count ?? '—',
			progressPercent: progress,
			expectedProgress: progress === 100 ? null : elapsedPercent(timeFrame.startDate, timeFrame.endDate)
		};
	}

	/**
	 *
	 * @param value
	 * @returns
	 */
	private statusMapper = (value: string): { text: string; class: string } => {
		const badgeClass = value === 'Active' ? 'success' : 'danger';
		const translatedText =
			value === 'Active'
				? this.getTranslation('PIPELINES_PAGE.ACTIVE')
				: this.getTranslation('PIPELINES_PAGE.INACTIVE');

		return {
			text: translatedText,
			class: badgeClass
		};
	};
}
