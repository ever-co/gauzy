import { Inject, Injectable, Optional } from '@nestjs/common';
import {
	FIXED_ASSETS_APPROVALS,
	FIXED_ASSETS_DOCUMENTS,
	FIXED_ASSETS_FIELD_SERVICE,
	FIXED_ASSETS_INVOICING,
	FIXED_ASSETS_LEDGER,
	FIXED_ASSETS_STOCK,
	FixedAssetsPortName,
	IFixedAssetsApprovalsPort,
	IFixedAssetsDocumentsPort,
	IFixedAssetsFieldServicePort,
	IFixedAssetsInvoicingPort,
	IFixedAssetsLedgerPort,
	IFixedAssetsPorts,
	IFixedAssetsStockPort
} from './fixed-assets.ports';
import { NO_OP_FIXED_ASSETS_PORTS } from './no-op-ports';

/**
 * The other features as the plugin's services reach them: each port as the installation bound it, or its no-op.
 *
 * The no-ops are not providers under the tokens. A provider of the plugin's own module is found before the global
 * module that binds the ports, so a default registered there would hide every binding.
 */
@Injectable()
export class FixedAssetsPorts implements IFixedAssetsPorts {
	readonly ledger: IFixedAssetsLedgerPort;
	readonly stock: IFixedAssetsStockPort;
	readonly invoicing: IFixedAssetsInvoicingPort;
	readonly documents: IFixedAssetsDocumentsPort;
	readonly approvals: IFixedAssetsApprovalsPort;
	readonly fieldService: IFixedAssetsFieldServicePort;

	constructor(
		@Optional() @Inject(FIXED_ASSETS_LEDGER) ledger?: IFixedAssetsLedgerPort,
		@Optional() @Inject(FIXED_ASSETS_STOCK) stock?: IFixedAssetsStockPort,
		@Optional() @Inject(FIXED_ASSETS_INVOICING) invoicing?: IFixedAssetsInvoicingPort,
		@Optional() @Inject(FIXED_ASSETS_DOCUMENTS) documents?: IFixedAssetsDocumentsPort,
		@Optional() @Inject(FIXED_ASSETS_APPROVALS) approvals?: IFixedAssetsApprovalsPort,
		@Optional() @Inject(FIXED_ASSETS_FIELD_SERVICE) fieldService?: IFixedAssetsFieldServicePort
	) {
		this.ledger = ledger ?? NO_OP_FIXED_ASSETS_PORTS.ledger;
		this.stock = stock ?? NO_OP_FIXED_ASSETS_PORTS.stock;
		this.invoicing = invoicing ?? NO_OP_FIXED_ASSETS_PORTS.invoicing;
		this.documents = documents ?? NO_OP_FIXED_ASSETS_PORTS.documents;
		this.approvals = approvals ?? NO_OP_FIXED_ASSETS_PORTS.approvals;
		this.fieldService = fieldService ?? NO_OP_FIXED_ASSETS_PORTS.fieldService;
	}

	/**
	 * Whether the installation joined a port to a service. Pages hide what depends on one that is not.
	 *
	 * @param name The port.
	 * @returns False when its no-op answers.
	 */
	isBound(name: FixedAssetsPortName): boolean {
		return this[name] !== NO_OP_FIXED_ASSETS_PORTS[name];
	}
}
