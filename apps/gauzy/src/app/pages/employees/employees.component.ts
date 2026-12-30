import { Component, OnDestroy, OnInit, TemplateRef, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { ActivatedRoute, ParamMap, Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { NbDialogService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { Cell, IColumns, Settings } from 'angular2-smart-table';
import { Subject, debounceTime, filter, firstValueFrom, tap } from 'rxjs';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import {
	EmployeeStore,
	EmployeesService,
	ErrorHandlingService,
	PageDataTableRegistryConfig,
	PageDataTablePageId,
	PageDataTableRegistryService,
	ServerDataSource,
	Store,
	ToastrService,
	GenericFavoriteService
} from '@gauzy/ui-core/core';
import {
	InvitationTypeEnum,
	ComponentLayoutStyleEnum,
	IOrganization,
	EmployeeViewModel,
	CrudActionEnum,
	IEmployee,
	ITag,
	PermissionsEnum,
	IFavorite,
	BaseEntityEnum,
	EmployeeKindEnum
} from '@gauzy/contracts';
import { API_PREFIX, ComponentEnum, distinctUntilChange, getEntityDisplayName } from '@gauzy/ui-core/common';
import {
	AllowScreenshotCaptureComponent,
	CardGridComponent,
	DateFormatPipe,
	DeleteConfirmationComponent,
	EmployeeEndWorkComponent,
	EmployeeMutationComponent,
	EmployeeStartWorkComponent,
	InputFilterComponent,
	InviteMutationComponent,
	PaginationFilterBaseComponent,
	PictureNameTagsComponent,
	TagsColorFilterComponent,
	TagsOnlyComponent,
	ToggleFilterComponent
} from '@gauzy/ui-core/shared';
import {
	EmployeeAverageBonusComponent,
	EmployeeAverageExpensesComponent,
	EmployeeAverageIncomeComponent,
	EmployeeTimeTrackingStatusComponent,
	EmployeeWorkStatusComponent
} from './table-components';

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-employees-list',
	templateUrl: './employees.component.html',
	styleUrls: ['./employees.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class EmployeesComponent extends PaginationFilterBaseComponent implements OnInit, OnDestroy {
	private readonly pageSizeStorageKey = 'employeesPageSize';
	public dataTableId: PageDataTablePageId = this._route.snapshot.data.dataTableId; // The identifier for the data table
	public settingsSmartTable: Settings;
	public smartTableSource: ServerDataSource;
	public selectedEmployee: EmployeeViewModel;
	public employees: EmployeeViewModel[] = [];
	public viewComponentName: ComponentEnum = ComponentEnum.EMPLOYEES;
	public PermissionsEnum = PermissionsEnum;
	public dataLayoutStyle = ComponentLayoutStyleEnum.TABLE;
	public componentLayoutStyleEnum = ComponentLayoutStyleEnum;
	public bonusForSelectedMonth = 0;
	public disableButton: boolean = true;
	public includeDeleted: boolean = false;
	/** The "Kind" filter: every employee (`''`), people only, or agent employees only. */
	public kindFilter: '' | EmployeeKindEnum = '';
	/** The latest card-grid page request: a page that was loading when the list changed is not appended. */
	private cardsRequest = 0;
	public readonly employeeKindEnum = EmployeeKindEnum;
	public loading: boolean = false;

	/**
	 * The card body's large spinner, for the table only. The card grid draws its own card-shaped placeholder while it
	 * reads, and keeps its cards while the next page is read: a spinner over either said it twice, or hid the cards.
	 */
	public get showsBodySpinner(): boolean {
		return this.loading && this.dataLayoutStyle !== ComponentLayoutStyleEnum.CARDS_GRID;
	}

	public organization: IOrganization;
	public refresh$: Subject<any> = new Subject();
	public employees$: Subject<any> = this.subject$;
	public favoriteEmployees: IFavorite[] = [];

	private _grid: CardGridComponent;
	@ViewChild('grid') set grid(content: CardGridComponent) {
		if (content) {
			this._grid = content;
		}
	}

	/*
	 * Actions Buttons directive
	 */
	@ViewChild('actionButtons', { static: true }) actionButtons: TemplateRef<any>;

	constructor(
		public readonly translateService: TranslateService,
		private readonly _employeesService: EmployeesService,
		private readonly _dialogService: NbDialogService,
		private readonly _store: Store,
		private readonly _router: Router,
		private readonly _toastrService: ToastrService,
		private readonly _route: ActivatedRoute,
		private readonly _errorHandlingService: ErrorHandlingService,
		private readonly _employeeStore: EmployeeStore,
		private readonly _httpClient: HttpClient,
		private readonly _dateFormatPipe: DateFormatPipe,
		private readonly _pageDataTableRegistryService: PageDataTableRegistryService,
		private readonly genericFavoriteService: GenericFavoriteService
	) {
		super(translateService);
		this.setView();
	}

	ngOnInit() {
		try {
			const savedPageSize = Number(localStorage.getItem(this.pageSizeStorageKey));
			if (Number.isSafeInteger(savedPageSize) && savedPageSize > 0) {
				this.setPagination({ ...this.getPagination(), itemsPerPage: savedPageSize });
			}
		} catch {
			// Keep the default when browser storage is unavailable.
		}
		this._registerDataTableColumns();
		this._loadSmartTableSettings();
		this._subscribeToQueryParams();
		this.employees$
			.pipe(
				debounceTime(300),
				tap(() => this.clearItem()),
				tap(() => this.getEmployees()),
				untilDestroyed(this)
			)
			.subscribe();
		this.pagination$
			.pipe(
				debounceTime(100),
				distinctUntilChange(),
				tap(() => this.employees$.next(true)),
				untilDestroyed(this)
			)
			.subscribe();
		this._store.selectedOrganization$
			.pipe(
				debounceTime(100),
				distinctUntilChange(),
				filter((organization: IOrganization) => !!organization),
				tap((organization: IOrganization) => (this.organization = organization)),
				tap(() => this._additionalColumns()),
				tap(() => this.refresh$.next(true)),
				tap(() => this.employees$.next(true)),
				tap(() => this.loadFavoriteEmployees()),
				untilDestroyed(this)
			)
			.subscribe();
		this.refresh$
			.pipe(
				filter(() => this.dataLayoutStyle === ComponentLayoutStyleEnum.CARDS_GRID),
				tap(() => this.refreshPagination()),
				tap(() => (this.employees = [])),
				untilDestroyed(this)
			)
			.subscribe();
	}

	protected refreshPagination(): void {
		this.setPagination({ ...this.getPagination(), activePage: 1 });
	}

	public onPageSizeChange(itemsPerPage: number): void {
		this.pagination = { ...this.getPagination(), activePage: 1, itemsPerPage };
		this.smartTableSource.setPaging(1, itemsPerPage, false);
		// Updating table settings refreshes the existing source; do not also emit pagination$.
		this._loadSmartTableSettings();
		try {
			localStorage.setItem(this.pageSizeStorageKey, String(itemsPerPage));
		} catch {
			// The selected size still works for this visit.
		}
	}

	ngAfterViewInit(): void {
		this._applyTranslationOnSmartTable();
	}

	/**
	 * Subscribes to the query parameters and performs actions based on the 'openAddDialog' parameter.
	 */
	private _subscribeToQueryParams(): void {
		this._route.queryParamMap
			.pipe(
				// Check if 'openAddDialog' is set to 'true' and filter out falsy values
				filter((params: ParamMap) => params?.get('openAddDialog') === 'true'),
				// Trigger the add method
				tap(() => this.add()),
				// Automatically unsubscribe when component is destroyed
				untilDestroyed(this)
			)
			.subscribe();
	}

	/**
	 * Checks if the current user has the necessary permissions to perform button actions.
	 * @returns A boolean indicating whether the user has the required permissions.
	 */
	haveBtnActionPermissions(): boolean {
		return !this._store.hasAllPermissions(PermissionsEnum.ORG_EMPLOYEES_EDIT, PermissionsEnum.ORG_INVITE_EDIT);
	}

	/**
	 * @description
	 * This method sets the view layout for the component based on the current layout configuration.
	 * It listens for layout changes from the store and updates the `dataLayoutStyle`.
	 * Depending on the layout (e.g., if it's `CARDS_GRID`), it clears the employee list and triggers a refresh.
	 */
	setView() {
		this._store
			.componentLayout$(this.viewComponentName)
			.pipe(
				distinctUntilChange(),
				tap((componentLayout) => (this.dataLayoutStyle = componentLayout)),
				tap(() => this.refreshPagination()),
				filter((componentLayout) => componentLayout === ComponentLayoutStyleEnum.CARDS_GRID),
				tap(() => (this.employees = [])),
				tap(() => this.employees$.next(true)),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/**
	 * Selects an employee based on the given parameters.
	 * @param param0 Object containing selection information.
	 */
	selectEmployee({ isSelected, data }): void {
		// Update selected employee and button state
		this.selectedEmployee = isSelected ? data : null;
		this.disableButton = !isSelected;

		// Check if using cards grid and custom component instance is AllowScreenshotCaptureComponent
		if (this.dataLayoutStyle === ComponentLayoutStyleEnum.CARDS_GRID && this._grid) {
			const customComponentInstance = this._grid.customComponentInstance();

			// Handle AllowScreenshotCaptureComponent specific logic
			if (customComponentInstance?.constructor === AllowScreenshotCaptureComponent) {
				this.disableButton = true;
				const instance: AllowScreenshotCaptureComponent = customComponentInstance;
				void this._updateAllowScreenshotCapture(instance.rowData, !instance.allowed);
				this._grid.clearCustomViewComponent();
				this.clearItem();
			}
		}
	}

	/**
	 * Add multiple employees to the organization.
	 * Handles dialog response, displays success toast on employee addition,
	 * and refreshes UI after completion.
	 */
	async add(): Promise<void> {
		// Check if organization is defined
		if (!this.organization) {
			return;
		}

		const { name } = this.organization;

		// Open employee mutation dialog
		const dialog = this._dialogService.open(EmployeeMutationComponent);

		try {
			// Wait for dialog response
			const employees = await firstValueFrom(dialog.onClose);

			// Process response if available
			if (employees) {
				employees.forEach((employee: IEmployee) => {
					const fullName = this.getEmployeeDisplayName(employee) || 'Unknown Employee';

					this._toastrService.success('TOASTR.MESSAGE.EMPLOYEE_ADDED', {
						name: fullName,
						organization: name
					});
				});
			}
		} catch (error) {
			// Handle errors
			console.log('Error while adding employee', error);
			this._errorHandlingService.handleError(error);
		} finally {
			// Refresh UI
			this.refresh$.next(true);
			this.employees$.next(true);
		}
	}
	/**
	 * Navigates to the read-only View of the selected employee.
	 *
	 * An employee is a large record — profile, employment, rates, location,
	 * networks — so its View is a page rather than a drawer.
	 *
	 * @param selectedItem The employee view model to open
	 */
	view(selectedItem?: EmployeeViewModel): void {
		if (selectedItem) {
			this.selectEmployee({ isSelected: true, data: selectedItem });
		}

		const employee = selectedItem ?? this.selectedEmployee;
		if (employee) {
			this._router.navigate(['/pages/employees/view', employee.id]);
		}
	}

	/**
	 * Navigates to the edit page for the selected employee if available.
	 * If no employee is selected, navigates to the default edit page.
	 * @param selectedItem The employee view model to edit
	 */
	edit(selectedItem?: EmployeeViewModel): void {
		if (selectedItem) {
			// Select the employee
			this.selectEmployee({
				isSelected: true,
				data: selectedItem
			});
			// Navigate to edit page for the selected employee
			this._router.navigate(['/pages/employees/edit', selectedItem.id]);
		} else if (this.selectedEmployee) {
			// Navigate to edit page for the currently selected employee
			this._router.navigate(['/pages/employees/edit', this.selectedEmployee.id]);
		}
	}

	/**
	 * Opens an invitation dialog for adding new employees.
	 * Waits for the dialog to close before proceeding.
	 */
	async invite(): Promise<void> {
		try {
			const dialog = this._dialogService.open(InviteMutationComponent, {
				context: { invitationType: InvitationTypeEnum.EMPLOYEE }
			});
			await firstValueFrom(dialog.onClose);
			// Optionally handle any post-invitation logic here
		} catch (error) {
			console.log('Error while inviting employee', error);
			this._errorHandlingService.handleError(error);
		}
	}

	/**
	 * Deletes the selected employee after confirmation.
	 *
	 * @param selectedItem The employee view model to delete.
	 */
	delete(selectedItem?: EmployeeViewModel): void {
		if (selectedItem) {
			this.selectEmployee({
				isSelected: true,
				data: selectedItem
			});
		}

		if (!this.organization || !this.selectedEmployee) {
			return;
		}

		const { id: organizationId, tenantId } = this.organization;
		const { fullName, id: employeeId } = this.selectedEmployee;

		// Open the delete confirmation dialog
		const confirmationDialog = this._dialogService.open(DeleteConfirmationComponent, {
			context: { recordType: `${fullName} ${this.getTranslation('FORM.DELETE_CONFIRMATION.EMPLOYEE')}` }
		});

		// Wait for the dialog to close
		confirmationDialog.onClose.pipe(untilDestroyed(this)).subscribe(async (result) => {
			if (result) {
				try {
					await this._employeesService.softRemove(employeeId, { organizationId, tenantId });

					this._employeeStore.employeeAction = {
						action: CrudActionEnum.DELETED,
						employees: [this.selectedEmployee as any]
					};

					// Get the full name of the selected employee
					const name = this.selectedEmployee.fullName.trim() || 'Unknown Employee';

					// Display a success toast message
					this._toastrService.success('TOASTR.MESSAGE.EMPLOYEE_INACTIVE', { name });
				} catch (error) {
					console.log('Error while deleting employee', error);
					this._errorHandlingService.handleError(error);
				} finally {
					this.refresh$.next(true);
					this.employees$.next(true);
				}
			}
		});
	}

	/**
	 * Ends work for the selected employee after confirmation.
	 *
	 * @param selectedItem The employee view model for which work is ended.
	 */
	async endWork(selectedItem?: EmployeeViewModel): Promise<void> {
		if (selectedItem) {
			this.selectEmployee({
				isSelected: true,
				data: selectedItem
			});
		}

		if (!this.organization || !this.selectedEmployee) {
			return;
		}

		const { id: organizationId, tenantId } = this.organization;

		// Open the end work dialog
		const dialog = this._dialogService.open(EmployeeEndWorkComponent, {
			context: {
				endWorkValue: this.selectedEmployee.endWork,
				startWorkValue: this.selectedEmployee.startedWorkOn,
				employeeFullName: this.selectedEmployee.fullName
			}
		});

		try {
			const data = await firstValueFrom(dialog.onClose);

			if (!data) {
				return;
			}

			// Update the employee's endWork property
			await this._employeesService.setEmployeeEndWork(this.selectedEmployee.id, data, {
				organizationId,
				tenantId
			});

			// Get the full name of the selected employee
			const name = this.selectedEmployee.fullName.trim() || 'Unknown Employee';
			// Show a success toastr message
			this._toastrService.success('TOASTR.MESSAGE.EMPLOYEE_INACTIVE', { name });
		} catch (error) {
			console.log('Error while ending employee work', error);
			this._errorHandlingService.handleError(error);
		} finally {
			this.refresh$.next(true);
			this.employees$.next(true);
		}
	}

	/**
	 * Brings the selected employee back to work after confirmation.
	 *
	 * @param selectedItem The employee view model for which work is resumed.
	 */
	async backToWork(selectedItem?: EmployeeViewModel): Promise<void> {
		if (selectedItem) {
			this.selectEmployee({
				isSelected: true,
				data: selectedItem
			});
		}

		if (!this.organization || !this.selectedEmployee) {
			return;
		}

		const { id: organizationId, tenantId } = this.organization;

		// Open the end work dialog
		const dialog = this._dialogService.open(EmployeeEndWorkComponent, {
			context: {
				backToWork: true,
				employeeFullName: this.selectedEmployee.fullName
			}
		});

		const data = await firstValueFrom(dialog.onClose);

		if (!data) {
			return;
		}

		try {
			// Update the employee's endWork property
			await this._employeesService.setEmployeeEndWork(this.selectedEmployee.id, null, {
				organizationId,
				tenantId
			});

			// Get the full name of the selected employee
			const name = this.selectedEmployee.fullName.trim() || 'Unknown Employee';

			// Display a success toast message
			this._toastrService.success('TOASTR.MESSAGE.EMPLOYEE_ACTIVE', { name });
		} catch (error) {
			console.log('Error while backing employee work', error);
			this._errorHandlingService.handleError(error);
		} finally {
			this.refresh$.next(true);
			this.employees$.next(true);
		}
	}

	/**
	 * Restore deleted employee to active status.
	 *
	 * @param selectedItem The employee view model to restore.
	 */
	async restoreToWork(selectedItem?: EmployeeViewModel): Promise<void> {
		this.selectEmployee({
			isSelected: true,
			data: selectedItem
		});

		if (!this.organization || !this.selectedEmployee) {
			return;
		}

		try {
			const { id: organizationId, tenantId } = this.organization;

			await this._employeesService.softRecover(this.selectedEmployee.id, {
				organizationId,
				tenantId
			});

			// Get the full name of the selected employee
			const name = this.selectedEmployee.fullName.trim() || 'Unknown Employee';

			// Display a success toast message
			this._toastrService.success('TOASTR.MESSAGE.EMPLOYEE_ACTIVE', { name });
		} catch (error) {
			this._errorHandlingService.handleError(error);
		} finally {
			this.refresh$.next(true);
			this.employees$.next(true);
		}
	}

	/**
	 * Enable or disable time tracking status for the selected employee.
	 *
	 * @param selectedItem The employee view model to perform time tracking action on.
	 */
	async timeTrackingAction(selectedItem?: EmployeeViewModel): Promise<void> {
		this.selectEmployee({
			isSelected: true,
			data: selectedItem
		});

		if (!this.organization || !this.selectedEmployee) {
			return;
		}

		try {
			const { id: organizationId, tenantId } = this.organization;
			// What the row showed when the person clicked; the button offers the other state
			const isShownEnabled = this.selectedEmployee.isTrackingEnabled === true;
			const turnsTrackingOn = !isShownEnabled;

			// // Get the full name of the selected employee
			const name = this.selectedEmployee.fullName.trim() || 'Unknown Employee';

			// Turns tracking to the state the button offered. The save names what the row showed: when someone changed
			// it since, the API refuses it and the list reloads below with the stored state.
			await this._employeesService.setEmployeeTimeTrackingStatus(
				this.selectedEmployee.id,
				turnsTrackingOn,
				{ organizationId, tenantId },
				isShownEnabled
			);

			const toastMessageKey = isShownEnabled
				? 'TOASTR.MESSAGE.EMPLOYEE_TIME_TRACKING_DISABLED'
				: 'TOASTR.MESSAGE.EMPLOYEE_TIME_TRACKING_ENABLED';

			this._toastrService.success(toastMessageKey, { name });
		} catch (error) {
			console.log('Error while enabling/disabling time tracking', error);
			this._errorHandlingService.handleError(error);
		} finally {
			this.refresh$.next(true);
			this.employees$.next(true);
		}
	}

	/*
	 * Register Smart Table Source Config
	 */
	setSmartTableSource() {
		if (!this.organization) {
			return; // Early exit if organization is undefined
		}

		try {
			this.loading = true; // Indicate loading state
			const { id: organizationId, tenantId } = this.organization;

			const source: ServerDataSource = new ServerDataSource(this._httpClient, {
				endPoint: `${API_PREFIX}/employee/pagination`,
				relations: ['user', 'tags'],
				withDeleted: this.includeDeleted, // Include soft-deleted records if flag is true
				where: {
					organizationId,
					tenantId,
					...(this.kindFilter ? { kind: this.kindFilter } : {}), // People or agent employees only
					...(this.filters.where ? this.filters.where : {}) // Include additional filter conditions
				},
				resultMap: (employee: IEmployee) => {
					return {
						...employee, // Spread employee properties
						...this.employeeMapper(employee) // Map additional properties
					};
				},
				finalize: () => {
					// A source since replaced (another Kind, say) answers for a list no longer shown: its count and
					// its end must not end the loading state of the newer read (#12012).
					if (source !== this.smartTableSource) {
						return;
					}
					this.updatePagination(source.count());
					this.loading = false; // Update loading state
				}
			});
			this.smartTableSource = source;
		} finally {
			this.loading = false; // Update loading state
		}
	}

	/**
	 * Update pagination information
	 * @param totalItems - Total items returned from the server
	 */
	updatePagination(totalItems: number) {
		// A response updates the count without requesting the same employees again.
		this.pagination = {
			...this.getPagination(),
			totalItems
		};
	}

	/**
	 * Fetch and display employees based on current organization settings and layout style.
	 */
	private async getEmployees(): Promise<void> {
		try {
			if (!this.organization) {
				return;
			}

			this.setSmartTableSource();

			// Configure pagination
			const { activePage, itemsPerPage } = this.getPagination();

			// Set paging
			this.smartTableSource.setPaging(activePage, itemsPerPage, false);

			// Fetch elements based on layout style
			if (this.dataLayoutStyle === ComponentLayoutStyleEnum.CARDS_GRID) {
				const request = ++this.cardsRequest;
				const source = this.smartTableSource;
				// The source's set-up has already put `loading` back: without it the grid would say there are no
				// employees while this page is read. The source's `finalize` ends it, on an answer or an error.
				this.loading = true;
				await source.getElements();
				// The Kind filter (or a newer request) changed the list while this page was loading: its rows
				// belong to the previous list, which the grid no longer shows.
				if (request !== this.cardsRequest) {
					return;
				}
				this.employees.push(...source.getData());
			}
		} catch (error) {
			console.log('Error while fetching employees', error);
			this._errorHandlingService.handleError(error); // Example: Use your error handling service or method here
		}
	}

	/**
	 * Maps an IEmployee object to a formatted employee object.
	 *
	 * @param employee The IEmployee object to map.
	 * @returns The formatted employee object.
	 */
	private employeeMapper(employee: IEmployee) {
		const {
			id,
			user = {},
			isActive,
			endWork,
			tags,
			averageIncome,
			averageExpenses,
			averageBonus,
			startedWorkOn,
			isTrackingEnabled,
			isDeleted
		} = employee;
		const { name = '', email = '', imageUrl = '' } = user;

		// Format start and end work dates, and create the work status range
		const start = startedWorkOn ? this._dateFormatPipe.transform(startedWorkOn, null, 'LL') : '';
		const end = endWork ? this._dateFormatPipe.transform(endWork, null, 'LL') : '';

		const workStatus = [start, end].filter(Boolean).join(' - ');

		// Return the mapped object
		return {
			fullName: name || '', // Ensure default values for safety
			email: email || '',
			id,
			isActive,
			endWork: endWork ? new Date(endWork) : '',
			workStatus: endWork ? workStatus : '',
			imageUrl: imageUrl || '',
			tags: tags || [],
			bonus: this.bonusForSelectedMonth, // TODO: load real bonus and bonusDate
			averageIncome: this.averageFigure(averageIncome),
			averageExpenses: this.averageFigure(averageExpenses),
			averageBonus: this.averageFigure(averageBonus),
			bonusDate: Date.now(), // Placeholder for actual bonus date
			employeeId: id,
			employee,
			startedWorkOn,
			isTrackingEnabled,
			isDeleted
		};
	}

	/**
	 * An employee's average figure as the table shows it: whole units, 0 when it has none yet, and null when the API
	 * did not answer it (the caller may not see other employees' money), which the cell shows as a dash.
	 */
	private averageFigure(value: number | null | undefined): number | null {
		return value === undefined ? null : Math.floor(value ?? 0);
	}

	/**
	 * Registers custom columns for the 'employee-manage-page' data table.
	 * This method defines and registers the columns with various properties,
	 * including a custom filter function and a rendering component.
	 */
	private _registerDataTableColumns(): void {
		const columns: PageDataTableRegistryConfig[] = [
			{
				dataTableId: this.dataTableId,
				columnId: 'fullName',
				order: 0,
				title: () => this.getTranslation('SM_TABLE.FULL_NAME'),
				type: 'custom',
				class: 'align-row',
				// Names are short chips; the spare width goes to Status / Screen Capture.
				width: '15%',
				isFilterable: true,
				renderComponent: PictureNameTagsComponent,
				componentInitFunction: (instance: PictureNameTagsComponent, cell: Cell) => {
					instance.rowData = cell.getRow().getData();
					instance.value = cell.getRawValue();
					// Clicking a name opens the read-only profile, not the edit form.
					instance.linkTo = 'view';
				},
				filter: {
					type: 'custom',
					component: InputFilterComponent
				},
				filterFunction: this._getFilterFunction('user.name')
			},
			{
				dataTableId: this.dataTableId,
				columnId: 'email',
				order: 1,
				title: () => this.getTranslation('SM_TABLE.EMAIL'),
				type: 'text',
				class: 'align-row',
				width: '15%',
				isFilterable: true,
				filter: {
					type: 'custom',
					component: InputFilterComponent
				},
				filterFunction: this._getFilterFunction('user.email')
			},
			{
				dataTableId: this.dataTableId,
				columnId: 'averageIncome',
				order: 2,
				title: () => this.getTranslation('SM_TABLE.INCOME'),
				type: 'custom',
				isFilterable: false,
				isSortable: true,
				class: 'text-center',
				// Was 5%: "Income" wrapped under its own sort arrow.
				width: '8%',
				renderComponent: EmployeeAverageIncomeComponent,
				componentInitFunction: (instance: EmployeeAverageIncomeComponent, cell: Cell) => {
					instance.rowData = cell.getRow().getData();
				}
			},
			{
				dataTableId: this.dataTableId,
				columnId: 'averageExpenses',
				order: 3,
				title: () => this.getTranslation('SM_TABLE.EXPENSES'),
				type: 'custom',
				isFilterable: false,
				isSortable: true,
				class: 'text-center',
				// Was 5%: "Expenses" is the longest of the three labels.
				width: '8%',
				renderComponent: EmployeeAverageExpensesComponent,
				componentInitFunction: (instance: EmployeeAverageExpensesComponent, cell: Cell) => {
					instance.rowData = cell.getRow().getData();
				}
			},
			{
				dataTableId: this.dataTableId,
				columnId: 'averageBonus',
				order: 4,
				title: () => this.getTranslation('SM_TABLE.BONUS_AVG'),
				type: 'custom',
				isFilterable: false,
				isSortable: true,
				class: 'text-center',
				// Was 5%: matched to Income/Expenses so the three read as a set.
				width: '8%',
				renderComponent: EmployeeAverageBonusComponent,
				componentInitFunction: (instance: EmployeeAverageBonusComponent, cell: Cell) => {
					instance.rowData = cell.getRow().getData();
				}
			},
			{
				dataTableId: this.dataTableId,
				columnId: 'isTrackingEnabled',
				order: 5,
				title: () => this.getTranslation('SM_TABLE.TIME_TRACKING'),
				type: 'custom',
				isFilterable: true,
				isSortable: true,
				class: 'text-center',
				// Was 5%: "Time Tracking" is two words and wrapped every header.
				width: '9%',
				filter: {
					type: 'custom',
					component: ToggleFilterComponent
				},
				filterFunction: this._getFilterFunction('isTrackingEnabled'),
				renderComponent: EmployeeTimeTrackingStatusComponent,
				componentInitFunction: (instance: EmployeeTimeTrackingStatusComponent, cell: Cell) => {
					instance.rowData = cell.getRow().getData();
				}
			},
			{
				dataTableId: this.dataTableId,
				columnId: 'tags',
				order: 6,
				title: () => this.getTranslation('SM_TABLE.TAGS'),
				type: 'custom',
				width: '16%',
				isFilterable: true,
				isSortable: false,
				filter: {
					type: 'custom',
					component: TagsColorFilterComponent
				},
				filterFunction: (tags: ITag[]) => {
					const tagIds = tags.map((tag) => tag.id);
					this.setFilter({ field: 'tags', search: tagIds });
					return tags.length > 0;
				},
				renderComponent: TagsOnlyComponent,
				componentInitFunction: (instance: TagsOnlyComponent, cell: Cell) => {
					instance.rowData = cell.getRow().getData();
					instance.value = cell.getValue();
				}
			},
			{
				dataTableId: this.dataTableId,
				columnId: 'workStatus',
				order: 7,
				title: () => this.getTranslation('SM_TABLE.STATUS'),
				type: 'custom',
				class: 'text-center',
				// Was 5%: "Active" and "Not Started" stacked on two lines.
				width: '10%',
				isFilterable: true,
				isSortable: false,
				filter: {
					type: 'custom',
					component: ToggleFilterComponent
				},
				filterFunction: (isActive: boolean) => {
					this.setFilter({ field: 'isActive', search: isActive });
					return isActive;
				},
				renderComponent: EmployeeWorkStatusComponent,
				componentInitFunction: (instance: EmployeeWorkStatusComponent, cell: Cell) => {
					instance.rowData = cell.getRow().getData();
				}
			}
		];

		columns.forEach((column: PageDataTableRegistryConfig) => {
			this._pageDataTableRegistryService.registerPageDataTableColumn(column);
		});
	}

	/**
	 * Helper function to create a reusable filter function for columns.
	 * @param field - The field to filter by.
	 */
	private _getFilterFunction(field: string) {
		return (value: string) => {
			this.setFilter({ field, search: value });
			return value.length > 0; // Return `true` if the value is non-empty
		};
	}

	/**
	 * Retrieves the registered columns for the 'employee-manage-page' data table.
	 *
	 * This method fetches all the column configurations registered under the
	 * 'employee-manage-page' data table from the PageDataTableRegistryService.
	 * It returns the columns in the format of `IColumns`, which can be used for rendering or
	 * further manipulation in the smart table.
	 *
	 * @returns {IColumns} The column configurations for the 'employee-manage-page' table.
	 */
	getColumns(): IColumns {
		// Fetch and return the columns for 'employee-manage-page' data table
		return this._pageDataTableRegistryService.getPageDataTableColumns(this.dataTableId);
	}

	/**
	 * Load Smart Table settings
	 */
	private _loadSmartTableSettings() {
		// Get pagination settings
		const { itemsPerPage } = this.getPagination() || { itemsPerPage: this.minItemPerPage };

		// Configure Smart Table settings
		this.settingsSmartTable = {
			actions: false,
			noDataMessage: this.getTranslation('SM_TABLE.NO_DATA.EMPLOYEE'),
			pager: {
				display: false,
				perPage: itemsPerPage
			},
			columns: { ...this.getColumns() }
		};
	}

	/**
	 * Adds an additional column to the Smart Table settings based on the organization's configuration.
	 * This method checks if screenshot capture is allowed and configures the Smart Table accordingly.
	 */
	private _additionalColumns(): void {
		// Check if organization context is available
		if (!this.organization) {
			return;
		}

		// Destructure properties for clarity
		const { allowScreenshotCapture } = this.organization;

		// Check if screenshot capture is allowed and hide the column if not
		this._pageDataTableRegistryService.registerPageDataTableColumn({
			dataTableId: this.dataTableId, // The identifier for the data table location
			columnId: 'allowScreenshotCapture', // The identifier for the column
			order: 8, // The order of the column in the table
			title: () => this.getTranslation('SM_TABLE.SCREEN_CAPTURE'), // The title of the column
			type: 'custom', // The type of the column
			class: 'text-center', // The class of the column
			width: '10%', // Was 5%: the "Screen Capture" heading wrapped and the toggle + label were squeezed
			isFilterable: true, // Indicates whether the column is filterable
			isSortable: false,
			hide: allowScreenshotCapture === false,
			filter: {
				type: 'custom',
				component: ToggleFilterComponent
			},
			filterFunction: (isEnable: boolean) => {
				this.setFilter({ field: 'allowScreenshotCapture', search: isEnable });
				return isEnable;
			},
			renderComponent: AllowScreenshotCaptureComponent, // The component to render the column
			componentInitFunction: (instance: AllowScreenshotCaptureComponent, cell: Cell) => {
				instance.rowData = cell.getRow().getData();
				instance.value = cell.getValue();

				// Subscribe to the allowScreenshotCaptureChange event
				instance.allowScreenshotCaptureChange.subscribe({
					next: (isAllow: boolean) => {
						// Clear selected items and update allowScreenshotCapture
						this.clearItem();
						void this._updateAllowScreenshotCapture(instance.rowData, isAllow);
					},
					error: (err: any) => {
						console.warn(err);
					}
				});
			}
		});

		// Update the settingsSmartTable with the new columns
		this.settingsSmartTable = {
			...this.settingsSmartTable,
			columns: this.getColumns()
		};
	}

	/**
	 * Update the allowScreenshotCapture setting for an employee.
	 *
	 * @param employee The employee to update.
	 * @param isAllowed Boolean indicating if screenshot capture is allowed.
	 */
	private async _updateAllowScreenshotCapture(employee: IEmployee, isAllowed: boolean): Promise<void> {
		try {
			const { id: organizationId, tenantId } = this.organization;

			// Get the full name of the employee
			const name = employee.fullName.trim() || 'Unknown Employee';

			await this._employeesService.update(employee.id, {
				allowScreenshotCapture: isAllowed,
				organizationId,
				tenantId
			}); // Await the update operation

			this._toastrService.success('TOASTR.MESSAGE.SCREEN_CAPTURE_CHANGED', { name });
		} catch (error) {
			// Handle errors using your error handling service or method
			this._errorHandlingService.handleError(error);
		}
	}

	/**
	 * Change the includeDeleted flag and trigger refresh signals.
	 *
	 * @param checked Boolean indicating if deleted items should be included.
	 */
	changeIncludeDeleted(checked: boolean): void {
		this.includeDeleted = checked;
		this.refresh$.next(true);
		this.employees$.next(true);
	}

	/**
	 * Change the "Kind" filter (every employee, people only, or agent employees only) and refresh the list.
	 *
	 * @param kind The kind to list, or `''` for every employee.
	 */
	changeKindFilter(kind: '' | EmployeeKindEnum): void {
		this.kindFilter = kind || '';
		// A card-grid page of the previous list that is still loading is dropped when it arrives.
		this.cardsRequest++;
		// Back to the first page in both layouts: a later page of the previous list can be past the end of the
		// filtered one. The pagination and list signals are debounced into one request.
		this.refreshPagination();
		this.refresh$.next(true);
		this.employees$.next(true);
	}

	/**
	 *	Apply translation on Smart Table
	 */
	private _applyTranslationOnSmartTable() {
		this.translateService.onLangChange
			.pipe(
				tap(() => this._loadSmartTableSettings()),
				tap(() => this._additionalColumns()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/*
	 * Clear selected item
	 */
	clearItem() {
		this.selectEmployee({ isSelected: false, data: null });
	}

	/**
	 * Start employee's work process.
	 */
	async startEmployeeWork() {
		if (!this.organization || !this.selectedEmployee) {
			return;
		}

		const { id: organizationId, tenantId } = this.organization;

		// Get the full name of the selected employee
		const name = this.selectedEmployee.fullName.trim() || 'Unknown Employee';

		// Open the start work dialog
		const dialog = this._dialogService.open(EmployeeStartWorkComponent, {
			context: { employeeFullName: name }
		});

		// Wait for the dialog to close
		const data = await firstValueFrom(dialog.onClose);

		if (!data) {
			return;
		}

		try {
			// Update the employee's startWork property
			await this._employeesService.setEmployeeStartWork(this.selectedEmployee.id, data, {
				organizationId,
				tenantId
			});

			// Get the full name of the selected employee
			this._toastrService.success('TOASTR.MESSAGE.AUTHORIZED_TO_WORK', { name });
		} catch (error) {
			console.log('Error while starting employee work', error);
			this._errorHandlingService.handleError(error);
		} finally {
			this.refresh$.next(true);
			this.employees$.next(true);
		}
	}

	/**
	 * Loads the list of favorite employees for the current user or all for admin using the generic service.
	 */
	async loadFavoriteEmployees() {
		try {
			this.favoriteEmployees = await this.genericFavoriteService.loadFavorites(
				BaseEntityEnum.Employee,
				this.organization
			);
		} catch (error) {
			console.error('Error loading favorite employees:', error);
			this._errorHandlingService.handleError(error);
		}
	}

	/**
	 * Handle employee favorite toggle event from the new component
	 */
		onEmployeeFavoriteToggled(_event: { isFavorite: boolean; favorite?: IFavorite }): void {
		// Reload favorites to keep the list in sync
		void this.loadFavoriteEmployees();
	}

	getEmployeeDisplayName(employee: IEmployee): string {
		return getEntityDisplayName(employee);
	}

	ngOnDestroy(): void {}
}
