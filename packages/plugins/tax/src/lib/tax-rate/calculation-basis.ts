import { TaxAmountType } from '../tax.types';

/** The bases a rate's two older columns can state. */
export type TaxRateFlagBasis = 'NET' | 'RUNNING_TOTAL' | 'PER_UNIT';

/**
 * The `calculationBasis` a rate's `amountType` and `isCompound` state: a fixed-amount rate is applied per unit, else
 * a compound one to the running total, else the rate is applied to the net. A rate that is both fixed and compound is
 * taken as per unit, the arithmetic its amount type declares. An absent flag reads as its column default (`PERCENT`,
 * not compound).
 *
 * This is the rule the `AddTaxEngineColumns` migration backfills with; its SQL states the same table, and the
 * migration spec pins the two together.
 *
 * @param amountType The rate's amount type.
 * @param isCompound Whether the rate compounds.
 * @returns The basis the two columns state.
 */
export function calculationBasisOf(amountType?: TaxAmountType | null, isCompound?: boolean | null): TaxRateFlagBasis {
	if (amountType === TaxAmountType.FIXED) {
		return 'PER_UNIT';
	}
	if (isCompound === true) {
		return 'RUNNING_TOTAL';
	}
	return 'NET';
}
