/**
 * The kernel barrel boots the whole application graph; the migration reads only the dialect helpers, so the
 * barrel is the helpers' own module here.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { COMMERCE_CATALOGUE } from '@gauzy/core/src/lib/feature/commerce-feature-catalogue';
import { SeedPricingRulesFeature1791000023105 } from './migrations/1791000023105-SeedPricingRulesFeature';
import { IStoredToggle, PricingFeatureDatabase, testDialects } from './testing/pricing-feature-database';

const PRICING_FEATURE = '00000000-0000-4000-8000-0000000f0001';
const RULES_FEATURE_FROM_CORE_SEED = '00000000-0000-4000-8000-0000000f0002';
/** Acme and Willow have no toggle of the code; Elm is soft-deleted. */
const ACME = '00000000-0000-4000-8000-00000000a001';
const WILLOW = '00000000-0000-4000-8000-00000000e001';
const ELM = '00000000-0000-4000-8000-00000000f001';
const ACME_PRICING_TOGGLE = '00000000-0000-4000-8000-0000000c0001';
/** On a fresh installation, the toggles an administrator stored on the core row: Acme switched the rules on. */
const ACME_RULES_TOGGLE = '00000000-0000-4000-8000-0000000c0002';
const ACME_RULES_ORGANIZATION_TOGGLE = '00000000-0000-4000-8000-0000000c0003';
const ACME_ORGANIZATION = '00000000-0000-4000-8000-00000000a011';

describe.each(testDialects())('SeedPricingRulesFeature1791000023105 on %s', (dialect) => {
	let database: PricingFeatureDatabase;

	const rulesRows = async () => (await database.features()).filter((row) => row['code'] === 'FEATURE_PRICING_RULES');

	const rulesTogglesOf = async (tenantId: string): Promise<IStoredToggle[]> => {
		const featureIds = (await rulesRows()).map((row) => row['id']);
		return (await database.toggles()).filter(
			(row) => row.tenantId === tenantId && featureIds.includes(row.featureId)
		);
	};

	const runUp = async () => await database.migrate(new SeedPricingRulesFeature1791000023105(), 'up');

	beforeEach(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		database = await PricingFeatureDatabase.open(dialect);
		await database.addTenant(ACME);
		await database.addTenant(WILLOW);
		await database.addTenant(ELM, '2026-01-01 00:00:00');
		await database.addFeature(PRICING_FEATURE, 'FEATURE_PRICING');
		await database.addToggle(ACME_PRICING_TOGGLE, ACME, PRICING_FEATURE, true);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await database?.close();
	});

	it('writes the catalogue row an existing installation lacks, as the core catalogue states it', async () => {
		await runUp();

		const catalogued = COMMERCE_CATALOGUE.find((entry) => entry.code === 'FEATURE_PRICING_RULES');
		const rows = await rulesRows();

		expect(rows).toHaveLength(1);
		expect(rows[0]).toEqual(
			expect.objectContaining({
				name: catalogued?.name,
				description: catalogued?.description,
				image: catalogued?.image,
				link: catalogued?.link,
				status: catalogued?.status,
				icon: catalogued?.icon
			})
		);
	});

	it('gives every live tenant a disabled tenant-wide toggle, so Settings shows the code off as the gate reads it', async () => {
		await runUp();

		for (const tenantId of [ACME, WILLOW]) {
			const toggles = await rulesTogglesOf(tenantId);
			expect(toggles.map((row) => [row.organizationId, row.isEnabled])).toEqual([[null, false]]);
		}
		expect(await rulesTogglesOf(ELM)).toEqual([]);
	});

	it('leaves the toggles of the other codes alone', async () => {
		await runUp();

		const pricing = (await database.toggles()).filter((row) => row.featureId === PRICING_FEATURE);
		expect(pricing.map((row) => [row.id, row.isEnabled])).toEqual([[ACME_PRICING_TOGGLE, true]]);
	});

	describe('on a fresh installation, where the core seed wrote the row and an administrator switched it on', () => {
		beforeEach(async () => {
			await database.addFeature(RULES_FEATURE_FROM_CORE_SEED, 'FEATURE_PRICING_RULES');
			await database.addToggle(ACME_RULES_TOGGLE, ACME, RULES_FEATURE_FROM_CORE_SEED, true);
			await database.addToggle(ACME_RULES_ORGANIZATION_TOGGLE, ACME, RULES_FEATURE_FROM_CORE_SEED, true, {
				organizationId: ACME_ORGANIZATION
			});
		});

		it('writes no second row and keeps the stored toggles, twice over', async () => {
			await runUp();
			await runUp();

			expect((await rulesRows()).map((row) => row['id'])).toEqual([RULES_FEATURE_FROM_CORE_SEED]);
			const acme = await rulesTogglesOf(ACME);
			expect(acme.map((row) => [row.id, row.isEnabled]).sort()).toEqual([
				[ACME_RULES_TOGGLE, true],
				[ACME_RULES_ORGANIZATION_TOGGLE, true]
			]);
			expect((await rulesTogglesOf(WILLOW)).map((row) => row.isEnabled)).toEqual([false]);
		});

		it('keeps the core row and every toggle on the way down', async () => {
			await runUp();
			const features = await database.features();
			const toggles = await database.toggles();

			await database.migrate(new SeedPricingRulesFeature1791000023105(), 'down');

			expect(await database.features()).toEqual(features);
			expect(await database.toggles()).toEqual(toggles);
			expect((await rulesTogglesOf(ACME)).map((row) => row.id).sort()).toEqual([
				ACME_RULES_TOGGLE,
				ACME_RULES_ORGANIZATION_TOGGLE
			]);
		});
	});
});
