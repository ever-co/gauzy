import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { LicenceConnection, LicenceSource } from './licence-summary';
import { EverConnectLicenceSummaryService } from './licence-summary.service';

const USER = { id: 'u-1', tenantId: 't-1', role: { name: 'ADMIN' } };
const OPERATOR = { id: 'u-op', tenantId: 't-1', role: { name: 'SUPER_ADMIN' } };

const LICENSED: LicenceConnection = {
	connected: true,
	handle: 'acme',
	document: {
		ladder: 'valid',
		tier: 'paid',
		planCode: 'lifetime',
		licenceIds: ['EVER-GAUZY-LT-1A2B3C4D'],
		membersLimit: 25
	}
};

function setup(
	options: {
		env?: Record<string, string | undefined>;
		members?: { employees: number; agents: number };
		tenants?: number;
		source?: LicenceSource | null;
	} = {}
) {
	const members = { count: jest.fn(async (_tenantId: string) => options.members ?? { employees: 3, agents: 1 }) };
	const operator = {
		countTenants: jest.fn(async () => options.tenants ?? 1),
		isOperator: jest.fn(async (user: { id?: string | null } | null | undefined) => user?.id === OPERATOR.id)
	};
	const service = new EverConnectLicenceSummaryService(
		members as never,
		operator as never,
		options.source,
		options.env ?? {}
	);
	return { service, members, operator };
}

const sourceOf = (answer: LicenceConnection | null | Error) => ({
	read: jest.fn(async () => {
		if (answer instanceof Error) {
			throw answer;
		}
		return answer;
	})
});

