import { PermissionsEnum } from '@gauzy/contracts';
import { NO_ANSWER, purchaseOrder, refusal } from '../testing/fixtures';
import {
	canCancelReceipt,
	formatDecimal,
	fractionToPercent,
	isOutcomeUnknown,
	isPositive,
	newIdempotencyKey,
	orderActions,
	parseDecimal,
	percentToFraction,
	plainDecimal,
	purchasingError,
	remainingOf,
	sameDecimal,
	shareOf,
	sumDecimals,
	toDecimal,
	viewOfLoadError,
	WriteAttempt
} from './purchasing-ui.helpers';
import { PURCHASE_ORDER_STATUSES } from './purchasing-ui.types';

describe('exact decimals', () => {
	it('keeps every digit, where a float would not', () => {
		expect(toDecimal('0.1')).toBe('0.1');
		expect(sumDecimals(['0.1', '0.2'])).toBe('0.3');
		expect(toDecimal('12345678901234.123456')).toBe('12345678901234.123456');
		expect(remainingOf('10.000000', '3.333333', '0.000001')).toBe('6.666666');
	});

	it('reads a long row of zeros without delay', () => {
		const started = performance.now();
		expect(parseDecimal(`0.${'0'.repeat(200_000)}1`)).toBeNull();
		expect(toDecimal(`0.5${'0'.repeat(200_000)}`)).toBe('0.5');
		expect(performance.now() - started).toBeLessThan(1000);
	});

	it.each([
		['7', '7'],
		['07.50', '7.5'],
		['7,25', '7.25'],
		['0,125', '0.125'],
		['1234,125', '1234.125'],
		['1,2345', '1.2345'],
		['.5', '0.5'],
		['3.', '3'],
		['1.0000000', '1'],
		['0', '0']
	])('reads %s as %s', (typed, exact) => {
		expect(toDecimal(typed)).toBe(exact);
	});

	it.each(['', ' ', '-1', '+1', '1e3', '1.1234567', '1,234.5', '1.2.3', 'abc', '.'])('does not read %p', (typed) => {
		expect(parseDecimal(typed)).toBeNull();
		expect(toDecimal(typed)).toBeNull();
	});

	it.each(['1,200', '12,500', '999,999'])('does not guess whether the comma of %s separates thousands', (typed) => {
		expect(toDecimal(typed)).toBeNull();
	});

	it('writes API values as people read them', () => {
		expect(plainDecimal('12.500000')).toBe('12.5');
		expect(plainDecimal('100.000000')).toBe('100');
		expect(plainDecimal(null)).toBe('');
		expect(formatDecimal(BigInt(-1500000))).toBe('-1.5');
	});

	it('compares values, not their spelling', () => {
		expect(sameDecimal('1.500000', '1,5')).toBe(true);
		expect(sameDecimal('', '0.000000')).toBe(true);
		expect(sameDecimal('1.5', '1.500001')).toBe(false);
		expect(isPositive('0.000001')).toBe(true);
		expect(isPositive('0.000000')).toBe(false);
	});

	it('never answers less than nothing left, or more than the whole', () => {
		expect(remainingOf('5', '8')).toBe('0');
		expect(shareOf('12', '10')).toBe(100);
		expect(shareOf('5', '0')).toBe(0);
		expect(shareOf('1', '8')).toBe(12.5);
	});

	it('turns a percentage into the fraction the API stores, and back', () => {
		expect(percentToFraction('7.7')).toBe('0.077');
		expect(percentToFraction('5')).toBe('0.05');
		// Finer than the six digits the API keeps.
		expect(percentToFraction('0.00001')).toBeNull();
		expect(percentToFraction('x')).toBeNull();
		expect(fractionToPercent('0.077000')).toBe('7.7');
		expect(fractionToPercent(null)).toBe('');
	});
});

