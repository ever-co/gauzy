import { HttpErrorResponse } from '@angular/common/http';
import { apiError, noAnswer } from '../testing/returns-fixtures';
import { changeRefusalKey, errorMessageOf, refusalOf } from './returns-refusal';
import { RetryKey } from './retry-key';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

describe('A refused read', () => {
	it('tells a feature that is off from a record that is gone', () => {
		expect(refusalOf(apiError(404, undefined, 'Cannot GET /api/order-returns/return-1'))).toBe('off');
		expect(refusalOf(apiError(404, undefined, 'The return was not found.'))).toBe('not-found');
	});

	it('tells a missing permission from a failure', () => {
		expect(refusalOf(apiError(401))).toBe('permission');
		expect(refusalOf(apiError(403))).toBe('permission');
		expect(refusalOf(apiError(500))).toBe('failed');
		expect(refusalOf(noAnswer())).toBe('failed');
	});
});

describe('A refused change', () => {
	it.each([
		[apiError(409, 'ENTITY_VERSION_CONFLICT'), 'RETURNS.ERRORS.CHANGED_MEANWHILE'],
		[apiError(403, 'REFUND_APPROVAL_REQUIRED'), 'RETURNS.ERRORS.REFUND_PERMISSION'],
		[apiError(400, undefined, 'RETURN_SHIPPING_UNAVAILABLE: no carrier.'), 'RETURNS.ERRORS.SHIPPING_UNAVAILABLE'],
		[apiError(400, undefined, 'Nothing to ship.'), 'RETURNS.ERRORS.NOT_SAVED'],
		// The API failed on the way: nobody can say that nothing was changed.
		[apiError(500), 'RETURNS.ERRORS.UNCERTAIN'],
		[noAnswer(), 'RETURNS.ERRORS.NO_ANSWER'],
		[new HttpErrorResponse({ status: 502, error: '<html>Bad gateway</html>' }), 'RETURNS.ERRORS.NO_ANSWER']
	])('has a text of its own (%#)', (error, key) => {
		expect(changeRefusalKey(error)).toBe(key);
	});

	it('keeps what the API wrote, also when it wrote several things', () => {
		const error = new HttpErrorResponse({ error: { statusCode: 400, message: ['One.', 'Two.'] } });
		expect(errorMessageOf(error)).toBe('One. Two.');
		expect(errorMessageOf(noAnswer())).toBeNull();
	});
});

describe('RetryKey', () => {
	const body = { amount: '12.50' };

	it('repeats the same change under the same key when no answer came', () => {
		const key = new RetryKey();
		const first = key.for(body);
		expect(first.length).toBeGreaterThanOrEqual(8);
		key.failed(noAnswer());
		expect(key.for({ ...body })).toBe(first);
		key.failed(apiError(409, 'IDEMPOTENCY_IN_PROGRESS'));
		expect(key.for({ ...body })).toBe(first);
	});

	it('keeps the key when the API failed on the way, for the money may have gone back before it did', () => {
		const key = new RetryKey();
		const first = key.for(body);
		key.failed(apiError(500));
		expect(key.for({ ...body })).toBe(first);
	});

	it('takes a new key for another change, and after the API refused one', () => {
		const key = new RetryKey();
		const first = key.for(body);
		const second = key.for({ amount: '13.00' });
		expect(second).not.toBe(first);
		key.failed(apiError(400));
		expect(key.for({ amount: '13.00' })).not.toBe(second);
	});
});
