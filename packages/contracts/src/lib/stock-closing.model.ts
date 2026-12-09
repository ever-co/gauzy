import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IStockValuationKeyIdentity } from './stock-valuation.model';

/**
 * Stock closing: a snapshot of every valuation key at a period end, which freezes the period. Closings chain without
 * gap or overlap; balance reports start from the latest one. A value reset sets a key's value to an expected value
 * at a date, and documents of that key dated before it are refused afterwards.
 */

export enum StockClosingStatus {
	/** The closing operation is snapshotting. */
	PENDING = 'PENDING',
	CLOSED = 'CLOSED',
	/** The last closing, reopened; it stays so until it is closed again. */
	REOPENED = 'REOPENED',
	FAILED = 'FAILED'
}

export enum StockValueResetStatus {
	DRAFT = 'DRAFT',
	/** Its count-out and count-in pair is written. */
	CONFIRMED = 'CONFIRMED',
	CANCELLED = 'CANCELLED'
}

export interface IStockClosing extends IBasePerTenantAndOrganizationEntityModel {
	periodFrom: Date | string;
	periodTo: Date | string;
	previousClosingId?: ID | null;
	status: StockClosingStatus;
	/** The core operation that snapshots; its start, end and error are read there. */
	operationId?: ID | null;
	keyCount?: number | null;
	totalValue?: DecimalString | null;
	/** Stock value less the ledger stock accounts at the period end. */
	ledgerDifference?: DecimalString | null;
}

/** An incoming layer still open at the period end. */
export interface IStockClosingOpenLayer {
	layerId: ID;
	remainingQuantity: DecimalString;
	remainingValue: DecimalString;
}

/** One key's snapshot at the period end. */
export interface IStockClosingBalance extends IBasePerTenantAndOrganizationEntityModel {
	closingId: ID;
	keyHash: string;
	variantId: ID;
	warehouseId?: ID | null;
	lotId?: ID | null;
	dimensionSetId?: ID | null;
	quantity: DecimalString;
	value: DecimalString;
	unitCost: DecimalString;
	openLayers: IStockClosingOpenLayer[];
}

/** Closing a period: the start is answered with the closing and its operation, the snapshot runs after. */
export interface IStockClosingCreateInput {
	periodTo: Date | string;
}

export interface IStockClosingStarted {
	closingId: ID;
	operationId: ID;
}

/** A difference between stock value and a ledger stock account, with the documents responsible. */
export interface IStockClosingLedgerDifference {
	accountId: ID;
	stockValue: DecimalString;
	ledgerValue: DecimalString;
	difference: DecimalString;
	currency: CurrencyCode;
	documents: Array<{ documentType: string; documentId: ID; difference: DecimalString }>;
}

/**
 * A dated reset of one valuation key. Two keys may share the variant, the location and the lot and differ by serial
 * unit or dimension set, so the reset names the key by its hash and carries its whole identity.
 */
export interface IStockValueReset extends IBasePerTenantAndOrganizationEntityModel, IStockValuationKeyIdentity {
	number: string;
	keyHash: string;
	effectiveAt: Date | string;
	currentValue: DecimalString;
	expectedValue: DecimalString;
	status: StockValueResetStatus;
	/** The integrity finding it was created from. */
	findingId?: ID | null;
}
