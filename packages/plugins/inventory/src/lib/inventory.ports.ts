/**
 * The ports of the inventory package: what it asks of, or offers to, packages it does not know.
 *
 * Valuation, lot and serial tracking, purchasing, production planning and accounting are installed independently of
 * the stock ledger. The ledger therefore never imports one of them: it declares the question here, the installation
 * binds the answer in its composition module, and every consumer injects the token with `@Optional()`.
 *
 * **An unbound port changes nothing.** The write path accepts, refuses and writes exactly what it does without this
 * file. A bound provider owes the same to a tenant that has not switched its feature on: it answers as if it were not
 * bound, in the way each port below states.
 *
 * **A provider refuses by throwing.** The ledger does not wrap or translate the exception, so a provider throws the
 * error its caller should read. Inside `StockLevelService.applyMovement` the throw rolls back the whole movement.
 *
 * **A binding holds for one process.** The API and the worker build a container each, and both write movements: the
 * sweep that releases expired holds runs in the worker. A port of the write path is therefore bound in both, or the
 * movements of the other process pass it by. Work in the background has no request either, so a provider takes the
 * tenant and the organization from what it is asked about, never from the request.
 */
import { EntityManager } from 'typeorm';
import { DecimalString, ID, IStockValuationPreview } from '@gauzy/contracts';
import { IStockMovementInput } from './stock-level/stock-level.types';

/*
|--------------------------------------------------------------------------
| The write path: consulted by StockLevelService.applyMovement
|--------------------------------------------------------------------------
*/

/** A lot or a serial unit a movement carries, and how much of the movement it is. */
export interface IStockMovementLot {
	readonly lotId?: ID;
	readonly serialUnitId?: ID;
	/** Signed like the movement: positive in, negative out. */
	readonly quantity: DecimalString;
}

/**
 * One movement as the engine is about to write it.
 *
 * The quantities are the level's own as this attempt read them. When another writer changes the level first, the
 * attempt writes nothing and the ports are asked again with the new numbers.
 */
export interface IStockMovementContext {
	/** What the caller asked for. */
	readonly input: IStockMovementInput;
	/** The tenant the level belongs to; absent only for a level that names none. */
	readonly tenantId?: ID;
	readonly organizationId?: ID;
	readonly levelId: ID;
	/** The business time the ledger row will carry. */
	readonly occurredAt: Date;
	readonly quantityBefore: number;
	readonly quantityAfter: number;
	readonly reservedBefore: number;
	readonly reservedAfter: number;
	/** The level is not counted, so it may go below zero. */
	readonly isUnlimited: boolean;
	/** The backorder policy that applies to this movement: the caller's, else the level's. */
	readonly allowBackorder: boolean;
	/**
	 * The lots and serial units of the movement. The engine starts it empty; a hook that knows them adds them in
	 * `before`, and every later hook reads them, in `after` too.
	 */
	readonly lots: IStockMovementLot[];
}

/** One movement the engine has written, in the transaction that is still open. */
export interface IRecordedStockMovementContext extends IStockMovementContext {
	/** The ledger row. */
	readonly movementId: ID;
	/** The version the level holds after the movement. */
	readonly levelVersion: number;
}

/**
 * Work that belongs to a movement: a check before it is written, rows of another package beside it.
 *
 * Both methods run inside the movement's own transaction and receive its entity manager. Whatever a hook reads or
 * writes goes through that manager; a throw rolls back the level, the ledger row and everything the hooks wrote.
 *
 * Every movement written through `StockLevelService.applyMovement` reaches the hooks, also one that only holds or
 * releases units and one that moves none (`quantityDelta` is zero for both). A reconciliation does not: it corrects a
 * level to its ledger, or records the opening balance of stock that predates the ledger, and moves no units.
 */
export interface IStockMovementHook {
	/**
	 * Runs once the engine itself accepts the movement, before anything of it is written.
	 *
	 * It checks, and writes nothing: the engine calls it again when another writer overtook the level.
	 */
	before?(movement: IStockMovementContext, manager: EntityManager): Promise<void>;
	/** Runs exactly once, after the level, the ledger row and the product-level total are written. */
	after?(movement: IRecordedStockMovementContext, manager: EntityManager): Promise<void>;
}

