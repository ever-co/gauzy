import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { LicenceSectionComponent } from './licence-section.component';
import { LicenceSummary } from './licence.logic';
import { EverConnectLicenceService, LicenceSummaryFor } from './licence.service';

function summary(overrides: Partial<LicenceSummary> = {}): LicenceSummary {
	return {
		selfHosted: true,
		connectAvailable: true,
		connected: false,
		licence: null,
		members: { used: 12, employees: 10, agents: 2, covered: null },
		state: 'not_connected',
		notice: null,
		pricing: { includedMembers: 25, additionalMemberMonthlyUsd: 5 },
		links: {
			connect: 'https://app.ever.co/connect/new?product=gauzy',
			addMembers: 'https://app.ever.co/o/acme/billing',
			pricing: 'https://gauzy.co/pricing'
		},
		...overrides
	};
}

const LICENCE = { ids: ['EVR-GZ-2026-000123'], planCode: 'gauzy_lifetime', tier: 'paid', status: 'valid' as const };

/**
 * The Licence section of Integrations > Ever Platform: what is so (connection, licence, members) and the
 * buttons the state calls for. It shows and links; it has nothing that limits anything.
 */
describe('LicenceSectionComponent', () => {
	let opened: jest.SpyInstance;
	beforeEach(() => {
		opened = jest.spyOn(window, 'open').mockImplementation(() => null);
	});
	afterEach(() => jest.restoreAllMocks());
	let summary$: BehaviorSubject<LicenceSummaryFor | null>;

	function render(initial: LicenceSummary | null) {
		summary$ = new BehaviorSubject<LicenceSummaryFor | null>(initial ? { userId: 'u1', summary: initial } : null);
		TestBed.configureTestingModule({
			imports: [LicenceSectionComponent],
			providers: [{ provide: EverConnectLicenceService, useValue: { summary$ } }]
		});
		const fixture = TestBed.createComponent(LicenceSectionComponent);
		fixture.detectChanges();
		const el: HTMLElement = fixture.nativeElement;
		return {
			fixture,
			el,
			find: (test: string) => el.querySelector<HTMLElement>(`[data-test="${test}"]`),
			actions: () =>
				// Each is a button that opens a page when pressed: what it opens is read from the press.
				Array.from(el.querySelectorAll<HTMLButtonElement>('button[data-test^="licence-action-"]')).map((a) => {
					opened.mockClear();
					a.click();
					return {
						id: a.getAttribute('data-test'),
						opens: opened.mock.calls[0]?.[0] ?? null,
						target: opened.mock.calls[0]?.[1] ?? null,
						filled: a.classList.contains('status-primary') && !a.classList.contains('appearance-outline')
					};
				})
		};
	}

	it("no answer (not an owner or administrator, Ever's cloud, an older API): renders nothing", () => {
		const { el } = render(null);
		expect(el.textContent?.trim()).toBe('');
		expect(el.querySelector('section')).toBeNull();
	});

	it('not connected: says so, the members, where the code goes, "Connect to Ever Platform" and "See memberships"', () => {
		const { find, actions } = render(summary());
		expect(find('licence-connection')?.textContent).toContain('EVER_CONNECT.LICENCE.NOT_CONNECTED');
		// It cannot know of a licence while it is not connected: it does not say "none".
		expect(find('licence-certificates')?.textContent).toContain('EVER_CONNECT.LICENCE.NOT_KNOWN');
		expect(find('licence-members')?.textContent).toContain('EVER_CONNECT.LICENCE.MEMBERS');
		expect(find('licence-members')?.textContent).not.toContain('MEMBERS_OF');
		expect(find('licence-counted')?.textContent).toContain('EVER_CONNECT.LICENCE.COUNTED');
		expect(find('licence-connect-hint')?.textContent).toContain('EVER_CONNECT.LICENCE.HINT_CONNECT');
		expect(actions()).toEqual([
			{
				id: 'licence-action-connect',
				opens: 'https://app.ever.co/connect/new?product=gauzy',
				target: '_blank',
				filled: true
			},
			{ id: 'licence-action-see_licences', opens: 'https://gauzy.co/pricing', target: '_blank', filled: false }
		]);
		expect(find('licence-optional')?.textContent).toContain('EVER_CONNECT.LICENCE.OPTIONAL');
	});

	it('the connection is switched off on this installation: no second copy of what the page says below', () => {
		const { find, actions } = render(summary({ connectAvailable: false }));
		expect(find('licence-section')).not.toBeNull();
		expect(find('licence-connect-hint')).toBeNull();
		expect(actions().map((a) => a.id)).toEqual(['licence-action-connect', 'licence-action-see_licences']);
	});

	it('connected, no licence: "None (free and open source)" and "See memberships"', () => {
		const { find, actions } = render(
			summary({
				connected: true,
				state: 'no_licence',
				licence: { ids: [], planCode: 'free', tier: 'free', status: 'valid' }
			})
		);
		expect(find('licence-connection')?.textContent).toContain('EVER_CONNECT.LICENCE.CONNECTED');
		expect(find('licence-certificates')?.textContent).toContain('EVER_CONNECT.LICENCE.NONE');
		expect(find('licence-id')).toBeNull();
		expect(find('licence-plan')).toBeNull();
		expect(find('licence-connect-hint')).toBeNull();
		expect(actions().map((a) => [a.id, a.filled])).toEqual([['licence-action-see_licences', true]]);
	});

	it('a licence that covers the members: its certificate ids, its plan, "12 of 25 members", a quiet "Add members"', () => {
		const { find, el, actions } = render(
			summary({
				connected: true,
				state: 'covered',
				licence: { ...LICENCE, ids: ['EVR-GZ-2026-000123', 'EVR-GZ-2026-000456'] },
				members: { used: 12, employees: 10, agents: 2, covered: 25 }
			})
		);
		expect(Array.from(el.querySelectorAll('[data-test="licence-id"]')).map((n) => n.textContent)).toEqual([
			'EVR-GZ-2026-000123',
			'EVR-GZ-2026-000456'
		]);
		expect(find('licence-plan')?.textContent).toContain('EVER_CONNECT.LICENCE.PLAN');
		expect(find('licence-status')).toBeNull();
		expect(find('licence-members')?.textContent).toContain('EVER_CONNECT.LICENCE.MEMBERS_OF');
		expect(actions()).toEqual([
			{
				id: 'licence-action-add_members',
				opens: 'https://app.ever.co/o/acme/billing',
				target: '_blank',
				filled: false
			}
		]);
	});

	it('more members than the licence covers: the same facts, "Add members" filled, and nothing else changes', () => {
		const { find, el, actions } = render(
			summary({
				connected: true,
				state: 'over',
				licence: LICENCE,
				members: { used: 27, employees: 25, agents: 2, covered: 25 },
				notice: { kind: 'over_licence', members: 27, covered: 25, extra: 2 }
			})
		);
		expect(find('licence-members')?.textContent).toContain('EVER_CONNECT.LICENCE.MEMBERS_OF');
		expect(actions().map((a) => [a.id, a.filled])).toEqual([['licence-action-add_members', true]]);
		// No warning colour, no alert: it states a number.
		expect(el.querySelector('nb-alert, [role="alert"], .status-danger, .status-warning')).toBeNull();
	});

	it('a licence whose document could not be refreshed lately: says so beside the plan, everything else as before', () => {
		const { find, actions } = render(
			summary({
				connected: true,
				state: 'covered',
				licence: { ...LICENCE, status: 'grace' },
				members: { used: 12, employees: 10, agents: 2, covered: 25 }
			})
		);
		expect(find('licence-status')?.textContent).toContain('EVER_CONNECT.LICENCE.STATUS.grace');
		expect(find('licence-members')?.textContent).toContain('EVER_CONNECT.LICENCE.MEMBERS_OF');
		expect(actions().map((a) => a.id)).toEqual(['licence-action-add_members']);
	});

	it('a licence whose document expired, or an unlimited one: "N members", never "over", no button', () => {
		const { find, actions } = render(
			summary({
				connected: true,
				state: 'covered',
				licence: { ...LICENCE, status: 'expired' },
				members: { used: 300, employees: 290, agents: 10, covered: null }
			})
		);
		expect(find('licence-status')?.textContent).toContain('EVER_CONNECT.LICENCE.STATUS.expired');
		expect(find('licence-members')?.textContent).not.toContain('MEMBERS_OF');
		expect(actions()).toEqual([]);
	});

	it('has no control that could limit anything: only buttons that open a page', () => {
		const { el } = render(summary());
		expect(el.querySelectorAll('input, select, textarea, form, nb-toggle, nb-checkbox')).toHaveLength(0);
		// No link is rendered: a page of the installation names no Ever host until a button is pressed.
		expect(el.querySelectorAll('a, [href], [src]')).toHaveLength(0);
		const buttons = Array.from(el.querySelectorAll('button'));
		expect(buttons.length).toBeGreaterThan(0);
		for (const button of buttons) {
			expect(button.getAttribute('data-test')).toMatch(/^licence-action-/);
			button.click();
		}
		expect(opened).toHaveBeenCalledTimes(buttons.length);
		for (const [url, target] of opened.mock.calls) {
			expect(url).toMatch(/^https:\/\/(app\.ever\.co|gauzy\.co)\//);
			expect(target).toBe('_blank');
		}
	});

	it('follows the answer: another person, another state', () => {
		const { find, fixture } = render(summary());
		summary$.next(null);
		fixture.detectChanges();
		expect(find('licence-section')).toBeNull();
		summary$.next({ userId: 'u2', summary: summary({ connected: true, state: 'no_licence' }) });
		fixture.detectChanges();
		expect(find('licence-connection')?.textContent).toContain('EVER_CONNECT.LICENCE.CONNECTED');
	});
});
