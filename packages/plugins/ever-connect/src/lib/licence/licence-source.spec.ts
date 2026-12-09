import { EverConnectEntitlementService } from '../ever-connect-entitlement.service';
import { EverConnectSecretStore } from '../ever-connect-secret-store';
import { EverConnectLicenceSource } from './licence-source';
import { buildLicenceSummary } from './licence-summary';

const NOW_S = 1_800_000_000;
const DAY = 86_400;
const ENV = { ENCRYPTION_KEY: 'a'.repeat(64), EVER_CONNECT_ENABLED: 'true' };

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** A compact JWS with the given claims (stored documents were verified before they were stored). */
function jwsOf(claims: Record<string, unknown>): string {
	return `${b64({ alg: 'EdDSA', typ: 'ever-entitlement+jwt', kid: 'ent-test-1' })}.${b64(claims)}.${Buffer.from('sig').toString('base64url')}`;
}

function claims(ever: Record<string, unknown>, expOffsetS = 7 * DAY) {
	return {
		iss: 'https://mock-platform.test',
		sub: 'ins_01J00000000000000000000000',
		iat: NOW_S - 60,
		exp: NOW_S + expOffsetS,
		ever: { seq: 4, grace_s: 30 * DAY, handle: 'acme', org_id: 'org_1', ...ever }
	};
}

const LIFETIME = {
	tier: 'paid',
	plan: { code: 'lifetime', source: 'licence' },
	licence_ids: ['EVER-GAUZY-LT-1A2B3C4D'],
	limits: { members: 25 }
};

function setup(
	connection: Record<string, unknown> | null,
	env: Record<string, string | undefined> = ENV
): { source: EverConnectLicenceSource; store: Record<string, jest.Mock>; platform: Record<string, jest.Mock> } {
	const store = {
		peekConnection: jest.fn(async () => connection),
		connection: jest.fn(async () => {
			throw new Error('the summary must not create the connection row');
		}),
		updateConnection: jest.fn(async () => {
			throw new Error('the summary must not write');
		})
	};
	const platform = {
		getClient: jest.fn(async () => {
			throw new Error('the summary must not send a request');
		}),
		verify: jest.fn(async () => {
			throw new Error('the summary must not send a request');
		})
	};
	const audit = { record: jest.fn(async () => undefined) };
	const entitlements = new EverConnectEntitlementService(
		platform as never,
		store as never,
		audit as never,
		{ revoked$: { next: jest.fn() } } as never,
		env,
		{ now: () => NOW_S * 1000 }
	);
	return { source: new EverConnectLicenceSource(entitlements, env), store, platform };
}

const seal = (ever: Record<string, unknown>, expOffsetS?: number) =>
	new EverConnectSecretStore(ENV).seal(jwsOf(claims(ever, expOffsetS)));

const connectionOf = (over: Record<string, unknown> = {}) => ({
	status: 'connected',
	ownerHandle: 'acme',
	instanceEntitlementJwsEncrypted: null,
	instanceEntitlementFetchedAt: NOW_S * 1000 - 5000,
	...over
});

