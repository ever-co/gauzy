import { Injectable } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import { DecimalString, ID, PermissionsEnum } from '@gauzy/contracts';
import { Invoice, InvoiceItem, RequestContext } from '@gauzy/core';
import {
	IPurchaseOrderFlow,
	IPurchaseOrderFlowBill,
	IPurchaseOrderFlowLine,
	IPurchaseOrderFlowReceipt,
	PurchaseOrderStatus
} from '../purchasing.types';
import { normalizeQuantity, openLineQuantity } from '../purchasing.quantity';
import { GoodsReceiptLine } from '../goods-receipt-line/goods-receipt-line.entity';
import { GoodsReceipt } from '../goods-receipt/goods-receipt.entity';
import { PurchaseOrderLine } from '../purchase-order-line/purchase-order-line.entity';
import { PurchaseOrderLineService } from '../purchase-order-line/purchase-order-line.service';
import { PurchaseOrder } from './purchase-order.entity';
import { PurchaseOrderService } from './purchase-order.service';

/** The statuses that end an order: what has not arrived by then is abandoned rather than awaited. */
const TERMINAL_STATUSES: PurchaseOrderStatus[] = [PurchaseOrderStatus.CANCELED, PurchaseOrderStatus.CLOSED];

/** The tenant and organization the documents downstream of an order are read in: the order's own. */
type IFlowScope = Pick<PurchaseOrder, 'tenantId' | 'organizationId'>;

/**
 * The document flow of a purchase order: the order, its lines and the documents downstream of them.
 *
 * The downstream documents are found through their lines, which is where the platform records the link: a receipt
 * line names the order line it received against, and a bill line names the order line it bills
 * (`invoice_item.purchaseOrderLineId`). Reading the lines rather than the receipt's own order column is what finds a
 * consolidated receipt, which names no order at all. Every read is scoped to the order's tenant and organization, so
 * a document of another organization is never listed even when one of its lines names an id of this order.
 *
 * A bill is an invoice, and reading an invoice is its own grant: a caller without `INVOICES_VIEW` is told how many bills
 * there are and nothing about them. An estimate is a quote rather than a bill, so one is never listed.
 *
 * Nothing is written.
 */
@Injectable()
export class PurchaseOrderFlowService {
	constructor(
		private readonly purchaseOrderService: PurchaseOrderService,
		private readonly lineService: PurchaseOrderLineService
	) {}

	/**
	 * Reads the document flow of a purchase order.
	 *
	 * @param id The order.
	 * @returns The order, its lines, its receipts and its bills.
	 * @throws NotFoundException when the order is not the caller's.
	 */
	public async flow(id: ID): Promise<IPurchaseOrderFlow> {
		const purchaseOrder = await this.purchaseOrderService.findOneScoped(id);
		const lines = await this.lineService.findForOrder(id);
		const lineIds = lines.map((line) => line.id);
		const scope: IFlowScope = { tenantId: purchaseOrder.tenantId, organizationId: purchaseOrder.organizationId };
		const receipts = await this.readReceipts(lineIds, scope);
		const bills = await this.readBills(lineIds, scope);

		if (RequestContext.hasPermission(PermissionsEnum.INVOICES_VIEW)) {
			return this.flowOf(purchaseOrder, lines, receipts, bills, 0);
		}

		return this.flowOf(purchaseOrder, lines, receipts, [], bills.length);
	}

	/**
	 * @param purchaseOrder The order.
	 * @param lines Its lines.
	 * @param receipts The receipts that received against them.
	 * @param bills The bills the caller may read.
	 * @param hiddenBillCount The bills the caller may not read.
	 * @returns The flow.
	 */
	private flowOf(
		purchaseOrder: PurchaseOrder,
		lines: PurchaseOrderLine[],
		receipts: IPurchaseOrderFlowReceipt[],
		bills: IPurchaseOrderFlowBill[],
		hiddenBillCount: number
	): IPurchaseOrderFlow {
		return {
			purchaseOrder: {
				purchaseOrderId: purchaseOrder.id,
				number: purchaseOrder.number,
				status: purchaseOrder.status,
				vendorId: purchaseOrder.vendorId,
				warehouseId: purchaseOrder.warehouseId,
				currency: purchaseOrder.currency,
				grandTotal: purchaseOrder.grandTotal,
				orderedAt: purchaseOrder.orderedAt,
				version: purchaseOrder.version
			},
			lines: lines.map((line) => this.flowLineOf(line, purchaseOrder.status)),
			receipts,
			bills,
			hiddenBillCount
		};
	}

