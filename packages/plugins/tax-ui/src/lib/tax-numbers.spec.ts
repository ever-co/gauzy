import { decimalsOf, decimalText, fractionOf, numberOf, percentOf, sumOf } from './tax-numbers';

describe('the numbers of the tax forms', () => {
	it.each([
		['0.200000', '0.2'],
		['100', '100'],
		['007.50', '7.5'],
		['-0', '0'],
		[1e-7, '0.0000001'],
		[12.5, '12.5'],
		['', null],
		[null, null],
		['1,5', null],
		['abc', null]
	])('writes %p as %p', (value, text) => {
		expect(decimalText(value)).toBe(text);
	});

	it.each([
		['0.081000', '8.1'],
		['0.2', '20'],
		[0.07, '7'],
		['0.09975', '9.975'],
		[1, '100'],
		[0, '0'],
		['-0.5', '-50'],
		[null, null]
	])('shows the fraction %p as the percentage %p', (fraction, percent) => {
		expect(percentOf(fraction)).toBe(percent);
	});

	it.each([
		[8.1, 0.081],
		[7, 0.07],
		[9.975, 0.09975],
		[0, 0],
		[100, 1],
		[0.29, 0.0029],
		[null, null]
	])('stores the percentage %p as the fraction %p', (percent, fraction) => {
		expect(fractionOf(percent)).toBe(fraction);
	});

	it('goes from a fraction to a percentage and back without gaining a digit', () => {
		for (let millionths = 0; millionths <= 300000; millionths += 97) {
			const fraction = (millionths / 1e6).toFixed(6);
			expect(fractionOf(percentOf(fraction))).toBe(Number(fraction));
		}
	});

	it('keeps every digit of a number that is written with an exponent', () => {
		expect([1e-13, 1.5e-7, -2e-9, 1.2e21].map(decimalText)).toEqual([
			'0.0000000000001',
			'0.00000015',
			'-0.000000002',
			'1200000000000000000000'
		]);
		expect(decimalsOf(1e-13)).toBe(13);
	});

	it('counts decimals, reads inputs and adds shares exactly', () => {
		expect([decimalsOf('8.10'), decimalsOf(8), decimalsOf(null)]).toEqual([1, 0, 0]);
		expect([numberOf(''), numberOf('8.5'), numberOf(0)]).toEqual([null, 8.5, 0]);
		expect(sumOf([33.333333, 33.333333, 33.333334])).toBe(100);
		expect(sumOf([0.1, 0.2])).toBe(0.3);
	});
});
