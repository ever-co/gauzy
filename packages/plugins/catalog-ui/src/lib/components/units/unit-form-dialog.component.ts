import { ChangeDetectionStrategy, Component, inject, Input, OnInit } from '@angular/core';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import type { IUnit } from '@gauzy/contracts';
import { catalogChange } from '../../common/catalog-request';
import type { ICatalogScope, IUnitChange, IUnitFamily } from '../../models/catalog.model';
import { UnitApiService } from '../../services/unit-api.service';
import { CatalogInactiveDirective } from '../shared/catalog-inactive.directive';
import { CatalogRefusedComponent } from '../shared/catalog-refused.component';
import { isFactor, plainFactor, typedFactor, UNIT_DECIMAL_PLACES } from './unit-values';

function filledIn({ value }: AbstractControl): ValidationErrors | null {
	return typeof value === 'string' && value.trim() ? null : { required: true };
}

function factorIn({ value }: AbstractControl): ValidationErrors | null {
	return isFactor(String(value ?? '')) ? null : { factor: true };
}

/** What the dialog is opened with. */
export interface IUnitFormInput {
	scope: ICatalogScope;
	family: IUnitFamily;
	/** The unit the family is measured in: the factor of every other says how many of it one is. */
	reference: IUnit | null;
	/** The unit to change; none for a new one. */
	unit: IUnit | null;
}

/**
 * Makes a unit in a family, or changes one. The code is stated once, when the unit is made; the unit the family is
 * measured in has no factor to state, because it is always one.
 */
@Component({
	selector: 'ngx-unit-form-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		CatalogInactiveDirective,
		CatalogRefusedComponent,
		NbButtonModule,
		NbCardModule,
		NbInputModule,
		NbSelectModule,
		ReactiveFormsModule,
		TranslatePipe
	],
	templateUrl: './unit-form-dialog.component.html',
	styleUrl: './unit-form-dialog.component.scss'
})
export class UnitFormDialogComponent implements OnInit, IUnitFormInput {
	private readonly api = inject(UnitApiService);
	private readonly ref = inject(NbDialogRef) as NbDialogRef<UnitFormDialogComponent>;

	@Input() scope!: ICatalogScope;
	@Input() family!: IUnitFamily;
	@Input() reference: IUnit | null = null;
	@Input() unit: IUnit | null = null;

	protected readonly places = UNIT_DECIMAL_PLACES;
	protected readonly change = catalogChange();
	protected readonly form = inject(FormBuilder).nonNullable.group({
		code: ['', [filledIn, Validators.maxLength(32)]],
		name: ['', [filledIn, Validators.maxLength(64)]],
		symbol: ['', Validators.maxLength(16)],
		// The factor a unit came with is always valid: a big one is answered rounded up, out of the range, and it is not
		// sent while nobody changes it.
		factor: ['', (field: AbstractControl) => (this.isOwnFactor(field.value) ? null : factorIn(field))],
		decimalPlaces: [0]
	});

	ngOnInit(): void {
		const { unit } = this;
		if (!unit) return;
		this.form.reset({
			code: unit.code,
			name: unit.name,
			symbol: unit.symbol ?? '',
			factor: plainFactor(unit.factor),
			decimalPlaces: unit.decimalPlaces
		});
		this.form.controls.code.disable();
		if (unit.isReference) this.form.controls.factor.disable();
	}

	/** A unit in use gets another meaning, which holds for what is entered from then on: worth saying before it is saved. */
	protected changesMeaning(): boolean {
		const { factor } = this.form.controls;
		return !!this.unit && factor.valid && !this.isOwnFactor(factor.value);
	}

	protected hasProblem(control: 'code' | 'name' | 'factor'): boolean {
		const { invalid, touched } = this.form.controls[control];
		return invalid && touched;
	}

	protected save(): void {
		if (this.form.invalid) {
			this.form.markAllAsTouched();
			return;
		}
		const { code, name, symbol, factor, decimalPlaces } = this.form.getRawValue();
		const values: IUnitChange = {
			name: name.trim(),
			symbol: symbol.trim(),
			decimalPlaces,
			// The API answers a long factor rounded, so one that was not typed is not sent back.
			...(!this.unit || this.changesMeaning() ? { factor: typedFactor(factor) } : {})
		};
		const request = this.unit
			? this.api.update(this.unit.id as string, values)
			: this.api.create(this.scope, { ...values, categoryId: this.family.id, code: code.trim() });
		this.change.run(request, (saved) => this.ref.close(saved));
	}

	protected cancel(): void {
		this.ref.close();
	}

	/** Whether a typed factor is the one the unit has, however many zeros are written after it. */
	private isOwnFactor(typed: string | null): boolean {
		return !!this.unit && plainFactor(typedFactor(String(typed ?? ''))) === plainFactor(this.unit.factor);
	}
}
