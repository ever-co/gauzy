import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';
import { OperationStatus } from './operation.model';

/**
 * Stock valuation: the value and cost the stock valuation feature attaches to each movement of the stock ledger.
 *
 * Quantities are never stored here. The quantity of a valuation key is the stock level's (or, for a key with a
 * dimension set, its last closing quantity plus its later quantity-moving layers), so a figure below that reads as a
 * quantity is either the signed quantity of one layer or a quantity read from the levels when it is answered.
 * Values are exact decimals: unit costs keep six fractional digits, values the currency's minor unit.
 */

// ------------------------------------------------------------------ enums

/** How outflows of a valuation key are costed. */
export enum StockValuationMethod {
	/** An outflow consumes the oldest open incoming layers by business time. */
	FIFO = 'FIFO',
	/** Each inflow recomputes the key's unit cost; outflows use it. */
	MOVING_AVERAGE = 'MOVING_AVERAGE',
	/** Flows are valued at the dated standard cost; the difference to the actual cost is a price variance layer. */
	STANDARD = 'STANDARD',
	/** An outflow consumes the newest open incoming layers; offered only where the organization allows it. */
	LIFO = 'LIFO'
}

/** What a valuation key spans beside the item, before a lot or serial extends it. */
export enum StockValuationKeyScope {
	/** One key per item and stock location (the default). */
	LOCATION = 'LOCATION',
	/** One key per item across the organization's locations. */
	ORGANIZATION = 'ORGANIZATION'
}

/** The subject a valuation policy applies to; the most specific policy wins. */
export enum StockValuationPolicyScope {
	ORGANIZATION = 'ORGANIZATION',
	ITEM_GROUP = 'ITEM_GROUP',
	ITEM = 'ITEM',
	LOCATION = 'LOCATION'
}

/** Why a valuation layer exists. */
export enum StockValuationLayerKind {
	/** The layer of one stock movement for one valuation key. */
	MOVEMENT = 'MOVEMENT',
	/** A value correction appended to an earlier layer by a recalculation. */
	CORRECTION = 'CORRECTION',
	/** A charge share of a landed cost document. */
	LANDED_COST = 'LANDED_COST',
	/** A revaluation of stock on hand: a new standard cost, a dated method change or a value reset. */
	REVALUATION = 'REVALUATION',
	/** The difference between the actual incoming cost and the standard cost. */
	PRICE_VARIANCE = 'PRICE_VARIANCE',
	/** The rounding difference that keeps a key's value equal to the sum of its layers. */
	ROUNDING = 'ROUNDING',
	/** The opening value written when the feature is switched on, or by an opening count. */
	OPENING = 'OPENING'
}

/** Where the ledger posting of a layer stands. */
export enum StockValuationPostingState {
	/** Nothing to post: accounting or perpetual inventory is off. The layer is kept. */
	NOT_POSTED = 'NOT_POSTED',
	/** Waiting for the posting engine. */
	PENDING = 'PENDING',
	POSTED = 'POSTED',
	/** The posting failed; the document stays confirmed and shows the error with a repost action. */
	FAILED = 'FAILED',
	/** Held while a failed recalculation of its key is pending a retry. */
	HELD = 'HELD'
}

/** Where the unit cost of a layer came from. */
export enum StockCostOrigin {
	/** The line cost of the source document: a goods receipt or a receipt document. */
	SOURCE_DOCUMENT = 'SOURCE_DOCUMENT',
	/** The cost of the matching outflow of a transfer. */
	TRANSFER_OUTFLOW = 'TRANSFER_OUTFLOW',
	/** The cost of the original outflow a customer return reverses. */
	ORIGINAL_OUTFLOW = 'ORIGINAL_OUTFLOW',
	/** The cost production gave for its output. */
	PRODUCTION = 'PRODUCTION',
	/** The key's current cost. */
	KEY_COST = 'KEY_COST',
	/** A cost a person stated: a count, an adjustment or an opening. */
	STATED = 'STATED',
	/** The standard cost effective at the layer's business time. */
	STANDARD = 'STANDARD',
	/** The incoming layers an outflow consumed, in method order. */
	CONSUMED_LAYERS = 'CONSUMED_LAYERS',
	/** The key's last known cost, for an outflow that took the key below zero. */
	LAST_KNOWN_COST = 'LAST_KNOWN_COST'
}