	/**
	 * @param line An order line.
	 * @param status Its order's status.
	 * @returns The line as the flow shows it.
	 */
	private flowLineOf(line: PurchaseOrderLine, status: PurchaseOrderStatus): IPurchaseOrderFlowLine {
		return {
			purchaseOrderLineId: line.id,
			variantId: line.variantId,
			quantity: normalizeQuantity(line.quantity),
			receivedQuantity: normalizeQuantity(line.receivedQuantity),
			damagedQuantity: normalizeQuantity(line.damagedQuantity),
			billedQuantity: normalizeQuantity(line.billedQuantity),
			openQuantity: this.openQuantityOf(line, status)
		};
	}

	/**
	 * @param line An order line.
	 * @param status Its order's status.
	 * @returns What the line still waits for.
	 */
	private openQuantityOf(line: PurchaseOrderLine, status: PurchaseOrderStatus): DecimalString {
		if (TERMINAL_STATUSES.includes(status)) {
			return normalizeQuantity(0);
		}

		return openLineQuantity(line.quantity, line.receivedQuantity, line.damagedQuantity);
	}

	/**
	 * Reads the receipts that received against the order's lines, with their lines against this order.
	 *
	 * @param lineIds The order's lines.
	 * @param scope The order's tenant and organization.
	 * @returns The receipts, in the order they were received.
	 */
	private async readReceipts(lineIds: ID[], scope: IFlowScope): Promise<IPurchaseOrderFlowReceipt[]> {
		if (lineIds.length === 0) {
			return [];
		}

		const receiptLines = (await this.manager.find(GoodsReceiptLine, {
			where: { purchaseOrderLineId: In(lineIds), ...scope } as never,
			order: { createdAt: 'ASC' } as never
		})) as GoodsReceiptLine[];

		if (receiptLines.length === 0) {
			return [];
		}

		const receipts = (await this.manager.find(GoodsReceipt, {
			where: { id: In(receiptLines.map((line) => line.receiptId)), ...scope } as never,
			order: { receivedAt: 'ASC', number: 'ASC' } as never
		})) as GoodsReceipt[];

		return receipts.map((receipt) => ({
			goodsReceiptId: receipt.id,
			number: receipt.number,
			status: receipt.status,
			receivedAt: receipt.receivedAt,
			canceledAt: receipt.canceledAt,
			warehouseId: receipt.warehouseId,
			lines: receiptLines
				.filter((line) => line.receiptId === receipt.id)
				.map((line) => ({
					goodsReceiptLineId: line.id,
					purchaseOrderLineId: line.purchaseOrderLineId,
					quantity: normalizeQuantity(line.quantity),
					damagedQuantity: normalizeQuantity(line.damagedQuantity)
				}))
		}));
	}

	/**
	 * Reads the bills with a line naming one of the order's lines, with those lines.
	 *
	 * @param lineIds The order's lines.
	 * @param scope The order's tenant and organization.
	 * @returns The bills, in the order they were dated; estimates left out.
	 */
	private async readBills(lineIds: ID[], scope: IFlowScope): Promise<IPurchaseOrderFlowBill[]> {
		if (lineIds.length === 0) {
			return [];
		}

		const items = (await this.manager.find(InvoiceItem, {
			where: { purchaseOrderLineId: In(lineIds), ...scope } as never,
			order: { createdAt: 'ASC' } as never
		})) as InvoiceItem[];

		if (items.length === 0) {
			return [];
		}

		const invoices = (await this.manager.find(Invoice, {
			where: { id: In(items.map((item) => item.invoiceId)), ...scope } as never,
			order: { invoiceDate: 'ASC', invoiceNumber: 'ASC' } as never
		})) as Invoice[];

		return invoices
			.filter((invoice) => invoice.isEstimate !== true)
			.map((invoice) => ({
				invoiceId: invoice.id,
				invoiceNumber: invoice.invoiceNumber,
				status: invoice.status,
				invoiceDate: invoice.invoiceDate,
				currency: invoice.currency,
				lines: items
					.filter((item) => item.invoiceId === invoice.id)
					.map((item) => ({
						invoiceItemId: item.id,
						purchaseOrderLineId: item.purchaseOrderLineId as ID,
						quantity: normalizeQuantity(item.quantity)
					}))
			}));
	}

	/** @returns The manager the order is read through, which every document of the flow is read through too. */
	private get manager(): EntityManager {
		return this.purchaseOrderService.typeOrmPurchaseOrderRepository.manager;
	}
}
