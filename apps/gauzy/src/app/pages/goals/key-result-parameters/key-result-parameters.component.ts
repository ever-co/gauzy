import { Component, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { UntypedFormGroup, UntypedFormBuilder, Validators } from '@angular/forms';
import {
	KeyResultTypeEnum,
	IKeyResult,
	KeyResultWeightEnum,
	KeyResultDeadlineEnum,
	IKPI,
	IGoalGeneralSetting,
	KeyResultNumberUnitsEnum,
	IOrganization
} from '@gauzy/contracts';
import { NbDialogRef } from '@nebular/theme';
import { ErrorHandlingService, GoalSettingsService, KeyResultService, Store, TasksService } from '@gauzy/ui-core/core';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';

@UntilDestroy()
@Component({
    selector: 'ga-key-result-parameters',
    templateUrl: './key-result-parameters.component.html',
    styleUrls: ['./key-result-parameters.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class KeyResultParametersComponent implements OnInit, OnDestroy {
	weightForm: UntypedFormGroup;
	typeForm: UntypedFormGroup;
	data: {
		selectedKeyResult: IKeyResult;
		allKeyResults: IKeyResult[];
		settings: IGoalGeneralSetting;
		orgId: string;
	};
	keyResultTypeEnum = KeyResultTypeEnum;
	keyResultWeightEnum = KeyResultWeightEnum;
	keyResultWeight: any;
	KPIs: IKPI[];
	numberUnitsEnum: string[] = Object.values(KeyResultNumberUnitsEnum);
	organization: IOrganization;

	constructor(
		private readonly fb: UntypedFormBuilder,
		private readonly dialogRef: NbDialogRef<KeyResultParametersComponent>,
		private readonly keyResultService: KeyResultService,
		private readonly taskService: TasksService,
		private readonly goalSettingsService: GoalSettingsService,
		private readonly store: Store,
		private readonly errorHandler: ErrorHandlingService
	) {}

	async ngOnInit() {
		this.organization = this.store.selectedOrganization;
		this.weightForm = this.fb.group({
			weight: [KeyResultWeightEnum.DEFAULT, Validators.required]
		});
		this.typeForm = this.fb.group({
			type: [KeyResultTypeEnum.NUMERICAL, Validators.required],
			targetValue: [1],
			initialValue: [0],
			projectId: [null],
			taskId: [null],
			kpiId: [''],
			unit: [KeyResultNumberUnitsEnum.ITEMS]
		});

		await this.getKPI();
		if (!!this.data.selectedKeyResult) {
			if (!this.numberUnitsEnum.find((unit) => unit === this.data.selectedKeyResult.unit)) {
				this.numberUnitsEnum.push(this.data.selectedKeyResult.unit);
			}
			this.typeForm.patchValue({
				type: this.data.selectedKeyResult.type,
				targetValue: this.data.selectedKeyResult.targetValue,
				initialValue: this.data.selectedKeyResult.initialValue,
				projectId: this.data.selectedKeyResult.projectId,
				taskId: this.data.selectedKeyResult.taskId,
				kpiId: this.data.selectedKeyResult.kpiId,
				unit: this.data.selectedKeyResult.unit
			});
			this.weightForm.patchValue({
				weight: this.data.selectedKeyResult.weight
			});
			const allKeyResult = JSON.parse(JSON.stringify(this.data.allKeyResults));
			let weightSum = this.data.allKeyResults.reduce((a, b) => a + +b.weight, 0);
			this.keyResultWeight = Math.round(+this.weightForm.value.weight * (100 / weightSum));
			this.weightForm.controls['weight'].valueChanges.pipe(untilDestroyed(this)).subscribe((weight) => {
				allKeyResult.find((element) => element.id === this.data.selectedKeyResult.id).weight = weight;
				weightSum = allKeyResult.reduce((a, b) => a + +b.weight, 0);
				this.keyResultWeight = Math.round(+weight * (100 / weightSum));
			});
		}
	}

	async getKPI() {
		const { id: organizationId, tenantId } = this.organization;
		await this.goalSettingsService.getAllKPI({ organization: { id: organizationId }, tenantId }).then((kpi) => {
			const { items } = kpi;
			this.KPIs = items;
		});
	}

	async updateKeyResult() {
		const stored = { ...this.data.selectedKeyResult };
		if (this.typeForm.value.type === this.keyResultTypeEnum.TASK) {
			await this.taskService.getById(this.typeForm.value.taskId).then((task) => {
				if (!!task.dueDate) {
					this.typeForm.patchValue({
						deadline: KeyResultDeadlineEnum.HARD_DEADLINE,
						hardDeadline: task.dueDate
					});
				}
			});
		}
		if (this.typeForm.value.type === this.keyResultTypeEnum.KPI) {
			this.data.selectedKeyResult.kpiId = this.typeForm.value.kpiId;
		}
		this.data.selectedKeyResult.type = this.typeForm.value.type;
		this.data.selectedKeyResult.targetValue = this.typeForm.value.targetValue;
		this.data.selectedKeyResult.initialValue = this.typeForm.value.initialValue;
		this.data.selectedKeyResult.weight = this.weightForm.value.weight;
		try {
			// Saved before the dialog answers: the page then reads the objective's new progress.
			await this.keyResultService.update(this.data.selectedKeyResult.id, {
				...this.data.selectedKeyResult
			});
		} catch (error) {
			// The list shows this object: not saved, it goes back to what is stored.
			Object.assign(this.data.selectedKeyResult, stored);
			this.errorHandler.handleError(error);
			return;
		}
		this.closeDialog(this.data.selectedKeyResult);
	}

	closeDialog(data) {
		this.dialogRef.close(data);
	}

	ngOnDestroy() {}
}