/** What made a recalculation or a correction append a layer. */
export enum StockCorrectionCause {
	BACKDATED_MOVEMENT = 'BACKDATED_MOVEMENT',
	CANCELLED_INFLOW = 'CANCELLED_INFLOW',
	NEGATIVE_SETTLED = 'NEGATIVE_SETTLED',
	LANDED_COST = 'LANDED_COST',
	LANDED_COST_CANCELLED = 'LANDED_COST_CANCELLED',
	BILL_PRICE_DIFFERENCE = 'BILL_PRICE_DIFFERENCE',
	STANDARD_COST_CHANGE = 'STANDARD_COST_CHANGE',
	METHOD_CHANGE = 'METHOD_CHANGE',
	VALUE_RESET = 'VALUE_RESET',
	INTEGRITY_CORRECTION = 'INTEGRITY_CORRECTION'
}

/** The cost an opening layer takes when the feature is switched on for an organization holding stock. */
export enum StockOpeningCostSource {
	/** The variant's cost price (`product_variant_price.unitCost`). */
	VARIANT_COST_PRICE = 'VARIANT_COST_PRICE',
	/** The pricing cost figure of the variant. */
	PRICING_COST = 'PRICING_COST',
	/** The unit cost of the variant's last goods receipt line. */
	LAST_RECEIPT = 'LAST_RECEIPT',
	/** Zero; each key is listed for counting. */
	ZERO = 'ZERO'
}

/** The account roles valuation postings name; each resolves to an account through the posting rules. */
export enum StockValuationAccountRole {
	STOCK = 'STOCK',
	STOCK_IN_TRANSIT = 'STOCK_IN_TRANSIT',
	RECEIVED_NOT_BILLED = 'RECEIVED_NOT_BILLED',
	COST_OF_GOODS_SOLD = 'COST_OF_GOODS_SOLD',
	STOCK_ADJUSTMENT = 'STOCK_ADJUSTMENT',
	EXPENSES_INCLUDED_IN_VALUATION = 'EXPENSES_INCLUDED_IN_VALUATION',
	PURCHASE_PRICE_VARIANCE = 'PURCHASE_PRICE_VARIANCE',
	ROUNDING = 'ROUNDING',
	OPENING_BALANCE = 'OPENING_BALANCE',
	ISSUE_EXPENSE = 'ISSUE_EXPENSE'
}

/**
 * The core operation types the stock valuation feature runs. A recalculation takes the key hash as its aggregate, so
 * the runtime's one live operation per aggregate is the lock of one key.
 */
export enum StockValuationOperationType {
	STOCK_VALUATION_RECALCULATE = 'STOCK_VALUATION_RECALCULATE',
	STOCK_CLOSING = 'STOCK_CLOSING',
	STOCK_INTEGRITY_RUN = 'STOCK_INTEGRITY_RUN'
}

// ------------------------------------------------------------------ keys and policies

/** What identifies a valuation key; every member but the variant is null where the key does not span it. */
export interface IStockValuationKeyIdentity {
	variantId: ID;
	/** Null on a key of organization scope. */
	warehouseId?: ID | null;
	lotId?: ID | null;
	serialUnitId?: ID | null;
	/** The analytic dimension set the key's balance is kept for. */
	dimensionSetId?: ID | null;
}

/** A valuation key with its value and cost; its quantity is the stock level's. */
export interface IStockValuationKey extends IBasePerTenantAndOrganizationEntityModel, IStockValuationKeyIdentity {
	/** A hash of the organization and the identity, unique per organization. */
	keyHash: string;
	value: DecimalString;
	unitCost: DecimalString;
	/** The business time and sequence of the latest layer. */
	lastOccurredAt?: Date | string | null;
	lastSequence?: string | null;
	/** The earliest business time a pending recalculation replays from; a second request lowers it. */
	recalculateFrom?: Date | string | null;
	version: number;
}

