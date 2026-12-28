import { RoundingMode } from '@gauzy/contracts';
import {
	DEFAULT_ROUNDING_STRATEGY_KEY,
	HalfUpRoundingStrategy,
	Money,
	RoundingStrategy,
	roundingStrategies
} from '@gauzy/core';
import { distributeLumpSum, roundApart, roundTogether, taxableAmounts } from './distribution';
import { IExactFraction, toFraction } from './exact-fraction';
import { roundPayableTotal, roundToUnits } from './rounding';

const exact = (...values: string[]): IExactFraction[] => values.map((value) => toFraction(value));
const third: IExactFraction = { numerator: 1n, denominator: 3n };
const sixth: IExactFraction = { numerator: 1n, denominator: 6n };

describe('rounding an exact value to units', () => {
	it('rounds half away from zero, and only an exact half is a half', () => {
		expect(
			exact('2.5', '2.4999999999', '2.5000000001', '-2.5', '-2.4999999999', '7', '0').map(roundToUnits)
		).toEqual([3n, 2n, 3n, -3n, -2n, 7n, 0n]);
	});

	it('follows the strategy an installation selects, which still sees what lies beyond the first digit', () => {
		const toEven = new HalfUpRoundingStrategy();
		const halfEven: RoundingStrategy = {
			key: 'half-even',
			round: (amount, decimals) => toEven.round(amount, decimals, RoundingMode.HALF_EVEN),
			allocate: toEven.allocate.bind(toEven),
			roundToIncrement: toEven.roundToIncrement.bind(toEven)
		};

		roundingStrategies.register(halfEven);
		roundingStrategies.use(halfEven.key);
		try {
			expect(exact('2.5', '2.5000000001', '-2.5', '-2.5000000001').map(roundToUnits)).toEqual([2n, 3n, -2n, -3n]);
		} finally {
			roundingStrategies.use(DEFAULT_ROUNDING_STRATEGY_KEY);
		}
	});

	it('sees a half that no decimal could have added up to', () => {
		// 1/3 + 1/6 is a half; the same sum cut off after any number of digits is below it.
		expect(roundTogether([third, sixth])).toEqual([1n, 0n]);
	});
});

describe('rounding shares together', () => {
	it('gives the units left over to the largest remainders, then to the larger share, then to the earlier one', () => {
		expect(roundTogether(exact('1.2', '1.7', '1.6'))).toEqual([1n, 2n, 2n]);
		expect(roundTogether(exact('1.5', '3.5', '0.5', '1.5'))).toEqual([2n, 4n, 0n, 1n]);
		expect(roundTogether(exact('0.5', '0.5', '0.5'))).toEqual([1n, 1n, 0n]);
	});

	it('mirrors a credit', () => {
		expect(roundTogether(exact('-1.2', '-1.7', '-1.6'))).toEqual([-1n, -2n, -2n]);
	});

	it('gives a unit only to a share of the sign it is missing for', () => {
		expect(roundTogether(exact('2.7', '-1.1'))).toEqual([3n, -1n]);
		// The credit has the largest remainder of the three, and one more unit is missing for the charges.
		expect(roundTogether(exact('0.6', '0.6', '-0.7'))).toEqual([1n, 0n, 0n]);
	});

	it('passes over a share without room, and gives up a unit nobody has room for', () => {
		expect(roundTogether(exact('0.9', '0.8'), [0n, 5n])).toEqual([0n, 2n]);
		expect(roundTogether(exact('0.9', '0.8'), [0n, 1n])).toEqual([0n, 1n]);
	});
});

