import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { LicenceNotice, LicenceSummary, NOTICE_DISMISSAL_DAYS, noticeStorageKey } from './licence.logic';
import { EverConnectLicenceService, LicenceSummaryFor } from './licence.service';
import { MembersNoticeComponent } from './members-notice.component';

const DAY = 24 * 60 * 60 * 1000;

function summary(notice: LicenceNotice | null, overrides: Partial<LicenceSummary> = {}): LicenceSummary {
	return {
		selfHosted: true,
		connectAvailable: true,
		connected: notice?.kind === 'over_licence',
		licence: null,
		members: { used: notice?.members ?? 12, employees: notice?.members ?? 12, agents: 0, covered: null },
		state: notice?.kind === 'over_licence' ? 'over' : 'not_connected',
		notice,
		pricing: { includedMembers: 25, additionalMemberMonthlyUsd: 5 },
		links: {
			connect: 'https://app.ever.co/connect/new?product=gauzy',
			addMembers: 'https://app.ever.co/o/acme/billing',
			pricing: 'https://gauzy.co/pricing'
		},
		...overrides
	};
}

const OVER: LicenceNotice = { kind: 'over_licence', members: 27, covered: 25, extra: 2 };
const NO_LICENCE: LicenceNotice = { kind: 'no_licence', members: 31, covered: 25, extra: 6 };

/**
 * The one licence suggestion of the admin area: a strip with one link and Dismiss. It only suggests:
 * it has no other control, and dismissing it changes nothing but the strip.
 */
