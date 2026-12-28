import { TaxCalculationBasisEnum } from '@gauzy/contracts';
import { ITaxCalculatorRate } from './calculator.types';
import { assertRateDependencies, orderRates } from './rate-ordering';

const net = (key: string, priority: number, code?: string): ITaxCalculatorRate => ({
	key,
	code,
	priority,
	isInclusive: false,
	basis: TaxCalculationBasisEnum.NET,
	rate: '0.1'
});

const onTaxes = (key: string, priority: number, code: string, basisRateCodes: string[]): ITaxCalculatorRate => ({
	key,
	code,
	priority,
	isInclusive: false,
	basis: TaxCalculationBasisEnum.PRIOR_TAX,
	rate: '0.1',
	basisRateCodes
});

const refusal = (rates: ITaxCalculatorRate[]) => () => assertRateDependencies(orderRates(rates));

describe('the order rates are applied in', () => {
	it('is the priority, then the code, then the key, whatever order the rates are given in', () => {
		const rates = [
			net('5', 2, 'A'),
			net('4', 1, 'b'),
			net('3', 1, 'B'),
			net('2', 1, 'A'),
			net('1', 1, 'A'),
			net('6', 1)
		];
		const expected = ['6', '1', '2', '3', '4', '5'];

		expect(orderRates(rates).map((rate) => rate.key)).toEqual(expected);
		expect(orderRates([...rates].reverse()).map((rate) => rate.key)).toEqual(expected);
	});

	it('leaves the list it was given as it is', () => {
		const rates = [net('b', 2), net('a', 1)];

		orderRates(rates);

		expect(rates.map((rate) => rate.key)).toEqual(['b', 'a']);
	});
});

describe('a rate on named earlier taxes', () => {
	it('may name taxes applied before it, by priority or by code', () => {
		expect(refusal([net('1', 1, 'DUTY'), onTaxes('2', 2, 'SURCHARGE', ['DUTY'])])).not.toThrow();
		expect(refusal([net('1', 1, 'DUTY'), onTaxes('2', 1, 'SURCHARGE', ['DUTY'])])).not.toThrow();
	});

	it('may name a tax that does not apply here', () => {
		expect(refusal([onTaxes('2', 2, 'SURCHARGE', ['DUTY'])])).not.toThrow();
	});

	it('is refused when it names itself', () => {
		expect(refusal([net('1', 1, 'DUTY'), onTaxes('2', 2, 'SURCHARGE', ['DUTY', 'SURCHARGE'])])).toThrow(
			/^TAX_RATE_DEPENDS_ON_ITSELF: the rate "SURCHARGE"/
		);
	});

	it('is refused when it names a rate applied after it, by priority or by code', () => {
		expect(refusal([net('1', 3, 'DUTY'), onTaxes('2', 2, 'SURCHARGE', ['DUTY'])])).toThrow(
			/^TAX_RATE_DEPENDS_ON_LATER: the rate "SURCHARGE" names "DUTY"/
		);
		expect(refusal([net('1', 1, 'VAT'), onTaxes('2', 1, 'SURCHARGE', ['VAT'])])).toThrow(
			/^TAX_RATE_DEPENDS_ON_LATER/
		);
	});

	it('is refused as part of a circle, where one of the two is always later', () => {
		expect(refusal([onTaxes('1', 1, 'A', ['B']), onTaxes('2', 2, 'B', ['A'])])).toThrow(
			/^TAX_RATE_DEPENDS_ON_LATER: the rate "A" names "B"/
		);
	});

	it('is refused when it names no tax at all', () => {
		expect(refusal([onTaxes('2', 2, 'SURCHARGE', [])])).toThrow(/^TAX_RATE_BASIS_EMPTY/);
	});
});
