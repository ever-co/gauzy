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
	it('reads a term the way people write it, and has nothing to send while nothing changed', () => {
		const term = vendorTerm({ overReceiptTolerancePercent: '0.100000' });
		const read = valuesOf(term);
		expect(read).toMatchObject({
			price: '0.9',
			minQuantity: '100',
			packSize: '12',
			discountPercent: '5',
			tolerancePercent: '10'
		});
		expect(changedTermInput(read, term)).toEqual({});
		// The same value, spelled another way.
		expect(changedTermInput({ ...read, price: '0,90', priority: ' 100' }, term)).toEqual({});
	});

	it('sends of a changed term only what changed, and null for a field that was emptied', () => {
		const term = vendorTerm();
		const typed = { ...valuesOf(term), price: '0,95', packLabel: '', leadTimeDays: '7', code: 'A-4' };
		expect(changedTermInput(typed, term)).toEqual({
			unitCost: '0.95',
			packLabel: null,
			leadTimeDays: 7,
			vendorProductCode: 'A-4'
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
