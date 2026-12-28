import { TaxCalculationBasisEnum, TaxCostTreatmentEnum } from '@gauzy/contracts';
import { ApiException } from '@gauzy/core';
import { calculateDocumentTax } from './document-tax';
import {
	ICalculatedDocumentTax,
	ITaxCalculatorDocument,
	ITaxCalculatorLine,
	ITaxCalculatorRate
} from './calculator.types';

const { NET, RUNNING_TOTAL, PRIOR_TAX, PER_UNIT, LUMP_SUM } = TaxCalculationBasisEnum;

/** A rate keyed by its code, added to the price unless the case says otherwise. */
type RateCase = Partial<ITaxCalculatorRate> & { code: string; basis: TaxCalculationBasisEnum };

const rate = (values: RateCase): ITaxCalculatorRate =>
	({ key: values.code, priority: 1, isInclusive: false, amountCurrency: 'EUR', ...values }) as ITaxCalculatorRate;

const line = (key: string, amount: string, rateKeys: string[], measures: Partial<ITaxCalculatorLine> = {}) => ({
	key,
	amount,
	rateKeys,
	...measures
});

const calculate = (document: Partial<ITaxCalculatorDocument>): ICalculatedDocumentTax =>
	calculateDocumentTax({ currency: 'EUR', rates: [], lines: [], ...document });

/** The amounts of every tax of every line. */
const amounts = (result: ICalculatedDocumentTax): string[][] =>
	result.lines.map((taxed) => taxed.taxes.map((tax) => tax.amount));

describe('the bases a rate is applied to', () => {
	it('taxes the net, the running total and named earlier taxes, in the order of the rates', () => {
		const result = calculate({
			rates: [
				rate({ code: 'VAT', basis: RUNNING_TOTAL, rate: '0.2', priority: 4 }),
				rate({ code: 'SURCHARGE', basis: PRIOR_TAX, rate: '0.1', basisRateCodes: ['DUTY'], priority: 3 }),
				rate({ code: 'DUTY', basis: NET, rate: '0.05', priority: 1 }),
				rate({ code: 'LEVY', basis: NET, rate: '0.01', priority: 2 })
			],
			lines: [line('1', '200.00', ['VAT', 'DUTY', 'SURCHARGE', 'LEVY'])]
		});

		expect(result.lines[0]).toEqual({
			key: '1',
			netAmount: '200.00',
			taxAmount: '55.60',
			costAmount: '0.00',
			grossAmount: '255.60',
			taxes: [
				{ rateKey: 'DUTY', baseAmount: '200.00', amount: '10.00', costTreatment: 'PAYABLE' },
				{ rateKey: 'LEVY', baseAmount: '200.00', amount: '2.00', costTreatment: 'PAYABLE' },
				{ rateKey: 'SURCHARGE', baseAmount: '10.00', amount: '1.00', costTreatment: 'PAYABLE' },
				{ rateKey: 'VAT', baseAmount: '213.00', amount: '42.60', costTreatment: 'PAYABLE' }
			]
		});
	});

	it('taxes named earlier taxes at zero on a line they do not apply to', () => {
		const result = calculate({
			rates: [
				rate({ code: 'DUTY', basis: NET, rate: '0.05', priority: 1 }),
				rate({ code: 'SURCHARGE', basis: PRIOR_TAX, rate: '0.1', basisRateCodes: ['DUTY'], priority: 2 })
			],
			lines: [line('1', '100', ['SURCHARGE'])]
		});

		expect(amounts(result)).toEqual([['0.00']]);
	});

	it('charges an amount per unit of quantity, weight or volume', () => {
		const result = calculate({
			rates: [
				rate({ code: 'DEPOSIT', basis: PER_UNIT, amount: '0.25' }),
				rate({ code: 'EXCISE', basis: PER_UNIT, amount: '1.305', perUnitMeasure: 'WEIGHT' }),
				rate({ code: 'FUEL', basis: PER_UNIT, amount: '0.4', perUnitMeasure: 'VOLUME' })
			],
			lines: [
				line('1', '10', ['DEPOSIT', 'EXCISE', 'FUEL'], { quantity: '6', weight: '2.5', volume: '0' }),
				line('2', '10', ['DEPOSIT'])
			]
		});

		expect(amounts(result)).toEqual([['1.50', '3.26', '0.00'], ['0.25']]);
	});

	it('spreads a lump sum by net, quantity or weight, and taxes it like any earlier tax', () => {
		const lines = [
			line('1', '100', ['FEE', 'VAT'], { quantity: '1', weight: '0' }),
			line('2', '300', ['FEE', 'VAT'], { quantity: '1', weight: '3' }),
			line('3', '500', ['VAT'])
		];
		const spread = (distributionKey: 'NET' | 'QUANTITY' | 'WEIGHT') =>
			amounts(
				calculate({
					rates: [
						rate({ code: 'FEE', basis: LUMP_SUM, amount: '10', distributionKey, priority: 1 }),
						rate({ code: 'VAT', basis: RUNNING_TOTAL, rate: '0.2', priority: 2 })
					],
					lines
				})
			);

		expect(spread('NET')).toEqual([['2.50', '20.50'], ['7.50', '61.50'], ['100.00']]);
		expect(spread('QUANTITY')).toEqual([['5.00', '21.00'], ['5.00', '61.00'], ['100.00']]);
		expect(spread('WEIGHT')).toEqual([['0.00', '20.00'], ['10.00', '62.00'], ['100.00']]);
	});

	it('spreads a lump sum by net when the rate has no key, as a column without one reads', () => {
		const spread = (distributionKey: undefined | null) =>
			amounts(
				calculate({
					rates: [rate({ code: 'FEE', basis: LUMP_SUM, amount: '10', distributionKey })],
					lines: [line('1', '100', ['FEE']), line('2', '300', ['FEE'])]
				})
			);

		expect(spread(undefined)).toEqual([['2.50'], ['7.50']]);
		expect(spread(null)).toEqual([['2.50'], ['7.50']]);
	});

	it('credits a unit when a credit states no quantity, and leaves a discount line out of a sum spread by quantity', () => {
		const rates = [
			rate({ code: 'DEPOSIT', basis: PER_UNIT, amount: '0.25' }),
			rate({ code: 'FEE', basis: LUMP_SUM, amount: '10', distributionKey: 'QUANTITY' })
		];

		expect(
			amounts(
				calculate({
					rates,
					lines: [
						line('1', '-10', ['DEPOSIT']),
						line('2', '-10', ['DEPOSIT'], { quantity: '-6' }),
						line('3', '100', ['FEE']),
						line('4', '-20', ['FEE'])
					]
				})
			)
		).toEqual([['-0.25'], ['-1.50'], ['10.00'], ['0.00']]);
	});

	it('leaves a line without rates untaxed', () => {
		expect(calculate({ lines: [line('1', '12.345', [])] }).lines[0]).toEqual({
			key: '1',
			netAmount: '12.35',
			taxAmount: '0.00',
			costAmount: '0.00',
			grossAmount: '12.35',
			taxes: []
		});
	});
});

