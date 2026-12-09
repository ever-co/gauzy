import {
	ChangeDetectionStrategy,
	ChangeDetectorRef,
	Component,
	inject,
	OnDestroy,
	OnInit,
	signal
} from '@angular/core';
import { UntypedFormArray, UntypedFormBuilder, UntypedFormGroup, Validators } from '@angular/forms';
import { NbDialogRef } from '@nebular/theme';
import { Subject, takeUntil } from 'rxjs';
import {
	GoalLevelEnum,
	GoalTemplateCategoriesEnum,
	ID,
	IGoalKPITemplate,
	IGoalTemplate,
	IKeyResultTemplate,
	IOrganization,
	KeyResultDeadlineEnum,
	KeyResultNumberUnitsEnum,
	KeyResultTypeEnum
} from '@gauzy/contracts';
import { GoalTemplatesService, Store, ToastrService } from '@gauzy/ui-core/core';
import { dismissOnEscape } from '../dialog-escape';
import { defaultUnit, finishedUnitValidator, wholeNumberValidators } from '../goal-template-units';
import { buildKeyResultTemplate, hasValues, inCreationOrder } from '../goal-template-key-results';

@Component({
	selector: 'ga-edit-goal-template',
	templateUrl: './edit-goal-template.component.html',
	// The KPI dialog's frame and controls, and the key result rows on top of them.
	styleUrls: ['../edit-kpi/edit-kpi.component.scss', './edit-goal-template.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	standalone: false
})
export class EditGoalTemplateComponent implements OnInit, OnDestroy {
	/** The goal template being edited, with its key results; a new one is added when there is none. */
	goalTemplate: IGoalTemplate;

	form: UntypedFormGroup;
	readonly saving = signal(false);
	readonly kpiTemplates = signal<IGoalKPITemplate[]>([]);
	numberUnits: string[] = Object.values(KeyResultNumberUnitsEnum);
	readonly goalLevelEnum = GoalLevelEnum;
	readonly categoryEnum = GoalTemplateCategoriesEnum;

	private organization: IOrganization;
	/** The template on the server: the edited one, or the new one once it has been created. */
	private templateId: ID;
	/** Key results of the server's template taken off the form, deleted on save. */
	private removedKeyResultIds: ID[] = [];
	/** Whether anything reached the server, so the list is read again even when a later step failed. */
	private changed = false;
	private readonly destroy$ = new Subject<void>();

	private readonly fb = inject(UntypedFormBuilder);
	private readonly dialogRef = inject<NbDialogRef<EditGoalTemplateComponent>>(NbDialogRef);
	private readonly goalTemplatesService = inject(GoalTemplatesService);
	private readonly store = inject(Store);
	private readonly toastrService = inject(ToastrService);
	private readonly cdr = inject(ChangeDetectorRef);

	constructor() {
		dismissOnEscape(() => this.close());
	}

	get keyResults(): UntypedFormArray {
		return this.form.controls['keyResults'] as UntypedFormArray;
	}

	get keyResultRows(): UntypedFormGroup[] {
		return this.keyResults.controls as UntypedFormGroup[];
	}

	async ngOnInit(): Promise<void> {
		this.organization = this.store.selectedOrganization;
		this.templateId = this.goalTemplate?.id;

		const { name, level, category } = this.goalTemplate ?? ({} as IGoalTemplate);
		this.form = this.fb.group({
			name: [name ?? '', Validators.required],
			level: [level ?? GoalLevelEnum.ORGANIZATION, Validators.required],
			category: [category ?? null, Validators.required],
			keyResults: this.fb.array(
				inCreationOrder(this.goalTemplate?.keyResults).map((keyResult) => this.keyResultRow(keyResult))
			)
		});

		// The template reads the form, which a select changes from its overlay, outside of this view.
		this.form.valueChanges.pipe(takeUntil(this.destroy$)).subscribe(() => this.cdr.markForCheck());

		await this.loadKpiTemplates();
	}

	/** The types a key result can have: a task belongs to an objective, so only a template that has one keeps it. */
	typesOf(row: UntypedFormGroup): { key: string; value: string }[] {
		return Object.entries(KeyResultTypeEnum)
			.filter(([, value]) => value !== KeyResultTypeEnum.TASK || row.value.type === KeyResultTypeEnum.TASK)
			.map(([key, value]) => ({ key, value }));
	}

	hasUnit(row: UntypedFormGroup): boolean {
		return row.value.type === KeyResultTypeEnum.NUMERICAL || row.value.type === KeyResultTypeEnum.CURRENCY;
	}

	isKpi(row: UntypedFormGroup): boolean {
		return row.value.type === KeyResultTypeEnum.KPI;
	}

	/** A key result is either done or not, or goes from one value to another. */
	hasValues(row: UntypedFormGroup): boolean {
		return hasValues(row.value.type);
	}

	addKeyResult(): void {
		if (this.saving()) {
			return;
		}
		const row = this.keyResultRow();
		row.markAsDirty();
		this.keyResults.push(row);
	}

	removeKeyResult(index: number): void {
		// A save goes through the rows, and one being created has no id to be deleted by yet.
		if (this.saving()) {
			return;
		}
		const { id } = this.keyResultRows[index].value;
		if (id) {
			this.removedKeyResultIds.push(id);
		}
		this.keyResults.removeAt(index);
	}

	/** A KPI key result starts with the values of the KPI it measures. */
	onKpiSelected(row: UntypedFormGroup, kpiId: ID): void {
		const kpi = this.kpiTemplates().find(({ id }) => id === kpiId);
		if (kpi) {
			row.patchValue({ initialValue: kpi.currentValue ?? 0, targetValue: kpi.targetValue ?? 1 });
		}
	}

	/**
	 * Saves the template, then each key result that changed, then deletes the ones taken off.
	 *
	 * Each is a request of its own, so one can fail after others were saved. What was saved is marked as it goes, the
	 * dialog stays open, and saving again sends only what is left.
	 */
	async save(): Promise<void> {
		if (this.form.invalid || this.saving()) {
			return;
		}
		this.saving.set(true);
		try {
			const { id: organizationId, tenantId } = this.organization;
			const scope = { organizationId, tenantId };
			const { name, level, category } = this.form.value;

			if (this.templateId) {
				await this.goalTemplatesService.updateGoalTemplate(this.templateId, { name, level, category });
			} else {
				const created = await this.goalTemplatesService.createGoalTemplate({ name, level, category, ...scope });
				this.templateId = created.id;
			}
			this.changed = true;

			do {
				for (const row of this.keyResultRows) {
					await this.saveKeyResult(row, scope);
				}
			} while (this.keyResultRows.some(({ dirty }) => dirty));
			while (this.removedKeyResultIds.length > 0) {
				await this.goalTemplatesService.deleteKeyResultTemplate(this.removedKeyResultIds[0]);
				this.removedKeyResultIds.shift();
			}

			this.toastrService.success(
				this.goalTemplate ? 'TOASTR.MESSAGE.GOAL_TEMPLATE_UPDATED' : 'TOASTR.MESSAGE.GOAL_TEMPLATE_CREATED',
				{ name }
			);
			this.dialogRef.close(this.changed);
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
		this.dialogRef.close(this.changed);
	}

	ngOnDestroy(): void {
		this.destroy$.next();
		this.destroy$.complete();
	}

	private async saveKeyResult(
		row: UntypedFormGroup,
		scope: Pick<IKeyResultTemplate, 'organizationId' | 'tenantId'>
	): Promise<void> {
		const { id } = row.value;
		const keyResult = buildKeyResultTemplate(row.value);

		if (!id) {
			const created = await this.goalTemplatesService.createKeyResultTemplate({
				...keyResult,
				...scope,
				goalId: this.templateId
			});
			row.controls['id'].setValue(created.id);
		} else if (row.dirty) {
			await this.goalTemplatesService.updateKeyResultTemplate(id, keyResult);
		}
		// One changed while its request was pending still has that change to send.
		if (JSON.stringify(buildKeyResultTemplate(row.value)) === JSON.stringify(keyResult)) {
			row.markAsPristine();
		}
	}

	private async loadKpiTemplates(): Promise<void> {
		try {
			const { id: organizationId, tenantId } = this.organization;
			const { items } = await this.goalTemplatesService.getAllGoalKpiTemplates({ organizationId, tenantId });
			this.kpiTemplates.set(items);
		} catch (error) {
			this.toastrService.danger(error);
		}
	}

	/** One key result of the form. */
	private keyResultRow(keyResult?: IKeyResultTemplate): UntypedFormGroup {
		const type = keyResult?.type ?? KeyResultTypeEnum.NUMERICAL;
		const currency = this.organization?.currency;
		const unit = keyResult?.unit || defaultUnit(type, currency);
		if (type === KeyResultTypeEnum.NUMERICAL && !this.numberUnits.includes(unit)) {
			this.numberUnits.push(unit);
		}

		const row = this.fb.group({
			id: [keyResult?.id ?? null],
			name: [keyResult?.name ?? '', Validators.required],
			type: [type, Validators.required],
			unit: [unit, finishedUnitValidator],
			initialValue: [keyResult?.initialValue ?? 0],
			targetValue: [keyResult?.targetValue ?? 1],
			// A template has no date of its own: one saved with a deadline keeps it, a new one has none.
			deadline: [keyResult?.deadline ?? KeyResultDeadlineEnum.NO_CUSTOM_DEADLINE],
			kpiId: [keyResult?.kpiId ?? keyResult?.kpi?.id ?? null]
		});
		this.requireFieldsOf(row, type);

		row.controls['type'].valueChanges.pipe(takeUntil(this.destroy$)).subscribe((value) => {
			row.controls['unit'].setValue(defaultUnit(value, currency));
			this.requireFieldsOf(row, value);
		});
		return row;
	}

	/** Validates the fields a type shows only: one out of sight cannot be corrected. */
	private requireFieldsOf(row: UntypedFormGroup, type: string): void {
		const { kpiId, initialValue, targetValue } = row.controls;
		kpiId.setValidators(type === KeyResultTypeEnum.KPI ? Validators.required : null);
		for (const value of [initialValue, targetValue]) {
			value.setValidators(hasValues(type) ? wholeNumberValidators : null);
		}
		for (const control of [kpiId, initialValue, targetValue]) {
			control.updateValueAndValidity();
		}
	}
}
