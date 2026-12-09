import { AbstractControl, ValidationErrors, Validators } from '@angular/forms';
import { environment as ENV } from '@gauzy/ui-config';
import { KeyResultNumberUnitsEnum, KpiMetricEnum } from '@gauzy/contracts';

/** What the unit select holds while a new unit is being typed (`ga-goal-custom-unit-select`). */
const CREATE_NEW_UNIT = 'create-new';

/** The values of a template are whole numbers: their columns are integers. */
export const wholeNumberValidators = [Validators.required, Validators.pattern(/^-?[0-9]+$/)];

/** Refuses the unit select's "create new" entry, which is not a unit. */
export function finishedUnitValidator(control: AbstractControl): ValidationErrors | null {
	return control.value === CREATE_NEW_UNIT ? { unit: true } : null;
}

/**
 * The unit a metric (of a KPI) or type (of a key result) starts with. `Numerical` and `Currency` are the same
 * values in both.
 *
 * @param type The metric or type.
 * @param currency The organization's currency.
 * @returns The unit, or `null` for the ones measured without any.
 */
export function defaultUnit(type: string, currency?: string): string | null {
	switch (type) {
		case KpiMetricEnum.NUMERICAL:
			return KeyResultNumberUnitsEnum.ITEMS;
		case KpiMetricEnum.CURRENCY:
			return currency || ENV.DEFAULT_CURRENCY;
		case KpiMetricEnum.PERCENTAGE:
			return '%';
		default:
			return null;
	}
}