describe('where a tax goes', () => {
	it('keeps a cost-only amount out of the total, and a later rate still sees it', () => {
		const result = calculate({
			rates: [
				rate({ code: 'DUTY', basis: NET, rate: '0.05', costTreatment: TaxCostTreatmentEnum.COST_ONLY }),
				rate({ code: 'FEE', basis: NET, rate: '0.1', costTreatment: TaxCostTreatmentEnum.PAYABLE_AND_COST }),
				rate({ code: 'VAT', basis: RUNNING_TOTAL, rate: '0.2', priority: 2 })
			],
			lines: [line('1', '100', ['DUTY', 'FEE', 'VAT'])]
		});

		expect(amounts(result)).toEqual([['5.00', '10.00', '23.00']]);
		expect(result).toMatchObject({
			netTotal: '100.00',
			taxTotal: '33.00',
			costTotal: '15.00',
			grossTotal: '133.00'
		});
	});

	it('takes a deduction off the total', () => {
		const result = calculate({
			rates: [
				rate({ code: 'DEDUCTION', basis: NET, rate: '-0.1' }),
				rate({ code: 'VAT', basis: NET, rate: '0.2' })
			],
			lines: [line('1', '100', ['VAT', 'DEDUCTION'])]
		});

		expect(result).toMatchObject({ taxTotal: '10.00', grossTotal: '110.00' });
	});
});