describe('spreading a lump sum', () => {
	it('puts the remainder on the last line that has a share', () => {
		expect(distributeLumpSum(1000n, exact('100', '100', '100'))).toEqual([333n, 333n, 334n]);
		expect(distributeLumpSum(2000n, exact('100', '100', '100'))).toEqual([667n, 667n, 666n]);
		expect(distributeLumpSum(1000n, exact('1', '1', '1', '0'))).toEqual([333n, 333n, 334n, 0n]);
	});

	it('follows fractional weights', () => {
		expect(distributeLumpSum(1000n, exact('0.5', '1.5', '2'))).toEqual([125n, 375n, 500n]);
	});

	it('never charges a line below zero to make up for the others', () => {
		// Ten shares of half a cent round up to ten cents; the lump sum is five.
		const parts = distributeLumpSum(5n, exact(...Array.from({ length: 10 }, () => '1')));

		expect(parts).toEqual([1n, 1n, 1n, 1n, 1n, 0n, 0n, 0n, 0n, 0n]);
	});

	it('shares equally when no line weighs anything, and nothing when there is no line', () => {
		expect(distributeLumpSum(100n, exact('0', '0'))).toEqual([50n, 50n]);
		expect(distributeLumpSum(100n, [])).toEqual([]);
	});

	it('leaves out a line below zero, unless all of them are', () => {
		expect(distributeLumpSum(900n, exact('100', '-50', '200'))).toEqual([300n, 0n, 600n]);
		expect(distributeLumpSum(-900n, exact('-100', '-200'))).toEqual([-300n, -600n]);
	});
});

describe('rounding shares apart', () => {
	it('puts what is missing on the last share that is not zero', () => {
		expect(roundApart(10n, exact('3.3', '3.3', '3.4', '0'))).toEqual([3n, 3n, 4n, 0n]);
	});

	it('fills a part up to its limit, and hands the rest to the part before it', () => {
		expect(roundApart(4n, exact('1.3', '1.3', '1'), [2n, 2n, 1n])).toEqual([1n, 2n, 1n]);
		expect(roundApart(-4n, exact('-1.3', '-1.3', '-1'), [2n, 2n, 1n])).toEqual([-1n, -2n, -1n]);
	});
});

