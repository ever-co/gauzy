import { akitaConfig } from '@datorama/akita';
import { FeatureEnum, IFeatureOrganization } from '@gauzy/contracts';
import { AppQuery, AppStore, PersistQuery, PersistStore, Store } from './store.service';

describe('Store: the notice about updated Terms put off until the next sign-in', () => {
	const NOTICE = 'u1|tos:gauzy@1.2.0';
	let store: Store;

	beforeEach(() => {
		// As in the web app's main.ts: without it `clear()` resets nothing.
		akitaConfig({ resettable: true });
		const appStore = new AppStore();
		const persistStore = new PersistStore();
		store = new Store(appStore, new AppQuery(appStore), persistStore, new PersistQuery(persistStore));
		store.token = 'first';
		store.postponedTermsNotice = NOTICE;
	});

	it('is kept while the token is renewed', () => {
		store.token = 'second';

		expect(store.postponedTermsNotice).toBe(NOTICE);
	});

	it('ends with the sign-out', () => {
		store.clear();

		expect(store.postponedTermsNotice).toBeNull();
	});

	it('is not kept when the session has already ended', () => {
		store.token = null;
		store.postponedTermsNotice = NOTICE;
		store.token = 'next sign-in';

		expect(store.postponedTermsNotice).toBeNull();
	});

	it('ends with an expired session, which only loses its token', () => {
		store.token = null;
		store.token = 'next sign-in';

		expect(store.postponedTermsNotice).toBeNull();
	});
});

describe('Store: whether an organization has a feature', () => {
	const FEATURE = FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS;
	let store: Store;

	const toggle = (isEnabled: boolean): IFeatureOrganization =>
		({ featureId: 'feature-1', feature: { code: FEATURE }, isEnabled }) as IFeatureOrganization;

	beforeEach(() => {
		const appStore = new AppStore();
		const persistStore = new PersistStore();
		store = new Store(appStore, new AppQuery(appStore), persistStore, new PersistQuery(persistStore));
	});

	it('goes by the toggle of the selected organization, before the one of the tenant', () => {
		store.featureTenant = [toggle(true)];
		expect(store.hasFeatureEnabled(FEATURE)).toBe(true);

		store.featureOrganizations = [toggle(false)];
		expect(store.hasFeatureEnabled(FEATURE)).toBe(false);
	});

	it('goes by the toggles of another organization when they are given', () => {
		store.featureTenant = [toggle(false)];
		store.featureOrganizations = [toggle(false)];
		expect(store.hasFeatureEnabled(FEATURE, [toggle(true)])).toBe(true);

		store.featureOrganizations = [toggle(true)];
		expect(store.hasFeatureEnabled(FEATURE, [toggle(false)])).toBe(false);
		// Without a toggle of its own, an organization has what the tenant has
		expect(store.hasFeatureEnabled(FEATURE, [])).toBe(false);
	});
});
