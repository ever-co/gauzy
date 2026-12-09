import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IStockValuationPreview } from './stock-valuation.model';

/**
 * Landed cost: charges (freight, duty, insurance, handling) spread over the receipt lines they belong to, lifting
 * the cost of those receipts. Units already sold carry their share to cost of goods sold.
 */

export enum LandedCostStatus {
	DRAFT = 'DRAFT',
	/** Allocated: its layers are written and the outflows that consumed them are corrected. */
	CONFIRMED = 'CONFIRMED',
	/** Its allocations and corrections are reversed. */
	CANCELLED = 'CANCELLED'
}

/** The stock lines a landed cost can lift. */
export enum LandedCostTargetType {
	GOODS_RECEIPT_LINE = 'GOODS_RECEIPT_LINE',
	RECEIPT_DOCUMENT_LINE = 'RECEIPT_DOCUMENT_LINE',
	SUBCONTRACT_RECEIPT_LINE = 'SUBCONTRACT_RECEIPT_LINE',
	TRANSFER_IN_LINE = 'TRANSFER_IN_LINE'
}

export enum LandedCostChargeKind {
	FREIGHT = 'FREIGHT',
	INSURANCE = 'INSURANCE',
	DUTY = 'DUTY',
	HANDLING = 'HANDLING',
	/** Handling labor of warehouse tasks, capitalized from tracked time. */
	LABOR = 'LABOR',
	OTHER = 'OTHER'
}

/** How a charge is spread over the targets; the rounding remainder goes to the largest share. */
export enum LandedCostAllocationBasis {
	QUANTITY = 'QUANTITY',
	VALUE = 'VALUE',
	WEIGHT = 'WEIGHT',
	VOLUME = 'VOLUME',
	/** Each target's `manualShare`. */
	MANUAL = 'MANUAL'
}

export interface ILandedCostDocument extends IBasePerTenantAndOrganizationEntityModel {
	number: string;
	status: LandedCostStatus;
	/** The business time its layers are dated at. */
	occurredAt: Date | string;
	currency: CurrencyCode;
	totalAmount: DecimalString;
	/** The stock document whose additional costs it carries, when it was created with one. */
	sourceDocumentType?: string | null;
	sourceDocumentId?: ID | null;
	confirmedAt?: Date | string | null;
	confirmedByUserId?: ID | null;
	note?: string | null;
	targets?: ILandedCostTarget[];
	charges?: ILandedCostCharge[];
}

export interface ILandedCostTarget extends IBasePerTenantAndOrganizationEntityModel {
	landedCostId: ID;
	targetType: LandedCostTargetType;
	targetLineId: ID;
	variantId: ID;
	quantity: DecimalString;
	value: DecimalString;
	weight?: DecimalString | null;
	volume?: DecimalString | null;
	manualShare?: DecimalString | null;
}

export interface ILandedCostCharge extends IBasePerTenantAndOrganizationEntityModel {
	landedCostId: ID;
	kind: LandedCostChargeKind;
	description?: string | null;
	amount: DecimalString;
	currency: CurrencyCode;
	/** The rate from the charge currency to the organization currency. */
	rate?: DecimalString | null;
	vendorId?: ID | null;
	/** A supplier bill line marked as landed cost; one bill line is used once. */
	billId?: ID | null;
	billLineId?: ID | null;
	/** The stock document additional cost it came from. */
	additionalCostId?: ID | null;
	basis: LandedCostAllocationBasis;
	/** False for a charge that is expensed only. */
	affectsValuation: boolean;
}

export interface ILandedCostAllocation extends IBasePerTenantAndOrganizationEntityModel {
	chargeId: ID;
	targetId: ID;
	amount: DecimalString;
	/** The landed cost layer it wrote; null while the document is a draft. */
	layerId?: ID | null;
}

export interface ILandedCostTargetInput {
	targetType: LandedCostTargetType;
	targetLineId: ID;
	manualShare?: DecimalString | null;
}

export interface ILandedCostChargeInput {
	kind: LandedCostChargeKind;
	description?: string | null;
	amount: DecimalString;
	currency: CurrencyCode;
	vendorId?: ID | null;
	billLineId?: ID | null;
	basis: LandedCostAllocationBasis;
	affectsValuation?: boolean;
}

/** A draft landed cost as a person writes it; the target quantities, values, weights and volumes are read. */
export interface ILandedCostCreateInput {
	occurredAt: Date | string;
	currency: CurrencyCode;
	note?: string | null;
	targets: ILandedCostTargetInput[];
	charges: ILandedCostChargeInput[];
}

/** A supplier bill line marked as landed cost that no landed cost uses yet. */
export interface ILandedCostAvailableCharge {
	billId: ID;
	billLineId: ID;
	vendorId?: ID | null;
	description?: string | null;
	amount: DecimalString;
	currency: CurrencyCode;
}

/** The allocation of a draft and its effect on stock value and on cost of goods sold. */
export interface ILandedCostPreview {
	allocations: Array<Pick<ILandedCostAllocation, 'chargeId' | 'targetId' | 'amount'>>;
	/** The share that stays in stock. */
	stockValue: DecimalString;
	/** The share of units already sold. */
	costOfGoodsSold: DecimalString;
	effects: IStockValuationPreview;
}