describe('EverConnectLicenceSummaryService', () => {
	describe('where Ever operates the installation', () => {
		it.each([
			['EVER_INSTALL_SOURCE=cloud', { EVER_INSTALL_SOURCE: 'cloud' }, []],
			['the API answers on gauzy.co', { API_BASE_URL: 'https://api.gauzy.co' }, []],
			['the web app is on ever.team', { CLIENT_BASE_URL: 'https://app.ever.team' }, []],
			['the request was sent to api.gauzy.co', {}, ['api.gauzy.co']],
			['the request came from app.gauzy.co', {}, ['gauzy-api:3000', 'https://app.gauzy.co']]
		])('%s: "cloud", and nothing is counted or read', async (_name, env, hosts) => {
			const source = sourceOf(LICENSED);
			const { service, members, operator } = setup({ env, source, members: { employees: 900, agents: 90 } });
			const answer = await service.summary(USER, hosts);
			expect(answer.state).toBe('cloud');
			expect(answer.selfHosted).toBe(false);
			expect(answer.notice).toBeNull();
			expect(answer.licence).toBeNull();
			expect(answer.members).toEqual({ used: 0, employees: 0, agents: 0, covered: null });
			expect(members.count).not.toHaveBeenCalled();
			expect(operator.countTenants).not.toHaveBeenCalled();
			expect(source.read).not.toHaveBeenCalled();
		});
	});

	describe('without the connection module (EVER_CONNECT_ENABLED unset)', () => {
		it('answers not_connected with the members of the caller’s tenant', async () => {
			const { service, members } = setup({ members: { employees: 12, agents: 2 } });
			const answer = await service.summary(USER, ['gauzy.acme.com']);
			expect(members.count).toHaveBeenCalledWith('t-1');
			expect(answer.state).toBe('not_connected');
			expect(answer.selfHosted).toBe(true);
			expect(answer.connectAvailable).toBe(false);
			expect(answer.members).toEqual({ used: 14, employees: 12, agents: 2, covered: null });
			expect(answer.notice).toBeNull();
		});

		it('above 25 members: answers, with the suggestion and nothing else', async () => {
			const { service } = setup({ members: { employees: 30, agents: 1 }, source: null });
			const answer = await service.summary(USER);
			expect(answer.state).toBe('not_connected');
			expect(answer.notice).toEqual({ kind: 'no_licence', members: 31, covered: 25, extra: 6 });
		});
	});

	describe('with the connection module', () => {
		it('switched off after it was loaded: not connected, and the connection is not available', async () => {
			const { service } = setup({ source: sourceOf(null) });
			const answer = await service.summary(USER);
			expect(answer.state).toBe('not_connected');
			expect(answer.connectAvailable).toBe(false);
		});

		it('loaded and not connected: the connection is available', async () => {
			const { service } = setup({ source: sourceOf({ connected: false, handle: null, document: null }) });
			const answer = await service.summary(USER);
			expect(answer.state).toBe('not_connected');
			expect(answer.connectAvailable).toBe(true);
		});

		it('a licence that covers the members', async () => {
			const { service } = setup({ source: sourceOf(LICENSED), members: { employees: 20, agents: 5 } });
			const answer = await service.summary(USER);
			expect(answer.state).toBe('covered');
			expect(answer.connected).toBe(true);
			expect(answer.members.covered).toBe(25);
			expect(answer.licence?.ids).toEqual(['EVER-GAUZY-LT-1A2B3C4D']);
			expect(answer.links.addMembers).toBe('https://app.ever.co/o/acme/billing');
		});

		it('more members than the licence covers', async () => {
			const { service } = setup({ source: sourceOf(LICENSED), members: { employees: 24, agents: 3 } });
			const answer = await service.summary(USER);
			expect(answer.state).toBe('over');
			expect(answer.notice).toEqual({ kind: 'over_licence', members: 27, covered: 25, extra: 2 });
		});

		it('a connection that cannot be read: still answers, claims no licence and suggests nothing', async () => {
			const source = sourceOf(new Error('no such table: ever_connect_connection'));
			const { service } = setup({ source, members: { employees: 80, agents: 0 } });
			const answer = await service.summary(USER);
			expect(answer.state).toBe('not_connected');
			expect(answer.connectAvailable).toBe(true);
			expect(answer.licence).toBeNull();
			expect(answer.members.used).toBe(80);
			expect(answer.notice).toBeNull();
		});

		it('a stored document that cannot be read (its secret changed): not "no licence", and nothing is suggested', async () => {
			const source = sourceOf({ connected: true, handle: 'acme', document: null, unreadable: true });
			const { service } = setup({ source, members: { employees: 80, agents: 0 } });
			const answer = await service.summary(USER);
			// A licence may be in the document that could not be read: never the "no licence" suggestion.
			expect(answer.state).toBe('not_connected');
			expect(answer.connected).toBe(false);
			expect(answer.licence).toBeNull();
			expect(answer.members).toEqual({ used: 80, employees: 80, agents: 0, covered: null });
			expect(answer.notice).toBeNull();
		});

		it('connected with no document stored yet: that is "no licence", and above 25 members it is suggested', async () => {
			const source = sourceOf({ connected: true, handle: 'acme', document: null });
			const { service } = setup({ source, members: { employees: 80, agents: 0 } });
			const answer = await service.summary(USER);
			expect(answer.state).toBe('no_licence');
			expect(answer.notice).toEqual({ kind: 'no_licence', members: 80, covered: 25, extra: 55 });
		});
	});

	describe('who gets it', () => {
		it('one tenant: every owner and administrator of it, without the operator check', async () => {
			const { service, operator } = setup({ tenants: 1 });
			await expect(service.summary(USER)).resolves.toMatchObject({ state: 'not_connected' });
			expect(operator.isOperator).not.toHaveBeenCalled();
		});

		it('several tenants: only the operator of the installation; 404 for every other administrator', async () => {
			const { service, members, operator } = setup({ tenants: 3, source: sourceOf(LICENSED) });
			await expect(service.summary(USER)).rejects.toBeInstanceOf(NotFoundException);
			expect(operator.isOperator).toHaveBeenCalledWith(USER, 'ADMIN');
			expect(members.count).not.toHaveBeenCalled();
			await expect(service.summary(OPERATOR)).resolves.toMatchObject({ state: 'covered' });
			expect(operator.isOperator).toHaveBeenLastCalledWith(OPERATOR, 'SUPER_ADMIN');
			expect(members.count).toHaveBeenCalledWith('t-1');
		});

		it('a role given as text is read too', async () => {
			const { service, operator } = setup({ tenants: 2 });
			await expect(service.summary({ ...OPERATOR, role: 'SUPER_ADMIN' })).resolves.toBeDefined();
			expect(operator.isOperator).toHaveBeenLastCalledWith({ ...OPERATOR, role: 'SUPER_ADMIN' }, 'SUPER_ADMIN');
		});

		it.each([[undefined], [null], [{}], [{ id: 'u-1' }], [{ tenantId: 't-1' }]])(
			'no signed-in user of a tenant (%j): 403, nothing counted',
			async (user) => {
				const { service, members } = setup();
				await expect(service.summary(user as never)).rejects.toBeInstanceOf(ForbiddenException);
				expect(members.count).not.toHaveBeenCalled();
			}
		);
	});

	describe('which licences "See licences" shows', () => {
		it.each([
			['unset', undefined, 'https://gauzy.co/pricing'],
			['gauzy', 'gauzy', 'https://gauzy.co/pricing'],
			['gauzy and teams', 'gauzy,teams', 'https://gauzy.co/pricing'],
			['teams only', 'teams', 'https://ever.team/pricing'],
			['anything else', 'works', 'https://gauzy.co/pricing']
		])('EVER_STATS_SERVES %s', async (_name, serves, pricing) => {
			const { service } = setup({ env: { EVER_STATS_SERVES: serves } });
			expect((await service.summary(USER)).links.pricing).toBe(pricing);
		});
	});

	it('reads the process environment when none is given', async () => {
		const service = new EverConnectLicenceSummaryService(
			{ count: async () => ({ employees: 1, agents: 0 }) } as never,
			{ countTenants: async () => 1, isOperator: async () => false } as never
		);
		const before = {
			source: process.env['EVER_INSTALL_SOURCE'],
			api: process.env['API_BASE_URL'],
			client: process.env['CLIENT_BASE_URL']
		};
		try {
			process.env['EVER_INSTALL_SOURCE'] = 'cloud';
			expect((await service.summary(USER)).state).toBe('cloud');
			delete process.env['EVER_INSTALL_SOURCE'];
			delete process.env['API_BASE_URL'];
			delete process.env['CLIENT_BASE_URL'];
			expect((await service.summary(USER)).state).toBe('not_connected');
		} finally {
			for (const [name, value] of [
				['EVER_INSTALL_SOURCE', before.source],
				['API_BASE_URL', before.api],
				['CLIENT_BASE_URL', before.client]
			] as const) {
				if (value === undefined) {
					delete process.env[name];
				} else {
					process.env[name] = value;
				}
			}
		}
	});
});
