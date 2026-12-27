import { HashLocationStrategy, LocationStrategy } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslateService, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, Observable, Subject, of, throwError } from 'rxjs';
import { ITermsNoticeDates, ITermsPendingDocument, IUser } from '@gauzy/contracts';
import { AuthService, Store } from '@gauzy/ui-core/core';
import { TermsUpdateNoticeComponent } from './terms-update-notice.component';

describe('TermsUpdateNoticeComponent', () => {
	const USER = { id: 'u1' } as IUser;
	const SEEN: ITermsNoticeDates = { firstSeenAt: '2027-01-05T09:30:00.000Z', appliesFrom: '2027-02-04' };
	const TERMS: ITermsPendingDocument = {
		documentId: 'tos:gauzy',
		version: '1.2.0',
		sha256: 'a'.repeat(64),
		locale: 'en',
		url: '/legal/tos',
		title: 'Terms of Service',
		effectiveDate: '2026-12-22',
		firstSeenAt: null,
		appliesFrom: '2027-01-20'
	};
	const PRIVACY: ITermsPendingDocument = { ...TERMS, documentId: 'privacy:gauzy', url: '/legal/privacy' };

	/** The browser's report on what is on the screen, given by hand. */
	class FakeIntersectionObserver {
		static readonly all: FakeIntersectionObserver[] = [];
		readonly observe = jest.fn();
		readonly disconnect = jest.fn();
		constructor(
			private readonly callback: IntersectionObserverCallback,
			readonly options?: IntersectionObserverInit
		) {
			FakeIntersectionObserver.all.push(this);
		}
		report(intersectionRatio: number, late = false): void {
			// A disconnected observer reports nothing, but for what was already on its way.
			if (late || this.disconnect.mock.calls.length === 0) {
				this.callback([{ intersectionRatio } as IntersectionObserverEntry], this as never);
			}
		}
	}

	beforeEach(() => {
		FakeIntersectionObserver.all.length = 0;
		globalThis.IntersectionObserver = FakeIntersectionObserver as never;
	});

	function setup(
		options: {
			user?: IUser | null;
			pending?: () => Observable<ITermsPendingDocument[]>;
			accept?: () => Observable<unknown>;
			seen?: () => Observable<ITermsNoticeDates>;
			postponed?: string | null;
		} = {}
	) {
		const user$ = new BehaviorSubject<IUser | null>(options.user === undefined ? USER : options.user);
		const store = {
			user$,
			postponedTermsNotice: options.postponed ?? null
		};
		const authService = {
			getPendingTermsDocuments: jest.fn(options.pending ?? (() => of([TERMS]))),
			acceptTerms: jest.fn(options.accept ?? (() => of([]))),
			markTermsNoticeSeen: jest.fn(options.seen ?? (() => of(SEEN)))
		};

		TestBed.configureTestingModule({
			imports: [TermsUpdateNoticeComponent],
			providers: [
				provideTranslateService(),
				// The web app uses hash routes.
				{ provide: LocationStrategy, useClass: HashLocationStrategy },
				{ provide: Store, useValue: store },
				{ provide: AuthService, useValue: authService }
			]
		});
		TestBed.overrideComponent(TermsUpdateNoticeComponent, {
			set: { imports: [TranslatePipe], schemas: [NO_ERRORS_SCHEMA] }
		});

		const fixture = TestBed.createComponent(TermsUpdateNoticeComponent);
		fixture.detectChanges();

		/** An element of the notice, as it stands now. */
		const find = (selector: string): HTMLElement | null => {
			fixture.detectChanges();
			return fixture.nativeElement.querySelector(selector);
		};
		const click = (selector: string): void => (find(selector) as HTMLElement).click();

		/** The title comes on the screen, by this much. */
		const showTitle = (ratio = 1): void => {
			fixture.detectChanges();
			FakeIntersectionObserver.all.at(-1)?.report(ratio);
			fixture.detectChanges();
		};

		return { authService, store, user$, find, click, showTitle };
	}

	const NOTICE = '.terms-update-notice';

	afterEach(() => TestBed.resetTestingModule());

	describe('shows', () => {
		it('a labelled region with both links and both buttons for pending Terms', () => {
			const { find } = setup();

			// A section with a name is a region to assistive technology.
			expect(find(NOTICE)?.tagName).toBe('SECTION');
			expect(find(`#${find(NOTICE)?.getAttribute('aria-labelledby')}`)?.textContent).toContain(
				'TERMS_UPDATE.TITLE'
			);
			expect(find('.notice-read')?.getAttribute('href')).toBe('#/legal/tos');
			expect(find('.notice-changes')?.getAttribute('href')).toBe('https://ever.co/tos/2027-01-20');
			expect(find('.notice-accept')).not.toBeNull();
			expect(find('.notice-later')).not.toBeNull();
		});

		it('the text of version 1.2.0 for that version only', () => {
			const { find } = setup();

			expect(find('.notice-text')?.textContent).toContain('TERMS_UPDATE.VERSION_1_2_0.SUMMARY');
		});

		it('the day the API names, as a calendar day in the language of the page', () => {
			const { find } = setup({ pending: () => of([{ ...TERMS, appliesFrom: '2027-04-20' }]) });
			const translate = TestBed.inject(TranslateService);
			const text = (lang: string, sentence: string) => {
				translate.setTranslation(lang, { TERMS_UPDATE: { IN_FORCE: sentence } });
				translate.use(lang);

				return find('.notice-text')?.textContent;
			};

			expect(text('en', 'Until {{ date }}.')).toContain('Until April 20, 2027.');
			expect(text('de', 'Bis zum {{ date }}.')).toContain('Bis zum 20. April 2027.');
			expect(find('.notice-text')?.textContent).not.toContain('NEW_VERSION');
		});

		it('a neutral text, without a list of changes, for a version that sets no day', () => {
			const { find } = setup({ pending: () => of([{ ...TERMS, version: '1.3.0', appliesFrom: null }]) });

			expect(find('.notice-text')?.textContent).toContain('TERMS_UPDATE.NEW_VERSION');
			expect(find('.notice-text')?.textContent).not.toContain('VERSION_1_2_0');
			expect(find('.notice-text')?.textContent).not.toContain('IN_FORCE');
			expect(find('.notice-changes')).toBeNull();
		});

		it('an absolute link of the document as it is', () => {
			const url = 'https://example.test/terms';
			const { find } = setup({ pending: () => of([{ ...TERMS, url }]) });

			expect(find('.notice-read')?.getAttribute('href')).toBe(url);
		});
	});

	describe('shows nothing', () => {
		it('when nothing is pending, or the installation has the notice off', () => {
			const { find } = setup({ pending: () => of([]) });

			expect(find(NOTICE)).toBeNull();
		});

		it('when the read fails', () => {
			const { find } = setup({ pending: () => throwError(() => new Error('offline')) });

			expect(find(NOTICE)).toBeNull();
		});

		it('when only another document is pending', () => {
			const { find } = setup({ pending: () => of([PRIVACY]) });

			expect(find(NOTICE)).toBeNull();
		});

		it('and asks nothing, while nobody is signed in', () => {
			const { authService, find } = setup({ user: null });

			expect(authService.getPendingTermsDocuments).not.toHaveBeenCalled();
			expect(find(NOTICE)).toBeNull();
		});
	});

	describe('tells the API that it was seen', () => {
		const NOTICE_SHOWN = { documentId: 'tos:gauzy', version: '1.2.0' };

		it('once its title is on the screen, not when the list is read', () => {
			const { authService, find, showTitle } = setup();
			find(NOTICE);

			expect(authService.markTermsNoticeSeen).not.toHaveBeenCalled();
			expect(FakeIntersectionObserver.all.at(-1)?.observe).toHaveBeenCalledWith(find('.notice-title'));

			showTitle(0);
			showTitle(0.5);

			expect(authService.markTermsNoticeSeen).not.toHaveBeenCalled();

			showTitle();

			expect(authService.markTermsNoticeSeen.mock.calls).toEqual([[NOTICE_SHOWN]]);
		});

		it('once, and then names the day the API answers', () => {
			const { authService, find, showTitle } = setup();
			TestBed.inject(TranslateService).setTranslation('en', { TERMS_UPDATE: { IN_FORCE: '{{ date }}' } });
			TestBed.inject(TranslateService).use('en');

			showTitle();
			showTitle();

			expect(authService.markTermsNoticeSeen).toHaveBeenCalledTimes(1);
			expect(find('.notice-text')?.textContent).toContain('February 4, 2027');
		});

		it('not again when it was seen before', () => {
			const { authService, find } = setup({ pending: () => of([{ ...TERMS, ...SEEN }]) });

			expect(find(NOTICE)).not.toBeNull();
			expect(FakeIntersectionObserver.all).toHaveLength(0);
			expect(authService.markTermsNoticeSeen).not.toHaveBeenCalled();
		});

		it('never for a notice that is not shown', () => {
			const { authService, find } = setup({ postponed: 'u1|tos:gauzy@1.2.0' });

			expect(find(NOTICE)).toBeNull();
			expect(FakeIntersectionObserver.all).toHaveLength(0);
			expect(authService.markTermsNoticeSeen).not.toHaveBeenCalled();
		});

		it('never for a user who came after, when the report was already on its way', () => {
			const { authService, user$, find } = setup();
			find(NOTICE);
			const observer = FakeIntersectionObserver.all.at(-1);
			authService.getPendingTermsDocuments.mockReturnValue(of([]));
			user$.next({ id: 'u2' } as IUser);

			observer?.report(1, true);

			expect(authService.markTermsNoticeSeen).not.toHaveBeenCalled();
		});

		it.each([
			['fails', () => throwError(() => new Error('offline'))],
			['records nothing', () => of({ firstSeenAt: null, appliesFrom: null })]
		])('and stays as it is when that %s', (_case, seen) => {
			const { authService, find, showTitle } = setup({ seen });

			showTitle();

			expect(authService.markTermsNoticeSeen).toHaveBeenCalledTimes(1);
			expect(find('.notice-text')?.textContent).toContain('TERMS_UPDATE.IN_FORCE');
			expect(find('[role="status"]')?.textContent?.trim()).toBe('');
			expect(find('.notice-accept')).not.toBeNull();
		});

		it('and does not bring back a notice that was accepted meanwhile', () => {
			const answer = new Subject<ITermsNoticeDates>();
			const { find, click, showTitle } = setup({ seen: () => answer });
			showTitle();
			click('.notice-accept');

			answer.next(SEEN);

			expect(find(NOTICE)).toBeNull();
		});
	});

	describe('Accept', () => {
		it('posts exactly the Terms the server returned, and nothing else that is pending, then hides', () => {
			const { authService, find, click } = setup({ pending: () => of([TERMS, PRIVACY]) });

			click('.notice-accept');

			const { documentId, version, sha256, locale } = TERMS;
			expect(authService.acceptTerms.mock.calls).toEqual([[[{ documentId, version, sha256, locale }]]]);
			expect(find(NOTICE)).toBeNull();
		});

		it('posts once while the answer is under way', () => {
			const answer = new Subject<unknown>();
			const { authService, find, click } = setup({ accept: () => answer });

			click('.notice-accept');
			click('.notice-accept');

			expect(authService.acceptTerms).toHaveBeenCalledTimes(1);
			expect(find(NOTICE)).not.toBeNull();

			answer.next([]);

			expect(find(NOTICE)).toBeNull();
		});

		it('keeps the notice with a short error when the call fails, and can be tried again', () => {
			let answer: Observable<unknown> = throwError(() => new Error('offline'));
			const { find, click } = setup({ accept: () => answer });

			expect(find('[role="status"]')?.textContent?.trim()).toBe('');

			click('.notice-accept');

			expect(find(NOTICE)).not.toBeNull();
			expect(find('[role="status"]')?.textContent?.trim()).toBe('TERMS_UPDATE.ACCEPT_FAILED');

			answer = of([]);
			click('.notice-accept');

			expect(find(NOTICE)).toBeNull();
		});
	});

	describe('Later', () => {
		it('hides the notice, records nothing with the API and survives a page reload', () => {
			const { authService, store, find, click } = setup();

			click('.notice-later');

			expect(find(NOTICE)).toBeNull();
			expect(authService.acceptTerms).not.toHaveBeenCalled();

			TestBed.resetTestingModule();

			expect(setup({ postponed: store.postponedTermsNotice }).find(NOTICE)).toBeNull();
		});

		it('does not cover another user or a newer version', () => {
			const { store, click } = setup();
			click('.notice-later');
			const postponed = store.postponedTermsNotice;

			TestBed.resetTestingModule();
			expect(setup({ postponed, user: { id: 'u2' } as IUser }).find(NOTICE)).not.toBeNull();

			TestBed.resetTestingModule();
			const pending = () => of([{ ...TERMS, version: '1.3.0' }]);
			expect(setup({ postponed, pending }).find(NOTICE)).not.toBeNull();
		});
	});

	it('asks again for the next user and drops what the previous one had under way', () => {
		const answer = new Subject<unknown>();
		const { authService, user$, find, click } = setup({ accept: () => answer });
		click('.notice-accept');

		user$.next({ id: 'u2' } as IUser);
		answer.next([]);

		expect(authService.getPendingTermsDocuments).toHaveBeenCalledTimes(2);
		expect(find(NOTICE)).not.toBeNull();
	});
});
