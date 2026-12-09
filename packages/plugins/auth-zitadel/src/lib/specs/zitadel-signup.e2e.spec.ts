import { manualPause } from '../fixtures/in-memory-accounts';
import { TEST_CLIENT_BASE_URL, TestBrowser, ZitadelTestApp, createZitadelTestApp, hashParam } from '../fixtures/zitadel-test-app';

// The first use of `jose` (an ES module that ts-jest compiles on load) and key generation can take
// longer than Jest's 5 s default on a busy machine.
jest.setTimeout(60_000);

describe('Ever Cloud confirmed sign-up (HTTP, against a mock OpenID Provider)', () => {
	let t: ZitadelTestApp;
	let browser: TestBrowser;

	afterEach(async () => {
		jest.restoreAllMocks();
		await t?.close();
	});

	async function signIn(subject: string, claims: Record<string, unknown> = {}): Promise<string> {
		t.issuer.nextClaims = { sub: subject, ...claims };
		return browser.follow(`${t.baseUrl}/api/auth/zitadel`, TEST_CLIENT_BASE_URL);
	}

	/** A concurrent sign-in runs `meanwhile` just before the next one holds the waiting sign-up. */
	function concurrentlyBeforeTheHold(meanwhile: (pendingKey: string) => Promise<void>): void {
		const hold = t.store.hold.bind(t.store);
		let done = false;
		jest.spyOn(t.store, 'hold').mockImplementation(async (namespace: string, key: string) => {
			if (namespace === 'pending-signup' && !done) {
				done = true;
				await meanwhile(key);
			}
			return hold(namespace, key);
		});
	}

	describe('with the sign-up path on (cloud)', () => {
		beforeEach(async () => {
			t = await createZitadelTestApp({ env: { EVER_INSTALL_SOURCE: 'cloud', ZITADEL_SIGNUP_ENABLED: 'true' } });
			browser = new TestBrowser();
		});

		it('creates nothing until the person confirms', async () => {
			const landing = await signIn('new-person', { email: 'new.person@example.test', given_name: 'New', family_name: 'Person' });
			expect(landing).toMatch(`${TEST_CLIENT_BASE_URL}/#/auth/ever-id/signup?handoff=`);
			const handoff = hashParam(landing, 'handoff');

			const details = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup/details`, { handoff });
			expect(await details.json()).toEqual({ email: 'new.person@example.test', firstName: 'New', lastName: 'Person', terms: [] });

			const unconfirmed = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff, confirm: false });
			expect(unconfirmed.status).toBe(400);
			expect(t.accounts.users).toHaveLength(0);
			expect(t.gauzyAuth.registered).toHaveLength(0);
		});

		it('creates exactly one account and one sign-up link after the confirmation', async () => {
			const landing = await signIn('new-person', { email: 'new.person@example.test' });
			const handoff = hashParam(landing, 'handoff');

			const created = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff, confirm: true, firstName: 'Ann' });
			expect(created.status).toBe(200);
			const response = await created.json();
			expect(response.total_workspaces).toBe(1);
			expect(t.gauzyAuth.registered).toEqual([{ user: { email: 'new.person@example.test', firstName: 'Ann', lastName: 'Person' } }]);
			expect(t.accounts.users).toHaveLength(1);
			expect(t.accounts.users[0].emailVerifiedAt).toBeInstanceOf(Date);
			expect(t.accounts.links).toEqual([expect.objectContaining({ linkMethod: 'signup', userId: t.accounts.users[0].id })]);

			// The key is single use.
			const replay = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff, confirm: true });
			expect(replay.status).toBe(410);
			expect(t.accounts.users).toHaveLength(1);
		});

		it('waits for checkout without creating anything, then finishes when the person signs in with Ever ID again', async () => {
			t.gate.allowed = false;
			const landing = await signIn('buyer', { email: 'buyer@example.test' });
			const refused = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, {
				handoff: hashParam(landing, 'handoff'),
				confirm: true
			});
			expect(refused.status).toBe(403);
			const body = await refused.json();
			expect(body.code).toBe('subscription_required');
			expect(body.checkoutUrl).toBe('https://checkout.example.test/checkout');
			expect(body.checkoutUrl).not.toMatch(/@|%40|email/);
			expect(t.accounts.users).toHaveLength(0);

			// After checkout the person signs in with Ever ID again: the confirmed sign-up resumes.
			t.gate.allowed = true;
			const back = await signIn('buyer', { email: 'buyer@example.test' });
			expect(back).toMatch(`${TEST_CLIENT_BASE_URL}/#/auth/ever-id?handoff=`);
			expect(t.accounts.users).toHaveLength(1);
			expect(t.accounts.links).toEqual([expect.objectContaining({ linkMethod: 'signup' })]);

			// And only once: a later sign-in is an ordinary linked sign-in.
			const later = await signIn('buyer', { email: 'buyer@example.test' });
			expect(later).toMatch('/#/auth/ever-id?handoff=');
			expect(t.accounts.users).toHaveLength(1);
			expect(t.gauzyAuth.registered).toHaveLength(1);
		});

		it('offers the confirmation page again when a document a waiting sign-up accepted was republished', async () => {
			const document = { url: '/legal/tos', title: 'Terms of Service' };
			const accepted = { documentId: 'tos:gauzy', version: '1.0.2', sha256: 'a'.repeat(64), locale: 'en' };
			t.terms.required = [{ ...accepted, ...document } as never];
			t.gate.allowed = false;
			t.issuer.nextClaims = {
				sub: 'buyer',
				email: 'buyer@example.test',
				given_name: 'Bea',
				family_name: 'Buyer'
			};
			const landing = await browser.follow(
				`${t.baseUrl}/api/auth/zitadel?redirect=/pages/dashboard`,
				TEST_CLIENT_BASE_URL
			);
			const refused = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, {
				handoff: hashParam(landing, 'handoff'),
				confirm: true,
				firstName: 'Ann',
				terms: [accepted]
			});
			expect(refused.status).toBe(403);

			// While the person is at checkout, the same version is republished with other text: Gauzy's
			// register path would refuse the old digest on every sign-in, so the sign-up is offered again,
			// keeping the name the person confirmed and the page they asked for.
			const republished = { ...accepted, sha256: 'c'.repeat(64) };
			t.terms.required = [{ ...republished, ...document } as never];
			t.gate.allowed = true;
			const back = await signIn('buyer', {
				email: 'buyer@example.test',
				given_name: 'Bea',
				family_name: 'Buyer'
			});
			expect(back).toMatch(`${TEST_CLIENT_BASE_URL}/#/auth/ever-id/signup?handoff=`);
			expect(t.gauzyAuth.registered).toHaveLength(0);
			expect(t.accounts.users).toHaveLength(0);

			const handoff = hashParam(back, 'handoff');
			const details = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup/details`, { handoff });
			const shown = await details.json();
			expect(shown).toEqual(expect.objectContaining({ firstName: 'Ann', lastName: 'Buyer' }));
			expect(shown.terms).toEqual([expect.objectContaining({ sha256: republished.sha256 })]);
			const created = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, {
				handoff,
				confirm: true,
				terms: [republished]
			});
			expect(created.status).toBe(200);
			expect((await created.json()).redirect).toBe('/pages/dashboard');
			expect(t.gauzyAuth.registered).toEqual([
				expect.objectContaining({ user: expect.objectContaining({ firstName: 'Ann' }), terms: [republished] })
			]);
			expect(t.accounts.users).toHaveLength(1);
		});

		it('resumes a waiting sign-up whose accepted documents are still the published ones', async () => {
			const accepted = { documentId: 'tos:gauzy', version: '1.0.2', sha256: 'a'.repeat(64), locale: 'en' };
			t.terms.required = [{ ...accepted, url: '/legal/tos', title: 'Terms of Service' } as never];
			t.gate.allowed = false;
			const landing = await signIn('buyer', { email: 'buyer@example.test' });
			const refused = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, {
				handoff: hashParam(landing, 'handoff'),
				confirm: true,
				terms: [accepted]
			});
			expect(refused.status).toBe(403);

			t.gate.allowed = true;
			const back = await signIn('buyer', { email: 'buyer@example.test' });
			expect(back).toMatch(`${TEST_CLIENT_BASE_URL}/#/auth/ever-id?handoff=`);
			expect(t.gauzyAuth.registered).toEqual([expect.objectContaining({ terms: [accepted] })]);
		});

		it('offers the confirmation page again when Gauzy now requires a document a waiting sign-up did not accept', async () => {
			const tos = { documentId: 'tos:gauzy', version: '1.0.2', sha256: 'a'.repeat(64), locale: 'en' };
			t.terms.required = [{ ...tos, url: '/legal/tos', title: 'Terms of Service' } as never];
			t.gate.allowed = false;
			const landing = await signIn('buyer', { email: 'buyer@example.test' });
			const refused = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, {
				handoff: hashParam(landing, 'handoff'),
				confirm: true,
				terms: [tos]
			});
			expect(refused.status).toBe(403);

			// Register checks each claim against the published text, not that every required document is
			// there: resuming would create the account without the document required since.
			const privacy = { documentId: 'privacy:gauzy', version: '1.0.3', sha256: 'b'.repeat(64), locale: 'en' };
			t.terms.required = [
				{ ...tos, url: '/legal/tos', title: 'Terms of Service' } as never,
				{ ...privacy, url: '/legal/privacy', title: 'Privacy Policy' } as never
			];
			t.gate.allowed = true;
			const back = await signIn('buyer', { email: 'buyer@example.test' });
			expect(back).toMatch(`${TEST_CLIENT_BASE_URL}/#/auth/ever-id/signup?handoff=`);
			expect(t.gauzyAuth.registered).toHaveLength(0);
			expect(t.accounts.users).toHaveLength(0);

			const created = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, {
				handoff: hashParam(back, 'handoff'),
				confirm: true,
				terms: [tos, privacy]
			});
			expect(created.status).toBe(200);
			expect(t.gauzyAuth.registered).toEqual([expect.objectContaining({ terms: [tos, privacy] })]);
		});

		describe('when a concurrent sign-in changed the waiting sign-up before this one held it', () => {
			const accepted = { documentId: 'tos:gauzy', version: '1.0.2', sha256: 'a'.repeat(64), locale: 'en' };

			beforeEach(async () => {
				t.terms.required = [{ ...accepted, url: '/legal/tos', title: 'Terms of Service' } as never];
				t.gate.allowed = false;
				const landing = await signIn('buyer', { email: 'buyer@example.test' });
				const refused = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, {
					handoff: hashParam(landing, 'handoff'),
					confirm: true,
					terms: [accepted]
				});
				expect(refused.status).toBe(403);
				t.gate.allowed = true;
			});

			it('offers the confirmation page when the other one dropped it', async () => {
				const republished = { ...accepted, sha256: 'c'.repeat(64) };
				t.terms.required = [{ ...republished, url: '/legal/tos', title: 'Terms of Service' } as never];
				concurrentlyBeforeTheHold((pendingKey) => t.store.delete('pending-signup', pendingKey));
				const back = await signIn('buyer', { email: 'buyer@example.test' });
				expect(back).toMatch(`${TEST_CLIENT_BASE_URL}/#/auth/ever-id/signup?handoff=`);
				expect(t.gauzyAuth.registered).toHaveLength(0);
			});

			it('signs in to the account the other one created and linked', async () => {
				concurrentlyBeforeTheHold(async (pendingKey) => {
					await t.store.delete('pending-signup', pendingKey);
					const user = t.accounts.addUser({ email: 'buyer@example.test' });
					await t.accounts.link([user], { issuer: t.issuer.issuer, subject: 'buyer' }, 'signup');
				});
				const back = await signIn('buyer', { email: 'buyer@example.test' });
				expect(back).toMatch(`${TEST_CLIENT_BASE_URL}/#/auth/ever-id?handoff=`);
				expect(t.gauzyAuth.registered).toHaveLength(0);
			});

			it('signs in to the account another tab linked, even when the documents it accepted are outdated', async () => {
				const republished = { ...accepted, sha256: 'c'.repeat(64) };
				t.terms.required = [{ ...republished, url: '/legal/tos', title: 'Terms of Service' } as never];
				// Explicit linking in another tab removes only its own link record: the waiting sign-up stays.
				let waiting = '';
				concurrentlyBeforeTheHold(async (pendingKey) => {
					waiting = pendingKey;
					const user = t.accounts.addUser({ email: 'buyer@example.test' });
					await t.accounts.link([user], { issuer: t.issuer.issuer, subject: 'buyer' }, 'explicit');
				});
				const back = await signIn('buyer', { email: 'buyer@example.test' });
				expect(back).toMatch(`${TEST_CLIENT_BASE_URL}/#/auth/ever-id?handoff=`);
				expect(t.gauzyAuth.registered).toHaveLength(0);
				expect(await t.store.get('pending-signup', waiting)).toBeFalsy();
			});

			it('never registers with outdated documents when that link is removed right after it was found', async () => {
				const republished = { ...accepted, sha256: 'c'.repeat(64) };
				t.terms.required = [{ ...republished, url: '/legal/tos', title: 'Terms of Service' } as never];
				const identity = { issuer: t.issuer.issuer, subject: 'buyer' };
				concurrentlyBeforeTheHold(async () => {
					const user = t.accounts.addUser({ email: 'buyer@example.test' });
					await t.accounts.link([user], identity, 'explicit');
				});
				// Unlinking takes no hold on the waiting sign-up: the other tab removes the link just after it was found.
				const find = t.accounts.findLinkedUsers.bind(t.accounts);
				let removed = false;
				jest.spyOn(t.accounts, 'findLinkedUsers').mockImplementation(async (issuer: string, subject: string) => {
					const found = await find(issuer, subject);
					if (found.length && !removed) {
						removed = true;
						for (const link of t.accounts.links.filter((row) => row.issuer === issuer && row.subject === subject)) {
							await t.accounts.removeLink(link);
						}
					}
					return found;
				});
				await signIn('buyer', { email: 'buyer@example.test' });
				expect(removed).toBe(true);
				expect(t.gauzyAuth.registered).toHaveLength(0);
			});
		});

		it('requires every document Gauzy currently requires before creating anything', async () => {
			const terms = { documentId: 'terms', version: '2', sha256: 'a'.repeat(64), locale: 'en' };
			const privacy = { documentId: 'privacy', version: '1', sha256: 'b'.repeat(64), locale: 'en' };
			t.terms.required = [terms, privacy].map((document) => ({ ...document, url: '/legal', title: document.documentId }) as never);
			const landing = await signIn('new-person', { email: 'new.person@example.test' });
			const handoff = hashParam(landing, 'handoff');

			const without = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff, confirm: true });
			expect(without.status).toBe(400);
			const onlyOne = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff, confirm: true, terms: [terms] });
			expect(onlyOne.status).toBe(400);
			const olderVersion = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, {
				handoff,
				confirm: true,
				terms: [{ ...terms, version: '1' }, privacy]
			});
			expect(olderVersion.status).toBe(400);
			expect(t.gauzyAuth.registered).toHaveLength(0);

			const accepted = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff, confirm: true, terms: [terms, privacy] });
			expect(accepted.status).toBe(200);
			expect(t.gauzyAuth.registered).toEqual([expect.objectContaining({ terms: [terms, privacy] })]);
		});

		it('keeps a confirmed sign-up resumable when a step fails, and never registers twice', async () => {
			const landing = await signIn('new-person', { email: 'new.person@example.test' });
			const failOnce = jest.spyOn(t.accounts, 'link').mockRejectedValueOnce(new Error('database unavailable'));

			const failed = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff: hashParam(landing, 'handoff'), confirm: true });
			expect(failed.status).toBe(500);
			expect(t.gauzyAuth.registered).toHaveLength(1);
			expect(t.accounts.links).toHaveLength(0);
			failOnce.mockRestore();

			// The next Ever ID sign-in finishes the sign-up with the account that already exists.
			const back = await signIn('new-person', { email: 'new.person@example.test' });
			expect(back).toMatch(`${TEST_CLIENT_BASE_URL}/#/auth/ever-id?handoff=`);
			expect(t.gauzyAuth.registered).toHaveLength(1);
			expect(t.accounts.users).toHaveLength(1);
			expect(t.accounts.links).toEqual([expect.objectContaining({ linkMethod: 'signup', userId: t.accounts.users[0].id })]);
		});

		it('answers signup_required on the token route for a person new to Gauzy', async () => {
			const idToken = await t.issuer.sign(t.issuer.idTokenClaims('teams-person', { aud: 'teams-web', azp: 'teams-web' }));
			const response = await browser.post(`${t.baseUrl}/api/auth/zitadel/token`, { id_token: idToken });
			expect(response.status).toBe(404);
			const body = await response.json();
			expect(body.code).toBe('signup_required');
			expect(body.handoff).toBeTruthy();
			expect(t.accounts.users).toHaveLength(0);
		});

		it('lists the documents to accept with absolute links to the web app, in the requested language', async () => {
			const document = (documentId: string, url: string) => ({
				documentId,
				version: '1.0.2',
				sha256: 'c'.repeat(64),
				locale: 'en',
				title: documentId,
				url,
				effectiveDate: '2026-08-02'
			});
			t.terms.required = [document('tos:gauzy', '/legal/tos'), document('privacy:gauzy', '/legal/privacy')];
			const landing = await signIn('new-person', { email: 'new.person@example.test' });

			const details = await browser.post(
				`${t.baseUrl}/api/auth/zitadel/signup/details`,
				{ handoff: hashParam(landing, 'handoff') },
				{ language: 'fr' }
			);
			expect(details.status).toBe(200);
			const { terms } = await details.json();
			expect(terms).toEqual([
				{ ...document('tos:gauzy', ''), url: `${TEST_CLIENT_BASE_URL}/#/legal/terms` },
				{ ...document('privacy:gauzy', ''), url: `${TEST_CLIENT_BASE_URL}/#/legal/privacy` }
			]);
			expect(t.terms.locales).toEqual(['fr']);
		});

		it('answers 409 handoff_busy while a sign-up with the key runs, then 410 once it is used', async () => {
			const landing = await signIn('new-person', { email: 'new.person@example.test' });
			const handoff = hashParam(landing, 'handoff');
			const pause = manualPause();
			t.gauzyAuth.beforeRegister = pause.wait;

			const first = browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff, confirm: true });
			await pause.reached;
			const details = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup/details`, { handoff });
			expect(details.status).toBe(409);
			expect(details.headers.get('retry-after')).toBe('2');
			expect(await details.json()).toEqual(expect.objectContaining({ code: 'handoff_busy', retryAfter: 2 }));
			const second = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff, confirm: true });
			expect(second.status).toBe(409);
			expect((await second.json()).code).toBe('handoff_busy');

			pause.release();
			expect((await first).status).toBe(200);
			expect(t.gauzyAuth.registered).toHaveLength(1);
			expect((await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff, confirm: true })).status).toBe(410);
			expect((await browser.post(`${t.baseUrl}/api/auth/zitadel/signup/details`, { handoff })).status).toBe(410);
		});

		it('never registers twice when two keys of one Ever ID are confirmed at the same time', async () => {
			const keyA = hashParam(await signIn('new-person', { email: 'new.person@example.test' }), 'handoff');
			const keyB = hashParam(await signIn('new-person', { email: 'new.person@example.test' }), 'handoff');
			expect(keyA).not.toBe(keyB);
			const pause = manualPause();
			t.gauzyAuth.beforeRegister = pause.wait;

			const first = browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff: keyA, confirm: true });
			await pause.reached;
			const busy = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff: keyB, confirm: true });
			expect(busy.status).toBe(409);
			pause.release();
			expect((await first).status).toBe(200);

			// The other key stayed valid; the sign-up is done, so it only signs in.
			const later = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff: keyB, confirm: true });
			expect(later.status).toBe(200);
			expect((await later.json()).total_workspaces).toBe(1);
			expect(t.gauzyAuth.registered).toHaveLength(1);
			expect(t.accounts.users).toHaveLength(1);
			expect(t.accounts.links).toHaveLength(1);
		});

		it('keeps the account an earlier attempt created when the sign-up is confirmed again with another key', async () => {
			const keyA = hashParam(await signIn('new-person', { email: 'new.person@example.test' }), 'handoff');
			const keyB = hashParam(await signIn('new-person', { email: 'new.person@example.test' }), 'handoff');
			const failOnce = jest.spyOn(t.accounts, 'link').mockRejectedValueOnce(new Error('database unavailable'));
			expect((await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff: keyA, confirm: true })).status).toBe(500);
			failOnce.mockRestore();

			const again = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff: keyB, confirm: true });
			expect(again.status).toBe(200);
			expect(t.gauzyAuth.registered).toHaveLength(1);
			expect(t.accounts.users).toHaveLength(1);
			expect(t.accounts.links).toEqual([expect.objectContaining({ linkMethod: 'signup', userId: t.accounts.users[0].id })]);
		});

		it('limits the uses of one key per minute, without touching other keys', async () => {
			const handoff = hashParam(await signIn('new-person', { email: 'new.person@example.test' }), 'handoff');
			const statuses: number[] = [];
			for (let i = 0; i < 11; i++) {
				statuses.push((await browser.post(`${t.baseUrl}/api/auth/zitadel/signup/details`, { handoff })).status);
			}
			expect(statuses).toEqual([...new Array(10).fill(200), 429]);
			const refused = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup/details`, { handoff });
			expect(refused.status).toBe(429);
			expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
			expect(await refused.json()).toEqual(expect.objectContaining({ code: 'handoff_throttled' }));

			const unconfirmed: number[] = [];
			for (let i = 0; i < 6; i++) {
				unconfirmed.push((await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff, confirm: false })).status);
			}
			expect(unconfirmed).toEqual([400, 400, 400, 400, 400, 429]);

			const other = hashParam(await signIn('other-person', { email: 'other.person@example.test' }), 'handoff');
			expect((await browser.post(`${t.baseUrl}/api/auth/zitadel/signup/details`, { handoff: other })).status).toBe(200);
			expect(t.gauzyAuth.registered).toHaveLength(0);
		});
	});

	describe('with confirmed links and the sign-up path on (Ever Cloud)', () => {
		beforeEach(async () => {
			t = await createZitadelTestApp({
				env: { EVER_INSTALL_SOURCE: 'cloud', ZITADEL_SIGNUP_ENABLED: 'true', ZITADEL_LINK_MODE: 'confirmed' }
			});
			browser = new TestBrowser();
		});

		it('finishes a sign-up whose account exists at the next sign-in, without sending a code', async () => {
			const landing = await signIn('new-person', { email: 'new.person@example.test' });
			const failOnce = jest.spyOn(t.accounts, 'link').mockRejectedValueOnce(new Error('database unavailable'));
			const failed = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff: hashParam(landing, 'handoff'), confirm: true });
			expect(failed.status).toBe(500);
			failOnce.mockRestore();
			expect(t.accounts.users).toHaveLength(1);
			expect(t.accounts.users[0].emailVerifiedAt).toBeInstanceOf(Date);

			// The account's verified address matches, but it is the account this sign-up created: no code.
			const back = await signIn('new-person', { email: 'new.person@example.test' });
			expect(back).toMatch(`${TEST_CLIENT_BASE_URL}/#/auth/ever-id?handoff=`);
			expect(t.gauzyAuth.sentCodes).toEqual([]);
			expect(t.gauzyAuth.registered).toHaveLength(1);
			expect(t.accounts.links).toEqual([expect.objectContaining({ linkMethod: 'signup', userId: t.accounts.users[0].id })]);
		});

		it('drops a pending sign-up whose account is gone and decides as usual', async () => {
			const landing = await signIn('new-person', { email: 'new.person@example.test' });
			const failOnce = jest.spyOn(t.accounts, 'link').mockRejectedValueOnce(new Error('database unavailable'));
			await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff: hashParam(landing, 'handoff'), confirm: true });
			failOnce.mockRestore();
			t.accounts.users[0].isActive = false;

			const back = await signIn('new-person', { email: 'new.person@example.test' });
			expect(back).toMatch(`${TEST_CLIENT_BASE_URL}/#/auth/ever-id/signup?handoff=`);
			expect(t.accounts.links).toHaveLength(0);
		});
	});

	describe('with the sign-up path off, or not on Ever Cloud', () => {
		it.each([
			[{ EVER_INSTALL_SOURCE: 'cloud' }],
			[{ ZITADEL_SIGNUP_ENABLED: 'true' }],
			[{ EVER_INSTALL_SOURCE: 'cloud', ZITADEL_SIGNUP_ENABLED: 'TRUE' }]
		])('never creates an account (%j)', async (env) => {
			t = await createZitadelTestApp({ env });
			browser = new TestBrowser();
			const landing = await signIn('someone', { email: 'someone@example.test' });
			expect(landing).toMatch('/#/auth/register?ever_id=1&handoff=');
			const signup = await browser.post(`${t.baseUrl}/api/auth/zitadel/signup`, { handoff: hashParam(landing, 'handoff'), confirm: true });
			expect(signup.status).toBe(404);
			expect(t.accounts.users).toHaveLength(0);

			const idToken = await t.issuer.sign(t.issuer.idTokenClaims('someone', { aud: 'teams-web', azp: 'teams-web' }));
			const token = await browser.post(`${t.baseUrl}/api/auth/zitadel/token`, { id_token: idToken });
			expect(token.status).toBe(404);
			expect((await token.json()).code).toBe('no_workspace');
		});
	});
});
