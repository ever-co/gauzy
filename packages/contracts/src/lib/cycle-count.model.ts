import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { DecimalString } from './money.model';

/**
 * Counting with valuation: the purpose of a stock count, and cycle count plans that class items per location by
 * their twelve-month consumption value and generate blind counts on each class's frequency.
 */

/** Why a stock count is taken; a count without a purpose is an ordinary count, as today. */
export enum StockCountPurpose {
	COUNT = 'COUNT',
	/** Loads opening balances with unit cost against an opening balance account. */
	OPENING = 'OPENING'
}

/** The value class of an item at a location. */
export enum CycleCountClass {
	A = 'A',
	B = 'B',
	C = 'C'
}

/**
 * The cumulative share of consumption value, in percent, up to which items fall in class A, then B; the rest is C.
 * For example 80 and 95.
 */
export interface ICycleCountThresholds {
	A: number;
	B: number;
}

export interface ICycleCountPlan extends IBasePerTenantAndOrganizationEntityModel {
	warehouseId: ID;
	thresholds: ICycleCountThresholds;
	/** Days between two counts of an item, per class. */
	frequencyDays: Record<CycleCountClass, number>;
	/** The variance, in percent, above which a planned count needs a recount by another person, per class. */
	tolerance: Record<CycleCountClass, number>;
	blind: boolean;
	isActive: boolean;
	lastRunAt?: Date | string | null;
}

/** The class an item holds in a plan, and when it is next due. */
export interface ICycleCountClassAssignment extends IBasePerTenantAndOrganizationEntityModel {
	planId: ID;
	variantId: ID;
	class: CycleCountClass;
	consumptionValue: DecimalString;
	computedAt: Date | string;
	nextCountDue?: Date | string | null;
}

/** What one run of a plan generated: counts spread over the working days of its window. */
export interface ICycleCountPlanRunResult {
	planId: ID;
	countsCreated: number;
	from: Date | string;
	to: Date | string;
}
