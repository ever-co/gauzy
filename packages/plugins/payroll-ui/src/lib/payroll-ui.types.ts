import {
	IPayrollItem,
	IPayrollItemCreateInput,
	PayrollFrequencyEnum,
	PayrollItemCategoryEnum,
	PayrollItemTypeEnum,
	PayrollRunStatusEnum
} from '@gauzy/contracts';

/** One row a picker offers. */
export interface PayrollChoice {
	value: string;
	label: string;
}

/** A person of the organization, as a line names them. */
export interface PayrollPerson extends PayrollChoice {
	/** The employee was deleted: the name still belongs on the lines that paid them, but no new line may. */
	isDeleted: boolean;
}

export const PAYROLL_RUN_STATUSES = Object.values(PayrollRunStatusEnum);
export const PAYROLL_FREQUENCIES = Object.values(PayrollFrequencyEnum);
export const PAYROLL_CATEGORIES = Object.values(PayrollItemCategoryEnum);

/** The kinds of a line that add to pay; every other kind takes from it. */
export const EARNING_TYPES: readonly PayrollItemTypeEnum[] = [
	PayrollItemTypeEnum.BASIC_SALARY,
	PayrollItemTypeEnum.ALLOWANCE,
	PayrollItemTypeEnum.BONUS,
	PayrollItemTypeEnum.COMMISSION,
	PayrollItemTypeEnum.OVERTIME,
	PayrollItemTypeEnum.OTHER_ADDITION
];
export const DEDUCTION_TYPES: readonly PayrollItemTypeEnum[] = Object.values(PayrollItemTypeEnum).filter(
	(type) => !EARNING_TYPES.includes(type)
);

/** The details of a pay run as its form holds them. The days are `YYYY-MM-DD`. */
export interface PayrollRunDetails {
	periodStart: string;
	periodEnd: string;
	payDate: string;
	frequency: PayrollFrequencyEnum;
	currency: string;
	notes: string;
}

/** The members of a line the user types, as the API reads them. */
export type PayrollLineInput = Partial<
	Pick<
		IPayrollItemCreateInput,
		'employeeId' | 'type' | 'category' | 'description' | 'amount' | 'quantity' | 'unitPrice' | 'taxable'
	>
>;

/** A line with the name of the person it pays. */
export interface PayrollLineRow {
	line: IPayrollItem;
	/** Null while the name is not known: the user may not read the employees. */
	name: string | null;
}