describe('orderActions', () => {
	const everything = () => true;
	const open = (
		overrides: Parameters<typeof purchaseOrder>[0],
		can = everything as (p: PermissionsEnum) => boolean
	) =>
		Object.entries(orderActions(purchaseOrder(overrides), can))
			.filter(([, isOpen]) => isOpen)
			.map(([action]) => action)
			.sort();

	it('offers the steps the API takes in each status', () => {
		const steps = Object.fromEntries(PURCHASE_ORDER_STATUSES.map((status) => [status, open({ status })]));
		expect(steps).toEqual({
			DRAFT: ['approve', 'cancel', 'edit', 'remove'],
			SENT: ['acknowledge', 'cancel', 'receive'],
			ACKNOWLEDGED: ['receive'],
			PARTIALLY_RECEIVED: ['close', 'receive'],
			RECEIVED: ['close'],
			CLOSED: [],
			CANCELED: []
		});
	});

	it('offers to send only an approved draft, and no second approval', () => {
		expect(open({ status: 'DRAFT', approvedAt: '2026-12-20T00:00:00.000Z' })).toEqual([
			'cancel',
			'edit',
			'remove',
			'send'
		]);
	});

	it.each([
		[PermissionsEnum.PURCHASE_ORDERS_EDIT, ['cancel', 'edit', 'remove']],
		[PermissionsEnum.PURCHASE_ORDERS_APPROVE, ['approve']],
		[PermissionsEnum.PURCHASE_ORDERS_SEND, []]
	])('asks for the permission of each step: a draft with %s only', (permission, actions) => {
		expect(open({ status: 'DRAFT' }, (asked) => asked === permission)).toEqual(actions);
	});

	it('leaves receiving to whoever may record receipts', () => {
		expect(open({ status: 'SENT' }, (asked) => asked === PermissionsEnum.GOODS_RECEIPTS_CREATE)).toEqual([
			'receive'
		]);
		expect(open({ status: 'SENT' }, (asked) => asked === PermissionsEnum.PURCHASE_ORDERS_EDIT)).toEqual([
			'acknowledge',
			'cancel'
		]);
	});

	it('lets a recorded receipt be canceled once, with the permission to record one', () => {
		expect(canCancelReceipt({ status: 'POSTED' }, everything)).toBe(true);
		expect(canCancelReceipt({ status: 'CANCELED' }, everything)).toBe(false);
		expect(canCancelReceipt({ status: 'POSTED' }, () => false)).toBe(false);
	});
});

describe('what the API answered', () => {
	it('explains a known code, and keeps what the API said about the record', () => {
		expect(purchasingError(refusal(409, 'RECEIPT_OVER_TOLERANCE: PO line x was ordered in quantity 5'))).toEqual({
			key: 'PURCHASING.ERRORS.RECEIPT_OVER_TOLERANCE',
			detail: 'PO line x was ordered in quantity 5'
		});
	});

	it('explains a line nothing prices, and tells it from a term that does not exist', () => {
		expect(purchasingError(refusal(400, 'VENDOR_TERM_NOT_FOUND: no term prices this unit')).key).toBe(
			'PURCHASING.ERRORS.PURCHASE_ORDER_LINE_COST_REQUIRED'
		);
		expect(purchasingError(refusal(404, 'VENDOR_TERM_NOT_FOUND: no term with this id')).key).toBe(
			'PURCHASING.ERRORS.ACTION'
		);
	});

	it('shows an unknown refusal as the API worded it', () => {
		expect(purchasingError(refusal(400, ['lines must be an array', 'vendorId must be a UUID']))).toEqual({
			key: 'PURCHASING.ERRORS.ACTION',
			detail: 'lines must be an array; vendorId must be a UUID'
		});
		expect(purchasingError(refusal(409, 'PURCHASE_ORDER_CODE_OF_TOMORROW: something new'))).toEqual({
			key: 'PURCHASING.ERRORS.ACTION',
			detail: 'something new'
		});
		expect(purchasingError(refusal(403))).toEqual({ key: 'PURCHASING.ERRORS.FORBIDDEN', detail: '' });
		expect(purchasingError(null)).toEqual({ key: 'PURCHASING.ERRORS.ACTION', detail: '' });
	});

	it('tells a missing record from a forbidden one and from a failure', () => {
		expect([404, 403, 500, 0].map((status) => viewOfLoadError({ status }))).toEqual([
			'notFound',
			'forbidden',
			'error',
			'error'
		]);
	});

	it.each([
		['no answer', NO_ANSWER, true],
		['a gateway that gave up', refusal(504), true],
		['a first try that still runs', { status: 409, error: { code: 'IDEMPOTENCY_IN_PROGRESS' } }, true],
		['a refusal', refusal(409, 'PURCHASE_ORDER_VENDOR_INACTIVE: no'), false],
		['a failure of the API', refusal(500), false]
	])('knows after %s whether the write may have been carried out', (_, error, isUnknown) => {
		expect(isOutcomeUnknown(error)).toBe(isUnknown);

		const attempt = new WriteAttempt();
		const key = attempt.keyFor({ note: 'x' });
		attempt.failed(error);
		expect(attempt.keyFor({ note: 'x' }) === key).toBe(isUnknown);
		expect(attempt.keyFor({ note: 'y' })).not.toBe(key);
	});

	it('knows the key of an unanswered write again after another one was tried', () => {
		const attempt = new WriteAttempt();
		const key = attempt.keyFor({ note: 'x' });
		attempt.failed({ status: 0 });
		attempt.keyFor({ note: 'y' });
		attempt.failed({ status: 400 });
		expect(attempt.keyFor({ note: 'x' })).toBe(key);
	});

	it('makes a new key for every attempt, also where randomUUID does not exist', () => {
		expect(newIdempotencyKey()).not.toBe(newIdempotencyKey());
		const original = globalThis.crypto;
		Object.defineProperty(globalThis, 'crypto', {
			configurable: true,
			value: { getRandomValues: (bytes: Uint8Array) => bytes.fill(10) }
		});
		try {
			expect(newIdempotencyKey()).toBe('0a'.repeat(16));
		} finally {
			Object.defineProperty(globalThis, 'crypto', { configurable: true, value: original });
		}
	});
});
