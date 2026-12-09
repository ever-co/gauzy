import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { UntypedFormGroup, Validators } from '@angular/forms';
import { KeyResultTypeEnum, IGoalGeneralSetting, IKPI } from '@gauzy/contracts';
import { NbDialogService } from '@nebular/theme';
import { EditKpiComponent } from '../../../pages/goal-settings/edit-kpi/edit-kpi.component';
import { firstValueFrom } from 'rxjs';
import { GoalSettingsService } from '@gauzy/ui-core/core';

@Component({
	selector: 'ga-keyresult-type-select',
	templateUrl: './keyresult-type-select.component.html',
	styleUrls: ['./keyresult-type-select.component.sass'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class KeyresultTypeSelectComponent {
	@Input() parentFormGroup: UntypedFormGroup;
	@Input() settings: IGoalGeneralSetting;
	@Input() orgId: string;
	@Input() KPIs: Array<IKPI>;
	@Input() numberUnits: string[];
	/**
	 * The project the key result is on whatever its type, when the dialog is opened from that project's page: the
	 * Task type then offers that project's tasks without a project picker, and no type change clears it.
	 */
	@Input() lockedProjectId: string | null = null;

	keyResultTypeEnum = KeyResultTypeEnum;

	constructor(private readonly dialogService: NbDialogService, private goalSettingsService: GoalSettingsService) {}

	taskTypeValidators() {
		if (this.parentFormGroup.get('type').value === this.keyResultTypeEnum.TASK) {
			this.parentFormGroup.controls['projectId'].setValidators([Validators.required]);
			this.parentFormGroup.controls['taskId'].setValidators([Validators.required]);
		} else {
			this.parentFormGroup.controls['projectId'].clearValidators();
			this.parentFormGroup.patchValue({ projectId: this.lockedProjectId ?? undefined });
			this.parentFormGroup.controls['taskId'].clearValidators();
			this.parentFormGroup.patchValue({ taskId: undefined });
		}
		this.parentFormGroup.controls['projectId'].updateValueAndValidity();
		this.parentFormGroup.controls['taskId'].updateValueAndValidity();
	}

	async getKPI() {
		await this.goalSettingsService.getAllKPI({ organization: { id: this.orgId } }).then((kpi) => {
			const { items } = kpi;
			this.KPIs = items;
		});
	}

	async openEditKPI() {
		const dialog = this.dialogService.open(EditKpiComponent, {
			context: {
				type: 'add'
			}
		});
		const response = await firstValueFrom(dialog.onClose);
		if (!!response) {
			await this.getKPI();
		}
	}

	isTypeHidden(typeValue: string): boolean {
		return typeValue === this.keyResultTypeEnum.KPI
			? !this.settings?.krTypeKPI
			: typeValue === this.keyResultTypeEnum.TASK
			? !this.settings?.krTypeTask
			: false;
	}
}