describe('rounding', () => {
	const vat = rate({ code: 'VAT', basis: NET, rate: '0.19' });

	it('rounds each line on its own, or each rate once over the document', () => {
		const lines = Array.from({ length: 3 }, (_, index) => line(String(index), '0.13', ['VAT']));

		// 0.0247 a line: 0.02 three times, or 0.0741 once.
		expect(calculate({ rates: [vat], lines }).taxTotal).toBe('0.06');
		expect(amounts(calculate({ rates: [vat], lines, rounding: 'DOCUMENT' }))).toEqual([
			['0.03'],
			['0.02'],
			['0.02']
		]);
	});

	it('lets the next rate see the rounded tax per line, and the unrounded one per document', () => {
		const rates = [
			rate({ code: 'FIRST', basis: NET, rate: '0.15', priority: 1 }),
			rate({ code: 'SECOND', basis: RUNNING_TOTAL, rate: '2', priority: 2 })
		];
		const lines = [line('1', '0.03', ['FIRST', 'SECOND'])];

		expect(amounts(calculate({ rates, lines }))).toEqual([['0.00', '0.06']]);
		expect(amounts(calculate({ rates, lines, rounding: 'DOCUMENT' }))).toEqual([['0.00', '0.07']]);
	});

	it('compounds a line the way a cart line is compounded', () => {
		const result = calculate({
			rates: [
				rate({ code: 'GST', basis: NET, rate: '0.05', priority: 1 }),
				rate({ code: 'QST', basis: RUNNING_TOTAL, rate: '0.09975', priority: 2 })
			],
			lines: [line('1', '100', ['GST', 'QST'])]
		});

		expect(amounts(result)).toEqual([['5.00', '10.47']]);
	});
});

describe('prices that include tax', () => {
	const included = (code: string, value: string, overrides: Partial<ITaxCalculatorRate> = {}) =>
		rate({ code, basis: NET, rate: value, isInclusive: true, ...overrides } as RateCase);

	it('takes the net out of the entered price', () => {
		expect(
			calculate({ rates: [included('VAT', '0.19')], lines: [line('1', '119.00', ['VAT'])] }).lines[0]
		).toMatchObject({ netAmount: '100.00', taxAmount: '19.00', grossAmount: '119.00' });
	});

	it('takes the net out through the whole chain', () => {
		const result = calculate({
			rates: [
				included('DUTY', '0.1', { priority: 1 }),
				included('SURCHARGE', '0.5', { basis: PRIOR_TAX, basisRateCodes: ['DUTY'], priority: 2 }),
				included('VAT', '0.2', { basis: RUNNING_TOTAL, priority: 3 })
			],
			lines: [line('1', '138.00', ['DUTY', 'SURCHARGE', 'VAT'])]
		});

		expect(result.lines[0].netAmount).toBe('100.00');
		expect(amounts(result)).toEqual([['10.00', '5.00', '23.00']]);
		expect(result.lines[0].taxes[2].baseAmount).toBe('115.00');
	});

	it('taxes each line from its own chain, never from the prices together', () => {
		for (const rounding of ['LINE', 'DOCUMENT'] as const) {
			const result = calculate({
				rounding,
				rates: [included('TEN', '0.1'), included('TWENTY', '0.2')],
				lines: [line('1', '110', ['TEN']), line('2', '130', ['TEN', 'TWENTY'])]
			});

			expect(result.rates.map((tax) => [tax.rateKey, tax.baseAmount, tax.amount])).toEqual([
				['TEN', '200.00', '20.00'],
				['TWENTY', '100.00', '20.00']
			]);
			expect(result.lines.map((taxed) => taxed.netAmount)).toEqual(['100.00', '100.00']);
		}
	});

	it('gives fifty lines of a cent eight cents of tax per document, and none per line', () => {
		const document = {
			rates: [included('VAT', '0.19')],
			lines: Array.from({ length: 50 }, (_, index) => line(String(index), '0.01', ['VAT']))
		};
		const perDocument = calculate({ ...document, rounding: 'DOCUMENT' });

		expect(perDocument).toMatchObject({ netTotal: '0.42', taxTotal: '0.08', grossTotal: '0.50' });
		expect(amounts(perDocument).filter(([amount]) => amount === '0.01')).toHaveLength(8);
		expect(calculate(document)).toMatchObject({ netTotal: '0.50', taxTotal: '0.00', grossTotal: '0.50' });
	});

	it('gives a line of a cent one cent of tax at most, however many rates it has', () => {
		const result = calculate({
			rounding: 'DOCUMENT',
			rates: [included('A', '1'), included('B', '1'), included('C', '1')],
			lines: [line('1', '0.01', ['A', 'B']), line('2', '0.01', ['A', 'B', 'C'])]
		});

		// A and B come to 7/12 of a cent each, so to one; the first line is full after A, and B goes to the second.
		expect(amounts(result)).toEqual([
			['0.01', '0.00'],
			['0.00', '0.01', '0.00']
		]);
		expect(result.lines.map((taxed) => taxed.netAmount)).toEqual(['0.00', '0.00']);
	});

	it('keeps room for the later taxes of a line, and gives up a cent no line has room for', () => {
		const result = calculate({
			rounding: 'DOCUMENT',
			rates: [included('A', '26'), included('B', '26'), included('C', '27')],
			lines: [line('1', '0.04', ['A', 'B', 'C']), line('2', '0.04', ['A', 'B', 'C'])]
		});

		// Each line holds 1.3, 1.3 and 1.35 cents. C comes to 2.7, so to three; both lines are full by then.
		expect(amounts(result)).toEqual([
			['0.02', '0.01', '0.01'],
			['0.01', '0.02', '0.01']
		]);
		expect(result.rates.map((tax) => tax.amount)).toEqual(['0.03', '0.03', '0.02']);
		expect(result).toMatchObject({ netTotal: '0.00', taxTotal: '0.08', grossTotal: '0.08' });
	});

	it('taxes lines with and without tax in their prices in one document', () => {
		const result = calculate({
			rates: [included('IN', '0.1'), rate({ code: 'ON', basis: NET, rate: '0.1' })],
			lines: [line('1', '110', ['IN']), line('2', '110', ['ON'])]
		});

		expect(result.lines.map((taxed) => [taxed.netAmount, taxed.grossAmount])).toEqual([
			['100.00', '110.00'],
			['110.00', '121.00']
		]);
	});
});

