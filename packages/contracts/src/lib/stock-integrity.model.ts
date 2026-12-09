import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { DecimalString } from './money.model';
import { IStockValuationPreview } from './stock-valuation.model';

/**
 * Stock integrity: checks that quantities, layers and the ledger agree, the findings they record, and the corrections
 * proposed for them. A person applies a correction; applying it resolves the finding.
 */

/** The checks the valuation feature runs; lot and serial tracking contributes checks of its own codes. */
export enum StockIntegrityCheck {
	LEVEL_VS_LEDGER = 'LEVEL_VS_LEDGER',
	RUNNING_QUANTITY_CHAIN = 'RUNNING_QUANTITY_CHAIN',
	OPEN_LAYERS_VS_ON_HAND = 'OPEN_LAYERS_VS_ON_HAND',
	KEY_VALUE_VS_LAYERS = 'KEY_VALUE_VS_LAYERS',
	FIFO_ORDER = 'FIFO_ORDER',
	LIVE_LAYERS_OF_CANCELLED_DOCUMENTS = 'LIVE_LAYERS_OF_CANCELLED_DOCUMENTS',
	STOCK_VALUE_VS_LEDGER_BY_ACCOUNT = 'STOCK_VALUE_VS_LEDGER_BY_ACCOUNT',
	STOCK_VALUE_VS_LEDGER_BY_DOCUMENT = 'STOCK_VALUE_VS_LEDGER_BY_DOCUMENT'
}

export enum StockIntegritySeverity {
	INFO = 'INFO',
	WARNING = 'WARNING',
	ERROR = 'ERROR'
}

export enum StockIntegrityFindingStatus {
	OPEN = 'OPEN',
	/** A correction was applied, or a later pass no longer sees the disagreement. */
	RESOLVED = 'RESOLVED',
	/** A person accepted the difference as it is. */
	ACCEPTED = 'ACCEPTED'
}

/** Who resolved a finding. */
export enum StockIntegrityResolverType {
	USER = 'USER',
	/** A person applied a correction an agent proposed; the action is marked as an agent action. */
	AGENT = 'AGENT',
	/** A later pass no longer saw the disagreement. */
	INTEGRITY_PASS = 'INTEGRITY_PASS'
}

/** The corrections a finding can be given. */
export enum StockCorrectionKind {
	/** Reconcile a level with its ledger. */
	RECONCILE = 'RECONCILE',
	RECALCULATE = 'RECALCULATE',
	VALUE_RESET = 'VALUE_RESET',
	REPOST = 'REPOST'
}

/** A proposed correction with the movements, layers and postings applying it would write. */
export interface IStockCorrectionProposal {
	kind: StockCorrectionKind;
	summary: string;
	movementCount: number;
	layerCount: number;
	effects: IStockValuationPreview;
	/** The agent run that proposed it, when an agent did. */
	aiRunId?: ID | null;
}

export interface IStockIntegrityFinding extends IBasePerTenantAndOrganizationEntityModel {
	/** A `StockIntegrityCheck`, or the code of a check another feature contributes. */
	check: string;
	severity: StockIntegritySeverity;
	/** What the finding is about; one open finding per check and subject. */
	subjectKey: string;
	variantId?: ID | null;
	warehouseId?: ID | null;
	lotId?: ID | null;
	documentType?: string | null;
	documentId?: ID | null;
	expected?: DecimalString | null;
	actual?: DecimalString | null;
	difference?: DecimalString | null;
	firstSeenAt: Date | string;
	lastSeenAt: Date | string;
	status: StockIntegrityFindingStatus;
	/** The scheduled pass, or the on-demand operation, that last saw it. */
	jobExecutionId?: ID | null;
	operationId?: ID | null;
	proposal?: IStockCorrectionProposal | null;
	aiRunId?: ID | null;
	resolvedByType?: StockIntegrityResolverType | null;
	resolvedById?: ID | null;
}

/** An on-demand integrity run: every check over every key unless narrowed. */
export interface IStockIntegrityRunInput {
	checks?: string[];
	variantIds?: ID[];
	warehouseIds?: ID[];
}

/** What a finished pass found. */
export interface IStockIntegrityRunResult {
	keysChecked: number;
	findingsRaised: number;
	findingsResolved: number;
	/** Where the next incremental pass starts. */
	cursor?: string | null;
}
