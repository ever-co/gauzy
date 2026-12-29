import { Component, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { UntypedFormBuilder, Validators, UntypedFormGroup } from '@angular/forms';
import { Observable, EMPTY } from 'rxjs';
import { switchMap, map, tap, filter, catchError } from 'rxjs/operators';
import { NbDialogRef } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import {
	IEmployee,
	ISkill,
	IOrganizationEmploymentType,
	ITag,
	PayPeriodEnum,
	LanguagesEnum,
	IEmployeeAward,
	IEmployeeLevel,
	IOrganization
} from '@gauzy/contracts';
import {
	EmployeeAwardService,
	EmployeeLevelService,
	ErrorHandlingService,
	OrganizationEmploymentTypesService,
	Store,
	ToastrService
} from '@gauzy/ui-core/core';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import { CurrentPasswordPrompt } from '@gauzy/ui-core/shared';

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ngx-public-page-employee-mutation',
	templateUrl: './public-page-employee-mutation.component.html',
	styleUrls: ['./public-page-employee-mutation.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class PublicPageEmployeeMutationComponent extends TranslationBaseComponent implements OnInit, OnDestroy {
	employee: IEmployee;
	form: UntypedFormGroup;
	employmentTypes$: Observable<IOrganizationEmploymentType[]>;
	employeeLevels: IEmployeeLevel[] = [];
	payPeriods = Object.values(PayPeriodEnum);
	languages: string[] = Object.values(LanguagesEnum);
	privacySettings: any[];
	employeeAwards: IEmployeeAward[] = [];
	showAddAward: boolean;
	/** Sends the form's save while the dialog stays open; set by the page that opens it. */
	save: (formValue: any, currentPassword: CurrentPasswordPrompt) => Promise<void>;
	/** Opens the "Current password" field when the API asks for it before it changes the email. */
	readonly currentPassword = new CurrentPasswordPrompt();
	private _saving = false;

	/** The dialog's sections, in tab order: an id, its i18n title and its icon. */
	readonly tabs = [
		{ id: 'account', title: 'EMPLOYEES_PAGE.EDIT_EMPLOYEE.ACCOUNT', icon: 'person-outline' },
		{ id: 'employment', title: 'EMPLOYEES_PAGE.EDIT_EMPLOYEE.EMPLOYMENT', icon: 'briefcase-outline' },
		{ id: 'rates', title: 'EMPLOYEES_PAGE.EDIT_EMPLOYEE.RATES', icon: 'pricetags-outline' },
		{ id: 'awards', title: 'POP_UPS.AWARDS', icon: 'award-outline' },
		{ id: 'privacy', title: 'POP_UPS.PRIVACY', icon: 'shield-outline' }
	] as const;
	/**
	 * The selected section. Panes are hidden, not destroyed, when another is
	 * selected: the tags and skills inputs read their initial value from the
	 * employee, so re-creating them would drop a selection made before switching.
	 */
	activeTab: 'account' | 'employment' | 'rates' | 'awards' | 'privacy' = 'account';

	constructor(
		private readonly fb: UntypedFormBuilder,
		protected readonly dialogRef: NbDialogRef<PublicPageEmployeeMutationComponent>,
		private readonly toastrService: ToastrService,
		public readonly translateService: TranslateService,
		private readonly organizationEmploymentTypeService: OrganizationEmploymentTypesService,
		private readonly employeeLevelService: EmployeeLevelService,
		private readonly employeeAwardService: EmployeeAwardService,
		private readonly errorHandlingService: ErrorHandlingService,
		private readonly store: Store
	) {
		super(translateService);
	}

	ngOnInit() {
		this._fillPrivacySettings();
		this._initForm();

		this.employmentTypes$ = this.store.selectedOrganization$.pipe(
			filter((organization: IOrganization) => !!organization),
			tap(async (organization: IOrganization) => {
				const { tenantId } = this.store.user;
				const { id: organizationId } = organization;
				const { items } = await this.employeeLevelService.getAll([], {
					tenantId,
					organizationId
				});
				this.employeeLevels = items;
			}),
			switchMap((organization) =>
				this.organizationEmploymentTypeService.getAll([], {
					organizationId: organization.id
				})
			),
			map(({ items }) => items),
			untilDestroyed(this)
		);
	}

	private _fillPrivacySettings() {
		const {
			show_anonymous_bonus,
			show_average_bonus,
			show_average_expenses,
			show_average_income,
			show_billrate,
			show_payperiod,
			show_start_work_on
		} = this.employee;

		const privacySettings = {
			show_anonymous_bonus,
			show_average_bonus,
			show_average_expenses,
			show_average_income,
			show_billrate,
			show_payperiod,
			show_start_work_on
		};

		this.privacySettings = Object.keys(privacySettings).map((key) => ({
			key,
			value: privacySettings[key],
			translation: `POP_UPS.${key.toUpperCase()}`
		}));
	}

	private _initForm() {
		this.form = this.fb.group({
			username: this.employee.user.username,
			email: [this.employee.user.email, Validators.required],
			firstName: this.employee.user.firstName,
			lastName: this.employee.user.lastName,
			preferredLanguage: this.employee.user.preferredLanguage,
			short_description: this.employee.short_description,
			description: this.employee.description,
			billRateValue: this.employee.billRateValue,
			billRateCurrency: [this.employee.billRateCurrency],
			reWeeklyLimit: this.employee.reWeeklyLimit,
			startedWorkOn: this.employee.startedWorkOn,
			organizationEmploymentTypes: [this.employee.organizationEmploymentTypes || null],
			employeeLevel: this.employee.employeeLevel,
			tags: this.employee.tags,
			payPeriod: this.employee.payPeriod,
			show_anonymous_bonus: this.employee.show_anonymous_bonus,
			show_average_bonus: this.employee.show_average_bonus,
			show_average_expenses: this.employee.show_average_expenses,
			show_average_income: this.employee.show_average_income,
			show_billrate: this.employee.show_billrate,
			show_payperiod: this.employee.show_payperiod,
			show_start_work_on: this.employee.show_start_work_on,
			skills: this.employee.skills,
			anonymousBonus: this.employee.anonymousBonus
		});
	}

	selectedSkillsHandler(skill: ISkill) {
		this.form.get('skills').setValue(skill);
		this.form.updateValueAndValidity();
	}

	selectedTagsHandler(currentSelection: ITag[]) {
		this.form.get('tags').setValue(currentSelection);
		this.form.updateValueAndValidity();
	}

	close() {
		this.dialogRef.close();
	}

	async updateEmployee() {
		if (!this.form.valid || this._saving) {
			return;
		}
		// The API can ask for the current password only here: any other save closes the dialog first.
		const isOwnAccount = this.employee.user.id === this.store.userId;
		const isNewEmail = this.form.value.email !== this.employee.user.email;
		if (!isOwnAccount || !isNewEmail) {
			this.dialogRef.close(this.form.value);
			return;
		}
		this._saving = true;
		await this.save(this.form.value, this.currentPassword);
		this._saving = false;
		if (!this.currentPassword.isOpen) {
			this.dialogRef.close();
		}
	}

	addAward(name: IEmployeeAward['name'], year: IEmployeeAward['year']) {
		if (name && year) {
			const { organizationId, id: employeeId } = this.employee;
			this.employeeAwardService
				.create({
					name,
					year,
					organizationId,
					employeeId
				})
				.pipe(
					tap((award) => this.employeeAwards.push(award)),
					tap(() => {
						this.showAddAward = false;
						this.toastrService.success('NOTES.EMPLOYEE.EDIT_EMPLOYEE_AWARDS.ADD_AWARD', {
							name
						});
					}),
					catchError((err) => {
						this.errorHandlingService.handleError(err);
						return EMPTY;
					}),
					untilDestroyed(this)
				)
				.subscribe();
		} else {
			this.toastrService.danger(
				'NOTES.EMPLOYEE.EDIT_EMPLOYEE_AWARDS.INVALID_AWARD_NAME_YEAR',
				'TOASTR.MESSAGE.NEW_ORGANIZATION_AWARD_INVALID_NAME'
			);
		}
	}

	async removeAward(award: IEmployeeAward) {
		this.employeeAwardService
			.delete(award.id)
			.pipe(
				tap(() => (this.employeeAwards = this.employeeAwards.filter((a) => a.id !== award.id))),
				tap(() => {
					this.toastrService.success('NOTES.EMPLOYEE.EDIT_EMPLOYEE_AWARDS.REMOVE_AWARD', {
						name: award.name
					});
				}),
				catchError((err) => {
					this.errorHandlingService.handleError(err);
					return EMPTY;
				}),
				untilDestroyed(this)
			)
			.subscribe();
	}

	ngOnDestroy(): void {}
}
