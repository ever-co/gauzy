import { TaxCalculationBasisEnum } from '@gauzy/contracts';
import { formatDecimalUnits, parseDecimalString } from '@gauzy/core';
import {
	ICalculatedDocumentTax,
	ITaxCalculatorDocument,
	ITaxCalculatorLine,
	ITaxCalculatorRate,
	TaxRoundingLevel
} from './calculator.types';
import { organizationCurrencyTwins } from './currency-twins';
import { calculateDocumentTax } from './document-tax';

/**
 * Generated documents, in currencies with no, two and three decimal places, checked against what has to hold for every
 * document rather than against amounts. The generator is seeded, so a failure names a document that fails again.
 */

const { NET, RUNNING_TOTAL, PRIOR_TAX, LUMP_SUM } = TaxCalculationBasisEnum;
const CURRENCIES = [
	{ currency: 'JPY', decimals: 0 },
	{ currency: 'EUR', decimals: 2 },
	{ currency: 'KWD', decimals: 3 }
];
const ROUNDINGS: TaxRoundingLevel[] = ['LINE', 'DOCUMENT'];
const DOCUMENTS = 150;

type Random = (below: number) => number;

/** A small seeded generator of whole numbers (mulberry32). */
const seeded = (seed: number): Random => {
	let state = seed;

	return (below) => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), state | 1);
		mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);

		return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
	};
};

/** One to four rates of up to 300 %, on every basis that is a fraction of the line. */
const generateRates = (random: Random, isInclusive: boolean): ITaxCalculatorRate[] =>
	Array.from({ length: 1 + random(4) }, (_, index): ITaxCalculatorRate => {
		const common = {
			key: `rate-${index}`,
			code: `R${index}`,
			priority: index,
			isInclusive,
			rate: formatDecimalUnits(BigInt(random(random(2) ? 300_000 : 3_000_000)), 6)
		};
		const basis = random(3);

		if (basis === 1) {
			return { ...common, basis: RUNNING_TOTAL };
		}
		if (basis === 2 && index > 0) {
			return { ...common, basis: PRIOR_TAX, basisRateCodes: [`R${random(index)}`] };
		}

		return { ...common, basis: NET };
	});

/** Up to thirty lines; many of them of a few units, where rounding has the least room. */
const generateDocument = (random: Random, currency: string, decimals: number, isInclusive: boolean) => {
	const rates = generateRates(random, isInclusive);
	const lines = Array.from({ length: 1 + random(30) }, (_, index): ITaxCalculatorLine => {
		const units = random(2) ? random(5) : random(10_000_000);

		return {
			key: `line-${index}`,
			amount: formatDecimalUnits(BigInt(units), decimals),
			quantity: formatDecimalUnits(BigInt(random(5_000)), 3),
			rateKeys: rates.filter(() => random(4) > 0).map((rate) => rate.key)
		};
	});

	return { currency, rates, lines };
};

const units = (amount: string, decimals: number): bigint => {
	const parsed = parseDecimalString(amount);

	expect(parsed.scale).toBe(decimals);

	return parsed.units;
};

const sum = (values: bigint[]): bigint => values.reduce((total, value) => total + value, 0n);
const size = (value: bigint): bigint => (value < 0n ? -value : value);

/** Every document of one currency, one rounding level and one price basis. */
const eachDocument = (
	isInclusive: boolean,
	check: (
		document: ITaxCalculatorDocument,
		result: ICalculatedDocumentTax,
		toUnits: (amount: string) => bigint,
		random: Random
	) => void
): void => {
	for (const { currency, decimals } of CURRENCIES) {
		for (const rounding of ROUNDINGS) {
			for (let seed = 1; seed <= DOCUMENTS; seed++) {
				const random = seeded(seed);
				const document = { ...generateDocument(random, currency, decimals, isInclusive), rounding };

				try {
					check(document, calculateDocumentTax(document), (amount) => units(amount, decimals), random);
				} catch (error) {
					error.message = `${currency}, rounded per ${rounding}, seed ${seed}: ${error.message}`;
					throw error;
				}
			}
		}
	}
};