/**
 * Token of the movement hooks: an array of {@link IStockMovementHook}.
 *
 * One binding holds every hook of the installation, because the container keeps one provider per token and because
 * their order matters. `before` and `after` both run in array order, so a hook that reads what another one records
 * (a valuation by lot reads the lots) comes after it.
 *
 * A hook must not depend on `StockLevelService`, directly or through another service: the engine depends on the hooks.
 */
export const STOCK_MOVEMENT_HOOKS = Symbol('STOCK_MOVEMENT_HOOKS');

/**
 * What a negative stock policy answers for one movement.
 *
 * - `DEFAULT`: the engine's own rule. A counted level never goes below zero, an unlimited one may.
 * - `ALLOW`: this movement may take the level below zero, or leave it there. The rules for holds stay as they are: units
 *   on hold may not exceed what is on hand, or, where backorders are allowed, not by more than the level's backorder
 *   limit. A level below zero has nothing on hand.
 */
export type StockNegativeVerdict = 'DEFAULT' | 'ALLOW';

/** Decides whether stock may go below zero, in place of the engine's fixed rule. */
export interface IStockNegativePolicy {
	/**
	 * Asked for a movement that takes units off the level, and for any movement that leaves it below zero, also a
	 * receipt that brings it closer to zero without reaching it.
	 *
	 * Throws to refuse a movement the engine itself would accept, for example a backdated one that would make a later
	 * balance negative. A tenant without the feature is answered `DEFAULT`.
	 */
	decide(movement: IStockMovementContext, manager: EntityManager): Promise<StockNegativeVerdict>;
}

/** Token of the {@link IStockNegativePolicy}. Unbound, a counted level never goes below zero. */
export const STOCK_NEGATIVE_POLICY = Symbol('STOCK_NEGATIVE_POLICY');

/** Keeps movements out of closed and frozen stock periods. */
export interface IStockPeriodGuard {
	/**
	 * Asked for a movement that changes the on-hand quantity, before any other rule. Throws when the business time of
	 * the movement lies in a period that no longer accepts it, and returns otherwise.
	 */
	assertOpen(movement: IStockMovementContext, manager: EntityManager): Promise<void>;
}

/** Token of the {@link IStockPeriodGuard}. Unbound, every business time is open. */
export const STOCK_PERIOD_GUARD = Symbol('STOCK_PERIOD_GUARD');

/*
|--------------------------------------------------------------------------
| Answers other packages give to stock features
|--------------------------------------------------------------------------
|
| Declared here so that a provider and the feature that asks can be written apart. The ledger asks none of them, and
| binding one has no effect before that feature is there.
*/

/** Whose stock a question is about. Stated, because background jobs ask without a request. */
export interface IStockPortScope {
	readonly tenantId: ID;
	readonly organizationId: ID;
}

/** Which costs a caller wants to know. */
export interface IStockUnitCostQuery extends IStockPortScope {
	readonly warehouseId: ID;
	readonly variantIds: readonly ID[];
	/** The business time of the cost; now when omitted. */
	readonly at?: Date;
}

/** Values stock for a preview or a count, and writes nothing. */
export interface IStockValuePreview {
	/**
	 * The unit cost of each variant at a location. A variant without a known cost is absent from the answer.
	 *
	 * @returns The costs, or undefined when the organization does not value its stock: the caller keeps its own figure.
	 */
	unitCosts(query: IStockUnitCostQuery, manager?: EntityManager): Promise<ReadonlyMap<ID, DecimalString> | undefined>;
	/**
	 * The effect the movements of a draft document would have on stock value and postings.
	 *
	 * @returns The effect, or undefined when the organization does not value its stock.
	 */
	preview(
		movements: readonly IStockMovementInput[],
		scope: IStockPortScope,
		manager?: EntityManager
	): Promise<IStockValuationPreview | undefined>;
}

/** Token of the {@link IStockValuePreview}. Unbound, previews show quantities only and a count keeps its own cost. */
export const STOCK_VALUE_PREVIEW = Symbol('STOCK_VALUE_PREVIEW');

/** What a caller needs lots or serial units for. */
export interface IStockLotPickQuery extends IStockPortScope {
	readonly warehouseId: ID;
	/** Only units of this bin. */
	readonly binId?: ID;
	readonly variantId: ID;
	readonly quantity: DecimalString;
	/** The document the units are for: what it already holds may be picked, what others hold may not. */
	readonly referenceType: string;
	readonly referenceId: ID;
	/** The customer who receives the units, when a minimum shelf life may apply. */
	readonly contactId?: ID;
}

