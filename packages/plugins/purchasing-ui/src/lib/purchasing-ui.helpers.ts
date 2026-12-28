import { PermissionsEnum } from '@gauzy/contracts';
import { PURCHASING_SCALE } from './purchasing-ui.constants';
import { GoodsReceipt, PurchaseOrder, PurchaseOrderLine } from './purchasing-ui.types';

/*
|--------------------------------------------------------------------------
| Exact decimals
|--------------------------------------------------------------------------
| The API stores quantities, rates and amounts with six decimal places and reads and answers them as strings. The
| screens keep them exact the same way: a value is held as a whole number of millionths, never as a float.
*/

const UNIT = BigInt(10) ** BigInt(PURCHASING_SCALE);
const ZERO = BigInt(0);

/** `1,200`: twelve hundred to one reader, one and a fifth to another. */
const COMMA_OF_THOUSANDS = /^[1-9]\d{0,2},\d{3}$/;

/**
 * Reads what a person typed, or what the API answered, as a number of millionths. A comma is accepted as the decimal
 * separator, except where it may as well separate thousands: an amount is never guessed. A sign, an exponent or more
 * digits than the API keeps is not accepted.
 *
 * @returns The value, or null when it is not a plain decimal.
 */
export function parseDecimal(value: string | number | null | undefined): bigint | null {
	const typed = String(value ?? '').trim();
	if (COMMA_OF_THOUSANDS.test(typed)) {
		return null;
	}
	const text = typed.replace(',', '.');
	const match = /^(\d+)(?:\.(\d*))?$/.exec(text) ?? /^()\.(\d+)$/.exec(text);
	if (!match) {
		return null;
	}
	const fraction = match[2] ?? '';
	if (/[^0]/.test(fraction.slice(PURCHASING_SCALE))) {
		return null;
	}
	return BigInt(match[1] || '0') * UNIT + BigInt(fraction.slice(0, PURCHASING_SCALE).padEnd(PURCHASING_SCALE, '0'));
}

/** Writes a number of millionths without trailing zeros: `12.000000` reads as `12`. */
export function formatDecimal(value: bigint): string {
	const sign = value < ZERO ? '-' : '';
	const digits = (value < ZERO ? -value : value).toString().padStart(PURCHASING_SCALE + 1, '0');
	const fraction = digits.slice(-PURCHASING_SCALE).replace(/0+$/, '');
	return `${sign}${digits.slice(0, -PURCHASING_SCALE)}${fraction ? `.${fraction}` : ''}`;
}

/** The exact decimal string of what was typed, or null when it is not one. */
export function toDecimal(value: string | number | null | undefined): string | null {
	const parsed = parseDecimal(value);
	return parsed === null ? null : formatDecimal(parsed);
}

/** An API decimal as people read it (`12.500000` → `12.5`). A value that is not one is shown as it came. */
export function plainDecimal(value: string | number | null | undefined): string {
	return toDecimal(value) ?? String(value ?? '');
}

export function isPositive(value: string | null | undefined): boolean {
	const parsed = parseDecimal(value);
	return parsed !== null && parsed > ZERO;
}

export function sameDecimal(a: string | null | undefined, b: string | null | undefined): boolean {
	return (parseDecimal(a) ?? ZERO) === (parseDecimal(b) ?? ZERO);
}

/** What is left of a quantity, never below zero. */
export function remainingOf(quantity: string, ...taken: string[]): string {
	const left = taken.reduce((rest, part) => rest - (parseDecimal(part) ?? ZERO), parseDecimal(quantity) ?? ZERO);
	return formatDecimal(left > ZERO ? left : ZERO);
}

export function sumDecimals(values: (string | null | undefined)[]): string {
	return formatDecimal(values.reduce((sum, value) => sum + (parseDecimal(value) ?? ZERO), ZERO));
}

/** `part` of `whole` in percent, 0 to 100, for the width of a bar. Not for money or quantities. */
export function shareOf(part: string | null | undefined, whole: string | null | undefined): number {
	const total = parseDecimal(whole) ?? ZERO;
	if (total <= ZERO) {
		return 0;
	}
	const share = Number(((parseDecimal(part) ?? ZERO) * BigInt(1000)) / total) / 10;
	return Math.min(100, Math.max(0, share));
}