describe('what the licence summary reads of the connection', () => {
	it('nothing while EVER_CONNECT_ENABLED is not "true": the store is not read at all', async () => {
		for (const value of [undefined, '', 'false', 'TRUE', '1']) {
			const { source, store } = setup(connectionOf(), { ...ENV, EVER_CONNECT_ENABLED: value });
			expect(await source.read()).toBeNull();
			expect(store.peekConnection).not.toHaveBeenCalled();
		}
	});

	it('before anything was connected: not connected, and no row is created', async () => {
		const { source, store } = setup(null);
		expect(await source.read()).toEqual({ connected: false, handle: null, document: null });
		expect(store.connection).not.toHaveBeenCalled();
	});

	it('connected, no document yet', async () => {
		const { source } = setup(connectionOf());
		expect(await source.read()).toEqual({ connected: true, handle: 'acme', document: null });
	});

	it('a stored document whose secret changed: marked unreadable, which is not "no document"', async () => {
		const stored = connectionOf({ instanceEntitlementJwsEncrypted: seal(LIFETIME) });
		// The same row, read by an installation whose encryption key is no longer the one that sealed it.
		const { source } = setup(stored, { ...ENV, ENCRYPTION_KEY: 'b'.repeat(64) });
		const read = await source.read();
		expect(read).toEqual({ connected: true, handle: 'acme', document: null, unreadable: true });
		// With the key it was sealed with, the same row reads in full and is not marked.
		expect((await setup(stored).source.read())?.unreadable).toBeUndefined();
		// No document stored at all is not marked either.
		expect((await setup(connectionOf()).source.read())?.unreadable).toBeUndefined();
	});

	it('a stored document that is damaged: marked unreadable too', async () => {
		const damaged = new EverConnectSecretStore(ENV).seal('not-a-document');
		const { source } = setup(connectionOf({ instanceEntitlementJwsEncrypted: damaged }));
		expect(await source.read()).toEqual({ connected: true, handle: 'acme', document: null, unreadable: true });
	});

	it('a lifetime licence: its certificate id, plan, tier and what it covers', async () => {
		const { source, store, platform } = setup(connectionOf({ instanceEntitlementJwsEncrypted: seal(LIFETIME) }));
		expect(await source.read()).toEqual({
			connected: true,
			handle: 'acme',
			document: {
				ladder: 'valid',
				tier: 'paid',
				planCode: 'lifetime',
				licenceIds: ['EVER-GAUZY-LT-1A2B3C4D'],
				membersLimit: 25
			}
		});
		// One read of the database: no request, no write.
		expect(store.peekConnection).toHaveBeenCalledTimes(1);
		expect(store.connection).not.toHaveBeenCalled();
		expect(store.updateConnection).not.toHaveBeenCalled();
		expect(platform.getClient).not.toHaveBeenCalled();
		expect(platform.verify).not.toHaveBeenCalled();
	});

	it.each([
		['the free floor', { tier: 'free', plan: { code: 'community' }, licence_ids: [], limits: { members: 25 } }, 25],
		['unlimited members', { ...LIFETIME, plan: { code: 'enterprise' }, limits: { members: -1 } }, -1],
		['no limits at all', { tier: 'paid', plan: { code: 'lifetime' }, licence_ids: [] }, null],
		['a limit that is not a number', { ...LIFETIME, limits: { members: 'many' } }, null]
	])('%s', async (_name, ever, membersLimit) => {
		const { source } = setup(connectionOf({ instanceEntitlementJwsEncrypted: seal(ever) }));
		expect((await source.read())?.document?.membersLimit).toBe(membersLimit);
	});

	it('the ladder of the document: grace after it expires, paused after its grace', async () => {
		const grace = setup(connectionOf({ instanceEntitlementJwsEncrypted: seal(LIFETIME, -DAY) }));
		expect((await grace.source.read())?.document?.ladder).toBe('grace');
		const paused = setup(connectionOf({ instanceEntitlementJwsEncrypted: seal(LIFETIME, -31 * DAY) }));
		expect((await paused.source.read())?.document?.ladder).toBe('paused');
	});

	it.each([['pending_approval'], ['revoked'], ['disconnected']])(
		'a connection that is %s is not connected',
		async (status) => {
			const { source } = setup(connectionOf({ status, instanceEntitlementJwsEncrypted: seal(LIFETIME) }));
			const read = await source.read();
			expect(read?.connected).toBe(false);
			// What it would cover is never a licence of a connection that is not connected.
			const summary = buildLicenceSummary({
				cloud: false,
				connectAvailable: true,
				product: 'gauzy',
				members: { employees: 40, agents: 0 },
				connection: read
			});
			expect(summary.state).toBe('not_connected');
			expect(summary.licence).toBeNull();
		}
	);

	it('the handle of the document stands in when the connection stored none', async () => {
		const { source } = setup(connectionOf({ ownerHandle: null, instanceEntitlementJwsEncrypted: seal(LIFETIME) }));
		expect((await source.read())?.handle).toBe('acme');
	});

	it('end to end: 27 members on a licence for 25', async () => {
		const { source } = setup(connectionOf({ instanceEntitlementJwsEncrypted: seal(LIFETIME) }));
		const summary = buildLicenceSummary({
			cloud: false,
			connectAvailable: true,
			product: 'gauzy',
			members: { employees: 24, agents: 3 },
			connection: await source.read()
		});
		expect(summary.state).toBe('over');
		expect(summary.notice).toEqual({ kind: 'over_licence', members: 27, covered: 25, extra: 2 });
		expect(summary.links.addMembers).toBe('https://app.ever.co/o/acme/billing');
	});
});
