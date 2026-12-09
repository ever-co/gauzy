/**
 * The kernel barrel boots the whole application graph; the migration reads only the dialect helpers, so the
 * barrel is the helpers' own module here.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { EnableUsedCommerceSubFeatures1791000023120 } from './migrations/1791000023120-EnableUsedCommerceSubFeatures';
import { IStoredToggle, PricingFeatureDatabase, testDialects } from './testing/pricing-feature-database';

const GIFT_CARDS = '00000000-0000-4000-8000-0000000f0011';
const PRICE_TIERS = '00000000-0000-4000-8000-0000000f0012';
const MULTI_CURRENCY = '00000000-0000-4000-8000-0000000f0013';
const PRICING = '00000000-0000-4000-8000-0000000f0001';

/** Acme sells in dollars and holds a gift card, a tiered price and a euro price; it switched all three off. */
const ACME = '00000000-0000-4000-8000-00000000a001';
const ACME_ORGANIZATION = '00000000-0000-4000-8000-00000000a011';
/** Birch holds a gift card it soft-deleted and has no toggle at all. */
const BIRCH = '00000000-0000-4000-8000-00000000b001';
const BIRCH_ORGANIZATION = '00000000-0000-4000-8000-00000000b011';
/** Cedar sells in euros: a dollar price list, and untiered prices in its own currency written in lower case. */
const CEDAR = '00000000-0000-4000-8000-00000000c001';
const CEDAR_ORGANIZATION = '00000000-0000-4000-8000-00000000c011';
/** Hazel sells in euros and holds only a price and a list in its own currency, written in lower case. */
const HAZEL = '00000000-0000-4000-8000-00000000c002';
const HAZEL_ORGANIZATION = '00000000-0000-4000-8000-00000000c012';
/** Maple holds nothing and switched the three codes off. */
const MAPLE = '00000000-0000-4000-8000-00000000d001';
/** Willow holds nothing and has no toggle. */
const WILLOW = '00000000-0000-4000-8000-00000000e001';
/** Elm is soft-deleted and holds nothing. */
const ELM = '00000000-0000-4000-8000-00000000f001';

/** Sequential ids for the rows a case writes. */
function idFactory(prefix: string): () => string {
	let next = 0;
	return () => {
		next += 1;
		return `00000000-0000-4000-8000-${prefix}${String(next).padStart(12 - prefix.length, '0')}`;
	};
}

