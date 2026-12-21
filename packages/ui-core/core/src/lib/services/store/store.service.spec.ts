import { akitaConfig } from '@datorama/akita';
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