/** A rate as people write it (`7.7` percent) to the fraction the API stores (`0.077`); null when it is not one. */
export function percentToFraction(value: string | null | undefined): string | null {
	const parsed = parseDecimal(value);
	if (parsed === null || parsed % BigInt(100) !== ZERO) {
		return null;
	}
	return formatDecimal(parsed / BigInt(100));
}

/** The stored fraction (`0.077000`) as a percentage (`7.7`). */
export function fractionToPercent(value: string | null | undefined): string {
	const parsed = parseDecimal(value);
	return parsed === null ? '' : formatDecimal(parsed * BigInt(100));
}

/*
|--------------------------------------------------------------------------
| What may be done with a record
|--------------------------------------------------------------------------
*/

/** Whether the signed-in user holds a permission. */
export type HasPermission = (permission: PermissionsEnum) => boolean;

export interface PurchaseOrderActions {
	edit: boolean;
	remove: boolean;
	approve: boolean;
	send: boolean;
	acknowledge: boolean;
	receive: boolean;
	cancel: boolean;
	close: boolean;
}

/**
 * The steps open to the user on an order: the API's own rules per status, and the permission each route asks for.
 * A step that is not open is not offered; the API still has the last word.
 */
export function orderActions(
	order: Pick<PurchaseOrder, 'status' | 'approvedAt'>,
	can: HasPermission
): PurchaseOrderActions {
	const draft = order.status === 'DRAFT';
	const sent = order.status === 'SENT';
	const canEdit = can(PermissionsEnum.PURCHASE_ORDERS_EDIT);
	return {
		edit: draft && canEdit,
		remove: draft && canEdit,
		approve: draft && !order.approvedAt && can(PermissionsEnum.PURCHASE_ORDERS_APPROVE),
		send: draft && !!order.approvedAt && can(PermissionsEnum.PURCHASE_ORDERS_SEND),
		acknowledge: sent && canEdit,
		receive:
			(sent || order.status === 'ACKNOWLEDGED' || order.status === 'PARTIALLY_RECEIVED') &&
			can(PermissionsEnum.GOODS_RECEIPTS_CREATE),
		cancel: (draft || sent) && canEdit,
		close: (order.status === 'PARTIALLY_RECEIVED' || order.status === 'RECEIVED') && canEdit
	};
}

/** A posted receipt can be reversed by whoever may record one. */
export function canCancelReceipt(receipt: Pick<GoodsReceipt, 'status'>, can: HasPermission): boolean {
	return receipt.status === 'POSTED' && can(PermissionsEnum.GOODS_RECEIPTS_CREATE);
}

/** Whether the API priced a line itself, from the vendor's terms or from the variant's cost price. */
export function isPricedByApi(line: Pick<PurchaseOrderLine, 'metadata'>): boolean {
	const source = line.metadata?.pricing?.source;
	return source === 'TERM' || source === 'VARIANT_COST_PRICE';
}

/** The color role of a status: what needs work, what is on its way, what is done, what was dropped. */
export function statusTone(status: string): 'neutral' | 'info' | 'warning' | 'success' | 'muted' {
	switch (status) {
		case 'SENT':
		case 'ACKNOWLEDGED':
			return 'info';
		case 'PARTIALLY_RECEIVED':
			return 'warning';
		case 'RECEIVED':
		case 'POSTED':
		case 'ACTIVE':
			return 'success';
		case 'CANCELED':
		case 'CLOSED':
		case 'INACTIVE':
			return 'muted';
		default:
			return 'neutral';
	}
}

/*
|--------------------------------------------------------------------------
| What the API answered
|--------------------------------------------------------------------------
*/

/** What a page shows instead of its content. */
export type PurchasingView = 'loading' | 'ready' | 'notFound' | 'forbidden' | 'error';

export function viewOfLoadError(error: unknown): PurchasingView {
	const status = (error as { status?: number } | null)?.status;
	return status === 404 ? 'notFound' : status === 403 ? 'forbidden' : 'error';
}