/** What holds for every document: each total is the sum of the amounts it is made of. */
const expectSums = (result: ICalculatedDocumentTax, toUnits: (amount: string) => bigint): void => {
	for (const line of result.lines) {
		expect(sum(line.taxes.map((tax) => toUnits(tax.amount)))).toBe(toUnits(line.taxAmount));
		expect(toUnits(line.netAmount) + toUnits(line.taxAmount)).toBe(toUnits(line.grossAmount));
	}
	for (const rate of result.rates) {
		const taxes = result.lines.flatMap((line) => line.taxes.filter((tax) => tax.rateKey === rate.rateKey));

		expect(sum(taxes.map((tax) => toUnits(tax.amount)))).toBe(toUnits(rate.amount));
		expect(sum(taxes.map((tax) => toUnits(tax.baseAmount)))).toBe(toUnits(rate.baseAmount));
	}

	expect(sum(result.lines.map((line) => toUnits(line.netAmount)))).toBe(toUnits(result.netTotal));
	expect(sum(result.lines.map((line) => toUnits(line.taxAmount)))).toBe(toUnits(result.taxTotal));
	expect(sum(result.lines.map((line) => toUnits(line.grossAmount)))).toBe(toUnits(result.grossTotal));
	expect(sum(result.rates.map((rate) => toUnits(rate.amount)))).toBe(toUnits(result.taxTotal));
};

/**
 * The tax of each rate on each line, worked out another way: the chain applied step by step to a net of one, with
 * forty digits kept and the rest cut off. Good to far less than the smallest unit, which is all it is used for.
 */
const PRECISION = 10n ** 40n;
const approximateTaxes = (document: ITaxCalculatorDocument, decimals: number): Array<Map<string, bigint>> =>
	document.lines.map((line) => {
		const applied = new Map<string, bigint>();
		const entered = parseDecimalString(line.amount).units * 10n ** BigInt(decimals) * PRECISION;
		const price = entered / 10n ** BigInt(parseDecimalString(line.amount).scale);
		let total = PRECISION;

		for (const rate of document.rates) {
			if (!line.rateKeys.includes(rate.key) || rate.basis === LUMP_SUM || !('rate' in rate)) {
				continue;
			}
			const named =
				rate.basis === PRIOR_TAX ? (applied.get(`rate-${rate.basisRateCodes[0].slice(1)}`) ?? 0n) : 0n;
			const base = rate.basis === NET ? PRECISION : rate.basis === RUNNING_TOTAL ? total : named;
			const { units: factor, scale } = parseDecimalString(rate.rate);
			const tax = (base * factor) / 10n ** BigInt(scale);

			applied.set(rate.key, tax);
			total += tax;
		}

		const net = document.rates[0].isInclusive ? (price * PRECISION) / total : price;

		return new Map([...applied].map(([key, tax]) => [key, (tax * net) / PRECISION]));
	});

/** How far, in forty-digit units, a sum of cut-off taxes may be from the true one: a millionth of a cent. */
const SLACK = PRECISION / 1_000_000n;

describe('prices that include tax, over generated documents', () => {
	it('come apart into nets and taxes that add up to the entered prices', () => {
		eachDocument(true, (document, result, toUnits) => {
			expectSums(result, toUnits);
			result.lines.forEach((line, index) => {
				expect(line.grossAmount).toBe(document.lines[index].amount);
			});
			expect(toUnits(result.netTotal) + toUnits(result.taxTotal)).toBe(
				sum(document.lines.map((line) => toUnits(line.amount)))
			);
		});
	});

	it('never hold a tax below zero, nor taxes above the price', () => {
		eachDocument(true, (_, result, toUnits) => {
			for (const line of result.lines) {
				expect(line.taxes.every((tax) => toUnits(tax.amount) >= 0n)).toBe(true);
				expect(toUnits(line.netAmount) >= 0n).toBe(true);
				expect(toUnits(line.taxAmount) <= toUnits(line.grossAmount)).toBe(true);
			}
		});
	});

	it('hold the rounded tax of the line, or of the rate over the document unless a line is full', () => {
		eachDocument(true, (document, result, toUnits) => {
			const exact = approximateTaxes(document, result.decimals);
			const isRounded = (amount: bigint, value: bigint) =>
				size(amount * PRECISION - value) <= PRECISION / 2n + SLACK;

			if (document.rounding === 'LINE') {
				result.lines.forEach((line, index) => {
					expect(isRounded(toUnits(line.taxAmount), sum([...exact[index].values()]))).toBe(true);
				});
				return;
			}

			for (const rate of result.rates) {
				const value = sum(exact.map((taxes) => taxes.get(rate.rateKey) ?? 0n));
				// A cent is given up only when every line that owes the rate anything is taxed up to its price.
				const isFull = result.lines
					.filter((_, index) => exact[index].get(rate.rateKey) > 0n)
					.every((line) => toUnits(line.netAmount) === 0n);

				expect(isRounded(toUnits(rate.amount), value) || isFull).toBe(true);
				// A document's tax is lowered when it does not fit, never raised.
				expect(toUnits(rate.amount) * PRECISION <= value + PRECISION / 2n + SLACK).toBe(true);
			}
		});
	});

	it('are the same whatever order the rates are given in, and mirrored on a credit', () => {
		eachDocument(true, (document, result, toUnits) => {
			const credit = calculateDocumentTax({
				...document,
				rates: [...document.rates].reverse(),
				lines: document.lines.map((line) => ({ ...line, amount: `-${line.amount}` }))
			});

			expect(credit.lines.map((line) => line.taxes.map((tax) => -toUnits(tax.amount)))).toEqual(
				result.lines.map((line) => line.taxes.map((tax) => toUnits(tax.amount)))
			);
		});
	});
});

