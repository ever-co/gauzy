import { HalfSavedError, isForbidden, refusalText, viewOfLoadError, wasRefused } from './tax-errors';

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

	it('does not show what the API answers before a route runs: that is written for a developer', () => {
		expect(refusalText(refusal(403, 'Forbidden resource'), 'KEY')).toBe('TAX_ENGINE.ERRORS.NOT_ALLOWED');
		expect(refusalText(refusal(404, 'Cannot PUT /api/tax-rates/1'), 'KEY')).toBe('TAX_ENGINE.COMMON.UNAVAILABLE');
		expect(refusalText(refusal(403, 'Not in this organization.'), 'KEY')).toBe('Not in this organization.');
		expect(refusalText(refusal(404, 'The tax rate was not found.'), 'KEY')).toBe('The tax rate was not found.');
	});

	it('uses its own words when the API gave no reason, or failed', () => {
		expect(refusalText(refusal(400), 'KEY')).toBe('KEY');
		expect(refusalText(refusal(500, 'Internal server error'), 'KEY')).toBe('KEY');
		expect(refusalText(undefined, 'KEY')).toBe('KEY');
		expect(refusalText(new HalfSavedError(), 'KEY')).toBe('TAX_ENGINE.ERRORS.HALF_SAVED');
	});

	it('knows a refusal from a failure that does not say what was written', () => {
		const statuses = [400, 404, 409, 0, 408, 500, 504];
		expect(statuses.filter((status) => wasRefused(refusal(status)))).toEqual([400, 404, 409]);
		expect(wasRefused(new HalfSavedError())).toBe(false);
	});
});
