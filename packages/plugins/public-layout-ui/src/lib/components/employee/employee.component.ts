import { Component, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { ActivatedRoute, Data } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { Observable, of } from 'rxjs';
import { map, tap } from 'rxjs/operators';
import { NbDialogService } from '@nebular/theme';
import { PermissionsEnum, IEmployee, IEmployeeAward, IOrganization, IUser, IImageAsset } from '@gauzy/contracts';
import moment from 'moment';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import { EmployeesService, ErrorHandlingService, Store, ToastrService, UsersService } from '@gauzy/ui-core/core';
import { CurrentPasswordPrompt } from '@gauzy/ui-core/shared';
import { PublicPageEmployeeMutationComponent } from '../mutation/public-page-employee-mutation/public-page-employee-mutation.component';

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ngx-employee-share',
	templateUrl: './employee.component.html',
	styleUrls: ['./employee.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class EmployeeComponent extends TranslationBaseComponent implements OnInit, OnDestroy {
	public hasEditPermission$: Observable<boolean>;
	public imageUrl: string;
	public imageUpdateButton: boolean;
	public organization$: Observable<IOrganization>;
	public organization: IOrganization;
	public employee$: Observable<IEmployee>;
	public hoverState: boolean;
	public employeeAwards: IEmployeeAward[] = [];

	constructor(
		readonly translateService: TranslateService,
		private readonly _employeeService: EmployeesService,
		private readonly _userService: UsersService,
		private readonly _route: ActivatedRoute,
		private readonly _dialogService: NbDialogService,
		private readonly _toastrService: ToastrService,
		private readonly _store: Store,
		private readonly _errorHandlingService: ErrorHandlingService
	) {
		super(translateService);
	}

	ngOnInit(): void {
		this.organization$ = this._route.data.pipe(
			map(({ organization }: Data) => organization),
			tap((organization: IOrganization) => (this.organization = organization))
		);
		this.employee$ = this._route.data.pipe(
			map(({ employee }: Data) => ({
				...employee,
				startedWorkOn: employee.startedWorkOn ? new Date(employee.startedWorkOn) : null
			})),
			tap((employee: IEmployee) => (this.imageUrl = employee.user.imageUrl)),
			tap((employee: IEmployee) => (this.employeeAwards = employee.awards))
		);
		this.hasEditPermission$ = this._store.userRolePermissions$.pipe(
			map(() => this._store.hasPermission(PermissionsEnum.PUBLIC_PAGE_EDIT))
		);
	}

	/** Up to two initials for the avatar when the employee has no photo. */
	initials(employee: IEmployee): string {
		const name = employee?.user?.name || [employee?.user?.firstName, employee?.user?.lastName].join(' ');
		return (name || '')
			.split(/\s+/)
			.filter(Boolean)
			.slice(0, 2)
			.map((part) => part[0].toUpperCase())
			.join('');
	}

	/** "9 years" since the public start date. */
	tenure(employee: IEmployee): string {
		return employee?.startedWorkOn ? moment.duration(moment().diff(moment(employee.startedWorkOn))).humanize() : '';
	}

	/**
	 * Whether any figure is public. The API strips every value whose `show_*`
	 * flag is off, so the facts strip only renders what the employee opted in to.
	 */
	hasFacts(employee: IEmployee): boolean {
		return !!(
			(employee.show_billrate && employee.billRateValue) ||
			(employee.show_payperiod && employee.payPeriod) ||
			(employee.show_start_work_on && employee.startedWorkOn) ||
			employee.show_average_income ||
			employee.show_average_expenses ||
			employee.show_average_bonus
		);
	}

	/** Awards, most recent year first. */
	sortedAwards(employee: IEmployee): IEmployeeAward[] {
		return [...(employee?.awards || [])].sort((a, b) => Number(b.year || 0) - Number(a.year || 0));
	}

	/**
	 * Upload organization image/avatar
	 *
	 * @param image
	 */
	updateImageAsset(image: IImageAsset) {
		try {
			console.log('updated image', image);
		} catch (error) {
			console.log('Error while updating organization avatars');
		}
	}

	/**
	 * Updates the image url of an employee.
	 *
	 * @param url - The image url to be updated.
	 */
	updateImageUrl(url: string) {
		this.imageUrl = url;
		this.imageUpdateButton = true;
	}

	/**
	 * Saves the image of an employee.
	 *
	 * @param param0 - The user id and image url to be saved.
	 */
	async saveImage({ userId, imageUrl }): Promise<void> {
		try {
			await this._userService.update(userId, { imageUrl });
			this._toastrService.success('PUBLIC_PAGE.IMAGE_UPDATED');
		} catch (error) {
			this._errorHandlingService.handleError(error);
		}

		this.imageUpdateButton = false;
	}

	/**
	 * Opens a dialog to edit an employee.
	 *
	 * @param {IEmployee} employee - The employee to be edited.
	 * @return {void} This function does not return a value.
	 */
	openEditEmployeeDialog(employee: IEmployee): void {
		if (!this._store.hasPermission(PermissionsEnum.PUBLIC_PAGE_EDIT)) {
			return;
		}

		// Open the dialog.
		const dialog$ = this._dialogService.open(PublicPageEmployeeMutationComponent, {
			context: {
				employee,
				employeeAwards: this.employeeAwards,
				save: (formValue: any, currentPassword: CurrentPasswordPrompt) =>
					this.handleEmployeeUpdate(employee, formValue, currentPassword)
			}
		});

		dialog$.onClose
			.pipe(
				tap(async (formValue) => {
					if (formValue) {
						await this.handleEmployeeUpdate(employee, formValue);
					}
				}),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/**
	 * Handles the update of an employee.
	 *
	 * @param employee
	 * @param formValue
	 * @param currentPassword Opened when the API asks for the current password: nothing is saved until it is sent.
	 * @returns
	 */
	async handleEmployeeUpdate(employee: IEmployee, formValue: any, currentPassword?: CurrentPasswordPrompt) {
		try {
			if (!this.organization) return;

			const { id: organizationId, tenantId } = this.organization;
			const { username, email, firstName, lastName, preferredLanguage, ...employeeFormValue } = formValue;

			// Update the user.
			const updatedUser: IUser = await this._userService.update(employee.user.id, {
				username,
				email,
				firstName,
				lastName,
				preferredLanguage,
				...currentPassword?.proof
			});
			currentPassword?.close();

			// Update the employee.
			const updatedEmployee: IEmployee = await this._employeeService.update(employee.id, {
				organizationId,
				tenantId,
				...employeeFormValue
			});

			// Update the employee$ observable.
			this.employee$ = of({
				...employee,
				...updatedEmployee,
				isActive: employee.isActive,
				billRateCurrency: employee.billRateCurrency,
				user: {
					...employee.user,
					...updatedUser,
					imageUrl: updatedUser.imageUrl ? updatedUser.imageUrl : employee.user.imageUrl
				},
				startedWorkOn: updatedEmployee.startedWorkOn
					? moment(updatedEmployee.startedWorkOn).toDate()
					: employee.startedWorkOn
			});

			// Display a success toastr.
			this._toastrService.success('PUBLIC_PAGE.EMPLOYEE_UPDATED');
		} catch (error) {
			if (currentPassword?.asksFor(error)) {
				return;
			}
			console.log('Error while updating employee', error);
			this._errorHandlingService.handleError(error);
		}
	}

	/**
	 *
	 * @param error - The error to be handled.
	 * @return {void} This function does not return a value.
	 */
	handleImageUploadError(error: any): void {
		console.log('Error while uploading image', error);
		this._errorHandlingService.handleError(error);
	}

	ngOnDestroy(): void {}
}
