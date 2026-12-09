/**
 * What the order confirmation email says about an order. `@gauzy/core` is doubled at the module boundary for the
 * reason the package's other suites state (its barrel boots the whole application graph); the decimal kernel and its
 * rounding are the real ones.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
	...jest.requireActual('@gauzy/core/src/lib/money/rounding')
}));

import { LanguagesEnum } from '@gauzy/contracts';
import { OrderLineKind } from '../order.types';
import {
	confirmationLanguageOf,
	customerNameOf,
	formatOrderAmount,
	formatOrderQuantity,
	orderConfirmationContent
} from './order-confirmation.content';

/** One line of a breakdown, as the totals service answers it. */
function figures(title: string, quantity: string, subtotal: string, kind = OrderLineKind.ITEM) {
	return {
		line: { title, kind } as never,
		quantity,
		unitPrice: '0',
		subtotal,
		discount: '0',
		tax: '0',
		total: subtotal
	};
}

/** A breakdown's exact totals, every column zero but the ones stated. */
function totals(stated: Record<string, string>) {
	const zero = {
		itemSubtotal: '0',
		itemDiscountTotal: '0',
		itemTaxTotal: '0',
		shippingSubtotal: '0',
		shippingDiscountTotal: '0',
		shippingTaxTotal: '0',
		discountTotal: '0',
		taxTotal: '0',
		grandTotal: '0',
		creditTotal: '0',
		paidTotal: '0',
		refundedTotal: '0',
		outstandingTotal: '0'
	};
	return { ...zero, ...stated };
}

const ORDER = {
	number: 'SO-1042',
	placedAt: new Date('2026-11-28T10:00:00Z'),
	currency: 'EUR',
	currencyDecimals: 2
};

describe('confirmationLanguageOf', () => {
	it('writes in the language of the locale the buyer placed the order in', () => {
		expect(confirmationLanguageOf('bg')).toBe(LanguagesEnum.BULGARIAN);
		expect(confirmationLanguageOf('fr-FR')).toBe(LanguagesEnum.FRENCH);
		expect(confirmationLanguageOf('pt_BR')).toBe(LanguagesEnum.PORTUGUESE);
		expect(confirmationLanguageOf('HE')).toBe(LanguagesEnum.HEBREW);
	});

	it('falls back to the language of the user who sends it, then to English', () => {
		expect(confirmationLanguageOf(undefined, 'ru')).toBe(LanguagesEnum.RUSSIAN);
		expect(confirmationLanguageOf('sw-KE', 'de')).toBe(LanguagesEnum.GERMAN);
		expect(confirmationLanguageOf('sw-KE', 'xx')).toBe(LanguagesEnum.ENGLISH);
		expect(confirmationLanguageOf(null, null)).toBe(LanguagesEnum.ENGLISH);
	});
});

describe('formatOrderAmount and formatOrderQuantity', () => {
	it('write an amount with the currency decimals, as the language writes it', () => {
		expect(formatOrderAmount('1250.5', 2, 'en')).toBe('1,250.50');
		expect(formatOrderAmount('1250.5', 0, 'en')).toBe('1,251');
		expect(formatOrderAmount('12.345', 3, 'en')).toBe('12.345');
		expect(formatOrderAmount('1250.5', 2, 'de')).toBe('1.250,50');
		expect(formatOrderAmount('-1250.5', 2, 'en')).toBe('-1,250.50');
	});

	it('write an amount from its decimal text, so a large one keeps its exact cent', () => {
		expect(formatOrderAmount('90071992547409.01', 2, 'en')).toBe('90,071,992,547,409.01');
		expect(formatOrderAmount('90071992547409.010000', 2, 'de')).toBe('90.071.992.547.409,01');
		expect(formatOrderQuantity('12345678901234.000001', 'en')).toBe('12,345,678,901,234.000001');
	});

	it('write a quantity without trailing zeros', () => {
		expect(formatOrderQuantity('2.000000', 'en')).toBe('2');
		expect(formatOrderQuantity('1.5', 'en')).toBe('1.5');
		expect(formatOrderQuantity('1.5', 'fr')).toBe('1,5');
	});
});

describe('customerNameOf', () => {
	it('greets the contact named on the billing address first', () => {
		expect(customerNameOf({ contactName: 'Marie Martin', firstName: 'M.', company: 'Acme' })).toBe('Marie Martin');
	});

	it('then the first and last name, then the company', () => {
		expect(customerNameOf({ firstName: 'Marie', lastName: 'Martin', company: 'Acme' })).toBe('Marie Martin');
		expect(customerNameOf({ firstName: 'Marie' })).toBe('Marie');
		expect(customerNameOf({ contactName: '  ', company: 'Acme' })).toBe('Acme');
	});

	it('greets nobody by name when the order has no billing address or it names nobody', () => {
		expect(customerNameOf(null)).toBeNull();
		expect(customerNameOf({})).toBeNull();
	});
});

describe('orderConfirmationContent', () => {
	it('lists each line bought with its quantity and amount, then the totals the invoice states', () => {
		const content = orderConfirmationContent(
			ORDER,
			{
				lines: [figures('Oak desk', '2', '640'), figures('Desk lamp', '1', '35.5')],
				exactTotals: totals({
					itemSubtotal: '675.5',
					discountTotal: '15.5',
					shippingSubtotal: '9.9',
					taxTotal: '132',
					shippingTaxTotal: '1.98',
					grandTotal: '803.88'
				})
			},
			'en',
			'Marie Martin'
		);

		expect(content).toEqual({
			orderNumber: 'SO-1042',
			placedAt: ORDER.placedAt,
			customerName: 'Marie Martin',
			currency: 'EUR',
			lines: [
				{ title: 'Oak desk', quantity: '2', amount: '640.00' },
				{ title: 'Desk lamp', quantity: '1', amount: '35.50' }
			],
			subtotal: '675.50',
			discount: '15.50',
			shipping: '9.90',
			// The item tax and the delivery tax together, as the invoice the order issues states them
			tax: '133.98',
			total: '803.88'
		});
	});

	it('leaves out headings, notes and lines with nothing bought', () => {
		const content = orderConfirmationContent(
			ORDER,
			{
				lines: [
					figures('Furniture', '0', '0', OrderLineKind.SECTION),
					figures('Oak desk', '1', '320'),
					figures('Gift wrapped', '0', '0', OrderLineKind.NOTE),
					figures('Chair (removed)', '0', '0')
				],
				exactTotals: totals({ itemSubtotal: '320', grandTotal: '320' })
			},
			'en'
		);

		expect(content.lines).toEqual([{ title: 'Oak desk', quantity: '1', amount: '320.00' }]);
	});

	it('states no discount and no delivery for an order without them, and greets nobody unnamed', () => {
		const content = orderConfirmationContent(
			{ ...ORDER, placedAt: undefined },
			{
				lines: [figures('Oak desk', '1', '320')],
				exactTotals: totals({ itemSubtotal: '320', grandTotal: '320' })
			},
			'en'
		);

		expect(content).toEqual(
			expect.objectContaining({ discount: null, shipping: null, customerName: null, placedAt: null, tax: '0.00' })
		);
	});
});