/** The valuation rule of an organization, an item group, an item or a location; null members inherit. */
export interface IStockValuationPolicy extends IBasePerTenantAndOrganizationEntityModel {
	scope: StockValuationPolicyScope;
	variantId?: ID | null;
	itemGroupId?: ID | null;
	warehouseId?: ID | null;
	method?: StockValuationMethod | null;
	keyScope?: StockValuationKeyScope | null;
	allowNegative?: boolean | null;
	/** With lot tracking: whether the item's lots may go below zero. */
	allowNegativeLots?: boolean | null;
}

/** The policy an item resolves to at a location, with the subject each member came from. */
export interface IStockEffectiveValuationPolicy {
	method: StockValuationMethod;
	keyScope: StockValuationKeyScope;
	allowNegative: boolean;
	allowNegativeLots: boolean;
	/** The scope whose policy set the method. */
	methodFrom: StockValuationPolicyScope;
}

/** A dated standard unit cost of an item; the effective one becomes the variant's cost price. */
export interface IStockStandardCost extends IBasePerTenantAndOrganizationEntityModel {
	variantId: ID;
	unitCost: DecimalString;
	currency: CurrencyCode;
	effectiveFrom: Date | string;
	/** When the daily apply revalued stock and wrote the variant's cost price; null until then. */
	appliedAt?: Date | string | null;
}

// ------------------------------------------------------------------ layers

/** One incoming layer an outflow consumed. */
export interface IStockLayerConsumption extends IBasePerTenantAndOrganizationEntityModel {
	outLayerId: ID;
	inLayerId: ID;
	quantity: DecimalString;
	unitCost: DecimalString;
	value: DecimalString;
}

/** What is left of an incoming layer: its quantity and value less its consumptions. */
export interface IStockLayerRemaining extends IBasePerTenantAndOrganizationEntityModel {
	inLayerId: ID;
	keyHash: string;
	occurredAt: Date | string;
	sequence: string;
	remainingQuantity: DecimalString;
	remainingValue: DecimalString;
	version: number;
}

/** An incoming layer as an outflow's explanation names it. */
export interface IStockLayerConsumptionExplanation {
	inLayerId: ID;
	documentType?: string | null;
	documentId?: ID | null;
	occurredAt: Date | string;
	quantity: DecimalString;
	unitCost: DecimalString;
	value: DecimalString;
}

/** The share of one landed cost charge a layer carries. */
export interface IStockLandedCostShareExplanation {
	landedCostId: ID;
	chargeId: ID;
	/** The charge kind, as the landed cost model names it. */
	kind: string;
	amount: DecimalString;
}

/** Why a correction layer was appended, and to which layer. */
export interface IStockCorrectionExplanation {
	cause: StockCorrectionCause;
	correctsLayerId?: ID | null;
	operationId?: ID | null;
	/** The business time of the outflow when the correction was dated at the first open date instead. */
	carriedForwardFrom?: Date | string | null;
}

/** "Why this cost": everything a layer's cost was made of. */
export interface IStockLayerExplanation {
	method: StockValuationMethod;
	costOrigin: StockCostOrigin;
	consumed?: IStockLayerConsumptionExplanation[];
	landedCostShares?: IStockLandedCostShareExplanation[];
	correction?: IStockCorrectionExplanation;
	/** The standard unit cost a price variance layer was measured against. */
	standardUnitCost?: DecimalString;
}

/** The value of one movement (or of a correction of it) for one valuation key. Append-only. */
export interface IStockValuationLayer extends IBasePerTenantAndOrganizationEntityModel, IStockValuationKeyIdentity {
	kind: StockValuationLayerKind;
	/** The stock movement; null on a layer that moves no quantity. */
	movementId?: ID | null;
	keyHash: string;
	/** `<movementId>:<keyHash>` on a movement layer, so a replayed movement writes none twice; null otherwise. */
	movementKey?: string | null;
	occurredAt: Date | string;
	/** The order of layers of one key at one business time; a 64-bit integer, carried as text. */
	sequence: string;
	/** Signed: positive in, negative out, zero on a layer that changes value only. */
	quantity: DecimalString;
	unitCost: DecimalString;
	value: DecimalString;
	currency: CurrencyCode;
	keyValueAfter: DecimalString;
	keyUnitCostAfter: DecimalString;
	documentType?: string | null;
	documentId?: ID | null;
	documentLineId?: ID | null;
	correctsLayerId?: ID | null;
	operationId?: ID | null;
	landedCostId?: ID | null;
	/** Dated at the first open date because its outflow lies in a closed period. */
	carriedForward: boolean;
	postingState: StockValuationPostingState;
	explanation?: IStockLayerExplanation | null;
}

