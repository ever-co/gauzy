import {
	categoryErrors,
	categoryDraft,
	categoryInput,
	changedMembers,
	clashes,
	dayOf,
	ITaxPartDraft,
	ITaxRateDraft,
	newPart,
	partErrors,
	partListError,
	partsInput,
	rateDraft,
	rateErrors,
	rateInput,
	regimeDraft,
	regimeErrors,
	regimeInput,
	samePartsInput,
	statedMembers,
	zoneIsReachable
} from './tax-drafts';
import { ITaxRate, ITaxRatePart } from './tax-ui.models';

const rate = (overrides: Partial<ITaxRate> = {}): ITaxRate => ({
	id: 'rate-1',
	name: 'Québec sales tax',
	code: 'CA-QC-QST',
	taxCategoryId: 'category-1',
	rate: '0.099750',
	amountType: 'PERCENT',
	direction: 'SALE',
	isCompound: false,
	isInclusive: null,
	isDefault: false,
	priority: 1,
	countryCode: 'CA',
	provinceCode: 'QC',
	startsAt: '2026-01-01T00:00:00.000Z',
	endsAt: null,
	...overrides
});

const part = (overrides: Partial<ITaxPartDraft> = {}): ITaxPartDraft => ({ ...newPart(), ...overrides });

describe('the drafts of the tax forms', () => {
	describe('a rate', () => {
		it('is a percentage in the form and the fraction it was in the API', () => {
			const draft = rateDraft(rate());
			expect(draft).toMatchObject({ percent: 9.975, startsOn: '2026-01-01', endsOn: '', inclusion: 'REGION' });
			expect(rateInput(draft)).toMatchObject({
				rate: 0.09975,
				isInclusive: null,
				countryCode: 'CA',
				provinceCode: 'QC',
				postalCodePattern: null,
				startsAt: '2026-01-01T00:00:00.000Z',
				endsAt: null
			});
		});

		it.each([
			[true, 'INCLUDED'],
			[false, 'EXCLUDED'],
			[null, 'REGION']
		])('keeps "prices include the tax" = %p apart from the other two', (isInclusive, inclusion) => {
			const draft = rateDraft(rate({ isInclusive }));
			expect(draft.inclusion).toBe(inclusion);
			expect(rateInput(draft).isInclusive).toBe(isInclusive);
		});

		it('of a fixed amount names no percentage', () => {
			expect(rateInput({ ...rateDraft(rate()), amountType: 'FIXED' }).rate).toBe(0);
		});

		const check = (change: Partial<ITaxRateDraft>) => rateErrors({ ...rateDraft(rate()), ...change });

		it('is refused before the API would refuse it', () => {
			expect(check({})).toEqual({});
			expect(check({ name: '  ' })).toEqual({ name: 'TAX_ENGINE.ERRORS.REQUIRED' });
			expect(check({ taxCategoryId: null })).toEqual({ taxCategoryId: 'TAX_ENGINE.ERRORS.REQUIRED' });
			for (const percent of [null, -1, 8.12345]) {
				expect(check({ percent })).toEqual({ percent: 'TAX_ENGINE.ERRORS.PERCENT' });
			}
			for (const priority of [null, -1, 1.5]) {
				expect(check({ priority })).toEqual({ priority: 'TAX_ENGINE.ERRORS.PRIORITY' });
			}
			expect(check({ endsOn: '2026-01-01' })).toEqual({ endsOn: 'TAX_ENGINE.ERRORS.WINDOW' });
			expect(check({ postalCodePattern: '10[0-9' })).toEqual({
				postalCodePattern: 'TAX_ENGINE.ERRORS.PATTERN'
			});
		});

		it('may be zero, which is how a supply is zero-rated', () => {
			expect(check({ percent: 0 })).toEqual({});
		});

		it('names the parts when one of them is wrong', () => {
			expect(check({ parts: [part({ base: 0 })] })).toEqual({ parts: 'TAX_ENGINE.ERRORS.PARTS' });
		});
	});

	describe('the parts of a rate', () => {
		const stored: ITaxRatePart = {
			sequence: 1,
			partType: 'TAX',
			factorPercent: '100.000000',
			baseFactor: '0.300000',
			amountType: 'PERCENT',
			postingKey: 'vat-reduced',
			metadata: { origin: 'pack' }
		};

		it('are read in the order they are applied', () => {
			const { parts } = rateDraft(rate(), [
				{ ...stored, sequence: 2, label: 'second' },
				{ ...stored, sequence: 1, label: 'first' }
			]);
			expect(parts.map(({ label }) => label)).toEqual(['first', 'second']);
		});

		it('are written with their place in the list, the taxed share as a fraction, and what the form does not show', () => {
			const { parts } = rateDraft(rate(), [stored]);
			expect(parts[0]).toMatchObject({ share: 100, base: 30 });
			expect(partsInput([parts[0], { ...parts[0], label: ' Local ' }])).toEqual([
				{
					sequence: 1,
					partType: 'TAX',
					factorPercent: 100,
					baseFactor: 0.3,
					amountType: 'PERCENT',
					fixedAmount: null,
					fixedCurrency: null,
					postingKey: 'vat-reduced',
					label: null,
					metadata: { origin: 'pack' }
				},
				expect.objectContaining({ sequence: 2, label: 'Local' })
			]);
		});

		it('drop the fixed amount of a part that is a share again', () => {
			const [input] = partsInput([part({ fixedAmount: 2, fixedCurrency: 'CAD' })]);
			expect(input).toMatchObject({ fixedAmount: null, fixedCurrency: null });
		});

		it('are the same when nothing the API stores differs', () => {
			expect(samePartsInput([part()], [part({ fixedAmount: 3 })])).toBe(true);
			expect(samePartsInput([part()], [part({ share: 99 })])).toBe(false);
			expect(samePartsInput([part({ label: 'a' }), part()], [part(), part({ label: 'a' })])).toBe(false);
		});

		it('need shares that come to 100% on each side they use', () => {
			expect(partListError([], 'PERCENT')).toBeNull();
			expect(partListError([part({ share: 60 }), part({ share: 40 })], 'PERCENT')).toBeNull();
			expect(partListError([part(), part({ share: -100 })], 'PERCENT')).toBeNull();
			expect(partListError([part({ share: 60 })], 'PERCENT')).toBe('TAX_ENGINE.ERRORS.POSITIVE_SHARES');
			expect(partListError([part(), part({ share: -50 })], 'PERCENT')).toBe('TAX_ENGINE.ERRORS.NEGATIVE_SHARES');
		});

		it('that only state the taxable base are left out of the sum', () => {
			expect(partListError([part(), part({ partType: 'BASE', share: 50 })], 'PERCENT')).toBeNull();
		});

		it('of a fixed rate include a fixed amount', () => {
			expect(partListError([], 'FIXED')).toBe('TAX_ENGINE.ERRORS.FIXED_PART');
			expect(partListError([part()], 'FIXED')).toBe('TAX_ENGINE.ERRORS.FIXED_PART');
			expect(
				partListError([part({ amountType: 'FIXED', fixedAmount: 2, fixedCurrency: 'CAD' })], 'FIXED')
			).toBeNull();
		});

		it('are checked field by field', () => {
			expect(partErrors(part())).toEqual({});
			expect(partErrors(part({ share: 0, base: null }))).toEqual({
				share: 'TAX_ENGINE.ERRORS.SHARE',
				base: 'TAX_ENGINE.ERRORS.BASE'
			});
			expect(partErrors(part({ amountType: 'FIXED' }))).toEqual({
				fixedAmount: 'TAX_ENGINE.ERRORS.FIXED_AMOUNT',
				fixedCurrency: 'TAX_ENGINE.ERRORS.CURRENCY'
			});
		});
	});

	it('a category and a regime need a code, and a regime a rate', () => {
		expect(categoryErrors(categoryDraft())).toEqual({
			name: 'TAX_ENGINE.ERRORS.REQUIRED',
			code: 'TAX_ENGINE.ERRORS.REQUIRED'
		});
		expect(regimeErrors(regimeDraft())).toEqual({
			name: 'TAX_ENGINE.ERRORS.REQUIRED',
			code: 'TAX_ENGINE.ERRORS.REQUIRED',
			rateIds: 'TAX_ENGINE.ERRORS.REGIME_RATES'
		});
	});

	it('a write names only what an edit changed, and a creation only what was filled in', () => {
		const before = categoryInput({ id: 'c', name: 'Standard', code: 'STD', description: 'x', isDefault: false });
		const after = categoryInput({ id: 'c', name: 'Standard', code: 'STD', description: ' ', isDefault: false });
		expect(changedMembers(before, after)).toEqual({ description: null });
		expect(statedMembers(after)).toEqual({ name: 'Standard', code: 'STD', isDefault: false });
		expect(statedMembers(regimeInput(regimeDraft()))).not.toHaveProperty('countryCode');
	});

	it('reads a day in UTC, wherever the browser is', () => {
		expect(dayOf('2026-07-01T00:00:00.000Z')).toBe('2026-07-01');
		expect(dayOf('2026-06-30T23:59:59.000Z')).toBe('2026-06-30');
		expect([dayOf(null), dayOf('nonsense')]).toEqual(['', '']);
	});

	it('knows the places the API can match', () => {
		const zone = (countryCode: string | null, provinceCode = '', postalCodePattern = '', regionId = null) =>
			zoneIsReachable({ countryCode, provinceCode, postalCodePattern, regionId });
		expect(zone('CA')).toBe(true);
		expect(zone('CA', 'QC')).toBe(true);
		expect(zone('CA', 'QC', 'H.*')).toBe(true);
		expect(zone(null)).toBe(false);
		expect(zone(null, 'QC')).toBe(false);
		expect(zone('CA', '', 'H.*')).toBe(false);
	});

	it('two rates clash on a shared code only on the same side and in windows that meet', () => {
		expect(clashes(rate(), rate({ id: 'rate-2' }))).toBe(true);
		expect(clashes(rate(), rate({ id: 'rate-2', code: 'OTHER' }))).toBe(false);
		expect(clashes(rate({ code: null }), rate({ id: 'rate-2', code: null }))).toBe(false);
		expect(clashes(rate(), rate({ id: 'rate-2', direction: 'PURCHASE' }))).toBe(false);
		expect(clashes(rate(), rate({ id: 'rate-2', direction: 'BOTH' }))).toBe(true);
		const ended = rate({ id: 'rate-2', startsAt: null, endsAt: '2026-01-01T00:00:00.000Z' });
		expect(clashes(rate(), ended)).toBe(false);
	});
});