describe.each(testDialects())('EnableUsedCommerceSubFeatures1791000023120 on %s', (dialect) => {
	let database: PricingFeatureDatabase;
	const rowId = idFactory('99');
	const toggleId = idFactory('77');

	const togglesOf = async (tenantId: string, featureId: string): Promise<IStoredToggle[]> =>
		(await database.toggles()).filter((row) => row.tenantId === tenantId && row.featureId === featureId);

	const states = (rows: IStoredToggle[]) => rows.map((row) => [row.organizationId, row.isEnabled]);

	const runUp = async () => await database.migrate(new EnableUsedCommerceSubFeatures1791000023120(), 'up');

	beforeEach(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		database = await PricingFeatureDatabase.open(dialect);
		for (const tenantId of [ACME, BIRCH, CEDAR, MAPLE, WILLOW]) {
			await database.addTenant(tenantId);
		}
		await database.addFeature(GIFT_CARDS, 'FEATURE_GIFT_CARDS');
		await database.addFeature(PRICE_TIERS, 'FEATURE_PRICE_TIERS');
		await database.addFeature(MULTI_CURRENCY, 'FEATURE_MULTI_CURRENCY');
		await database.addFeature(PRICING, 'FEATURE_PRICING');
		await database.addOrganization(ACME_ORGANIZATION, ACME, 'USD');
		await database.addOrganization(BIRCH_ORGANIZATION, BIRCH, 'USD');
		await database.addOrganization(CEDAR_ORGANIZATION, CEDAR, 'EUR');
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await database?.close();
	});

	describe('with data', () => {
		beforeEach(async () => {
			const acme = { tenantId: ACME, organizationId: ACME_ORGANIZATION };
			await database.addRow('gift_card', { id: rowId(), ...acme });
			await database.addRow('product_price', { id: rowId(), ...acme, currency: 'USD', minQuantity: '10' });
			await database.addRow('product_price', { id: rowId(), ...acme, currency: 'EUR' });
			await database.addRow('gift_card', {
				id: rowId(),
				tenantId: BIRCH,
				organizationId: BIRCH_ORGANIZATION,
				deletedAt: '2026-01-01 00:00:00'
			});
			const cedar = { tenantId: CEDAR, organizationId: CEDAR_ORGANIZATION };
			await database.addRow('price_list', { id: rowId(), ...cedar, currency: 'USD' });
			await database.addRow('product_price', { id: rowId(), ...cedar, currency: 'eur' });
			await database.addTenant(HAZEL);
			await database.addOrganization(HAZEL_ORGANIZATION, HAZEL, 'EUR');
			const hazel = { tenantId: HAZEL, organizationId: HAZEL_ORGANIZATION };
			await database.addRow('price_list', { id: rowId(), ...hazel, currency: 'eur' });
			await database.addRow('product_price', { id: rowId(), ...hazel, currency: 'eur' });

			for (const featureId of [GIFT_CARDS, PRICE_TIERS, MULTI_CURRENCY, PRICING]) {
				await database.addToggle(toggleId(), ACME, featureId, false);
				await database.addToggle(toggleId(), MAPLE, featureId, false);
			}
			await database.addToggle(toggleId(), ACME, GIFT_CARDS, false, { organizationId: ACME_ORGANIZATION });
			await database.addToggle(toggleId(), ACME, PRICE_TIERS, false, { deletedAt: '2026-01-01 00:00:00' });
		});

		it('switches on every live toggle of the three codes of a tenant using all three, tenant-wide and per organization', async () => {
			await runUp();

			expect(states(await togglesOf(ACME, GIFT_CARDS))).toEqual(
				expect.arrayContaining([
					[null, true],
					[ACME_ORGANIZATION, true]
				])
			);
			const tiers = await togglesOf(ACME, PRICE_TIERS);
			expect(tiers.filter((row) => row.deletedAt === null).map((row) => row.isEnabled)).toEqual([true]);
			expect(tiers.filter((row) => row.deletedAt !== null).map((row) => row.isEnabled)).toEqual([false]);
			expect(states(await togglesOf(ACME, MULTI_CURRENCY))).toEqual([[null, true]]);
		});

		it('leaves the codes it does not own alone', async () => {
			await runUp();

			expect(states(await togglesOf(ACME, PRICING))).toEqual([[null, false]]);
		});

		it('gives a tenant using a code without a toggle an enabled tenant-wide one, a soft-deleted gift card included', async () => {
			await runUp();

			expect(states(await togglesOf(BIRCH, GIFT_CARDS))).toEqual([[null, true]]);
			expect(states(await togglesOf(BIRCH, PRICE_TIERS))).toEqual([[null, false]]);
			expect(states(await togglesOf(BIRCH, MULTI_CURRENCY))).toEqual([[null, false]]);
		});

		it('counts a list in another currency, and a price in its organization currency whatever its case as none', async () => {
			await runUp();

			expect(states(await togglesOf(CEDAR, MULTI_CURRENCY))).toEqual([[null, true]]);
			expect(states(await togglesOf(CEDAR, PRICE_TIERS))).toEqual([[null, false]]);
			expect(states(await togglesOf(CEDAR, GIFT_CARDS))).toEqual([[null, false]]);
		});

		it('keeps multi-currency off for a tenant whose prices and lists are all in its own currency, in another case', async () => {
			await runUp();

			expect(states(await togglesOf(HAZEL, MULTI_CURRENCY))).toEqual([[null, false]]);
		});

		it('keeps the toggles of tenants that use none of the three, and gives a live one without a toggle a disabled one', async () => {
			await runUp();

			for (const featureId of [GIFT_CARDS, PRICE_TIERS, MULTI_CURRENCY]) {
				expect(states(await togglesOf(MAPLE, featureId))).toEqual([[null, false]]);
				expect(states(await togglesOf(WILLOW, featureId))).toEqual([[null, false]]);
			}
		});

		it('gives a soft-deleted tenant that uses none of the three no toggle', async () => {
			await database.addTenant(ELM, '2026-01-01 00:00:00');

			await runUp();

			expect((await database.toggles()).filter((row) => row.tenantId === ELM)).toEqual([]);
		});

		it('changes nothing on a second run, nor on the way down', async () => {
			await runUp();
			const once = await database.toggles();

			await runUp();
			await database.migrate(new EnableUsedCommerceSubFeatures1791000023120(), 'down');

			expect(await database.toggles()).toEqual(once);
		});

		it('still handles tiers and currencies on an installation without the gift-card table', async () => {
			await database.run(`DROP TABLE "gift_card"`);

			await runUp();

			expect(states(await togglesOf(ACME, PRICE_TIERS)).filter(([, enabled]) => enabled)).toEqual([[null, true]]);
			expect(states(await togglesOf(BIRCH, GIFT_CARDS))).toEqual([[null, false]]);
		});
	});

	describe('without data', () => {
		it('switches no toggle on, and only adds disabled tenant-wide ones where a live tenant has none', async () => {
			await database.addToggle(toggleId(), MAPLE, GIFT_CARDS, false);
			const before = await database.toggles();

			await runUp();

			const after = await database.toggles();
			expect(after.filter((row) => row.isEnabled)).toEqual([]);
			expect(after).toEqual(expect.arrayContaining(before));
			expect(after.filter((row) => !before.some((stored) => stored.id === row.id))).toHaveLength(14);
		});
	});
});
