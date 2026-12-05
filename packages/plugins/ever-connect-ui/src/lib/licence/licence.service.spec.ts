import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { GAUZY_ENV } from '@gauzy/ui-config';
import { Store } from '@gauzy/ui-core/core';
import { EverConnectUiService } from '../services/ever-connect.service';
import { LicenceSummary } from './licence.logic';
import { EverConnectLicenceService, LicenceSummaryFor } from './licence.service';

interface TestUser {
	id: string;
	tenantId?: string | null;
	role?: { name: string } | null;
}

const ADMIN: TestUser = { id: 'u1', tenantId: 't1', role: { name: 'ADMIN' } };
const OWNER: TestUser = { id: 'u2', tenantId: 't1', role: { name: 'SUPER_ADMIN' } };
const MEMBER: TestUser = { id: 'u3', tenantId: 't1', role: { name: 'EMPLOYEE' } };

const SUMMARY: LicenceSummary = {
	selfHosted: true,
	connectAvailable: false,
	connected: false,
	licence: null,
	members: { used: 31, employees: 29, agents: 2, covered: null },
	state: 'not_connected',
	notice: { kind: 'no_licence', members: 31, covered: 25, extra: 6 },
	pricing: { includedMembers: 25, additionalMemberMonthlyUsd: 5 },
	links: {
		connect: 'https://app.ever.co/connect/new?product=gauzy',
		addMembers: 'https://app.ever.co/billing',
		pricing: 'https://gauzy.co/pricing'
	}
};

/**
 * The licence summary of the signed-in person: asked for only for an owner or administrator of a
 * self-hosted installation, and `null` (nothing shown) in every other case.
 */
