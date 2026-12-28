import {
	BusinessDocumentState,
	DecimalString,
	IBusinessDocument,
	IBusinessDocumentLine,
	IBusinessDocumentLineSnapshot,
	IBusinessDocumentSnapshot,
	IBusinessDocumentTypeRegistration
} from '@gauzy/contracts';
import { ColumnDecimalStringTransformerPipe } from '@gauzy/core';

/** Columns as a statement writes them: one without a value is written as null, which also clears what was there. */
type Written<T, K extends keyof T> = { [P in K]-?: Exclude<T[P], undefined> | null };

/** What the owner decides about its entry. Everything else on the entry is the engine's own. */
export type DocumentHeaderValues = Pick<IBusinessDocument, 'version' | 'documentDate'> &
	Written<
		IBusinessDocument,
		| 'number'
		| 'ownerStatus'
		| 'title'
		| 'partyType'
		| 'partyId'
		| 'postingDate'
		| 'currency'
		| 'rate'
		| 'netAmount'
		| 'taxAmount'
		| 'grandTotal'
		| 'orgGrandTotal'
	>;

/** What the owner decides about a line of its entry. */
export type DocumentLineValues = Pick<IBusinessDocumentLine, 'lineNo' | 'isWholeUnit'> &
	Written<
		IBusinessDocumentLine,
		'itemId' | 'variantId' | 'description' | 'quantity' | 'unitCode' | 'unitPrice' | 'netAmount' | 'orgNetAmount'
	>;

/** The widths of the text columns that hold a copy of the owner's words. */
const TITLE_MAX_LENGTH = 255;
const DESCRIPTION_MAX_LENGTH = 512;

/** The amount and rate columns of the index, `numeric(20,6)` and `numeric(20,10)`. */
const AMOUNT = new ColumnDecimalStringTransformerPipe(20, 6);
const RATE = new ColumnDecimalStringTransformerPipe(20, 10);

/** An amount as its column gives it back (`10.500000` as `10.5`), so a stored line and a new one can be compared. */
function amountOf(value: DecimalString | undefined): DecimalString | null {
	return AMOUNT.to(value) ?? null;
}

/**
 * A text cut to its column. The owner keeps the whole text, and a long description must not stop its document from
 * being saved.
 */
function shortened(text: string | undefined, maxLength: number): string | null {
	return text ? Array.from(text).slice(0, maxLength).join('') : null;
}

export function documentHeaderValues(snapshot: IBusinessDocumentSnapshot): DocumentHeaderValues {
	return {
		// An empty number is no number: two unnumbered drafts must not collide on the unique rule of the numbers.
		number: snapshot.number || null,
		ownerStatus: snapshot.ownerStatus ?? null,
		version: snapshot.version,
		title: shortened(snapshot.title, TITLE_MAX_LENGTH),
		partyType: snapshot.party?.type ?? null,
		partyId: snapshot.party?.id ?? null,
		documentDate: snapshot.documentDate,
		postingDate: snapshot.postingDate ?? null,
		currency: snapshot.currency ?? null,
		rate: RATE.to(snapshot.rate) ?? null,
		netAmount: amountOf(snapshot.netAmount),
		taxAmount: amountOf(snapshot.taxAmount),
		grandTotal: amountOf(snapshot.grandTotal),
		orgGrandTotal: amountOf(snapshot.orgGrandTotal)
	};
}

export function documentLineValues(line: IBusinessDocumentLineSnapshot): DocumentLineValues {
	return {
		lineNo: line.lineNo,
		itemId: line.itemId ?? null,
		variantId: line.variantId ?? null,
		description: shortened(line.description, DESCRIPTION_MAX_LENGTH),
		quantity: amountOf(line.quantity),
		unitCode: line.unitCode ?? null,
		isWholeUnit: line.isWholeUnit ?? false,
		unitPrice: amountOf(line.unitPrice),
		netAmount: amountOf(line.netAmount),
		orgNetAmount: amountOf(line.orgNetAmount)
	};
}

/**
 * The shared lifecycle state a new entry starts in: the one the type declares for the owner's status, so a document
 * that was confirmed before the engine knew it is not indexed as a draft. A draft when the type declares none.
 */
export function firstStateOf(
	registration: IBusinessDocumentTypeRegistration,
	ownerStatus: string | undefined
): BusinessDocumentState {
	const declared = registration.states?.find((state) => state.key === ownerStatus);
	return declared?.lifecycle ?? BusinessDocumentState.DRAFT;
}