describe('taxes added to prices, over generated documents', () => {
	it('add up, and leave the entered amounts as the nets', () => {
		eachDocument(false, (document, result, toUnits) => {
			expectSums(result, toUnits);
			expect(result.lines.map((line) => line.netAmount)).toEqual(document.lines.map((line) => line.amount));
		});
	});

	it('come to the rounded tax of each rate over the document, within a unit of each line’s own', () => {
		eachDocument(false, (document, result, toUnits) => {
			if (document.rounding === 'LINE') {
				return;
			}

			const exact = approximateTaxes(document, result.decimals);

			for (const rate of result.rates) {
				const value = sum(exact.map((taxes) => taxes.get(rate.rateKey) ?? 0n));

				expect(size(toUnits(rate.amount) * PRECISION - value) <= PRECISION / 2n + SLACK).toBe(true);
			}
			result.lines.forEach((line, index) => {
				for (const tax of line.taxes) {
					const value = exact[index].get(tax.rateKey);

					expect(size(toUnits(tax.amount) * PRECISION - value) < PRECISION + SLACK).toBe(true);
				}
			});
		});
	});

	it('spread a lump sum to the last unit, and charge no line below zero', () => {
		eachDocument(false, (document, _, toUnits, random) => {
			const lumpSum = formatDecimalUnits(
				BigInt(random(2) ? random(20) : random(100_000)),
				CURRENCIES.find(({ currency }) => currency === document.currency).decimals
			);
			const result = calculateDocumentTax({
				...document,
				rates: [
					{
						key: 'fee',
						priority: 0,
						isInclusive: false,
						basis: LUMP_SUM,
						amount: lumpSum,
						amountCurrency: document.currency,
						distributionKey: random(2) ? 'NET' : 'QUANTITY'
					},
					...document.rates
				],
				lines: document.lines.map((line) => ({ ...line, rateKeys: ['fee', ...line.rateKeys] }))
			});
			const parts = result.lines.map((line) => toUnits(line.taxes[0].amount));

			expect(sum(parts)).toBe(toUnits(lumpSum));
			expect(parts.every((part) => part >= 0n)).toBe(true);
			expectSums(result, toUnits);
		});
	});
});

describe('the organization’s currency, over generated documents', () => {
	it('holds the converted total of the taxes, with no tax below zero', () => {
		eachDocument(true, (_, result, _toUnits, random) => {
			for (const organization of CURRENCIES) {
				const exchangeRate = formatDecimalUnits(BigInt(1 + random(2_000_000_000)), 10 - random(8));
				const twins = organizationCurrencyTwins(result, {
					organizationCurrency: organization.currency,
					exchangeRate
				});
				const amounts = twins.taxes.map((tax) => units(tax.organizationAmount, organization.decimals));

				expect(sum(amounts)).toBe(units(twins.organizationTaxTotal, organization.decimals));
				expect(amounts.every((amount) => amount >= 0n)).toBe(true);
			}
		});
	});
});