// ------------------------------------------------------------------ reads

/** The value of a key as of a date, with the quantity read from the stock levels. */
export interface IStockValuationKeyValue extends IStockValuationKeyIdentity {
	keyHash: string;
	at: Date | string;
	quantity: DecimalString;
	value: DecimalString;
	unitCost: DecimalString;
	currency: CurrencyCode;
}

/** A stock lookup by item code or scanned barcode, at a location and a date. */
export interface IStockLookupQuery {
	code: string;
	warehouseId?: ID | null;
	/** Now when omitted. */
	at?: Date | string | null;
}

/** The answer to a stock lookup; value and cost are present only for holders of the valuation view permission. */
export interface IStockLookupResult {
	variantId: ID;
	warehouseId?: ID | null;
	at: Date | string;
	quantity: DecimalString;
	reserved: DecimalString;
	projected: DecimalString;
	value?: DecimalString;
	unitCost?: DecimalString;
	currency?: CurrencyCode;
}

// ------------------------------------------------------------------ previews

/** A later outflow whose cost a backdated document or a cancellation changes. */
export interface IStockValuationChangedOutflow {
	layerId: ID;
	keyHash: string;
	documentType?: string | null;
	documentId?: ID | null;
	occurredAt: Date | string;
	quantity: DecimalString;
	valueBefore: DecimalString;
	valueAfter: DecimalString;
	difference: DecimalString;
}

/** A journal line a change would add, before anything is written. */
export interface IStockValuationPostingPreview {
	/** The posting rule, for example `stock.issue`. */
	rule: string;
	accountRole: StockValuationAccountRole;
	debit: DecimalString;
	credit: DecimalString;
	currency: CurrencyCode;
}

/** The effects a draft, a backdated document or a cancellation would have; previewing writes nothing. */
export interface IStockValuationPreview {
	changedOutflows: IStockValuationChangedOutflow[];
	totalChange: DecimalString;
	currency: CurrencyCode;
	postings: IStockValuationPostingPreview[];
}

// ------------------------------------------------------------------ actions

/** Switching valuation on for an organization holding stock: one opening layer per key at `effectiveAt`. */
export interface IStockValuationEnableInput {
	effectiveAt: Date | string;
	costSource: StockOpeningCostSource;
	/** Answers the result without writing anything. */
	preview?: boolean;
}

export interface IStockValuationEnableResult {
	keyCount: number;
	totalValue: DecimalString;
	currency: CurrencyCode;
	/** The keys the chosen source had no cost for: valued at zero and listed for counting. */
	keysWithoutCost: IStockValuationKeyIdentity[];
}

/** A dated change of an item's method, which revalues its stock into one opening layer under the new method. */
export interface IStockValuationMethodChangeInput {
	variantId: ID;
	method: StockValuationMethod;
	effectiveAt: Date | string;
	preview?: boolean;
}

/** What starts a recalculation of one key; requests for the same key merge from the earlier date. */
export interface IStockValuationRecalculateInput {
	keyHash: string;
	from: Date | string;
}

/** What a finished recalculation appended. */
export interface IStockValuationRecalculateResult {
	correctionLayerCount: number;
	valueChanged: DecimalString;
	currency: CurrencyCode;
}

/** A recalculation as the valuation screens list it: a view over its core operation. */
export interface IStockValuationRecalculation extends IStockValuationKeyIdentity {
	operationId: ID;
	keyHash: string;
	from: Date | string;
	status: OperationStatus;
	attemptCount: number;
	maxAttempts: number;
	lastError?: string | null;
	result?: IStockValuationRecalculateResult | null;
}
