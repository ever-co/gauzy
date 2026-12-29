import { ID } from '@gauzy/contracts';
import { IOrderReturnLine, IReceiptLine, IReceiveReturnBody } from '../models/returns.model';
import { quantityOf, quantityUnits, typedQuantity } from './decimal';

/** What becomes of the goods of a line that came back. */
export const GOODS_OUTCOMES = ['STOCK', 'WRITE_OFF', 'DAMAGED'] as const;
export type GoodsOutcome = (typeof GOODS_OUTCOMES)[number];

/** What somebody entered for one line. */
export interface IReceiptEntry {
	quantity: string;
	outcome: GoodsOutcome;
}

/** Why a line cannot be received as entered. */
export type ReceiptProblem = 'not-a-quantity' | 'thousands' | 'too-many';

/** `1,000` or `1.000`: a thousand to one person, and one to another. */
const THOUSANDS = /^[1-9]\d{0,2}[.,]\d{3}$/;

/** What of the line has not come back yet; damaged goods count as back. */
export function outstandingOf(line: IOrderReturnLine): number {
	const back = quantityUnits(line.receivedQuantity) + quantityUnits(line.damagedQuantity);
	return quantityOf(Math.max(0, quantityUnits(line.quantity) - back));
}

/** What the dialog opens with: everything still expected arrived, and goes where the return planned it. */
export function firstEntry(line: IOrderReturnLine): IReceiptEntry {
	return { quantity: String(outstandingOf(line)), outcome: line.restock === false ? 'WRITE_OFF' : 'STOCK' };
}

export function receiptProblem(line: IOrderReturnLine, entry: IReceiptEntry): ReceiptProblem | null {
	const quantity = typedQuantity(entry.quantity);
	if (quantity === null) return 'not-a-quantity';
	const outstanding = outstandingOf(line);
	// Where a thousand may have arrived, it is not received as one.
	if (outstanding >= 1_000 && THOUSANDS.test(entry.quantity.trim())) return 'thousands';
	return quantityUnits(quantity) > quantityUnits(outstanding) ? 'too-many' : null;
}

/**
 * The receipt as the API takes it. A line of which nothing arrived is left out. Damaged goods are counted apart; sound
 * ones go back to stock or are written off.
 */
export function receiptOf(
	lines: readonly IOrderReturnLine[],
	entries: ReadonlyMap<ID, IReceiptEntry>,
	details: { warehouseId?: ID | null; note?: string } = {}
): IReceiveReturnBody {
	const received = lines.flatMap((line): IReceiptLine[] => {
		const entry = entries.get(line.id) ?? firstEntry(line);
		const quantity = typedQuantity(entry.quantity) ?? 0;
		if (quantity <= 0) return [];
		if (entry.outcome === 'DAMAGED') return [{ lineId: line.id, receivedQuantity: 0, damagedQuantity: quantity }];
		const restock = entry.outcome === 'STOCK';
		return [{ lineId: line.id, receivedQuantity: quantity, damagedQuantity: 0, restock }];
	});
	const note = details.note?.trim();
	return {
		lines: received,
		...(details.warehouseId ? { warehouseId: details.warehouseId } : {}),
		...(note ? { note } : {})
	};
}