describe('what is refused', () => {
	const vat = rate({ code: 'VAT', basis: NET, rate: '0.19' });

	it('refuses a line that mixes included and added rates, and names them', () => {
		const mixed = () =>
			calculate({
				rates: [vat, rate({ code: 'IN', basis: NET, rate: '0.1', isInclusive: true })],
				lines: [line('7', '100', ['VAT', 'IN'])]
			});

		expect(mixed).toThrow('The line "7" mixes rates included in its price ("IN") with rates added to it ("VAT").');
		try {
			mixed();
		} catch (error) {
			expect(error).toBeInstanceOf(ApiException);
			expect((error as ApiException).code).toBe('TAX_INCLUSIVE_MISMATCH');
			expect((error as ApiException).getStatus()).toBe(409);
		}
	});

	it.each<[string, Partial<ITaxCalculatorRate>]>([
		['a lump sum', { basis: LUMP_SUM, amount: '1' }],
		['an amount per unit', { basis: PER_UNIT, amount: '1' }],
		['a cost-only amount', { basis: NET, rate: '0.1', costTreatment: TaxCostTreatmentEnum.COST_ONLY }],
		['a deduction', { basis: NET, rate: '-0.1' }]
	])('refuses %s as part of a price', (_, values) => {
		const rates = [rate({ code: 'IN', isInclusive: true, ...values } as RateCase)];

		expect(() => calculate({ rates })).toThrow(/^TAX_RATE_CANNOT_BE_INCLUDED: the rate "IN"/);
	});

	it('refuses a rate that depends on a later one, also when no line uses it', () => {
		const rates = [vat, rate({ code: 'A', basis: PRIOR_TAX, rate: '0.1', basisRateCodes: ['VAT'] })];

		expect(() => calculate({ rates })).toThrow(/^TAX_RATE_DEPENDS_ON_LATER/);
	});

	it('refuses an amount in another currency', () => {
		const rates = [rate({ code: 'FEE', basis: LUMP_SUM, amount: '1', amountCurrency: 'USD' })];

		expect(() => calculate({ rates })).toThrow(
			/^TAX_RATE_CURRENCY_MISMATCH: the rate "FEE" states its amount in USD/
		);
	});

	it('takes a currency code in any case, for the document and for the rate', () => {
		const rates = [rate({ code: 'FEE', basis: LUMP_SUM, amount: '1', amountCurrency: 'eur' })];

		for (const currency of ['EUR', 'eur']) {
			expect(calculate({ currency, rates, lines: [line('1', '10', ['FEE'])] })).toMatchObject({
				currency: 'EUR',
				taxTotal: '1.00'
			});
		}
	});

	it('refuses a line that does not state the weight its rate counts', () => {
		const rates = [rate({ code: 'EXCISE', basis: PER_UNIT, amount: '1', perUnitMeasure: 'WEIGHT' })];

		expect(() => calculate({ rates, lines: [line('3', '10', ['EXCISE'])] })).toThrow(
			/^TAX_LINE_MEASURE_MISSING: a rate of the line "3" needs its weight/
		);
	});

	it('refuses a rate no list holds, and two rates of one key', () => {
		expect(() => calculate({ rates: [vat], lines: [line('1', '10', ['GST'])] })).toThrow(/^TAX_RATE_UNKNOWN/);
		expect(() => calculate({ rates: [vat, { ...vat }] })).toThrow(/^TAX_RATE_DUPLICATE/);
	});
});