describe('MembersNoticeComponent', () => {
	let summary$: BehaviorSubject<LicenceSummaryFor | null>;

	function render(initial: LicenceSummaryFor | null) {
		summary$ = new BehaviorSubject<LicenceSummaryFor | null>(initial);
		TestBed.configureTestingModule({
			imports: [MembersNoticeComponent],
			providers: [{ provide: EverConnectLicenceService, useValue: { summary$ } }]
		});
		const fixture = TestBed.createComponent(MembersNoticeComponent);
		fixture.detectChanges();
		const el: HTMLElement = fixture.nativeElement;
		return {
			fixture,
			el,
			find: (test: string) => el.querySelector<HTMLElement>(`[data-test="${test}"]`)
		};
	}

	let opened: jest.SpyInstance;
	beforeEach(() => {
		localStorage.clear();
		opened = jest.spyOn(window, 'open').mockImplementation(() => null);
	});
	afterEach(() => jest.restoreAllMocks());

	it('nothing to say (no answer, or no notice): renders nothing', () => {
		const { el, fixture } = render(null);
		expect(el.textContent?.trim()).toBe('');
		summary$.next({ userId: 'u1', summary: summary(null) });
		fixture.detectChanges();
		expect(el.querySelector('[data-test="members-notice"]')).toBeNull();
	});

	it('more members than the licence covers: the text, and "Add members" to app.ever.co in a new tab', () => {
		const { find } = render({ userId: 'u1', summary: summary(OVER) });
		expect(find('members-notice')).not.toBeNull();
		expect(find('members-notice-text')?.textContent).toContain('EVER_CONNECT.MEMBERS_NOTICE.OVER');
		const action = find('members-notice-action') as HTMLButtonElement;
		expect(action.textContent).toContain('EVER_CONNECT.LICENCE.ADD_MEMBERS');
		// A button that opens the page: the strip renders no link to an Ever host.
		expect(action.tagName).toBe('BUTTON');
		expect(opened).not.toHaveBeenCalled();
		action.click();
		expect(opened).toHaveBeenCalledWith('https://app.ever.co/o/acme/billing', '_blank', 'noopener,noreferrer');
	});

	it('more than a licence includes and no licence: the text, and "See memberships"', () => {
		const { find } = render({ userId: 'u1', summary: summary(NO_LICENCE) });
		expect(find('members-notice-text')?.textContent).toContain('EVER_CONNECT.MEMBERS_NOTICE.NO_LICENCE');
		const action = find('members-notice-action') as HTMLButtonElement;
		expect(action.textContent).toContain('EVER_CONNECT.LICENCE.SEE_LICENCES');
		action.click();
		expect(opened).toHaveBeenCalledWith('https://gauzy.co/pricing', '_blank', 'noopener,noreferrer');
	});

	it('is a suggestion only: one button that opens a page and Dismiss, nothing to fill in', () => {
		const { el } = render({ userId: 'u1', summary: summary(OVER) });
		expect(el.querySelectorAll('a, [href], [src]')).toHaveLength(0);
		expect(el.querySelectorAll('button')).toHaveLength(2);
		expect(el.querySelectorAll('input, select, textarea, form')).toHaveLength(0);
		// A status, not an alert: it interrupts nobody.
		expect(el.querySelector('[role="status"]')).not.toBeNull();
		expect(el.querySelector('[role="alert"], [role="dialog"]')).toBeNull();
	});

	it('Dismiss: gone at once, remembered for this person with the gap it had', () => {
		const { find, fixture } = render({ userId: 'u1', summary: summary(OVER) });
		const before = Date.now();
		find('members-notice-dismiss')?.click();
		fixture.detectChanges();
		expect(find('members-notice')).toBeNull();
		const stored = JSON.parse(localStorage.getItem(noticeStorageKey('u1')) ?? '{}');
		expect(stored.over_licence.extra).toBe(2);
		expect(stored.over_licence.at).toBeGreaterThanOrEqual(before);
		expect(localStorage.getItem(noticeStorageKey('u2'))).toBeNull();
	});

	it('dismissed lately: stays away, even when the gap has grown', () => {
		localStorage.setItem(
			noticeStorageKey('u1'),
			JSON.stringify({ over_licence: { at: Date.now() - 5 * DAY, extra: 2 } })
		);
		const { find } = render({ userId: 'u1', summary: summary({ ...OVER, members: 40, extra: 15 }) });
		expect(find('members-notice')).toBeNull();
	});

	it('dismissed 30 days ago: back only if the gap has grown', () => {
		const at = Date.now() - (NOTICE_DISMISSAL_DAYS + 1) * DAY;
		localStorage.setItem(noticeStorageKey('u1'), JSON.stringify({ over_licence: { at, extra: 2 } }));
		const { find, fixture } = render({ userId: 'u1', summary: summary(OVER) });
		expect(find('members-notice')).toBeNull();
		summary$.next({ userId: 'u1', summary: summary({ ...OVER, members: 28, extra: 3 }) });
		fixture.detectChanges();
		expect(find('members-notice')).not.toBeNull();
	});

	it('another person in the same browser has not dismissed it', () => {
		localStorage.setItem(noticeStorageKey('u1'), JSON.stringify({ over_licence: { at: Date.now(), extra: 2 } }));
		const { find } = render({ userId: 'u2', summary: summary(OVER) });
		expect(find('members-notice')).not.toBeNull();
	});

	it('a browser that keeps nothing: Dismiss still hides it on this page', () => {
		jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('denied');
		});
		const { find, fixture } = render({ userId: 'u1', summary: summary(NO_LICENCE) });
		find('members-notice-dismiss')?.click();
		fixture.detectChanges();
		expect(find('members-notice')).toBeNull();
	});

	it('a browser that keeps nothing: dismissing one kind of notice does not hide the other', () => {
		jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('denied');
		});
		const { find, fixture } = render({ userId: 'u1', summary: summary(NO_LICENCE) });
		find('members-notice-dismiss')?.click();
		fixture.detectChanges();
		expect(find('members-notice')).toBeNull();

		// The same person then attaches a licence that covers fewer members than they have.
		summary$.next({ userId: 'u1', summary: summary(OVER) });
		fixture.detectChanges();
		expect(find('members-notice-text')?.textContent).toContain('EVER_CONNECT.MEMBERS_NOTICE.OVER');
	});

	it('a link the answer should not carry is replaced by the known one', () => {
		const { find } = render({
			userId: 'u1',
			summary: summary(OVER, {
				links: { connect: '', addMembers: 'https://example.com/pay', pricing: 'javascript:void(0)' }
			})
		});
		find('members-notice-action')?.click();
		expect(opened).toHaveBeenCalledWith('https://app.ever.co/billing', '_blank', 'noopener,noreferrer');
	});
});
