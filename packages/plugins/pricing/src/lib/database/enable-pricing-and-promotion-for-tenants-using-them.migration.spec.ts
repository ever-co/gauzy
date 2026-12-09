/**
 * The kernel barrel boots the whole application graph; the migration reads only the dialect helpers, so the
 * barrel is the helpers' own module here.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { EnablePricingAndPromotionForTenantsUsingThem1791000023125 } from './migrations/1791000023125-EnablePricingAndPromotionForTenantsUsingThem';
import { IStoredToggle, PricingFeatureDatabase, testDialects } from './testing/pricing-feature-database';

const PRICING = '00000000-0000-4000-8000-0000000f0001';
const PROMOTION = '00000000-0000-4000-8000-0000000f0002';
const GIFT_CARDS = '00000000-0000-4000-8000-0000000f0011';

/** Acme holds a price and a coupon, and switched both modules off, tenant-wide and for its organization. */
const ACME = '00000000-0000-4000-8000-00000000a001';
const ACME_ORGANIZATION = '00000000-0000-4000-8000-00000000a011';
/** Birch holds an exchange rate and has no toggle at all. */
const BIRCH = '00000000-0000-4000-8000-00000000b001';
/** Maple holds nothing and switched both modules off. */
const MAPLE = '00000000-0000-4000-8000-00000000d001';
/** Pine holds nothing, switched pricing off for one organization and has no tenant-wide toggle. */
const PINE = '00000000-0000-4000-8000-00000000e001';
const PINE_ORGANIZATION = '00000000-0000-4000-8000-00000000e011';
/** Elm is soft-deleted and holds nothing; Fir is soft-deleted and holds a campaign. */
const ELM = '00000000-0000-4000-8000-00000000f001';
const FIR = '00000000-0000-4000-8000-00000000f101';
const DELETED_AT = '2026-01-01 00:00:00';

describe.each(testDialects())('EnablePricingAndPromotionForTenantsUsingThem1791000023125 on %s', (dialect) => {
	let database: PricingFeatureDatabase;
	let ids = 0;
	const nextId = () => {
		ids += 1;
		return `00000000-0000-4000-8000-77${String(ids).padStart(10, '0')}`;
	};

	const togglesOf = async (tenantId: string, featureId: string): Promise<IStoredToggle[]> =>
		(await database.toggles()).filter((row) => row.tenantId === tenantId && row.featureId === featureId);

	/** Each toggle as its organization and state, the tenant-wide one first. */
	const states = (rows: IStoredToggle[]) => rows.map((row) => [row.organizationId, row.isEnabled]).sort();

	const runUp = async () =>
		await database.migrate(new EnablePricingAndPromotionForTenantsUsingThem1791000023125(), 'up');

	beforeEach(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		database = await PricingFeatureDatabase.open(dialect);
		for (const tenantId of [ACME, BIRCH, MAPLE, PINE]) {
			await database.addTenant(tenantId);
		}
		await database.addTenant(ELM, DELETED_AT);
		await database.addTenant(FIR, DELETED_AT);
		await database.addFeature(PRICING, 'FEATURE_PRICING');
		await database.addFeature(PROMOTION, 'FEATURE_PROMOTION');
		await database.addFeature(GIFT_CARDS, 'FEATURE_GIFT_CARDS');

		await database.addRow('product_price', { id: nextId(), tenantId: ACME, currency: 'USD' });
		await database.addRow('coupon', { id: nextId(), tenantId: ACME });
		await database.addRow('exchange_rate', { id: nextId(), tenantId: BIRCH });
		await database.addRow('campaign', { id: nextId(), tenantId: FIR });

		for (const featureId of [PRICING, PROMOTION, GIFT_CARDS]) {
			await database.addToggle(nextId(), ACME, featureId, false);
			await database.addToggle(nextId(), MAPLE, featureId, false);
		}
		await database.addToggle(nextId(), ACME, PRICING, false, { organizationId: ACME_ORGANIZATION });
		await database.addToggle(nextId(), PINE, PRICING, false, { organizationId: PINE_ORGANIZATION });
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await database?.close();
	});

	it('switches both modules on for a tenant using them, tenant-wide and per organization', async () => {
		await runUp();

		expect(states(await togglesOf(ACME, PRICING))).toEqual([
			[null, true],
			[ACME_ORGANIZATION, true]
		]);
		expect(states(await togglesOf(ACME, PROMOTION))).toEqual([[null, true]]);
	});

	it('leaves the codes it does not own alone', async () => {
		await runUp();

		expect(states(await togglesOf(ACME, GIFT_CARDS))).toEqual([[null, false]]);
	});

	it('gives every live tenant without a tenant-wide toggle an enabled one, data or not', async () => {
		await runUp();

		expect(states(await togglesOf(BIRCH, PRICING))).toEqual([[null, true]]);
		expect(states(await togglesOf(BIRCH, PROMOTION))).toEqual([[null, true]]);
		expect(states(await togglesOf(PINE, PROMOTION))).toEqual([[null, true]]);
	});

	it('keeps the organization toggle a tenant without data switched off, beside its new tenant-wide row', async () => {
		await runUp();

		expect(states(await togglesOf(PINE, PRICING))).toEqual([
			[null, true],
			[PINE_ORGANIZATION, false]
		]);
	});

	it('keeps the toggles a tenant without data switched off', async () => {
		await runUp();

		expect(states(await togglesOf(MAPLE, PRICING))).toEqual([[null, false]]);
		expect(states(await togglesOf(MAPLE, PROMOTION))).toEqual([[null, false]]);
	});

	it('gives a soft-deleted tenant a row only for a module whose data it holds', async () => {
		await runUp();

		expect(states(await togglesOf(FIR, PROMOTION))).toEqual([[null, true]]);
		expect(await togglesOf(FIR, PRICING)).toEqual([]);
		expect(await togglesOf(ELM, PRICING)).toEqual([]);
		expect(await togglesOf(ELM, PROMOTION)).toEqual([]);
	});

	it('changes nothing on a second run, nor on the way down', async () => {
		await runUp();
		const once = await database.toggles();

		await runUp();
		await database.migrate(new EnablePricingAndPromotionForTenantsUsingThem1791000023125(), 'down');

		expect(await database.toggles()).toEqual(once);
	});
});
