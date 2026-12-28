import { TaxCalculationBasisEnum, TaxCostTreatmentEnum } from '@gauzy/contracts';
import { ITaxCalculatorRate } from './calculator.types';
import { organizationCurrencyTwins } from './currency-twins';
import { calculateDocumentTax } from './document-tax';

const rate = (key: string, value: string, costTreatment = TaxCostTreatmentEnum.PAYABLE): ITaxCalculatorRate => ({
	key,
	priority: 1,
	isInclusive: false,
	basis: TaxCalculationBasisEnum.NET,
	rate: value,
	costTreatment
});

/** Lines of the given nets, each taxed at every rate. */
const documentOf = (nets: string[], ...rates: ITaxCalculatorRate[]) =>
	calculateDocumentTax({
		currency: 'EUR',
		rates,
		lines: nets.map((amount, index) => ({
			key: String(index),
			amount,
			rateKeys: rates.map((applied) => applied.key)
		}))
	});

const amounts = (twins: ReturnType<typeof organizationCurrencyTwins>) =>
	twins.taxes.map((tax) => tax.organizationAmount);

describe('a document’s taxes in the organization’s currency', () => {
	it('converts every tax, and puts the remainder of the total on the last tax line', () => {
		const twins = organizationCurrencyTwins(documentOf(['1.00', '1.00', '1.00'], rate('VAT', '0.05')), {
			organizationCurrency: 'USD',
			exchangeRate: '1.0857142857'
		});

		// 0.0543 a line and 0.1629 in total: 0.05 three times is a cent short.
		expect(twins).toEqual({
			organizationCurrency: 'USD',
			organizationTaxTotal: '0.16',
			taxes: ['0.05', '0.05', '0.06'].map((organizationAmount, index) => ({
				lineKey: String(index),
				rateKey: 'VAT',
				organizationBaseAmount: '1.09',
				organizationAmount
			}))
		});
	});

	it('uses the organization currency’s own scale', () => {
		const document = documentOf(['100.00'], rate('VAT', '0.19'));

		expect(
			organizationCurrencyTwins(document, { organizationCurrency: 'JPY', exchangeRate: '162.35' })
		).toMatchObject({ organizationTaxTotal: '3085', taxes: [{ organizationBaseAmount: '16235' }] });
		expect(
			organizationCurrencyTwins(document, { organizationCurrency: 'KWD', exchangeRate: '0.33251' })
		).toMatchObject({ organizationTaxTotal: '6.318', taxes: [{ organizationBaseAmount: '33.251' }] });
	});

	it('takes the remainder from more than one line rather than below zero', () => {
		// Four taxes of 0.01 are half a yen each: four yen on their own, two together.
		const twins = organizationCurrencyTwins(documentOf(['1', '1', '1', '1'], rate('VAT', '0.01')), {
			organizationCurrency: 'JPY',
			exchangeRate: '50'
		});

		expect(amounts(twins)).toEqual(['1', '1', '0', '0']);
		expect(twins.organizationTaxTotal).toBe('2');
	});

	it('settles cost-only taxes apart from the payable ones', () => {
		const twins = organizationCurrencyTwins(
			documentOf(['1', '1', '1'], rate('DUTY', '0.05', TaxCostTreatmentEnum.COST_ONLY), rate('VAT', '0.05')),
			{ organizationCurrency: 'USD', exchangeRate: '1.0857142857' }
		);

		expect(amounts(twins)).toEqual(['0.05', '0.05', '0.05', '0.05', '0.06', '0.06']);
		expect(twins.organizationTaxTotal).toBe('0.16');
	});

	it('mirrors a credit', () => {
		const twins = organizationCurrencyTwins(documentOf(['-1', '-1', '-1'], rate('VAT', '0.05')), {
			organizationCurrency: 'USD',
			exchangeRate: '1.0857142857'
		});

		expect(amounts(twins)).toEqual(['-0.05', '-0.05', '-0.06']);
	});

	it('refuses a rate that is not above zero', () => {
		for (const exchangeRate of ['0', '-1']) {
			expect(() =>
				organizationCurrencyTwins(documentOf([]), { organizationCurrency: 'USD', exchangeRate })
			).toThrow(/^TAX_EXCHANGE_RATE_INVALID/);
		}
	});
});