/** One lot or serial unit to take, and where from. */
export interface IStockLotPick {
	readonly lotId?: ID;
	readonly serialUnitId?: ID;
	readonly binId?: ID;
	readonly quantity: DecimalString;
}

export interface IStockLotPickResult {
	/** In the order they are taken. */
	readonly picks: readonly IStockLotPick[];
	/** What no available lot covers; zero when the picks cover the whole quantity. */
	readonly missingQuantity: DecimalString;
}

/** Selects the lots and serial units an outgoing line takes. */
export interface IStockLotPicker {
	/** @returns The selection, or undefined when the variant is not tracked by lot or serial number. */
	pick(query: IStockLotPickQuery, manager?: EntityManager): Promise<IStockLotPickResult | undefined>;
}

/** Token of the {@link IStockLotPicker}. Unbound, lines name no lot. */
export const STOCK_LOT_PICKER = Symbol('STOCK_LOT_PICKER');

/** A scanned code that may name a lot or a serial unit. */
export interface IStockLotScanQuery extends IStockPortScope {
	/** The lot or serial number: the whole code, or that part of a composite one. */
	readonly code: string;
	/** The variant the rest of a composite code named; numbers are unique per item, not across items. */
	readonly variantId?: ID;
	readonly warehouseId?: ID;
}

/** A lot or serial unit a scanned code stands for. */
export interface IStockLotScanMatch {
	readonly variantId: ID;
	readonly lotId?: ID;
	readonly serialUnitId?: ID;
}

/** Finds the lots and serial units a scanned code stands for. */
export interface IStockLotScanResolver {
	/** @returns Every match, serial units first; empty when the code names none. The caller asks the user to choose. */
	resolve(query: IStockLotScanQuery): Promise<readonly IStockLotScanMatch[]>;
}

/** Token of the {@link IStockLotScanResolver}. Unbound, a code resolves to documents, places and items only. */
export const STOCK_LOT_SCAN_RESOLVER = Symbol('STOCK_LOT_SCAN_RESOLVER');

/** One line of a purchase request the reorder run raises. */
export interface IStockRequisitionLine {
	/** The reorder proposal the line comes from. */
	readonly proposalId: ID;
	readonly variantId: ID;
	/** The location the units are wanted at. */
	readonly warehouseId: ID;
	readonly quantity: DecimalString;
	readonly neededBy?: Date;
	/** With the kind `TRANSFER`: the location the units come from. */
	readonly sourceWarehouseId?: ID;
}

/** The request of one reorder run for one kind of replenishment. */
export interface IStockRequisitionRequest extends IStockPortScope {
	/** Identifies the run: the same key and kind never raise a second requisition. */
	readonly runKey: string;
	readonly kind: 'BUY' | 'TRANSFER' | 'ISSUE' | 'MAKE';
	readonly lines: readonly IStockRequisitionLine[];
}

export interface IStockRequisitionResult {
	readonly requisitionId: ID;
	readonly lines: readonly { readonly proposalId: ID; readonly requisitionLineId: ID }[];
}

/** Turns reorder proposals into a requisition. */
export interface IStockRequisitionWriter {
	/** @returns The requisition, or undefined when the organization does not use requisitions. */
	createRequisition(
		request: IStockRequisitionRequest,
		manager?: EntityManager
	): Promise<IStockRequisitionResult | undefined>;
}

/** Token of the {@link IStockRequisitionWriter}. Unbound, a proposal is recorded without a requisition. */
export const STOCK_REQUISITION_WRITER = Symbol('STOCK_REQUISITION_WRITER');

/** The value a stock line carries for one analytic dimension. */
export interface IStockDimensionValue {
	readonly dimensionId: ID;
	readonly valueId: ID;
}

/** A stock line whose dimensions are checked. */
export interface IStockDimensionLine extends IStockPortScope {
	readonly dimensionSetId?: ID;
	readonly documentType: string;
	readonly direction: 'IN' | 'OUT';
	readonly warehouseId: ID;
	readonly variantId: ID;
}

