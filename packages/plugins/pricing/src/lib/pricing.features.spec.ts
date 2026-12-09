import { COMMERCE_CATALOGUE } from '@gauzy/core/src/lib/feature/commerce-feature-catalogue';
import { PRICING_FEATURES } from './pricing.features';

/** The contribution of one code, or nothing when the plugin does not contribute it. */
function contributionOf(code: string) {
	return PRICING_FEATURES.find((feature) => feature.code === code);
}

describe('the pricing feature contributions', () => {
	it('contributes FEATURE_PRICING_RULES, off for a new tenant, on top of both commerce modules', () => {
		const pricingRules = contributionOf('FEATURE_PRICING_RULES');

		expect(pricingRules).toEqual(
			expect.objectContaining({
				name: 'Pricing rules',
				defaultEnabled: false,
				dependsOn: ['FEATURE_PRICING', 'FEATURE_PROMOTION']
			})
		);
	});

	it('keeps the three codes it contributed before, with their defaults', () => {
		expect(PRICING_FEATURES.map((feature) => [feature.code, feature.defaultEnabled])).toEqual([
			['FEATURE_PRICING', true],
			['FEATURE_MULTI_CURRENCY', false],
			['FEATURE_PRICE_TIERS', false],
			['FEATURE_PRICING_RULES', false]
		]);
	});

	it('is listed in the catalogue both seed paths write, under the same name and off', () => {
		const contributed = contributionOf('FEATURE_PRICING_RULES');
		const catalogued = COMMERCE_CATALOGUE.find((entry) => entry.code === 'FEATURE_PRICING_RULES');

		expect(catalogued).toEqual(
			expect.objectContaining({
				name: contributed?.name,
				description: contributed?.description,
				icon: contributed?.icon,
				defaultEnabled: false
			})
		);
	});
});
