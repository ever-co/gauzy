import {
	IFixedAssetsApprovalsPort,
	IFixedAssetsDocumentsPort,
	IFixedAssetsFieldServicePort,
	IFixedAssetsInvoicingPort,
	IFixedAssetsLedgerPort,
	IFixedAssetsPorts,
	IFixedAssetsStockPort
} from './fixed-assets.ports';

/**
 * What answers a port that the installation left unbound: that nobody answers, in the words of each port. A no-op
 * writes nothing and refuses nothing, so an asset document is confirmed without postings, stock movements or approval,
 * and maintenance work becomes a task.
 */
const noAnswer = async (): Promise<null> => null;
const nothingFound = async (): Promise<never[]> => [];
const doNothing = async (): Promise<void> => undefined;

const ledger: IFixedAssetsLedgerPort = {
	isPosting: async () => false,
	check: nothingFound,
	preview: noAnswer,
	lockOn: noAnswer,
	books: nothingFound,
	accounts: nothingFound,
	raiseFinding: doNothing,
	resolveFinding: doNothing
};

const stock: IFixedAssetsStockPort = {
	recordMovement: noAnswer,
	readPositionBalance: noAnswer
};

const invoicing: IFixedAssetsInvoicingPort = {
	draftSaleInvoice: noAnswer,
	billLines: nothingFound
};

const documents: IFixedAssetsDocumentsPort = {
	register: () => undefined,
	track: noAnswer,
	confirm: noAnswer,
	cancel: noAnswer,
	preview: noAnswer,
	dependents: nothingFound,
	flow: noAnswer,
	allocate: noAnswer
};

const approvals: IFixedAssetsApprovalsPort = {
	requestApproval: noAnswer,
	status: noAnswer,
	withdraw: doNothing
};

const fieldService: IFixedAssetsFieldServicePort = {
	requestVisit: noAnswer
};

export const NO_OP_FIXED_ASSETS_PORTS: Readonly<IFixedAssetsPorts> = Object.freeze({
	ledger,
	stock,
	invoicing,
	documents,
	approvals,
	fieldService
});
