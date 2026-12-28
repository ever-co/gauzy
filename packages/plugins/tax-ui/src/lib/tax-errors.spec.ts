import { isForbidden, refusalText, viewOfLoadError } from './tax-errors';

const refusal = (status: number, message?: unknown) => ({ status, error: { message } });

describe('what a refused tax request says', () => {
	it.each([
		[404, 'unavailable'],
		[403, 'forbidden'],
		[500, 'error'],
		[0, 'error']
	])('a list that answers %i makes the page %s', (status, view) => {
		expect(viewOfLoadError(refusal(status))).toBe(view);
		expect(isForbidden(refusal(status))).toBe(status === 403);
	});

	it('passes on the reason of the API, without its code', () => {
		const text = 'TAX_REGIME_EMPTY: the tax regime needs at least one rate.';
		expect(refusalText(refusal(400, text), 'KEY')).toBe('The tax regime needs at least one rate.');
		expect(refusalText(refusal(409, 'A tax rate exists.'), 'KEY')).toBe('A tax rate exists.');
		expect(refusalText(refusal(400, ['name is empty', 'code is empty']), 'KEY')).toBe(
			'Name is empty. code is empty'
		);
	});

	it('uses its own words when the API gave no reason, or failed', () => {
		expect(refusalText(refusal(400), 'KEY')).toBe('KEY');
		expect(refusalText(refusal(500, 'Internal server error'), 'KEY')).toBe('KEY');
		expect(refusalText(undefined, 'KEY')).toBe('KEY');
	});
});
