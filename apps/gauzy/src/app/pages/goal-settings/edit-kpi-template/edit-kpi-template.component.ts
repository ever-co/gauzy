import {
	ChangeDetectionStrategy,
	ChangeDetectorRef,
	Component,
	inject,
	OnDestroy,
	OnInit,
	signal
} from '@angular/core';
import { UntypedFormBuilder, UntypedFormGroup, Validators } from '@angular/forms';
import { NbDialogRef } from '@nebular/theme';
import { Subject, takeUntil } from 'rxjs';
import {
	IGoalKPITemplate,
	IOrganization,
	KeyResultNumberUnitsEnum,
	KpiMetricEnum,
	KpiOperatorEnum
} from '@gauzy/contracts';
import { GoalTemplatesService, Store, ToastrService } from '@gauzy/ui-core/core';
import { dismissOnEscape } from '../dialog-escape';
import { defaultUnit, finishedUnitValidator, wholeNumberValidators } from '../goal-template-units';

@Component({
	selector: 'ga-edit-kpi-template',
	templateUrl: './edit-kpi-template.component.html',
	// The KPI dialog's own sheet: the two dialogs are the same form.
	styleUrls: ['../edit-kpi/edit-kpi.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	standalone: false
})
export class EditKpiTemplateComponent implements OnInit, OnDestroy {
	/** The KPI template being edited; a new one is added when there is none. */
	kpiTemplate: IGoalKPITemplate;

	form: UntypedFormGroup;
	readonly helper = signal('');
	readonly saving = signal(false);
	numberUnits: string[] = Object.values(KeyResultNumberUnitsEnum);
	readonly kpiMetricEnum = KpiMetricEnum;
	readonly kpiOperatorEnum = KpiOperatorEnum;

	private organization: IOrganization;
	private readonly destroy$ = new Subject<void>();

	private readonly fb = inject(UntypedFormBuilder);
	private readonly dialogRef = inject<NbDialogRef<EditKpiTemplateComponent>>(NbDialogRef);
	private readonly goalTemplatesService = inject(GoalTemplatesService);
	private readonly store = inject(Store);
	private readonly toastrService = inject(ToastrService);
	private readonly cdr = inject(ChangeDetectorRef);

	constructor() {
		dismissOnEscape(() => this.close());
	}

	/** A percentage has one unit, so only the other two metrics ask for it. */
	get hasUnit(): boolean {
		const { type } = this.form.value;
		return type === KpiMetricEnum.NUMERICAL || type === KpiMetricEnum.CURRENCY;
	}

	ngOnInit(): void {
		this.organization = this.store.selectedOrganization;

		const template: Partial<IGoalKPITemplate> = this.kpiTemplate ?? {};
		const type = template.type ?? KpiMetricEnum.NUMERICAL;
		const unit = template.unit || defaultUnit(type, this.organization?.currency);
		if (type === KpiMetricEnum.NUMERICAL && !this.numberUnits.includes(unit)) {
			this.numberUnits.push(unit);
		}

		this.form = this.fb.group({
			name: [template.name ?? '', Validators.required],
			description: [template.description ?? ''],
			type: [type, Validators.required],
			unit: [unit, finishedUnitValidator],
			currentValue: [template.currentValue ?? 0, wholeNumberValidators],
			operator: [template.operator ?? KpiOperatorEnum.GREATER_THAN_EQUAL_TO, Validators.required],
			targetValue: [template.targetValue ?? 1, wholeNumberValidators]
		});

		this.form.controls['type'].valueChanges.pipe(takeUntil(this.destroy$)).subscribe((metric) => {
			this.form.controls['unit'].setValue(defaultUnit(metric, this.organization?.currency));
		});
		// The template reads the form, which a select changes from its overlay, outside of this view.
		this.form.valueChanges.pipe(takeUntil(this.destroy$)).subscribe(() => this.cdr.markForCheck());
	}

	async save(): Promise<void> {
		if (this.form.invalid || this.saving()) {
			return;
		}
		this.saving.set(true);
		try {
			const { id: organizationId, tenantId } = this.organization;
			const input: Partial<IGoalKPITemplate> = { ...this.form.value, organizationId, tenantId };

			if (this.kpiTemplate) {
				await this.goalTemplatesService.updateGoalKpiTemplate(this.kpiTemplate.id, input);
				this.toastrService.success('TOASTR.MESSAGE.KPI_TEMPLATE_UPDATED', { name: input.name });
			} else {
				await this.goalTemplatesService.createGoalKpiTemplate(input);
				this.toastrService.success('TOASTR.MESSAGE.KPI_TEMPLATE_CREATED', { name: input.name });
			}
			this.dialogRef.close(true);
		} catch (error) {
			this.toastrService.danger(error);
		} finally {
			this.saving.set(false);
		}
	}

	/** Dismisses the dialog, but not while it saves: the list would not be read again once that is done. */
	close(): void {
		if (this.saving()) {
			return;
		}
		this.dialogRef.close(false);
	}

	ngOnDestroy(): void {
		this.destroy$.next();
		this.destroy$.complete();
	}
}
