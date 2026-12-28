import { vendorTerm } from '../../testing/fixtures';
import { changedTermInput, emptyTerm, newTermInput, termProblems, TermValues, valuesOf } from './vendor-term-values';

const values = (change: Partial<TermValues> = {}): TermValues => ({
	...emptyTerm(),
	vendorId: 'vendor-1',
	variantId: 'variant-a',
	currency: 'EUR',
	price: '0,90',
	...change
});

describe('vendor term values', () => {
	it('reads a term the way people write it, and writes the same values back', () => {
		const read = valuesOf(vendorTerm({ overReceiptTolerancePercent: '0.100000' }));
		expect(read).toMatchObject({
			price: '0.9',
			minQuantity: '100',
			packSize: '12',
			discountPercent: '5',
			tolerancePercent: '10'
		});
		expect(changedTermInput(read)).toEqual({
			unitCost: '0.9',
			minQuantity: '100',
			packSize: '12',
			packLabel: 'case',
			discountPercent: '0.05',
			leadTimeDays: 5,
			overReceiptTolerancePercent: '0.1',
			priority: 100,
			vendorProductCode: null,
			vendorProductName: null,
			status: 'ACTIVE'
		});
	});

	it('leaves out of a new term what was left empty', () => {
		expect(newTermInput(values())).toEqual({
			vendorId: 'vendor-1',
			variantId: 'variant-a',
			currency: 'EUR',
			unitCost: '0.9',
			minQuantity: '0',
			priority: 100,
			status: 'ACTIVE'
		});
	});

	it('states the price of a pack as such, and leaves the unit price to the API', () => {
		const input = newTermInput(values({ pricePer: 'PACK', price: '10.80', packSize: '12' }));
		expect(input).toMatchObject({ packPrice: '10.8', packSize: '12' });
		expect(input).not.toHaveProperty('unitCost');
	});

	it('takes a complete term', () => {
		expect([...termProblems(values())]).toEqual([]);
	});

	it.each([
		[{ vendorId: null }, 'required'],
		[{ price: '' }, 'price'],
		[{ price: '-1' }, 'price'],
		[{ minQuantity: 'many' }, 'minQuantity'],
		[{ packSize: '0' }, 'packSize'],
		[{ pricePer: 'PACK' as const }, 'packSize'],
		[{ discountPercent: '101' }, 'discount'],
		[{ leadTimeDays: '1.5' }, 'leadTime'],
		[{ tolerancePercent: 'x' }, 'tolerance'],
		[{ priority: '' }, 'priority']
	])('finds what is wrong in %p', (change, problem) => {
		expect([...termProblems(values(change))]).toEqual([problem]);
	});
});