describe('the amounts lines are taxed on after a document discount', () => {
	const euros = (...amounts: string[]) => amounts.map((amount) => Money.of(amount, 'EUR'));
	const taxed = (nets: Money[], discount: string, afterTax: boolean) =>
		taxableAmounts(nets, Money.of(discount, 'EUR'), afterTax).map((amount) => amount.amount);

	it('takes each line’s share of the discount off its net', () => {
		expect(taxed(euros('100', '50', '50'), '10', false)).toEqual(['95', '47.5', '47.5']);
	});

	it('puts the remainder on the last line, as the totals of a document do', () => {
		expect(taxed(euros('10', '10', '10'), '10', false)).toEqual(['6.67', '6.67', '6.66']);
		expect(taxed(euros('10', '10', '10', '0'), '10', false)).toEqual(['6.67', '6.67', '6.66', '0']);
	});

	it('discounts no line below zero while the discount is no larger than the nets', () => {
		// Ten shares of 0.4 cents round to nothing: the last line holds one cent of the four, the others take the rest.
		const cents = euros(...Array.from({ length: 10 }, () => '0.01'));

		expect(taxed(cents, '0.04', false)).toEqual([...Array(6).fill('0.01'), ...Array(4).fill('0')]);
		expect(taxed(cents, '0.1', false)).toEqual(Array(10).fill('0'));
	});

	it('rounds a net finer than the currency before it takes the discount off', () => {
		expect(taxed(euros('0.005', '0.005'), '0.01', false)).toEqual(['0', '0.01']);
		expect(taxed(euros('0.005', '9.994'), '0', true)).toEqual(['0.01', '9.99']);
	});

	it('takes the lines to zero, and no further, when all of their nets rounds to more than they do', () => {
		expect(taxed(euros('0.014', '0.014'), '0.028', false)).toEqual(['0', '0']);
		expect(taxed(euros('-0.014', '-0.014'), '-0.028', false)).toEqual(['0', '0']);
		// A line that rounds to nothing still holds a part of what is discounted.
		expect(taxed(euros('0.014', '0.004'), '0.018', false)).toEqual(['0', '0']);
		expect(taxed(euros('0.004', '0.004'), '0.008', false)).toEqual(['0', '0']);
		// The credit beside the charges is not theirs to be discounted, and stays as it is.
		expect(taxed(euros('0.014', '-5', '0.014'), '0.028', false)).toEqual(['0', '-5', '0']);
	});

	it('leaves no line below zero for any discount within nets finer than the currency', () => {
		const below: string[] = [];

		for (let first = 0; first <= 20; first += 2) {
			for (let second = 0; second <= 20; second += 2) {
				for (let discount = 0; discount <= first + second; discount++) {
					const [one, other, off] = [first, second, discount].map((mills) => (mills / 1000).toFixed(3));
					const charge = taxed(euros(one, other), off, false);
					const credit = taxed(euros(`-${one}`, `-${other}`), `-${off}`, false);

					if ([...charge, ...credit.map((amount) => String(-amount))].some((amount) => Number(amount) < 0)) {
						below.push(`${one} and ${other} less ${off}: ${charge}, as a credit ${credit}`);
					}
				}
			}
		}

		expect(below).toEqual([]);
	});

	it('takes the whole of a discount that is larger than the nets', () => {
		expect(taxed(euros('10', '20'), '33', false)).toEqual(['-1', '-2']);
		expect(taxed(euros('0', '0'), '3', false)).toEqual(['-1.5', '-1.5']);
		expect(taxed(euros('0.014', '0.014'), '0.029', false)).toEqual(['-0.01', '0']);
	});

	it('refuses a discount in another currency', () => {
		expect(() => taxableAmounts(euros('10'), Money.of('1', 'USD'), false)).toThrow(/^MONEY_CURRENCY_MISMATCH/);
	});

	it('refuses it as well when discounts come after tax, instead of rounding the nets to its decimals', () => {
		for (const discount of ['0', '1']) {
			expect(() => taxableAmounts(euros('5', '10.49'), Money.of(discount, 'JPY'), true)).toThrow(
				/^MONEY_CURRENCY_MISMATCH/
			);
		}
	});

	it('keeps the full nets when discounts come after tax', () => {
		expect(taxed(euros('100', '50'), '10', true)).toEqual(['100', '50']);
	});

	it('mirrors a credit, whose discount is below zero too', () => {
		expect(taxed(euros('-100', '-50'), '-10', false)).toEqual(['-93.33', '-46.67']);
	});

	it('takes nothing off a line that is below zero already', () => {
		expect(taxed(euros('100', '-20', '100'), '10', false)).toEqual(['95', '-20', '95']);
	});
});

describe('rounding the payable total', () => {
	it('answers the rounded total and one rounding row', () => {
		expect(roundPayableTotal('10.02', '0.05', 'CHF')).toEqual({ payableTotal: '10.00', roundingAmount: '-0.02' });
		expect(roundPayableTotal('10.03', '0.05', 'CHF')).toEqual({ payableTotal: '10.05', roundingAmount: '0.02' });
		expect(roundPayableTotal('-10.03', '0.05', 'CHF')).toEqual({ payableTotal: '-10.05', roundingAmount: '-0.02' });
		expect(roundPayableTotal('1234', '10', 'JPY')).toEqual({ payableTotal: '1230', roundingAmount: '-4' });
	});

	it('adds no row when nothing was rounded', () => {
		expect(roundPayableTotal('10.05', '0.05', 'CHF')).toEqual({ payableTotal: '10.05', roundingAmount: null });
	});

	it('reads an increment the way a column stores it, with zeros behind it', () => {
		expect(roundPayableTotal('10.020000', '0.050000', 'CHF')).toEqual({
			payableTotal: '10.00',
			roundingAmount: '-0.02'
		});
		expect(roundPayableTotal('1234.000000', '10.000000', 'JPY')).toEqual({
			payableTotal: '1230',
			roundingAmount: '-4'
		});
	});

	it('refuses an increment nobody can pay', () => {
		for (const increment of ['0', '-0.05', '0.005']) {
			expect(() => roundPayableTotal('10.02', increment, 'CHF')).toThrow(/^TAX_ROUNDING_INCREMENT_INVALID/);
		}
	});
});