/** Refusals this screen can explain in the user's language, by the code that starts the API's message. */
const EXPLAINED_CODES = [
	'PURCHASE_ORDER_VERSION_CONFLICT',
	'GOODS_RECEIPT_VERSION_CONFLICT',
	'PURCHASE_ORDER_INVALID_STATE',
	'PURCHASE_ORDER_NOT_APPROVED',
	'PURCHASE_ORDER_LINE_COST_REQUIRED',
	'PURCHASE_ORDER_VENDOR_INACTIVE',
	'PURCHASE_ORDER_SEQUENCE_MISSING',
	'GOODS_RECEIPT_SEQUENCE_MISSING',
	'PRICE_EXCHANGE_RATE_MISSING',
	'PURCHASING_INVENTORY_UNAVAILABLE',
	'RECEIPT_OVER_TOLERANCE',
	'RECEIPT_STOCK_MOVED',
	'VENDOR_TERM_OVERLAP'
];

export interface PurchasingError {
	/** The translation key of the explanation. */
	key: string;
	/** What the API said, without its code; shown under the explanation because it names the record. */
	detail: string;
}

/**
 * Explains a refused request: its code in the user's language when the screen knows it, and what the API said.
 *
 * @param error The failed request.
 * @param fallback The translation key when the code is not known.
 */
export function purchasingError(error: unknown, fallback = 'PURCHASING.ERRORS.ACTION'): PurchasingError {
	const response = error as { status?: number; error?: { message?: unknown; code?: unknown } | string } | null;
	const body = response?.error;
	const stated = typeof body === 'string' ? body : body?.message;
	const messages = (Array.isArray(stated) ? stated : [stated]).filter(
		(message): message is string => typeof message === 'string' && message.length > 0
	);
	const text = messages.join('; ');
	const code = /^([A-Z][A-Z0-9_]{4,}):\s*/.exec(text);
	const detail = code ? text.slice(code[0].length) : text;
	if (code?.[1] === 'VENDOR_TERM_NOT_FOUND' && response?.status === 400) {
		// No term priced a line of an order. The same code with a 404 names a term that does not exist.
		return { key: 'PURCHASING.ERRORS.PURCHASE_ORDER_LINE_COST_REQUIRED', detail };
	}
	if (code && EXPLAINED_CODES.includes(code[1])) {
		return { key: `PURCHASING.ERRORS.${code[1]}`, detail };
	}
	if (response?.status === 403) {
		return { key: 'PURCHASING.ERRORS.FORBIDDEN', detail };
	}
	return { key: fallback, detail };
}

/**
 * Whether a failed write may still have been carried out: no answer came back, a gateway answered in place of the API,
 * or the API is still busy with the first try.
 */
export function isOutcomeUnknown(error: unknown): boolean {
	const response = error as { status?: number; error?: { code?: unknown } | string | null } | null;
	const body = response?.error;
	return (
		!response?.status ||
		[408, 502, 503, 504].includes(response.status) ||
		(typeof body === 'object' && body?.code === 'IDEMPOTENCY_IN_PROGRESS')
	);
}

/**
 * The keys of one form's writes. A body sent again after an unknown outcome goes out under the key it had, also when
 * another one was tried in between, so it is written once. The API remembers a refusal under its key and repeats it,
 * also after its cause is gone: the next try after a refusal is a new write.
 */
export class WriteAttempt {
	private readonly keys = new Map<string, string>();
	private sent = '';

	keyFor(input: unknown): string {
		this.sent = JSON.stringify(input);
		const key = this.keys.get(this.sent) ?? newIdempotencyKey();
		this.keys.set(this.sent, key);
		return key;
	}

	/** Takes note of how the last write ended. */
	failed(error: unknown): void {
		if (!isOutcomeUnknown(error)) {
			this.keys.delete(this.sent);
		}
	}
}

/** A key that names one attempt to write, so the API writes a repeated request once. */
export function newIdempotencyKey(): string {
	const source = globalThis.crypto;
	if (typeof source?.randomUUID === 'function') {
		return source.randomUUID();
	}
	// `randomUUID` exists only on https and localhost; a self-hosted app may be opened over plain http.
	const bytes = source.getRandomValues(new Uint8Array(16));
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