/** Turns the analytic dimension values of a stock line into the id of their set. */
export interface IStockDimensionSets {
	/** @returns The set that holds exactly these values, or undefined when there is none to hold. */
	resolve(
		values: readonly IStockDimensionValue[],
		scope: IStockPortScope,
		manager?: EntityManager
	): Promise<ID | undefined>;
	/** Throws when the organization's rules require, or do not allow, a value on the line. */
	validate(line: IStockDimensionLine, manager?: EntityManager): Promise<void>;
	/** @returns The label of each set that exists. */
	describe(dimensionSetIds: readonly ID[], scope: IStockPortScope): Promise<ReadonlyMap<ID, string>>;
}

/** Token of the {@link IStockDimensionSets}. Unbound, stock lines carry no dimensions. */
export const STOCK_DIMENSION_SETS = Symbol('STOCK_DIMENSION_SETS');

/** Which demand a caller wants to know in advance. */
export interface IStockDemandForecastQuery extends IStockPortScope {
	readonly variantId: ID;
	readonly warehouseId: ID;
	/** The first day, `YYYY-MM-DD`. */
	readonly from: string;
	/** How many days, the first one included. */
	readonly days: number;
}

/** The demand expected on one day. */
export interface IStockDemandForecastDay {
	/** `YYYY-MM-DD`. */
	readonly date: string;
	readonly quantity: DecimalString;
	/** How far the forecast was off in its test on past demand, as a standard deviation in units. */
	readonly error: DecimalString;
}

/** Forecasts the demand for an item at a location. */
export interface IStockDemandForecast {
	/** @returns One entry per day of the horizon, or undefined when the item has no forecast at that location. */
	forecast(query: IStockDemandForecastQuery): Promise<readonly IStockDemandForecastDay[] | undefined>;
}

/** Token of the {@link IStockDemandForecast}. Unbound, reorder levels are the fixed ones. */
export const STOCK_DEMAND_FORECAST = Symbol('STOCK_DEMAND_FORECAST');

/** An item at a location. */
export interface IStockItemLocation {
	readonly variantId: ID;
	readonly warehouseId: ID;
}

/** Says which items production planning replenishes, so the reorder run leaves them alone. */
export interface IStockReplenishmentPrecedence {
	/** @returns Those of the given items that planning replenishes; empty when it replenishes none. */
	plannedAmong(items: readonly IStockItemLocation[], scope: IStockPortScope): Promise<readonly IStockItemLocation[]>;
}

/** Token of the {@link IStockReplenishmentPrecedence}. Unbound, the reorder run covers every item with a rule. */
export const STOCK_REPLENISHMENT_PRECEDENCE = Symbol('STOCK_REPLENISHMENT_PRECEDENCE');

/*
|--------------------------------------------------------------------------
| What the inventory package offers to others
|--------------------------------------------------------------------------
|
| Declared for the document engine, which will bind it; other packages then inject it.
*/

/** A line a movement document of a purpose may hold, and the locations such a line names. */
export interface IStockPurposeLine {
	/** `LINE` for a plain line; the others for documents that turn inputs into outputs. */
	readonly role: 'LINE' | 'INPUT' | 'OUTPUT' | 'SECONDARY';
	/** The line takes units from a source location. */
	readonly takesFromSource: boolean;
	/** The line puts units into a target location. */
	readonly putsIntoTarget: boolean;
}

/** A kind of stock movement document, for example an issue to production. */
export interface IStockPurpose {
	/** Stored on every document of the purpose, so it never changes: upper case, at most 48 characters. */
	readonly code: string;
	/** The translation key of its name. */
	readonly nameKey: string;
	readonly lines: readonly IStockPurposeLine[];
	/** The record types a document of this purpose can be created from; empty when it needs none. */
	readonly sourceTypes: readonly string[];
}

/** The purposes stock movement documents may have; another package registers its own when its module starts. */
export interface IStockPurposeRegistry {
	/** Registering the same declaration again does nothing; throws when another declaration holds the code. */
	register(purpose: IStockPurpose): void;
	find(code: string): IStockPurpose | undefined;
	all(): readonly IStockPurpose[];
}

/** Token of the {@link IStockPurposeRegistry}. Unbound, no package can add a purpose. */
export const STOCK_PURPOSE_REGISTRY = Symbol('STOCK_PURPOSE_REGISTRY');