describe('EverConnectLicenceService', () => {
	const api = { licenceSummary: jest.fn() };
	let user$: BehaviorSubject<TestUser | null>;

	function service(
		user: TestUser | null,
		options: { billingEnabled?: boolean; apiBaseUrl?: string; clientBaseUrl?: string } = {}
	): EverConnectLicenceService {
		user$ = new BehaviorSubject<TestUser | null>(user);
		TestBed.configureTestingModule({
			providers: [
				{ provide: EverConnectUiService, useValue: api },
				{ provide: Store, useValue: { user$, billingEnabled: options.billingEnabled ?? false } },
				{
					provide: GAUZY_ENV,
					useValue: {
						API_BASE_URL: options.apiBaseUrl ?? 'http://localhost:3000',
						CLIENT_BASE_URL: options.clientBaseUrl ?? 'http://localhost:4200'
					}
				}
			]
		});
		return TestBed.inject(EverConnectLicenceService);
	}

	function values(target: EverConnectLicenceService): Array<LicenceSummaryFor | null> {
		const seen: Array<LicenceSummaryFor | null> = [];
		target.summary$.subscribe((value) => seen.push(value));
		return seen;
	}

	beforeEach(() => jest.resetAllMocks());

	it.each([
		['ADMIN', ADMIN],
		['SUPER_ADMIN', OWNER]
	])('%s of a self-hosted installation: the summary, asked once', (_, user) => {
		api.licenceSummary.mockReturnValue(of(SUMMARY));
		const target = service(user);
		expect(values(target)).toEqual([null, { userId: user.id, summary: SUMMARY }]);
		// The notice and the Licence section share one answer.
		values(target);
		expect(api.licenceSummary).toHaveBeenCalledTimes(1);
	});

	it('a regular member: nothing, and nothing is asked', () => {
		expect(values(service(MEMBER))).toEqual([null]);
		expect(api.licenceSummary).not.toHaveBeenCalled();
	});

	it.each<[string, TestUser | null]>([
		['signed out', null],
		['not in a workspace yet', { id: 'u9', tenantId: null, role: { name: 'SUPER_ADMIN' } }],
		['no role', { id: 'u8', tenantId: 't1', role: null }]
	])('%s: nothing, and nothing is asked', (_, user) => {
		expect(values(service(user))).toEqual([null]);
		expect(api.licenceSummary).not.toHaveBeenCalled();
	});

	it.each([
		["the API is on one of Ever's domains", { apiBaseUrl: 'https://api.gauzy.co' }],
		["the web app is configured on one of Ever's domains", { clientBaseUrl: 'https://app.ever.team' }],
		['the installation sells subscriptions itself (billing is on)', { billingEnabled: true }]
	])('Ever-operated (%s): nothing, and nothing is asked, even for an owner', (_, options) => {
		const target = service(OWNER, options);
		expect(target.everCloud()).toBe(true);
		expect(values(target)).toEqual([null]);
		expect(api.licenceSummary).not.toHaveBeenCalled();
	});

	it('the API says "cloud": nothing is shown', () => {
		api.licenceSummary.mockReturnValue(
			of({
				...SUMMARY,
				selfHosted: false,
				state: 'cloud',
				notice: null,
				members: { ...SUMMARY.members, used: 0 }
			})
		);
		expect(values(service(ADMIN))).toEqual([null, null]);
	});

	it.each([404, 403, 500, 0])('the API has no answer (%i): nothing is shown, nothing fails', (status) => {
		api.licenceSummary.mockReturnValue(throwError(() => ({ status })));
		expect(values(service(ADMIN))).toEqual([null, null]);
	});

	it('another person signs in: theirs is asked for, and nothing of the previous one stays meanwhile', () => {
		const pending = new Subject<LicenceSummary>();
		api.licenceSummary.mockReturnValueOnce(of(SUMMARY)).mockReturnValueOnce(pending);
		const target = service(ADMIN);
		const seen = values(target);
		user$.next(OWNER);
		expect(seen).toEqual([null, { userId: ADMIN.id, summary: SUMMARY }, null]);
		pending.next({ ...SUMMARY, notice: null });
		expect(seen[3]).toEqual({ userId: OWNER.id, summary: { ...SUMMARY, notice: null } });
		// A regular member next: gone at once, nothing asked.
		user$.next(MEMBER);
		expect(seen[4]).toBeNull();
		expect(api.licenceSummary).toHaveBeenCalledTimes(2);
	});

	it('the same person again (their record refreshed): not asked twice', () => {
		api.licenceSummary.mockReturnValue(of(SUMMARY));
		const target = service(ADMIN);
		values(target);
		user$.next({ ...ADMIN });
		expect(api.licenceSummary).toHaveBeenCalledTimes(1);
	});

	it('refresh(): asked again, and the answer on screen stays until the new one is there', () => {
		const pending = new Subject<LicenceSummary>();
		api.licenceSummary.mockReturnValueOnce(of(SUMMARY)).mockReturnValueOnce(pending);
		const target = service(ADMIN);
		const seen = values(target);
		target.refresh();
		expect(api.licenceSummary).toHaveBeenCalledTimes(2);
		// No gap: the section and the notice do not blink while the new answer is on its way.
		expect(seen).toEqual([null, { userId: ADMIN.id, summary: SUMMARY }]);
		const connected: LicenceSummary = { ...SUMMARY, connected: true, state: 'no_licence' };
		pending.next(connected);
		expect(seen).toEqual([null, { userId: ADMIN.id, summary: SUMMARY }, { userId: ADMIN.id, summary: connected }]);
	});

	it('refresh(): an answer that fails shows nothing, and the next refresh asks again', () => {
		api.licenceSummary
			.mockReturnValueOnce(of(SUMMARY))
			.mockReturnValueOnce(throwError(() => ({ status: 500 })))
			.mockReturnValueOnce(of(SUMMARY));
		const target = service(ADMIN);
		const seen = values(target);
		target.refresh();
		expect(seen[2]).toBeNull();
		target.refresh();
		expect(seen[3]).toEqual({ userId: ADMIN.id, summary: SUMMARY });
		expect(api.licenceSummary).toHaveBeenCalledTimes(3);
	});

	it.each<[string, TestUser, { billingEnabled?: boolean }]>([
		['a regular member', MEMBER, {}],
		['an owner on an Ever-operated installation', OWNER, { billingEnabled: true }]
	])('refresh() for %s: nothing is asked', (_, user, options) => {
		const target = service(user, options);
		values(target);
		target.refresh();
		expect(api.licenceSummary).not.toHaveBeenCalled();
	});

	it('refresh() while nothing is on screen: nothing is asked', () => {
		api.licenceSummary.mockReturnValue(of(SUMMARY));
		service(ADMIN).refresh();
		expect(api.licenceSummary).not.toHaveBeenCalled();
	});
});
